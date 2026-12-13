import { describe, expect, it } from 'vitest';
import { findModuleById } from '../lib/gladiator/moduleCatalog';
import { unlockSgwSoftware } from '../lib/gladiator/sgwUnlock';
import {
  assessTpms,
  clearTpmsRelatedDtcs,
  compareWithHandGauge,
  decodeTpmsD112,
  readLiveTpms,
  readTpmsRelatedDtcs,
  TpmsHistory,
  TpmsReading,
  warningThresholdPsi,
} from '../lib/gladiator/tpmsDiagnostics';
import { ElmSession } from '../lib/transport/elmSession';
import { GladiatorSimTransport } from '../lib/transport/gladiatorSimTransport';

const PLACARD = { frontPsi: 36, rearPsi: 36 };

const reading = (fl: number | null, fr: number | null, rl: number | null, rr: number | null, at = 0): TpmsReading => ({
  at,
  psi: { fl, fr, rl, rr },
  rawHex: '',
});

describe('TPMS decode', () => {
  it('decodes a positive 62 D1 12 reply and treats 0x00 / 0xFF / implausible bytes as no signal', () => {
    const r = decodeTpmsD112([0x62, 0xd1, 0x12, 36, 0xff, 0x00, 200], 5);
    expect(r?.psi).toEqual({ fl: 36, fr: null, rl: null, rr: null });
    expect(r?.rawHex).toBe('62 D1 12 24 FF 00 C8');
  });

  it('refuses anything that is not the expected positive response', () => {
    expect(decodeTpmsD112([0x7f, 0x22, 0x31], 0)).toBeNull();
    expect(decodeTpmsD112([0x62, 0xd1, 0x13, 36, 36, 36, 36], 0)).toBeNull();
    expect(decodeTpmsD112([0x62, 0xd1, 0x12, 36, 36], 0)).toBeNull();
  });
});

describe('TPMS assessment', () => {
  it('uses the 25%-under-placard warning point', () => {
    expect(warningThresholdPsi(36)).toBe(27);
  });

  it('all in range -> good', () => {
    const a = assessTpms(reading(36, 37, 35, 36), PLACARD);
    expect(a.severity).toBe('good');
    expect(a.corners.every((c) => c.status === 'ok')).toBe(true);
  });

  it('a missing sensor outranks everything and is tied to the flashing light', () => {
    const a = assessTpms(reading(36, null, 20, 36), PLACARD);
    expect(a.severity).toBe('fault');
    expect(a.corners.find((c) => c.key === 'fr')?.status).toBe('no_signal');
    expect(a.headline).toContain('Front Right');
    expect(a.headline).toContain('flashes');
  });

  it('low pressure -> fault tied to the solid light', () => {
    const a = assessTpms(reading(36, 36, 27, 36), PLACARD);
    expect(a.severity).toBe('fault');
    expect(a.corners.find((c) => c.key === 'rl')?.status).toBe('low');
    expect(a.headline).toContain('solid');
  });

  it('under placard but above the warning point -> attention, plus side-to-side mismatch note', () => {
    const a = assessTpms(reading(31, 36, 36, 36), PLACARD);
    expect(a.severity).toBe('attention');
    expect(a.corners.find((c) => c.key === 'fl')?.status).toBe('under');
    expect(a.steps.some((s) => s.includes('Front tires differ by 5 PSI'))).toBe(true);
  });

  it('all four blank gets its own wake-up advice', () => {
    const a = assessTpms(reading(null, null, null, null), PLACARD);
    expect(a.headline).toBe('No sensor is reporting a pressure.');
  });
});

describe('TPMS history (stuck-sensor hint)', () => {
  it('only hints when a corner never moves over 12+ minutes of driving while another corner does', () => {
    const h = new TpmsHistory();
    let t = 0;
    // 14 minutes of driving at 40 mph, sampled every 2 s; FL warms up 36 -> 38, RR never moves.
    for (let i = 0; i <= 420; i++) {
      t = i * 2000;
      const fl = i < 100 ? 36 : i < 250 ? 37 : 38;
      h.add(reading(fl, 36, 36, 36, t), 40);
    }
    expect(h.maybeStuck('rr')).toBe(true);
    expect(h.maybeStuck('fl')).toBe(false);
    const a = assessTpms(h.latest!, PLACARD, h);
    expect(a.corners.find((c) => c.key === 'rr')?.status).toBe('maybe_stuck');
    expect(a.severity).toBe('attention');
  });

  it('steady pressures on all four are not flagged, and parked time never counts', () => {
    const moving = new TpmsHistory();
    const parked = new TpmsHistory();
    for (let i = 0; i <= 600; i++) {
      moving.add(reading(36, 36, 36, 36, i * 2000), 40);
      parked.add(reading(i < 300 ? 36 : 37, 36, 36, 36, i * 2000), 0);
    }
    expect(moving.maybeStuck('rr')).toBe(false);
    expect(parked.maybeStuck('rr')).toBe(false);
  });

  it('a long gap between polls cannot fake driving time', () => {
    const h = new TpmsHistory();
    h.add(reading(36, 36, 36, 36, 0), 40);
    h.add(reading(37, 36, 36, 36, 2000), 40);
    h.add(reading(37, 36, 36, 36, 60 * 60 * 1000), 40);
    expect(h.maybeStuck('rr')).toBe(false);
  });
});

describe('Hand gauge cross-check', () => {
  it('agrees within tolerance, flags a mismatch, ignores blank corners', () => {
    const r = reading(36, 35, null, 36);
    expect(compareWithHandGauge(r, {})).toBeNull();
    expect(compareWithHandGauge(r, { fl: 35, fr: 36, rl: 30 })).toMatchObject({ compared: 2, agrees: true });
    expect(compareWithHandGauge(r, { fl: 28 })).toMatchObject({ compared: 1, agrees: false, maxDiffPsi: 8 });
  });
});

describe('TPMS against the simulated Gladiator', () => {
  const boot = async (bypass: boolean) => {
    const sim = new GladiatorSimTransport({ sgwBypassInstalled: bypass, replyDelayMs: 0 });
    const session = new ElmSession(sim);
    await session.initialize();
    return { sim, session, bcm: findModuleById('BCM_C') };
  };

  it('reads four corners on the stock port and reports a dead sensor as no signal', async () => {
    const { sim, session, bcm } = await boot(false);
    const ok = await readLiveTpms(session, bcm, () => 1);
    expect(ok.kind).toBe('ok');
    if (ok.kind === 'ok') expect(ok.reading.psi).toEqual({ fl: 37, fr: 37, rl: 36, rr: 37 });

    sim.setSimulatedDid('D112', [37, 0xff, 36, 22]);
    const bad = await readLiveTpms(session, bcm, () => 2);
    expect(bad.kind).toBe('ok');
    if (bad.kind === 'ok') {
      const a = assessTpms(bad.reading, PLACARD);
      expect(a.corners.map((c) => c.status)).toEqual(['ok', 'no_signal', 'ok', 'low']);
    }
  });

  it('reports an unexpected layout instead of inventing pressures', async () => {
    const { sim, session, bcm } = await boot(false);
    sim.setSimulatedDid('D112', [37, 37]);
    const res = await readLiveTpms(session, bcm);
    expect(res.kind).toBe('unexpected_format');
  });

  it('reads BCM codes on the stock port, and the RF Hub only with the bypass cable', async () => {
    const stock = await boot(false);
    const a = await readTpmsRelatedDtcs(stock.session, stock.bcm, 'sgw_inline_readonly');
    expect(a[0].reached).toBe(true);
    expect(a[1].reached).toBe(false);
    expect(a[1].skippedReason).toContain('12+8');

    const byp = await boot(true);
    byp.sim.setSimulatedDtcs('749', [[0x55, 0x01, 0x09]]);
    const b = await readTpmsRelatedDtcs(byp.session, byp.bcm, 'bypass_active');
    expect(b[1].reached).toBe(true);
    expect(b[1].dtcs).toHaveLength(1);
    expect(b[1].dtcs[0].code.startsWith('C1501')).toBe(true);

    // Bus is back on CAN-C afterwards: a normal BCM read still works.
    const after = await readLiveTpms(byp.session, byp.bcm);
    expect(after.kind).toBe('ok');
  });

  it('reads RF Hub codes over CAN-C relay when SGW is software-unlocked even without pins 3&11 hardware', async () => {
    const stock = await boot(false);
    if (stock.session.capabilities) stock.session.capabilities.supportsMsCanPins3And11 = false;
    stock.sim.setSimulatedDtcs('749', [[0x55, 0x01, 0x09]]);

    const unlocked = await unlockSgwSoftware(stock.session);
    expect(unlocked.unlocked).toBe(true);

    const sources = await readTpmsRelatedDtcs(stock.session, stock.bcm, 'sgw_software_unlocked');
    expect(sources[0].reached).toBe(true);
    expect(sources[1].reached).toBe(true);
    expect(sources[1].dtcs).toHaveLength(1);
    expect(sources[1].dtcs[0].code.startsWith('C1501')).toBe(true);
    expect(stock.session.activeBus).toBe('CAN_C');

    await stock.session.close();
  });

  it('clears stored BCM & RF Hub codes with UDS 14 FFFFFF once the write path is open', async () => {
    const stock = await boot(false);
    if (stock.session.capabilities) stock.session.capabilities.supportsMsCanPins3And11 = false;
    stock.sim.setSimulatedDtcs('749', [[0x55, 0x01, 0x09]]);

    // BCM already holds its seeded B162C-08 from the sim.
    const before = await readTpmsRelatedDtcs(stock.session, stock.bcm, 'sgw_inline_readonly');
    expect(before[0].dtcs[0].code.startsWith('B162C')).toBe(true);

    // SGW locked: BCM clear is refused (write path closed) and RF Hub is skipped — nothing cleared.
    const locked = await clearTpmsRelatedDtcs(stock.session, stock.bcm, 'sgw_inline_readonly');
    expect(locked[0].cleared).toBe(false);
    expect(locked[1].cleared).toBe(false);

    const unlocked = await unlockSgwSoftware(stock.session);
    expect(unlocked.unlocked).toBe(true);

    // RF Hub now answers over the CAN-C relay and holds C1501-09.
    const mid = await readTpmsRelatedDtcs(stock.session, stock.bcm, 'sgw_software_unlocked');
    expect(mid[1].reached).toBe(true);
    expect(mid[1].dtcs[0].code.startsWith('C1501')).toBe(true);

    const res = await clearTpmsRelatedDtcs(stock.session, stock.bcm, 'sgw_software_unlocked');
    expect(res.map((r) => r.cleared)).toEqual([true, true]);

    // Both modules are empty afterwards and the bus is back on CAN-C.
    const after = await readTpmsRelatedDtcs(stock.session, stock.bcm, 'sgw_software_unlocked');
    expect(after[0].dtcs).toHaveLength(0);
    expect(after[1].dtcs).toHaveLength(0);
    expect(stock.session.activeBus).toBe('CAN_C');

    await stock.session.close();
  });

  it('clears RF Hub over direct CAN-IHS with the bypass cable', async () => {
    const byp = await boot(true);
    byp.sim.setSimulatedDtcs('749', [[0x55, 0x01, 0x09]]);

    const res = await clearTpmsRelatedDtcs(byp.session, byp.bcm, 'bypass_active');
    expect(res.map((r) => r.cleared)).toEqual([true, true]);

    const after = await readTpmsRelatedDtcs(byp.session, byp.bcm, 'bypass_active');
    expect(after[1].dtcs).toHaveLength(0);

    await byp.session.close();
  });
});
