import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { writeDidVerified } from '../lib/gladiator/codingCalibrators';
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

  it('round-trips every v7 bit while leaving untouched nibbles and bytes intact', () => {
    const next = encodeComfortDid0132(SEED_0132, {
      auxSwitchBankEnabled: true,
      seatbeltChimeDisabled: true,
      cargoCamEnabled: true,
      splashThemeId: 3, // SRT Performance
      auxMomentary: [false, false, true, true],
      auxBatteryPowered: [false, true, false, true],
    });

    const bytes = hexToBytes(next);
    expect(bytes).toHaveLength(8);
    expect((bytes[0] ?? 0) & 0x01).toBe(1); // b0.0 Aux bank enabled
    expect((bytes[1] ?? 0) & 0x0f).toBe(0b1100); // b1: Aux3+4 momentary
    expect((bytes[2] ?? 0) & 0x0f).toBe(0b1010); // b2: Aux2+4 battery-powered
    expect((bytes[3] ?? 0) & 0x01).toBe(1); // b3.0 chime silenced
    expect((bytes[4] ?? 0) & 0x07).toBe(3); // b4.0-2: theme SRT (3)
    expect((bytes[5] ?? 0) & 0x01).toBe(1); // b5.0 cargo cam unlocked

    const redecoded = decodeComfortDid0132(next);
    expect(redecoded.auxSwitchBankEnabled).toBe(true);
    expect(redecoded.seatbeltChimeDisabled).toBe(true);
    expect(redecoded.cargoCamEnabled).toBe(true);
    expect(redecoded.splashThemeId).toBe(3);
    expect(redecoded.auxMomentary).toEqual([false, false, true, true]);
    expect(redecoded.auxBatteryPowered).toEqual([false, true, false, true]);
  });

  it('tolerates legacy short comfort records on decode without throwing', () => {
    const legacy = decodeComfortDid0132('00 03');
    expect(legacy.splashThemeId).toBe(0);
    expect(legacy.cargoCamEnabled).toBe(false);
    expect(legacy.auxMomentary).toEqual([true, true, false, false]);
    expect(legacy.auxBatteryPowered).toEqual([false, false, false, false]);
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

  it('pads short records and computes live status bytes purely', () => {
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
    expect(bytes[7] ?? 0).toBe(0x00); // status byte untouched by a config encode
  });

  it('self-gates the sender tick when no live features are configured', async () => {
    const sim = new GladiatorSimTransport({ sgwBypassInstalled: true, replyDelayMs: 0 });
    const session = new ElmSession(sim);
    await session.initialize();

    const bcm = findModuleById('BCM_C');
    const idle = await tickLiveFeatures(session, bcm, () => null);
    expect(idle.ok).toBe(true);
    expect(idle.wrote).toBe(false); // factory seed has no b6 config bits → nothing to assert

    await session.close();
  });

  it('re-asserts byte 7 status for TurnCam and Nav-in-Motion through the full read-modify-write path', async () => {
    const sim = new GladiatorSimTransport({ sgwBypassInstalled: true, replyDelayMs: 0 });
    const session = new ElmSession(sim);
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

    // Rolling at 35 mph: Nav-in-Motion status bit must assert.
    const tickRolling = await tickLiveFeatures(session, bcm, () => 35);
    expect(tickRolling.ok).toBe(true);
    rb = hexToBytes(bytesToHex((await session.requestUds(bcm, '220132', 1400)).bytes.slice(3)));
    expect(((rb[7] ?? 0) >> 1) & 0x01).toBe(1); // nav motion active

    await session.close();
  });
});