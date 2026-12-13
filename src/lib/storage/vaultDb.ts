import Dexie, { type EntityTable } from 'dexie';
import { AddressingBits, BusTarget, EcuEndpoint } from '../transport/types';

export const SIMULATOR_VIN = '1C6JJTAM0ML000000';
const VEHCONFIG_STORAGE_KEY = 'gladiator_vehconfig_locator_v1';

export interface AsBuiltSnapshot {
  id?: number;
  createdAt: number;
  label: string;
  vin: string;
  ecuId: string;
  ecuName: string;
  bus: BusTarget;
  bits: AddressingBits;
  txId: string;
  rxId: string;
  scheme: EcuEndpoint['scheme'];
  isFactoryBaseline: boolean;
  /** True when captured against the built-in Demo Truck simulator; isolated from real vehicles. */
  isSimulated?: boolean;
  /** Map of 4-char uppercase DID hex (e.g. "0130") -> spaced uppercase byte hex (e.g. "09 D5 01 75") */
  dids: Record<string, string>;
}

export function isSimulatedSnapshot(snap: Pick<AsBuiltSnapshot, 'isSimulated' | 'vin'>): boolean {
  return snap.isSimulated === true || snap.vin === SIMULATOR_VIN;
}

export async function requestPersistentStorage(): Promise<boolean> {
  try {
    if (typeof navigator !== 'undefined' && navigator.storage?.persist) {
      return await navigator.storage.persist();
    }
  } catch {
    // Ignore unsupported environments
  }
  return false;
}

export interface SavedUdsMacro {
  id?: number;
  createdAt: number;
  name: string;
  category: 'coding_2e' | 'live_2f' | 'routine_31';
  bus: BusTarget;
  bits: AddressingBits;
  txId: string;
  rxId: string;
  scheme: EcuEndpoint['scheme'];
  stepsHex: string[];
  releaseStepsHex?: string[];
  provenance: 'sniffer_captured' | 'user_defined' | 'sim_demo';
  notes?: string;
}

export interface VaultExportBundle {
  schemaVersion: 1;
  exportedAt: string;
  app: 'gladiator-pilot';
  snapshots: AsBuiltSnapshot[];
  macros: SavedUdsMacro[];
  /** Optional serialized VehConfig Auto-Locator map so one backup JSON preserves everything. */
  vehConfigStore?: unknown;
}

export class GladiatorVaultDb extends Dexie {
  snapshots!: EntityTable<AsBuiltSnapshot, 'id'>;
  macros!: EntityTable<SavedUdsMacro, 'id'>;

  constructor() {
    super('GladiatorPilotVault');
    this.version(1).stores({
      snapshots: '++id, createdAt, vin, ecuId, txId, isFactoryBaseline',
      macros: '++id, createdAt, category, txId, provenance',
    });
  }
}

export const vaultDb = new GladiatorVaultDb();

export async function exportVaultJson(): Promise<string> {
  const [snapshots, macros] = await Promise.all([
    vaultDb.snapshots.orderBy('createdAt').reverse().toArray(),
    vaultDb.macros.orderBy('createdAt').reverse().toArray(),
  ]);

  let vehConfigStore: unknown = undefined;
  try {
    const rawMap = localStorage.getItem(VEHCONFIG_STORAGE_KEY);
    if (rawMap) vehConfigStore = JSON.parse(rawMap);
  } catch {
    // Ignore non-browser/test environments without localStorage
  }

  const bundle: VaultExportBundle = {
    schemaVersion: 1,
    exportedAt: new Date().toISOString(),
    app: 'gladiator-pilot',
    snapshots,
    macros,
    ...(vehConfigStore !== undefined ? { vehConfigStore } : {}),
  };
  return JSON.stringify(bundle, null, 2);
}

export async function importVaultJson(
  rawJson: string
): Promise<{
  snapshotsAdded: number;
  macrosAdded: number;
  snapshotsSkipped: number;
  macrosSkipped: number;
}> {
  const parsed = JSON.parse(rawJson) as Partial<VaultExportBundle>;
  if (parsed.app !== 'gladiator-pilot' || !Array.isArray(parsed.snapshots)) {
    throw new Error('Invalid Gladiator Pilot backup JSON file.');
  }

  const [existingSnaps, existingMacros] = await Promise.all([
    vaultDb.snapshots.toArray(),
    vaultDb.macros.toArray(),
  ]);
  const snapKeys = new Set(
    existingSnaps.map((s) => `${s.createdAt}|${s.vin}|${s.txId}|${s.label}`)
  );
  const macroKeys = new Set(
    existingMacros.map((m) => `${m.createdAt}|${m.txId}|${m.name}|${m.stepsHex.join(';')}`)
  );

  let snapshotsAdded = 0;
  let macrosAdded = 0;
  let snapshotsSkipped = 0;
  let macrosSkipped = 0;

  for (const snap of parsed.snapshots) {
    if (!snap || typeof snap.txId !== 'string' || typeof snap.dids !== 'object' || !snap.dids) {
      snapshotsSkipped++;
      continue;
    }
    const key = `${snap.createdAt}|${snap.vin}|${snap.txId}|${snap.label}`;
    if (snapKeys.has(key)) {
      snapshotsSkipped++;
      continue;
    }
    const { id: _omit, ...clean } = snap;
    await vaultDb.snapshots.add(clean);
    snapKeys.add(key);
    snapshotsAdded++;
  }

  if (Array.isArray(parsed.macros)) {
    for (const macro of parsed.macros) {
      if (!macro || typeof macro.name !== 'string' || !Array.isArray(macro.stepsHex)) {
        macrosSkipped++;
        continue;
      }
      const key = `${macro.createdAt}|${macro.txId}|${macro.name}|${macro.stepsHex.join(';')}`;
      if (macroKeys.has(key)) {
        macrosSkipped++;
        continue;
      }
      const { id: _omit, ...clean } = macro;
      await vaultDb.macros.add(clean);
      macroKeys.add(key);
      macrosAdded++;
    }
  }

  if (parsed.vehConfigStore && typeof parsed.vehConfigStore === 'object') {
    try {
      localStorage.setItem(VEHCONFIG_STORAGE_KEY, JSON.stringify(parsed.vehConfigStore));
    } catch {
      // Ignore storage failures
    }
  }

  return { snapshotsAdded, macrosAdded, snapshotsSkipped, macrosSkipped };
}
