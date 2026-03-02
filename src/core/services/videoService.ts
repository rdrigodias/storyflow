import type { Scene } from '../types';
import { getApiBase } from '../../utils/apiBase';
import { handleUnauthorizedStatus } from '../../utils/authSession';

const API_BASE = getApiBase();

interface RequestWithStatus<T> {
  status: number;
  data: T;
  response: Response;
}

interface VideoStartResponse {
  jobId: string;
  status: 'running';
  message?: string;
}

export type RenderOutputMode = 'video_only' | 'clips_only' | 'video_and_clips';

interface VideoOutputDownloadRef {
  available?: boolean;
  downloadPath?: string;
  downloadToken?: string;
  downloadUrl?: string;
  filename?: string;
  mimeType?: string;
  count?: number;
  reusedClipCount?: number;
}

interface VideoResultResponse {
  jobId?: string;
  status: 'running' | 'completed' | 'failed';
  message?: string;
  error?: string;
  outputMode?: RenderOutputMode;
  filename?: string;
  downloadPath?: string;
  downloadToken?: string;
  downloadUrl?: string;
  progress?: number;
  outputs?: {
    video?: VideoOutputDownloadRef;
    clips?: VideoOutputDownloadRef;
  };
}

type ClipMotionEffect = 'none' | 'ken_burns_classic';

const sleep = (ms: number) => new Promise((resolve) => window.setTimeout(resolve, ms));

function getAuthHeaders(includeContentType = true) {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${localStorage.getItem('token') || ''}`,
  };
  if (includeContentType) {
    headers['Content-Type'] = 'application/json';
  }
  return headers;
}

function normalizeClipMotionEffect(value: unknown): ClipMotionEffect {
  return value === 'ken_burns_classic' ? 'ken_burns_classic' : 'none';
}

function shouldRetryVideoStartWithFullScenes(error: unknown) {
  const message = String((error as any)?.message || '').toLowerCase();
  return (
    message.includes('imageurl') &&
    (message.includes('too_small') || message.includes('at least 1 character'))
  );
}

async function requestWithStatus<T>(
  path: string,
  method: 'GET' | 'POST',
  payload?: unknown
): Promise<RequestWithStatus<T>> {
  const response = await fetch(`${API_BASE}${path}`, {
    method,
    headers: getAuthHeaders(method !== 'GET'),
    body: method === 'GET' ? undefined : JSON.stringify(payload ?? {}),
  });

  if (handleUnauthorizedStatus(response.status)) {
    throw new Error('Sessão expirada. Faça login novamente.');
  }

  const data = (await response.json().catch(() => ({}))) as T;
  return { status: response.status, data, response };
}

async function requestJson<T>(path: string, method: 'GET' | 'POST', payload?: unknown): Promise<T> {
  const { status, data } = await requestWithStatus<T & { error?: string; message?: string }>(
    path,
    method,
    payload
  );

  if (status < 200 || status >= 300) {
    throw new Error(data?.error || data?.message || 'Falha ao comunicar com o servidor.');
  }

  return data as T;
}

function parseSseEvent(block: string): { event: string; data: any } | null {
  if (!block.trim()) return null;

  let event = 'message';
  const dataLines: string[] = [];
  const lines = block.split('\n');

  for (const rawLine of lines) {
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
    return {
      event,
      data: JSON.parse(dataLines.join('')),
    };
  } catch {
    return null;
  }
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Falha ao converter arquivo de áudio.'));
    reader.readAsDataURL(blob);
  });
}

async function objectUrlToDataUrl(audioUrl: string) {
  const response = await fetch(audioUrl);
  if (!response.ok) {
    throw new Error('Falha ao ler o áudio selecionado.');
  }
  const blob = await response.blob();
  return blobToDataUrl(blob);
}

async function streamVideoEvents(
  jobId: string,
  onProgress: (progress: number, message: string) => void
) {
  const response = await fetch(`${API_BASE}/video/jobs/${jobId}/events`, {
    method: 'GET',
    headers: getAuthHeaders(false),
  });

  if (!response.ok) {
    if (handleUnauthorizedStatus(response.status)) {
      throw new Error('Sessão expirada. Faça login novamente.');
    }
    const data = await response.json().catch(() => ({}));
    throw new Error(data?.error || data?.message || 'Falha ao abrir canal de progresso do vídeo.');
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

    buffer += decoder.decode(value, { stream: true });
    let separatorIndex = buffer.indexOf('\n\n');

    while (separatorIndex >= 0) {
      const block = buffer.slice(0, separatorIndex);
      buffer = buffer.slice(separatorIndex + 2);

      const parsed = parseSseEvent(block);
      if (parsed) {
        const progress =
          typeof parsed.data?.progress === 'number'
            ? Math.max(0, Math.min(100, parsed.data.progress))
            : 0;
        const message = parsed.data?.message || 'Processando vídeo...';
        onProgress(progress, message);

        if (parsed.event === 'failed') {
          throw new Error(parsed.data?.error || parsed.data?.message || 'Falha na renderização do vídeo.');
        }

        if (parsed.event === 'completed') {
          return;
        }
      }

      separatorIndex = buffer.indexOf('\n\n');
    }
  }
}

function parseFilenameFromDisposition(contentDisposition: string | null): string | null {
  if (!contentDisposition) return null;
  const utf8Match = contentDisposition.match(/filename\*=UTF-8''([^;]+)/i);
  if (utf8Match?.[1]) {
    try {
      return decodeURIComponent(utf8Match[1]);
    } catch {
      return utf8Match[1];
    }
  }
  const simpleMatch = contentDisposition.match(/filename="?([^"]+)"?/i);
  return simpleMatch?.[1] || null;
}

function buildVideoDownloadUrl(downloadPath: string, downloadToken?: string, downloadUrl?: string): string {
  if (downloadUrl) {
    return /^https?:\/\//i.test(downloadUrl) ? downloadUrl : `${API_BASE}${downloadUrl}`;
  }

  if (!downloadToken) {
    return `${API_BASE}${downloadPath}`;
  }

  const separator = downloadPath.includes('?') ? '&' : '?';
  return `${API_BASE}${downloadPath}${separator}token=${encodeURIComponent(downloadToken)}`;
}

function pickFirstNonEmptyString(...values: Array<unknown>): string | undefined {
  for (const value of values) {
    if (typeof value === 'string') {
      const trimmed = value.trim();
      if (trimmed.length > 0) return trimmed;
    }
  }
  return undefined;
}

function resolveOutputDownloadUrl(args: {
  output?: VideoOutputDownloadRef;
  fallback?: VideoOutputDownloadRef;
  defaultFilename: string;
}) {
  const availableFlag = typeof args.output?.available === 'boolean' ? args.output.available : undefined;
  const downloadPath = pickFirstNonEmptyString(args.output?.downloadPath, args.fallback?.downloadPath);
  const downloadUrl = pickFirstNonEmptyString(args.output?.downloadUrl, args.fallback?.downloadUrl);
  const downloadToken = pickFirstNonEmptyString(args.output?.downloadToken, args.fallback?.downloadToken);
  const filename =
    pickFirstNonEmptyString(args.output?.filename, args.fallback?.filename) || args.defaultFilename;
  const isAvailable = availableFlag ?? Boolean(downloadPath || downloadUrl);

  if (!isAvailable) return null;
  if (!downloadPath && !downloadUrl) return null;

  return {
    url: buildVideoDownloadUrl(downloadPath || '', downloadToken, downloadUrl),
    filename,
  };
}

async function downloadRenderedVideo(downloadPath: string, fallbackFilename?: string) {
  let lastNetworkError: Error | null = null;

  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      const response = await fetch(`${API_BASE}${downloadPath}`, {
        method: 'GET',
        headers: getAuthHeaders(false),
      });

      if (!response.ok) {
        if (handleUnauthorizedStatus(response.status)) {
          throw new Error('Sessão expirada. Faça login novamente.');
        }
        const data = await response.json().catch(() => ({}));
        throw new Error(data?.error || data?.message || 'Falha ao baixar vídeo renderizado.');
      }

      const blob = await response.blob();
      const contentDisposition = response.headers.get('content-disposition');
      const filename =
        parseFilenameFromDisposition(contentDisposition) ||
        fallbackFilename ||
        'storyboard.mp4';

      return {
        url: URL.createObjectURL(blob),
        filename,
      };
    } catch (error: any) {
      const isNetworkError = error instanceof TypeError;
      if (!isNetworkError || attempt === 3) {
        throw error;
      }

      lastNetworkError = error;
      await sleep(attempt * 750);
    }
  }

  throw lastNetworkError || new Error('Falha ao baixar vídeo renderizado.');
}

async function waitForVideoResult(
  jobId: string,
  onProgress: (progress: number, message: string) => void
): Promise<{
  outputMode: RenderOutputMode;
  video?: { url: string; filename: string };
  clips?: { url: string; filename: string };
}> {
  const timeoutAt = Date.now() + 60 * 60 * 1000;

  while (Date.now() < timeoutAt) {
    const { status, data } = await requestWithStatus<VideoResultResponse & { error?: string; message?: string }>(
      `/video/jobs/${jobId}/result`,
      'GET'
    );

    if (status === 202 || data.status === 'running') {
      onProgress(
        typeof data.progress === 'number' ? data.progress : 90,
        data.message || 'Renderizando vídeo...'
      );
      await sleep(2000);
      continue;
    }

    if (status >= 400 || data.status === 'failed') {
      throw new Error(data.error || data.message || 'Falha no processamento do vídeo.');
    }

    if (data.status === 'completed') {
      const outputMode: RenderOutputMode =
        data.outputMode === 'clips_only' || data.outputMode === 'video_and_clips'
          ? data.outputMode
          : 'video_only';

      const videoOutput = resolveOutputDownloadUrl({
        output: data.outputs?.video,
        fallback: {
          downloadPath: data.downloadPath,
          downloadToken: data.downloadToken,
          downloadUrl: data.downloadUrl,
          filename: data.filename,
        },
        defaultFilename: 'storyboard.mp4',
      });
      const clipsOutput = resolveOutputDownloadUrl({
        output: data.outputs?.clips,
        fallback: {
          downloadToken: data.downloadToken,
        },
        defaultFilename: 'storyboard_clips.zip',
      });

      if (videoOutput || clipsOutput) {
        if (videoOutput && clipsOutput) {
          onProgress(98, 'Vídeo e clipes prontos para download.');
        } else if (clipsOutput) {
          onProgress(98, 'Clipes prontos para download.');
        } else {
          onProgress(98, 'Vídeo pronto para download.');
        }
        return {
          outputMode,
          video: videoOutput || undefined,
          clips: clipsOutput || undefined,
        };
      }

      if (data.downloadPath) {
        if (data.downloadToken || data.downloadUrl) {
          onProgress(98, 'Vídeo pronto para download.');
          return {
            outputMode,
            video: {
              url: buildVideoDownloadUrl(data.downloadPath, data.downloadToken, data.downloadUrl),
              filename: data.filename || 'storyboard.mp4',
            },
          };
        }

        onProgress(96, 'Preparando arquivo para download...');
        const downloadedVideo = await downloadRenderedVideo(data.downloadPath, data.filename);
        return {
          outputMode,
          video: downloadedVideo,
        };
      }
    }

    throw new Error('Resposta inválida do servidor ao obter resultado do vídeo.');
  }

  throw new Error('Tempo limite excedido ao aguardar renderização do vídeo.');
}

export async function generateVideoFromScenes(
  scenes: Scene[],
  audioUrl: string | null,
  resolution: '720p' | '1080p',
  onProgress: (progress: number, message: string) => void,
  projectId?: string,
  outputMode: RenderOutputMode = 'video_only'
): Promise<{
  outputMode: RenderOutputMode;
  video?: { url: string; filename: string };
  clips?: { url: string; filename: string };
}> {
  if (!Array.isArray(scenes) || scenes.length === 0) {
    throw new Error('Não há cenas para renderizar.');
  }

  const resolvedProjectId = typeof projectId === 'string' ? projectId.trim() : '';
  const useCompactScenePayload = resolvedProjectId.length > 0;

  onProgress(0, 'Preparando renderização...');

  let audioDataUrl: string | undefined;
  if (audioUrl) {
    onProgress(2, 'Processando áudio...');
    audioDataUrl = await objectUrlToDataUrl(audioUrl);
  }

  const normalizedScenes = scenes.map((scene) => ({
    sceneNumber: scene.sceneNumber,
    durationSeconds: scene.durationSeconds,
    imageUrl: useCompactScenePayload ? '' : scene.imageUrl,
    motionEffect: normalizeClipMotionEffect(scene.motionEffect),
  }));
  const defaultMotionEffect = normalizedScenes[0]?.motionEffect || 'none';
  const baseStartPayload = {
    projectId: resolvedProjectId || undefined,
    pipeline: 'clips' as const,
    outputMode,
    fps: 25 as const,
    resolution,
    motionEffect: defaultMotionEffect,
    audioDataUrl: audioDataUrl || undefined,
  };

  let started: VideoStartResponse;
  try {
    started = await requestJson<VideoStartResponse>('/video/render/start', 'POST', {
      ...baseStartPayload,
      scenes: normalizedScenes,
    });
  } catch (error: any) {
    if (useCompactScenePayload && shouldRetryVideoStartWithFullScenes(error)) {
      onProgress(4, 'Compatibilidade detectada: reenviando payload completo de cenas...');
      started = await requestJson<VideoStartResponse>('/video/render/start', 'POST', {
        ...baseStartPayload,
        scenes: scenes.map((scene) => ({
          sceneNumber: scene.sceneNumber,
          durationSeconds: scene.durationSeconds,
          imageUrl: scene.imageUrl,
          motionEffect: normalizeClipMotionEffect(scene.motionEffect),
        })),
      });
    } else {
      throw error;
    }
  }

  onProgress(5, started.message || 'Renderização enfileirada.');

  try {
    await streamVideoEvents(started.jobId, onProgress);
  } catch (error: any) {
    onProgress(
      80,
      error?.message || 'Canal de progresso indisponível. Continuando monitoramento...'
    );
  }

  const result = await waitForVideoResult(started.jobId, onProgress);
  if (result.video && result.clips) {
    onProgress(100, 'Vídeo e clipes renderizados com sucesso.');
  } else if (result.clips) {
    onProgress(100, 'Clipes renderizados com sucesso.');
  } else {
    onProgress(100, 'Vídeo renderizado com sucesso.');
  }
  return result;
}
