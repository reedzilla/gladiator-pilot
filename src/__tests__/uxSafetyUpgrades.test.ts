import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { restoreSnapshotToEcu } from '../lib/gladiator/codingCalibrators';
import { decodeFallbackDtc, describeJeepDtc } from '../lib/gladiator/dtcDescriptions';
import { decodeUds1902Dtcs, scanAllGladiatorModules } from '../lib/gladiator/dtcEngine';
import {
  decodeMode01BaroKpa,
  EcoDieselSnapshot,
  pollEcoDieselFastFrame,
} from '../lib/gladiator/ecodieselPids';
import {
  autoBackupAndApplyDid,
  decodeLightingDid0131,
  decodeTireCircumferenceFromDid0130,
  encodeLightingDid0131,
} from '../lib/gladiator/modProfiles';
import { formatModuleDisplayName, findModuleById } from '../lib/gladiator/moduleCatalog';
import { evaluateStage2Alerts, exportTelemetryCsv } from '../lib/gladiator/telemetryLogger';
import {
  exportVaultJson,
  importVaultJson,
  isSimulatedSnapshot,
  SIMULATOR_VIN,
  vaultDb,
} from '../lib/storage/vaultDb';
import { ElmSession } from '../lib/transport/elmSession';
import { GladiatorSimTransport } from '../lib/transport/gladiatorSimTransport';

describe('UX & Safety Hardening Upgrades', () => {
  it('isolates Demo Truck & non-baseline snapshots from real-VIN Factory auto-backups', async () => {
    await vaultDb.snapshots.clear();
    const sim = new GladiatorSimTransport({ sgwBypassInstalled: true, replyDelayMs: 0 });
    const session = new ElmSession(sim);
    await session.initialize();

    const bcm = findModuleById('BCM_C');
    // Seed a Demo Truck factory baseline AND a non-baseline Auto-Locate scan for the real VIN
    const realVin = '1C6JJTAM1ML555123';
    await vaultDb.snapshots.add({
      createdAt: 1000,
      label: '[Demo] Auto-Saved Stock BCM',
      vin: SIMULATOR_VIN,
      ecuId: bcm.id,
      ecuName: bcm.shortName,
      bus: bcm.bus,
      bits: bcm.bits,
      txId: bcm.txId,
      rxId: bcm.rxId,
      scheme: bcm.scheme,
      isFactoryBaseline: true,
      isSimulated: true,
      dids: { '0131': 'FF FF FF FF FF FF' },
    });
    await vaultDb.snapshots.add({
      createdAt: 2000,
      label: 'VehConfig Auto-Locate',
      vin: realVin,
      ecuId: bcm.id,
      ecuName: bcm.shortName,
      bus: bcm.bus,
      bits: bcm.bits,
      txId: bcm.txId,
      rxId: bcm.rxId,
      scheme: bcm.scheme,
      isFactoryBaseline: false,
      isSimulated: false,
      dids: { '0131': 'AA BB CC DD EE FF' },
    });

    const existing = await vaultDb.snapshots.toArray();
    const res = await autoBackupAndApplyDid({
      session,
      ecu: bcm,
      didHex: '0131',
      vin: realVin,
      isSimulated: false,
      existingSnapshots: existing,
      transform: (cur) =>
        encodeLightingDid0131(cur, { ...decodeLightingDid0131(cur), ledHeadlamps: true }),
    });

    expect(res.ok).toBe(true);
    expect(res.autoBackedUp).toBe(true);

    const all = await vaultDb.snapshots.toArray();
    const realFactory = all.find(
      (s) => s.vin === realVin && s.isFactoryBaseline && !isSimulatedSnapshot(s)
    );
    expect(realFactory).toBeDefined();
    expect(realFactory?.dids['0131']).toBe('00 10 04 01 00 00');

    await session.close();
  });

  it('decodes BCM 0x0130 tire circumference (bytes 0-1) accurately', () => {
    const decoded = decodeTireCircumferenceFromDid0130('09 D5 01 75 25 25 00 01');
    expect(decoded).not.toBeNull();
    expect(decoded?.circumferenceMm).toBe(2517);
    expect(decoded?.effectiveDiameterIn).toBeGreaterThan(31.4);
    expect(decoded?.effectiveDiameterIn).toBeLessThan(31.7);
  });

  it('deduplicates repeated Vault JSON imports without cloning snapshots or macros', async () => {
    await vaultDb.snapshots.clear();
    await vaultDb.macros.clear();
    await vaultDb.snapshots.add({
      createdAt: 1700000001234,
      label: 'Factory BCM',
      vin: '1C6JJTAM1ML555123',
      ecuId: 'BCM_C',
      ecuName: 'BCM',
      bus: 'CAN_C',
      bits: 11,
      txId: '620',
      rxId: '504',
      scheme: 'fca_asymmetric',
      isFactoryBaseline: true,
      isSimulated: false,
      dids: { '0130': '09 D5 01 75 25 25 00 01' },
    });

    const json = await exportVaultJson();
    const first = await importVaultJson(json);
    expect(first.snapshotsAdded).toBe(0);
    expect(first.snapshotsSkipped).toBe(1);
    expect(await vaultDb.snapshots.count()).toBe(1);
  });

  it('invalidates ElmSession routing cache on sendManualCommand so ATSH 747 cannot misroute later BCM writes', async () => {
    const txLog: string[] = [];
    const sim = new GladiatorSimTransport({ sgwBypassInstalled: true, replyDelayMs: 0 });
    const session = new ElmSession(sim, {
      onLog: (e) => {
        if (e.direction === 'tx') txLog.push(e.text);
      },
    });
    await session.initialize();

    const bcm = findModuleById('BCM_C');
    const r1 = await session.requestUds(bcm, '220130');
    expect(r1.ok).toBe(true);

    // Manually tamper with ATSH via raw console
    await session.sendManualCommand('ATSH 747');
    const countBefore = txLog.length;

    // Next BCM request MUST re-assert ATSH 620 instead of hitting cached 747!
    const r2 = await session.requestUds(bcm, '220130');
    expect(r2.ok).toBe(true);
    expect(txLog.slice(countBefore)).toContain('ATSH 620');

    await session.close();
  });

  it('polls live Baro PID 0133 for accurate high-altitude Stage 2 boost PSI', async () => {
    expect(decodeMode01BaroKpa([0x41, 0x33, 85])).toBe(85);

    const seaLevelSim = new GladiatorSimTransport({ sgwBypassInstalled: true, replyDelayMs: 0, baroKpa: 101 });
    const mountainSim = new GladiatorSimTransport({ sgwBypassInstalled: true, replyDelayMs: 0, baroKpa: 82 });
    const s1 = new ElmSession(seaLevelSim);
    const s2 = new ElmSession(mountainSim);
    await s1.initialize();
    await s2.initialize();

    const snapSea = await pollEcoDieselFastFrame(s1, true, true);
    const snapMtn = await pollEcoDieselFastFrame(s2, true, true);
    expect(snapSea.baroKpa).toBe(101);
    expect(snapMtn.baroKpa).toBe(82);
    // ~19 kPa lower ambient baro => ~2.7 PSI higher gauge boost at same absolute manifold pressure
    expect((snapMtn.boostPsi ?? 0) - (snapSea.boostPsi ?? 0)).toBeGreaterThan(1.5);

    await s1.close();
    await s2.close();
  });

  it('triggers Oil Temp, DPF Soot, and Alternator alerts and exports extended CSV columns', () => {
    const hotSnap: EcoDieselSnapshot = {
      updatedAt: 1700000000000,
      rpm: 2100,
      speedMph: 65,
      boostPsi: 28,
      intakeTempF: 105,
      coolantF: 212,
      oilTempF: 258,
      transFluidF: 205,
      egt1PreTurboF: 1120,
      egt2DocOutF: 900,
      egt3DpfInF: 850,
      egt4DpfOutF: 780,
      dpfSootPct: 92,
      dpfDiffPsi: 4.1,
      regenActive: true,
      railPressurePsi: 21000,
      engineLoadPct: 75,
      batteryVolts: 12.4,
      odometerMi: 51200,
      odometerSource: 'SAE 01A6',
      baroKpa: 86,
    };

    const alerts = evaluateStage2Alerts(hotSnap);
    expect(alerts.some((a) => a.id === 'oil_crit' && a.severity === 'critical')).toBe(true);
    expect(alerts.some((a) => a.id === 'dpf_crit' && a.severity === 'critical')).toBe(true);
    expect(alerts.some((a) => a.id === 'dpf_diff_warn')).toBe(true);
    expect(alerts.some((a) => a.id === 'alt_warn')).toBe(true);

    const csv = exportTelemetryCsv([{ ...hotSnap, gpsMph: 65.2 }]);
    expect(csv.split('\n')[0]).toContain('egt2_doc_out_f,egt3_dpf_in_f,egt4_dpf_out_f,dpf_diff_psi,regen_active,odometer_mi,baro_kpa');
    expect(csv.split('\n')[1]).toContain(',900,850,780,4.1,1,51200,86');
  });

  it('decodes TPMS RF Hub DTCs, pending/MIL flags, fallback codes, and auto-skips dead IHS pins on stock OBD', async () => {
    expect(describeJeepDtc('C1501-00')?.title).toContain('Left Front');
    expect(describeJeepDtc('C1580-13')?.severity).toBe('warning');
    expect(describeJeepDtc('P0087-00')?.safeToDrive).toBe('stop_now');

    const fb = decodeFallbackDtc('P0301-13');
    expect(fb.system).toContain('Powertrain');
    expect(fb.ftbNote).toContain('Open');

    const dtcs = decodeUds1902Dtcs([0x59, 0x02, 0xff, 0x40, 0x22, 0x28, 0x85]); // active(01) + pending(04) + MIL(80)
    expect(dtcs[0].active).toBe(true);
    expect(dtcs[0].pending).toBe(true);
    expect(dtcs[0].milOn).toBe(true);

    expect(formatModuleDisplayName(findModuleById('ABS'), false)).not.toContain('-0x280');
    expect(formatModuleDisplayName(findModuleById('ABS'), true)).toContain('-0x280');

    const sim = new GladiatorSimTransport({ sgwBypassInstalled: false, replyDelayMs: 0 });
    const session = new ElmSession(sim);
    await session.initialize();

    const streamed: string[] = [];
    const scan = await scanAllGladiatorModules(session, {
      includeCanIhs: true,
      sgwState: 'sgw_inline_readonly',
      onModuleResult: (r) => streamed.push(r.ecu.id),
    });
    expect(streamed.length).toBe(17);
    const radio = scan.find((r) => r.ecu.id === 'RADIO_IHS');
    expect(radio?.skippedReason).toContain('Stock OBD');

    await session.close();
  });

  it('rejects restoreSnapshotToEcu when expectedVin is unknown or mismatches the backup VIN', async () => {
    const sim = new GladiatorSimTransport({ sgwBypassInstalled: true, replyDelayMs: 0 });
    const session = new ElmSession(sim);
    await session.initialize();

    const bcm = findModuleById('BCM_C');
    const truckASnap = {
      createdAt: 1000,
      label: 'Truck A Stock BCM',
      vin: '1C6JJTAM1ML111111',
      ecuId: bcm.id,
      ecuName: bcm.shortName,
      bus: bcm.bus,
      bits: bcm.bits,
      txId: bcm.txId,
      rxId: bcm.rxId,
      scheme: bcm.scheme,
      isFactoryBaseline: true,
      isSimulated: false,
      dids: { '0131': 'FF FF FF FF FF FF' },
    };

    await expect(
      restoreSnapshotToEcu(session, bcm, truckASnap, true, '1C6JJTAM1ML222222')
    ).rejects.toThrow(/VIN mismatch/i);

    await expect(
      restoreSnapshotToEcu(session, bcm, truckASnap, true, null)
    ).rejects.toThrow(/17-char VIN required/i);

    // Matching VIN succeeds cleanly
    const simSnap = { ...truckASnap, vin: SIMULATOR_VIN, isSimulated: true, dids: { '0131': '00 10 04 01 00 00' } };
    const outcomes = await restoreSnapshotToEcu(session, bcm, simSnap, true, SIMULATOR_VIN);
    expect(outcomes).toHaveLength(0); // already matches stock bytes

    await session.close();
  });
});
