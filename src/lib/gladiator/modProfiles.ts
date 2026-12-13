import {
  AsBuiltSnapshot,
  isSimulatedSnapshot,
  requestPersistentStorage,
  SIMULATOR_VIN,
  vaultDb,
} from '../storage/vaultDb';
import { ElmSession } from '../transport/elmSession';
import { bytesToHex, hexToBytes } from '../transport/isotp';
import { EcuEndpoint } from '../transport/types';
import {
  applySurgicalBitFlip,
  applySurgicalBytePatch,
  writeDidVerifiedCore,
} from './codingCalibrators';

/**
 * Decode BCM 0x0130 bytes 0–1 (16-bit big-endian tire circumference in mm) into effective loaded diameter (in).
 */
export function decodeTireCircumferenceFromDid0130(hex: string): {
  circumferenceMm: number;
  effectiveDiameterIn: number;
} | null {
  const b = hexToBytes(hex);
  if (b.length < 2) return null;
  const circumferenceMm = (b[0] << 8) | b[1];
  if (circumferenceMm < 1500 || circumferenceMm > 4000) return null;
  const effectiveDiameterIn = Math.round((circumferenceMm / (25.4 * Math.PI)) * 100) / 100;
  return { circumferenceMm, effectiveDiameterIn };
}

export interface QuickModProfile {
  id: 'street' | 'overland' | 'trail';
  label: string;
  subtitle: string;
  tpmsFrontPsi: number;
  tpmsRearPsi: number;
  fogDropOutDisable: boolean;
  seatbeltChimeDisabled: boolean;
}

export const QUICK_MOD_PROFILES: readonly QuickModProfile[] = [
  {
    id: 'street',
    label: 'Street Daily',
    subtitle: '37/37 PSI · Seatbelt chime ON · Fogs normal',
    tpmsFrontPsi: 37,
    tpmsRearPsi: 37,
    fogDropOutDisable: false,
    seatbeltChimeDisabled: false,
  },
  {
    id: 'overland',
    label: 'Overland / Dirt',
    subtitle: '28/28 PSI · Fogs w/ High Beams ON',
    tpmsFrontPsi: 28,
    tpmsRearPsi: 28,
    fogDropOutDisable: true,
    seatbeltChimeDisabled: false,
  },
  {
    id: 'trail',
    label: 'Trail Air-Down',
    subtitle: '15/15 PSI · Fogs w/ High Beams · Belt chime OFF',
    tpmsFrontPsi: 15,
    tpmsRearPsi: 15,
    fogDropOutDisable: true,
    seatbeltChimeDisabled: true,
  },
] as const;

/**
 * ZF 8HP75 Gear Ratios on the 2021 Gladiator 3.0L EcoDiesel:
 * 1st: 4.71, 2nd: 3.14, 3rd: 2.10, 4th: 1.67, 5th: 1.29, 6th: 1.00, 7th: 0.84, 8th: 0.67
 */
export const ZF_8HP75_EIGHTH_GEAR = 0.67;

/**
 * Calculate real GPS speed when speedometer reads `indicatedMph` prior to recalibration,
 * plus 70 MPH 8th-gear highway cruise RPM on the 3.0L EcoDiesel.
 */
export function computeDrivetrainImpact(params: {
  stockDiameterIn?: number;
  newEffectiveDiameterIn: number;
  axleRatio: number;
  indicatedMph?: number;
}): {
  actualGpsMphAt65: number;
  speedoDeltaMph: number;
  rpmAt70Mph8thGear: number;
  inEcoDieselSweetSpot: boolean;
} {
  const stockEffective = (params.stockDiameterIn ?? 31.46) * 0.97;
  const indicated = params.indicatedMph ?? 65;
  const ratio = params.newEffectiveDiameterIn / stockEffective;
  const actualGpsMphAt65 = Math.round(indicated * ratio * 10) / 10;
  const speedoDeltaMph = Math.round((actualGpsMphAt65 - indicated) * 10) / 10;

  // Engine RPM = (MPH * AxleRatio * TransGearRatio * 336.13) / EffectiveTireDiameterIn
  const rpmAt70Mph8thGear = Math.round(
    (70 * params.axleRatio * ZF_8HP75_EIGHTH_GEAR * 336.13) / params.newEffectiveDiameterIn
  );

  // 3.0L V6 EcoDiesel Gen 3 peak torque (442 lb-ft) starts at 1,400 RPM; optimal highway cruise is 1,550–2,050 RPM
  const inEcoDieselSweetSpot = rpmAt70Mph8thGear >= 1550 && rpmAt70Mph8thGear <= 2050;

  return {
    actualGpsMphAt65,
    speedoDeltaMph,
    rpmAt70Mph8thGear,
    inEcoDieselSweetSpot,
  };
}

export interface LightingConfigState {
  ledHeadlamps: boolean;
  ledFogLamps: boolean;
  fogDropOutDisable: boolean; // Keep fogs ON with high beams!
  ledFrontTurns: boolean;
  ledTailLamps: boolean;
  dedicatedDrl: boolean;
}

export function decodeLightingDid0131(hex: string): LightingConfigState {
  const b = hexToBytes(hex);
  const b0 = b[0] ?? 0;
  const b1 = b[1] ?? 0;
  return {
    ledHeadlamps: (b0 & 0x01) !== 0,
    ledFogLamps: (b0 & 0x02) !== 0,
    ledFrontTurns: (b0 & 0x04) !== 0,
    ledTailLamps: (b0 & 0x08) !== 0,
    fogDropOutDisable: (b1 & 0x01) !== 0,
    dedicatedDrl: (b1 & 0x10) !== 0,
  };
}

export function encodeLightingDid0131(originalHex: string, next: LightingConfigState): string {
  let h = originalHex;
  h = applySurgicalBitFlip(h, 0, 0, next.ledHeadlamps ? 1 : 0);
  h = applySurgicalBitFlip(h, 0, 1, next.ledFogLamps ? 1 : 0);
  h = applySurgicalBitFlip(h, 0, 2, next.ledFrontTurns ? 1 : 0);
  h = applySurgicalBitFlip(h, 0, 3, next.ledTailLamps ? 1 : 0);
  h = applySurgicalBitFlip(h, 1, 0, next.fogDropOutDisable ? 1 : 0);
  h = applySurgicalBitFlip(h, 1, 4, next.dedicatedDrl ? 1 : 0);
  return h;
}

/**
 * OEM splash screen / theme choices (BCM 0x0132 byte 4, bits 0-2). FCA does not publish a DID
 * map for this block — the enum order is inferred from community coding tools (JScan/AlfaOBD
 * "Splash Screen" option lists) and the factory Gladiator theme set. If your radio reports a
 * different ID for a theme, remap it here; nothing else hard-codes these numbers.
 */
export const SPLASH_THEME_OPTIONS = [
  { id: 0, label: 'Stock Jeep' },
  { id: 1, label: 'Rubicon' },
  { id: 2, label: 'Mojave' },
  { id: 3, label: 'SRT Performance' },
] as const;

export interface AuxComfortState {
  /** Byte 0 bit 0 — show the OEM Aux Switch 1-4 menu in Uconnect Settings. */
  auxSwitchBankEnabled: boolean;
  /** Byte 3 bit 0 — disable the seat-belt reminder chime. */
  seatbeltChimeDisabled: boolean;
  /** Byte 5 bit 0 — unlock the hidden second camera input (front/cargo cam, e.g. Z Automotive). */
  cargoCamEnabled: boolean;
  /** Byte 4 bits 0-2 — Uconnect + instrument-cluster boot splash theme (see SPLASH_THEME_OPTIONS). */
  splashThemeId: number;
  /** Byte 1 bits 0-3 — Aux 1-4 trigger mode per switch (true = momentary, false = latching). */
  auxMomentary: boolean[];
  /** Byte 2 bits 0-3 — Aux 1-4 power source per switch (true = battery always-hot, false = ignition-switched). */
  auxBatteryPowered: boolean[];
}

/**
 * Decode the BCM 0x0132 Comfort/Trail/Aux block. FCA does not publish this DID map; bit positions
 * are inferred from community coding tools plus the simulator seed comment (v7 extension):
 *   b0.0 Aux bank enable · b1.0-3 Aux1-4 momentary/latching · b2.0-3 Aux1-4 battery/ignition power
 *   b3.0 belt-chime disable · b4.0-2 splash theme ID · b5.0 cargo/front camera input unlock
 * Shorter legacy records decode missing bytes as 0, so pre-v7 (6-byte) ECUs stay compatible.
 */
export function decodeComfortDid0132(hex: string): AuxComfortState {
  const b = hexToBytes(hex);
  const b1 = b[1] ?? 0;
  const b2 = b[2] ?? 0;
  return {
    auxSwitchBankEnabled: ((b[0] ?? 0) & 0x01) !== 0,
    seatbeltChimeDisabled: ((b[3] ?? 0) & 0x01) !== 0,
    cargoCamEnabled: ((b[5] ?? 0) & 0x01) !== 0,
    splashThemeId: (b[4] ?? 0) & 0x07,
    auxMomentary: [0, 1, 2, 3].map((i) => ((b1 >> i) & 0x01) === 1),
    auxBatteryPowered: [0, 1, 2, 3].map((i) => ((b2 >> i) & 0x01) === 1),
  };
}

export function encodeComfortDid0132(originalHex: string, next: AuxComfortState): string {
  const rawBytes = hexToBytes(originalHex);
  const len = rawBytes.length;
  if (len === 0) {
    throw new Error('Cannot encode DID 0x0132: empty record.');
  }

  const theme = Math.max(0, Math.min(7, Math.round(next.splashThemeId ?? 0)));
  if (len <= 1 && (next.auxMomentary ?? []).some(Boolean)) {
    throw new Error(`ECU DID 0x0132 is only ${len}B — cannot write Aux trigger mode (byte 1) without changing DID length.`);
  }
  if (len <= 2 && (next.auxBatteryPowered ?? []).some(Boolean)) {
    throw new Error(`ECU DID 0x0132 is only ${len}B — cannot write Aux power source (byte 2) without changing DID length.`);
  }
  if (len <= 3 && next.seatbeltChimeDisabled) {
    throw new Error(`ECU DID 0x0132 is only ${len}B — cannot write seatbelt chime setting (byte 3) without changing DID length.`);
  }
  if (len <= 4 && theme !== 0) {
    throw new Error(`ECU DID 0x0132 is only ${len}B — cannot write splash theme (byte 4) without changing DID length.`);
  }
  if (len <= 5 && next.cargoCamEnabled) {
    throw new Error(`ECU DID 0x0132 is only ${len}B — cannot enable cargo camera unlock (byte 5) without changing DID length.`);
  }

  let h = bytesToHex(rawBytes);
  h = applySurgicalBitFlip(h, 0, 0, next.auxSwitchBankEnabled ? 1 : 0);
  if (len > 1) {
    for (let i = 0; i < 4; i++) {
      h = applySurgicalBitFlip(h, 1, i, (next.auxMomentary?.[i] ?? false) ? 1 : 0);
    }
  }
  if (len > 2) {
    for (let i = 0; i < 4; i++) {
      h = applySurgicalBitFlip(h, 2, i, (next.auxBatteryPowered?.[i] ?? false) ? 1 : 0);
    }
  }
  if (len > 3) {
    h = applySurgicalBitFlip(h, 3, 0, next.seatbeltChimeDisabled ? 1 : 0);
  }
  if (len > 4) {
    h = applySurgicalBitFlip(h, 4, 0, (theme & 0x01) === 1 ? 1 : 0);
    h = applySurgicalBitFlip(h, 4, 1, ((theme >> 1) & 0x01) === 1 ? 1 : 0);
    h = applySurgicalBitFlip(h, 4, 2, ((theme >> 2) & 0x01) === 1 ? 1 : 0);
  }
  if (len > 5) {
    h = applySurgicalBitFlip(h, 5, 0, next.cargoCamEnabled ? 1 : 0);
  }
  return h;
}

/**
 * Seamless 1-Click Safe Apply Pipeline:
 *  1. Reads current live bytes from `ecu` via `0x22 <DID>`
 *  2. Automatically saves original bytes to `vaultDb` as a VIN-scoped Factory Baseline if none exists yet!
 *     Strictly isolates Demo Truck (`isSimulated`) snapshots from real trucks and ignores non-baseline scans.
 *  3. Computes patched bytes using `transform(liveHex)`
 *  4. Writes via `0x2E` (`writeDidVerifiedCore`) and verifies `0x22` read-back!
 */
export function autoBackupAndApplyDid(params: {
  session: ElmSession;
  ecu: EcuEndpoint;
  didHex: string;
  vin: string;
  existingSnapshots: AsBuiltSnapshot[];
  isSimulated?: boolean;
  transform: (currentHex: string) => string;
}): Promise<{ ok: boolean; detail: string; newHex: string | null; autoBackedUp: boolean }> {
  const { session, ecu, vin, existingSnapshots, transform } = params;
  const cleanDid = params.didHex.replace(/[^0-9A-Fa-f]/g, '').toUpperCase();
  const isSim = params.isSimulated ?? session.transport.kind === 'simulator';
  const normalizedVin = vin?.trim() || (isSim ? SIMULATOR_VIN : 'UNKNOWN_VIN');

  return session.runWriteTransaction(async () => {
    const execute = async () => {
      // Step 1: Read current live bytes
      const readResp = await session.requestUds(ecu, `22${cleanDid}`, 1800);

      if (!readResp.ok || readResp.bytes.length < 4 || readResp.bytes[0] !== 0x62) {
        return {
          ok: false,
          detail: `Could not read current DID 0x${cleanDid} on ${ecu.shortName}: ${
            readResp.errorReason || 'No response'
          }. Map this DID in Backups & Lab first if your trim uses a different address.`,
          newHex: null,
          autoBackedUp: false,
        };
      }

      const currentHex = bytesToHex(readResp.bytes.slice(3));

      // Step 2: VIN-scoped, baseline-only, simulator-isolated Auto-Backup!
      const alreadySaved = existingSnapshots.some(
        (s) =>
          s.isFactoryBaseline === true &&
          isSimulatedSnapshot(s) === isSim &&
          s.vin === normalizedVin &&
          s.txId === ecu.txId &&
          Boolean(s.dids[cleanDid])
      );
      let autoBackedUp = false;
      if (!alreadySaved) {
        await vaultDb.snapshots.add({
          createdAt: Date.now(),
          label: `${isSim ? '[Demo] ' : ''}Auto-Saved Stock ${ecu.shortName} (0x${cleanDid})`,
          vin: normalizedVin,
          ecuId: ecu.id,
          ecuName: ecu.shortName,
          bus: ecu.bus,
          bits: ecu.bits,
          txId: ecu.txId,
          rxId: ecu.rxId,
          scheme: ecu.scheme,
          isFactoryBaseline: true,
          isSimulated: isSim,
          dids: { [cleanDid]: currentHex },
        });
        autoBackedUp = true;
        if (!isSim) {
          requestPersistentStorage().catch(() => undefined);
        }
      }

      // Step 3: Compute surgical byte patch
      let targetHex: string;
      try {
        targetHex = transform(currentHex);
      } catch (err) {
        return {
          ok: false,
          detail: (err as Error).message,
          newHex: null,
          autoBackedUp,
        };
      }

      // Step 4: Write 0x2E + Verify 0x22 Read-Back
      const wr = await writeDidVerifiedCore(session, ecu, cleanDid, targetHex, true, false);
      return {
        ok: wr.ok,
        detail: autoBackedUp ? `Stock bytes backed up automatically · ${wr.detail}` : wr.detail,
        newHex: wr.readBackHex,
        autoBackedUp,
      };
    };

    if (ecu.bus === 'CAN_IHS' || ecu.bits === 29) {
      return session.withBusSafetyRestore(ecu.bus, ecu.bits, execute);
    }
    return execute();
  });
}

export { applySurgicalBytePatch };
