import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  BookmarkPlus,
  CheckCircle2,
  Download,
  Play,
  Radio,
  Square,
  Trash2,
  X,
  Zap,
} from 'lucide-react';
import { useGladiator } from '../context/GladiatorContext';
import {
  buildMacroFromSniffedTransaction,
  DecodedUdsTransaction,
  exportSnifferFramesCsv,
} from '../lib/gladiator/udsSniffer';
import { vaultDb } from '../lib/storage/vaultDb';
import { BusTarget } from '../lib/transport/types';
import { ConfirmDialog } from './ConfirmDialog';

interface PromoteReviewDraft {
  tx: DecodedUdsTransaction;
  name: string;
  notes: string;
  stepsHex: string[];
  releaseStepsHex?: string[];
  bus: BusTarget;
  txId: string;
  rxId: string;
}

export const LiveControlsSnifferView: React.FC = () => {
  const {
    session,
    capabilities,
    macros,
    refreshVault,
    snifferRunning,
    snifferFrames,
    udsTransactions,
    startSniffer,
    stopSniffer,
    clearSniffer,
    pushToast,
    setActiveTab,
  } = useGladiator();

  // Sniffer controls
  const [sniffBus, setSniffBus] = useState<BusTarget>('CAN_C');
  const [filterCanId, setFilterCanId] = useState('');
  const [showBroadcasts, setShowBroadcasts] = useState(false);
  const [autoScroll, setAutoScroll] = useState(true);
  const [startingOrStopping, setStartingOrStopping] = useState(false);

  // Inline promote-to-Trail-Box review state
  const [promoteDraft, setPromoteDraft] = useState<PromoteReviewDraft | null>(null);
  const [promotedNotice, setPromotedNotice] = useState<{ name: string; detail: string } | null>(
    null
  );
  const [confirmClearOpen, setConfirmClearOpen] = useState(false);

  const txListRef = useRef<HTMLDivElement | null>(null);
  const rawListRef = useRef<HTMLDivElement | null>(null);

  const visibleFrames = useMemo(
    () => (showBroadcasts ? snifferFrames : snifferFrames.filter((f) => f.isDiagnostic)),
    [showBroadcasts, snifferFrames]
  );

  // Auto-scroll capture streams when enabled
  useEffect(() => {
    if (!autoScroll) return;
    if (txListRef.current) {
      txListRef.current.scrollTop = txListRef.current.scrollHeight;
    }
  }, [autoScroll, udsTransactions.length]);

  useEffect(() => {
    if (!autoScroll) return;
    if (rawListRef.current) {
      rawListRef.current.scrollTop = rawListRef.current.scrollHeight;
    }
  }, [autoScroll, visibleFrames.length]);

  const filterValidationError = useMemo(() => {
    const clean = filterCanId.trim().toUpperCase();
    if (clean.length === 0) return null;
    if (clean.length === 3 || clean.length === 8) return null;
    return 'Hardware CRA filter requires 3 hex chars (11-bit, e.g. 620) or 8 hex chars (29-bit, e.g. 18DA40F1). Leave blank to capture all IDs.';
  }, [filterCanId]);

  const handleStartSniffer = async () => {
    if (!session || filterValidationError || startingOrStopping) return;
    setStartingOrStopping(true);
    try {
      await startSniffer(sniffBus, filterCanId.trim() || undefined);
      pushToast({
        tone: 'info',
        title: `Sniffer Running (${sniffBus})`,
        detail: filterCanId.trim()
          ? `Hardware filter ATCRA ${filterCanId.trim()} active.`
          : 'Capturing live passive bus frames.',
      });
    } catch (err) {
      pushToast({
        tone: 'error',
        title: 'Failed to Start Sniffer',
        detail: (err as Error).message || 'Could not start passive CAN monitor.',
      });
    } finally {
      setStartingOrStopping(false);
    }
  };

  const handleStopSniffer = async () => {
    if (!session || startingOrStopping) return;
    setStartingOrStopping(true);
    try {
      await stopSniffer();
      pushToast({
        tone: 'info',
        title: 'Sniffer Stopped',
        detail: 'Primary CAN-C bus restored.',
      });
    } catch (err) {
      pushToast({
        tone: 'error',
        title: 'Failed to Stop Sniffer',
        detail: (err as Error).message || 'Error restoring bus after monitor stop.',
      });
    } finally {
      setStartingOrStopping(false);
    }
  };

  const beginPromoteReview = (tx: DecodedUdsTransaction) => {
    const preview = buildMacroFromSniffedTransaction(tx);
    setPromoteDraft({
      tx,
      name: preview.name,
      notes: preview.notes ?? '',
      stepsHex: preview.stepsHex,
      releaseStepsHex: preview.releaseStepsHex,
      bus: preview.bus,
      txId: preview.txId,
      rxId: preview.rxId,
    });
  };

  const handleConfirmPromote = async () => {
    if (!promoteDraft || !promoteDraft.name.trim()) return;
    const built = buildMacroFromSniffedTransaction(promoteDraft.tx, promoteDraft.name.trim());
    const finalMacro = {
      ...built,
      notes: promoteDraft.notes.trim() || built.notes,
    };
    await vaultDb.macros.add(finalMacro);
    await refreshVault();
    setPromoteDraft(null);
    setPromotedNotice({
      name: finalMacro.name,
      detail: `${finalMacro.bus} (${finalMacro.txId}→${finalMacro.rxId}) · ${finalMacro.stepsHex.join(' → ')}`,
    });
    pushToast({
      tone: 'success',
      title: `Sent "${finalMacro.name}" to Trail Box`,
      detail: 'Open Trail Box to arm and run your captured switch.',
    });
  };

  const handleExportCsv = () => {
    const csv = exportSnifferFramesCsv(snifferFrames);
    const blob = new Blob([csv], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `gladiator-sniffer-${sniffBus.toLowerCase()}-${Date.now()}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    pushToast({
      tone: 'success',
      title: 'Capture CSV Exported',
      detail: `Exported ${snifferFrames.length} captured CAN frames.`,
    });
  };

  const capturedMacroCount = useMemo(
    () => macros.filter((m) => m.provenance === 'sniffer_captured').length,
    [macros]
  );

  return (
    <div className="space-y-5">
      {/* Workbench Header & Sniffer Controls */}
      <div className="uconnect-card space-y-4 rounded-2xl border border-slate-800/90 p-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex items-start gap-3">
            <Radio
              className={`mt-0.5 h-5 w-5 shrink-0 ${
                snifferRunning ? 'animate-pulse text-emerald-400' : 'text-orange-400'
              }`}
            />
            <div>
              <h2 className="text-base font-bold text-slate-100">
                Autel Y-Splitter Passive CAN / UDS Sniffer (STMA / ATMA)
              </h2>
              <p className="text-xs text-slate-400">
                Capture live 0x27 / 0x2E / 0x2F / 0x31 sequences from your Autel via an OBD
                Y-splitter, review and name them, then send directly to Trail Box.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => setActiveTab('trailbox')}
            className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-900/80 px-3.5 py-2 text-xs font-bold text-slate-200 hover:bg-slate-800"
          >
            <Zap className="h-4 w-4 text-orange-400" />
            Trail Box ({capturedMacroCount} captured)
            <ArrowRight className="h-3.5 w-3.5" />
          </button>
        </div>

        {/* Control Bar */}
        <div className="grid grid-cols-1 gap-3 border-t border-slate-800/80 pt-4 sm:grid-cols-12">
          <div className="sm:col-span-4">
            <label
              htmlFor="sniffer-bus-select"
              className="mb-1 block font-mono text-[11px] uppercase text-slate-400"
            >
              CAN Network
            </label>
            <select
              id="sniffer-bus-select"
              value={sniffBus}
              disabled={snifferRunning}
              onChange={(e) => setSniffBus(e.target.value as BusTarget)}
              className="min-h-[44px] w-full rounded-lg border border-slate-700 bg-slate-900 px-3 font-mono text-xs text-slate-100"
            >
              <option value="CAN_C">CAN-C (Pins 6/14 · 500k)</option>
              <option value="CAN_IHS" disabled={!capabilities?.supportsMsCanPins3And11}>
                CAN-IHS (Pins 3/11 · 125k)
              </option>
            </select>
          </div>

          <div className="sm:col-span-4">
            <label
              htmlFor="sniffer-can-filter"
              className="mb-1 block font-mono text-[11px] uppercase text-slate-400"
            >
              Hardware CAN ID Filter (3 or 8 hex, opt.)
            </label>
            <input
              id="sniffer-can-filter"
              value={filterCanId}
              disabled={snifferRunning}
              onChange={(e) =>
                setFilterCanId(e.target.value.replace(/[^0-9A-Fa-f]/g, '').toUpperCase().slice(0, 8))
              }
              placeholder="e.g. 620 or 18DA40F1"
              className="min-h-[44px] w-full rounded-lg border border-slate-700 bg-slate-900 px-3 font-mono text-xs text-slate-100"
            />
          </div>

          <div className="flex flex-wrap items-end gap-2 sm:col-span-4 sm:justify-end">
            {snifferRunning ? (
              <button
                type="button"
                onClick={handleStopSniffer}
                disabled={startingOrStopping}
                className="flex min-h-[44px] flex-1 items-center justify-center gap-1.5 rounded-xl border border-red-500/50 bg-red-500/20 px-4 text-xs font-bold text-red-200 hover:bg-red-500/30 disabled:opacity-40 sm:flex-initial"
              >
                <Square className="h-4 w-4" />
                Stop Capture
              </button>
            ) : (
              <button
                type="button"
                onClick={handleStartSniffer}
                disabled={!session || Boolean(filterValidationError) || startingOrStopping}
                className="flex min-h-[44px] flex-1 items-center justify-center gap-1.5 rounded-xl border border-emerald-500/50 bg-emerald-500/20 px-4 text-xs font-bold text-emerald-100 hover:bg-emerald-500/30 disabled:opacity-40 sm:flex-initial"
              >
                <Play className="h-4 w-4" />
                Start Passive Capture
              </button>
            )}

            <button
              type="button"
              onClick={handleExportCsv}
              disabled={snifferFrames.length === 0}
              aria-label="Export captured frames as CSV"
              className="flex min-h-[44px] items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-800 px-3.5 text-xs font-semibold text-slate-200 hover:bg-slate-700 disabled:opacity-40"
            >
              <Download className="h-4 w-4 text-sky-400" />
              CSV
            </button>

            <button
              type="button"
              onClick={() => setConfirmClearOpen(true)}
              disabled={snifferFrames.length === 0 && udsTransactions.length === 0}
              aria-label="Clear captured sniffer frames"
              title="Clear captured frames"
              className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl border border-slate-700 bg-slate-800 text-slate-300 hover:border-red-500/40 hover:bg-red-500/15 hover:text-red-200 disabled:opacity-40"
            >
              <Trash2 className="h-4 w-4" />
            </button>
          </div>
        </div>

        {filterValidationError && (
          <div className="rounded-lg border border-amber-500/45 bg-amber-950/25 px-3 py-2 text-xs text-amber-200">
            {filterValidationError}
          </div>
        )}

        {/* Stream Options + Rolling Buffer Notice */}
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-800 bg-slate-950/60 px-3.5 py-2 text-xs">
          <span className="font-mono text-[11px] text-slate-400">
            Showing latest 600 frames ({snifferFrames.length}/600 buffered) · Export CSV to keep
            full capture
          </span>

          <div className="flex flex-wrap items-center gap-3">
            <label
              htmlFor="sniffer-autoscroll"
              className="flex min-h-[44px] cursor-pointer items-center gap-2 text-slate-300"
            >
              <input
                id="sniffer-autoscroll"
                type="checkbox"
                checked={autoScroll}
                onChange={(e) => setAutoScroll(e.target.checked)}
                className="h-4 w-4 accent-orange-500"
              />
              Auto-scroll
            </label>

            <label
              htmlFor="sniffer-show-broadcasts"
              className="flex min-h-[44px] cursor-pointer items-center gap-2 text-slate-300"
            >
              <input
                id="sniffer-show-broadcasts"
                type="checkbox"
                checked={showBroadcasts}
                onChange={(e) => setShowBroadcasts(e.target.checked)}
                className="h-4 w-4 accent-orange-500"
              />
              Show 0x102/0x202 Broadcasts
            </label>
          </div>
        </div>

        {/* Promoted Success Banner with 1-Tap "Open in Trail Box ->" */}
        {promotedNotice && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-emerald-500/45 bg-emerald-950/25 px-4 py-3 text-xs text-emerald-100">
            <div className="flex items-start gap-2">
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
              <div>
                <div className="font-bold">
                  Sent &ldquo;{promotedNotice.name}&rdquo; to Trail Box
                </div>
                <div className="mt-0.5 break-all font-mono text-[11px] text-emerald-200/85">
                  {promotedNotice.detail}
                </div>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setActiveTab('trailbox')}
                className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-emerald-400/60 bg-emerald-500/20 px-4 py-2 text-xs font-extrabold text-emerald-100 hover:bg-emerald-500/30"
              >
                Open in Trail Box →
              </button>
              <button
                type="button"
                onClick={() => setPromotedNotice(null)}
                aria-label="Dismiss promotion notice"
                className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg text-slate-300 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>
        )}

        {/* Inline Name-Review Panel Before Promoting a Captured Transaction */}
        {promoteDraft && (
          <div className="space-y-3 rounded-2xl border border-orange-500/50 bg-orange-950/15 p-4">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-orange-200">
                <BookmarkPlus className="h-4 w-4 text-orange-400" />
                Review &amp; Name Switch Before Sending to Trail Box
              </div>
              <button
                type="button"
                onClick={() => setPromoteDraft(null)}
                aria-label="Cancel switch review"
                className="flex min-h-[40px] min-w-[40px] items-center justify-center rounded-lg text-slate-300 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              <div>
                <label
                  htmlFor="promote-switch-name"
                  className="mb-1 block font-mono text-[11px] text-slate-300"
                >
                  Trail Box Switch Name
                </label>
                <input
                  id="promote-switch-name"
                  value={promoteDraft.name}
                  onChange={(e) =>
                    setPromoteDraft((prev) => (prev ? { ...prev, name: e.target.value } : null))
                  }
                  placeholder="e.g. Cooling Fan 100% Override"
                  className="min-h-[44px] w-full rounded-lg border border-slate-700 bg-slate-900 px-3 text-xs text-slate-100"
                />
              </div>

              <div>
                <label
                  htmlFor="promote-switch-notes"
                  className="mb-1 block font-mono text-[11px] text-slate-300"
                >
                  Notes (optional)
                </label>
                <input
                  id="promote-switch-notes"
                  value={promoteDraft.notes}
                  onChange={(e) =>
                    setPromoteDraft((prev) => (prev ? { ...prev, notes: e.target.value } : null))
                  }
                  placeholder="Where & how this was captured"
                  className="min-h-[44px] w-full rounded-lg border border-slate-700 bg-slate-900 px-3 text-xs text-slate-100"
                />
              </div>
            </div>

            <div className="space-y-1 rounded-xl border border-slate-800 bg-slate-950/75 p-3 font-mono text-[11px] text-slate-300">
              <div>
                <span className="text-slate-400">Target:</span> {promoteDraft.bus} (
                {promoteDraft.txId}→{promoteDraft.rxId})
              </div>
              <div className="break-all">
                <span className="text-slate-400">Steps:</span> {promoteDraft.stepsHex.join(' → ')}
              </div>
              {promoteDraft.releaseStepsHex && (
                <div className="break-all text-emerald-300">
                  <span className="text-slate-400">Auto-Release (0x2F ReturnControl):</span>{' '}
                  {promoteDraft.releaseStepsHex.join(' → ')}
                </div>
              )}
            </div>

            <div className="flex flex-wrap justify-end gap-2">
              <button
                type="button"
                onClick={() => setPromoteDraft(null)}
                className="min-h-[44px] rounded-xl border border-slate-700 px-4 text-xs font-semibold text-slate-300 hover:bg-slate-800"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleConfirmPromote}
                disabled={!promoteDraft.name.trim()}
                className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-orange-500/70 bg-orange-500/25 px-4 text-xs font-bold text-orange-100 hover:bg-orange-500/35 disabled:opacity-40"
              >
                <BookmarkPlus className="h-4 w-4" />
                Confirm &amp; Send to Trail Box
              </button>
            </div>
          </div>
        )}

        {/* Dual Stream Panes: Decoded UDS Transactions + Raw Frames */}
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
          {/* Decoded Reassembled UDS Transactions */}
          <div className="space-y-2 lg:col-span-7">
            <div className="font-mono text-[11px] font-bold uppercase text-orange-300">
              Decoded Multi-Frame UDS Transactions ({udsTransactions.length})
            </div>
            <div
              ref={txListRef}
              className="h-80 space-y-2 overflow-y-auto rounded-xl border border-slate-800 bg-slate-950/80 p-2.5"
            >
              {udsTransactions.length === 0 ? (
                <div className="flex h-full flex-col items-center justify-center gap-1 px-4 text-center font-mono text-xs text-slate-400">
                  <Radio className="h-5 w-5 text-slate-400" />
                  <span>No decoded UDS transactions yet.</span>
                  <span className="text-[11px] text-slate-400">
                    Start capture (or test in Demo Truck) to decode 0x10 / 0x22 / 0x27 / 0x2E / 0x2F
                    / 0x31 traffic.
                  </span>
                </div>
              ) : (
                udsTransactions.map((tx) => (
                  <div
                    key={tx.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-800/90 bg-slate-900/75 px-3 py-2.5 font-mono text-xs"
                  >
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${
                            tx.direction === 'request'
                              ? 'bg-orange-500/20 text-orange-300'
                              : 'bg-emerald-500/20 text-emerald-300'
                          }`}
                        >
                          {tx.direction === 'request' ? 'REQ' : 'RSP'} {tx.canId}
                        </span>
                        <span className="font-semibold text-slate-100">{tx.pairedEcuName}</span>
                        <span className="text-[11px] text-slate-400">{tx.serviceLabel}</span>
                      </div>
                      <div className="break-all text-slate-300">{tx.summary}</div>
                    </div>

                    {tx.promotableCategory && (
                      <button
                        type="button"
                        onClick={() => beginPromoteReview(tx)}
                        title="Review name and send this captured UDS command to Trail Box"
                        className="inline-flex min-h-[44px] shrink-0 items-center gap-1.5 rounded-lg border border-orange-500/50 bg-orange-500/20 px-3 py-1.5 text-[11px] font-bold text-orange-100 hover:bg-orange-500/30"
                      >
                        <BookmarkPlus className="h-3.5 w-3.5" />
                        Send to Trail Box
                      </button>
                    )}
                  </div>
                ))
              )}
            </div>
          </div>

          {/* Raw CAN Frames */}
          <div className="space-y-2 lg:col-span-5">
            <div className="font-mono text-[11px] font-bold uppercase text-slate-300">
              Raw Frames ({visibleFrames.length})
            </div>
            <div
              ref={rawListRef}
              className="h-80 space-y-1.5 overflow-y-auto rounded-xl border border-slate-800 bg-slate-950/80 p-2.5 font-mono text-[11px]"
            >
              {visibleFrames.length === 0 ? (
                <div className="flex h-full flex-col items-center justify-center gap-1 px-4 text-center text-xs text-slate-400">
                  <span>No raw frames matching current filter.</span>
                  <span className="text-[11px] text-slate-400">
                    {snifferFrames.length > 0 && !showBroadcasts
                      ? 'Enable "Show 0x102/0x202 Broadcasts" above to view non-diagnostic frames.'
                      : 'Tap "Start Passive Capture" to stream live CAN traffic.'}
                  </span>
                </div>
              ) : (
                visibleFrames.map((f) => (
                  <div
                    key={f.index}
                    className="flex flex-col gap-0.5 rounded border border-slate-800/60 bg-slate-900/40 px-2 py-1.5 text-slate-300"
                  >
                    <div className="break-all">
                      <strong className={f.isDiagnostic ? 'text-emerald-400' : 'text-sky-400'}>
                        {f.canId}
                      </strong>{' '}
                      <span>{f.dataHex}</span>
                    </div>
                    <div className="text-[10px] text-slate-400">{f.annotation}</div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Confirm Clear Sniffer Buffer */}
      <ConfirmDialog
        open={confirmClearOpen}
        tone="warning"
        title="Clear Captured CAN Frames?"
        description={`This removes ${snifferFrames.length} buffered CAN frame${snifferFrames.length === 1 ? '' : 's'} and ${udsTransactions.length} decoded UDS transaction${udsTransactions.length === 1 ? '' : 's'} from memory. Export CSV first if you want to save this capture.`}
        confirmLabel="Clear Capture"
        onConfirm={() => {
          clearSniffer();
          setPromoteDraft(null);
          setConfirmClearOpen(false);
          pushToast({ tone: 'info', title: 'Capture Buffer Cleared' });
        }}
        onCancel={() => setConfirmClearOpen(false)}
      />
    </div>
  );
};
