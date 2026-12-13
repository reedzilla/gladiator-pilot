import { AsBuiltSnapshot, SIMULATOR_VIN, vaultDb } from '../storage/vaultDb';
import { ElmSession } from '../transport/elmSession';
import { bytesToHex, hexToBytes } from '../transport/isotp';
import { BusTarget, EcuEndpoint } from '../transport/types';
import { applySurgicalBitFlip } from './codingCalibrators';
import { DidReadEntry, diffSnapshots, scanDidRange } from './didScanner';
import { autoBackupAndApplyDid } from './modProfiles';

export type VehConfigBlockKey =
  | 'vehConfig1'
  | 'vehConfig2'
  | 'vehConfig3'
  | 'vehConfig4'
  | 'vehConfig5'
  | 'vehConfig6'
  | 'vehConfig7'
  | 'vehConfig8';

export type VehConfigFeatureKey =
  | 'baseTpmPresent'
  | 'premiumTpmPresent'
  | 'offRoadPagesPresent'
  | 'offRoadCapable';

export interface VehConfigBlockSpec {
  key: VehConfigBlockKey;
  label: string;
  /** Verified 11-bit FCA PowerNet (Jeep JL/JT) periodic CAN broadcast ID */
  canId: string;
  preferredBus: BusTarget;
  fallbackBus: BusTarget;
  purpose: string;
  priority: 'primary' | 'secondary';
}

export interface VehConfigFeatureSpec {
  key: VehConfigFeatureKey;
  blockKey: VehConfigBlockKey;
  label: string;
  shortLabel: string;
  description: string;
  /** Bit value representing "Present / Yes" (almost universally 1 in FCA VehConfig blocks) */
  defaultEnabledValue: 0 | 1;
}

/**
 * Verified Jeep Wrangler JL / Gladiator JT FCA PowerNet periodic CAN broadcast IDs
 * for BCM Vehicle Configuration (VehConfig 1–8) blocks.
 */
export const VEH_CONFIG_BLOCKS: readonly VehConfigBlockSpec[] = [
  {
    key: 'vehConfig3',
    label: 'VehConfig 3',
    canId: '3EA',
    preferredBus: 'CAN_C',
    fallbackBus: 'CAN_IHS',
    purpose: 'TPMS System Present flags (Base TPM + Premium TPM)',
    priority: 'primary',
  },
  {
    key: 'vehConfig5',
    label: 'VehConfig 5',
    canId: '44A',
    preferredBus: 'CAN_C',
    fallbackBus: 'CAN_IHS',
    purpose: 'Uconnect Off-Road Pages Present flag',
    priority: 'primary',
  },
  {
    key: 'vehConfig2',
    label: 'VehConfig 2',
    canId: '3E9',
    preferredBus: 'CAN_C',
    fallbackBus: 'CAN_IHS',
    purpose: 'Off-Road Capable & trim capability flags',
    priority: 'primary',
  },
  {
    key: 'vehConfig1',
    label: 'VehConfig 1',
    canId: '3E8',
    preferredBus: 'CAN_C',
    fallbackBus: 'CAN_IHS',
    purpose: 'Core chassis, region & body style flags',
    priority: 'secondary',
  },
  {
    key: 'vehConfig4',
    label: 'VehConfig 4',
    canId: '3EB',
    preferredBus: 'CAN_C',
    fallbackBus: 'CAN_IHS',
    purpose: 'Transfer case / driveline config flags',
    priority: 'secondary',
  },
  {
    key: 'vehConfig6',
    label: 'VehConfig 6',
    canId: '44C',
    preferredBus: 'CAN_C',
    fallbackBus: 'CAN_IHS',
    purpose: 'Extended body & interior feature flags',
    priority: 'secondary',
  },
  {
    key: 'vehConfig7',
    label: 'VehConfig 7',
    canId: '381',
    preferredBus: 'CAN_C',
    fallbackBus: 'CAN_IHS',
    purpose: 'Auxiliary vehicle config group 7',
    priority: 'secondary',
  },
  {
    key: 'vehConfig8',
    label: 'VehConfig 8',
    canId: '38A',
    preferredBus: 'CAN_C',
    fallbackBus: 'CAN_IHS',
    purpose: 'Auxiliary vehicle config group 8',
    priority: 'secondary',
  },
] as const;

export const VEH_CONFIG_FEATURES: readonly VehConfigFeatureSpec[] = [
  {
    key: 'baseTpmPresent',
    blockKey: 'vehConfig3',
    label: 'Base TPM System Present',
    shortLabel: 'Base TPM',
    description: 'Set to No (alongside Premium TPM) to disable TPMS dash light & startup popup.',
    defaultEnabledValue: 1,
  },
  {
    key: 'premiumTpmPresent',
    blockKey: 'vehConfig3',
    label: 'Premium TPM System Present',
    shortLabel: 'Premium TPM',
    description: 'Set to No (alongside Base TPM) to disable 4-corner TPMS alerts on Gladiator JT.',
    defaultEnabledValue: 1,
  },
  {
    key: 'offRoadPagesPresent',
    blockKey: 'vehConfig5',
    label: 'Off-Road Pages Present',
    shortLabel: 'Off-Road Pages',
    description: 'Enables the factory Off-Road Pages app on 8.4" Uconnect 4C after 2 sleep/reboot cycles.',
    defaultEnabledValue: 1,
  },
  {
    key: 'offRoadCapable',
    blockKey: 'vehConfig2',
    label: 'Off-Road Capable (Optional)',
    shortLabel: 'Off-Road Capable',
    description: 'Companion VehConfig 2 flag needed on some trims alongside VehConfig 5 for Off-Road Pages.',
    defaultEnabledValue: 1,
  },
] as const;

export interface BitCoordinate {
  /** 0-based byte offset inside the 8-byte VehConfig block (0..7) */
  byteIndex: number;
  /** Bit index inside that byte (7 = MSB .. 0 = LSB) */
  bitIndex: number;
  /** Bit value that means "Yes / Present" (default 1) */
  enabledValue?: 0 | 1;
  sourceNote?: string;
  updatedAt: number;
}

export interface LocatedVehConfigBlock {
  blockKey: VehConfigBlockKey;
  canId: string;
  bus: BusTarget;
  /** 8-byte live broadcast payload captured on the CAN bus */
  broadcastHex: string;
  /** Matched BCM UDS 0x22/0x2E DID (4-char uppercase hex), or null if broadcast captured without DID match */
  didHex: string | null;
  /** Byte offset within the DID payload where the 8-byte VehConfig block begins */
  offsetInDid: number;
  matchType: 'exact' | 'subsequence' | 'manual' | 'broadcast_only';
  /** Full DID hex read from BCM (or live bytes after a verified write) */
  didValueHex: string | null;
  /** Additional DIDs whose payloads also matched (e.g., PROXI mirror DID) */
  candidateDids?: string[];
  discoveredAt: number;
}

export interface VehConfigStoreState {
  schemaVersion: 1;
  vin: string | null;
  locatedBlocks: Partial<Record<VehConfigBlockKey, LocatedVehConfigBlock>>;
  bitMappings: Partial<Record<VehConfigFeatureKey, BitCoordinate>>;
}

export interface CapturedBroadcastBlock {
  blockKey: VehConfigBlockKey;
  canId: string;
  bus: BusTarget;
  bytes: number[];
}

export interface BitCandidateChange {
  byteIndex: number;
  bitIndex: number;
  before: 0 | 1;
  after: 0 | 1;
  beforeByte: number;
  afterByte: number;
}

export interface VehConfigLocateProgress {
  phase: 'listening' | 'scanning_dids' | 'matching';
  detail: string;
  completed: number;
  total: number;
}

export interface VehConfigLocateReport {
  locatedBlocks: Partial<Record<VehConfigBlockKey, LocatedVehConfigBlock>>;
  broadcastsHeard: number;
  matchedCount: number;
  scannedDidCount: number;
  /** Map of all non-empty DIDs discovered during the sweep (can be saved as a Vault snapshot) */
  discoveredDids: Record<string, string>;
  warnings: string[];
}

export interface PlannedBitEdit {
  featureKey: VehConfigFeatureKey;
  coord: BitCoordinate;
  desiredPresent: boolean;
}

export interface VehConfigWritePlan {
  ok: boolean;
  error?: string;
  didHex: string;
  currentDidHex: string;
  nextDidHex: string;
  changed: boolean;
  byteDiffs: Array<{
    byteIndexInDid: number;
    byteIndexInBlock: number;
    beforeByte: number;
    afterByte: number;
    changedBits: Array<{ bit: number; before: 0 | 1; after: 0 | 1 }>;
  }>;
}

const STORAGE_KEY = 'gladiator_pilot_vehconfig_map_v1';

export function getBlockSpec(blockKey: VehConfigBlockKey): VehConfigBlockSpec {
  const found = VEH_CONFIG_BLOCKS.find((b) => b.key === blockKey);
  if (!found) throw new Error(`Unknown VehConfig block "${blockKey}".`);
  return found;
}

export function getFeatureSpec(featureKey: VehConfigFeatureKey): VehConfigFeatureSpec {
  const found = VEH_CONFIG_FEATURES.find((f) => f.key === featureKey);
  if (!found) throw new Error(`Unknown VehConfig feature "${featureKey}".`);
  return found;
}

export function createEmptyVehConfigStore(vin: string | null = null): VehConfigStoreState {
  return {
    schemaVersion: 1,
    vin,
    locatedBlocks: {},
    bitMappings: {},
  };
}

export function loadVehConfigStore(): VehConfigStoreState {
  try {
    if (typeof localStorage === 'undefined') return createEmptyVehConfigStore();
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return createEmptyVehConfigStore();
    const parsed = JSON.parse(raw) as Partial<VehConfigStoreState>;
    if (parsed.schemaVersion !== 1 || typeof parsed !== 'object') {
      return createEmptyVehConfigStore();
    }
    return {
      schemaVersion: 1,
      vin: typeof parsed.vin === 'string' ? parsed.vin : null,
      locatedBlocks: parsed.locatedBlocks && typeof parsed.locatedBlocks === 'object' ? parsed.locatedBlocks : {},
      bitMappings: parsed.bitMappings && typeof parsed.bitMappings === 'object' ? parsed.bitMappings : {},
    };
  } catch {
    return createEmptyVehConfigStore();
  }
}

export function saveVehConfigStore(state: VehConfigStoreState): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Ignore storage quota / private mode failures
  }
}

export function exportVehConfigStoreJson(state: VehConfigStoreState): string {
  return JSON.stringify(
    {
      app: 'gladiator-pilot-vehconfig',
      exportedAt: new Date().toISOString(),
      ...state,
    },
    null,
    2
  );
}

export function parseVehConfigStoreJson(rawJson: string): VehConfigStoreState {
  const parsed = JSON.parse(rawJson) as Partial<VehConfigStoreState & { app?: string }>;
  if (parsed.schemaVersion !== 1) {
    throw new Error('Unsupported or invalid VehConfig mapping JSON file.');
  }
  const cleanBits: Partial<Record<VehConfigFeatureKey, BitCoordinate>> = {};
  if (parsed.bitMappings && typeof parsed.bitMappings === 'object') {
    for (const spec of VEH_CONFIG_FEATURES) {
      const c = parsed.bitMappings[spec.key];
      if (
        c &&
        Number.isInteger(c.byteIndex) &&
        c.byteIndex >= 0 &&
        c.byteIndex <= 7 &&
        Number.isInteger(c.bitIndex) &&
        c.bitIndex >= 0 &&
        c.bitIndex <= 7
      ) {
        cleanBits[spec.key] = {
          byteIndex: c.byteIndex,
          bitIndex: c.bitIndex,
          enabledValue: c.enabledValue === 0 ? 0 : 1,
          sourceNote: typeof c.sourceNote === 'string' ? c.sourceNote : undefined,
          updatedAt: typeof c.updatedAt === 'number' ? c.updatedAt : Date.now(),
        };
      }
    }
  }
  return {
    schemaVersion: 1,
    vin: typeof parsed.vin === 'string' ? parsed.vin : null,
    locatedBlocks:
      parsed.locatedBlocks && typeof parsed.locatedBlocks === 'object' ? parsed.locatedBlocks : {},
    bitMappings: cleanBits,
  };
}

/**
 * Find the first index where `needle` appears contiguously inside `haystack`, or -1.
 */
function findSubsequenceOffset(haystack: readonly number[], needle: readonly number[]): number {
  if (needle.length === 0 || needle.length > haystack.length) return -1;
  outer: for (let i = 0; i <= haystack.length - needle.length; i++) {
    for (let j = 0; j < needle.length; j++) {
      if (haystack[i + j] !== needle[j]) continue outer;
    }
    return i;
  }
  return -1;
}

function isAllZero(bytes: readonly number[]): boolean {
  return bytes.length === 0 || bytes.every((b) => b === 0);
}

/**
 * Pure matching engine: cross-references captured periodic CAN VehConfig broadcasts against
 * UDS `0x22` BCM DID entries (either from a live scan or from an existing Vault snapshot).
 *
 * Safeguards:
 *  - Refuses to match all-zero broadcast frames against empty/zeroed DIDs (prevents false positives).
 *  - Prefers exact full-length matches over inner subsequence matches.
 *  - Prefers primary `01xx` BCM DIDs over `DExx` mirrors when identical payloads appear twice,
 *    while preserving all matching DIDs in `candidateDids`.
 */
export function matchBroadcastsToDidEntries(
  broadcasts: readonly CapturedBroadcastBlock[],
  didEntries: readonly DidReadEntry[],
  nowMs = Date.now()
): Partial<Record<VehConfigBlockKey, LocatedVehConfigBlock>> {
  const parsedDids = didEntries.map((entry) => ({
    didHex: entry.didHex.toUpperCase(),
    valueHex: entry.valueHex,
    bytes: hexToBytes(entry.valueHex),
  }));

  const out: Partial<Record<VehConfigBlockKey, LocatedVehConfigBlock>> = {};

  for (const bc of broadcasts) {
    const broadcastHex = bytesToHex(bc.bytes);

    if (isAllZero(bc.bytes)) {
      out[bc.blockKey] = {
        blockKey: bc.blockKey,
        canId: bc.canId,
        bus: bc.bus,
        broadcastHex,
        didHex: null,
        offsetInDid: 0,
        matchType: 'broadcast_only',
        didValueHex: null,
        discoveredAt: nowMs,
      };
      continue;
    }

    const candidates: Array<{
      didHex: string;
      didValueHex: string;
      offset: number;
      matchType: 'exact' | 'subsequence';
      rankScore: number;
    }> = [];

    for (const d of parsedDids) {
      if (d.bytes.length < bc.bytes.length) continue;
      const offset = findSubsequenceOffset(d.bytes, bc.bytes);
      if (offset < 0) continue;

      const isExact = d.bytes.length === bc.bytes.length && offset === 0;
      const isPrimary01xx = d.didHex.startsWith('01');
      const rankScore = (isExact ? 100 : 10) + (isPrimary01xx ? 5 : 0);

      candidates.push({
        didHex: d.didHex,
        didValueHex: bytesToHex(d.bytes),
        offset,
        matchType: isExact ? 'exact' : 'subsequence',
        rankScore,
      });
    }

    candidates.sort((a, b) => b.rankScore - a.rankScore || a.didHex.localeCompare(b.didHex));

    if (candidates.length > 0) {
      const best = candidates[0];
      out[bc.blockKey] = {
        blockKey: bc.blockKey,
        canId: bc.canId,
        bus: bc.bus,
        broadcastHex,
        didHex: best.didHex,
        offsetInDid: best.offset,
        matchType: best.matchType,
        didValueHex: best.didValueHex,
        candidateDids: candidates.map((c) => c.didHex),
        discoveredAt: nowMs,
      };
    } else {
      out[bc.blockKey] = {
        blockKey: bc.blockKey,
        canId: bc.canId,
        bus: bc.bus,
        broadcastHex,
        didHex: null,
        offsetInDid: 0,
        matchType: 'broadcast_only',
        didValueHex: null,
        discoveredAt: nowMs,
      };
    }
  }

  return out;
}

/**
 * Convert a Vault snapshot's `dids` map into `DidReadEntry[]` so broadcasts can be matched
 * instantly against an already-saved BCM snapshot without re-sweeping 160 DIDs.
 */
export function snapshotToDidEntries(snapshot: Pick<AsBuiltSnapshot, 'dids'>): DidReadEntry[] {
  return Object.entries(snapshot.dids).map(([didHex, valueHex]) => {
    const bytes = hexToBytes(valueHex);
    return {
      didHex: didHex.toUpperCase(),
      valueHex: bytesToHex(bytes),
      byteLength: bytes.length,
      asciiPreview: '',
    };
  });
}

/**
 * Extract every changed `(byteIndex, bitIndex)` between two equal-length hex strings
 * (e.g., an 8-byte VehConfig 3 payload before & after toggling Base/Premium TPM).
 */
export function extractBitCandidatesFromHexPair(
  beforeHex: string,
  afterHex: string
): { ok: boolean; error?: string; changes: BitCandidateChange[]; byteLength: number } {
  const bBytes = hexToBytes(beforeHex);
  const aBytes = hexToBytes(afterHex);

  if (bBytes.length === 0 || aBytes.length === 0) {
    return {
      ok: false,
      error: 'Enter valid even-length hex bytes for both Before and After.',
      changes: [],
      byteLength: 0,
    };
  }
  if (bBytes.length !== aBytes.length) {
    return {
      ok: false,
      error: `Length mismatch: Before has ${bBytes.length} bytes, After has ${aBytes.length} bytes.`,
      changes: [],
      byteLength: Math.min(bBytes.length, aBytes.length),
    };
  }

  const changes: BitCandidateChange[] = [];
  for (let i = 0; i < bBytes.length; i++) {
    if (bBytes[i] === aBytes[i]) continue;
    for (let bit = 7; bit >= 0; bit--) {
      const before = ((bBytes[i] >> bit) & 1) as 0 | 1;
      const after = ((aBytes[i] >> bit) & 1) as 0 | 1;
      if (before !== after) {
        changes.push({
          byteIndex: i,
          bitIndex: bit,
          before,
          after,
          beforeByte: bBytes[i],
          afterByte: aBytes[i],
        });
      }
    }
  }

  return { ok: true, changes, byteLength: bBytes.length };
}

/**
 * Extract bit-level diff candidates across two saved Vault snapshots, optionally filtered to a DID.
 */
export function extractBitCandidatesFromSnapshots(
  beforeSnap: Pick<AsBuiltSnapshot, 'dids'>,
  afterSnap: Pick<AsBuiltSnapshot, 'dids'>,
  filterDidHex?: string
): Array<{
  didHex: string;
  byteIndex: number;
  bitIndex: number;
  before: 0 | 1;
  after: 0 | 1;
  beforeByte: number;
  afterByte: number;
}> {
  const diffs = diffSnapshots(beforeSnap, afterSnap);
  const normalizedFilter = filterDidHex?.replace(/[^0-9A-Fa-f]/g, '').toUpperCase();
  const results: Array<{
    didHex: string;
    byteIndex: number;
    bitIndex: number;
    before: 0 | 1;
    after: 0 | 1;
    beforeByte: number;
    afterByte: number;
  }> = [];

  for (const d of diffs) {
    if (d.status !== 'modified') continue;
    if (normalizedFilter && d.didHex.toUpperCase() !== normalizedFilter) continue;
    for (const bd of d.byteDiffs) {
      if (bd.beforeByte === null || bd.afterByte === null) continue;
      for (const ch of bd.changedBits) {
        results.push({
          didHex: d.didHex.toUpperCase(),
          byteIndex: bd.byteIndex,
          bitIndex: ch.bit,
          before: ch.before,
          after: ch.after,
          beforeByte: bd.beforeByte,
          afterByte: bd.afterByte,
        });
      }
    }
  }

  return results;
}

/**
 * Read a feature's current boolean state ("Present / Yes" vs "No") from live DID bytes.
 */
export function readFeatureStateFromDid(
  didValueHex: string | null | undefined,
  offsetInDid: number,
  coord: BitCoordinate | undefined
): boolean | null {
  if (!didValueHex || !coord) return null;
  const bytes = hexToBytes(didValueHex);
  const absByte = offsetInDid + coord.byteIndex;
  if (absByte < 0 || absByte >= bytes.length) return null;
  if (coord.bitIndex < 0 || coord.bitIndex > 7) return null;
  const bitVal = ((bytes[absByte] >> coord.bitIndex) & 1) as 0 | 1;
  const enabledVal = coord.enabledValue ?? 1;
  return bitVal === enabledVal;
}

/**
 * Compute an exact surgical bit-flip plan on a located VehConfig DID without altering any other bit.
 */
export function planVehConfigBitChanges(
  didHex: string,
  currentDidHex: string,
  offsetInDid: number,
  edits: readonly PlannedBitEdit[]
): VehConfigWritePlan {
  const cleanDid = didHex.replace(/[^0-9A-Fa-f]/g, '').toUpperCase();
  const origBytes = hexToBytes(currentDidHex);
  if (origBytes.length === 0) {
    return {
      ok: false,
      error: `No live bytes available for DID 0x${cleanDid}. Read the DID or run Auto-Locate first.`,
      didHex: cleanDid,
      currentDidHex,
      nextDidHex: currentDidHex,
      changed: false,
      byteDiffs: [],
    };
  }
  if (edits.length === 0) {
    return {
      ok: false,
      error: 'No bit edits specified.',
      didHex: cleanDid,
      currentDidHex: bytesToHex(origBytes),
      nextDidHex: bytesToHex(origBytes),
      changed: false,
      byteDiffs: [],
    };
  }

  // Guard against accidental duplicate byte+bit mapping across two features in the same write
  const seenSlots = new Set<string>();
  let workingHex = bytesToHex(origBytes);

  for (const edit of edits) {
    const absByte = offsetInDid + edit.coord.byteIndex;
    if (absByte < 0 || absByte >= origBytes.length) {
      return {
        ok: false,
        error: `Mapped byte ${edit.coord.byteIndex} (DID offset ${absByte}) is out of range for ${origBytes.length}-byte DID 0x${cleanDid}.`,
        didHex: cleanDid,
        currentDidHex: bytesToHex(origBytes),
        nextDidHex: bytesToHex(origBytes),
        changed: false,
        byteDiffs: [],
      };
    }
    if (edit.coord.bitIndex < 0 || edit.coord.bitIndex > 7) {
      return {
        ok: false,
        error: `Bit index ${edit.coord.bitIndex} must be 0..7.`,
        didHex: cleanDid,
        currentDidHex: bytesToHex(origBytes),
        nextDidHex: bytesToHex(origBytes),
        changed: false,
        byteDiffs: [],
      };
    }
    const slotId = `${absByte}:${edit.coord.bitIndex}`;
    if (seenSlots.has(slotId)) {
      return {
        ok: false,
        error: `Two settings are mapped to the same bit (Byte ${edit.coord.byteIndex} · Bit ${edit.coord.bitIndex}). Assign distinct bits before writing.`,
        didHex: cleanDid,
        currentDidHex: bytesToHex(origBytes),
        nextDidHex: bytesToHex(origBytes),
        changed: false,
        byteDiffs: [],
      };
    }
    seenSlots.add(slotId);

    const enabledVal: 0 | 1 = edit.coord.enabledValue ?? 1;
    const disabledVal: 0 | 1 = enabledVal === 1 ? 0 : 1;
    const targetBit: 0 | 1 = edit.desiredPresent ? enabledVal : disabledVal;
    workingHex = applySurgicalBitFlip(workingHex, absByte, edit.coord.bitIndex, targetBit);
  }

  const nextBytes = hexToBytes(workingHex);
  const byteDiffs: VehConfigWritePlan['byteDiffs'] = [];
  for (let i = 0; i < origBytes.length; i++) {
    if (origBytes[i] === nextBytes[i]) continue;
    const changedBits: Array<{ bit: number; before: 0 | 1; after: 0 | 1 }> = [];
    for (let bit = 7; bit >= 0; bit--) {
      const before = ((origBytes[i] >> bit) & 1) as 0 | 1;
      const after = ((nextBytes[i] >> bit) & 1) as 0 | 1;
      if (before !== after) {
        changedBits.push({ bit, before, after });
      }
    }
    byteDiffs.push({
      byteIndexInDid: i,
      byteIndexInBlock: i - offsetInDid,
      beforeByte: origBytes[i],
      afterByte: nextBytes[i],
      changedBits,
    });
  }

  return {
    ok: true,
    didHex: cleanDid,
    currentDidHex: bytesToHex(origBytes),
    nextDidHex: workingHex,
    changed: byteDiffs.length > 0,
    byteDiffs,
  };
}

/**
 * End-to-End VehConfig Auto-Locator:
 *  1. Captures live periodic CAN broadcast frames for target VehConfig blocks (`3EA`, `44A`, `3E9`, ...)
 *     using hardware-filtered `ATCRA <canId>` single-ID capture (prevents BLE `BUFFER FULL` on 500k CAN-C!).
 *     Automatically checks `CAN_IHS` fallback on `vLinker FD+` if a block wasn't heard on `CAN_C`.
 *  2. Sweeps BCM UDS `0x22` config ranges (`0100–017F` and `DE00–DE1F`) — or reuses a saved Vault snapshot
 *     when `reuseSnapshot` is supplied.
 *  3. Cross-matches every captured 8-byte broadcast payload against the BCM DIDs to locate the exact
 *     writable DID and byte offset on this specific truck.
 */
export async function autoLocateVehConfigBlocks(
  session: ElmSession,
  bcmEcu: EcuEndpoint,
  options: {
    scope?: 'primary' | 'all';
    perIdTimeoutMs?: number;
    didRanges?: Array<{ start: number; end: number }>;
    reuseSnapshot?: AsBuiltSnapshot | null;
    signal?: AbortSignal;
    onProgress?: (progress: VehConfigLocateProgress) => void;
  } = {}
): Promise<VehConfigLocateReport> {
  const scope = options.scope ?? 'primary';
  const perIdTimeoutMs = options.perIdTimeoutMs ?? 1500;
  const targetSpecs =
    scope === 'all'
      ? VEH_CONFIG_BLOCKS
      : VEH_CONFIG_BLOCKS.filter((b) => b.priority === 'primary');
  const didRanges = options.didRanges ?? [
    { start: 0x0100, end: 0x017f },
    { start: 0xde00, end: 0xde1f },
  ];

  const canTryIhs = Boolean(session.capabilities?.supportsMsCanPins3And11);
  const warnings: string[] = [];
  const captured: CapturedBroadcastBlock[] = [];

  // Phase 1: Targeted single-ID CAN broadcast capture
  for (let idx = 0; idx < targetSpecs.length; idx++) {
    if (options.signal?.aborted) break;
    const spec = targetSpecs[idx];

    options.onProgress?.({
      phase: 'listening',
      detail: `Listening on CAN-C for ${spec.label} (0x${spec.canId})...`,
      completed: idx,
      total: targetSpecs.length,
    });

    let frame = await session.captureBroadcastFrame(
      spec.preferredBus,
      spec.canId,
      perIdTimeoutMs,
      options.signal
    );

    if (!frame && !options.signal?.aborted && canTryIhs && spec.fallbackBus !== spec.preferredBus) {
      options.onProgress?.({
        phase: 'listening',
        detail: `Checking CAN-IHS fallback for ${spec.label} (0x${spec.canId})...`,
        completed: idx,
        total: targetSpecs.length,
      });
      frame = await session.captureBroadcastFrame(
        spec.fallbackBus,
        spec.canId,
        perIdTimeoutMs,
        options.signal
      );
    }

    if (frame && frame.dataBytes.length > 0) {
      captured.push({
        blockKey: spec.key,
        canId: spec.canId,
        bus: frame.bus,
        bytes: frame.dataBytes,
      });
    }
  }

  if (captured.length === 0) {
    warnings.push(
      'No periodic VehConfig broadcast frames were heard. Confirm Ignition is ON (RUN) and the 12+8 cable is plugged in (the factory SGW does not pass raw periodic bus broadcasts to the stock OBD port).'
    );
    return {
      locatedBlocks: {},
      broadcastsHeard: 0,
      matchedCount: 0,
      scannedDidCount: 0,
      discoveredDids: {},
      warnings,
    };
  }

  // Phase 2: Gather BCM UDS 0x22 DIDs (either from live sweep or an existing Vault snapshot)
  let didEntries: DidReadEntry[] = [];
  const discoveredDids: Record<string, string> = {};

  if (options.reuseSnapshot) {
    didEntries = snapshotToDidEntries(options.reuseSnapshot);
    for (const e of didEntries) {
      discoveredDids[e.didHex] = e.valueHex;
    }
  } else {
    const totalDids = didRanges.reduce((acc, r) => acc + Math.abs(r.end - r.start) + 1, 0);
    let scannedSoFar = 0;

    for (const range of didRanges) {
      if (options.signal?.aborted) break;
      const rangeSize = Math.abs(range.end - range.start) + 1;
      const hits = await scanDidRange(session, bcmEcu, range.start, range.end, {
        signal: options.signal,
        onProgress: (didHex, idx) => {
          options.onProgress?.({
            phase: 'scanning_dids',
            detail: `Scanning ${bcmEcu.shortName} DID 0x${didHex}...`,
            completed: scannedSoFar + idx,
            total: totalDids,
          });
        },
      });
      scannedSoFar += rangeSize;
      didEntries.push(...hits);
    }

    for (const e of didEntries) {
      discoveredDids[e.didHex] = e.valueHex;
    }
  }

  // Phase 3: Cross-match broadcasts to BCM DIDs
  options.onProgress?.({
    phase: 'matching',
    detail: `Matching ${captured.length} broadcast block(s) against ${didEntries.length} BCM DID(s)...`,
    completed: 1,
    total: 1,
  });

  const locatedBlocks = matchBroadcastsToDidEntries(captured, didEntries);
  const matchedCount = Object.values(locatedBlocks).filter((b) => Boolean(b?.didHex)).length;

  if (matchedCount < captured.length) {
    const unmatched = Object.values(locatedBlocks)
      .filter((b) => b && !b.didHex)
      .map((b) => `${getBlockSpec(b!.blockKey).label} (0x${b!.canId})`)
      .join(', ');
    warnings.push(
      `Captured ${unmatched}, but no matching DID appeared in the scanned range. Try a wider BCM scan in Backups & Lab (e.g. 0100–01FF or DE00–DEFF) and run "Quick Match Vault".`
    );
  }

  return {
    locatedBlocks,
    broadcastsHeard: captured.length,
    matchedCount,
    scannedDidCount: didEntries.length,
    discoveredDids,
    warnings,
  };
}

/**
 * Safely apply one or more mapped bit edits to a located VehConfig block:
 *  - Auto-backs up stock factory bytes to IndexedDB Vault (`isFactoryBaseline: true`)
 *  - Patches ONLY the target bit(s) inside the live `0x22` bytes
 *  - Writes via `0x10 03` + `0x2E` and verifies via mandatory `0x22` read-back
 */
export async function applyVehConfigFeatureChanges(params: {
  session: ElmSession;
  ecu: EcuEndpoint;
  block: LocatedVehConfigBlock;
  edits: readonly PlannedBitEdit[];
  vin: string;
  existingSnapshots: AsBuiltSnapshot[];
}): Promise<{
  ok: boolean;
  detail: string;
  newHex: string | null;
  autoBackedUp: boolean;
  alreadyAtTarget?: boolean;
}> {
  const { session, ecu, block, edits, vin, existingSnapshots } = params;
  if (!block.didHex) {
    return {
      ok: false,
      detail: `${getBlockSpec(block.blockKey).label} has no matched DID yet. Run Auto-Locate first.`,
      newHex: null,
      autoBackedUp: false,
    };
  }

  let alreadyAtTarget = false;
  const res = await autoBackupAndApplyDid({
    session,
    ecu,
    didHex: block.didHex,
    vin,
    existingSnapshots,
    transform: (liveHex) => {
      const plan = planVehConfigBitChanges(block.didHex!, liveHex, block.offsetInDid, edits);
      if (!plan.ok) {
        throw new Error(plan.error || 'Invalid VehConfig bit plan.');
      }
      if (!plan.changed) {
        alreadyAtTarget = true;
      }
      return plan.nextDidHex;
    },
  });

  if (res.ok && alreadyAtTarget) {
    return {
      ...res,
      alreadyAtTarget: true,
      detail: `DID 0x${block.didHex} bits were already set to the target state (verified via 0x22 read-back).`,
    };
  }

  return res;
}

/**
 * Save a newly scanned BCM DID set as a timestamped Vault snapshot for future diffing/matching.
 */
export async function saveDiscoverySnapshotToVault(params: {
  ecu: EcuEndpoint;
  vin?: string | null;
  dids: Record<string, string>;
  label?: string;
  isSimulated?: boolean;
}): Promise<number | null> {
  const entries = Object.keys(params.dids);
  if (entries.length === 0) return null;
  const cleanVin = params.vin?.trim() || '';
  const isSimulated = params.isSimulated ?? cleanVin === SIMULATOR_VIN;
  const vin = cleanVin || (isSimulated ? SIMULATOR_VIN : 'UNKNOWN_VIN');
  const id = await vaultDb.snapshots.add({
    createdAt: Date.now(),
    label: params.label || `VehConfig Auto-Locate (${entries.length} BCM DIDs)`,
    vin,
    ecuId: params.ecu.id,
    ecuName: params.ecu.shortName,
    bus: params.ecu.bus,
    bits: params.ecu.bits,
    txId: params.ecu.txId,
    rxId: params.ecu.rxId,
    scheme: params.ecu.scheme,
    isFactoryBaseline: false,
    isSimulated,
    dids: params.dids,
  });
  return id ?? null;
}
