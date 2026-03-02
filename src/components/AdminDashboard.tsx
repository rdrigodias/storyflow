import React, { useEffect, useState } from 'react';
import { Shield, CheckCircle, XCircle, AlertTriangle, Key, Server } from 'lucide-react';
import { useUI } from '../context/UIContext';
import { getApiBase } from '../utils/apiBase';
import { InfraDashboardPage } from '../admin/infra/pages/InfraDashboardPage';

interface User {
  id: string;
  email: string;
  plan: string;
  status: string;
  expiresAt: string | null;
  role: string;
  hasGoogleApiKey?: boolean;
}

const PLAN_OPTIONS = [
  { value: 'PLAN_30_DAYS', label: '🟢 Mensal (30 Dias)' },
  { value: 'PLAN_3_MONTHS', label: '🔵 Trimestral (90 Dias)' },
  { value: 'PLAN_6_MONTHS', label: '🟣 Semestral (180 Dias)' },
  { value: 'PLAN_1_YEAR',    label: '🟡 Anual (365 Dias)' },
  { value: 'BAN_USER',       label: '🔴 BANIR USUÁRIO' },
];

// ✅ Base da API via .env (ex: https://api.storyflowai.com.br)
const API_BASE = getApiBase();
const USERS_PER_PAGE = 80;
type AdminTab = 'users' | 'infra';

export function AdminDashboard() {
  const { toast, confirm } = useUI();
  const [activeTab, setActiveTab] = useState<AdminTab>('users');
  const [users, setUsers] = useState<User[]>([]);
  const [loading, setLoading] = useState(true);
  const [searchInput, setSearchInput] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [currentPage, setCurrentPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [totalUsers, setTotalUsers] = useState(0);
  const [editingUserId, setEditingUserId] = useState<string | null>(null);
  const [selectedPlan, setSelectedPlan] = useState<string>('');
  const [newPassword, setNewPassword] = useState('');
  const [error, setError] = useState('');
  const [savingEmail, setSavingEmail] = useState<string | null>(null);
  const [updatingPasswordUserId, setUpdatingPasswordUserId] = useState<string | null>(null);
  const [deletingUserId, setDeletingUserId] = useState<string | null>(null);

  useEffect(() => {
    void fetchUsers(1, false, '');
  }, []);

  const fetchUsers = async (page = 1, silent = false, query = searchQuery) => {
    try {
      if (!silent) {
        setLoading(true);
      }
      setError('');
      const token = localStorage.getItem('token');
      const normalizedQuery = query.trim();
      const params = new URLSearchParams({
        page: String(page),
        limit: String(USERS_PER_PAGE),
      });
      if (normalizedQuery) {
        params.set('q', normalizedQuery);
      }

      const res = await fetch(`${API_BASE}/admin/users?${params.toString()}`, {
        headers: { 'Authorization': `Bearer ${token}` }
      });

      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body?.error || body?.message || 'Falha ao carregar usuários. Você é Admin?');
      }

      const data = await res.json();
      if (Array.isArray(data)) {
        // Compatibilidade com respostas antigas sem paginação.
        setUsers(data);
        setCurrentPage(1);
        setTotalPages(1);
        setTotalUsers(data.length);
        setSearchQuery(normalizedQuery);
        return;
      }

      const items = Array.isArray(data?.items) ? data.items : [];
      const resolvedPage = Number(data?.page) > 0 ? Number(data.page) : page;
      const resolvedTotalPages = Number(data?.totalPages) > 0 ? Number(data.totalPages) : 1;
      const resolvedTotal = Number(data?.total) >= 0 ? Number(data.total) : items.length;

      setUsers(items);
      setCurrentPage(resolvedPage);
      setTotalPages(resolvedTotalPages);
      setTotalUsers(resolvedTotal);
      setSearchQuery(typeof data?.q === 'string' ? data.q : normalizedQuery);
    } catch (err: any) {
      setError(err?.message || 'Falha ao carregar painel administrativo.');
      if (silent) {
        toast({ kind: 'error', message: err?.message || 'Falha ao atualizar lista de usuários.' });
      }
    } finally {
      if (!silent) {
        setLoading(false);
      }
    }
  };

  const handleUpdatePlan = async (email: string) => {
    if (!selectedPlan || savingEmail) {
      if (!selectedPlan) {
        toast({ kind: 'warning', message: 'Selecione um plano antes de salvar.' });
      }
      return;
    }

    const confirmed = await confirm({
      title: 'Confirmar alteração de plano',
      description: `Aplicar ${selectedPlan} para ${email}?`,
      confirmLabel: 'Aplicar',
      cancelLabel: 'Cancelar',
      danger: selectedPlan === 'BAN_USER',
    });
    if (!confirmed) return;

    try {
      setSavingEmail(email);
      const token = localStorage.getItem('token');

      const res = await fetch(`${API_BASE}/admin/change-plan`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`
        },
        body: JSON.stringify({ email, newPlan: selectedPlan })
      });

      if (res.ok) {
        toast({ kind: 'success', message: 'Plano atualizado com sucesso.' });
        setEditingUserId(null);
        setSelectedPlan('');
        setNewPassword('');
        await fetchUsers(currentPage, true, searchQuery);
      } else {
        const err = await res.json().catch(() => ({}));
        toast({ kind: 'error', message: err?.error || err?.message || 'Falha ao atualizar plano.' });
      }
    } catch (e: any) {
      toast({ kind: 'error', message: e?.message || 'Erro de conexão.' });
    } finally {
      setSavingEmail(null);
    }
  };

  const handleUpdatePassword = async (user: User) => {
    const cleanPassword = newPassword.trim();
    if (!cleanPassword || cleanPassword.length < 6 || updatingPasswordUserId || deletingUserId) {
      if (!cleanPassword || cleanPassword.length < 6) {
        toast({ kind: 'warning', message: 'A nova senha deve ter pelo menos 6 caracteres.' });
      }
      return;
    }

    const confirmed = await confirm({
      title: 'Confirmar alteração de senha',
      description: `Definir nova senha para ${user.email}?`,
      confirmLabel: 'Alterar senha',
      cancelLabel: 'Cancelar',
      danger: false,
    });
    if (!confirmed) return;

    try {
      setUpdatingPasswordUserId(user.id);
      const token = localStorage.getItem('token');
      const res = await fetch(`${API_BASE}/admin/users/${user.id}/password`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token || ''}`,
        },
        body: JSON.stringify({ newPassword: cleanPassword }),
      });

      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err?.error || err?.message || 'Falha ao alterar senha.');
      }

      toast({ kind: 'success', message: 'Senha alterada com sucesso.' });
      setNewPassword('');
    } catch (e: any) {
      toast({ kind: 'error', message: e?.message || 'Erro de conexão.' });
    } finally {
      setUpdatingPasswordUserId(null);
    }
  };

  const handleDeleteUser = async (user: User) => {
    if (deletingUserId || updatingPasswordUserId || savingEmail) return;

    const confirmed = await confirm({
      title: 'Excluir usuário?',
      description: `Essa ação remove ${user.email} e todos os dados relacionados.`,
      confirmLabel: 'Excluir',
      cancelLabel: 'Cancelar',
      danger: true,
    });
    if (!confirmed) return;

    try {
      setDeletingUserId(user.id);
      const token = localStorage.getItem('token');
      const res = await fetch(`${API_BASE}/admin/users/${user.id}`, {
        method: 'DELETE',
        headers: {
          Authorization: `Bearer ${token || ''}`,
        },
      });

      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err?.error || err?.message || 'Falha ao excluir usuário.');
      }

      toast({ kind: 'success', message: 'Usuário excluído com sucesso.' });
      if (editingUserId === user.id) {
        setEditingUserId(null);
        setSelectedPlan('');
        setNewPassword('');
      }
      await fetchUsers(currentPage, true, searchQuery);
    } catch (e: any) {
      toast({ kind: 'error', message: e?.message || 'Erro de conexão.' });
    } finally {
      setDeletingUserId(null);
    }
  };

  const handleSearchSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void fetchUsers(1, false, searchInput);
  };

  const handleClearSearch = () => {
    setSearchInput('');
    void fetchUsers(1, false, '');
  };

  const formatDate = (dateStr: string | null) => {
    if (!dateStr) return 'Nunca';
    return new Date(dateStr).toLocaleDateString('pt-BR');
  };

  const translatePlan = (plan: string) => {
    const map: Record<string, string> = {
      'PLAN_30_DAYS': 'Mensal',
      'PLAN_3_MONTHS': 'Trimestral',
      'PLAN_6_MONTHS': 'Semestral',
      'PLAN_1_YEAR': 'Anual'
    };
    return map[plan] || plan;
  };

  const handlePageChange = (nextPage: number) => {
    if (loading || savingEmail || updatingPasswordUserId || deletingUserId) return;
    if (nextPage < 1 || nextPage > totalPages) return;
    if (nextPage === currentPage) return;
    void fetchUsers(nextPage, false, searchQuery);
  };

  return (
    <div className="container mx-auto p-6 max-w-6xl">
      <div className="flex items-center gap-3 mb-8">
        <div className="bg-red-600 p-3 rounded-lg shadow-lg">
          <Shield className="w-8 h-8 text-white" />
        </div>
        <div>
          <h1 className="text-3xl font-black text-white tracking-tight">Painel Admin</h1>
          <p className="text-gray-400">
            {activeTab === 'infra'
              ? 'Monitoramento de recursos e saúde operacional'
              : 'Gerenciamento seguro de usuários'}
          </p>
          {activeTab === 'users' && (
            <p className="text-xs text-gray-500 mt-1">
              Total: {totalUsers} usuário{totalUsers === 1 ? '' : 's'} | Página {currentPage} de {totalPages}
            </p>
          )}
        </div>
      </div>

      <div className="mb-6 inline-flex rounded-lg border border-gray-700 overflow-hidden">
        <button
          type="button"
          onClick={() => setActiveTab('users')}
          className={`px-4 py-2 text-xs font-black uppercase tracking-wider transition-colors inline-flex items-center gap-2 ${
            activeTab === 'users'
              ? 'bg-red-600 text-white'
              : 'bg-gray-900 text-gray-300 hover:bg-gray-800'
          }`}
        >
          <Shield className="w-3.5 h-3.5" />
          Usuários
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('infra')}
          className={`px-4 py-2 text-xs font-black uppercase tracking-wider transition-colors inline-flex items-center gap-2 ${
            activeTab === 'infra'
              ? 'bg-indigo-600 text-white'
              : 'bg-gray-900 text-gray-300 hover:bg-gray-800'
          }`}
        >
          <Server className="w-3.5 h-3.5" />
          Infra
        </button>
      </div>

      {activeTab === 'infra' ? (
        <div className="-mx-6">
          <InfraDashboardPage />
        </div>
      ) : (
        <>
      {loading ? (
        <div className="text-white text-center p-10">Carregando painel...</div>
      ) : error ? (
        <div className="text-center p-10 space-y-4">
          <p className="text-red-400 font-bold">⛔ {error}</p>
          <button
            type="button"
            onClick={() => void fetchUsers(currentPage, false, searchQuery)}
            className="px-4 py-2 rounded-lg bg-gray-800 hover:bg-gray-700 text-white text-sm font-bold"
          >
            Tentar novamente
          </button>
        </div>
      ) : (
        <>

      <form onSubmit={handleSearchSubmit} className="mb-4 flex items-center gap-2">
        <input
          type="text"
          value={searchInput}
          onChange={(e) => setSearchInput(e.target.value)}
          placeholder="Pesquisar por e-mail..."
          className="w-full max-w-md bg-gray-900 border border-gray-700 rounded-lg px-3 py-2 text-sm text-white"
        />
        <button
          type="submit"
          className="px-3 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-black"
          disabled={loading}
        >
          BUSCAR
        </button>
        <button
          type="button"
          className="px-3 py-2 rounded-lg bg-gray-700 hover:bg-gray-600 text-white text-xs font-black"
          onClick={handleClearSearch}
          disabled={loading || (!searchInput && !searchQuery)}
        >
          LIMPAR
        </button>
      </form>

      <div className="bg-gray-800 rounded-xl shadow-2xl border border-gray-700 overflow-hidden">
        {users.length === 0 ? (
          <div className="p-10 text-center">
            <p className="text-gray-300 font-semibold">
              {searchQuery
                ? `Nenhum usuário encontrado para "${searchQuery}".`
                : 'Nenhum usuário encontrado.'}
            </p>
            <button
              type="button"
              onClick={() => void fetchUsers(currentPage, false, searchQuery)}
              className="mt-3 px-4 py-2 rounded-lg bg-gray-700 hover:bg-gray-600 text-white text-sm font-bold"
            >
              Recarregar
            </button>
          </div>
        ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm text-gray-400">
            <thead className="bg-gray-900 text-gray-200 uppercase font-bold text-xs">
              <tr>
                <th className="p-4">Usuário / Email</th>
                <th className="p-4">Plano Atual</th>
                <th className="p-4">Status</th>
                <th className="p-4">Vencimento</th>
                <th className="p-4 text-center">API Key</th>
                <th className="p-4 text-right">Ação</th>
              </tr>
            </thead>

            <tbody className="divide-y divide-gray-700">
              {users.map((user) => (
                <tr key={user.id} className="hover:bg-gray-750 transition-colors">
                  <td className="p-4 font-medium text-white">
                    {user.email}
                    {String(user.role).toUpperCase() === 'ADMIN' && (
                      <span className="ml-2 text-[10px] px-2 py-0.5 rounded-full bg-red-600 text-white font-black">
                        ADMIN
                      </span>
                    )}
                  </td>

                  <td className="p-4">{translatePlan(user.plan)}</td>

                  <td className="p-4">
                    {String(user.status).toUpperCase() === 'ACTIVE' ? (
                      <span className="inline-flex items-center gap-2 text-green-400 font-bold">
                        <CheckCircle className="w-4 h-4" /> Ativo
                      </span>
                    ) : String(user.status).toUpperCase() === 'PENDING' ? (
                      <span className="inline-flex items-center gap-2 text-yellow-400 font-bold">
                        <AlertTriangle className="w-4 h-4" /> Pendente
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-2 text-red-400 font-bold">
                        <XCircle className="w-4 h-4" /> Bloqueado
                      </span>
                    )}
                  </td>

                  <td className="p-4">{formatDate(user.expiresAt)}</td>

                  <td className="p-4 text-center">
                    {user.hasGoogleApiKey ? (
                      <span className="inline-flex items-center gap-1 text-green-400 font-bold">
                        <Key className="w-4 h-4" /> OK
                      </span>
                    ) : (
                      <span className="text-gray-500">—</span>
                    )}
                  </td>

                  <td className="p-4 text-right">
                    {editingUserId === user.id ? (
                      <div className="flex flex-col items-end gap-2">
                        <div className="flex items-center justify-end gap-2">
                          <select
                            className="bg-gray-900 border border-gray-700 rounded-lg px-3 py-2 text-white text-xs"
                            value={selectedPlan}
                            onChange={(e) => setSelectedPlan(e.target.value)}
                          >
                            <option value="">Selecione...</option>
                            {PLAN_OPTIONS.map((p) => (
                              <option key={p.value} value={p.value}>
                                {p.label}
                              </option>
                            ))}
                          </select>

                          <button
                            className="px-3 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-black disabled:opacity-50"
                            onClick={() => handleUpdatePlan(user.email)}
                            disabled={savingEmail === user.email || !!updatingPasswordUserId || !!deletingUserId}
                          >
                            {savingEmail === user.email ? 'SALVANDO...' : 'SALVAR PLANO'}
                          </button>
                        </div>

                        <div className="flex items-center justify-end gap-2">
                          <input
                            type="password"
                            value={newPassword}
                            onChange={(e) => setNewPassword(e.target.value)}
                            placeholder="Nova senha (mín. 6)"
                            className="bg-gray-900 border border-gray-700 rounded-lg px-3 py-2 text-white text-xs w-44"
                          />
                          <button
                            className="px-3 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-black disabled:opacity-50"
                            onClick={() => handleUpdatePassword(user)}
                            disabled={
                              updatingPasswordUserId === user.id ||
                              !!savingEmail ||
                              !!deletingUserId
                            }
                          >
                            {updatingPasswordUserId === user.id ? 'SALVANDO...' : 'ALTERAR SENHA'}
                          </button>
                        </div>

                        <div className="flex items-center justify-end gap-2">
                          <button
                            className="px-3 py-2 rounded-lg bg-red-700 hover:bg-red-600 text-white text-xs font-black disabled:opacity-50"
                            onClick={() => void handleDeleteUser(user)}
                            disabled={deletingUserId === user.id || !!savingEmail || !!updatingPasswordUserId}
                          >
                            {deletingUserId === user.id ? 'EXCLUINDO...' : 'EXCLUIR'}
                          </button>
                          <button
                            className="px-3 py-2 rounded-lg bg-gray-700 hover:bg-gray-600 text-white text-xs font-black"
                            onClick={() => {
                              if (savingEmail || updatingPasswordUserId || deletingUserId) return;
                              setEditingUserId(null);
                              setSelectedPlan('');
                              setNewPassword('');
                            }}
                            disabled={!!savingEmail || !!updatingPasswordUserId || !!deletingUserId}
                          >
                            FECHAR
                          </button>
                        </div>
                      </div>
                    ) : (
                      <button
                        className="px-3 py-2 rounded-lg bg-red-600 hover:bg-red-500 text-white text-xs font-black"
                        onClick={() => {
                          setEditingUserId(user.id);
                          setSelectedPlan('');
                          setNewPassword('');
                        }}
                        disabled={!!savingEmail || !!updatingPasswordUserId || !!deletingUserId}
                      >
                        GERENCIAR
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>

          </table>
        </div>
        )}
      </div>

      {totalPages > 1 && (
        <div className="mt-4 flex items-center justify-between">
          <p className="text-xs text-gray-400">
            Exibindo até {USERS_PER_PAGE} usuários por página
          </p>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => handlePageChange(currentPage - 1)}
              disabled={currentPage <= 1 || loading}
              className="px-3 py-2 rounded-lg bg-gray-800 hover:bg-gray-700 text-white text-xs font-bold disabled:opacity-40 disabled:cursor-not-allowed"
            >
              Anterior
            </button>
            <span className="text-xs text-gray-300 px-2">
              {currentPage}/{totalPages}
            </span>
            <button
              type="button"
              onClick={() => handlePageChange(currentPage + 1)}
              disabled={currentPage >= totalPages || loading}
              className="px-3 py-2 rounded-lg bg-gray-800 hover:bg-gray-700 text-white text-xs font-bold disabled:opacity-40 disabled:cursor-not-allowed"
            >
              Próxima
            </button>
          </div>
        </div>
      )}
        </>
      )}
        </>
      )}
    </div>
  );
}
