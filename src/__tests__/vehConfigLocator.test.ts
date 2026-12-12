import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { restoreSnapshotToEcu } from '../lib/gladiator/codingCalibrators';
import { findModuleById, resolveActiveBcm } from '../lib/gladiator/moduleCatalog';
import {
  applyVehConfigFeatureChanges,
  autoLocateVehConfigBlocks,
  exportVehConfigStoreJson,
  extractBitCandidatesFromHexPair,
  extractBitCandidatesFromSnapshots,
  matchBroadcastsToDidEntries,
  parseVehConfigStoreJson,
  planVehConfigBitChanges,
  readFeatureStateFromDid,
} from '../lib/gladiator/vehConfigLocator';
import { vaultDb } from '../lib/storage/vaultDb';
import { ElmSession } from '../lib/transport/elmSession';
import { GladiatorSimTransport } from '../lib/transport/gladiatorSimTransport';

describe('VehConfig Broadcast-to-DID Auto-Locator, Bit Finder & Surgical Flipper', () => {
  it('auto-locates VehConfig 3 (CAN-C 3EA) and VehConfig 5 (CAN-IHS 44A fallback) and restores CAN-C', async () => {
    const sim = new GladiatorSimTransport({ sgwBypassInstalled: true, replyDelayMs: 0 });
    const session = new ElmSession(sim);
    await session.initialize();

    const bcm = findModuleById('BCM_C');
    const report = await autoLocateVehConfigBlocks(session, bcm, {
      scope: 'primary',
      perIdTimeoutMs: 120,
      didRanges: [{ start: 0x0138, end: 0x0140 }],
    });

    expect(report.broadcastsHeard).toBe(3);
    expect(report.matchedCount).toBe(3);
    expect(report.warnings).toHaveLength(0);

    // VehConfig 3 (0x3EA) captured on CAN-C -> matched to DID 013C
    expect(report.locatedBlocks.vehConfig3?.didHex).toBe('013C');
    expect(report.locatedBlocks.vehConfig3?.bus).toBe('CAN_C');
    expect(report.locatedBlocks.vehConfig3?.matchType).toBe('exact');

    // VehConfig 5 (0x44A) automatically fell back to CAN-IHS -> matched to DID 013E
    expect(report.locatedBlocks.vehConfig5?.didHex).toBe('013E');
    expect(report.locatedBlocks.vehConfig5?.bus).toBe('CAN_IHS');
    expect(report.locatedBlocks.vehConfig5?.matchType).toBe('exact');

    // VehConfig 2 (0x3E9) captured on CAN-C -> matched to DID 013B
    expect(report.locatedBlocks.vehConfig2?.didHex).toBe('013B');
    expect(report.locatedBlocks.vehConfig2?.bus).toBe('CAN_C');

    // Primary CAN-C 11-bit bus must always be restored!
    expect(session.activeBus).toBe('CAN_C');

    await session.close();
  });

  it('supports 29-bit Continental BCM (18DA40F1 -> 18DAF140) auto-locate and quick Vault snapshot matching', async () => {
    const sim = new GladiatorSimTransport({
      sgwBypassInstalled: true,
      bcm29OnlyMode: true,
      replyDelayMs: 0,
    });
    const session = new ElmSession(sim);
    await session.initialize();

    const bcm29 = await resolveActiveBcm(session);
    expect(bcm29.id).toBe('BCM_29');

    const report = await autoLocateVehConfigBlocks(session, bcm29, {
      scope: 'primary',
      perIdTimeoutMs: 120,
      didRanges: [{ start: 0x013a, end: 0x013f }],
    });

    expect(report.locatedBlocks.vehConfig3?.didHex).toBe('013C');
    expect(report.locatedBlocks.vehConfig5?.didHex).toBe('013E');
    expect(session.activeBus).toBe('CAN_C');

    // Now test instant Quick Match against an already-saved Vault snapshot (no DID range scan needed)
    const quickReport = await autoLocateVehConfigBlocks(session, bcm29, {
      scope: 'primary',
      perIdTimeoutMs: 120,
      reuseSnapshot: {
        createdAt: Date.now(),
        label: 'Saved BCM Baseline',
        vin: '1C6JJTAM0ML000000',
        ecuId: bcm29.id,
        ecuName: bcm29.shortName,
        bus: bcm29.bus,
        bits: bcm29.bits,
        txId: bcm29.txId,
        rxId: bcm29.rxId,
        scheme: bcm29.scheme,
        isFactoryBaseline: true,
        dids: report.discoveredDids,
      },
    });
    expect(quickReport.locatedBlocks.vehConfig3?.didHex).toBe('013C');
    expect(quickReport.locatedBlocks.vehConfig5?.didHex).toBe('013E');

    await session.close();
  });

  it('reports a clean warning when run on stock OBD (SGW inline blocks periodic broadcasts)', async () => {
    const sim = new GladiatorSimTransport({ sgwBypassInstalled: false, replyDelayMs: 0 });
    const session = new ElmSession(sim);
    await session.initialize();

    const bcm = findModuleById('BCM_C');
    const report = await autoLocateVehConfigBlocks(session, bcm, {
      scope: 'primary',
      perIdTimeoutMs: 40,
    });

    expect(report.broadcastsHeard).toBe(0);
    expect(report.matchedCount).toBe(0);
    expect(report.warnings[0]).toContain('12+8');
    expect(session.activeBus).toBe('CAN_C');

    await session.close();
  });

  it('prevents false matches on all-zero broadcasts and supports inner subsequence matching + 01xx ranking', () => {
    const matched = matchBroadcastsToDidEntries(
      [
        {
          blockKey: 'vehConfig7',
          canId: '381',
          bus: 'CAN_C',
          bytes: [0, 0, 0, 0, 0, 0, 0, 0],
        },
        {
          blockKey: 'vehConfig3',
          canId: '3EA',
          bus: 'CAN_C',
          bytes: [0xc1, 0x24, 0x0a, 0x60, 0x18, 0x03, 0x40, 0x00],
        },
        {
          blockKey: 'vehConfig5',
          canId: '44A',
          bus: 'CAN_IHS',
          bytes: [0x20, 0x04, 0x12, 0x00, 0x08, 0x00, 0x02, 0x00],
        },
      ],
      [
        { didHex: '0110', valueHex: '00 00 00 00 00 00 00 00', byteLength: 8, asciiPreview: '' },
        { didHex: 'DE03', valueHex: 'C1 24 0A 60 18 03 40 00', byteLength: 8, asciiPreview: '' },
        { didHex: '013C', valueHex: 'C1 24 0A 60 18 03 40 00', byteLength: 8, asciiPreview: '' },
        {
          didHex: 'DE05',
          valueHex: 'AA BB 20 04 12 00 08 00 02 00 CC',
          byteLength: 11,
          asciiPreview: '',
        },
      ]
    );

    // All-zero broadcast must NOT match DID 0110!
    expect(matched.vehConfig7?.didHex).toBeNull();
    expect(matched.vehConfig7?.matchType).toBe('broadcast_only');

    // Primary 013C ranks above DE03 mirror, while retaining both candidates
    expect(matched.vehConfig3?.didHex).toBe('013C');
    expect(matched.vehConfig3?.candidateDids).toEqual(['013C', 'DE03']);

    // Larger wrapped PROXI DID matches at exact inner byte offset 2!
    expect(matched.vehConfig5?.didHex).toBe('DE05');
    expect(matched.vehConfig5?.offsetInDid).toBe(2);
    expect(matched.vehConfig5?.matchType).toBe('subsequence');
  });

  it('extracts exact Byte/Bit coordinates from Before/After hex pairs and Vault snapshot diffs', () => {
    // Flip Byte[4] Bit 3 (1->0) and Byte[5] Bit 0 (1->0)
    const hexDiff = extractBitCandidatesFromHexPair(
      'C1 24 0A 60 18 03 40 00',
      'C1 24 0A 60 10 02 40 00'
    );
    expect(hexDiff.ok).toBe(true);
    expect(hexDiff.changes).toHaveLength(2);
    expect(hexDiff.changes[0]).toMatchObject({ byteIndex: 4, bitIndex: 3, before: 1, after: 0 });
    expect(hexDiff.changes[1]).toMatchObject({ byteIndex: 5, bitIndex: 0, before: 1, after: 0 });

    // Reject length mismatch cleanly
    const bad = extractBitCandidatesFromHexPair('C1 24', 'C1 24 0A');
    expect(bad.ok).toBe(false);

    // Vault snapshot diff extractor
    const snapChanges = extractBitCandidatesFromSnapshots(
      { dids: { '013E': '20 04 12 00 08 00 02 00' } },
      { dids: { '013E': '20 04 12 00 08 00 03 00' } }
    );
    expect(snapChanges).toHaveLength(1);
    expect(snapChanges[0]).toMatchObject({
      didHex: '013E',
      byteIndex: 6,
      bitIndex: 0,
      before: 0,
      after: 1,
    });
  });

  it('flips TPMS-off (VehConfig 3) & Off-Road Pages (VehConfig 5) with Vault auto-backup, live broadcast sync & Stock Restore', async () => {
    await vaultDb.snapshots.clear();
    const sim = new GladiatorSimTransport({ sgwBypassInstalled: true, replyDelayMs: 0 });
    const session = new ElmSession(sim);
    await session.initialize();

    const bcm = findModuleById('BCM_C');
    const report = await autoLocateVehConfigBlocks(session, bcm, {
      scope: 'primary',
      perIdTimeoutMs: 120,
      didRanges: [{ start: 0x013a, end: 0x013f }],
    });

    const vc3 = report.locatedBlocks.vehConfig3!;
    const vc5 = report.locatedBlocks.vehConfig5!;
    const stockVc3Hex = vc3.didValueHex!;

    // Reject conflicting duplicate bit mapping before writing
    const duplicatePlan = planVehConfigBitChanges(vc3.didHex!, stockVc3Hex, vc3.offsetInDid, [
      {
        featureKey: 'baseTpmPresent',
        coord: { byteIndex: 4, bitIndex: 3, updatedAt: 1 },
        desiredPresent: false,
      },
      {
        featureKey: 'premiumTpmPresent',
        coord: { byteIndex: 4, bitIndex: 3, updatedAt: 1 },
        desiredPresent: false,
      },
    ]);
    expect(duplicatePlan.ok).toBe(false);
    expect(duplicatePlan.error).toContain('same bit');

    // Disable both Base TPM (Byte 4, Bit 3) & Premium TPM (Byte 5, Bit 0) in VehConfig 3 (013C)
    const baseCoord = { byteIndex: 4, bitIndex: 3, enabledValue: 1 as const, updatedAt: Date.now() };
    const premCoord = { byteIndex: 5, bitIndex: 0, enabledValue: 1 as const, updatedAt: Date.now() };
    expect(readFeatureStateFromDid(stockVc3Hex, 0, baseCoord)).toBe(true);
    expect(readFeatureStateFromDid(stockVc3Hex, 0, premCoord)).toBe(true);

    const tpmsRes = await applyVehConfigFeatureChanges({
      session,
      ecu: bcm,
      block: vc3,
      edits: [
        { featureKey: 'baseTpmPresent', coord: baseCoord, desiredPresent: false },
        { featureKey: 'premiumTpmPresent', coord: premCoord, desiredPresent: false },
      ],
      vin: '1C6JJTAM0ML000000',
      existingSnapshots: [],
    });

    expect(tpmsRes.ok).toBe(true);
    expect(tpmsRes.autoBackedUp).toBe(true);
    expect(tpmsRes.newHex).toBe('C1 24 0A 60 10 02 40 00');
    expect(readFeatureStateFromDid(tpmsRes.newHex, 0, baseCoord)).toBe(false);
    expect(readFeatureStateFromDid(tpmsRes.newHex, 0, premCoord)).toBe(false);

    // Live 0x3EA CAN broadcast must now reflect the newly written VehConfig 3 bytes!
    const live3ea = await session.captureBroadcastFrame('CAN_C', '3EA', 120);
    expect(live3ea?.dataBytes).toEqual([0xc1, 0x24, 0x0a, 0x60, 0x10, 0x02, 0x40, 0x00]);

    // Enable Off-Road Pages (Byte 6, Bit 0) in VehConfig 5 (013E)
    const orpCoord = { byteIndex: 6, bitIndex: 0, enabledValue: 1 as const, updatedAt: Date.now() };
    expect(readFeatureStateFromDid(vc5.didValueHex, 0, orpCoord)).toBe(false);

    const orpRes = await applyVehConfigFeatureChanges({
      session,
      ecu: bcm,
      block: vc5,
      edits: [{ featureKey: 'offRoadPagesPresent', coord: orpCoord, desiredPresent: true }],
      vin: '1C6JJTAM0ML000000',
      existingSnapshots: await vaultDb.snapshots.toArray(),
    });
    expect(orpRes.ok).toBe(true);
    expect(orpRes.newHex).toBe('20 04 12 00 08 00 03 00');
    expect(readFeatureStateFromDid(orpRes.newHex, 0, orpCoord)).toBe(true);

    // Verify Factory Baseline snapshots were saved and 1-Tap Restore reverts VehConfig 3 back to stock!
    const snaps = await vaultDb.snapshots.toArray();
    const vc3Snap = snaps.find((s) => s.dids['013C']);
    expect(vc3Snap?.isFactoryBaseline).toBe(true);
    expect(vc3Snap?.dids['013C']).toBe(stockVc3Hex);

    const restored = await restoreSnapshotToEcu(session, bcm, vc3Snap!);
    expect(restored).toHaveLength(1);
    expect(restored[0].ok).toBe(true);
    expect(restored[0].readBackHex).toBe(stockVc3Hex);

    await session.close();
  });

  it('round-trips VehConfig store JSON export and import cleanly', () => {
    const json = exportVehConfigStoreJson({
      schemaVersion: 1,
      vin: '1C6JJTAM0ML000000',
      locatedBlocks: {
        vehConfig3: {
          blockKey: 'vehConfig3',
          canId: '3EA',
          bus: 'CAN_C',
          broadcastHex: 'C1 24 0A 60 18 03 40 00',
          didHex: '013C',
          offsetInDid: 0,
          matchType: 'exact',
          didValueHex: 'C1 24 0A 60 18 03 40 00',
          discoveredAt: 1000,
        },
      },
      bitMappings: {
        baseTpmPresent: { byteIndex: 4, bitIndex: 3, enabledValue: 1, updatedAt: 1000 },
      },
    });
    const parsed = parseVehConfigStoreJson(json);
    expect(parsed.locatedBlocks.vehConfig3?.didHex).toBe('013C');
    expect(parsed.bitMappings.baseTpmPresent?.byteIndex).toBe(4);
    expect(parsed.bitMappings.baseTpmPresent?.bitIndex).toBe(3);
  });
});
