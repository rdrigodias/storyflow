import React, { useEffect, useState } from 'react';
import { Bell, CheckCircle2, RefreshCcw, VolumeX } from 'lucide-react';
import { acknowledgeInfraAlert, fetchInfraAlerts, silenceInfraAlert } from '../api';
import type { AlertStatus, InfraAlertsResponse, Severity } from '../types';
import { useUI } from '../../../context/UIContext';

const STATUS_OPTIONS: Array<{ value: AlertStatus | ''; label: string }> = [
  { value: '', label: 'Todos status' },
  { value: 'active', label: 'Ativo' },
  { value: 'acknowledged', label: 'Reconhecido' },
  { value: 'silenced', label: 'Silenciado' },
  { value: 'resolved', label: 'Resolvido' },
];

const SEVERITY_OPTIONS: Array<{ value: Severity | ''; label: string }> = [
  { value: '', label: 'Todas severidades' },
  { value: 'warning', label: 'Atenção' },
  { value: 'critical', label: 'Crítico' },
  { value: 'emergency', label: 'Emergência' },
  { value: 'ok', label: 'OK' },
];

function severityChip(severity: Severity) {
  if (severity === 'ok') return 'border-emerald-500/40 bg-emerald-500/10 text-emerald-200';
  if (severity === 'warning') return 'border-amber-500/40 bg-amber-500/10 text-amber-200';
  if (severity === 'critical') return 'border-red-500/40 bg-red-500/10 text-red-200';
  return 'border-red-700/40 bg-red-700/20 text-red-100';
}

export function InfraAlertsPage() {
  const { toast } = useUI();
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<AlertStatus | ''>('active');
  const [severity, setSeverity] = useState<Severity | ''>('');
  const [page, setPage] = useState(1);
  const [payload, setPayload] = useState<InfraAlertsResponse | null>(null);
  const [busyAlertId, setBusyAlertId] = useState<string | null>(null);

  const load = async (options?: { silent?: boolean }) => {
    const silent = !!options?.silent;
    if (!silent) setLoading(true);
    if (silent) setRefreshing(true);
    setError(null);

    try {
      const data = await fetchInfraAlerts({
        page,
        limit: 20,
        status: status || undefined,
        severity: severity || undefined,
      });
      setPayload(data);
    } catch (err: any) {
      const message = err?.message || 'Falha ao carregar alertas.';
      setError(message);
      if (silent) toast({ kind: 'error', message });
    } finally {
      if (!silent) setLoading(false);
      if (silent) setRefreshing(false);
    }
  };

  useEffect(() => {
    void load();
  }, [page, severity, status]);

  const handleAck = async (alertId: string) => {
    try {
      setBusyAlertId(alertId);
      const result = await acknowledgeInfraAlert(alertId);
      toast({ kind: 'success', message: result.message || 'Alerta reconhecido.' });
      await load({ silent: true });
    } catch (err: any) {
      toast({ kind: 'error', message: err?.message || 'Falha ao reconhecer alerta.' });
    } finally {
      setBusyAlertId(null);
    }
  };

  const handleSilence = async (alertId: string) => {
    try {
      setBusyAlertId(alertId);
      const result = await silenceInfraAlert(alertId, 60);
      toast({ kind: 'info', message: result.message || 'Alerta silenciado.' });
      await load({ silent: true });
    } catch (err: any) {
      toast({ kind: 'error', message: err?.message || 'Falha ao silenciar alerta.' });
    } finally {
      setBusyAlertId(null);
    }
  };

  if (loading) {
    return (
      <div className="text-white text-center p-10">
        <p className="text-sm font-semibold text-gray-300">Carregando alertas...</p>
      </div>
    );
  }

  if (error || !payload) {
    return (
      <div className="text-center p-10 space-y-4">
        <p className="text-red-400 font-bold">⛔ {error || 'Sem dados de alertas.'}</p>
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
          <h2 className="text-2xl font-black text-white tracking-tight">Alert Center</h2>
          <p className="text-sm text-gray-400">Alertas de infraestrutura com ações operacionais.</p>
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

      <section className="flex flex-wrap items-center gap-2">
        <select
          value={status}
          onChange={(e) => {
            setStatus(e.target.value as AlertStatus | '');
            setPage(1);
          }}
          className="bg-gray-900 border border-gray-700 rounded-lg px-3 py-2 text-xs text-white"
        >
          {STATUS_OPTIONS.map((option) => (
            <option key={option.value || 'all'} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
        <select
          value={severity}
          onChange={(e) => {
            setSeverity(e.target.value as Severity | '');
            setPage(1);
          }}
          className="bg-gray-900 border border-gray-700 rounded-lg px-3 py-2 text-xs text-white"
        >
          {SEVERITY_OPTIONS.map((option) => (
            <option key={option.value || 'all'} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      </section>

      <section className="rounded-xl border border-gray-700 bg-gray-800/80 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm text-gray-300">
            <thead className="bg-gray-900 text-[11px] uppercase tracking-wider text-gray-400">
              <tr>
                <th className="px-4 py-3">Métrica</th>
                <th className="px-4 py-3">Severidade</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3">Atual/Limiar</th>
                <th className="px-4 py-3">Mensagem</th>
                <th className="px-4 py-3">Ações</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-700">
              {payload.items.length === 0 ? (
                <tr>
                  <td className="px-4 py-6 text-gray-500" colSpan={6}>
                    Nenhum alerta encontrado para os filtros atuais.
                  </td>
                </tr>
              ) : (
                payload.items.map((item) => (
                  <tr key={item.id}>
                    <td className="px-4 py-3">
                      <p className="font-semibold text-gray-100 inline-flex items-center gap-1.5">
                        <Bell className="w-3.5 h-3.5 text-indigo-300" />
                        {item.metric}
                      </p>
                      <p className="text-[11px] text-gray-500 mt-1">
                        Desde: {new Date(item.startedAt).toLocaleString('pt-BR')}
                      </p>
                    </td>
                    <td className="px-4 py-3">
                      <span
                        className={`px-2 py-1 rounded-full border text-[10px] uppercase tracking-wider font-black ${severityChip(item.severity)}`}
                      >
                        {item.severity}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-xs text-gray-300">{item.status}</td>
                    <td className="px-4 py-3 text-xs">
                      <span className="text-gray-100 font-semibold">{item.currentValue}</span>
                      <span className="text-gray-500"> / {item.threshold}</span>
                    </td>
                    <td className="px-4 py-3 text-xs text-gray-300 max-w-xs">{item.message}</td>
                    <td className="px-4 py-3">
                      <div className="flex flex-wrap gap-2">
                        <button
                          type="button"
                          onClick={() => void handleAck(item.id)}
                          disabled={busyAlertId === item.id}
                          className="px-2 py-1 rounded-md bg-emerald-700 hover:bg-emerald-600 text-[11px] font-black text-white inline-flex items-center gap-1 disabled:opacity-50"
                        >
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          Ack
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleSilence(item.id)}
                          disabled={busyAlertId === item.id}
                          className="px-2 py-1 rounded-md bg-gray-700 hover:bg-gray-600 text-[11px] font-black text-white inline-flex items-center gap-1 disabled:opacity-50"
                        >
                          <VolumeX className="w-3.5 h-3.5" />
                          Silenciar
                        </button>
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>

      {payload.total > payload.limit && (
        <div className="flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={() => setPage((prev) => Math.max(1, prev - 1))}
            disabled={page <= 1}
            className="px-3 py-2 rounded-lg bg-gray-800 hover:bg-gray-700 text-white text-xs font-bold disabled:opacity-40"
          >
            Anterior
          </button>
          <span className="text-xs text-gray-400">
            Página {page} de {Math.max(1, Math.ceil(payload.total / payload.limit))}
          </span>
          <button
            type="button"
            onClick={() =>
              setPage((prev) => Math.min(Math.ceil(payload.total / payload.limit), prev + 1))
            }
            disabled={page >= Math.ceil(payload.total / payload.limit)}
            className="px-3 py-2 rounded-lg bg-gray-800 hover:bg-gray-700 text-white text-xs font-bold disabled:opacity-40"
          >
            Próxima
          </button>
        </div>
      )}
    </div>
  );
}
