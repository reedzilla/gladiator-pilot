import { ElmSession } from '../transport/elmSession';
import { EcuEndpoint, SgwState } from '../transport/types';
import { DecodedDtc, decodeUds1902Dtcs } from './dtcEngine';
import { findModuleById } from './moduleCatalog';

/**
 * TPMS diagnostics for the Gladiator JT.
 *
 * ENGINEERING HONESTY: the live-pressure source is BCM DID 0xD112 decoded as four
 * one-byte PSI values (FL, FR, RL, RR). That layout comes from the app's JL/JT
 * architecture model and the simulator — it has NOT been confirmed on a real truck.
 * Everything here therefore:
 *   - never invents a pressure (no reading => null, never a default number),
 *   - keeps the raw reply so the UI can show it,
 *   - reports "the truck did not answer" as its own outcome instead of guessing,
 *   - offers a hand-gauge cross-check so the decode can be confirmed once.
 */

export type CornerKey = 'fl' | 'fr' | 'rl' | 'rr';

export const TPMS_CORNERS: ReadonlyArray<{ key: CornerKey; label: string; axle: 'front' | 'rear' }> = [
  { key: 'fl', label: 'Front Left', axle: 'front' },
  { key: 'fr', label: 'Front Right', axle: 'front' },
  { key: 'rl', label: 'Rear Left', axle: 'rear' },
  { key: 'rr', label: 'Rear Right', axle: 'rear' },
];

export const TPMS_LIVE_DID = 'D112';

/** Plausible cold/hot light-truck tire pressure window. Outside it we refuse to call a byte a pressure. */
export const TPMS_PLAUSIBLE_MIN_PSI = 4;
export const TPMS_PLAUSIBLE_MAX_PSI = 80;

/** FMVSS 138: the low-pressure telltale must come on at or below 25% under placard. */
export const TPMS_WARNING_FRACTION = 0.75;

export type FourCorner<T> = Record<CornerKey, T>;

export interface TpmsReading {
  at: number;
  psi: FourCorner<number | null>;
  rawHex: string;
}

export type TpmsReadOutcome =
  | { kind: 'ok'; reading: TpmsReading }
  | { kind: 'no_answer'; detail: string }
  | { kind: 'unexpected_format'; detail: string; rawHex: string };

function toHex(bytes: readonly number[]): string {
  return bytes.map((b) => (b & 0xff).toString(16).toUpperCase().padStart(2, '0')).join(' ');
}

/** A byte the BCM uses for "no data from this sensor" (0x00 / 0xFF), or anything outside a sane PSI window. */
function byteToPsi(b: number): number | null {
  if (b === 0x00 || b === 0xff) return null;
  if (b < TPMS_PLAUSIBLE_MIN_PSI || b > TPMS_PLAUSIBLE_MAX_PSI) return null;
  return b;
}

/**
 * Decode a positive `62 D1 12 FL FR RL RR` reply. Returns null when the reply is not
 * that exact positive response, so callers can never mistake garbage for pressures.
 */
export function decodeTpmsD112(bytes: readonly number[], at: number): TpmsReading | null {
  if (bytes.length < 7) return null;
  if (bytes[0] !== 0x62 || bytes[1] !== 0xd1 || bytes[2] !== 0x12) return null;
  return {
    at,
    psi: {
      fl: byteToPsi(bytes[3]),
      fr: byteToPsi(bytes[4]),
      rl: byteToPsi(bytes[5]),
      rr: byteToPsi(bytes[6]),
    },
    rawHex: toHex(bytes),
  };
}

/** Read live four-corner pressures from the BCM (read-only `0x22`; works with the SGW in-line). */
export async function readLiveTpms(
  session: ElmSession,
  bcm: EcuEndpoint,
  now: () => number = Date.now
): Promise<TpmsReadOutcome> {
  const run = () => session.requestUds(bcm, `22${TPMS_LIVE_DID}`, 1400);
  const resp =
    bcm.bits === 29 || bcm.bus === 'CAN_IHS'
      ? await session.withBusSafetyRestore(bcm.bus, bcm.bits, run)
      : await run();

  if (!resp.ok) {
    return {
      kind: 'no_answer',
      detail: resp.errorReason || 'BCM did not return live TPMS data',
    };
  }
  const reading = decodeTpmsD112(resp.bytes, now());
  if (!reading) {
    return {
      kind: 'unexpected_format',
      detail: 'BCM answered, but not in the four-corner layout this app expects',
      rawHex: toHex(resp.bytes),
    };
  }
  return { kind: 'ok', reading };
}

export interface TpmsPlacard {
  frontPsi: number;
  rearPsi: number;
}

export const DEFAULT_TPMS_PLACARD: TpmsPlacard = { frontPsi: 36, rearPsi: 36 };

export type CornerStatus =
  | 'ok'
  | 'under' // below placard but above the warning threshold
  | 'low' // at/below the warning threshold — the light is expected to be on
  | 'over'
  | 'no_signal' // BCM has no valid value for this sensor
  | 'maybe_stuck'; // value has not moved while the truck drove and other corners did

export interface CornerAssessment {
  key: CornerKey;
  label: string;
  psi: number | null;
  placardPsi: number;
  warnAtPsi: number;
  deltaPsi: number | null;
  status: CornerStatus;
  note: string;
}

export interface TpmsAssessment {
  corners: CornerAssessment[];
  /** One-line verdict tying the readings to what the dash light is doing. */
  headline: string;
  /** What to do next, most useful first. */
  steps: string[];
  severity: 'good' | 'attention' | 'fault';
}

const UNDER_TOLERANCE_PSI = 2;
const OVER_TOLERANCE_PSI = 8;
const AXLE_MISMATCH_PSI = 4;

export function warningThresholdPsi(placardPsi: number): number {
  return Math.floor(placardPsi * TPMS_WARNING_FRACTION);
}

/**
 * Tracks readings over time so a sensor that never updates can be told apart from
 * one that is simply steady. "Moving time" only accrues while speed >= 15 mph,
 * which is when the wheel sensors transmit regularly.
 */
export class TpmsHistory {
  public static readonly MOVING_MPH = 15;
  /** Minutes of driving with zero change (while another corner changed) before we raise a hint. */
  public static readonly STUCK_MOVING_MS = 12 * 60 * 1000;

  private last: TpmsReading | null = null;
  private lastSampleAt: number | null = null;
  private movingMsSinceChange: FourCorner<number> = { fl: 0, fr: 0, rl: 0, rr: 0 };
  private everChanged: FourCorner<boolean> = { fl: false, fr: false, rl: false, rr: false };
  public sampleCount = 0;

  public get latest(): TpmsReading | null {
    return this.last;
  }

  public add(reading: TpmsReading, speedMph: number | null): void {
    const elapsed = this.lastSampleAt === null ? 0 : Math.max(0, reading.at - this.lastSampleAt);
    const moving = speedMph !== null && speedMph >= TpmsHistory.MOVING_MPH;

    for (const { key } of TPMS_CORNERS) {
      const prev = this.last?.psi[key] ?? null;
      const cur = reading.psi[key];
      if (this.last && prev !== cur) {
        this.movingMsSinceChange[key] = 0;
        if (prev !== null && cur !== null) this.everChanged[key] = true;
      } else if (moving) {
        // Cap a single gap so a long pause between polls cannot fake 12 minutes of driving.
        this.movingMsSinceChange[key] += Math.min(elapsed, 5000);
      }
    }

    this.last = reading;
    this.lastSampleAt = reading.at;
    this.sampleCount++;
  }

  public maybeStuck(key: CornerKey): boolean {
    if (this.movingMsSinceChange[key] < TpmsHistory.STUCK_MOVING_MS) return false;
    if (this.everChanged[key]) return false;
    // Only a hint when at least one OTHER corner did move — otherwise steady pressures are just steady.
    return TPMS_CORNERS.some((c) => c.key !== key && this.everChanged[c.key]);
  }

  public reset(): void {
    this.last = null;
    this.lastSampleAt = null;
    this.movingMsSinceChange = { fl: 0, fr: 0, rl: 0, rr: 0 };
    this.everChanged = { fl: false, fr: false, rl: false, rr: false };
    this.sampleCount = 0;
  }
}

function listLabels(items: CornerAssessment[]): string {
  return items.map((c) => c.label).join(', ');
}

export function assessTpms(
  reading: TpmsReading,
  placard: TpmsPlacard,
  history?: TpmsHistory
): TpmsAssessment {
  const corners: CornerAssessment[] = TPMS_CORNERS.map(({ key, label, axle }) => {
    const placardPsi = axle === 'front' ? placard.frontPsi : placard.rearPsi;
    const warnAtPsi = warningThresholdPsi(placardPsi);
    const psi = reading.psi[key];

    if (psi === null) {
      return {
        key,
        label,
        psi,
        placardPsi,
        warnAtPsi,
        deltaPsi: null,
        status: 'no_signal',
        note: 'No pressure from this sensor',
      };
    }

    const deltaPsi = psi - placardPsi;
    let status: CornerStatus = 'ok';
    let note = 'At placard';
    if (psi <= warnAtPsi) {
      status = 'low';
      note = `At or below the ${warnAtPsi} PSI warning point`;
    } else if (deltaPsi < -UNDER_TOLERANCE_PSI) {
      status = 'under';
      note = `${Math.abs(deltaPsi)} PSI under placard`;
    } else if (deltaPsi > OVER_TOLERANCE_PSI) {
      status = 'over';
      note = `${deltaPsi} PSI over placard`;
    } else if (deltaPsi !== 0) {
      note = `${deltaPsi > 0 ? '+' : ''}${deltaPsi} PSI vs placard`;
    }

    if (status === 'ok' && history?.maybeStuck(key)) {
      status = 'maybe_stuck';
      note = 'Has not changed while driving — other corners have';
    }

    return { key, label, psi, placardPsi, warnAtPsi, deltaPsi, status, note };
  });

  const missing = corners.filter((c) => c.status === 'no_signal');
  const low = corners.filter((c) => c.status === 'low');
  const under = corners.filter((c) => c.status === 'under');
  const over = corners.filter((c) => c.status === 'over');
  const stuck = corners.filter((c) => c.status === 'maybe_stuck');

  const steps: string[] = [];
  let headline: string;
  let severity: TpmsAssessment['severity'];

  if (missing.length === 4) {
    severity = 'fault';
    headline = 'No sensor is reporting a pressure.';
    steps.push(
      'If the truck just woke up, drive above 15 mph for 10–20 minutes — the sensors sleep when parked.',
      'If it stays blank after a drive, the wheels may have no sensors, or the receiver is not hearing them. Read the RF Hub codes below.'
    );
  } else if (missing.length > 0) {
    severity = 'fault';
    headline = `No signal from: ${listLabels(missing)}. This matches a light that flashes about a minute at start-up, then stays on.`;
    steps.push(
      'Drive above 15 mph for 10–20 minutes and re-check; a sleeping sensor wakes up, a broken one stays blank.',
      'Still blank right after a tire install usually means the sensor was damaged on the tire machine. An older sensor can also have a dead battery.',
      'Read the RF Hub codes below to confirm which sensor and why.'
    );
  } else if (low.length > 0) {
    severity = 'fault';
    headline = `Low pressure at: ${listLabels(low)}. This matches a light that is solid from start-up.`;
    steps.push(
      'Air those tires up to the door placard value with the tires cold.',
      'Drive a few miles above 15 mph; the light clears by itself once the truck sees the new pressure.',
      'If one tire keeps dropping, check it for a leak at the bead or valve stem.'
    );
  } else if (under.length > 0 || over.length > 0) {
    severity = 'attention';
    const parts: string[] = [];
    if (under.length) parts.push(`under placard at ${listLabels(under)}`);
    if (over.length) parts.push(`well over placard at ${listLabels(over)}`);
    headline = `All four sensors report, but pressure is ${parts.join(' and ')}. Not low enough to hold the light on.`;
    steps.push('Set all four to the door placard value with the tires cold.');
  } else if (stuck.length > 0) {
    severity = 'attention';
    headline = `All four in range, but ${listLabels(stuck)} has not moved while driving.`;
    steps.push(
      'This is a hint, not a fault: let 3–4 PSI out of that tire and see whether the number follows within a minute or two of driving.',
      'If it does not follow, that sensor has stopped transmitting.'
    );
  } else {
    severity = 'good';
    headline = 'All four sensors report and every tire is in range.';
    steps.push(
      'If the dash light is still on, drive above 15 mph for 10–20 minutes so the truck re-validates all four.',
      'If it stays on after that, read the RF Hub codes below — the cause is not pressure.'
    );
  }

  // Side-to-side mismatch on one axle is worth a line even when both are "in range".
  for (const axle of ['front', 'rear'] as const) {
    const pair = corners.filter(
      (c) => TPMS_CORNERS.find((t) => t.key === c.key)!.axle === axle && c.psi !== null
    );
    if (pair.length === 2 && Math.abs(pair[0].psi! - pair[1].psi!) >= AXLE_MISMATCH_PSI) {
      steps.push(
        `${axle === 'front' ? 'Front' : 'Rear'} tires differ by ${Math.abs(pair[0].psi! - pair[1].psi!)} PSI side to side — even them out.`
      );
    }
  }

  return { corners, headline, steps, severity };
}

export interface GaugeCheckResult {
  compared: number;
  maxDiffPsi: number;
  agrees: boolean;
  summary: string;
}

/** Compare sensor values with hand-gauge values the user typed in. Confirms the decode on a real truck. */
export function compareWithHandGauge(
  reading: TpmsReading,
  gauge: Partial<FourCorner<number>>,
  tolerancePsi = 3
): GaugeCheckResult | null {
  let compared = 0;
  let maxDiffPsi = 0;
  for (const { key } of TPMS_CORNERS) {
    const g = gauge[key];
    const s = reading.psi[key];
    if (g === undefined || !Number.isFinite(g) || s === null) continue;
    compared++;
    maxDiffPsi = Math.max(maxDiffPsi, Math.abs(g - s));
  }
  if (compared === 0) return null;
  const agrees = maxDiffPsi <= tolerancePsi;
  return {
    compared,
    maxDiffPsi,
    agrees,
    summary: agrees
      ? `Sensors agree with your gauge within ${maxDiffPsi} PSI on ${compared} tire${compared > 1 ? 's' : ''}. The live readings can be trusted.`
      : `Sensors and your gauge differ by up to ${maxDiffPsi} PSI. Trust the hand gauge; the live decode may not match this truck.`,
  };
}

export interface TpmsDtcSource {
  ecu: EcuEndpoint;
  reached: boolean;
  skippedReason?: string;
  dtcs: DecodedDtc[];
}

/**
 * Read fault codes from the modules involved in TPMS:
 *  - BCM on CAN-C: readable on the stock port.
 *  - RF Hub (the TPMS receiver) on CAN-IHS: needs the 12+8 bypass cable AND an adapter wired to pins 3 & 11.
 * Read-only (`19 02 AF`). Nothing is cleared or written.
 */
export async function readTpmsRelatedDtcs(
  session: ElmSession,
  bcm: EcuEndpoint,
  sgwState: SgwState
): Promise<TpmsDtcSource[]> {
  const out: TpmsDtcSource[] = [];

  const readOne = async (ecu: EcuEndpoint): Promise<TpmsDtcSource> => {
    const resp = await session.requestUds(ecu, '1902AF', 1500);
    if (!resp.ok) {
      return { ecu, reached: false, skippedReason: resp.errorReason || 'No answer', dtcs: [] };
    }
    return { ecu, reached: true, dtcs: decodeUds1902Dtcs(resp.bytes) };
  };

  out.push(
    bcm.bits === 29 || bcm.bus === 'CAN_IHS'
      ? await session.withBusSafetyRestore(bcm.bus, bcm.bits, () => readOne(bcm))
      : await readOne(bcm)
  );

  const rfHub = findModuleById('RFH_IHS');
  if (session.ihsViaGateway) {
    // Software-unlocked SGW relays CAN-IHS UDS over CAN-C — no 12+8 cable or pins 3 & 11 needed.
    out.push(await readOne(rfHub));
  } else if (!session.capabilities?.supportsMsCanPins3And11) {
    out.push({
      ecu: rfHub,
      reached: false,
      skippedReason: 'Needs the vLinker FD+ (this adapter cannot reach the cabin network)',
      dtcs: [],
    });
  } else if (sgwState !== 'bypass_active') {
    out.push({
      ecu: rfHub,
      reached: false,
      skippedReason: 'Needs the 12+8 bypass cable plugged in',
      dtcs: [],
    });
  } else {
    out.push(await session.withBusSafetyRestore('CAN_IHS', 11, () => readOne(rfHub)));
  }

  return out;
}

export interface TpmsDtcClearResult {
  ecu: EcuEndpoint;
  cleared: boolean;
  detail: string;
}

/**
 * Clear stored diagnostic trouble codes from the modules involved in TPMS using UDS
 * `14 FFFFFF` (ClearDiagnosticInformation — every DTC):
 *  - BCM on CAN-C: works from the stock port once the SGW write path is open.
 *  - RF Hub (the TPMS receiver): same reachability rules as readTpmsRelatedDtcs —
 *    software relay after unlock, or the 12+8 bypass cable with pins 3 & 11 wired.
 *
 * ENGINEERING HONESTY: `FFFFFF` wipes EVERY stored code in each module, not only tire ones,
 * and an active fault (low pressure, dead sensor) sets the light again on the next bus wake /
 * drive cycle. Clearing memory repairs nothing by itself — it only forgets history.
 */
export async function clearTpmsRelatedDtcs(
  session: ElmSession,
  bcm: EcuEndpoint,
  sgwState: SgwState
): Promise<TpmsDtcClearResult[]> {
  const out: TpmsDtcClearResult[] = [];

  const clearOne = async (ecu: EcuEndpoint): Promise<TpmsDtcClearResult> => {
    const resp = await session.requestUds(ecu, '14FFFFFF', 1500);
    if (!resp.ok) {
      return { ecu, cleared: false, detail: resp.errorReason || 'No answer' };
    }
    if (resp.bytes.length === 0 || resp.bytes[0] !== 0x54) {
      return {
        ecu,
        cleared: false,
        detail: `Unexpected reply ${toHex(resp.bytes)} — expected positive 54`,
      };
    }
    return { ecu, cleared: true, detail: 'All stored DTCs cleared (positive 54)' };
  };

  out.push(
    bcm.bits === 29 || bcm.bus === 'CAN_IHS'
      ? await session.withBusSafetyRestore(bcm.bus, bcm.bits, () => clearOne(bcm))
      : await clearOne(bcm)
  );

  const rfHub = findModuleById('RFH_IHS');
  if (session.ihsViaGateway) {
    // Software-unlocked SGW relays CAN-IHS UDS over CAN-C — no 12+8 cable or pins 3 & 11 needed.
    out.push(await clearOne(rfHub));
  } else if (!session.capabilities?.supportsMsCanPins3And11) {
    out.push({
      ecu: rfHub,
      cleared: false,
      detail: 'Needs the vLinker FD+ (this adapter cannot reach the cabin network)',
    });
  } else if (sgwState !== 'bypass_active') {
    out.push({
      ecu: rfHub,
      cleared: false,
      detail: 'Needs the 12+8 bypass cable plugged in',
    });
  } else {
    out.push(await session.withBusSafetyRestore('CAN_IHS', 11, () => clearOne(rfHub)));
  }

  return out;
}

const PLACARD_STORAGE_KEY = 'gladiator_tpms_placard';

export function loadTpmsPlacard(): TpmsPlacard {
  try {
    const raw = localStorage.getItem(PLACARD_STORAGE_KEY);
    if (!raw) return DEFAULT_TPMS_PLACARD;
    const parsed = JSON.parse(raw) as Partial<TpmsPlacard>;
    const ok = (n: unknown): n is number => typeof n === 'number' && n >= 20 && n <= 60;
    return ok(parsed.frontPsi) && ok(parsed.rearPsi)
      ? { frontPsi: parsed.frontPsi, rearPsi: parsed.rearPsi }
      : DEFAULT_TPMS_PLACARD;
  } catch {
    return DEFAULT_TPMS_PLACARD;
  }
}

export function saveTpmsPlacard(placard: TpmsPlacard): void {
  try {
    localStorage.setItem(PLACARD_STORAGE_KEY, JSON.stringify(placard));
  } catch {
    // Private browsing: placard simply won't persist
  }
}
