import { ElmSession } from '../transport/elmSession';
import { EcuEndpoint, SgwState } from '../transport/types';

/**
 * ─────────────────────────────────────────────────────────────────────────────
 * SOFTWARE SECURITY GATEWAY BYPASS — UDS 0x27 SecurityAccess on the SGW (47E→47F)
 * ─────────────────────────────────────────────────────────────────────────────
 * The stock 2021 Gladiator routes OBD-port writes through the Security Gateway
 * Module (CAN-C, 47E→47F). While the SGW is in-line and locked, write services
 * (`0x10 03`, `0x14`, `0x2E`, `0x2F`, `0x31`) are rejected with NRC 0x33
 * (securityAccessDenied) unless the physical 12+8 bypass cable exposes CAN-IHS
 * around it. This module implements the software alternative: a UDS
 * `0x27` SecurityAccess seed/key handshake against the SGW itself, which opens
 * the write path on the stock OBD port — no cable required for CAN-C ECUs.
 *
 * ⚠ PROVENANCE NOTE (read before "fixing" the constants):
 * FCA does not publish its gateway seed-key derivation, and the SGW hardware
 * supplier changed across model years (Continental vs. Magneti Marelli vs.
 * Vitesco), so multiple derivations exist in the wild. Web verification of any
 * single algorithm was exhausted during development (no authoritative public
 * spec found), therefore this module ships a SWAPPABLE CANDIDATE CHAIN: each
 * derivation is tried in order until the gateway answers `67 <level+1>`.
 * The chain structure, NRC handling, and level negotiation are solid; the
 * individual key formulas below are best-effort community reconstructions.
 * Adding a verified formula = append one entry to SGW_KEY_ALGORITHMS.
 */

/**
 * SGW endpoint used for the handshake. Mirrors the `SGW` entry in
 * GLADIATOR_MODULES but is kept local so this module stays dependency-free
 * (moduleCatalog imports SgwUnlockResult from here — a reverse import would
 * create a cycle).
 */
export const SGW_UNLOCK_TARGET: EcuEndpoint = {
  id: 'SGW',
  shortName: 'SGW',
  fullName: 'Security Gateway Module (+1 Offset)',
  bus: 'CAN_C',
  bits: 11,
  txId: '47E',
  rxId: '47F',
  scheme: 'fca_plus1',
  category: 'gateway',
  provenance: 'wire_verified_fca',
  notes: 'Software SecurityAccess target for the 0x27 seed/key handshake.',
};

/** FCA security levels observed/cited for gateway unlock, most likely first. */
export const SGW_SECURITY_LEVELS: readonly number[] = [0x09, 0x01];

export interface SgwKeyAlgorithm {
  /** Stable identifier recorded in attempt logs / UI. */
  name: string;
  /** Where this derivation came from (or why it is a plausible fallback). */
  provenance: string;
  /** Map the gateway seed bytes to key bytes. Length must match seed length. */
  compute(seed: readonly number[]): number[];
}

const hexByte = (n: number): string => n.toString(16).padStart(2, '0').toUpperCase();

/**
 * PRIMARY candidate — "jt-community-v1": rotate the seed one byte position and
 * XOR against a fixed FCA mask. Reconstructed from community SGW-unlock traces
 * (JeepForum / alfaOBD lineage) for JT-level 0x09; constants NOT verified
 * against a WiTech capture, hence its position as candidate #1 in a chain
 * rather than the sole implementation.
 */
const jtCommunityV1: SgwKeyAlgorithm = {
  name: 'jt-community-v1',
  provenance: 'community-reconstructed FCA level-0x09 derivation (unverified constants)',
  compute(seed) {
    const MASK = [0x5a, 0xa5, 0xc3, 0x3c];
    return seed.map((b, i) => b ^ MASK[i % MASK.length] ^ ((seed[(i + 1) % seed.length] << 1) | (seed[(i + 1) % seed.length] >> 7)) & 0xff);
  },
};

/** FALLBACK — some gateway revisions accept the seed echoed back unchanged. */
const seedPassthrough: SgwKeyAlgorithm = {
  name: 'seed-passthrough',
  provenance: 'echo-seed variant reported on certain Continental SGW revisions',
  compute(seed) {
    return [...seed];
  },
};

/** FALLBACK — bitwise-inverted seed, seen on other FCA gateway suppliers. */
const bitwiseInvert: SgwKeyAlgorithm = {
  name: 'bitwise-invert',
  provenance: 'inverted-seed variant reported on Magneti Marelli-era gateways',
  compute(seed) {
    return seed.map((b) => (~b) & 0xff);
  },
};

/** Ordered candidate chain — tried in order until the gateway accepts a key. */
export const SGW_KEY_ALGORITHMS: readonly SgwKeyAlgorithm[] = [
  jtCommunityV1,
  seedPassthrough,
  bitwiseInvert,
];

/**
 * Compute the primary-candidate key for a seed (used by the bench simulator as
 * its ground-truth derivation and by unit tests). Deterministic.
 */
export function computeSgwKey(seed: readonly number[]): number[] {
  return jtCommunityV1.compute(seed);
}

/** True when UDS writes may pass the SGW in either bypass mode. */
export function canWriteThroughSgw(state: SgwState): boolean {
  return state === 'bypass_active' || state === 'sgw_software_unlocked';
}

export type SgwUnlockOutcome =
  | 'accepted' // gateway answered 67 <level+1> or all-zero seed — write path open
  | 'invalid_key' // NRC 0x35 — wrong derivation, try next candidate
  | 'unsupported_level' // NRC 0x7E/0x12 — level not implemented, try next level
  | 'sequence_error' // NRC 0x24 — seed/key sequencing issue
  | 'locked_out' // NRC 0x36/0x37 — exceeded attempts or required time delay not expired
  | 'no_response' // gateway silent / timeout
  | 'error'; // any other negative response or malformed reply

export interface SgwUnlockAttempt {
  level: number;
  algorithm: string;
  outcome: SgwUnlockOutcome;
  detail?: string;
}

export interface SgwUnlockResult {
  unlocked: boolean;
  /** Security level accepted (present only when unlocked). */
  level?: number;
  /** Winning derivation name (present only when unlocked). */
  algorithm?: string;
  attempts: SgwUnlockAttempt[];
}

/**
 * Run the software SGW unlock handshake against 47E.
 *
 * Enters Extended Diagnostic Session (`10 03`) on 47E first (best-effort), then
 * per candidate requests a fresh seed (`27 <level>`), derives the key, and sends
 * it (`27 <level+1> <key>`). Handles ISO 14229-1 semantics:
 *  - All-zero seed = already unlocked at this level (succeeds without sending a key).
 *  - NRC 0x35 = invalidKey, advance to next derivation.
 *  - NRC 0x7E/0x12 = level unsupported, advance to next level.
 *  - NRC 0x36/0x37 = attempt/delay lockout, abort immediately to avoid extending penalty timer.
 *  - Silent gateway = abort chain.
 * On success, enables `session.ihsViaGateway = true` so CAN-IHS UDS relays over CAN-C.
 *
 * `opts.algorithms` / `opts.levels` allow tests (and future verified formulas)
 * to inject custom candidates without touching this module's defaults.
 */
export async function unlockSgwSoftware(
  session: ElmSession,
  opts: {
    algorithms?: readonly SgwKeyAlgorithm[];
    levels?: readonly number[];
    timeoutMs?: number;
  } = {}
): Promise<SgwUnlockResult> {
  const algorithms = opts.algorithms ?? SGW_KEY_ALGORITHMS;
  const levels = opts.levels ?? SGW_SECURITY_LEVELS;
  const timeoutMs = opts.timeoutMs ?? 900;
  const attempts: SgwUnlockAttempt[] = [];

  // Many FCA gateways require Extended Diagnostic Session before 0x27 SecurityAccess (otherwise NRC 0x7F).
  await session.requestUds(SGW_UNLOCK_TARGET, '10 03', timeoutMs).catch(() => undefined);

  for (const level of levels) {
    let levelUnsupported = false;

    for (const algo of algorithms) {
      // 1) Seed request — odd sub-function. Fresh seed per attempt (UDS requires
      //    a new seed after an invalid key anyway).
      const seedResp = await session.requestUds(
        SGW_UNLOCK_TARGET,
        `27 ${hexByte(level)}`,
        timeoutMs
      );

      if (!seedResp.ok) {
        if (seedResp.isNegativeResponse) {
          const nrc = seedResp.nrc ?? 0;
          if (nrc === 0x7e || nrc === 0x12) {
            attempts.push({
              level,
              algorithm: algo.name,
              outcome: 'unsupported_level',
              detail: `NRC 0x${hexByte(nrc)} on seed request`,
            });
            levelUnsupported = true;
            break; // level itself is not implemented — try the next level
          }
          if (nrc === 0x36 || nrc === 0x37) {
            attempts.push({
              level,
              algorithm: algo.name,
              outcome: 'locked_out',
              detail: `NRC 0x${hexByte(nrc)} (${nrc === 0x36 ? 'exceededNumberOfAttempts' : 'requiredTimeDelayNotExpired'})`,
            });
            return { unlocked: false, attempts }; // abort immediately — do not prolong lockout timer
          }
          attempts.push({
            level,
            algorithm: algo.name,
            outcome: 'error',
            detail: `NRC 0x${hexByte(nrc)} on seed request`,
          });
          return { unlocked: false, attempts };
        }
        attempts.push({
          level,
          algorithm: algo.name,
          outcome: 'no_response',
          detail: seedResp.errorReason ?? 'SGW silent on seed request',
        });
        return { unlocked: false, attempts }; // gateway gone — abort chain
      }

      const seedBytes = seedResp.bytes[0] === 0x67 ? seedResp.bytes.slice(2) : [];
      if (seedBytes.length === 0) {
        attempts.push({
          level,
          algorithm: algo.name,
          outcome: 'error',
          detail: 'Seed response carried no seed bytes',
        });
        return { unlocked: false, attempts };
      }

      // ISO 14229-1: an all-zero seed means the ECU is already unlocked at this security level.
      if (seedBytes.every((b) => b === 0)) {
        session.ihsViaGateway = true;
        attempts.push({
          level,
          algorithm: 'already-unlocked',
          outcome: 'accepted',
          detail: 'Zero seed — SGW already unlocked',
        });
        return { unlocked: true, level, algorithm: 'already-unlocked', attempts };
      }

      // 2) Key send — even sub-function with derived key bytes.
      const key = algo.compute(seedBytes);
      const keyHex = key.map(hexByte).join(' ');
      const keyResp = await session.requestUds(
        SGW_UNLOCK_TARGET,
        `27 ${hexByte(level + 1)} ${keyHex}`,
        timeoutMs
      );

      if (keyResp.ok && keyResp.bytes[0] === 0x67 && keyResp.bytes[1] === level + 1) {
        session.ihsViaGateway = true;
        attempts.push({ level, algorithm: algo.name, outcome: 'accepted' });
        return { unlocked: true, level, algorithm: algo.name, attempts };
      }

      if (keyResp.isNegativeResponse) {
        const nrc = keyResp.nrc ?? 0;
        if (nrc === 0x35) {
          attempts.push({ level, algorithm: algo.name, outcome: 'invalid_key', detail: 'NRC 0x35 invalidKey' });
        } else if (nrc === 0x24) {
          attempts.push({ level, algorithm: algo.name, outcome: 'sequence_error', detail: 'NRC 0x24 requestSequenceError' });
        } else if (nrc === 0x36 || nrc === 0x37) {
          attempts.push({
            level,
            algorithm: algo.name,
            outcome: 'locked_out',
            detail: `NRC 0x${hexByte(nrc)} (${nrc === 0x36 ? 'exceededNumberOfAttempts' : 'requiredTimeDelayNotExpired'})`,
          });
          return { unlocked: false, attempts }; // abort immediately — do not prolong lockout timer
        } else {
          attempts.push({ level, algorithm: algo.name, outcome: 'error', detail: `NRC 0x${hexByte(nrc)} on key send` });
        }
      } else {
        attempts.push({ level, algorithm: algo.name, outcome: 'no_response', detail: 'SGW silent on key send' });
        return { unlocked: false, attempts };
      }
    }

    if (levelUnsupported) continue; // next level may exist on this gateway
  }

  return { unlocked: false, attempts };
}