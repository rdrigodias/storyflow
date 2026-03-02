import React, { useEffect, useState } from "react";

interface ApiKeyModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSave: (apiKey: string) => Promise<void>; // o salvamento/validação acontece fora (backend)
  onLoadCurrentKey?: () => Promise<string | null>;
  onDelete?: () => Promise<boolean>;
  canClose: boolean;
}

export function ApiKeyModal({
  isOpen,
  onClose,
  onSave,
  onLoadCurrentKey,
  onDelete,
  canClose,
}: ApiKeyModalProps) {
  const [keyInput, setKeyInput] = useState("");
  const [showKey, setShowKey] = useState(false);
  const [loading, setLoading] = useState(false);
  const [loadingSavedKey, setLoadingSavedKey] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [status, setStatus] = useState<"idle" | "success" | "error">("idle");
  const [message, setMessage] = useState("");

  const resetModalState = () => {
    setKeyInput("");
    setShowKey(false);
    setLoading(false);
    setLoadingSavedKey(false);
    setDeleting(false);
    setStatus("idle");
    setMessage("");
  };

  // Ao abrir: recarrega a chave salva no servidor (quando disponível).
  useEffect(() => {
    let cancelled = false;

    if (!isOpen) {
      resetModalState();
      return;
    }

    resetModalState();
    if (!onLoadCurrentKey) return;

    const loadSavedKey = async () => {
      setLoadingSavedKey(true);
      try {
        const existingKey = await onLoadCurrentKey();
        if (cancelled) return;
        setKeyInput(existingKey || "");
      } catch (e: any) {
        if (cancelled) return;
        setStatus("error");
        setMessage(e?.message || "Falha ao carregar API Key salva.");
      } finally {
        if (!cancelled) {
          setLoadingSavedKey(false);
        }
      }
    };

    void loadSavedKey();
    return () => {
      cancelled = true;
    };
  }, [isOpen, onLoadCurrentKey]);

  if (!isOpen) return null;

  const handleSave = async () => {
    setLoading(true);
    setStatus("idle");
    setMessage("");

    try {
      if (!keyInput.trim()) {
        throw new Error("Digite uma API Key.");
      }

      // delega para quem chamou salvar/validar no backend
      await onSave(keyInput.trim());

      setStatus("success");
      setMessage("API Key salva com sucesso.");
    } catch (e: any) {
      setStatus("error");
      setMessage(e?.message || "Falha ao salvar API Key.");
    } finally {
      setLoading(false);
    }
  };

  const handleDelete = async () => {
    if (!onDelete) return;

    setDeleting(true);
    setStatus("idle");
    setMessage("");

    try {
      const deleted = await onDelete();
      if (!deleted) return;

      setKeyInput("");
      setShowKey(false);
      setStatus("success");
      setMessage("API Key excluída com sucesso.");
    } catch (e: any) {
      setStatus("error");
      setMessage(e?.message || "Falha ao excluir API Key.");
    } finally {
      setDeleting(false);
    }
  };

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(keyInput || "");
      setStatus("success");
      setMessage("API Key copiada.");
    } catch {
      setStatus("error");
      setMessage("Não foi possível copiar (permissão do navegador).");
    }
  };

  const handleClearInput = () => {
    setKeyInput("");
    setShowKey(false);
    setStatus("success");
    setMessage("Campo limpo.");
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
      <div className="w-full max-w-md rounded-2xl bg-gray-900 border border-gray-800 p-6">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 className="text-lg font-black text-white">Configurar API Key</h2>
            <p className="text-sm text-gray-400 mt-1">
              Cole sua API Key do Google AI Studio. A chave é validada e salva de forma segura no servidor.
            </p>
          </div>

          <button
            className="text-gray-400 hover:text-white"
            onClick={() => canClose && onClose()}
            disabled={!canClose}
            title={!canClose ? "Você precisa salvar uma chave antes de fechar." : "Fechar"}
          >
            ✕
          </button>
        </div>

        <div className="mt-4">
          <label className="text-sm text-gray-300 font-bold">API Key</label>

          <div className="mt-2 relative">
            <input
              type={showKey ? "text" : "password"}
              value={keyInput}
              onChange={(e) => setKeyInput(e.target.value)}
              placeholder="Cole aqui..."
              className="w-full rounded-lg bg-gray-950 border border-gray-800 px-3 py-2 pr-28 text-white outline-none focus:border-indigo-600"
            />

            <div className="absolute right-2 top-1/2 -translate-y-1/2 flex items-center gap-2">
              <button
                type="button"
                className="text-gray-400 hover:text-white"
                onClick={() => setShowKey((v) => !v)}
                disabled={loadingSavedKey}
                title={showKey ? "Ocultar" : "Mostrar"}
              >
                {showKey ? "🙈" : "👁️"}
              </button>

              <button
                type="button"
                className="text-gray-400 hover:text-white"
                onClick={handleCopy}
                disabled={!keyInput || loadingSavedKey}
                title="Copiar"
              >
                📋
              </button>

              <button
                type="button"
                className="text-red-400 hover:text-red-300"
                onClick={handleClearInput}
                disabled={!keyInput || loadingSavedKey}
                title="Limpar campo"
              >
                🧹
              </button>
            </div>
          </div>

          {loadingSavedKey && (
            <p className="mt-2 text-xs text-gray-400">Carregando chave salva...</p>
          )}
        </div>

        {status !== "idle" && (
          <div
            className={`mt-3 text-sm ${
              status === "success" ? "text-green-400" : "text-red-400"
            }`}
          >
            {message}
          </div>
        )}

        <div className="mt-5 flex gap-3 justify-end">
          {onDelete && (
            <button
              className="px-4 py-2 rounded-lg bg-red-700/80 hover:bg-red-600 font-bold text-sm disabled:opacity-50"
              onClick={handleDelete}
              disabled={deleting || loading || loadingSavedKey || !keyInput}
            >
              {deleting ? "Excluindo..." : "Excluir"}
            </button>
          )}

          <button
            className="px-4 py-2 rounded-lg bg-gray-800 hover:bg-gray-700 font-bold text-sm"
            onClick={() => canClose && onClose()}
            disabled={!canClose || loading || deleting || loadingSavedKey}
          >
            Cancelar
          </button>

          <button
            className="px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 font-bold text-sm disabled:opacity-50"
            onClick={handleSave}
            disabled={loading || deleting || loadingSavedKey}
          >
            {loading ? "Salvando..." : "Salvar"}
          </button>
        </div>
      </div>
    </div>
  );
}
