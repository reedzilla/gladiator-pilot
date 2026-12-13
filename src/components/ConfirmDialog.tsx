import React, { useEffect, useId, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Info,
  Loader2,
  ShieldAlert,
  ShieldCheck,
  X,
  XCircle,
} from 'lucide-react';

export interface ConfirmDiffRow {
  label: string;
  before: string;
  after: string;
}

export interface ConfirmPrecheck {
  label: string;
  passed: boolean;
}

export interface ConfirmDialogProps {
  open: boolean;
  title: string;
  description: string;
  tone?: 'warning' | 'danger' | 'info';
  confirmLabel: string;
  cancelLabel?: string;
  diffs?: ConfirmDiffRow[];
  prechecks?: ConfirmPrecheck[];
  checklist?: string[];
  /** Optional phrase the user must type (e.g. "DELETE" or "WRITE ORC") to enable Confirm */
  requireTypedPhrase?: string;
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * Accessible confirmation & pre-write safety dialog for destructive actions and UDS/ECU writes.
 * Supports pre-write pass/fail gating, Before -> After diffs, cab safety checklists,
 * optional typed-phrase confirmation, Escape/backdrop dismissal, and keyboard focus trapping.
 */
export const ConfirmDialog: React.FC<ConfirmDialogProps> = ({
  open,
  title,
  description,
  tone = 'warning',
  confirmLabel,
  cancelLabel = 'Cancel',
  diffs,
  prechecks,
  checklist,
  requireTypedPhrase,
  busy = false,
  onConfirm,
  onCancel,
}) => {
  const titleId = useId();
  const descId = useId();
  const inputId = useId();

  const dialogRef = useRef<HTMLDivElement>(null);
  const cancelBtnRef = useRef<HTMLButtonElement>(null);
  const phraseInputRef = useRef<HTMLInputElement>(null);
  const onCancelRef = useRef(onCancel);
  onCancelRef.current = onCancel;

  const [typedValue, setTypedValue] = useState('');

  const normalizedPhrase = requireTypedPhrase?.trim() ?? '';
  const phraseRequired = normalizedPhrase.length > 0;
  const phraseMatched =
    !phraseRequired || typedValue.trim().toUpperCase() === normalizedPhrase.toUpperCase();

  const failedPrechecks = prechecks?.filter((item) => !item.passed) ?? [];
  const hasFailedPrechecks = failedPrechecks.length > 0;
  const confirmDisabled = busy || hasFailedPrechecks || !phraseMatched;

  // Reset input, lock body scroll, auto-focus on open, and restore focus on close.
  useEffect(() => {
    if (!open) return;

    setTypedValue('');
    const previousActive = document.activeElement as HTMLElement | null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const focusTimer = window.requestAnimationFrame(() => {
      if (phraseRequired && phraseInputRef.current) {
        phraseInputRef.current.focus();
      } else if (cancelBtnRef.current) {
        cancelBtnRef.current.focus();
      } else {
        dialogRef.current?.focus();
      }
    });

    return () => {
      window.cancelAnimationFrame(focusTimer);
      document.body.style.overflow = previousOverflow;
      if (previousActive && previousActive.isConnected) {
        previousActive.focus();
      }
    };
  }, [open, phraseRequired, normalizedPhrase]);

  // Manage Escape dismissal and Tab focus trapping without stealing focus on parent re-renders.
  useEffect(() => {
    if (!open) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (!busy) {
          event.preventDefault();
          onCancelRef.current();
        }
        return;
      }

      if (event.key !== 'Tab') return;
      const container = dialogRef.current;
      if (!container) return;

      const focusables = Array.from(
        container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
      ).filter((el) => el.offsetParent !== null || el === document.activeElement);

      if (focusables.length === 0) {
        event.preventDefault();
        container.focus();
        return;
      }

      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement as HTMLElement | null;

      if (event.shiftKey) {
        if (!active || active === first || !container.contains(active)) {
          event.preventDefault();
          last.focus();
        }
      } else if (!active || active === last || !container.contains(active)) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [open, busy]);

  if (!open) return null;

  const toneStyles =
    tone === 'danger'
      ? {
          icon: ShieldAlert,
          panelBorder: 'border-red-500/60',
          headerTint: 'bg-red-950/35 border-red-500/35',
          iconWrap: 'border-red-500/50 bg-red-500/20 text-red-300',
          titleText: 'text-red-100',
          afterText: 'text-red-300',
          confirmBtn:
            'border-red-500/80 bg-red-600 text-white hover:bg-red-500 disabled:bg-red-950/40 disabled:text-red-300/60',
        }
      : tone === 'info'
        ? {
            icon: Info,
            panelBorder: 'border-sky-500/55',
            headerTint: 'bg-sky-950/25 border-sky-500/35',
            iconWrap: 'border-sky-500/50 bg-sky-500/20 text-sky-300',
            titleText: 'text-sky-100',
            afterText: 'text-sky-300',
            confirmBtn:
              'border-sky-500/80 bg-sky-600 text-white hover:bg-sky-500 disabled:bg-sky-950/40 disabled:text-sky-300/60',
          }
        : {
            icon: AlertTriangle,
            panelBorder: 'border-amber-500/60',
            headerTint: 'bg-amber-950/30 border-amber-500/35',
            iconWrap: 'border-amber-500/50 bg-amber-500/20 text-amber-300',
            titleText: 'text-amber-100',
            afterText: 'text-orange-300',
            confirmBtn:
              'border-orange-500/80 bg-orange-500 text-slate-950 hover:bg-orange-400 disabled:bg-orange-950/40 disabled:text-orange-200/60',
          };

  const ToneIcon = toneStyles.icon;

  return (
    <div
      className="gp-modal-backdrop fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !busy) {
          onCancel();
        }
      }}
    >
      <div
        ref={dialogRef}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descId}
        aria-busy={busy || undefined}
        tabIndex={-1}
        className={`gp-modal-panel uconnect-card flex max-h-[90dvh] w-full max-w-lg flex-col overflow-hidden rounded-2xl border-2 ${toneStyles.panelBorder} shadow-2xl`}
      >
        {/* Header */}
        <div
          className={`flex items-start justify-between gap-3 border-b px-5 py-4 ${toneStyles.headerTint}`}
        >
          <div className="flex min-w-0 items-start gap-3">
            <div
              className={`mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border ${toneStyles.iconWrap}`}
            >
              <ToneIcon className="h-5 w-5" aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <h2
                id={titleId}
                className={`text-base font-extrabold leading-snug tracking-tight ${toneStyles.titleText}`}
              >
                {title}
              </h2>
              <p id={descId} className="mt-1 text-xs leading-relaxed text-slate-300">
                {description}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onCancel}
            disabled={busy}
            aria-label="Close dialog"
            className="flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-xl border border-slate-700/80 bg-slate-900/80 text-slate-300 transition hover:bg-slate-800 hover:text-slate-100 disabled:cursor-not-allowed disabled:opacity-40"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        {/* Scrollable Details Body */}
        <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
          {/* Pre-Write Safety Checks */}
          {prechecks && prechecks.length > 0 && (
            <section aria-label="Safety pre-checks" className="space-y-2">
              <div className="flex items-center justify-between">
                <h3 className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
                  Pre-Write Safety Checks
                </h3>
                <span
                  className={`rounded-md border px-2 py-0.5 font-mono text-[10px] font-bold ${
                    hasFailedPrechecks
                      ? 'border-red-500/50 bg-red-500/15 text-red-200'
                      : 'border-emerald-500/50 bg-emerald-500/15 text-emerald-200'
                  }`}
                >
                  {prechecks.length - failedPrechecks.length}/{prechecks.length} PASSED
                </span>
              </div>

              <ul className="space-y-1.5">
                {prechecks.map((check, idx) => (
                  <li
                    key={`${check.label}-${idx}`}
                    className={`flex items-center justify-between gap-2 rounded-xl border px-3 py-2 text-xs font-semibold ${
                      check.passed
                        ? 'border-emerald-500/35 bg-emerald-950/20 text-emerald-200'
                        : 'border-red-500/50 bg-red-950/30 text-red-200'
                    }`}
                  >
                    <span className="flex items-center gap-2">
                      {check.passed ? (
                        <CheckCircle2
                          className="h-4 w-4 shrink-0 text-emerald-400"
                          aria-hidden="true"
                        />
                      ) : (
                        <XCircle
                          className="h-4 w-4 shrink-0 text-red-400"
                          aria-hidden="true"
                        />
                      )}
                      <span>{check.label}</span>
                    </span>
                    <span className="shrink-0 font-mono text-[10px] font-bold uppercase">
                      {check.passed ? 'PASS' : 'BLOCKED'}
                    </span>
                  </li>
                ))}
              </ul>

              {hasFailedPrechecks && (
                <div
                  role="alert"
                  className="flex items-start gap-2 rounded-xl border border-red-500/50 bg-red-950/40 px-3 py-2.5 text-xs text-red-200"
                >
                  <AlertTriangle
                    className="mt-0.5 h-4 w-4 shrink-0 text-red-400"
                    aria-hidden="true"
                  />
                  <span>
                    <strong>Action blocked:</strong> Resolve{' '}
                    {failedPrechecks.length === 1
                      ? `the failed safety check (${failedPrechecks[0].label})`
                      : `all ${failedPrechecks.length} failed safety checks`}{' '}
                    before confirming.
                  </span>
                </div>
              )}
            </section>
          )}

          {/* Before -> After Diff Table */}
          {diffs && diffs.length > 0 && (
            <section aria-label="Planned changes" className="space-y-2">
              <h3 className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
                Planned Changes (Before → After)
              </h3>
              <div className="overflow-x-auto rounded-xl border border-slate-800 bg-slate-950/70">
                <table className="w-full border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-slate-800 bg-slate-900/90 text-[10px] font-bold uppercase tracking-wider text-slate-400">
                      <th scope="col" className="px-3 py-2">
                        Setting
                      </th>
                      <th scope="col" className="px-3 py-2">
                        Before
                      </th>
                      <th scope="col" className="px-3 py-2">
                        After
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/80">
                    {diffs.map((row, idx) => (
                      <tr key={`${row.label}-${idx}`}>
                        <td className="px-3 py-2 font-semibold text-slate-200">{row.label}</td>
                        <td className="break-all px-3 py-2 font-mono text-slate-400">
                          {row.before}
                        </td>
                        <td
                          className={`break-all px-3 py-2 font-mono font-bold ${toneStyles.afterText}`}
                        >
                          {row.after}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          {/* Safety Checklist */}
          {checklist && checklist.length > 0 && (
            <section
              aria-label="Vehicle safety checklist"
              className="rounded-xl border border-slate-800 bg-slate-950/70 p-3.5"
            >
              <div className="mb-2 flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-slate-300">
                <ShieldCheck className="h-3.5 w-3.5 text-orange-400" aria-hidden="true" />
                <span>Verify Before Confirming</span>
              </div>
              <ul className="list-disc space-y-1.5 pl-5 text-xs leading-relaxed text-slate-300">
                {checklist.map((item, idx) => (
                  <li key={`${item}-${idx}`}>{item}</li>
                ))}
              </ul>
            </section>
          )}

          {/* Optional Typed Phrase Confirmation */}
          {phraseRequired && (
            <section className="space-y-2 rounded-xl border border-slate-800 bg-slate-950/70 p-3.5">
              <label
                htmlFor={inputId}
                className="block text-xs font-semibold text-slate-200"
              >
                Type{' '}
                <code className="rounded border border-orange-500/40 bg-orange-500/15 px-1.5 py-0.5 font-mono font-bold text-orange-200">
                  {normalizedPhrase}
                </code>{' '}
                to enable confirmation:
              </label>
              <div className="relative">
                <input
                  ref={phraseInputRef}
                  id={inputId}
                  type="text"
                  value={typedValue}
                  onChange={(e) => setTypedValue(e.target.value)}
                  disabled={busy}
                  placeholder={normalizedPhrase}
                  autoCapitalize="characters"
                  autoComplete="off"
                  autoCorrect="off"
                  spellCheck={false}
                  className={`min-h-[44px] w-full rounded-xl border bg-slate-900 px-3.5 py-2 pr-10 font-mono text-sm font-bold text-slate-100 placeholder:text-slate-500 ${
                    phraseMatched
                      ? 'border-emerald-500/60'
                      : 'border-slate-700 focus:border-orange-500'
                  }`}
                />
                {phraseMatched && (
                  <CheckCircle2
                    className="pointer-events-none absolute top-1/2 right-3 h-4 w-4 -translate-y-1/2 text-emerald-400"
                    aria-hidden="true"
                  />
                )}
              </div>
            </section>
          )}
        </div>

        {/* Footer Actions */}
        <div className="flex flex-col-reverse gap-2.5 border-t border-slate-800 bg-slate-950/60 px-5 py-4 sm:flex-row sm:justify-end">
          <button
            ref={cancelBtnRef}
            type="button"
            onClick={onCancel}
            disabled={busy}
            className="flex min-h-[44px] items-center justify-center rounded-xl border border-slate-700 bg-slate-900 px-4 py-2 text-xs font-bold text-slate-200 transition hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-40"
          >
            {cancelLabel}
          </button>

          <button
            type="button"
            onClick={onConfirm}
            disabled={confirmDisabled}
            className={`gp-confirm-cta flex min-h-[44px] items-center justify-center gap-2 rounded-xl border px-5 py-2 text-xs font-extrabold transition disabled:cursor-not-allowed disabled:opacity-50 ${toneStyles.confirmBtn}`}
          >
            {busy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
            <span>{busy ? 'Working...' : confirmLabel}</span>
          </button>
        </div>
      </div>
    </div>
  );
};

export default ConfirmDialog;
