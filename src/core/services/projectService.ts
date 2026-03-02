import type { Scene } from '../types';
import type { SceneMotionEffect } from '../motionEffect';
import { getApiBase } from '../../utils/apiBase';
import { handleUnauthorizedStatus } from '../../utils/authSession';

const API_BASE = getApiBase();

export interface StoryboardProjectSummary {
  id: string;
  userId: string;
  title: string;
  status: 'DRAFT' | 'PROCESSING' | 'COMPLETED' | 'FAILED';
  motionEffect: SceneMotionEffect;
  lastError?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface StoryboardProjectDetail extends StoryboardProjectSummary {
  inputJson?: any;
  resultJson?: any;
}

export interface ProjectVersionSummary {
  id: string;
  projectId: string;
  versionNumber: number;
  createdAt: string;
  createdBy?: string | null;
}

export interface ProjectVersionDetail extends ProjectVersionSummary {
  snapshotJson: any;
}

export type ListProjectsSortMode = 'updated_desc' | 'updated_asc';

export interface ListProjectsOptions {
  limit?: number;
  sort?: ListProjectsSortMode;
}

function getAuthHeaders(includeContentType = true) {
  const token = localStorage.getItem('token') || '';
  const headers: Record<string, string> = {
    Authorization: `Bearer ${token}`,
  };
  if (includeContentType) headers['Content-Type'] = 'application/json';
  return headers;
}

async function apiRequest<T>(path: string, options: RequestInit = {}): Promise<T> {
  const hasBody = options.body !== undefined && options.body !== null;

  const response = await fetch(`${API_BASE}${path}`, {
    ...options,
    headers: {
      ...getAuthHeaders(hasBody),
      ...(options.headers || {}),
    },
  });

  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    if (handleUnauthorizedStatus(response.status)) {
      throw new Error('Sessão expirada. Faça login novamente.');
    }
    throw new Error(data?.error || data?.message || 'Erro ao comunicar com o servidor.');
  }
  return data as T;
}

export async function listProjects(
  options: ListProjectsOptions = {}
): Promise<StoryboardProjectSummary[]> {
  const params = new URLSearchParams();

  if (typeof options.limit === 'number' && Number.isFinite(options.limit)) {
    params.set('limit', String(Math.max(1, Math.floor(options.limit))));
  }

  if (options.sort) {
    params.set('sort', options.sort);
  }

  const queryString = params.toString();
  const path = queryString ? `/projects?${queryString}` : '/projects';

  return apiRequest<StoryboardProjectSummary[]>(path, { method: 'GET' });
}

export async function getProject(projectId: string): Promise<StoryboardProjectDetail> {
  return apiRequest<StoryboardProjectDetail>(`/projects/${projectId}`, { method: 'GET' });
}

export async function createProject(payload?: {
  title?: string;
  inputJson?: unknown;
}): Promise<StoryboardProjectDetail> {
  return apiRequest<StoryboardProjectDetail>('/projects', {
    method: 'POST',
    body: JSON.stringify(payload || {}),
  });
}

export async function updateProject(
  projectId: string,
  payload: {
    title?: string;
    motionEffect?: SceneMotionEffect;
    inputJson?: unknown;
    resultJson?: { scenes: Scene[] } | unknown;
    lastError?: string | null;
  }
): Promise<StoryboardProjectDetail> {
  return apiRequest<StoryboardProjectDetail>(`/projects/${projectId}`, {
    method: 'PUT',
    body: JSON.stringify(payload),
  });
}

export async function deleteProject(projectId: string): Promise<{ success: boolean }> {
  return apiRequest<{ success: boolean }>(`/projects/${projectId}`, {
    method: 'DELETE',
  });
}

export async function listProjectVersions(projectId: string): Promise<ProjectVersionSummary[]> {
  return apiRequest<ProjectVersionSummary[]>(`/projects/${projectId}/versions`, {
    method: 'GET',
  });
}

export async function getProjectVersion(
  projectId: string,
  versionId: string
): Promise<ProjectVersionDetail> {
  return apiRequest<ProjectVersionDetail>(`/projects/${projectId}/versions/${versionId}`, {
    method: 'GET',
  });
}

export async function restoreProjectVersion(
  projectId: string,
  versionId: string
): Promise<{ success: boolean; project: StoryboardProjectDetail }> {
  return apiRequest<{ success: boolean; project: StoryboardProjectDetail }>(
    `/projects/${projectId}/restore/${versionId}`,
    {
      method: 'POST',
    }
  );
}
