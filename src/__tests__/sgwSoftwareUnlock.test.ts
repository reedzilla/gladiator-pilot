import { describe, expect, it } from 'vitest';
import { writeDidVerified } from '../lib/gladiator/codingCalibrators';
import { detectSgwState, findModuleById } from '../lib/gladiator/moduleCatalog';
import {
  canWriteThroughSgw,
  computeSgwKey,
  SGW_KEY_ALGORITHMS,
  unlockSgwSoftware,
} from '../lib/gladiator/sgwUnlock';
import { ElmSession } from '../lib/transport/elmSession';
import { GladiatorSimTransport } from '../lib/transport/gladiatorSimTransport';

/**
 * Software Security Gateway Bypass — UDS 0x27 SecurityAccess on the SGW (47E→47F).
 * Verifies the cable-free alternative to the physical 12+8 bypass: seed/key
 * handshake opens the write path on the stock OBD port, while inline+locked
 * behavior stays byte-identical for existing consumers.
 */
describe('Software SGW Bypass (UDS 0x27 SecurityAccess)', () => {
  const newSession = (): { sim: GladiatorSimTransport; session: ElmSession } => {
    const sim = new GladiatorSimTransport({ sgwBypassInstalled: false, replyDelayMs: 0 });
    return { sim, session: new ElmSession(sim) };
  };

  it('keeps stock OBD inline+locked behavior unchanged when no unlock is attempted', async () => {
    const { sim, session } = newSession();
    await session.initialize();

    // SGW still answers on 47E and reports the classic in-line read-only state.
    const sgw = await detectSgwState(session);
    expect(sgw.state).toBe('sgw_inline_readonly');
    expect(sgw.sgwAnswered47E).toBe(true);

    // Write path stays closed: no cable, no software unlock yet.
    expect(sim.writePathOpen).toBe(false);
    expect(sim.softwareUnlocked).toBe(false);

    const blocked = await writeDidVerified(session, findModuleById('BCM_C'), '0130', '0A 95 01 75 1C 1C 00 01');
    expect(blocked.ok).toBe(false);
    expect(blocked.requiresSeedKey27).toBe(true);

    await session.close();
  });

  it('unlocks the SGW over stock OBD with 0x27 and opens writes without the 12+8 cable', async () => {
    const { sim, session } = newSession();
    await session.initialize();

    const result = await unlockSgwSoftware(session);
    expect(result.unlocked).toBe(true);
    expect(result.level).toBe(0x09);
    expect(result.algorithm).toBe(SGW_KEY_ALGORITHMS[0].name); // 'jt-community-v1'
    expect(result.attempts).toHaveLength(1);
    expect(result.attempts[0].outcome).toBe('accepted');

    // Simulator ground truth: write path is now open, device renamed accordingly.
    expect(sim.softwareUnlocked).toBe(true);
    expect(sim.writePathOpen).toBe(true);

    // Extended session + surgical 0x2E write with read-back verification succeed.
    const ext = await session.requestUds(findModuleById('BCM_C'), '1003');
    expect(ext.ok).toBe(true);

    const written = await writeDidVerified(session, findModuleById('BCM_C'), '0130', '0A 95 01 75 1C 1C 00 01');
    expect(written.ok).toBe(true);
    expect(written.readBackHex).toBe('0A 95 01 75 1C 1C 00 01');

    // Re-unlock is idempotent (fresh seed each handshake, gateway stays unlocked).
    const again = await unlockSgwSoftware(session);
    expect(again.unlocked).toBe(true);

    await session.close();
  });

  it('recovers from a wrong-key derivation by falling through the candidate chain', async () => {
    const { sim, session } = newSession();
    await session.initialize();

    // Inject a deliberately wrong derivation ahead of the real chain. The sim
    // validates keys against computeSgwKey (jt-community-v1), so this must draw
    // NRC 0x35 invalidKey before the chain recovers on candidate #1.
    const wrongFirst = {
      name: 'test-wrong-invert',
      provenance: 'unit test fixture — guaranteed mismatch vs. community derivation',
      compute: (seed: readonly number[]) => seed.map((b) => (~b) & 0xff),
    };
    const result = await unlockSgwSoftware(session, { algorithms: [wrongFirst, ...SGW_KEY_ALGORITHMS] });

    expect(result.unlocked).toBe(true);
    expect(result.attempts[0].outcome).toBe('invalid_key');
    expect(result.algorithm).toBe(SGW_KEY_ALGORITHMS[0].name);
    expect(sim.softwareUnlocked).toBe(true);

    await session.close();
  });

  it('routes CAN-IHS ECUs over CAN-C once the SGW is software-unlocked', async () => {
    const { sim, session } = newSession();
    await session.initialize();

    const radio = findModuleById('RADIO_IHS'); // 680→510 lives on CAN-IHS (pins 3 & 11)

    // Before unlock: IHS-only ECUs are invisible from the stock OBD port.
    const before = await session.requestUds(radio, '22F190');
    expect(before.ok).toBe(false);

    const result = await unlockSgwSoftware(session);
    expect(result.unlocked).toBe(true);

    // After unlock: SGW relays IHS traffic over CAN-C (sim routing fallback).
    const after = await session.requestUds(radio, '22F190');
    expect(after.ok).toBe(true);
    expect(after.bytes[0]).toBe(0x62);

    await session.close();
  });

  it('computeSgwKey is deterministic and canWriteThroughSgw gates on the two open states', () => {
    const seed = [0x12, 0x34, 0x56, 0x78];
    const key = computeSgwKey(seed);
    expect(key).toHaveLength(4);
    expect(computeSgwKey(seed)).toEqual(key); // deterministic — same seed, same key
    expect(key.every((b) => Number.isInteger(b) && b >= 0 && b <= 0xff)).toBe(true);
    expect(key).toEqual(SGW_KEY_ALGORITHMS[0].compute(seed));

    expect(canWriteThroughSgw('bypass_active')).toBe(true);
    expect(canWriteThroughSgw('sgw_software_unlocked')).toBe(true);
    expect(canWriteThroughSgw('sgw_inline_readonly')).toBe(false);
    expect(canWriteThroughSgw('unknown')).toBe(false);
  });
});