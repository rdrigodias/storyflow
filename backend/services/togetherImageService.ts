const DEFAULT_TOGETHER_MODEL = String(
  process.env.TOGETHER_IMAGE_MODEL || 'black-forest-labs/FLUX.1-schnell'
).trim();
const DEFAULT_TOGETHER_TIMEOUT_MS = Number(process.env.TOGETHER_TIMEOUT_MS || 60_000);
const TOGETHER_MAX_ATTEMPTS = 2;
const TOGETHER_RETRY_DELAY_MS = 600;
const TOGETHER_MIN_DIMENSION = 128;
const TOGETHER_MAX_DIMENSION = 2048;
const TOGETHER_DIMENSION_STEP = 64;
const TOGETHER_PROMPT_MIN_CHARS = 2;
const TOGETHER_PROMPT_MAX_CHARS = 3000;
const TOGETHER_PROMPT_RETRY_TARGET_CHARS = 2600;
const TOGETHER_MIN_FALLBACK_PROMPT = 'cinematic scene';
const DEFAULT_TOGETHER_STEPS = Number(process.env.TOGETHER_STEPS || 4);
const DEFAULT_TOGETHER_GUIDANCE_SCALE = Number(process.env.TOGETHER_GUIDANCE_SCALE || 3.5);
const DEFAULT_TOGETHER_IMAGE_COUNT = Number(process.env.TOGETHER_IMAGE_COUNT || 1);

interface GenerateTogetherImageArgs {
  apiKey: string;
  prompt: string;
  width?: number;
  height?: number;
  model?: string;
  steps?: number;
  guidanceScale?: number;
  n?: number;
}

export interface TogetherImageMeta {
  providerUsed: 'together_flux_schnell';
  model: string;
  responseStatus: number | null;
  mimeType: string | null;
  base64Size: number;
  source: 'base64' | 'url';
  attempts: number;
  promptLength: number;
  promptLengthOriginal: number;
  promptCompacted: boolean;
}

export interface TogetherImageResult {
  dataUrl: string;
  meta: TogetherImageMeta;
}

interface TogetherImageResponse {
  data?: Array<{
    b64_json?: string;
    base64?: string;
    mime_type?: string;
    url?: string;
  }>;
  output?: Array<{
    b64_json?: string;
    base64?: string;
    image_base64?: string;
    mime_type?: string;
    url?: string;
  }>;
  error?: {
    message?: string;
  };
}

function normalizeMimeType(rawMimeType: string | undefined) {
  if (!rawMimeType) return 'image/png';
  if (/^image\//i.test(rawMimeType)) return rawMimeType;
  return `image/${rawMimeType.replace(/^image\//i, '')}`;
}

function clampTimeoutMs(value: number) {
  if (!Number.isFinite(value)) return 60_000;
  return Math.max(1_000, Math.min(180_000, Math.round(value)));
}

function clampSteps(value: number | undefined) {
  const raw =
    typeof value === 'number' && Number.isFinite(value) ? value : DEFAULT_TOGETHER_STEPS;
  return Math.max(1, Math.min(20, Math.round(raw)));
}

function clampGuidanceScale(value: number | undefined) {
  const raw =
    typeof value === 'number' && Number.isFinite(value)
      ? value
      : DEFAULT_TOGETHER_GUIDANCE_SCALE;
  const clamped = Math.max(0, Math.min(20, raw));
  return Math.round(clamped * 100) / 100;
}

function clampImageCount(value: number | undefined) {
  const raw =
    typeof value === 'number' && Number.isFinite(value) ? value : DEFAULT_TOGETHER_IMAGE_COUNT;
  return Math.max(1, Math.min(4, Math.round(raw)));
}

function normalizeTogetherDimension(value: number | undefined, fallback: number) {
  const raw = typeof value === 'number' && Number.isFinite(value) ? value : fallback;
  const clamped = Math.max(TOGETHER_MIN_DIMENSION, Math.min(TOGETHER_MAX_DIMENSION, Math.floor(raw)));
  const snapped = Math.round(clamped / TOGETHER_DIMENSION_STEP) * TOGETHER_DIMENSION_STEP;
  return Math.max(TOGETHER_MIN_DIMENSION, Math.min(TOGETHER_MAX_DIMENSION, snapped));
}

function normalizePromptWhitespace(value: unknown) {
  return String(value || '')
    .replace(/\s+/g, ' ')
    .trim();
}

function truncateToWordBoundary(value: string, maxChars: number) {
  if (value.length <= maxChars) return value;
  const sliced = value.slice(0, maxChars);
  const boundary = sliced.lastIndexOf(' ');
  if (boundary > Math.floor(maxChars * 0.6)) {
    return sliced.slice(0, boundary).trim();
  }
  return sliced.trim();
}

function ensurePromptWithinLimits(prompt: string, maxChars = TOGETHER_PROMPT_MAX_CHARS): string {
  let normalized = normalizePromptWhitespace(prompt);
  if (!normalized) return '';

  if (normalized.length > maxChars) {
    normalized = truncateToWordBoundary(normalized, maxChars);
  }

  if (normalized.length < TOGETHER_PROMPT_MIN_CHARS) {
    return TOGETHER_MIN_FALLBACK_PROMPT;
  }

  return normalized;
}

function isPromptLengthValidationError(message: string) {
  const normalized = String(message || '').toLowerCase();
  return (
    normalized.includes("invalid value for 'prompt'") ||
    (normalized.includes('prompt') && normalized.includes('between 2 and 3000'))
  );
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function fetchWithTimeout(url: string, init: RequestInit, timeoutMs: number) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    return await fetch(url, {
      ...init,
      signal: controller.signal,
    });
  } catch (error: any) {
    if (error?.name === 'AbortError') {
      throw new Error(`Timeout na API Together após ${timeoutMs}ms.`);
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

async function toDataUrlFromRemoteUrl(url: string, timeoutMs: number) {
  const response = await fetchWithTimeout(
    url,
    {
      method: 'GET',
    },
    timeoutMs
  );
  if (!response.ok) {
    throw new Error(`Together retornou URL inválida (${response.status}).`);
  }

  const contentType = normalizeMimeType(response.headers.get('content-type') || undefined);
  const arrayBuffer = await response.arrayBuffer();
  const base64 = Buffer.from(arrayBuffer).toString('base64');
  return {
    dataUrl: `data:${contentType};base64,${base64}`,
    mimeType: contentType,
    base64Size: base64.length,
    responseStatus: response.status,
  };
}

function pickFirstImage(payload: TogetherImageResponse) {
  const candidate = payload?.data?.[0] || payload?.output?.[0];
  if (!candidate) return null;

  const base64 =
    candidate.b64_json ||
    candidate.base64 ||
    (candidate as { image_base64?: string }).image_base64 ||
    '';
  const mimeType = normalizeMimeType(candidate.mime_type);
  const url = candidate.url || '';

  return {
    base64: String(base64 || '').trim(),
    mimeType,
    url: String(url || '').trim(),
  };
}

export async function generateTogetherFluxSchnellDataUrl(
  args: GenerateTogetherImageArgs
): Promise<string> {
  const result = await generateTogetherFluxSchnellDataUrlWithMeta(args);
  return result.dataUrl;
}

export async function generateTogetherFluxSchnellDataUrlWithMeta(
  args: GenerateTogetherImageArgs
): Promise<TogetherImageResult> {
  const apiKey = String(args.apiKey || '').trim();
  if (!apiKey) {
    throw new Error('Together API Key não configurada.');
  }

  const promptOriginal = normalizePromptWhitespace(args.prompt || '');
  if (!promptOriginal) {
    throw new Error('Prompt vazio para geração Together.');
  }
  const promptLengthOriginal = promptOriginal.length;
  let prompt = ensurePromptWithinLimits(promptOriginal, TOGETHER_PROMPT_MAX_CHARS);
  if (!prompt) {
    throw new Error('Prompt inválido para geração Together.');
  }
  let promptCompacted = prompt.length !== promptOriginal.length;

  const model = String(args.model || DEFAULT_TOGETHER_MODEL || '').trim();
  const width = normalizeTogetherDimension(args.width, 1280);
  const height = normalizeTogetherDimension(args.height, 704);
  const steps = clampSteps(args.steps);
  const guidanceScale = clampGuidanceScale(args.guidanceScale);
  const n = clampImageCount(args.n);
  const timeoutMs = clampTimeoutMs(DEFAULT_TOGETHER_TIMEOUT_MS);
  let lastError: unknown = null;
  let lastMeta: Partial<TogetherImageMeta> = {
    providerUsed: 'together_flux_schnell',
    model,
    promptLength: prompt.length,
    promptLengthOriginal,
    promptCompacted,
  };

  const attachMetaAndThrow = (error: Error, meta: Partial<TogetherImageMeta>): never => {
    (error as any).togetherMeta = meta;
    throw error;
  };

  for (let attempt = 1; attempt <= TOGETHER_MAX_ATTEMPTS; attempt += 1) {
    try {
      const response = await fetchWithTimeout(
        'https://api.together.xyz/v1/images/generations',
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${apiKey}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            model,
            prompt,
            width,
            height,
            steps,
            guidance_scale: guidanceScale,
            n,
            response_format: 'b64_json',
          }),
        },
        timeoutMs
      );

      const payload = (await response.json().catch(() => ({}))) as TogetherImageResponse;

      if (!response.ok) {
        const reason = payload?.error?.message || `HTTP ${response.status}`;
        const promptLengthError = isPromptLengthValidationError(reason);
        const error = new Error(`Falha na geração Together: ${reason}`);
        (error as any).togetherIsPromptLengthError = promptLengthError;
        attachMetaAndThrow(error, {
          providerUsed: 'together_flux_schnell',
          model,
          responseStatus: response.status,
          mimeType: null,
          base64Size: 0,
          source: 'base64',
          attempts: attempt,
          promptLength: prompt.length,
          promptLengthOriginal,
          promptCompacted,
        });
      }

      const parsedCandidate = pickFirstImage(payload);
      if (!parsedCandidate) {
        const error = new Error('Together não retornou imagem.');
        attachMetaAndThrow(error, {
          providerUsed: 'together_flux_schnell',
          model,
          responseStatus: response.status,
          mimeType: null,
          base64Size: 0,
          source: 'base64',
          attempts: attempt,
          promptLength: prompt.length,
          promptLengthOriginal,
          promptCompacted,
        });
      }
      const parsed = parsedCandidate as NonNullable<typeof parsedCandidate>;

      if (parsed.base64) {
        return {
          dataUrl: `data:${parsed.mimeType};base64,${parsed.base64}`,
          meta: {
            providerUsed: 'together_flux_schnell',
            model,
            responseStatus: response.status,
            mimeType: parsed.mimeType,
            base64Size: parsed.base64.length,
            source: 'base64',
            attempts: attempt,
            promptLength: prompt.length,
            promptLengthOriginal,
            promptCompacted,
          },
        };
      }

      if (parsed.url) {
        const downloaded = await toDataUrlFromRemoteUrl(parsed.url, timeoutMs);
        return {
          dataUrl: downloaded.dataUrl,
          meta: {
            providerUsed: 'together_flux_schnell',
            model,
            responseStatus: downloaded.responseStatus,
            mimeType: downloaded.mimeType,
            base64Size: downloaded.base64Size,
            source: 'url',
            attempts: attempt,
            promptLength: prompt.length,
            promptLengthOriginal,
            promptCompacted,
          },
        };
      }

      const error = new Error('Together não retornou base64 nem URL de imagem.');
      attachMetaAndThrow(error, {
        providerUsed: 'together_flux_schnell',
        model,
        responseStatus: response.status,
        mimeType: null,
        base64Size: 0,
        source: 'base64',
        attempts: attempt,
        promptLength: prompt.length,
        promptLengthOriginal,
        promptCompacted,
      });
    } catch (error: any) {
      lastError = error;
      lastMeta = {
        providerUsed: 'together_flux_schnell',
        model,
        responseStatus:
          typeof error?.togetherMeta?.responseStatus === 'number'
            ? error.togetherMeta.responseStatus
            : null,
        mimeType: typeof error?.togetherMeta?.mimeType === 'string' ? error.togetherMeta.mimeType : null,
        base64Size:
          typeof error?.togetherMeta?.base64Size === 'number' ? error.togetherMeta.base64Size : 0,
        source: error?.togetherMeta?.source === 'url' ? 'url' : 'base64',
        attempts:
          typeof error?.togetherMeta?.attempts === 'number' ? error.togetherMeta.attempts : attempt,
        promptLength:
          typeof error?.togetherMeta?.promptLength === 'number'
            ? error.togetherMeta.promptLength
            : prompt.length,
        promptLengthOriginal:
          typeof error?.togetherMeta?.promptLengthOriginal === 'number'
            ? error.togetherMeta.promptLengthOriginal
            : promptLengthOriginal,
        promptCompacted:
          typeof error?.togetherMeta?.promptCompacted === 'boolean'
            ? error.togetherMeta.promptCompacted
            : promptCompacted,
      };
      if (attempt < TOGETHER_MAX_ATTEMPTS) {
        const reason = String(error?.message || '');
        const promptLengthError =
          Boolean(error?.togetherIsPromptLengthError) || isPromptLengthValidationError(reason);
        if (promptLengthError) {
          const compactedPrompt = ensurePromptWithinLimits(
            promptOriginal,
            TOGETHER_PROMPT_RETRY_TARGET_CHARS
          );
          if (compactedPrompt && compactedPrompt !== prompt) {
            prompt = compactedPrompt;
            promptCompacted = prompt.length !== promptOriginal.length;
          } else {
            prompt = ensurePromptWithinLimits(TOGETHER_MIN_FALLBACK_PROMPT);
            promptCompacted = true;
          }
        }
        await sleep(TOGETHER_RETRY_DELAY_MS);
        continue;
      }
    }
  }

  const reason = (lastError as any)?.message || 'Erro desconhecido';
  const finalError = new Error(
    `Falha na geração Together após ${TOGETHER_MAX_ATTEMPTS} tentativas: ${reason}`
  );
  (finalError as any).togetherMeta = lastMeta;
  throw finalError;
}
