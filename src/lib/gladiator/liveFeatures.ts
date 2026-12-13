import { ElmSession } from '../transport/elmSession';
import { bytesToHex, hexToBytes } from '../transport/isotp';
import { EcuEndpoint } from '../transport/types';
import { applySurgicalBitFlip, writeDidVerifiedCore } from './codingCalibrators';
import { decodeMode01SpeedMph } from './ecodieselPids';
import { findModuleById } from './moduleCatalog';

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

export function encodeLiveFeatureConfig(
  originalHex: string,
  next: LiveFeatureConfig,
  opts: { allowPad?: boolean } = {}
): string {
  const allowPad = opts.allowPad ?? true;
  const rawBytes = hexToBytes(originalHex);
  if (!allowPad && rawBytes.length < COMFORT_RECORD_LEN) {
    throw new Error(
      `BCM DID 0x${LIVE_FEATURE_DID} returned ${rawBytes.length}B (v7 live features require ${COMFORT_RECORD_LEN}B) — refusing to change ECU DID length.`
    );
  }
  let h = allowPad ? padComfortRecord(originalHex) : bytesToHex(rawBytes);
  h = applySurgicalBitFlip(h, 6, 0, next.turnCamEnabled ? 1 : 0);
  h = applySurgicalBitFlip(h, 6, 1, next.navInMotionEnabled ? 1 : 0);
  // De-assert live status bits immediately when a feature is disabled so byte 7 never stays latched ON.
  if (!next.turnCamEnabled) {
    h = applySurgicalBitFlip(h, 7, 0, 0);
  }
  if (!next.navInMotionEnabled) {
    h = applySurgicalBitFlip(h, 7, 1, 0);
  }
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

export interface LiveTickOptions {
  /** Battery voltage getter; skips 0x2E writes below 12.0V KOEO safety floor. */
  getBatteryVolts?: () => number | null;
  /** Returns true when no foreground view (e.g. Cockpit) is actively polling vehicle speed. */
  isSpeedStale?: () => boolean;
  /** Callback to propagate freshly polled Mode 01 0D speed back into app state. */
  onSpeedSample?: (mph: number) => void;
}

/**
 * One sender tick: serialized through `session.runWriteTransaction` so it never races with
 * manual applies/restores, skips passive-sniffer sessions, skips redundant `0x2E` NVM writes
 * when byte 7 already matches, and polls Mode 01 `010D` speed if Nav-in-Motion is enabled while
 * Cockpit polling is unmounted.
 */
export function tickLiveFeatures(
  session: ElmSession,
  ecu: EcuEndpoint,
  getSpeedMph: () => number | null,
  opts: LiveTickOptions = {}
): Promise<LiveTickResult> {
  return session.runWriteTransaction(async (): Promise<LiveTickResult> => {
    if (session.monitoring) {
      return {
        ok: true,
        detail: 'Paused — passive CAN sniffer is active.',
        wrote: false,
      };
    }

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

    const rawPayload = readResp.bytes.slice(3);
    if (rawPayload.length < COMFORT_RECORD_LEN) {
      return {
        ok: true,
        detail: `Idle — BCM 0x${LIVE_FEATURE_DID} is ${rawPayload.length}B (needs ${COMFORT_RECORD_LEN}B for live status byte).`,
        wrote: false,
      };
    }

    const currentHex = bytesToHex(rawPayload);
    const cfg = decodeLiveFeatureConfig(currentHex);

    let speedMph = getSpeedMph();
    if (cfg.navInMotionEnabled && opts.isSpeedStale?.()) {
      const pcm = findModuleById('PCM');
      const spdResp = await session.requestUds(pcm, '010D', 900, 1).catch(() => null);
      if (spdResp?.ok) {
        const freshMph = decodeMode01SpeedMph(spdResp.bytes);
        if (freshMph !== null) {
          speedMph = freshMph;
          opts.onSpeedSample?.(freshMph);
        }
      }
    }

    let h = currentHex;
    const statusByte = computeLiveStatusByte(cfg, speedMph);
    h = applySurgicalBitFlip(h, 7, 0, (statusByte & 0x01) === 1 ? 1 : 0);
    h = applySurgicalBitFlip(h, 7, 1, ((statusByte >> 1) & 0x01) === 1 ? 1 : 0);

    // Avoid redundant 0x2E NVM writes when byte 7 is already in sync (also handles idle-with-00).
    if (h === currentHex) {
      if (!cfg.turnCamEnabled && !cfg.navInMotionEnabled) {
        return { ok: true, detail: 'Idle — no live features enabled on the BCM yet.', wrote: false };
      }
      return {
        ok: true,
        detail: `In sync — 0x${LIVE_FEATURE_DID} b7 already matches (skipped redundant 0x2E write).`,
        wrote: false,
      };
    }

    const volts = opts.getBatteryVolts?.() ?? null;
    if (volts !== null && volts < 12.0) {
      return {
        ok: false,
        detail: `Paused — battery low (${volts.toFixed(1)}V < 12.0V write floor).`,
        wrote: false,
      };
    }

    const wr = await writeDidVerifiedCore(session, ecu, LIVE_FEATURE_DID, h, true, true);
    return { ok: wr.ok, detail: wr.detail, wrote: wr.ok };
  });
}