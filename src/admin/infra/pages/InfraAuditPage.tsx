import React, { useEffect, useState } from 'react';
import { RefreshCcw, Search } from 'lucide-react';
import { fetchInfraAudit } from '../api';
import type { InfraAuditResponse, TimeRange } from '../types';
import { useUI } from '../../../context/UIContext';

const RANGE_OPTIONS: Array<{ value: TimeRange; label: string }> = [
  { value: '24h', label: '24h' },
  { value: '7d', label: '7d' },
  { value: '30d', label: '30d' },
];

export function InfraAuditPage() {
  const { toast } = useUI();
  const [range, setRange] = useState<TimeRange>('7d');
  const [searchUser, setSearchUser] = useState('');
  const [searchAction, setSearchAction] = useState('');
  const [userFilter, setUserFilter] = useState('');
  const [actionFilter, setActionFilter] = useState('');
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [payload, setPayload] = useState<InfraAuditResponse | null>(null);

  const load = async (options?: { silent?: boolean }) => {
    const silent = !!options?.silent;
    if (!silent) setLoading(true);
    if (silent) setRefreshing(true);
    setError(null);
    try {
      const data = await fetchInfraAudit({
        range,
        page,
        limit: 20,
        userEmail: userFilter || undefined,
        action: actionFilter || undefined,
      });
      setPayload(data);
    } catch (err: any) {
      const message = err?.message || 'Falha ao carregar auditoria.';
      setError(message);
      if (silent) toast({ kind: 'error', message });
    } finally {
      if (!silent) setLoading(false);
      if (silent) setRefreshing(false);
    }
  };

  useEffect(() => {
    void load();
  }, [range, page, userFilter, actionFilter]);

  const submitFilters = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setPage(1);
    setUserFilter(searchUser.trim());
    setActionFilter(searchAction.trim());
  };

  const clearFilters = () => {
    setSearchUser('');
    setSearchAction('');
    setUserFilter('');
    setActionFilter('');
    setPage(1);
  };

  if (loading) {
    return (
      <div className="text-white text-center p-10">
        <p className="text-sm font-semibold text-gray-300">Carregando auditoria...</p>
      </div>
    );
  }

  if (error || !payload) {
    return (
      <div className="text-center p-10 space-y-4">
        <p className="text-red-400 font-bold">⛔ {error || 'Sem dados de auditoria.'}</p>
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

  const totalPages = Math.max(1, Math.ceil(payload.total / payload.limit));

  return (
    <div className="container mx-auto p-6 max-w-7xl space-y-6">
      <header className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div>
          <h2 className="text-2xl font-black text-white tracking-tight">Auditoria</h2>
          <p className="text-sm text-gray-400">Rastreamento de ações administrativas no painel.</p>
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

      <section className="flex flex-wrap gap-2">
        <div className="inline-flex rounded-lg border border-gray-700 overflow-hidden">
          {RANGE_OPTIONS.map((option) => (
            <button
              key={option.value}
              type="button"
              onClick={() => {
                setRange(option.value);
                setPage(1);
              }}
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
      </section>

      <form onSubmit={submitFilters} className="flex flex-col md:flex-row gap-2">
        <input
          type="text"
          value={searchUser}
          onChange={(e) => setSearchUser(e.target.value)}
          placeholder="Filtrar por e-mail..."
          className="w-full bg-gray-900 border border-gray-700 rounded-lg px-3 py-2 text-xs text-white"
        />
        <input
          type="text"
          value={searchAction}
          onChange={(e) => setSearchAction(e.target.value)}
          placeholder="Filtrar por ação..."
          className="w-full bg-gray-900 border border-gray-700 rounded-lg px-3 py-2 text-xs text-white"
        />
        <button
          type="submit"
          className="px-3 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-black inline-flex items-center gap-1.5"
        >
          <Search className="w-3.5 h-3.5" />
          Buscar
        </button>
        <button
          type="button"
          onClick={clearFilters}
          className="px-3 py-2 rounded-lg bg-gray-700 hover:bg-gray-600 text-white text-xs font-black"
        >
          Limpar
        </button>
      </form>

      <section className="rounded-xl border border-gray-700 bg-gray-800/80 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm text-gray-300">
            <thead className="bg-gray-900 text-[11px] uppercase tracking-wider text-gray-400">
              <tr>
                <th className="px-4 py-3">Data/Hora</th>
                <th className="px-4 py-3">Usuário</th>
                <th className="px-4 py-3">Ação</th>
                <th className="px-4 py-3">Alvo</th>
                <th className="px-4 py-3">Resultado</th>
                <th className="px-4 py-3">IP</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-700">
              {payload.items.length === 0 ? (
                <tr>
                  <td className="px-4 py-6 text-gray-500" colSpan={6}>
                    Nenhum registro encontrado para os filtros atuais.
                  </td>
                </tr>
              ) : (
                payload.items.map((item) => (
                  <tr key={item.id}>
                    <td className="px-4 py-3 text-xs text-gray-300">
                      {new Date(item.createdAt).toLocaleString('pt-BR')}
                    </td>
                    <td className="px-4 py-3 text-xs text-gray-100 font-semibold">{item.userEmail}</td>
                    <td className="px-4 py-3 text-xs">{item.action}</td>
                    <td className="px-4 py-3 text-xs">{item.target}</td>
                    <td className="px-4 py-3 text-xs">
                      <span
                        className={`px-2 py-1 rounded-full text-[10px] font-black uppercase tracking-wider ${
                          item.result === 'success'
                            ? 'bg-emerald-500/10 text-emerald-200 border border-emerald-500/30'
                            : 'bg-red-500/10 text-red-200 border border-red-500/30'
                        }`}
                      >
                        {item.result}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-xs text-gray-400">{item.ip || '—'}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>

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
          Página {page} de {totalPages}
        </span>
        <button
          type="button"
          onClick={() => setPage((prev) => Math.min(totalPages, prev + 1))}
          disabled={page >= totalPages}
          className="px-3 py-2 rounded-lg bg-gray-800 hover:bg-gray-700 text-white text-xs font-bold disabled:opacity-40"
        >
          Próxima
        </button>
      </div>
    </div>
  );
}
