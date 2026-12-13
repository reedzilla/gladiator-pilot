import React, { useState } from 'react';
import { Archive, Radio } from 'lucide-react';
import { LiveControlsSnifferView } from './LiveControlsSnifferView';
import { OfflineLinkBanner } from './OfflineLinkBanner';
import { VaultDidExplorerView } from './VaultDidExplorerView';

export const LabVaultView: React.FC = () => {
  const [section, setSection] = useState<'vault' | 'sniffer'>('vault');

  return (
    <div className="space-y-5">
      <OfflineLinkBanner />

      {/* Sub-Navigation Tablist */}
      <div className="uconnect-card flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-800/90 p-3">
        <div
          role="tablist"
          aria-label="Backups and Lab tools"
          className="flex flex-wrap gap-2"
        >
          <button
            id="lab-tab-vault"
            type="button"
            role="tab"
            aria-selected={section === 'vault'}
            aria-controls="lab-panel-vault"
            onClick={() => setSection('vault')}
            className={`flex min-h-[44px] items-center gap-2 rounded-xl px-4 py-2 text-xs font-bold transition ${
              section === 'vault'
                ? 'border border-orange-500/50 bg-orange-500/20 text-orange-100'
                : 'border border-transparent text-slate-300 hover:bg-slate-900/70 hover:text-slate-100'
            }`}
          >
            <Archive className="h-4 w-4" aria-hidden="true" />
            Factory Backups &amp; DID Vault
          </button>

          <button
            id="lab-tab-sniffer"
            type="button"
            role="tab"
            aria-selected={section === 'sniffer'}
            aria-controls="lab-panel-sniffer"
            onClick={() => setSection('sniffer')}
            className={`flex min-h-[44px] items-center gap-2 rounded-xl px-4 py-2 text-xs font-bold transition ${
              section === 'sniffer'
                ? 'border border-orange-500/50 bg-orange-500/20 text-orange-100'
                : 'border border-transparent text-slate-300 hover:bg-slate-900/70 hover:text-slate-100'
            }`}
          >
            <Radio className="h-4 w-4" aria-hidden="true" />
            Autel Y-Splitter Sniffer
          </button>
        </div>

        <span className="px-2 font-mono text-[11px] text-slate-400">
          Backups &amp; Lab · Read-Only on Stock OBD · 12+8 or SGW Unlock for Restores
        </span>
      </div>

      {section === 'vault' ? (
        <div id="lab-panel-vault" role="tabpanel" aria-labelledby="lab-tab-vault">
          <VaultDidExplorerView />
        </div>
      ) : (
        <div id="lab-panel-sniffer" role="tabpanel" aria-labelledby="lab-tab-sniffer">
          <LiveControlsSnifferView />
        </div>
      )}
    </div>
  );
};
