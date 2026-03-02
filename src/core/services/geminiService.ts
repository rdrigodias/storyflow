import type {
  AllCharactersInfo,
  CharacterReference,
  ImageGenerationMode,
  Scene,
} from '../types';
import { getApiBase } from '../../utils/apiBase';
import { handleUnauthorizedStatus } from '../../utils/authSession';

const API_BASE = getApiBase();
const PROJECT_ID_STORAGE_KEY = 'storyboardProjectId';

interface RequestOptions {
  method?: 'GET' | 'POST';
  payload?: unknown;
}

interface RequestWithStatus<T> {
  status: number;
  data: T;
}

type StoryboardJobEvent = (event: string, payload: any) => void;

interface JobStartResponse {
  jobId: string;
  projectId?: string | null;
  status: 'running';
  message: string;
}

interface JobResultResponse {
  projectId?: string;
  status: 'running' | 'completed' | 'failed';
  message?: string;
  error?: string;
  scenes?: Scene[];
  updates?: BatchSceneUpdate[];
}

export interface BatchSceneUpdate {
  sceneNumber: number;
  visualDescription: string;
  imageUrl: string;
}

export interface GenerateStoryboardResult {
  scenes: Scene[];
  projectId?: string;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function getToken() {
  return localStorage.getItem('token') || '';
}

function getStoredProjectId() {
  return localStorage.getItem(PROJECT_ID_STORAGE_KEY);
}

function setStoredProjectId(projectId?: string | null) {
  if (projectId) localStorage.setItem(PROJECT_ID_STORAGE_KEY, projectId);
}

function getAuthHeaders(includeContentType = true) {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${getToken()}`,
  };
  if (includeContentType) {
    headers['Content-Type'] = 'application/json';
  }
  return headers;
}

async function requestWithStatus<T>(path: string, options: RequestOptions = {}): Promise<RequestWithStatus<T>> {
  const method = options.method || 'POST';
  const response = await fetch(`${API_BASE}${path}`, {
    method,
    headers: getAuthHeaders(method !== 'GET'),
    body: method === 'GET' ? undefined : JSON.stringify(options.payload ?? {}),
  });

  if (handleUnauthorizedStatus(response.status)) {
    throw new Error('Sessão expirada. Faça login novamente.');
  }

  const data = await response.json().catch(() => ({})) as T;
  return { status: response.status, data };
}

async function requestJson<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const { status, data } = await requestWithStatus<T & { error?: string; message?: string }>(path, options);

  if (status < 200 || status >= 300) {
    const message = data?.error || data?.message || 'Falha ao comunicar com o servidor.';
    throw new Error(message);
  }

  return data as T;
}

function parseSseEvent(block: string): { event: string; data: any } | null {
  if (!block.trim()) return null;

  let event = 'message';
  const dataLines: string[] = [];

  for (const rawLine of block.split('\n')) {
    const line = rawLine.trim();
    if (!line || line.startsWith(':')) continue;

    if (line.startsWith('event:')) {
      event = line.slice(6).trim();
      continue;
    }

    if (line.startsWith('data:')) {
      dataLines.push(line.slice(5).trim());
    }
  }

  if (!dataLines.length) return null;

  try {
    return { event, data: JSON.parse(dataLines.join('')) };
  } catch {
    return null;
  }
}

function safeEmitStoryboardEvent(
  onEvent: StoryboardJobEvent | undefined,
  event: string,
  payload: any
) {
  if (!onEvent) return;
  try {
    onEvent(event, payload);
  } catch (error) {
    if (import.meta.env.DEV) {
      console.warn('[storyboard:sse] handler error', error);
    }
  }
}

async function streamStoryboardEvents(
  jobId: string,
  onProgress: (message: string) => void,
  onEvent?: StoryboardJobEvent
): Promise<{ projectId?: string }> {
  const response = await fetch(`${API_BASE}/storyboard/jobs/${jobId}/events`, {
    method: 'GET',
    headers: getAuthHeaders(false),
  });

  if (!response.ok) {
    if (handleUnauthorizedStatus(response.status)) {
      throw new Error('Sessão expirada. Faça login novamente.');
    }
    const data = await response.json().catch(() => ({}));
    const message = data?.error || data?.message || 'Falha ao abrir canal de progresso.';
    throw new Error(message);
  }

  if (!response.body) {
    throw new Error('Navegador não suporta stream de progresso.');
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;

    buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n');

    let separatorIndex = buffer.indexOf('\n\n');
    while (separatorIndex >= 0) {
      const block = buffer.slice(0, separatorIndex);
      buffer = buffer.slice(separatorIndex + 2);

      const parsed = parseSseEvent(block);
      if (parsed) {
        safeEmitStoryboardEvent(onEvent, parsed.event, parsed.data);

        if (parsed.data?.message) {
          onProgress(parsed.data.message);
        }

        const isFailed =
          parsed.event === 'failed' ||
          parsed.data?.status === 'failed' ||
          parsed.data?.event === 'failed';
        if (isFailed) {
          throw new Error(parsed.data?.error || parsed.data?.message || 'Falha na geração do storyboard.');
        }

        const isCompleted =
          parsed.event === 'completed' ||
          parsed.event === 'result' ||
          parsed.data?.status === 'completed' ||
          parsed.data?.event === 'completed' ||
          parsed.data?.event === 'result';
        if (isCompleted) {
          return { projectId: parsed.data?.projectId };
        }
      }

      separatorIndex = buffer.indexOf('\n\n');
    }
  }

  return {};
}

async function waitForStoryboardResult(
  jobId: string,
  onProgress: (message: string) => void,
  onEvent?: StoryboardJobEvent
): Promise<{ scenes: Scene[]; projectId?: string }> {
  const timeoutAt = Date.now() + 60 * 60 * 1000;

  while (Date.now() < timeoutAt) {
    const { status, data } = await requestWithStatus<JobResultResponse & { error?: string; message?: string }>(
      `/storyboard/jobs/${jobId}/result`,
      { method: 'GET' }
    );

    if (status === 202 || data.status === 'running') {
      safeEmitStoryboardEvent(onEvent, 'running', data);
      if (data.message) onProgress(data.message);
      await sleep(2000);
      continue;
    }

    if (status >= 400 || data.status === 'failed') {
      safeEmitStoryboardEvent(onEvent, 'failed', data);
      throw new Error(data.error || data.message || 'Falha no processamento do storyboard.');
    }

    if (data.status === 'completed' && Array.isArray(data.scenes)) {
      safeEmitStoryboardEvent(onEvent, 'completed', data);
      return { scenes: data.scenes, projectId: data.projectId };
    }

    throw new Error('Resposta inválida do servidor ao obter resultado do job.');
  }

  throw new Error('Tempo limite excedido ao aguardar o resultado do storyboard.');
}

async function waitForBatchResult(
  jobId: string,
  onProgress: (message: string) => void
): Promise<{ updates: BatchSceneUpdate[]; projectId?: string }> {
  const timeoutAt = Date.now() + 60 * 60 * 1000;

  while (Date.now() < timeoutAt) {
    const { status, data } = await requestWithStatus<JobResultResponse & { error?: string; message?: string }>(
      `/storyboard/jobs/${jobId}/result`,
      { method: 'GET' }
    );

    if (status === 202 || data.status === 'running') {
      if (data.message) onProgress(data.message);
      await sleep(2000);
      continue;
    }

    if (status >= 400 || data.status === 'failed') {
      throw new Error(data.error || data.message || 'Falha no processamento em lote.');
    }

    if (data.status === 'completed' && Array.isArray(data.updates)) {
      return { updates: data.updates, projectId: data.projectId };
    }

    throw new Error('Resposta inválida do servidor ao obter resultado do lote.');
  }

  throw new Error('Tempo limite excedido ao aguardar o resultado do processamento em lote.');
}

export async function regenerateSceneImage(
  visualDescription: string,
  characterReferences: CharacterReference[],
  allCharactersInfo: AllCharactersInfo,
  imageStyle: string,
  restrictionPrompt: string,
  imageGenerationMode: ImageGenerationMode = 'standard',
  sceneNumber?: number,
  _apiKey: string | null = null
): Promise<string> {
  const data = await requestJson<{ imageUrl: string }>(
    '/storyboard/regenerate-image',
    {
      method: 'POST',
      payload: {
        visualDescription,
        characterReferences,
        allCharactersInfo,
        imageStyle,
        restrictionPrompt,
        imageGenerationMode,
        sceneNumber,
      },
    }
  );

  if (!data?.imageUrl) {
    throw new Error('Resposta inválida do servidor ao regenerar imagem.');
  }

  return data.imageUrl;
}

export async function generateStoryboard(
  characterReferences: CharacterReference[],
  allCharactersInfo: AllCharactersInfo,
  scriptOrSrtContent: string,
  isSrt: boolean,
  imageStyle: string,
  restrictionPrompt: string,
  onProgress: (message: string) => void,
  delayBetweenScenes: number = 30000,
  pacing: number = 35,
  imageGenerationMode: ImageGenerationMode = 'standard',
  _apiKey: string | null = null,
  onEvent?: StoryboardJobEvent
): Promise<GenerateStoryboardResult> {
  onProgress('Iniciando geração no servidor...');
  const projectId = getStoredProjectId();
  const characters = allCharactersInfo.map((char) => ({
    name: char.name,
    characteristic: char.characteristic,
    context: char.context,
  }));

  const started = await requestJson<JobStartResponse>('/storyboard/generate/start', {
    method: 'POST',
    payload: {
      characters,
      characterReferences,
      allCharactersInfo,
      scriptOrSrtContent,
      isSrt,
      imageStyle,
      restrictionPrompt,
      delayBetweenScenes,
      pacing,
      imageGenerationMode,
      projectId: projectId || undefined,
    },
  });

  setStoredProjectId(started.projectId);
  console.debug('[storyboard][jobStatus]', {
    from: 'idle',
    to: 'queued',
    source: 'generateStoryboard:start',
    jobId: started.jobId,
    projectId: started.projectId ?? null,
  });
  safeEmitStoryboardEvent(onEvent, 'started', started);
  if (started.message) onProgress(started.message);

  let streamProjectId: string | undefined;
  try {
    const streamResult = await streamStoryboardEvents(started.jobId, onProgress, onEvent);
    streamProjectId = streamResult.projectId;
    console.debug('[storyboard][sse]', {
      source: 'streamStoryboardEvents',
      jobId: started.jobId,
      projectId: streamProjectId ?? null,
      status: 'completed_or_closed',
    });
  } catch (error: any) {
    const message = error?.message || 'Canal de progresso indisponível. Continuando monitoramento...';
    console.debug('[storyboard][sse]', {
      source: 'streamStoryboardEvents',
      jobId: started.jobId,
      status: 'failed_fallback_polling',
      message,
    });
    onProgress(message);
  }

  const result = await waitForStoryboardResult(started.jobId, onProgress, onEvent);
  const resolvedProjectId = result.projectId || streamProjectId || started.projectId;
  console.debug('[storyboard][jobStatus]', {
    from: 'running',
    to: 'completed',
    source: 'waitForStoryboardResult',
    jobId: started.jobId,
    projectId: resolvedProjectId ?? null,
    scenes: Array.isArray(result.scenes) ? result.scenes.length : 0,
  });
  setStoredProjectId(resolvedProjectId);
  safeEmitStoryboardEvent(onEvent, 'result', {
    status: 'completed',
    projectId: resolvedProjectId,
    scenes: result.scenes,
  });
  onProgress('Storyboard completo!');
  return {
    scenes: result.scenes,
    projectId: resolvedProjectId || undefined,
  };
}

export async function regenerateBatchScenes(
  scenes: Array<{ sceneNumber: number; visualDescription: string }>,
  characterReferences: CharacterReference[],
  allCharactersInfo: AllCharactersInfo,
  imageStyle: string,
  restrictionPrompt: string,
  onProgress: (message: string) => void,
  imageGenerationMode: ImageGenerationMode = 'standard',
  projectId?: string
): Promise<BatchSceneUpdate[]> {
  if (!Array.isArray(scenes) || scenes.length === 0) {
    return [];
  }

  onProgress('Enfileirando regeneração em lote...');
  const started = await requestJson<JobStartResponse>('/storyboard/regenerate-batch/start', {
    method: 'POST',
    payload: {
      projectId: projectId || getStoredProjectId() || undefined,
      scenes,
      characterReferences,
      allCharactersInfo,
      imageStyle,
      restrictionPrompt,
      imageGenerationMode,
    },
  });

  if (started.projectId) {
    setStoredProjectId(started.projectId);
  }
  if (started.message) onProgress(started.message);

  try {
    await streamStoryboardEvents(started.jobId, onProgress);
  } catch (error: any) {
    const message =
      error?.message || 'Canal de progresso indisponível. Continuando monitoramento...';
    onProgress(message);
  }

  const result = await waitForBatchResult(started.jobId, onProgress);
  if (result.projectId) {
    setStoredProjectId(result.projectId);
  }
  onProgress('Regeneração em lote concluída.');
  return result.updates;
}
