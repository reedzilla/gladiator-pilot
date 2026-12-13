import React, { useEffect, useId, useRef, useState } from 'react';
import {
  Check,
  Copy,
  Info,
  Radio,
  Send,
  Trash2,
  X,
} from 'lucide-react';
import { useGladiator } from '../context/GladiatorContext';

const QUICK_COMMANDS: ReadonlyArray<{ cmd: string; label: string }> = [
  { cmd: 'ATI', label: 'Adapter Firmware ID' },
  { cmd: 'VTI', label: 'vLinker Firmware Info' },
  { cmd: 'STI', label: 'STN Chip Version' },
  { cmd: 'STPR', label: 'Active Protocol Number' },
  { cmd: 'STPRS', label: 'Active Protocol String' },
  { cmd: 'ATRV', label: 'Battery Voltage' },
  { cmd: '010C', label: 'Engine RPM' },
  { cmd: '22F190', label: 'Read VIN' },
];

export const RawTerminalDrawer: React.FC = () => {
  const {
    session,
    terminalLogs,
    clearTerminalLogs,
    terminalOpen,
    setTerminalOpen,
    snifferRunning,
    pushToast,
  } = useGladiator();

  const inputId = useId();
  const [cmdInput, setCmdInput] = useState('');
  const [sending, setSending] = useState(false);
  const [copied, setCopied] = useState(false);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const copiedTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [terminalLogs, terminalOpen]);

  // Close console on Escape key when open
  useEffect(() => {
    if (!terminalOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setTerminalOpen(false);
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [terminalOpen, setTerminalOpen]);

  useEffect(() => {
    return () => {
      if (copiedTimerRef.current !== null) {
        window.clearTimeout(copiedTimerRef.current);
      }
    };
  }, []);

  if (!terminalOpen) return null;

  const fireCommand = async (raw: string) => {
    if (!session || !raw.trim() || snifferRunning) return;
    setSending(true);
    try {
      await session.sendManualCommand(raw.trim(), 2500);
    } catch {
      /* logged inside ElmSession */
    } finally {
      setSending(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const c = cmdInput;
    setCmdInput('');
    await fireCommand(c);
  };

  const handleCopyLog = async () => {
    if (terminalLogs.length === 0) return;
    const formatted = terminalLogs
      .map((entry) => {
        const time = new Date(entry.timestamp).toLocaleTimeString();
        const prefix = entry.direction === 'tx' ? '>' : entry.direction === 'rx' ? '<' : '#';
        return `[${time}] [${entry.bus}] ${prefix} ${entry.text}`;
      })
      .join('\n');

    try {
      await navigator.clipboard.writeText(formatted);
      setCopied(true);
      if (copiedTimerRef.current !== null) {
        window.clearTimeout(copiedTimerRef.current);
      }
      copiedTimerRef.current = window.setTimeout(() => setCopied(false), 1800);
      pushToast({
        tone: 'info',
        title: `Copied ${terminalLogs.length} console line${terminalLogs.length === 1 ? '' : 's'}`,
      });
    } catch {
      pushToast({
        tone: 'warn',
        title: 'Clipboard copy unavailable',
        detail: 'Your browser blocked clipboard write access.',
      });
    }
  };

  const inputDisabled = !session || snifferRunning;

  return (
    <div
      role="dialog"
      aria-label="Raw AT and UDS Hex Console"
      className="fixed inset-x-0 bottom-[calc(64px+env(safe-area-inset-bottom))] md:bottom-0 md:pb-[env(safe-area-inset-bottom)] z-40 border-t border-orange-500/45 bg-[#0b0e13]/98 shadow-2xl backdrop-blur-md"
    >
      <div className="mx-auto max-w-7xl space-y-2 py-2.5 pl-[max(0.75rem,env(safe-area-inset-left))] pr-[max(0.75rem,env(safe-area-inset-right))] md:pl-[max(1rem,env(safe-area-inset-left))] md:pr-[max(1rem,env(safe-area-inset-right))]">
        {/* Compact Top Bar: Title + Actions */}
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <span className="truncate font-mono text-xs font-extrabold tracking-wide text-orange-400">
              RAW AT / ST / UDS HEX CONSOLE
            </span>
            <span className="hidden rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-slate-300 sm:inline">
              {terminalLogs.length} lines
            </span>
          </div>

          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              onClick={handleCopyLog}
              disabled={terminalLogs.length === 0}
              aria-label="Copy console log"
              title="Copy console log"
              className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl text-slate-300 transition hover:bg-slate-800 hover:text-slate-100 disabled:opacity-40"
            >
              {copied ? (
                <Check className="h-4 w-4 text-emerald-400" aria-hidden="true" />
              ) : (
                <Copy className="h-4 w-4" aria-hidden="true" />
              )}
            </button>
            <button
              type="button"
              onClick={clearTerminalLogs}
              disabled={terminalLogs.length === 0}
              aria-label="Clear console log"
              title="Clear console log"
              className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl text-slate-300 transition hover:bg-slate-800 hover:text-slate-100 disabled:opacity-40"
            >
              <Trash2 className="h-4 w-4" aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={() => setTerminalOpen(false)}
              aria-label="Close raw hex console"
              title="Close console (Esc)"
              className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl text-slate-300 transition hover:bg-slate-800 hover:text-slate-100"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        </div>

        {/* Single Horizontally Scrollable Quick Commands Row */}
        <div
          aria-label="Quick AT and UDS commands"
          className="flex flex-nowrap items-center gap-1.5 overflow-x-auto pb-0.5"
        >
          {QUICK_COMMANDS.map((q) => (
            <button
              key={q.cmd}
              type="button"
              onClick={() => fireCommand(q.cmd)}
              disabled={inputDisabled || sending}
              title={`${q.cmd} — ${q.label}`}
              aria-label={`Send ${q.cmd}: ${q.label}`}
              className="shrink-0 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 font-mono text-[11px] font-semibold text-slate-200 transition hover:border-orange-500/50 hover:text-orange-200 disabled:opacity-40"
            >
              {q.cmd}
            </button>
          ))}
        </div>

        {/* Inline Status Notice when Sniffer Active or Disconnected */}
        {snifferRunning ? (
          <div
            role="status"
            className="flex items-center gap-2 rounded-lg border border-amber-500/45 bg-amber-950/35 px-3 py-1.5 text-[11px] font-semibold text-amber-200"
          >
            <Radio className="h-3.5 w-3.5 shrink-0 text-amber-300" aria-hidden="true" />
            <span>
              Manual commands paused while Passive CAN Sniffer is active. Stop Sniffer to send AT /
              UDS commands.
            </span>
          </div>
        ) : !session ? (
          <div
            role="status"
            className="flex items-center gap-2 rounded-lg border border-slate-700/80 bg-slate-900/80 px-3 py-1.5 text-[11px] font-medium text-slate-300"
          >
            <Info className="h-3.5 w-3.5 shrink-0 text-sky-400" aria-hidden="true" />
            <span>
              Not connected to an adapter — viewing buffered log history (sending disabled).
            </span>
          </div>
        ) : null}

        {/* Log Output Viewport */}
        <div
          ref={scrollRef}
          className="h-44 overflow-y-auto rounded-lg border border-slate-800 bg-slate-950/90 p-2.5 font-mono text-xs space-y-1"
        >
          {terminalLogs.length === 0 ? (
            <div className="flex h-full flex-col items-center justify-center text-center text-slate-400">
              <p className="font-semibold text-slate-300">No adapter frames logged yet</p>
              <p className="mt-1 text-[11px] text-slate-400">
                Connect an adapter or tap a quick command to inspect AT / ST / UDS traffic.
              </p>
            </div>
          ) : (
            terminalLogs.map((entry) => (
              <div key={entry.id} className="flex gap-2">
                <span className="shrink-0 text-slate-400">
                  {new Date(entry.timestamp).toLocaleTimeString()}
                </span>
                <span
                  className={
                    entry.direction === 'tx'
                      ? 'break-all text-orange-300'
                      : entry.direction === 'rx'
                        ? 'break-all text-emerald-300'
                        : entry.direction === 'error'
                          ? 'break-all text-red-400'
                          : 'break-all text-sky-300'
                  }
                >
                  {entry.direction === 'tx' ? '>' : entry.direction === 'rx' ? '<' : '#'}{' '}
                  {entry.text}
                </span>
              </div>
            ))
          )}
        </div>

        {/* Manual Command Entry Form */}
        <form onSubmit={handleSubmit} className="flex gap-2">
          <label htmlFor={inputId} className="sr-only">
            Raw AT, ST, or UDS hex command
          </label>
          <input
            id={inputId}
            aria-label="Raw AT, ST, or UDS hex command"
            value={cmdInput}
            onChange={(e) => setCmdInput(e.target.value)}
            disabled={inputDisabled}
            placeholder={
              snifferRunning
                ? 'Paused while Passive CAN Sniffer is running...'
                : !session
                  ? 'Connect an OBD adapter to send commands...'
                  : 'Enter AT, STP, or hex UDS command (e.g. STPRS, ATSH 747, 22 F1 90)...'
            }
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
            className="min-h-[44px] flex-1 rounded-xl border border-slate-700 bg-slate-950 px-3 font-mono text-xs text-slate-100 placeholder:text-slate-400 disabled:opacity-50"
          />
          <button
            type="submit"
            disabled={inputDisabled || sending || !cmdInput.trim()}
            className="flex min-h-[44px] shrink-0 items-center gap-1.5 rounded-xl border border-orange-500/60 bg-orange-500/20 px-4 font-mono text-xs font-bold text-orange-200 transition hover:bg-orange-500/30 disabled:opacity-40"
          >
            <Send className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Send</span>
          </button>
        </form>
      </div>
    </div>
  );
};
