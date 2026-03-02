import React, { useEffect, useState } from 'react';
import { CheckCircle2, Clock3, RefreshCcw, ShieldAlert, Wrench } from 'lucide-react';
import { fetchInfraOps } from '../api';
import type { InfraOpsResponse } from '../types';
import { useUI } from '../../../context/UIContext';

function statusClasses(success: boolean) {
  if (success) return 'border-emerald-500/40 bg-emerald-500/10 text-emerald-200';
  return 'border-amber-500/40 bg-amber-500/10 text-amber-200';
}

export function InfraOpsPage() {
  const { toast } = useUI();
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [payload, setPayload] = useState<InfraOpsResponse | null>(null);

  const load = async (options?: { silent?: boolean }) => {
    const silent = !!options?.silent;
    if (!silent) setLoading(true);
    if (silent) setRefreshing(true);
    setError(null);

    try {
      const data = await fetchInfraOps();
      setPayload(data);
    } catch (err: any) {
      const message = err?.message || 'Falha ao carregar status operacional.';
      setError(message);
      if (silent) toast({ kind: 'error', message });
    } finally {
      if (!silent) setLoading(false);
      if (silent) setRefreshing(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  if (loading) {
    return (
      <div className="text-white text-center p-10">
        <p className="text-sm font-semibold text-gray-300">Carregando operações...</p>
      </div>
    );
  }

  if (error || !payload) {
    return (
      <div className="text-center p-10 space-y-4">
        <p className="text-red-400 font-bold">⛔ {error || 'Sem dados operacionais.'}</p>
        <button
          type="button"
          onClick={() => void load()}
          className="px-4 py-2 rounded-lg bg-gray-800 hover:bg-gray-700 text-white text-sm font-bold"
        >
          Tentar novamente
        </button>
      </div>
    );
  }

  return (
    <div className="container mx-auto p-6 max-w-7xl space-y-6">
      <header className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div>
          <h2 className="text-2xl font-black text-white tracking-tight">Higiene Operacional</h2>
          <p className="text-sm text-gray-400">Execuções de limpeza e manutenção do ambiente.</p>
        </div>
        <button
          type="button"
          onClick={() => void load({ silent: true })}
          className="px-3 py-2 rounded-lg bg-gray-800 hover:bg-gray-700 text-white text-xs font-black inline-flex items-center gap-2"
          disabled={refreshing}
        >
          <RefreshCcw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
          Atualizar
        </button>
      </header>

      <section className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
        {payload.routines.map((routine) => (
          <article key={routine.id} className="rounded-xl border border-gray-700 bg-gray-800/80 p-4 space-y-3">
            <div className="flex items-start justify-between gap-2">
              <p className="text-sm font-black text-gray-100 inline-flex items-center gap-2">
                <Wrench className="w-4 h-4 text-indigo-300" />
                {routine.name}
              </p>
              <span
                className={`px-2 py-1 rounded-full border text-[10px] uppercase tracking-wider font-black ${statusClasses(
                  routine.success
                )}`}
              >
                {routine.success ? 'ok' : 'falhou'}
              </span>
            </div>

            <div className="rounded-lg border border-gray-700 bg-gray-900/70 p-3 text-xs space-y-1">
              <p className="text-gray-400 inline-flex items-center gap-1.5">
                <Clock3 className="w-3.5 h-3.5" />
                Última execução:{' '}
                <span className="text-gray-200">
                  {routine.lastRunAt ? new Date(routine.lastRunAt).toLocaleString('pt-BR') : 'Nunca'}
                </span>
              </p>
              <p className="text-gray-400">
                Duração:{' '}
                <span className="text-gray-200">
                  {routine.durationMs == null ? '—' : `${(routine.durationMs / 1000).toFixed(1)}s`}
                </span>
              </p>
              <p className="text-gray-400">
                Espaço liberado:{' '}
                <span className="text-gray-200">{routine.freedGb.toFixed(2)} GB</span>
              </p>
            </div>

            <p className="text-xs text-gray-300">
              {routine.message || 'Sem observações adicionais.'}
            </p>
          </article>
        ))}
      </section>

      <section className="rounded-xl border border-gray-700 bg-gray-800/80 p-4">
        <h3 className="text-sm font-black uppercase tracking-wider text-gray-200 inline-flex items-center gap-2">
          <ShieldAlert className="w-4 h-4 text-amber-300" />
          Boas práticas
        </h3>
        <ul className="mt-3 text-xs text-gray-300 space-y-1">
          <li className="inline-flex items-center gap-1.5">
            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-300" />
            Limpeza de `/tmp/storyflow-video-jobs` diária.
          </li>
          <li className="inline-flex items-center gap-1.5">
            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-300" />
            `docker builder prune` semanal com janela controlada.
          </li>
          <li className="inline-flex items-center gap-1.5">
            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-300" />
            Retenção de jobs e versionamento com política fixa.
          </li>
        </ul>
      </section>
    </div>
  );
}
