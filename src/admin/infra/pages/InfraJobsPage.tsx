import React, { useEffect, useMemo, useState } from 'react';
import { ListChecks, RefreshCcw, Timer } from 'lucide-react';
import { fetchInfraJobs } from '../api';
import type { InfraJobsResponse, JobType, TimeRange } from '../types';
import { useUI } from '../../../context/UIContext';

const RANGE_OPTIONS: Array<{ value: TimeRange; label: string }> = [
  { value: '24h', label: '24h' },
  { value: '7d', label: '7d' },
  { value: '30d', label: '30d' },
];

function toSeconds(durationMs: number | null) {
  if (durationMs == null) return '—';
  return `${(durationMs / 1000).toFixed(1)}s`;
}

export function InfraJobsPage() {
  const { toast } = useUI();
  const [range, setRange] = useState<TimeRange>('24h');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [payload, setPayload] = useState<InfraJobsResponse | null>(null);

  const load = async (nextRange: TimeRange, options?: { silent?: boolean }) => {
    const silent = !!options?.silent;
    if (!silent) setLoading(true);
    if (silent) setRefreshing(true);
    setError(null);

    try {
      const data = await fetchInfraJobs(nextRange);
      setPayload(data);
    } catch (err: any) {
      const message = err?.message || 'Falha ao carregar dados de jobs.';
      setError(message);
      if (silent) toast({ kind: 'error', message });
    } finally {
      if (!silent) setLoading(false);
      if (silent) setRefreshing(false);
    }
  };

  useEffect(() => {
    void load(range);
  }, [range]);

  const rows = useMemo(() => {
    if (!payload) return [];
    const types: JobType[] = ['STORYBOARD_GENERATION', 'VIDEO_RENDER', 'BATCH_PROCESSING'];
    return types.map((type) => ({
      type,
      ...payload.byType[type],
    }));
  }, [payload]);

  if (loading) {
    return (
      <div className="text-white text-center p-10">
        <p className="text-sm font-semibold text-gray-300">Carregando jobs...</p>
      </div>
    );
  }

  if (error || !payload) {
    return (
      <div className="text-center p-10 space-y-4">
        <p className="text-red-400 font-bold">⛔ {error || 'Sem dados de jobs.'}</p>
        <button
          type="button"
          onClick={() => void load(range)}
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
          <h2 className="text-2xl font-black text-white tracking-tight">Jobs e Performance</h2>
          <p className="text-sm text-gray-400">Filas, falhas e latência por tipo de processamento.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-lg border border-gray-700 overflow-hidden">
            {RANGE_OPTIONS.map((option) => (
              <button
                key={option.value}
                type="button"
                onClick={() => setRange(option.value)}
                className={`px-3 py-2 text-xs font-black uppercase tracking-wider transition-colors ${
                  range === option.value
                    ? 'bg-indigo-600 text-white'
                    : 'bg-gray-900 text-gray-300 hover:bg-gray-800'
                }`}
              >
                {option.label}
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={() => void load(range, { silent: true })}
            className="px-3 py-2 rounded-lg bg-gray-800 hover:bg-gray-700 text-white text-xs font-black inline-flex items-center gap-2"
            disabled={refreshing}
          >
            <RefreshCcw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
            Atualizar
          </button>
        </div>
      </header>

      <section className="rounded-xl border border-gray-700 bg-gray-800/80 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm text-gray-300">
            <thead className="bg-gray-900 text-[11px] uppercase tracking-wider text-gray-400">
              <tr>
                <th className="px-4 py-3">Tipo</th>
                <th className="px-4 py-3">Fila</th>
                <th className="px-4 py-3">Running</th>
                <th className="px-4 py-3">Concluídos</th>
                <th className="px-4 py-3">Falhas</th>
                <th className="px-4 py-3">P95</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-700">
              {rows.map((row) => (
                <tr key={row.type}>
                  <td className="px-4 py-3 font-semibold text-gray-100 inline-flex items-center gap-1.5">
                    <ListChecks className="w-3.5 h-3.5 text-indigo-300" />
                    {row.type}
                  </td>
                  <td className="px-4 py-3">{row.queued}</td>
                  <td className="px-4 py-3">{row.running}</td>
                  <td className="px-4 py-3 text-emerald-300">{row.completed24h}</td>
                  <td className="px-4 py-3 text-amber-300">{row.failed24h}</td>
                  <td className="px-4 py-3 inline-flex items-center gap-1.5">
                    <Timer className="w-3.5 h-3.5 text-gray-400" />
                    {toSeconds(row.p95DurationMs)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="rounded-xl border border-gray-700 bg-gray-800/80 p-4">
        <h3 className="text-sm font-black uppercase tracking-wider text-gray-200">Falhas recentes</h3>
        <div className="mt-3 space-y-2">
          {payload.recentFailures.length === 0 ? (
            <p className="text-sm text-emerald-300 font-semibold">Nenhuma falha recente.</p>
          ) : (
            payload.recentFailures.map((item) => (
              <div key={item.id} className="rounded-lg border border-gray-700 bg-gray-900/70 p-3">
                <p className="text-xs font-semibold text-gray-100">{item.type}</p>
                <p className="text-sm text-gray-300 mt-1">{item.message}</p>
                <p className="text-[11px] text-gray-500 mt-1">
                  {new Date(item.createdAt).toLocaleString('pt-BR')}
                </p>
              </div>
            ))
          )}
        </div>
      </section>
    </div>
  );
}
