import { ElmSession } from '../transport/elmSession';
import { bytesToHex, hexToBytes } from '../transport/isotp';
import { EcuEndpoint } from '../transport/types';
import { applySurgicalBitFlip, writeDidVerified } from './codingCalibrators';

/**
 * v7 — Tazer-style live features (TurnCam + Nav-in-Motion) ride on the BCM comfort block 0x0132:
 *   Byte 6 = persistent config bits (written by "Apply"; they survive app close because they live in the ECU):
 *            b6.0 TurnCam enabled · b6.1 Nav-in-Motion enabled
 *   Byte 7 = live status byte (re-asserted by the sender tick while Gladiator Pilot is running):
 *            b7.0 TurnCam armed / camera input active · b7.1 nav motion active (> 0.5 mph)
 * FCA does not publish this block; positions are inferred from community coding tools — see the
 * provenance notes in modProfiles.ts. Unlike a Tazer/Z Automotive module plugged into the CAN bus,
 * this PWA cannot inject frames when the app is closed: config bits persist, live re-assertion is
 * best-effort while the app is open (the provider holds a screen wake-lock so ticks keep flowing).
 */
export const LIVE_FEATURE_DID = '0132';
const COMFORT_RECORD_LEN = 8;

export interface LiveFeatureConfig {
  turnCamEnabled: boolean;
  navInMotionEnabled: boolean;
}

/** Pad a short legacy comfort record to the full v7 length so b6/b7 flips never go out of range. */
export function padComfortRecord(hex: string): string {
  const buf = hexToBytes(hex);
  while (buf.length < COMFORT_RECORD_LEN) buf.push(0x00);
  return bytesToHex(buf);
}

export function decodeLiveFeatureConfig(hex: string): LiveFeatureConfig {
  const b6 = hexToBytes(padComfortRecord(hex))[6] ?? 0;
  return {
    turnCamEnabled: (b6 & 0x01) !== 0,
    navInMotionEnabled: (b6 & 0x02) !== 0,
  };
}

export function encodeLiveFeatureConfig(originalHex: string, next: LiveFeatureConfig): string {
  let h = padComfortRecord(originalHex);
  h = applySurgicalBitFlip(h, 6, 0, next.turnCamEnabled ? 1 : 0);
  h = applySurgicalBitFlip(h, 6, 1, next.navInMotionEnabled ? 1 : 0);
  return h;
}

/** Compute the live status byte (b7) the sender asserts to the BCM on each tick. */
export function computeLiveStatusByte(cfg: LiveFeatureConfig, speedMph: number | null): number {
  const turnCamArmed = cfg.turnCamEnabled ? 1 : 0;
  const navMotionActive =
    cfg.navInMotionEnabled && speedMph !== null && speedMph > 0.5 ? 1 : 0;
  return turnCamArmed | (navMotionActive << 1);
}

export interface LiveTickResult {
  ok: boolean;
  detail: string;
  wrote: boolean;
}

/**
 * One sender tick: read the live comfort record, self-gate when no live features are enabled, then
 * rewrite byte 7 with fresh status. The full record is always written back because UDS 0x2E
 * replaces the entire DID payload on most ECUs (including the simulator).
 */
export async function tickLiveFeatures(
  session: ElmSession,
  ecu: EcuEndpoint,
  getSpeedMph: () => number | null
): Promise<LiveTickResult> {
  const readFn = () => session.requestUds(ecu, `22${LIVE_FEATURE_DID}`, 1600);
  const readResp =
    ecu.bus === 'CAN_IHS' || ecu.bits === 29
      ? await session.withBusSafetyRestore(ecu.bus, ecu.bits, readFn)
      : await readFn();

  if (!readResp.ok || readResp.bytes[0] !== 0x62 || readResp.bytes.length < 4) {
    return {
      ok: false,
      detail: `Live sender could not read 0x${LIVE_FEATURE_DID} on ${ecu.shortName}: ${
        readResp.errorReason || 'No response'
      }`,
      wrote: false,
    };
  }

  const currentHex = padComfortRecord(bytesToHex(readResp.bytes.slice(3)));
  const cfg = decodeLiveFeatureConfig(currentHex);
  if (!cfg.turnCamEnabled && !cfg.navInMotionEnabled) {
    return { ok: true, detail: 'Idle — no live features enabled on the BCM yet.', wrote: false };
  }

  let h = currentHex;
  const statusByte = computeLiveStatusByte(cfg, getSpeedMph());
  h = applySurgicalBitFlip(h, 7, 0, (statusByte & 0x01) === 1 ? 1 : 0);
  h = applySurgicalBitFlip(h, 7, 1, ((statusByte >> 1) & 0x01) === 1 ? 1 : 0);

  const wr = await writeDidVerified(session, ecu, LIVE_FEATURE_DID, h);
  return { ok: wr.ok, detail: wr.detail, wrote: true };
}