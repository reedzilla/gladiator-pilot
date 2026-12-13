import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { writeDidVerified } from '../lib/gladiator/codingCalibrators';
import { pollEcoDieselFastFrame } from '../lib/gladiator/ecodieselPids';
import {
  autoBackupAndApplyDid,
  decodeComfortDid0132,
  encodeComfortDid0132,
  SPLASH_THEME_OPTIONS,
} from '../lib/gladiator/modProfiles';
import {
  computeLiveStatusByte,
  decodeLiveFeatureConfig,
  encodeLiveFeatureConfig,
  padComfortRecord,
  tickLiveFeatures,
} from '../lib/gladiator/liveFeatures';
import { findModuleById } from '../lib/gladiator/moduleCatalog';
import { vaultDb } from '../lib/storage/vaultDb';
import { ElmSession } from '../lib/transport/elmSession';
import { GladiatorSimTransport } from '../lib/transport/gladiatorSimTransport';
import { bytesToHex, hexToBytes } from '../lib/transport/isotp';

/** Factory seed the simulator ships for BCM 0x0132 (v7 layout: Aux1+2 momentary, Aux1 battery, theme Mojave). */
const SEED_0132 = '00 03 01 00 02 00 00 00';

describe('v7 Uconnect Screen Mods — DID 0x0132 Comfort Block & Live Sender', () => {
  it('decodes the simulator factory seed into the extended AuxComfortState profile', () => {
    const decoded = decodeComfortDid0132(SEED_0132);
    expect(decoded.auxSwitchBankEnabled).toBe(false);
    expect(decoded.seatbeltChimeDisabled).toBe(false);
    expect(decoded.cargoCamEnabled).toBe(false);
    expect(decoded.splashThemeId).toBe(2); // seed ships Mojave
    expect(decoded.auxMomentary).toEqual([true, true, false, false]);
    expect(decoded.auxBatteryPowered).toEqual([true, false, false, false]);
  });

  it('round-trips every v7 bit while preserving non-zero untouched nibbles and upper bits', () => {
    const seedWithUpperBits = 'FE F3 F1 FE FA FE FC FC';
    const next = encodeComfortDid0132(seedWithUpperBits, {
      auxSwitchBankEnabled: true,
      seatbeltChimeDisabled: true,
      cargoCamEnabled: true,
      splashThemeId: 3, // SRT Performance
      auxMomentary: [false, false, true, true],
      auxBatteryPowered: [false, true, false, true],
    });

    const bytes = hexToBytes(next);
    expect(bytes).toHaveLength(8);
    expect(bytes[0]).toBe(0xff); // b0.0 set, upper bits 1..7 (0xFE) preserved
    expect(bytes[1]).toBe(0xfc); // b1.0-3 = 0b1100, upper nibble 0xF0 preserved
    expect(bytes[2]).toBe(0xfa); // b2.0-3 = 0b1010, upper nibble 0xF0 preserved
    expect(bytes[3]).toBe(0xff); // b3.0 set, upper bits preserved
    expect(bytes[4]).toBe(0xfb); // b4.0-2 = 3, upper bits 3..7 (0xF8) preserved
    expect(bytes[5]).toBe(0xff); // b5.0 set, upper bits preserved
    expect(bytes[6]).toBe(0xfc); // b6 untouched by comfort encoder
    expect(bytes[7]).toBe(0xfc); // b7 untouched by comfort encoder

    const redecoded = decodeComfortDid0132(next);
    expect(redecoded.auxSwitchBankEnabled).toBe(true);
    expect(redecoded.seatbeltChimeDisabled).toBe(true);
    expect(redecoded.cargoCamEnabled).toBe(true);
    expect(redecoded.splashThemeId).toBe(3);
    expect(redecoded.auxMomentary).toEqual([false, false, true, true]);
    expect(redecoded.auxBatteryPowered).toEqual([false, true, false, true]);
  });

  it('tolerates legacy short comfort records on decode and preserves length on encode', () => {
    const legacy = decodeComfortDid0132('00 03');
    expect(legacy.splashThemeId).toBe(0);
    expect(legacy.cargoCamEnabled).toBe(false);
    expect(legacy.auxMomentary).toEqual([true, true, false, false]);
    expect(legacy.auxBatteryPowered).toEqual([false, false, false, false]);

    // Encoding a 4-byte record touching only bytes 0..3 succeeds without changing DID length.
    const encoded4 = encodeComfortDid0132('00 03 01 00', {
      auxSwitchBankEnabled: true,
      seatbeltChimeDisabled: true,
      cargoCamEnabled: false,
      splashThemeId: 0,
      auxMomentary: [true, false, false, false],
      auxBatteryPowered: [false, true, false, false],
    });
    expect(encoded4).toBe('01 01 02 01');

    // Requesting byte 4/5 features on a 4-byte record throws clearly instead of mutating length.
    expect(() =>
      encodeComfortDid0132('00 03 01 00', {
        ...legacy,
        cargoCamEnabled: true,
      })
    ).toThrow(/4B/);
    expect(() =>
      encodeComfortDid0132('00 03 01 00', {
        ...legacy,
        splashThemeId: 2,
      })
    ).toThrow(/4B/);
  });

  it('auto-backs up the original 8-byte factory record to the Vault on first Apply', async () => {
    await vaultDb.snapshots.clear();
    const sim = new GladiatorSimTransport({ sgwBypassInstalled: true, replyDelayMs: 0 });
    const session = new ElmSession(sim);
    await session.initialize();

    const bcm = findModuleById('BCM_C');
    const res = await autoBackupAndApplyDid({
      session,
      ecu: bcm,
      didHex: '0132',
      vin: '1C6JJTAM0ML000000',
      existingSnapshots: [],
      transform: (cur) =>
        encodeComfortDid0132(cur, {
          auxSwitchBankEnabled: true,
          seatbeltChimeDisabled: false,
          cargoCamEnabled: true,
          splashThemeId: 1, // Rubicon
          auxMomentary: [true, false, false, false],
          auxBatteryPowered: [false, false, false, false],
        }),
    });

    expect(res.ok).toBe(true);
    expect(res.autoBackedUp).toBe(true);

    const savedSnaps = await vaultDb.snapshots.toArray();
    expect(savedSnaps).toHaveLength(1);
    // Vault must hold the ORIGINAL factory bytes, not the modified ones.
    expect(savedSnaps[0].dids['0132']).toBe(SEED_0132);

    const readBack = await session.requestUds(bcm, '220132', 1400);
    expect(readBack.ok).toBe(true);
    const rb = hexToBytes(bytesToHex(readBack.bytes.slice(3)));
    expect((rb[5] ?? 0) & 0x01).toBe(1); // cargo cam written
    expect((rb[4] ?? 0) & 0x07).toBe(1); // Rubicon theme written

    await session.close();
  });

  it('exposes the four splash themes in stable id order', () => {
    expect(SPLASH_THEME_OPTIONS.map((t) => t.id)).toEqual([0, 1, 2, 3]);
    expect(SPLASH_THEME_OPTIONS.some((t) => t.label.includes('Rubicon'))).toBe(true);
    expect(SPLASH_THEME_OPTIONS.some((t) => t.label.includes('Mojave'))).toBe(true);
    expect(SPLASH_THEME_OPTIONS.some((t) => t.label.includes('SRT'))).toBe(true);
  });

  it('pads short records, computes live status bytes purely, and clears byte 7 on disable', () => {
    expect(padComfortRecord('00 03')).toBe('00 03 00 00 00 00 00 00');

    const turnCamOnly = { turnCamEnabled: true, navInMotionEnabled: false };
    expect(computeLiveStatusByte(turnCamOnly, null)).toBe(1); // armed regardless of speed
    expect(computeLiveStatusByte(turnCamOnly, 42)).toBe(1);

    const navOnly = { turnCamEnabled: false, navInMotionEnabled: true };
    expect(computeLiveStatusByte(navOnly, 0.4)).toBe(0); // below the 0.5 mph motion gate
    expect(computeLiveStatusByte(navOnly, null)).toBe(0);
    expect(computeLiveStatusByte(navOnly, 12.5)).toBe(2); // motion bit set

    const enc = encodeLiveFeatureConfig(SEED_0132, {
      turnCamEnabled: true,
      navInMotionEnabled: true,
    });
    const bytes = hexToBytes(enc);
    expect((bytes[6] ?? 0) & 0x03).toBe(0x03); // both config bits set
    expect(bytes[7] ?? 0).toBe(0x00); // status byte untouched when enabling

    // Disabling features must de-assert their corresponding byte 7 live bits while preserving upper bits.
    const latched = '00 03 01 00 02 00 FF FF';
    const disabledAll = hexToBytes(
      encodeLiveFeatureConfig(latched, { turnCamEnabled: false, navInMotionEnabled: false })
    );
    expect(disabledAll[6]).toBe(0xfc); // b6.0 & b6.1 cleared, upper bits preserved
    expect(disabledAll[7]).toBe(0xfc); // b7.0 & b7.1 cleared, upper bits preserved

    // Real-ECU mode (allowPad: false) refuses to extend short <8B records.
    expect(() =>
      encodeLiveFeatureConfig('00 03 01 00 02 00', turnCamOnly, { allowPad: false })
    ).toThrow(/6B/);
  });

  it('self-gates the sender tick when no live features are configured or record is <8B', async () => {
    const sim = new GladiatorSimTransport({ sgwBypassInstalled: true, replyDelayMs: 0 });
    const session = new ElmSession(sim);
    await session.initialize();

    const bcm = findModuleById('BCM_C');
    const idle = await tickLiveFeatures(session, bcm, () => null);
    expect(idle.ok).toBe(true);
    expect(idle.wrote).toBe(false); // factory seed has no b6 config bits → nothing to assert

    // Short legacy 6-byte DID must not be extended via 0x2E.
    sim.setSimulatedDid('0132', [0x00, 0x03, 0x01, 0x00, 0x02, 0x00]);
    const shortRes = await tickLiveFeatures(session, bcm, () => 25);
    expect(shortRes.ok).toBe(true);
    expect(shortRes.wrote).toBe(false);
    const rb = await session.requestUds(bcm, '220132', 1400);
    expect(rb.bytes.slice(3)).toHaveLength(6);

    await session.close();
  });

  it('re-asserts byte 7 on change, skips redundant 0x2E writes when unchanged, and clears stale b7', async () => {
    const sim = new GladiatorSimTransport({ sgwBypassInstalled: true, replyDelayMs: 0 });
    const txLog: string[] = [];
    const session = new ElmSession(sim, {
      onLog: (e) => {
        if (e.direction === 'tx') txLog.push(e.text);
      },
    });
    await session.initialize();

    const bcm = findModuleById('BCM_C');
    // Seed persistent config bits via the same verified write path the UI uses.
    const seedCfg = encodeLiveFeatureConfig(SEED_0132, {
      turnCamEnabled: true,
      navInMotionEnabled: true,
    });
    const wr = await writeDidVerified(session, bcm, '0132', seedCfg);
    expect(wr.ok).toBe(true);

    // Parked: TurnCam armed, Nav-in-Motion gated off at 0 mph.
    const tickParked = await tickLiveFeatures(session, bcm, () => 0);
    expect(tickParked.ok).toBe(true);
    expect(tickParked.wrote).toBe(true);
    let rb = hexToBytes(bytesToHex((await session.requestUds(bcm, '220132', 1400)).bytes.slice(3)));
    expect((rb[6] ?? 0) & 0x03).toBe(0x03); // config bits survive the status rewrite
    expect((rb[7] ?? 0) & 0x01).toBe(1); // TurnCam armed
    expect(((rb[7] ?? 0) >> 1) & 0x01).toBe(0); // nav motion inactive while parked

    // Second tick at 0 mph: byte 7 unchanged -> MUST skip redundant 0x2E NVM write!
    const txCountBefore = txLog.filter((c) => c.startsWith('2E0132')).length;
    const tickUnchanged = await tickLiveFeatures(session, bcm, () => 0);
    expect(tickUnchanged.ok).toBe(true);
    expect(tickUnchanged.wrote).toBe(false);
    expect(txLog.filter((c) => c.startsWith('2E0132')).length).toBe(txCountBefore);

    // Rolling at 35 mph: Nav-in-Motion status bit must assert.
    const tickRolling = await tickLiveFeatures(session, bcm, () => 35);
    expect(tickRolling.ok).toBe(true);
    expect(tickRolling.wrote).toBe(true);
    rb = hexToBytes(bytesToHex((await session.requestUds(bcm, '220132', 1400)).bytes.slice(3)));
    expect(((rb[7] ?? 0) >> 1) & 0x01).toBe(1); // nav motion active

    // If b6 is later cleared externally while b7 is still latched, sender clears b7 once then idles.
    sim.setSimulatedDid('0132', [0x00, 0x03, 0x01, 0x00, 0x02, 0x00, 0x00, 0x03]);
    const tickClear = await tickLiveFeatures(session, bcm, () => 35);
    expect(tickClear.ok).toBe(true);
    expect(tickClear.wrote).toBe(true);
    rb = hexToBytes(bytesToHex((await session.requestUds(bcm, '220132', 1400)).bytes.slice(3)));
    expect(rb[7]).toBe(0x00);

    const tickIdleAfter = await tickLiveFeatures(session, bcm, () => 35);
    expect(tickIdleAfter.ok).toBe(true);
    expect(tickIdleAfter.wrote).toBe(false);

    await session.close();
  });

  it('pauses during passive sniffer, respects low battery floor, and polls Mode 01 0D when speed is stale', async () => {
    const sim = new GladiatorSimTransport({
      sgwBypassInstalled: true,
      vehicleSpeedMph: 28,
      replyDelayMs: 0,
    });
    const session = new ElmSession(sim);
    await session.initialize();

    const bcm = findModuleById('BCM_C');
    const seedCfg = encodeLiveFeatureConfig(SEED_0132, {
      turnCamEnabled: false,
      navInMotionEnabled: true,
    });
    expect((await writeDidVerified(session, bcm, '0132', seedCfg)).ok).toBe(true);

    // 1) Low battery (< 12.0V) blocks the 0x2E status write.
    const lowV = await tickLiveFeatures(session, bcm, () => 28, {
      getBatteryVolts: () => 11.6,
    });
    expect(lowV.ok).toBe(false);
    expect(lowV.wrote).toBe(false);

    // 2) Stale speed (Cockpit unmounted): polls Mode 01 0D live from PCM and asserts b7.1.
    let sampledMph: number | null = null;
    const staleRes = await tickLiveFeatures(session, bcm, () => 0, {
      getBatteryVolts: () => 13.8,
      isSpeedStale: () => true,
      onSpeedSample: (mph) => {
        sampledMph = mph;
      },
    });
    expect(staleRes.ok).toBe(true);
    expect(staleRes.wrote).toBe(true);
    expect(sampledMph).toBeGreaterThan(25);
    const rb = hexToBytes(bytesToHex((await session.requestUds(bcm, '220132', 1400)).bytes.slice(3)));
    expect(((rb[7] ?? 0) >> 1) & 0x01).toBe(1);

    // 3) Passive sniffer running: tick pauses immediately without stopping monitor.
    await session.startPassiveMonitor('CAN_C');
    expect(session.monitoring).toBe(true);
    const duringSniff = await tickLiveFeatures(session, bcm, () => 0);
    expect(duringSniff.ok).toBe(true);
    expect(duringSniff.wrote).toBe(false);
    expect(session.monitoring).toBe(true);

    await session.stopPassiveMonitor();
    await session.close();
  });

  it('serializes concurrent live ticks, Cockpit PCM polling, and Comfort Applies without header interleaving or RMW clobber', async () => {
    await vaultDb.snapshots.clear();
    const sim = new GladiatorSimTransport({ sgwBypassInstalled: true, replyDelayMs: 2 });
    const session = new ElmSession(sim);
    await session.initialize();

    const bcm = findModuleById('BCM_C');
    const seedCfg = encodeLiveFeatureConfig(SEED_0132, {
      turnCamEnabled: true,
      navInMotionEnabled: true,
    });
    expect((await writeDidVerified(session, bcm, '0132', seedCfg)).ok).toBe(true);

    // Launch all three concurrently: background tick (BCM), manual Comfort Apply (BCM 0132), and Cockpit fast poll (PCM/TCM).
    const [tickRes, applyRes, cockpitSnap] = await Promise.all([
      tickLiveFeatures(session, bcm, () => 40),
      autoBackupAndApplyDid({
        session,
        ecu: bcm,
        didHex: '0132',
        vin: '1C6JJTAM0ML000000',
        existingSnapshots: [],
        transform: (cur) =>
          encodeComfortDid0132(cur, {
            auxSwitchBankEnabled: true,
            seatbeltChimeDisabled: true,
            cargoCamEnabled: true,
            splashThemeId: 3,
            auxMomentary: [false, true, false, true],
            auxBatteryPowered: [true, false, true, false],
          }),
      }),
      pollEcoDieselFastFrame(session, false),
    ]);

    expect(tickRes.ok).toBe(true);
    expect(applyRes.ok).toBe(true);
    expect(cockpitSnap.rpm).toBeGreaterThan(600);

    // Final BCM 0x0132 must retain BOTH the Comfort Apply edits AND the Live Sender b6/b7 bits!
    const rb = bytesToHex((await session.requestUds(bcm, '220132', 1400)).bytes.slice(3));
    const comfort = decodeComfortDid0132(rb);
    const live = decodeLiveFeatureConfig(rb);
    expect(comfort.auxSwitchBankEnabled).toBe(true);
    expect(comfort.seatbeltChimeDisabled).toBe(true);
    expect(comfort.cargoCamEnabled).toBe(true);
    expect(comfort.splashThemeId).toBe(3);
    expect(live.turnCamEnabled).toBe(true);
    expect(live.navInMotionEnabled).toBe(true);
    expect((hexToBytes(rb)[7] ?? 0) & 0x03).toBe(0x03);

    await session.close();
  });
});