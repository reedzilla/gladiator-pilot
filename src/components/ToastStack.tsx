import React from 'react';
import { AlertTriangle, CheckCircle2, Info, X, XCircle } from 'lucide-react';

export interface ToastItem {
  id: string;
  tone: 'success' | 'warn' | 'error' | 'info';
  title: string;
  detail?: string;
}

export interface ToastStackProps {
  toasts: ToastItem[];
  onDismiss: (id: string) => void;
}

const TONE_CONFIG: Record<
  ToastItem['tone'],
  {
    icon: React.FC<{ className?: string }>;
    cardClass: string;
    iconClass: string;
    titleClass: string;
  }
> = {
  success: {
    icon: CheckCircle2,
    cardClass: 'border-emerald-500/55 bg-slate-950/95',
    iconClass: 'text-emerald-400',
    titleClass: 'text-emerald-100',
  },
  warn: {
    icon: AlertTriangle,
    cardClass: 'border-amber-500/60 bg-slate-950/95',
    iconClass: 'text-amber-400',
    titleClass: 'text-amber-100',
  },
  error: {
    icon: XCircle,
    cardClass: 'border-red-500/65 bg-slate-950/95',
    iconClass: 'text-red-400',
    titleClass: 'text-red-100',
  },
  info: {
    icon: Info,
    cardClass: 'border-sky-500/55 bg-slate-950/95',
    iconClass: 'text-sky-400',
    titleClass: 'text-sky-100',
  },
};

/**
 * Global floating toast notification stack positioned safely above the mobile cab bottom dock.
 */
export const ToastStack: React.FC<ToastStackProps> = ({ toasts, onDismiss }) => {
  return (
    <div
      aria-label="Notifications"
      className="fixed right-3 left-3 sm:left-auto sm:w-96 bottom-[calc(76px+env(safe-area-inset-bottom))] md:bottom-5 md:right-5 z-50 flex flex-col gap-2 pointer-events-none"
    >
      {toasts.map((toast) => {
        const config = TONE_CONFIG[toast.tone];
        const Icon = config.icon;

        return (
          <div
            key={toast.id}
            role={toast.tone === 'error' ? 'alert' : 'status'}
            aria-live="polite"
            className={`gp-toast-card pointer-events-auto flex items-start gap-2.5 rounded-xl border-2 py-2 pr-1.5 pl-3 shadow-2xl backdrop-blur-md ${config.cardClass}`}
          >
            <Icon className={`mt-2 h-4 w-4 shrink-0 ${config.iconClass}`} aria-hidden="true" />
            <div className="min-w-0 flex-1 py-1">
              <p className={`text-xs font-extrabold leading-snug ${config.titleClass}`}>
                {toast.title}
              </p>
              {toast.detail && (
                <p className="mt-0.5 break-words text-[11px] leading-relaxed text-slate-300">
                  {toast.detail}
                </p>
              )}
            </div>
            <button
              type="button"
              onClick={() => onDismiss(toast.id)}
              aria-label="Dismiss notification"
              className="flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-lg text-slate-400 transition hover:bg-slate-800/80 hover:text-slate-100"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        );
      })}
    </div>
  );
};

export default ToastStack;
