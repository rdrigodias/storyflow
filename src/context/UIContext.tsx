import React, { createContext, useCallback, useContext, useMemo, useRef, useState } from 'react';

type ToastKind = 'success' | 'error' | 'info' | 'warning';

type ToastInput = {
  message: string;
  kind?: ToastKind;
  durationMs?: number;
};

type ToastItem = {
  id: string;
  message: string;
  kind: ToastKind;
};

type ConfirmOptions = {
  title: string;
  description?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
};

type ConfirmState = ConfirmOptions & {
  open: boolean;
};

interface UIContextType {
  toast: (input: ToastInput) => void;
  confirm: (options: ConfirmOptions) => Promise<boolean>;
}

const UIContext = createContext<UIContextType | undefined>(undefined);

function toastClasses(kind: ToastKind) {
  if (kind === 'success') return 'border-emerald-500/40 bg-emerald-500/10 text-emerald-200';
  if (kind === 'warning') return 'border-amber-500/40 bg-amber-500/10 text-amber-200';
  if (kind === 'error') return 'border-red-500/40 bg-red-500/10 text-red-200';
  return 'border-sky-500/40 bg-sky-500/10 text-sky-200';
}

export function UIProvider({ children }: { children: React.ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [confirmState, setConfirmState] = useState<ConfirmState>({
    open: false,
    title: '',
    description: '',
    confirmLabel: 'Confirmar',
    cancelLabel: 'Cancelar',
    danger: false,
  });
  const confirmResolverRef = useRef<((value: boolean) => void) | null>(null);

  const toast = useCallback((input: ToastInput) => {
    const id = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
    const kind = input.kind || 'info';
    const durationMs = input.durationMs ?? 3500;

    setToasts((current) => [...current, { id, message: input.message, kind }]);

    window.setTimeout(() => {
      setToasts((current) => current.filter((item) => item.id !== id));
    }, durationMs);
  }, []);

  const confirm = useCallback((options: ConfirmOptions) => {
    return new Promise<boolean>((resolve) => {
      confirmResolverRef.current = resolve;
      setConfirmState({
        open: true,
        title: options.title,
        description: options.description || '',
        confirmLabel: options.confirmLabel || 'Confirmar',
        cancelLabel: options.cancelLabel || 'Cancelar',
        danger: !!options.danger,
      });
    });
  }, []);

  const closeConfirm = useCallback((result: boolean) => {
    setConfirmState((current) => ({ ...current, open: false }));
    const resolver = confirmResolverRef.current;
    confirmResolverRef.current = null;
    if (resolver) resolver(result);
  }, []);

  const value = useMemo(
    () => ({
      toast,
      confirm,
    }),
    [toast, confirm]
  );

  return (
    <UIContext.Provider value={value}>
      {children}

      <div className="fixed top-4 right-4 z-[170] space-y-2 w-[min(90vw,420px)]">
        {toasts.map((item) => (
          <div
            key={item.id}
            className={`border rounded-xl px-4 py-3 backdrop-blur-md shadow-xl ${toastClasses(item.kind)}`}
            role="status"
            aria-live="polite"
          >
            <p className="text-sm font-semibold">{item.message}</p>
          </div>
        ))}
      </div>

      {confirmState.open && (
        <div className="fixed inset-0 z-[180] bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-md rounded-2xl border border-gray-700 bg-gray-900 p-6 shadow-2xl">
            <h2 className="text-lg font-black text-white">{confirmState.title}</h2>
            {confirmState.description ? (
              <p className="mt-2 text-sm text-gray-300">{confirmState.description}</p>
            ) : null}

            <div className="mt-6 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => closeConfirm(false)}
                className="px-4 py-2 rounded-lg bg-gray-800 hover:bg-gray-700 text-sm font-bold text-white"
              >
                {confirmState.cancelLabel}
              </button>
              <button
                type="button"
                onClick={() => closeConfirm(true)}
                className={`px-4 py-2 rounded-lg text-sm font-bold text-white ${
                  confirmState.danger
                    ? 'bg-red-600 hover:bg-red-500'
                    : 'bg-indigo-600 hover:bg-indigo-500'
                }`}
              >
                {confirmState.confirmLabel}
              </button>
            </div>
          </div>
        </div>
      )}
    </UIContext.Provider>
  );
}

export function useUI() {
  const context = useContext(UIContext);
  if (!context) {
    throw new Error('useUI must be used within UIProvider');
  }
  return context;
}
