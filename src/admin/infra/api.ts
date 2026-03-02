import { getApiBase } from '../../utils/apiBase';
import { handleUnauthorizedStatus } from '../../utils/authSession';
import type {
  InfraActionResult,
  InfraAlertsQuery,
  InfraAlertsResponse,
  InfraAuditQuery,
  InfraAuditResponse,
  InfraJobsResponse,
  InfraOpsResponse,
  InfraOverviewResponse,
  InfraStorageResponse,
  TimeRange,
} from './types';

const API_BASE = getApiBase();

type ApiErrorPayload = { error?: string; message?: string };

function getAuthHeaders(includeContentType = false) {
  const token = localStorage.getItem('token') || '';
  const headers: Record<string, string> = {
    Authorization: `Bearer ${token}`,
  };
  if (includeContentType) headers['Content-Type'] = 'application/json';
  return headers;
}

function toQuery(params: Record<string, unknown>) {
  const search = new URLSearchParams();
  Object.entries(params).forEach(([key, value]) => {
    if (value === undefined || value === null || value === '') return;
    search.set(key, String(value));
  });
  const raw = search.toString();
  return raw ? `?${raw}` : '';
}

async function requestJson<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(`${API_BASE}${path}`, {
    ...init,
    headers: {
      ...getAuthHeaders(init.body !== undefined && init.body !== null),
      ...(init.headers || {}),
    },
  });

  if (handleUnauthorizedStatus(response.status)) {
    throw new Error('Sessão expirada. Faça login novamente.');
  }

  const payload = (await response.json().catch(() => ({}))) as T & ApiErrorPayload;
  if (!response.ok) {
    throw new Error(payload?.error || payload?.message || 'Falha ao comunicar com o servidor.');
  }

  return payload as T;
}

export async function fetchInfraOverview(range: TimeRange = '24h'): Promise<InfraOverviewResponse> {
  return requestJson<InfraOverviewResponse>(`/admin/infra/overview${toQuery({ range })}`, {
    method: 'GET',
  });
}

export async function fetchInfraStorage(range: TimeRange = '7d'): Promise<InfraStorageResponse> {
  return requestJson<InfraStorageResponse>(`/admin/infra/storage${toQuery({ range })}`, {
    method: 'GET',
  });
}

export async function fetchInfraAlerts(query: InfraAlertsQuery = {}): Promise<InfraAlertsResponse> {
  return requestJson<InfraAlertsResponse>(`/admin/infra/alerts${toQuery(query)}`, {
    method: 'GET',
  });
}

export async function acknowledgeInfraAlert(alertId: string): Promise<InfraActionResult> {
  return requestJson<InfraActionResult>(`/admin/infra/alerts/${encodeURIComponent(alertId)}/ack`, {
    method: 'POST',
    body: JSON.stringify({}),
  });
}

export async function silenceInfraAlert(
  alertId: string,
  minutes = 60
): Promise<InfraActionResult> {
  return requestJson<InfraActionResult>(
    `/admin/infra/alerts/${encodeURIComponent(alertId)}/silence`,
    {
      method: 'POST',
      body: JSON.stringify({ minutes }),
    }
  );
}

export async function fetchInfraOps(): Promise<InfraOpsResponse> {
  return requestJson<InfraOpsResponse>('/admin/infra/ops', { method: 'GET' });
}

export async function fetchInfraJobs(range: TimeRange = '24h'): Promise<InfraJobsResponse> {
  return requestJson<InfraJobsResponse>(`/admin/infra/jobs${toQuery({ range })}`, {
    method: 'GET',
  });
}

export async function fetchInfraAudit(query: InfraAuditQuery = {}): Promise<InfraAuditResponse> {
  return requestJson<InfraAuditResponse>(`/admin/infra/audit${toQuery(query)}`, {
    method: 'GET',
  });
}
