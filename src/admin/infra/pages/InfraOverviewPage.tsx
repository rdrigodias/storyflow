import React, { useEffect, useMemo, useState } from 'react';
import { Activity, AlertTriangle, Database, HardDrive, RefreshCcw, Server, Zap } from 'lucide-react';
import { fetchInfraAlerts, fetchInfraOverview } from '../api';
import type { AlertItem, KpiMetric, Severity, TimeRange } from '../types';
import { useUI } from '../../../context/UIContext';

const RANGE_OPTIONS: Array<{ value: TimeRange; label: string }> = [
  { value: '24h', label: '24h' },
  { value: '7d', label: '7d' },
  { value: '30d', label: '30d' },
];

function severityClasses(severity: Severity) {
  if (severity === 'ok') {
    return 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200';
  }
  if (severity === 'warning') {
    return 'border-amber-500/30 bg-amber-500/10 text-amber-200';
  }
  if (severity === 'critical') {
    return 'border-red-500/30 bg-red-500/10 text-red-200';
  }
  return 'border-red-700/40 bg-red-700/20 text-red-100';
}

function badgeLabel(severity: Severity) {
  if (severity === 'ok') return 'OK';
  if (severity === 'warning') return 'Atenção';
  if (severity === 'critical') return 'Crítico';
  return 'Emergência';
}

function formatMetric(metric: KpiMetric) {
  if (metric.unit === '%') return `${metric.value.toFixed(0)}%`;
  if (metric.unit === 'count') return `${metric.value.toFixed(0)}`;
  if (metric.unit === 'GB') return `${metric.value.toFixed(1)} GB`;
  if (metric.unit === 'MB') return `${metric.value.toFixed(1)} MB`;
  return `${metric.value.toFixed(0)} ms`;
}

function trendLabel(value?: number) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 'sem variação';
  const signal = value > 0 ? '+' : '';
  return `${signal}${value.toFixed(1)}%`;
}

function iconForMetric(id: string) {
  if (id.includes('cpu')) return Activity;
  if (id.includes('ram')) return Zap;
  if (id.includes('disk')) return HardDrive;
  if (id.includes('db')) return Database;
  return Server;
}

function formatDateTime(dateIso?: string) {
  if (!dateIso) return '—';
  const parsed = new Date(dateIso);
  if (Number.isNaN(parsed.getTime())) return '—';
  return parsed.toLocaleString('pt-BR');
}

export function InfraOverviewPage() {
  const { toast } = useUI();
  const [range, setRange] = useState<TimeRange>('24h');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<string | null>(null);
  const [metrics, setMetrics] = useState<KpiMetric[]>([]);
  const [activeAlertsCount, setActiveAlertsCount] = useState(0);
  const [alerts, setAlerts] = useState<AlertItem[]>([]);
  const [queueByType, setQueueByType] = useState<Record<string, number>>({});
  const [failureByType, setFailureByType] = useState<Record<string, number>>({});

  const load = async (nextRange: TimeRange, options?: { silent?: boolean }) => {
    const silent = !!options?.silent;
    if (!silent) {
      setLoading(true);
    } else {
      setRefreshing(true);
    }
    setError(null);

    try {
      const [overview, alertsPayload] = await Promise.all([
        fetchInfraOverview(nextRange),
        fetchInfraAlerts({ status: 'active', limit: 5, page: 1 }),
      ]);

      setMetrics(overview.metrics || []);
      setActiveAlertsCount(overview.activeAlerts || 0);
      setQueueByType(overview.queueByType || {});
      setFailureByType(overview.failure24hByType || {});
      setAlerts(alertsPayload.items || []);
      setLastUpdatedAt(overview.updatedAt || alertsPayload.updatedAt || null);
    } catch (err: any) {
      const message = err?.message || 'Falha ao carregar visão de infraestrutura.';
      setError(message);
      if (silent) {
        toast({ kind: 'error', message });
      }
    } finally {
      if (!silent) {
        setLoading(false);
      } else {
        setRefreshing(false);
      }
    }
  };

  useEffect(() => {
    void load(range);
  }, [range]);

  const queueRows = useMemo(
    () =>
      Object.entries(queueByType).map(([type, value]) => ({
        type,
        queued: value || 0,
        failed24h: failureByType[type] || 0,
      })),
    [failureByType, queueByType]
  );

  if (loading) {
    return (
      <div className="text-white text-center p-10">
        <p className="text-sm font-semibold text-gray-300">Carregando visão de infraestrutura...</p>
      </div>
    );
  }

  if (error) {
    return (
      <div className="text-center p-10 space-y-4">
        <p className="text-red-400 font-bold">⛔ {error}</p>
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
        <div className="flex items-center gap-3">
          <div className="bg-indigo-600 p-3 rounded-lg shadow-lg shadow-indigo-900/40">
            <Server className="w-7 h-7 text-white" />
          </div>
          <div>
            <h1 className="text-3xl font-black text-white tracking-tight">Infra Overview</h1>
            <p className="text-gray-400 text-sm">
              Monitoramento de capacidade, filas e alertas operacionais.
            </p>
          </div>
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

      <div className="flex flex-wrap items-center gap-3 text-xs">
        <span className="px-3 py-1 rounded-full bg-red-500/20 border border-red-500/30 text-red-200 font-semibold inline-flex items-center gap-1.5">
          <AlertTriangle className="w-3.5 h-3.5" />
          Alertas ativos: {activeAlertsCount}
        </span>
        <span className="text-gray-400">
          Última atualização: <strong className="text-gray-200">{formatDateTime(lastUpdatedAt || undefined)}</strong>
        </span>
      </div>

      <section className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-4">
        {metrics.map((metric) => {
          const Icon = iconForMetric(metric.id);
          return (
            <article
              key={metric.id}
              className="rounded-xl border border-gray-700 bg-gray-800/80 p-4 shadow-xl shadow-black/20"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="inline-flex items-center gap-2 text-gray-300 text-xs font-bold uppercase tracking-wider">
                  <Icon className="w-4 h-4 text-indigo-300" />
                  {metric.label}
                </div>
                <span
                  className={`px-2 py-1 rounded-full border text-[10px] font-black uppercase tracking-wider ${severityClasses(metric.severity)}`}
                >
                  {badgeLabel(metric.severity)}
                </span>
              </div>

              <div className="mt-3 flex items-end justify-between">
                <p className="text-2xl font-black text-white">{formatMetric(metric)}</p>
                <p className="text-xs text-gray-400">
                  {trendLabel(metric.trendPct)}
                </p>
              </div>

              <div className="mt-3 h-10 rounded-lg bg-gray-900/80 border border-gray-700 p-2">
                <div className="flex h-full items-end gap-1">
                  {(metric.sparkline || []).map((point, index) => {
                    const height = Math.max(8, Math.min(100, Math.round(point)));
                    return (
                      <span
                        key={`${metric.id}-${index}`}
                        className="flex-1 rounded-sm bg-indigo-500/80"
                        style={{ height: `${height}%` }}
                      />
                    );
                  })}
                </div>
              </div>
            </article>
          );
        })}
      </section>

      <section className="grid grid-cols-1 xl:grid-cols-2 gap-4">
        <article className="rounded-xl border border-gray-700 bg-gray-800/80 p-4 shadow-xl shadow-black/20">
          <h2 className="text-sm font-black uppercase tracking-wider text-gray-200">Fila e Falhas (24h)</h2>
          <div className="mt-3 overflow-x-auto">
            <table className="w-full text-left text-sm text-gray-300">
              <thead className="text-[11px] uppercase tracking-wider text-gray-500">
                <tr>
                  <th className="py-2">Tipo</th>
                  <th className="py-2">Em Fila</th>
                  <th className="py-2">Falhas 24h</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-700">
                {queueRows.length === 0 ? (
                  <tr>
                    <td className="py-3 text-gray-500" colSpan={3}>
                      Sem dados de fila no período.
                    </td>
                  </tr>
                ) : (
                  queueRows.map((row) => (
                    <tr key={row.type}>
                      <td className="py-2 font-semibold text-gray-100">{row.type}</td>
                      <td className="py-2">{row.queued}</td>
                      <td className="py-2">
                        <span className={row.failed24h > 0 ? 'text-amber-300 font-semibold' : 'text-emerald-300'}>
                          {row.failed24h}
                        </span>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </article>

        <article className="rounded-xl border border-gray-700 bg-gray-800/80 p-4 shadow-xl shadow-black/20">
          <h2 className="text-sm font-black uppercase tracking-wider text-gray-200">Alertas ativos</h2>
          <div className="mt-3 space-y-2">
            {alerts.length === 0 ? (
              <p className="text-sm text-emerald-300 font-semibold">Nenhum alerta ativo.</p>
            ) : (
              alerts.map((alert) => (
                <div key={alert.id} className="rounded-lg border border-gray-700 bg-gray-900/70 p-3">
                  <div className="flex items-start justify-between gap-2">
                    <p className="text-xs font-black uppercase tracking-wider text-gray-300">
                      {alert.metric}
                    </p>
                    <span
                      className={`px-2 py-1 rounded-full border text-[10px] font-black uppercase tracking-wider ${severityClasses(alert.severity)}`}
                    >
                      {badgeLabel(alert.severity)}
                    </span>
                  </div>
                  <p className="mt-1 text-sm text-gray-200">{alert.message}</p>
                  <p className="mt-1 text-xs text-gray-500">
                    Atual: <span className="text-gray-300">{alert.currentValue}</span> | Limiar:{' '}
                    <span className="text-gray-300">{alert.threshold}</span> | Desde:{' '}
                    <span className="text-gray-300">{formatDateTime(alert.startedAt)}</span>
                  </p>
                </div>
              ))
            )}
          </div>
        </article>
      </section>
    </div>
  );
}
