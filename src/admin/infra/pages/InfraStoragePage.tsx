import React, { useEffect, useState } from 'react';
import { Database, HardDrive, RefreshCcw, Trash2 } from 'lucide-react';
import { fetchInfraStorage } from '../api';
import type { InfraStorageResponse, TimeRange } from '../types';
import { useUI } from '../../../context/UIContext';

const RANGE_OPTIONS: Array<{ value: TimeRange; label: string }> = [
  { value: '7d', label: '7d' },
  { value: '30d', label: '30d' },
];

function numberGb(value: number) {
  return `${value.toFixed(1)} GB`;
}

export function InfraStoragePage() {
  const { toast } = useUI();
  const [range, setRange] = useState<TimeRange>('7d');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [data, setData] = useState<InfraStorageResponse | null>(null);

  const load = async (nextRange: TimeRange, options?: { silent?: boolean }) => {
    const silent = !!options?.silent;
    if (!silent) setLoading(true);
    if (silent) setRefreshing(true);
    setError(null);

    try {
      const response = await fetchInfraStorage(nextRange);
      setData(response);
    } catch (err: any) {
      const message = err?.message || 'Falha ao carregar métricas de storage.';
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

  if (loading) {
    return (
      <div className="text-white text-center p-10">
        <p className="text-sm font-semibold text-gray-300">Carregando storage...</p>
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="text-center p-10 space-y-4">
        <p className="text-red-400 font-bold">⛔ {error || 'Sem dados de storage.'}</p>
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
          <h2 className="text-2xl font-black text-white tracking-tight">Storage</h2>
          <p className="text-sm text-gray-400">Consumo de disco, banco e crescimento por tabela.</p>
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

      <section className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <article className="rounded-xl border border-gray-700 bg-gray-800/80 p-4">
          <p className="text-[11px] uppercase tracking-wider text-gray-500 font-bold">Disk usado</p>
          <p className="mt-2 text-2xl font-black text-white">{data.diskUsedPct.toFixed(1)}%</p>
        </article>
        <article className="rounded-xl border border-gray-700 bg-gray-800/80 p-4">
          <p className="text-[11px] uppercase tracking-wider text-gray-500 font-bold">Disk livre</p>
          <p className="mt-2 text-2xl font-black text-white">{numberGb(data.diskFreeGb)}</p>
        </article>
        <article className="rounded-xl border border-gray-700 bg-gray-800/80 p-4">
          <p className="text-[11px] uppercase tracking-wider text-gray-500 font-bold">Docker reclaimable</p>
          <p className="mt-2 text-2xl font-black text-white">{numberGb(data.dockerReclaimableGb)}</p>
        </article>
        <article className="rounded-xl border border-gray-700 bg-gray-800/80 p-4">
          <p className="text-[11px] uppercase tracking-wider text-gray-500 font-bold">/tmp storyflow</p>
          <p className="mt-2 text-2xl font-black text-white">{numberGb(data.tmpStoryflowGb)}</p>
        </article>
      </section>

      <section className="grid grid-cols-1 xl:grid-cols-3 gap-4">
        <article className="rounded-xl border border-gray-700 bg-gray-800/80 p-4 xl:col-span-2">
          <h3 className="text-sm font-black uppercase tracking-wider text-gray-200 inline-flex items-center gap-2">
            <Database className="w-4 h-4 text-indigo-300" />
            Top Tabelas (crescimento)
          </h3>
          <div className="mt-3 overflow-x-auto">
            <table className="w-full text-left text-sm text-gray-300">
              <thead className="text-[11px] uppercase tracking-wider text-gray-500">
                <tr>
                  <th className="py-2">Tabela</th>
                  <th className="py-2">Tamanho</th>
                  <th className="py-2">+24h</th>
                  <th className="py-2">+7d</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-700">
                {data.topTables.map((row) => (
                  <tr key={row.table}>
                    <td className="py-2 text-gray-100 font-semibold">{row.table}</td>
                    <td className="py-2">{numberGb(row.sizeGb)}</td>
                    <td className="py-2 text-amber-200">+{numberGb(row.growth24hGb)}</td>
                    <td className="py-2 text-indigo-200">+{numberGb(row.growth7dGb)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </article>

        <article className="rounded-xl border border-gray-700 bg-gray-800/80 p-4 space-y-3">
          <h3 className="text-sm font-black uppercase tracking-wider text-gray-200 inline-flex items-center gap-2">
            <HardDrive className="w-4 h-4 text-indigo-300" />
            Tendência e Forecast
          </h3>
          <div className="rounded-lg border border-gray-700 bg-gray-900/70 p-3">
            <p className="text-xs text-gray-400">DB total</p>
            <p className="text-xl font-black text-white">{numberGb(data.dbSizeGb)}</p>
            <p className="text-xs text-amber-300 mt-1">Crescimento/dia: +{numberGb(data.dbDailyGrowthGb)}</p>
          </div>
          <div className="rounded-lg border border-gray-700 bg-gray-900/70 p-3">
            <p className="text-xs text-gray-400">Dias estimados até 80% de disco</p>
            <p className="text-xl font-black text-white">
              {data.forecastDaysTo80Pct == null ? '—' : `${data.forecastDaysTo80Pct} dias`}
            </p>
          </div>
          <div className="rounded-lg border border-gray-700 bg-gray-900/70 p-3">
            <p className="text-xs text-gray-400 mb-2">Uso de disco (amostras)</p>
            <div className="space-y-1">
              {data.diskTrend.map((point) => (
                <div key={point.ts} className="flex items-center justify-between text-xs">
                  <span className="text-gray-400">
                    {new Date(point.ts).toLocaleDateString('pt-BR')}
                  </span>
                  <span className="text-gray-200 font-semibold">{point.usedPct.toFixed(1)}%</span>
                </div>
              ))}
            </div>
          </div>
          <p className="text-[11px] text-gray-500 inline-flex items-center gap-1">
            <Trash2 className="w-3 h-3" />
            Considere ação quando Disk {'>'} 80%.
          </p>
        </article>
      </section>
    </div>
  );
}
