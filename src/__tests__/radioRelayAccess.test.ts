import { describe, expect, it } from 'vitest';
import { writeDidVerified } from '../lib/gladiator/codingCalibrators';
import { clearAllGladiatorDtcs, scanAllGladiatorModules } from '../lib/gladiator/dtcEngine';
import { findModuleById } from '../lib/gladiator/moduleCatalog';
import { unlockSgwSoftware } from '../lib/gladiator/sgwUnlock';
import { ElmSession } from '../lib/transport/elmSession';
import { GladiatorSimTransport } from '../lib/transport/gladiatorSimTransport';

/**
 * Infotainment (Uconnect 680→510) access without the 12+8 cable: once the SGW is
 * software-unlocked, ElmSession.ihsViaGateway keeps CAN-IHS endpoints addressed on
 * CAN-C (STP 33) instead of switching to the pins-3&11 bus (STP 53), which the
 * stock OBD port does not wire. Covers relay routing for reads/writes, DTC scan
 * gating without MS-CAN hardware, and DTC clears over the relay.
 */
describe('Uconnect Infotainment Relay Access (software-unlocked SGW, no cable)', () => {
  const newSession = async (): Promise<{ sim: GladiatorSimTransport; session: ElmSession }> => {
    const sim = new GladiatorSimTransport({ sgwBypassInstalled: false, replyDelayMs: 0 });
    const session = new ElmSession(sim);
    await session.initialize();
    return { sim, session };
  };

  it('keeps Uconnect reads and writes on CAN-C (STP 33) once relay mode is enabled', async () => {
    const { session } = await newSession();
    const radio = findModuleById('RADIO_IHS'); // 680→510, natively CAN-IHS

    const result = await unlockSgwSoftware(session);
    expect(result.unlocked).toBe(true);
    session.ihsViaGateway = true; // GladiatorContext sets this on software unlock

    // Read: answered through the SGW relay while staying on the primary bus.
    const vin = await session.requestUds(radio, '22F190');
    expect(vin.ok).toBe(true);
    expect(session.activeBus).toBe('CAN_C'); // no STP 53 excursion — pins 3&11 are dead stock

    // Write: 0x2E passes the SGW gate and lands in the DID store, read-back verified.
    const written = await writeDidVerified(session, radio, 'F190', '4A 47 31 30');
    expect(written.ok).toBe(true);
    expect(written.readBackHex).toBe('4A 47 31 30');
    expect(session.activeBus).toBe('CAN_C');

    await session.close();
  });

  it('scans CAN-IHS modules inline when relay mode is active without pins-3&11 hardware', async () => {
    const { session } = await newSession();
    // Simulate a stock adapter: no MS-CAN pins 3 & 11 wiring.
    if (session.capabilities) session.capabilities.supportsMsCanPins3And11 = false;

    // Without relay mode the IHS fleet is skipped with the hardware requirement note.
    const lockedScan = await scanAllGladiatorModules(session, { includeCanIhs: true });
    const radioLocked = lockedScan.find((r) => r.ecu.id === 'RADIO_IHS');
    expect(radioLocked?.online).toBe(false);
    expect(radioLocked?.skippedReason).toContain('Pins 3 & 11');

    // Software unlock + relay flag: the same scan probes Uconnect inline over CAN-C.
    const result = await unlockSgwSoftware(session);
    expect(result.unlocked).toBe(true);
    session.ihsViaGateway = true;

    const relayScan = await scanAllGladiatorModules(session, { includeCanIhs: true });
    const radioRelay = relayScan.find((r) => r.ecu.id === 'RADIO_IHS');
    expect(radioRelay?.online).toBe(true);
    expect(radioRelay?.skippedReason).toBeUndefined();
    expect(session.activeBus).toBe('CAN_C'); // scan never left the primary bus

    await session.close();
  });

  it('clears Uconnect DTCs over the CAN-C relay without an STP 53 excursion', async () => {
    const { session } = await newSession();
    const radio = findModuleById('RADIO_IHS');

    const result = await unlockSgwSoftware(session);
    expect(result.unlocked).toBe(true);
    session.ihsViaGateway = true;

    // The sim pre-seeds DTC D1 10 08 on the radio (680) — confirm it reads first.
    const before = await session.requestUds(radio, '1902AF');
    expect(before.ok).toBe(true);

    const cleared = await clearAllGladiatorDtcs(session, [radio]);
    expect(cleared[0].cleared).toBe(true);
    expect(session.activeBus).toBe('CAN_C'); // relay path — no bus switch for the clear

    await session.close();
  });
});