import 'dotenv/config';

import fs from 'node:fs';
import Fastify from 'fastify';
import cors from '@fastify/cors';
import jwt from '@fastify/jwt';
import bcrypt from 'bcryptjs';
import archiver from 'archiver';
import {
  Prisma,
  ProcessingJobStatus,
  ProcessingJobType,
  ProjectStatus,
  Status,
} from '@prisma/client';
import { z } from 'zod';

import { prisma } from './lib/prisma';
import {
  generateStoryboard as generateStoryboardWithGemini,
  regenerateSceneImage as regenerateSceneImageWithGemini,
  type Scene as StoryboardScene,
} from './services/storyboardService';
import { toPrismaJson, toPrismaNullableJson } from './services/jsonService';
import {
  buildUserGenerationCapabilities,
  deleteUserGoogleApiKey,
  deleteUserOpenAIApiKey,
  deleteUserTogetherApiKey,
  getUserApiKeysStatus as getUserApiKeysStatusFromService,
  getUserGoogleApiKey,
  getUserOpenAIApiKey,
  getUserTogetherApiKey,
  saveUserGoogleApiKey,
  saveUserOpenAIApiKey,
  saveUserTogetherApiKey,
} from './services/userApiKeysService';
import {
  createProjectWithInitialVersion,
  getProjectVersion,
  listProjectVersions,
  restoreProjectVersion,
  updateProjectWithVersion,
} from './services/projectVersionService';
import {
  enqueueJob,
  getQueueMode,
  registerInlineProcessor,
  closeQueueResources,
} from './services/jobQueueService';
import { processJobById, toPublicJobPayload } from './services/jobProcessingService';
import {
  getMetricsContentType,
  getMetricsPayload,
  recordHttpRequest,
  recordProcessingJobStatus,
} from './services/metricsService';
import {
  acknowledgeInfraAlert,
  getInfraJobs,
  getInfraOps,
  getInfraOverview,
  getInfraStorage,
  listInfraAlerts,
  listInfraAudit,
  recordInfraAudit,
  silenceInfraAlert,
} from './services/adminInfraService';
import {
  DEFAULT_MOTION_EFFECT,
  SCENE_MOTION_EFFECT_VALUES,
  normalizeSceneMotionEffect,
  type SceneMotionEffect,
} from './services/motionEffect';

declare module 'fastify' {
  interface FastifyRequest {
    requestStartAtNs?: bigint;
  }
}

const jwtSecret = process.env.JWT_SECRET;
if (!jwtSecret) {
  throw new Error('JWT_SECRET is required');
}

const jwtExpiresIn = process.env.JWT_EXPIRES_IN || '12h';
const serverPort = Number(process.env.PORT || 3001);
const configuredBodyLimitMb = Number(process.env.BODY_LIMIT_MB || 150);
const bodyLimitBytes =
  Number.isFinite(configuredBodyLimitMb) && configuredBodyLimitMb > 0
    ? Math.floor(configuredBodyLimitMb * 1024 * 1024)
    : 150 * 1024 * 1024;

const app = Fastify({
  logger: {
    level: process.env.LOG_LEVEL || 'info',
    base: { service: 'storyflow-backend' },
    redact: [
      'req.headers.authorization',
      'authorization',
      'apiKey',
      'googleApiKey',
      'togetherApiKey',
      'openaiApiKey',
      'openAIApiKey',
    ],
  },
  bodyLimit: bodyLimitBytes,
  requestIdHeader: 'x-request-id',
});

app.register(cors, {
  origin: true,
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'X-Request-Id'],
});

app.register(jwt, {
  secret: jwtSecret,
});

/* =========================
   SCHEMAS
========================= */
const registerSchema = z.object({
  email: z.string().email(),
  password: z.string().min(6),
  whatsapp: z.string().trim().min(1).max(30).optional(),
  plan: z
    .enum(['PLAN_30_DAYS', 'PLAN_3_MONTHS', 'PLAN_6_MONTHS', 'PLAN_1_YEAR'])
    .optional()
    .default('PLAN_30_DAYS'),
});

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

const userProfileUpdateSchema = z.object({
  firstName: z.string().trim().min(1).max(80),
  lastName: z.string().trim().min(1).max(80),
  instagram: z
    .string()
    .trim()
    .max(100)
    .optional()
    .default('')
    .refine((value) => value === '' || /^@?[a-zA-Z0-9._]{1,30}$/.test(value), {
      message: 'Instagram inválido.',
    }),
  avatarUrl: z
    .string()
    .max(3_000_000)
    .nullable()
    .optional()
    .refine(
      (value) =>
        value == null || value.startsWith('data:image/') || /^https?:\/\//i.test(value),
      {
        message: 'Avatar inválido.',
      }
    ),
});

const userChangePasswordSchema = z.object({
  currentPassword: z.string().min(1),
  newPassword: z.string().trim().min(6).max(128),
});

const adminUsersQuerySchema = z.object({
  page: z.coerce.number().int().min(1).optional().default(1),
  limit: z.coerce.number().int().min(1).optional().default(80),
  q: z.string().trim().max(120).optional().default(''),
});

const adminUserIdParamSchema = z.object({
  userId: z.string().uuid(),
});

const adminUpdatePasswordSchema = z.object({
  newPassword: z.string().trim().min(6).max(128),
});

const infraRangeSchema = z.enum(['24h', '7d', '30d']);

const adminInfraOverviewQuerySchema = z.object({
  range: infraRangeSchema.optional().default('24h'),
});

const adminInfraStorageQuerySchema = z.object({
  range: infraRangeSchema.optional().default('7d'),
});

const adminInfraAlertsQuerySchema = z.object({
  status: z.enum(['active', 'acknowledged', 'silenced', 'resolved']).optional(),
  severity: z.enum(['ok', 'warning', 'critical', 'emergency']).optional(),
  page: z.coerce.number().int().min(1).optional().default(1),
  limit: z.coerce.number().int().min(1).max(100).optional().default(20),
});

const adminInfraAlertParamSchema = z.object({
  alertId: z.string().trim().min(1).max(120),
});

const adminInfraSilenceBodySchema = z.object({
  minutes: z.coerce.number().int().min(1).max(1440).optional().default(60),
});

const adminInfraOpsQuerySchema = z.object({});

const adminInfraJobsQuerySchema = z.object({
  range: infraRangeSchema.optional().default('24h'),
});

const adminInfraAuditQuerySchema = z.object({
  range: infraRangeSchema.optional().default('7d'),
  page: z.coerce.number().int().min(1).optional().default(1),
  limit: z.coerce.number().int().min(1).max(200).optional().default(50),
  userEmail: z.string().trim().max(160).optional().default(''),
  action: z.string().trim().max(160).optional().default(''),
});

const apiKeySchema = z.object({
  apiKey: z.string().trim().min(1),
});

const openAIApiKeySchema = z.object({
  apiKey: z.string().trim().min(1),
  model: z.string().trim().min(1).max(80).optional(),
});

const imageGenerationModeSchema = z.enum(['standard', 'economy', 'economy_realistic']);

const characterReferenceSchema = z.object({
  name: z.string().min(1),
  base64Image: z.string().min(1),
  mimeType: z.string().min(1),
  characteristic: z.string().optional(),
  context: z.string().optional(),
});

const characterInfoSchema = z.object({
  name: z.string().min(1),
  characteristic: z.string().optional(),
  context: z.string().optional(),
});

const generateStoryboardSchema = z.object({
  characterReferences: z.array(characterReferenceSchema).max(30),
  allCharactersInfo: z.array(characterInfoSchema).max(50),
  scriptOrSrtContent: z.string().min(1),
  isSrt: z.boolean(),
  imageStyle: z.string().min(1),
  restrictionPrompt: z.string().optional().default(''),
  delayBetweenScenes: z.number().int().min(0).max(60000).optional().default(30000),
  pacing: z.number().int().min(10).max(120).optional().default(35),
  imageGenerationMode: imageGenerationModeSchema.optional().default('standard'),
  projectId: z.string().uuid().optional(),
  title: z.string().trim().min(1).max(120).optional(),
});

const regenerateSceneImageSchema = z.object({
  visualDescription: z.string().min(1),
  characterReferences: z.array(characterReferenceSchema).max(30),
  allCharactersInfo: z.array(characterInfoSchema).max(50),
  imageStyle: z.string().min(1),
  restrictionPrompt: z.string().optional().default(''),
  imageGenerationMode: imageGenerationModeSchema.optional().default('standard'),
  sceneNumber: z.number().int().min(1).optional(),
});

const regenerateBatchSchema = z.object({
  projectId: z.string().uuid().optional(),
  scenes: z
    .array(
      z.object({
        sceneNumber: z.number().int().min(1),
        visualDescription: z.string().min(1),
      })
    )
    .min(1)
    .max(200),
  characterReferences: z.array(characterReferenceSchema).max(30),
  allCharactersInfo: z.array(characterInfoSchema).max(50),
  imageStyle: z.string().min(1),
  restrictionPrompt: z.string().optional().default(''),
  imageGenerationMode: imageGenerationModeSchema.optional().default('standard'),
});

const sceneMotionEffectSchema = z.enum(SCENE_MOTION_EFFECT_VALUES);
const videoRenderPipelineSchema = z.enum(['legacy', 'clips']);
const videoRenderMotionEffectSchema = sceneMotionEffectSchema;
const videoRenderOutputModeSchema = z.enum(['video_only', 'clips_only', 'video_and_clips']);

const videoRenderStartSchema = z.object({
  projectId: z.string().uuid().optional(),
  pipeline: videoRenderPipelineSchema.optional().default('legacy'),
  fps: z.literal(25).optional().default(25),
  resolution: z.enum(['720p', '1080p']).optional().default('720p'),
  outputMode: videoRenderOutputModeSchema.optional().default('video_only'),
  audioDataUrl: z.string().optional().nullable(),
  motionEffect: videoRenderMotionEffectSchema.optional().default('none'),
  scenes: z
    .array(
      z.object({
        sceneNumber: z.number().int().min(1),
        durationSeconds: z.number().min(0.1).max(300),
        imageUrl: z.string().optional().default(''),
        motionEffect: videoRenderMotionEffectSchema.optional(),
      })
    )
    .min(1)
    .max(500),
});

const projectCreateSchema = z.object({
  title: z.string().trim().min(1).max(120).optional(),
  motionEffect: sceneMotionEffectSchema.optional(),
  inputJson: z.unknown().optional(),
});

const projectUpdateSchema = z
  .object({
    title: z.string().trim().min(1).max(120).optional(),
    motionEffect: sceneMotionEffectSchema.optional(),
    inputJson: z.unknown().optional(),
    resultJson: z.unknown().optional(),
    lastError: z.string().nullable().optional(),
  })
  .refine((payload) => Object.keys(payload).length > 0, {
    message: 'Nenhum campo para atualizar.',
  });

const projectIdParamSchema = z.object({
  projectId: z.string().uuid(),
});

const projectsListQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).optional(),
  sort: z.enum(['updated_desc', 'updated_asc']).optional().default('updated_desc'),
});

const projectVersionParamSchema = z.object({
  projectId: z.string().uuid(),
  versionId: z.string().uuid(),
});

const jobIdParamSchema = z.object({
  jobId: z.string().min(1),
});

type GenerateStoryboardPayload = z.infer<typeof generateStoryboardSchema>;

/* =========================
   RESPONSE HELPERS
========================= */
function sendError(
  reply: any,
  statusCode: number,
  message: string,
  extra: Record<string, unknown> = {}
) {
  return reply.code(statusCode).send({
    error: message,
    message,
    ...extra,
  });
}

function sendPayload(reply: any, payload: unknown, statusCode = 200) {
  return reply.code(statusCode).send(payload);
}

function sendSuccess(reply: any, extra: Record<string, unknown> = {}) {
  return sendPayload(reply, {
    success: true,
    ...extra,
  });
}

function sendMessage(reply: any, message: string, extra: Record<string, unknown> = {}) {
  return sendPayload(reply, {
    message,
    ...extra,
  });
}

function sendAccepted(reply: any, payload: unknown) {
  return sendPayload(reply, payload, 202);
}

type ErrorFallback = {
  statusCode: number;
  message: string;
};

function isUnauthorizedError(error: any): boolean {
  return (
    error?.statusCode === 401 ||
    (typeof error?.code === 'string' && error.code.startsWith('FST_JWT_'))
  );
}

function normalizeError(
  error: unknown,
  fallback: ErrorFallback = { statusCode: 500, message: 'Internal Server Error' }
) {
  if (isUnauthorizedError(error)) {
    return { statusCode: 401, message: 'Unauthorized' };
  }

  if (error instanceof z.ZodError) {
    return { statusCode: 400, message: error.message || fallback.message };
  }

  if (
    typeof (error as any)?.statusCode === 'number' &&
    (error as any).statusCode >= 400 &&
    (error as any).statusCode <= 599
  ) {
    const message =
      typeof (error as any)?.message === 'string' && (error as any).message.trim().length > 0
        ? (error as any).message
        : fallback.message;
    return { statusCode: (error as any).statusCode, message };
  }

  if (typeof (error as any)?.message === 'string' && (error as any).message.trim().length > 0) {
    return {
      statusCode: fallback.statusCode,
      message: (error as any).message,
    };
  }

  return fallback;
}

function handleRouteError(
  reply: any,
  error: unknown,
  fallback: ErrorFallback = { statusCode: 400, message: 'Falha na operação.' }
) {
  const normalized = normalizeError(error, fallback);
  return sendError(reply, normalized.statusCode, normalized.message);
}

app.setErrorHandler((error, request, reply) => {
  if (reply.sent) return;
  const normalized = normalizeError(error);
  if (normalized.statusCode >= 500) {
    request.log.error(error);
  }
  return sendError(reply, normalized.statusCode, normalized.message);
});

/* =========================
   TRACING + METRICS
========================= */
app.addHook('onRequest', async (request) => {
  request.requestStartAtNs = process.hrtime.bigint();
});

app.addHook('onResponse', async (request, reply) => {
  const startedAt = request.requestStartAtNs;
  const durationMs = startedAt
    ? Number(process.hrtime.bigint() - startedAt) / 1_000_000
    : 0;
  const route = (request.routeOptions as any)?.url || request.url;
  const userId = (request as any)?.user?.id || null;

  request.log.info(
    {
      request_id: request.id,
      user_id: userId,
      status_code: reply.statusCode,
      latency_ms: Number(durationMs.toFixed(3)),
      method: request.method,
      route,
    },
    'request_completed'
  );

  recordHttpRequest(request.method, route, reply.statusCode, durationMs);
});

/* =========================
   HELPERS
========================= */
async function validateGoogleApiKey(apiKey: string) {
  const cleanKey = String(apiKey || '')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .trim();
  const looksLikeGoogleKey = /^AIza[0-9A-Za-z\-_]{30,}$/.test(cleanKey);

  if (!looksLikeGoogleKey) {
    return { valid: false as const, reason: 'INVALID_KEY' };
  }

  return { valid: true as const };
}

async function validateTogetherApiKey(apiKey: string) {
  const cleanKey = String(apiKey || '')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .trim();
  const looksReasonable = cleanKey.length >= 20 && /^[A-Za-z0-9._\-]+$/.test(cleanKey);
  if (!looksReasonable) {
    return { valid: false as const, reason: 'INVALID_KEY' };
  }

  const timeoutMs = Math.max(
    3000,
    Number(process.env.TOGETHER_VALIDATE_TIMEOUT_MS || 8000)
  );

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch('https://api.together.xyz/v1/models', {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${cleanKey}`,
      },
      signal: controller.signal,
    });

    if (response.status === 401 || response.status === 403) {
      const payload = (await response.json().catch(() => ({}))) as any;
      const reason =
        payload?.error?.message || payload?.message || 'Invalid API key provided.';
      return {
        valid: false as const,
        reason: 'INVALID_KEY_REMOTE',
        message: `Chave Together inválida: ${reason}`,
      };
    }

    if (response.ok || response.status === 429) {
      return { valid: true as const };
    }

    // Fail-open para evitar bloquear cadastro por indisponibilidade temporária do provider.
    app.log.warn(
      {
        event: 'together_key_validation_unexpected_status',
        statusCode: response.status,
      },
      'Unexpected status while validating Together API key'
    );
    return { valid: true as const };
  } catch (error: any) {
    if (error?.name !== 'AbortError') {
      app.log.warn(
        {
          event: 'together_key_validation_unreachable',
          error: error?.message || 'unknown_error',
        },
        'Could not reach Together API key validation endpoint'
      );
    }
    // Fail-open para não quebrar fluxo se Together estiver instável no momento.
    return { valid: true as const };
  } finally {
    clearTimeout(timeout);
  }
}

async function validateOpenAIApiKey(apiKey: string) {
  const cleanKey = String(apiKey || '')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .trim();
  const looksReasonable =
    cleanKey.length >= 20 &&
    (/^sk-[A-Za-z0-9._\-]+$/.test(cleanKey) || /^[A-Za-z0-9._\-]+$/.test(cleanKey));
  if (!looksReasonable) {
    return { valid: false as const, reason: 'INVALID_KEY' };
  }
  return { valid: true as const };
}

function buildStoryboardInputSnapshot(payload: GenerateStoryboardPayload) {
  return {
    allCharactersInfo: payload.allCharactersInfo,
    characterReferences: payload.characterReferences.map((char) => ({
      name: char.name,
      mimeType: char.mimeType,
      characteristic: char.characteristic || null,
      context: char.context || null,
      hasReferenceImage: true,
    })),
    scriptOrSrtContent: payload.scriptOrSrtContent,
    isSrt: payload.isSrt,
    imageStyle: payload.imageStyle,
    restrictionPrompt: payload.restrictionPrompt || '',
    delayBetweenScenes: payload.delayBetweenScenes,
    pacing: payload.pacing,
    imageGenerationMode: payload.imageGenerationMode || 'standard',
  };
}

function normalizeProjectInputJsonWithImageGenerationMode(
  inputJson: unknown,
  forceDefaultWhenMissing: boolean
) {
  if (inputJson && typeof inputJson === 'object' && !Array.isArray(inputJson)) {
    const raw = inputJson as Record<string, unknown>;
    const hasImageGenerationModeKey = Object.prototype.hasOwnProperty.call(raw, 'imageGenerationMode');
    if (!hasImageGenerationModeKey && !forceDefaultWhenMissing) {
      return raw;
    }

    return {
      ...raw,
      imageGenerationMode:
        raw.imageGenerationMode === 'economy' || raw.imageGenerationMode === 'economy_realistic'
          ? raw.imageGenerationMode
          : 'standard',
    };
  }

  if (forceDefaultWhenMissing) {
    return {
      imageGenerationMode: 'standard',
    };
  }

  return inputJson;
}

function buildMissingGenerationCapabilitiesMessage(capabilities: {
  canGenerateText: boolean;
  canGenerateImagesNoRefs: boolean;
}) {
  const missing: string[] = [];

  if (!capabilities.canGenerateText) {
    missing.push('texto (OpenAI ou Google)');
  }
  if (!capabilities.canGenerateImagesNoRefs) {
    missing.push('imagens sem referência (Together ou Google)');
  }

  const baseMessage =
    'Configure OpenAI ou Google para texto, e Together ou Google para imagens.';

  if (missing.length === 0) {
    return baseMessage;
  }

  return `${baseMessage} Faltando: ${missing.join(' e ')}.`;
}

function escapeRegexLiteral(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function hasRelevantCharacterReference(
  visualDescription: string,
  characterReferences: Array<{ name: string }>
) {
  const description = String(visualDescription || '').trim();
  if (!description) return false;

  return characterReferences.some((char) => {
    const name = String(char?.name || '').trim();
    if (!name) return false;
    return new RegExp(`\\b${escapeRegexLiteral(name)}\\b`, 'i').test(description);
  });
}

async function getUserForGemini(userId: string) {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      id: true,
      status: true,
    },
  });

  if (!user) {
    return { ok: false as const, code: 404, error: 'Usuário não encontrado.' };
  }

  if (user.status === Status.BANNED || user.status === Status.EXPIRED) {
    return { ok: false as const, code: 403, error: 'Conta sem permissão para gerar conteúdo.' };
  }

  const [apiKey, togetherApiKey, openAI] = await Promise.all([
    getUserGoogleApiKey(user.id),
    getUserTogetherApiKey(user.id),
    getUserOpenAIApiKey(user.id),
  ]);
  const capabilities = buildUserGenerationCapabilities({
    hasGoogleApiKey: !!apiKey,
    hasTogetherApiKey: !!togetherApiKey,
    hasOpenAIApiKey: !!openAI.apiKey,
  });

  if (!capabilities.canGenerateText || !capabilities.canGenerateImagesNoRefs) {
    return {
      ok: false as const,
      code: 400,
      error: buildMissingGenerationCapabilitiesMessage(capabilities),
    };
  }

  return {
    ok: true as const,
    user: {
      ...user,
      apiKey,
      togetherApiKey,
      openAIApiKey: openAI.apiKey,
      openaiModel: openAI.model,
      capabilities,
    },
  };
}

async function getUserForSceneRegeneration(userId: string) {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      id: true,
      status: true,
    },
  });

  if (!user) {
    return { ok: false as const, code: 404, error: 'Usuário não encontrado.' };
  }

  if (user.status === Status.BANNED || user.status === Status.EXPIRED) {
    return { ok: false as const, code: 403, error: 'Conta sem permissão para gerar conteúdo.' };
  }

  const [apiKey, togetherApiKey] = await Promise.all([
    getUserGoogleApiKey(user.id),
    getUserTogetherApiKey(user.id),
  ]);

  return {
    ok: true as const,
    user: {
      ...user,
      apiKey,
      togetherApiKey,
    },
  };
}

async function getProjectForUser(projectId: string, requestUser: any) {
  const project = await prisma.storyboardProject.findUnique({
    where: { id: projectId },
  });

  if (!project) {
    return { ok: false as const, code: 404, error: 'Projeto não encontrado.' };
  }

  const isOwner = project.userId === requestUser.id;
  if (!isOwner) {
    return { ok: false as const, code: 403, error: 'Acesso negado ao projeto.' };
  }

  return { ok: true as const, project };
}

function canAccessJob(requestUser: any, job: { userId: string }) {
  return requestUser?.id === job.userId;
}

const VIDEO_DOWNLOAD_TOKEN_SCOPE = 'video_download';

type VideoDownloadAuthResult =
  | { ok: true; userId: string }
  | { ok: false; code: number; error: string };

function resolveVideoOutputAvailability(
  result: Record<string, unknown>
): { video: boolean | undefined; clips: boolean | undefined } {
  const outputsRaw =
    result.outputs && typeof result.outputs === 'object'
      ? (result.outputs as Record<string, unknown>)
      : {};
  const videoRaw =
    outputsRaw.video && typeof outputsRaw.video === 'object'
      ? (outputsRaw.video as Record<string, unknown>)
      : {};
  const clipsRaw =
    outputsRaw.clips && typeof outputsRaw.clips === 'object'
      ? (outputsRaw.clips as Record<string, unknown>)
      : {};

  return {
    video: typeof videoRaw.available === 'boolean' ? videoRaw.available : undefined,
    clips: typeof clipsRaw.available === 'boolean' ? clipsRaw.available : undefined,
  };
}

async function resolveVideoDownloadUserId(request: any, jobId: string): Promise<VideoDownloadAuthResult> {
  const tokenFromQuery =
    typeof request.query?.token === 'string' ? String(request.query.token).trim() : '';

  if (tokenFromQuery) {
    try {
      const decoded = (await app.jwt.verify(tokenFromQuery)) as Record<string, unknown>;
      const tokenUserId = typeof decoded.id === 'string' ? decoded.id : '';
      const tokenJobId = typeof decoded.jobId === 'string' ? decoded.jobId : '';
      const tokenScope = typeof decoded.scope === 'string' ? decoded.scope : '';

      if (!tokenUserId || tokenJobId !== jobId || tokenScope !== VIDEO_DOWNLOAD_TOKEN_SCOPE) {
        return { ok: false, code: 401, error: 'Unauthorized' };
      }

      return { ok: true, userId: tokenUserId };
    } catch {
      return { ok: false, code: 401, error: 'Unauthorized' };
    }
  }

  try {
    await request.jwtVerify();
    const requestUserId = typeof request.user?.id === 'string' ? request.user.id : '';
    if (!requestUserId) {
      return { ok: false, code: 401, error: 'Unauthorized' };
    }
    return { ok: true, userId: requestUserId };
  } catch {
    return { ok: false, code: 401, error: 'Unauthorized' };
  }
}

const STORYBOARD_JOB_TYPES: Set<ProcessingJobType> = new Set([
  ProcessingJobType.STORYBOARD_GENERATION,
  ProcessingJobType.BATCH_PROCESSING,
]);
const VIDEO_JOB_TYPES: Set<ProcessingJobType> = new Set([ProcessingJobType.VIDEO_RENDER]);

function writeSseEvent(rawReply: any, event: 'progress' | 'completed' | 'failed', payload: Record<string, unknown>) {
  rawReply.write(`event: ${event}\n`);
  rawReply.write(`data: ${JSON.stringify(payload)}\n\n`);
}

async function createProcessingJob(args: {
  userId: string;
  projectId?: string;
  type: ProcessingJobType;
  payload: Record<string, unknown>;
  message: string;
}) {
  const job = await prisma.processingJob.create({
    data: {
      userId: args.userId,
      projectId: args.projectId || null,
      type: args.type,
      status: ProcessingJobStatus.QUEUED,
      progress: 0,
      message: args.message,
      payloadJson: toPrismaJson(args.payload),
    },
  });

  recordProcessingJobStatus(job.type, 'queued');

  try {
    await enqueueJob(job.id);
  } catch (error: any) {
    await prisma.processingJob.update({
      where: { id: job.id },
      data: {
        status: ProcessingJobStatus.FAILED,
        error: error?.message || 'Falha ao enfileirar job.',
        message: error?.message || 'Falha ao enfileirar job.',
        completedAt: new Date(),
      },
    });
    throw error;
  }

  return job;
}

function mapStoryboardResultResponse(job: any) {
  const publicJob = toPublicJobPayload(job);
  const updatedAtMs = new Date(publicJob.updatedAt).getTime();

  if (
    job.status === ProcessingJobStatus.QUEUED ||
    job.status === ProcessingJobStatus.PROCESSING
  ) {
    return {
      code: 202,
      payload: {
        projectId: publicJob.projectId,
        status: 'running',
        message: publicJob.message,
        updatedAt: updatedAtMs,
        progress: publicJob.progress,
      },
    };
  }

  if (job.status === ProcessingJobStatus.FAILED) {
    return {
      code: 400,
      payload: {
        projectId: publicJob.projectId,
        status: 'failed',
        message: publicJob.message,
        error: publicJob.error || 'Falha no job.',
        updatedAt: updatedAtMs,
      },
    };
  }

  if (job.type === ProcessingJobType.BATCH_PROCESSING) {
    return {
      code: 200,
      payload: {
        projectId: publicJob.projectId,
        status: 'completed',
        message: publicJob.message,
        updates: publicJob.result?.updates || [],
        updatedAt: updatedAtMs,
      },
    };
  }

  return {
    code: 200,
    payload: {
      projectId: publicJob.projectId,
      status: 'completed',
      message: publicJob.message,
      scenes: publicJob.result?.scenes || [],
      updatedAt: updatedAtMs,
    },
  };
}

/* =========================
   CORE ROUTES
========================= */
app.get('/health', async (_request: any, reply: any) => {
  return reply.send({
    status: 'ok',
    service: 'storyflow-backend',
    timestamp: new Date().toISOString(),
    queueMode: getQueueMode(),
  });
});

app.get('/ready', async (_request: any, reply: any) => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    return reply.send({
      status: 'ready',
      database: 'ok',
      timestamp: new Date().toISOString(),
      queueMode: getQueueMode(),
    });
  } catch {
    return reply.code(503).send({
      status: 'not_ready',
      database: 'unavailable',
      timestamp: new Date().toISOString(),
    });
  }
});

app.get('/metrics', async (_request: any, reply: any) => {
  reply.header('Content-Type', getMetricsContentType());
  return reply.send(await getMetricsPayload());
});

/* =========================
   AUTH ROUTES
========================= */
app.post('/register', async (request: any, reply: any) => {
  try {
    const { email, password, whatsapp, plan } = registerSchema.parse(request.body);

    const exists = await prisma.user.findUnique({ where: { email } });
    if (exists) {
      return sendError(reply, 400, 'Email já cadastrado.');
    }

    const passwordHash = await bcrypt.hash(password, 10);

    const user = await prisma.user.create({
      data: {
        email,
        passwordHash,
        whatsapp: whatsapp || null,
        role: 'USER',
        status: Status.PENDING,
        plan,
        expiresAt: null,
      },
      select: {
        id: true,
        email: true,
        firstName: true,
        lastName: true,
        instagram: true,
        avatarUrl: true,
        whatsapp: true,
        role: true,
        status: true,
        plan: true,
        expiresAt: true,
        googleApiKey: true,
        togetherApiKey: true,
        openaiApiKey: true,
        openaiModel: true,
      },
    });

    return sendSuccess(reply, {
      user: {
        ...user,
        name: [user.firstName, user.lastName].filter(Boolean).join(' ').trim() || undefined,
        hasGoogleApiKey: !!user.googleApiKey,
        hasTogetherApiKey: !!user.togetherApiKey,
        hasOpenAIApiKey: !!user.openaiApiKey,
        openaiModel: user.openaiModel || null,
        googleApiKey: undefined,
        togetherApiKey: undefined,
        openaiApiKey: undefined,
      },
    });
  } catch (error: any) {
    return handleRouteError(reply, error, { statusCode: 400, message: 'Falha no registro.' });
  }
});

app.post('/login', async (request: any, reply: any) => {
  try {
    const { email, password } = loginSchema.parse(request.body);

    const user = await prisma.user.findUnique({ where: { email } });
    if (!user) {
      return sendError(reply, 400, 'Credenciais inválidas.');
    }

    if (user.status && String(user.status).toUpperCase() === 'BANNED') {
      return sendError(reply, 403, 'Usuário banido.');
    }

    const ok = await bcrypt.compare(password, user.passwordHash);
    if (!ok) {
      return sendError(reply, 400, 'Credenciais inválidas.');
    }

    if (user.status !== Status.ACTIVE) {
      return sendError(
        reply,
        403,
        'Sua conta está em análise. Aguarde aprovação do administrador.',
        {
          status: user.status,
        }
      );
    }

    const token = app.jwt.sign({ id: user.id, role: user.role }, { expiresIn: jwtExpiresIn });

    return reply.send({
      token,
      user: {
        id: user.id,
        firstName: user.firstName,
        lastName: user.lastName,
        instagram: user.instagram,
        avatarUrl: user.avatarUrl,
        name: [user.firstName, user.lastName].filter(Boolean).join(' ').trim() || undefined,
        email: user.email,
        role: user.role,
        status: user.status,
        plan: user.plan,
        expiresAt: user.expiresAt,
        hasGoogleApiKey: !!user.googleApiKey,
        hasTogetherApiKey: !!user.togetherApiKey,
        hasOpenAIApiKey: !!user.openaiApiKey,
        openaiModel: user.openaiModel || null,
      },
    });
  } catch (error: any) {
    return handleRouteError(reply, error, { statusCode: 400, message: 'Falha no login.' });
  }
});

app.get('/me', async (request: any, reply: any) => {
  try {
    await request.jwtVerify();
    const user = await prisma.user.findUnique({ where: { id: request.user.id } });
    if (!user) return sendError(reply, 404, 'User not found');

    return reply.send({
      id: user.id,
      firstName: user.firstName,
      lastName: user.lastName,
      instagram: user.instagram,
      avatarUrl: user.avatarUrl,
      name: [user.firstName, user.lastName].filter(Boolean).join(' ').trim() || undefined,
      email: user.email,
      role: user.role,
      status: user.status,
      plan: user.plan,
      expiresAt: user.expiresAt,
      hasGoogleApiKey: !!user.googleApiKey,
      hasTogetherApiKey: !!user.togetherApiKey,
      hasOpenAIApiKey: !!user.openaiApiKey,
      openaiModel: user.openaiModel || null,
    });
  } catch (error: any) {
    return handleRouteError(reply, error, { statusCode: 401, message: 'Unauthorized' });
  }
});

app.put('/user/profile', async (request: any, reply: any) => {
  try {
    await request.jwtVerify();
    const payload = userProfileUpdateSchema.parse(request.body || {});
    const normalizedInstagram = payload.instagram.trim().replace(/^@+/, '');

    const updatedUser = await prisma.user.update({
      where: { id: request.user.id },
      data: {
        firstName: payload.firstName.trim(),
        lastName: payload.lastName.trim(),
        instagram: normalizedInstagram || null,
        avatarUrl: payload.avatarUrl === undefined ? undefined : payload.avatarUrl,
      },
      select: {
        id: true,
        email: true,
        firstName: true,
        lastName: true,
        instagram: true,
        avatarUrl: true,
        role: true,
        status: true,
        plan: true,
        expiresAt: true,
        googleApiKey: true,
        togetherApiKey: true,
        openaiApiKey: true,
        openaiModel: true,
      },
    });

    return reply.send({
      success: true,
      user: {
        ...updatedUser,
        hasGoogleApiKey: !!updatedUser.googleApiKey,
        hasTogetherApiKey: !!updatedUser.togetherApiKey,
        hasOpenAIApiKey: !!updatedUser.openaiApiKey,
        openaiModel: updatedUser.openaiModel || null,
        googleApiKey: undefined,
        togetherApiKey: undefined,
        openaiApiKey: undefined,
        name:
          [updatedUser.firstName, updatedUser.lastName].filter(Boolean).join(' ').trim() ||
          undefined,
      },
    });
  } catch (error: any) {
    return handleRouteError(reply, error, {
      statusCode: 400,
      message: 'Falha ao salvar perfil.',
    });
  }
});

app.post('/user/change-password', async (request: any, reply: any) => {
  try {
    await request.jwtVerify();
    const payload = userChangePasswordSchema.parse(request.body || {});

    const user = await prisma.user.findUnique({
      where: { id: request.user.id },
      select: { id: true, passwordHash: true },
    });

    if (!user) {
      return sendError(reply, 404, 'Usuário não encontrado.');
    }

    const currentPasswordMatches = await bcrypt.compare(payload.currentPassword, user.passwordHash);
    if (!currentPasswordMatches) {
      return sendError(reply, 400, 'Senha atual inválida.');
    }

    const newPasswordHash = await bcrypt.hash(payload.newPassword.trim(), 10);
    await prisma.user.update({
      where: { id: request.user.id },
      data: {
        passwordHash: newPasswordHash,
      },
    });

    return sendMessage(reply, 'Senha alterada com sucesso.');
  } catch (error: any) {
    return handleRouteError(reply, error, {
      statusCode: 400,
      message: 'Falha ao alterar senha.',
    });
  }
});

app.decorate('authenticate', async function (request: any, reply: any) {
  try {
    await request.jwtVerify();
  } catch (error: any) {
    return handleRouteError(reply, error, { statusCode: 401, message: 'Unauthorized' });
  }
});

async function saveGoogleApiKeyHandler(request: any, reply: any) {
  await request.jwtVerify();
  const payload = apiKeySchema.parse(request.body || {});

  const cleanKey = payload.apiKey.replace(/[\u200B-\u200D\uFEFF]/g, '').trim();
  const validation = await validateGoogleApiKey(cleanKey);

  if (!validation.valid) {
    return sendError(reply, 400, 'Chave inválida. Verifique no Google AI Studio.');
  }

  await saveUserGoogleApiKey(request.user.id, cleanKey);
  return sendSuccess(reply, { hasGoogleApiKey: true });
}

async function saveTogetherApiKeyHandler(request: any, reply: any) {
  await request.jwtVerify();
  const payload = apiKeySchema.parse(request.body || {});

  const cleanKey = payload.apiKey.replace(/[\u200B-\u200D\uFEFF]/g, '').trim();
  const validation = await validateTogetherApiKey(cleanKey);
  if (!validation.valid) {
    return sendError(reply, 400, validation.message || 'Chave Together inválida.');
  }

  await saveUserTogetherApiKey(request.user.id, cleanKey);
  return sendSuccess(reply, { hasTogetherApiKey: true });
}

async function saveOpenAIApiKeyHandler(request: any, reply: any) {
  await request.jwtVerify();
  const payload = openAIApiKeySchema.parse(request.body || {});

  const cleanKey = payload.apiKey.replace(/[\u200B-\u200D\uFEFF]/g, '').trim();
  const validation = await validateOpenAIApiKey(cleanKey);
  if (!validation.valid) {
    return sendError(reply, 400, 'Chave OpenAI inválida.');
  }

  await saveUserOpenAIApiKey(request.user.id, cleanKey, payload.model || undefined);
  const status = await getUserApiKeysStatusFromService(request.user.id);
  return sendSuccess(reply, {
    hasOpenAIApiKey: true,
    openaiModel: status.openaiModel,
  });
}

async function getGoogleApiKeyHandler(request: any, reply: any) {
  await request.jwtVerify();
  const status = await getUserApiKeysStatusFromService(request.user.id);

  return sendPayload(reply, {
    hasGoogleApiKey: status.hasGoogleApiKey,
    // Nunca retornamos a chave completa ao frontend.
    apiKey: null,
    maskedApiKey: status.maskedGoogleApiKey,
  });
}

async function getApiKeysStatusHandler(request: any, reply: any) {
  await request.jwtVerify();
  const status = await getUserApiKeysStatusFromService(request.user.id);
  return sendPayload(reply, status);
}

async function deleteGoogleApiKeyHandler(request: any, reply: any) {
  await request.jwtVerify();
  await deleteUserGoogleApiKey(request.user.id);
  return sendSuccess(reply, { hasGoogleApiKey: false });
}

async function deleteTogetherApiKeyHandler(request: any, reply: any) {
  await request.jwtVerify();
  await deleteUserTogetherApiKey(request.user.id);
  return sendSuccess(reply, { hasTogetherApiKey: false });
}

async function deleteOpenAIApiKeyHandler(request: any, reply: any) {
  await request.jwtVerify();
  await deleteUserOpenAIApiKey(request.user.id);
  return sendSuccess(reply, { hasOpenAIApiKey: false });
}

app.get('/user/api-key', async (request: any, reply: any) => {
  try {
    return await getGoogleApiKeyHandler(request, reply);
  } catch (error: any) {
    return handleRouteError(reply, error, {
      statusCode: 400,
      message: 'Falha ao carregar API Key.',
    });
  }
});

// Compatibilidade retroativa com clientes antigos.
app.get('/user/apikey', async (request: any, reply: any) => {
  try {
    return await getGoogleApiKeyHandler(request, reply);
  } catch (error: any) {
    return handleRouteError(reply, error, {
      statusCode: 400,
      message: 'Falha ao carregar API Key.',
    });
  }
});

app.get('/user/api-keys/status', async (request: any, reply: any) => {
  try {
    return await getApiKeysStatusHandler(request, reply);
  } catch (error: any) {
    return handleRouteError(reply, error, {
      statusCode: 400,
      message: 'Falha ao carregar status das API Keys.',
    });
  }
});

// Alias de compatibilidade (clientes antigos)
app.get('/user/api-key/status', async (request: any, reply: any) => {
  try {
    return await getApiKeysStatusHandler(request, reply);
  } catch (error: any) {
    return handleRouteError(reply, error, {
      statusCode: 400,
      message: 'Falha ao carregar status das API Keys.',
    });
  }
});

// Alias de compatibilidade (clientes antigos)
app.get('/user/apikey/status', async (request: any, reply: any) => {
  try {
    return await getApiKeysStatusHandler(request, reply);
  } catch (error: any) {
    return handleRouteError(reply, error, {
      statusCode: 400,
      message: 'Falha ao carregar status das API Keys.',
    });
  }
});

app.put('/user/api-key', async (request: any, reply: any) => {
  try {
    return await saveGoogleApiKeyHandler(request, reply);
  } catch (error: any) {
    return handleRouteError(reply, error, {
      statusCode: 400,
      message: 'Falha ao salvar API Key.',
    });
  }
});

// Compatibilidade retroativa com clientes antigos.
app.put('/user/apikey', async (request: any, reply: any) => {
  try {
    return await saveGoogleApiKeyHandler(request, reply);
  } catch (error: any) {
    return handleRouteError(reply, error, {
      statusCode: 400,
      message: 'Falha ao salvar API Key.',
    });
  }
});

app.put('/user/api-keys/google', async (request: any, reply: any) => {
  try {
    return await saveGoogleApiKeyHandler(request, reply);
  } catch (error: any) {
    return handleRouteError(reply, error, {
      statusCode: 400,
      message: 'Falha ao salvar API Key Google.',
    });
  }
});

app.post('/user/api-keys/google', async (request: any, reply: any) => {
  try {
    return await saveGoogleApiKeyHandler(request, reply);
  } catch (error: any) {
    return handleRouteError(reply, error, {
      statusCode: 400,
      message: 'Falha ao salvar API Key Google.',
    });
  }
});

app.post('/user/api-keys/together', async (request: any, reply: any) => {
  try {
    return await saveTogetherApiKeyHandler(request, reply);
  } catch (error: any) {
    return handleRouteError(reply, error, {
      statusCode: 400,
      message: 'Falha ao salvar API Key Together.',
    });
  }
});

app.put('/user/api-keys/together', async (request: any, reply: any) => {
  try {
    return await saveTogetherApiKeyHandler(request, reply);
  } catch (error: any) {
    return handleRouteError(reply, error, {
      statusCode: 400,
      message: 'Falha ao salvar API Key Together.',
    });
  }
});

app.post('/user/api-keys/openai', async (request: any, reply: any) => {
  try {
    return await saveOpenAIApiKeyHandler(request, reply);
  } catch (error: any) {
    return handleRouteError(reply, error, {
      statusCode: 400,
      message: 'Falha ao salvar API Key OpenAI.',
    });
  }
});

app.put('/user/api-keys/openai', async (request: any, reply: any) => {
  try {
    return await saveOpenAIApiKeyHandler(request, reply);
  } catch (error: any) {
    return handleRouteError(reply, error, {
      statusCode: 400,
      message: 'Falha ao salvar API Key OpenAI.',
    });
  }
});

app.delete('/user/api-key', async (request: any, reply: any) => {
  try {
    return await deleteGoogleApiKeyHandler(request, reply);
  } catch (error: any) {
    return handleRouteError(reply, error, {
      statusCode: 400,
      message: 'Falha ao remover API Key.',
    });
  }
});

// Compatibilidade retroativa com clientes antigos.
app.delete('/user/apikey', async (request: any, reply: any) => {
  try {
    return await deleteGoogleApiKeyHandler(request, reply);
  } catch (error: any) {
    return handleRouteError(reply, error, {
      statusCode: 400,
      message: 'Falha ao remover API Key.',
    });
  }
});

app.delete('/user/api-keys/google', async (request: any, reply: any) => {
  try {
    return await deleteGoogleApiKeyHandler(request, reply);
  } catch (error: any) {
    return handleRouteError(reply, error, {
      statusCode: 400,
      message: 'Falha ao remover API Key Google.',
    });
  }
});

app.delete('/user/api-keys/together', async (request: any, reply: any) => {
  try {
    return await deleteTogetherApiKeyHandler(request, reply);
  } catch (error: any) {
    return handleRouteError(reply, error, {
      statusCode: 400,
      message: 'Falha ao remover API Key Together.',
    });
  }
});

app.delete('/user/api-keys/openai', async (request: any, reply: any) => {
  try {
    return await deleteOpenAIApiKeyHandler(request, reply);
  } catch (error: any) {
    return handleRouteError(reply, error, {
      statusCode: 400,
      message: 'Falha ao remover API Key OpenAI.',
    });
  }
});

/* =========================
   PROJECT ROUTES + VERSIONING
========================= */
app.get('/projects', async (request: any, reply: any) => {
  try {
    await request.jwtVerify();
    const { limit, sort } = projectsListQuerySchema.parse(request.query ?? {});
    const orderBy = { updatedAt: sort === 'updated_asc' ? 'asc' : 'desc' } as const;

    const projects = await prisma.storyboardProject.findMany({
      where: { userId: request.user.id },
      orderBy,
      select: {
        id: true,
        userId: true,
        title: true,
        status: true,
        motionEffect: true,
        lastError: true,
        createdAt: true,
        updatedAt: true,
      },
      take: limit ?? 100,
    });

    return reply.send(projects);
  } catch (error: any) {
    return handleRouteError(reply, error, { statusCode: 401, message: 'Unauthorized' });
  }
});

app.get('/projects/:projectId', async (request: any, reply: any) => {
  try {
    await request.jwtVerify();
    const { projectId } = projectIdParamSchema.parse(request.params);
    const result = await getProjectForUser(projectId, request.user);

    if (!result.ok) {
      return sendError(reply, result.code, result.error);
    }

    return reply.send(result.project);
  } catch (error: any) {
    return handleRouteError(reply, error, {
      statusCode: 400,
      message: 'Falha ao carregar projeto.',
    });
  }
});

app.post('/projects', async (request: any, reply: any) => {
  try {
    await request.jwtVerify();
    const payload = projectCreateSchema.parse(request.body || {});
    const normalizedInputJson = normalizeProjectInputJsonWithImageGenerationMode(
      payload.inputJson,
      true
    );

    const project = await createProjectWithInitialVersion(
      {
        user: { connect: { id: request.user.id } },
        ...(payload.title ? { title: payload.title } : {}),
        status: ProjectStatus.DRAFT,
        motionEffect: 'none',
        inputJson: toPrismaNullableJson(normalizedInputJson),
      },
      request.user.id
    );

    return reply.send(project);
  } catch (error: any) {
    return handleRouteError(reply, error, { statusCode: 400, message: 'Falha ao criar projeto.' });
  }
});

app.put('/projects/:projectId', async (request: any, reply: any) => {
  try {
    await request.jwtVerify();
    const { projectId } = projectIdParamSchema.parse(request.params);
    const payload = projectUpdateSchema.parse(request.body || {});
    const result = await getProjectForUser(projectId, request.user);

    if (!result.ok) {
      return sendError(reply, result.code, result.error);
    }

    const updateData: Prisma.StoryboardProjectUpdateInput = {};
    if (payload.title !== undefined) updateData.title = payload.title;
    if (payload.motionEffect !== undefined) updateData.motionEffect = 'none';
    if (payload.inputJson !== undefined) {
      const normalizedInputJson = normalizeProjectInputJsonWithImageGenerationMode(
        payload.inputJson,
        false
      );
      updateData.inputJson = toPrismaNullableJson(normalizedInputJson);
    }
    if (payload.resultJson !== undefined) updateData.resultJson = toPrismaNullableJson(payload.resultJson);
    if (payload.lastError !== undefined) updateData.lastError = payload.lastError;

    const project = await updateProjectWithVersion(projectId, updateData, request.user.id);

    return reply.send(project);
  } catch (error: any) {
    return handleRouteError(reply, error, {
      statusCode: 400,
      message: 'Falha ao atualizar projeto.',
    });
  }
});

app.delete('/projects/:projectId', async (request: any, reply: any) => {
  try {
    await request.jwtVerify();
    const { projectId } = projectIdParamSchema.parse(request.params);
    const result = await getProjectForUser(projectId, request.user);

    if (!result.ok) {
      return sendError(reply, result.code, result.error);
    }

    const logTransactionStepError = (step: string, rawError: unknown) => {
      const error = rawError as any;
      const knownError =
        rawError instanceof Prisma.PrismaClientKnownRequestError ? rawError : null;
      const unknownRequestError =
        rawError instanceof Prisma.PrismaClientUnknownRequestError ? rawError : null;
      const initializationError =
        rawError instanceof Prisma.PrismaClientInitializationError ? rawError : null;
      const validationError =
        rawError instanceof Prisma.PrismaClientValidationError ? rawError : null;
      const rustPanicError =
        rawError instanceof Prisma.PrismaClientRustPanicError ? rawError : null;

      request.log.error(
        {
          event: 'project_delete_tx_step_failed',
          project_id: projectId,
          user_id: request.user?.id ?? null,
          step,
          prisma_error_name: error?.name || null,
          prisma_code:
            knownError?.code ||
            initializationError?.errorCode ||
            null,
          prisma_meta: knownError?.meta || null,
          prisma_client_version:
            knownError?.clientVersion ||
            unknownRequestError?.clientVersion ||
            initializationError?.clientVersion ||
            validationError?.clientVersion ||
            rustPanicError?.clientVersion ||
            null,
          prisma_message: error?.message || String(rawError),
        },
        'Falha em etapa da transação de exclusão de projeto.'
      );
    };

    await prisma.$transaction(async (tx) => {
      // Backward-compatible cleanup in case older DB constraints are still restrictive.
      try {
        await tx.projectVersion.deleteMany({ where: { projectId } });
      } catch (error) {
        logTransactionStepError('projectVersion.deleteMany', error);
        throw error;
      }

      try {
        await tx.processingJob.updateMany({
          where: { projectId },
          data: { projectId: null },
        });
      } catch (error) {
        logTransactionStepError('processingJob.updateMany', error);
        throw error;
      }

      try {
        await tx.storyboardProject.delete({ where: { id: projectId } });
      } catch (error) {
        logTransactionStepError('storyboardProject.delete', error);
        throw error;
      }
    });

    return sendSuccess(reply);
  } catch (error: any) {
    const rawProjectId =
      typeof request?.params?.projectId === 'string' ? String(request.params.projectId) : null;

    const knownError =
      error instanceof Prisma.PrismaClientKnownRequestError ? error : null;
    const unknownRequestError =
      error instanceof Prisma.PrismaClientUnknownRequestError ? error : null;
    const initializationError =
      error instanceof Prisma.PrismaClientInitializationError ? error : null;
    const validationError =
      error instanceof Prisma.PrismaClientValidationError ? error : null;
    const rustPanicError =
      error instanceof Prisma.PrismaClientRustPanicError ? error : null;
    const zodError = error instanceof z.ZodError ? error : null;

    const jwtErrorCode =
      typeof error?.code === 'string' && error.code.startsWith('FST_JWT_') ? error.code : null;

    const zodIssues = zodError
      ? zodError.issues.map((issue) => ({
          code: issue.code,
          message: issue.message,
          path: issue.path,
        }))
      : null;

    let debugCode = 'DELETE_PROJECT_UNKNOWN';
    if (jwtErrorCode) {
      debugCode = 'JWT_INVALID';
    } else if (zodError) {
      const invalidUuidOnProjectId = zodError.issues.some((issue) =>
        Array.isArray(issue.path) && issue.path.includes('projectId')
      );
      debugCode = invalidUuidOnProjectId ? 'ZOD_INVALID_UUID' : 'ZOD_INVALID';
    } else if (knownError?.code) {
      debugCode = `PRISMA_${knownError.code}`;
    } else if (validationError) {
      debugCode = 'PRISMA_VALIDATION_ERROR';
    } else if (initializationError) {
      debugCode = 'PRISMA_INIT_ERROR';
    } else if (unknownRequestError) {
      debugCode = 'PRISMA_UNKNOWN_REQUEST';
    } else if (rustPanicError) {
      debugCode = 'PRISMA_RUST_PANIC';
    }

    request.log.error(
      {
        event: 'project_delete_failed',
        request_id: request.id,
        project_id: rawProjectId,
        user_id: request.user?.id ?? null,
        error_name: error?.name || null,
        error_message: error?.message || String(error),
        jwt_error_code: jwtErrorCode,
        zod_issues: zodIssues,
        prisma_error_code:
          knownError?.code ||
          initializationError?.errorCode ||
          null,
        prisma_error_meta: knownError?.meta || null,
        prisma_client_version:
          knownError?.clientVersion ||
          unknownRequestError?.clientVersion ||
          initializationError?.clientVersion ||
          validationError?.clientVersion ||
          rustPanicError?.clientVersion ||
          null,
        debug_code: debugCode,
      },
      'DELETE /projects/:projectId falhou.'
    );

    const normalized = normalizeError(error, {
      statusCode: 400,
      message: 'Falha ao excluir projeto.',
    });

    const runtimeEnv = String(process.env.NODE_ENV || '').toLowerCase();
    const exposeDebugCode =
      process.env.EXPOSE_DEBUG_ERRORS === 'true' ||
      runtimeEnv === 'development' ||
      runtimeEnv === 'dev' ||
      runtimeEnv === 'staging' ||
      runtimeEnv === 'test';

    if (exposeDebugCode) {
      return sendError(reply, normalized.statusCode, 'Falha ao excluir projeto.', {
        debugCode,
      });
    }

    return sendError(reply, normalized.statusCode, 'Falha ao excluir projeto.');
  }
});

app.get('/projects/:projectId/versions', async (request: any, reply: any) => {
  try {
    await request.jwtVerify();
    const { projectId } = projectIdParamSchema.parse(request.params);
    const projectResult = await getProjectForUser(projectId, request.user);
    if (!projectResult.ok) {
      return sendError(reply, projectResult.code, projectResult.error);
    }

    const versions = await listProjectVersions(projectId);
    return reply.send(versions);
  } catch (error: any) {
    return handleRouteError(reply, error, {
      statusCode: 400,
      message: 'Falha ao listar versões do projeto.',
    });
  }
});

app.get('/projects/:projectId/versions/:versionId', async (request: any, reply: any) => {
  try {
    await request.jwtVerify();
    const { projectId, versionId } = projectVersionParamSchema.parse(request.params);
    const projectResult = await getProjectForUser(projectId, request.user);
    if (!projectResult.ok) {
      return sendError(reply, projectResult.code, projectResult.error);
    }

    const version = await getProjectVersion(projectId, versionId);
    if (!version) {
      return sendError(reply, 404, 'Versão do projeto não encontrada.');
    }

    return reply.send(version);
  } catch (error: any) {
    return handleRouteError(reply, error, {
      statusCode: 400,
      message: 'Falha ao carregar versão do projeto.',
    });
  }
});

app.post('/projects/:projectId/restore/:versionId', async (request: any, reply: any) => {
  try {
    await request.jwtVerify();
    const { projectId, versionId } = projectVersionParamSchema.parse(request.params);
    const projectResult = await getProjectForUser(projectId, request.user);
    if (!projectResult.ok) {
      return sendError(reply, projectResult.code, projectResult.error);
    }

    const restored = await restoreProjectVersion(projectId, versionId, request.user.id);
    return reply.send({
      success: true,
      project: restored.restored,
      restoredFromVersion: {
        id: restored.version.id,
        versionNumber: restored.version.versionNumber,
      },
    });
  } catch (error: any) {
    return handleRouteError(reply, error, {
      statusCode: 400,
      message: 'Falha ao restaurar versão do projeto.',
    });
  }
});

/* =========================
   STORYBOARD ROUTES
========================= */
app.post('/storyboard/generate', async (request: any, reply: any) => {
  try {
    await request.jwtVerify();

    const payload = generateStoryboardSchema.parse(request.body);
    const { projectId: _projectId, title: _title, ...generationPayload } = payload;
    const userResult = await getUserForGemini(request.user.id);
    if (!userResult.ok) {
      return sendError(reply, userResult.code, userResult.error);
    }

    const scenes = await generateStoryboardWithGemini({
      ...generationPayload,
      apiKey: userResult.user.apiKey || '',
      generationMode: userResult.user.apiKey ? 'standard' : 'no_google',
      togetherApiKey: userResult.user.togetherApiKey,
      openAIApiKey: userResult.user.openAIApiKey,
      openAITextModel: userResult.user.openaiModel,
    });

    return reply.send({ scenes });
  } catch (error: any) {
    return handleRouteError(reply, error, { statusCode: 400, message: 'Falha ao gerar storyboard.' });
  }
});

app.post('/storyboard/regenerate-image', async (request: any, reply: any) => {
  try {
    await request.jwtVerify();

    const payload = regenerateSceneImageSchema.parse(request.body);
    const userResult = await getUserForSceneRegeneration(request.user.id);
    if (!userResult.ok) {
      return sendError(reply, userResult.code, userResult.error);
    }

    const hasGoogleApiKey =
      typeof userResult.user.apiKey === 'string' && userResult.user.apiKey.trim().length > 0;
    const hasTogetherApiKey =
      typeof userResult.user.togetherApiKey === 'string' &&
      userResult.user.togetherApiKey.trim().length > 0;
    const hasRelevantRefs = hasRelevantCharacterReference(
      payload.visualDescription,
      payload.characterReferences
    );

    let generationMode: 'standard' | 'no_google' = 'standard';
    if (!hasGoogleApiKey) {
      if (!hasRelevantRefs && hasTogetherApiKey) {
        generationMode = 'no_google';
      } else {
        return sendError(reply, 400, 'Configure Together (para cenas sem referência) ou Google');
      }
    }

    const imageUrl = await regenerateSceneImageWithGemini({
      ...payload,
      apiKey: userResult.user.apiKey || '',
      generationMode,
      togetherApiKey: userResult.user.togetherApiKey,
    });

    if (typeof imageUrl !== 'string' || !imageUrl.trim()) {
      return sendError(reply, 500, 'Falha ao regenerar imagem: imageUrl vazio.');
    }

    return reply.send({ imageUrl: imageUrl.trim() });
  } catch (error: any) {
    return handleRouteError(reply, error, {
      statusCode: 400,
      message: 'Falha ao regenerar imagem.',
    });
  }
});

app.post('/storyboard/generate/start', async (request: any, reply: any) => {
  try {
    await request.jwtVerify();

    const payload = generateStoryboardSchema.parse(request.body);
    const { projectId, title, ...generationPayload } = payload;
    const inputSnapshot = buildStoryboardInputSnapshot(payload);

    let existingProject: any = null;
    if (projectId) {
      const projectResult = await getProjectForUser(projectId, request.user);
      if (!projectResult.ok) {
        return sendError(reply, projectResult.code, projectResult.error);
      }
      existingProject = projectResult.project;
    }

    const userResult = await getUserForGemini(request.user.id);
    if (!userResult.ok) {
      return sendError(reply, userResult.code, userResult.error);
    }

    const generationMode = userResult.user.apiKey ? 'standard' : 'no_google';

    let projectRecord;
    if (existingProject) {
      projectRecord = await updateProjectWithVersion(
        existingProject.id,
        {
          ...(title ? { title } : {}),
          status: ProjectStatus.PROCESSING,
          inputJson: toPrismaJson(inputSnapshot),
          lastError: null,
        },
        request.user.id
      );
    } else {
      projectRecord = await createProjectWithInitialVersion(
        {
          user: { connect: { id: request.user.id } },
          ...(title ? { title } : {}),
          status: ProjectStatus.PROCESSING,
          inputJson: toPrismaJson(inputSnapshot),
          lastError: null,
        },
        request.user.id
      );
    }

    const processingJob = await createProcessingJob({
      userId: request.user.id,
      projectId: projectRecord.id,
      type: ProcessingJobType.STORYBOARD_GENERATION,
      message: 'Job enfileirado. Iniciando processamento...',
      payload: {
        ...generationPayload,
        generationMode,
      },
    });

    return reply.send({
      jobId: processingJob.id,
      projectId: projectRecord.id,
      status: 'running',
      message: processingJob.message,
    });
  } catch (error: any) {
    return handleRouteError(reply, error, {
      statusCode: 400,
      message: 'Falha ao iniciar geração de storyboard.',
    });
  }
});

app.post('/storyboard/regenerate-batch/start', async (request: any, reply: any) => {
  try {
    await request.jwtVerify();

    const payload = regenerateBatchSchema.parse(request.body);
    if (payload.projectId) {
      const projectResult = await getProjectForUser(payload.projectId, request.user);
      if (!projectResult.ok) {
        return sendError(reply, projectResult.code, projectResult.error);
      }
    }

    const userResult = await getUserForGemini(request.user.id);
    if (!userResult.ok) {
      return sendError(reply, userResult.code, userResult.error);
    }

    const processingJob = await createProcessingJob({
      userId: request.user.id,
      projectId: payload.projectId,
      type: ProcessingJobType.BATCH_PROCESSING,
      message: 'Job de processamento em lote enfileirado.',
      payload,
    });

    return reply.send({
      jobId: processingJob.id,
      projectId: payload.projectId || null,
      status: 'running',
      message: processingJob.message,
    });
  } catch (error: any) {
    return handleRouteError(reply, error, {
      statusCode: 400,
      message: 'Falha ao iniciar processamento em lote.',
    });
  }
});

async function streamJobEvents(
  request: any,
  reply: any,
  scope: 'storyboard' | 'video'
) {
  await request.jwtVerify();
  const { jobId } = jobIdParamSchema.parse(request.params);
  const job = await prisma.processingJob.findUnique({ where: { id: jobId } });

  if (!job) {
    return sendError(reply, 404, 'Job não encontrado.');
  }

  const allowedTypes = scope === 'video' ? VIDEO_JOB_TYPES : STORYBOARD_JOB_TYPES;
  if (!allowedTypes.has(job.type)) {
    return sendError(reply, 404, 'Job não encontrado.');
  }

  if (!canAccessJob(request.user, job)) {
    return sendError(reply, 403, 'Acesso negado ao job.');
  }

  reply.hijack();
  const raw = reply.raw;
  raw.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });

  let lastSignature = '';

  const emitFromCurrentState = async () => {
    const current = await prisma.processingJob.findUnique({ where: { id: jobId } });
    if (!current) {
      writeSseEvent(raw, 'failed', {
        message: 'Job não encontrado.',
        error: 'Job não encontrado.',
        status: 'failed',
      });
      raw.end();
      return true;
    }

    if (!canAccessJob(request.user, current)) {
      writeSseEvent(raw, 'failed', {
        message: 'Acesso negado ao job.',
        error: 'Acesso negado ao job.',
        status: 'failed',
      });
      raw.end();
      return true;
    }

    const publicJob = toPublicJobPayload(current as any);
    const signature = [
      current.status,
      current.progress,
      publicJob.message,
      publicJob.error,
      String(current.updatedAt?.getTime?.() || ''),
    ].join('|');

    if (signature === lastSignature) return false;
    lastSignature = signature;

    if (current.status === ProcessingJobStatus.FAILED) {
      writeSseEvent(raw, 'failed', {
        jobId: current.id,
        projectId: publicJob.projectId,
        status: 'failed',
        progress: current.progress,
        message: publicJob.message,
        error: publicJob.error || 'Falha no job.',
        updatedAt: current.updatedAt,
        type: current.type,
      });
      raw.end();
      return true;
    }

    if (current.status === ProcessingJobStatus.COMPLETED) {
      writeSseEvent(raw, 'completed', {
        jobId: current.id,
        projectId: publicJob.projectId,
        status: 'completed',
        progress: current.progress,
        message: publicJob.message,
        updatedAt: current.updatedAt,
        type: current.type,
        sceneCount: Array.isArray((publicJob.result as any)?.scenes)
          ? ((publicJob.result as any).scenes as unknown[]).length
          : undefined,
      });
      raw.end();
      return true;
    }

    writeSseEvent(raw, 'progress', {
      jobId: current.id,
      projectId: publicJob.projectId,
      status: 'running',
      progress: current.progress,
      message: publicJob.message,
      updatedAt: current.updatedAt,
      type: current.type,
    });

    return false;
  };

  const finishedAtStart = await emitFromCurrentState();
  if (finishedAtStart) return;

  const heartbeat = setInterval(() => {
    try {
      raw.write(': ping\n\n');
    } catch {
      // No-op
    }
  }, 15000);

  const poll = setInterval(() => {
    void emitFromCurrentState().catch(() => {
      clearInterval(heartbeat);
      clearInterval(poll);
      try {
        raw.end();
      } catch {
        // No-op
      }
    });
  }, 1000);

  request.raw.on('close', () => {
    clearInterval(heartbeat);
    clearInterval(poll);
  });
}

app.get('/storyboard/jobs/:jobId/events', async (request: any, reply: any) => {
  try {
    return await streamJobEvents(request, reply, 'storyboard');
  } catch (error: any) {
    if (!reply.sent) {
      return handleRouteError(reply, error, { statusCode: 401, message: 'Unauthorized' });
    }
  }
});

app.get('/storyboard/jobs/:jobId/result', async (request: any, reply: any) => {
  try {
    await request.jwtVerify();
    const { jobId } = jobIdParamSchema.parse(request.params);

    const job = await prisma.processingJob.findUnique({ where: { id: jobId } });
    if (!job || !STORYBOARD_JOB_TYPES.has(job.type)) {
      return sendError(reply, 404, 'Job não encontrado.');
    }

    if (!canAccessJob(request.user, job)) {
      return sendError(reply, 403, 'Acesso negado ao job.');
    }

    const mapped = mapStoryboardResultResponse(job as any);
    return sendPayload(reply, mapped.payload, mapped.code);
  } catch (error: any) {
    return handleRouteError(reply, error, { statusCode: 401, message: 'Unauthorized' });
  }
});

/* =========================
   VIDEO ROUTES (SERVER-SIDE)
========================= */
app.post('/video/render/start', async (request: any, reply: any) => {
  try {
    await request.jwtVerify();
    const payload = videoRenderStartSchema.parse(request.body || {});
    const outputMode =
      payload.outputMode === 'clips_only' || payload.outputMode === 'video_and_clips'
        ? payload.outputMode
        : 'video_only';
    const pipeline =
      outputMode === 'clips_only' || outputMode === 'video_and_clips'
        ? 'clips'
        : payload.pipeline === 'clips'
          ? 'clips'
          : 'legacy';
    const normalizeClipMotionEffect = (
      value: unknown
    ): SceneMotionEffect => (value === 'ken_burns_classic' ? 'ken_burns_classic' : 'none');
    const normalizeLegacyMotionEffect = (value: unknown): SceneMotionEffect =>
      normalizeSceneMotionEffect(value, DEFAULT_MOTION_EFFECT);
    const normalizeVideoMotionEffect = (value: unknown): SceneMotionEffect =>
      pipeline === 'clips' ? normalizeClipMotionEffect(value) : normalizeLegacyMotionEffect(value);
    let persistedProjectScenes: Array<{
      sceneNumber: number;
      durationSeconds: number;
      imageUrl: string;
      motionEffect?: SceneMotionEffect;
    }> = [];

    if (payload.projectId) {
      const projectResult = await getProjectForUser(payload.projectId, request.user);
      if (!projectResult.ok) {
        return sendError(reply, projectResult.code, projectResult.error);
      }

      const rawPersistedScenes = Array.isArray((projectResult.project.resultJson as any)?.scenes)
        ? ((projectResult.project.resultJson as any).scenes as Array<Record<string, unknown>>)
        : [];
      persistedProjectScenes = rawPersistedScenes
        .map((scene) => {
          const sceneNumber = Number(scene.sceneNumber);
          const durationSeconds = Number(scene.durationSeconds);
          const imageUrl = typeof scene.imageUrl === 'string' ? scene.imageUrl.trim() : '';
          if (
            !Number.isInteger(sceneNumber) ||
            sceneNumber < 1 ||
            !Number.isFinite(durationSeconds) ||
            durationSeconds < 0.1 ||
            durationSeconds > 300 ||
            !imageUrl
          ) {
            return null;
          }

          return {
            sceneNumber,
            durationSeconds,
            imageUrl,
            motionEffect: normalizeVideoMotionEffect(scene.motionEffect),
          };
        })
        .filter((scene): scene is NonNullable<typeof scene> => scene != null)
        .sort((a, b) => a.sceneNumber - b.sceneNumber);
    }

    const resolvedDefaultMotionEffect = normalizeVideoMotionEffect(payload.motionEffect);

    const payloadScenes = payload.scenes.map((scene) => ({
      ...scene,
      imageUrl: typeof scene.imageUrl === 'string' ? scene.imageUrl.trim() : '',
      motionEffect: normalizeVideoMotionEffect(scene.motionEffect || resolvedDefaultMotionEffect),
    }));

    if (!payload.projectId && payloadScenes.some((scene) => !scene.imageUrl)) {
      return sendError(
        reply,
        400,
        'As cenas do render precisam conter imageUrl quando projectId não for informado.'
      );
    }

    let baseScenes = payloadScenes;

    if (persistedProjectScenes.length > 0) {
      const payloadUniqueImages = new Set(payloadScenes.map((scene) => scene.imageUrl)).size;
      const persistedUniqueImages = new Set(
        persistedProjectScenes.map((scene) => scene.imageUrl)
      ).size;
      const payloadHasMissingImages = payloadScenes.some((scene) => !scene.imageUrl);
      const payloadAppearsTruncated =
        payloadScenes.length < persistedProjectScenes.length ||
        (payloadScenes.length > 1 && payloadUniqueImages <= 1 && persistedUniqueImages > 1);

      if (payloadAppearsTruncated || payloadHasMissingImages) {
        request.log.warn(
          {
            user_id: request.user.id,
            project_id: payload.projectId || null,
            payload_scene_count: payloadScenes.length,
            persisted_scene_count: persistedProjectScenes.length,
            payload_unique_images: payloadUniqueImages,
            persisted_unique_images: persistedUniqueImages,
            payload_has_missing_images: payloadHasMissingImages,
          },
          'video_render_payload_merge_with_project'
        );

        const payloadBySceneNumber = new Map(
          payloadScenes.map((scene) => [scene.sceneNumber, scene] as const)
        );

        baseScenes = persistedProjectScenes.map((persistedScene) => {
          const override = payloadBySceneNumber.get(persistedScene.sceneNumber);
          return {
            sceneNumber: persistedScene.sceneNumber,
            durationSeconds: override?.durationSeconds ?? persistedScene.durationSeconds,
            imageUrl: (override?.imageUrl || '').trim() || persistedScene.imageUrl,
            motionEffect:
              normalizeVideoMotionEffect(
                override?.motionEffect || persistedScene.motionEffect || resolvedDefaultMotionEffect
              ),
          };
        });
      }
    }

    const resolvedScenes = baseScenes.map((scene) => ({
      ...scene,
      imageUrl: typeof scene.imageUrl === 'string' ? scene.imageUrl.trim() : '',
      motionEffect: normalizeVideoMotionEffect(scene.motionEffect || resolvedDefaultMotionEffect),
    }));

    if (resolvedScenes.some((scene) => !scene.imageUrl)) {
      return sendError(
        reply,
        400,
        'Não foi possível resolver as imagens das cenas para renderização de vídeo.'
      );
    }

    const processingJob = await createProcessingJob({
      userId: request.user.id,
      projectId: payload.projectId,
      type: ProcessingJobType.VIDEO_RENDER,
      message: 'Renderização de vídeo enfileirada.',
      payload: {
        ...payload,
        pipeline,
        outputMode,
        fps: payload.fps,
        motionEffect: resolvedDefaultMotionEffect,
        scenes: resolvedScenes,
      },
    });

    return reply.send({
      jobId: processingJob.id,
      status: 'running',
      message: processingJob.message,
    });
  } catch (error: any) {
    return handleRouteError(reply, error, {
      statusCode: 400,
      message: 'Falha ao iniciar renderização de vídeo.',
    });
  }
});

app.get('/video/jobs/:jobId/events', async (request: any, reply: any) => {
  try {
    return await streamJobEvents(request, reply, 'video');
  } catch (error: any) {
    if (!reply.sent) {
      return handleRouteError(reply, error, { statusCode: 401, message: 'Unauthorized' });
    }
  }
});

app.get('/video/jobs/:jobId/result', async (request: any, reply: any) => {
  try {
    await request.jwtVerify();
    const { jobId } = jobIdParamSchema.parse(request.params);

    const job = await prisma.processingJob.findUnique({ where: { id: jobId } });
    if (!job || !VIDEO_JOB_TYPES.has(job.type)) {
      return sendError(reply, 404, 'Job não encontrado.');
    }

    if (!canAccessJob(request.user, job)) {
      return sendError(reply, 403, 'Acesso negado ao job.');
    }

    const publicJob = toPublicJobPayload(job as any);
    const updatedAtMs = new Date(publicJob.updatedAt).getTime();

    if (
      job.status === ProcessingJobStatus.QUEUED ||
      job.status === ProcessingJobStatus.PROCESSING
    ) {
      return sendAccepted(reply, {
        jobId: job.id,
        status: 'running',
        progress: publicJob.progress,
        message: publicJob.message,
        updatedAt: updatedAtMs,
      });
    }

    if (job.status === ProcessingJobStatus.FAILED) {
      return sendPayload(
        reply,
        {
          jobId: job.id,
          status: 'failed',
          message: publicJob.message,
          error: publicJob.error || 'Falha no job de vídeo.',
          updatedAt: updatedAtMs,
        },
        400
      );
    }

    const result = ((publicJob.result as any) || {}) as Record<string, unknown>;
    const outputMode =
      result.outputMode === 'clips_only' || result.outputMode === 'video_and_clips'
        ? String(result.outputMode)
        : 'video_only';
    const topLevelDownloadPath =
      typeof result.downloadPath === 'string' && result.downloadPath.length > 0
        ? result.downloadPath
        : undefined;
    const topLevelClipDownloadPath =
      typeof result.clipDownloadPath === 'string' && result.clipDownloadPath.length > 0
        ? result.clipDownloadPath
        : undefined;
    const outputsRaw =
      result.outputs && typeof result.outputs === 'object'
        ? (result.outputs as Record<string, unknown>)
        : {};
    const outputVideoRaw =
      outputsRaw.video && typeof outputsRaw.video === 'object'
        ? (outputsRaw.video as Record<string, unknown>)
        : {};
    const outputClipsRaw =
      outputsRaw.clips && typeof outputsRaw.clips === 'object'
        ? (outputsRaw.clips as Record<string, unknown>)
        : {};

    const resolvedVideoAvailable =
      typeof outputVideoRaw.available === 'boolean'
        ? outputVideoRaw.available
        : outputMode !== 'clips_only';
    const resolvedVideoDownloadPath =
      resolvedVideoAvailable &&
      typeof outputVideoRaw.downloadPath === 'string' &&
      outputVideoRaw.downloadPath.length > 0
        ? outputVideoRaw.downloadPath
        : resolvedVideoAvailable
          ? topLevelDownloadPath
          : undefined;
    const resolvedVideoFilename =
      typeof outputVideoRaw.filename === 'string' && outputVideoRaw.filename.length > 0
        ? outputVideoRaw.filename
        : typeof result.filename === 'string' && result.filename.length > 0
          ? result.filename
          : 'storyboard.mp4';
    const resolvedVideoMimeType =
      typeof outputVideoRaw.mimeType === 'string' && outputVideoRaw.mimeType.length > 0
        ? outputVideoRaw.mimeType
        : typeof result.mimeType === 'string' && result.mimeType.length > 0
          ? result.mimeType
          : 'video/mp4';

    const resolvedClipsAvailable =
      typeof outputClipsRaw.available === 'boolean'
        ? outputClipsRaw.available
        : Boolean(
            topLevelClipDownloadPath || (typeof result.compositionId === 'string' && result.compositionId)
          );
    const resolvedClipsDownloadPath =
      resolvedClipsAvailable &&
      typeof outputClipsRaw.downloadPath === 'string' &&
      outputClipsRaw.downloadPath.length > 0
        ? outputClipsRaw.downloadPath
        : resolvedClipsAvailable
          ? topLevelClipDownloadPath || `/video/jobs/${job.id}/clips/download`
          : undefined;
    const resolvedClipsFilename =
      typeof outputClipsRaw.filename === 'string' && outputClipsRaw.filename.length > 0
        ? outputClipsRaw.filename
        : 'storyboard_clips.zip';
    const resolvedClipCount = Math.max(
      0,
      Math.trunc(Number(outputClipsRaw.clipCount ?? result.clipCount ?? 0) || 0)
    );
    const resolvedReusedClipCount = Math.max(
      0,
      Math.trunc(Number(outputClipsRaw.reusedClipCount ?? result.reusedClipCount ?? 0) || 0)
    );

    const shouldIssueToken = Boolean(resolvedVideoDownloadPath || resolvedClipsDownloadPath);
    const downloadToken = shouldIssueToken
      ? app.jwt.sign(
          {
            id: request.user.id,
            role: request.user.role,
            scope: VIDEO_DOWNLOAD_TOKEN_SCOPE,
            jobId: job.id,
          },
          { expiresIn: jwtExpiresIn }
        )
      : undefined;
    const buildDownloadUrl = (path?: string) =>
      path && downloadToken
        ? `${path}${path.includes('?') ? '&' : '?'}token=${encodeURIComponent(downloadToken)}`
        : undefined;

    return reply.send({
      jobId: job.id,
      status: 'completed',
      message: publicJob.message,
      outputMode,
      filename: resolvedVideoFilename,
      mimeType: resolvedVideoMimeType,
      downloadPath: resolvedVideoDownloadPath,
      downloadToken,
      downloadUrl: buildDownloadUrl(resolvedVideoDownloadPath),
      outputs: {
        video: {
          available: Boolean(resolvedVideoDownloadPath),
          filename: resolvedVideoFilename,
          mimeType: resolvedVideoMimeType,
          downloadPath: resolvedVideoDownloadPath,
          downloadToken: resolvedVideoDownloadPath ? downloadToken : undefined,
          downloadUrl: buildDownloadUrl(resolvedVideoDownloadPath),
        },
        clips: {
          available: Boolean(resolvedClipsDownloadPath),
          filename: resolvedClipsFilename,
          count: resolvedClipCount,
          reusedClipCount: resolvedReusedClipCount,
          downloadPath: resolvedClipsDownloadPath,
          downloadToken: resolvedClipsDownloadPath ? downloadToken : undefined,
          downloadUrl: buildDownloadUrl(resolvedClipsDownloadPath),
        },
      },
      updatedAt: updatedAtMs,
    });
  } catch (error: any) {
    return handleRouteError(reply, error, { statusCode: 401, message: 'Unauthorized' });
  }
});

app.get('/video/jobs/:jobId/download', async (request: any, reply: any) => {
  try {
    const { jobId } = jobIdParamSchema.parse(request.params);

    const job = await prisma.processingJob.findUnique({ where: { id: jobId } });
    if (!job || !VIDEO_JOB_TYPES.has(job.type)) {
      return sendError(reply, 404, 'Job não encontrado.');
    }

    const auth = await resolveVideoDownloadUserId(request, jobId);
    if (!auth.ok) {
      return sendError(reply, auth.code, auth.error);
    }

    if (auth.userId !== job.userId) {
      return sendError(reply, 403, 'Acesso negado ao job.');
    }

    if (job.status !== ProcessingJobStatus.COMPLETED) {
      return sendError(reply, 409, 'O vídeo ainda não está pronto para download.');
    }

    const result = (job.resultJson || {}) as Record<string, unknown>;
    const outputAvailability = resolveVideoOutputAvailability(result);
    if (outputAvailability.video === false) {
      return sendError(reply, 409, 'Este job não expõe vídeo para download.');
    }
    const filePath = String(result.filePath || '');
    const filename = String(result.filename || 'storyboard.mp4');
    const mimeType = String(result.mimeType || 'video/mp4');

    if (!filePath || !fs.existsSync(filePath)) {
      return sendError(reply, 404, 'Arquivo de vídeo não encontrado.');
    }

    const fileStats = fs.statSync(filePath);
    reply.header('Content-Type', mimeType);
    reply.header('Content-Disposition', `attachment; filename="${filename}"`);
    reply.header('Content-Length', String(fileStats.size));
    reply.header('Access-Control-Expose-Headers', 'Content-Disposition, Content-Length, Content-Type');
    reply.header('Cache-Control', 'no-store');
    return reply.send(fs.createReadStream(filePath));
  } catch (error: any) {
    return handleRouteError(reply, error, {
      statusCode: 401,
      message: 'Unauthorized',
    });
  }
});

app.get('/video/jobs/:jobId/clips/download', async (request: any, reply: any) => {
  try {
    const { jobId } = jobIdParamSchema.parse(request.params);

    const job = await prisma.processingJob.findUnique({ where: { id: jobId } });
    if (!job || !VIDEO_JOB_TYPES.has(job.type)) {
      return sendError(reply, 404, 'Job não encontrado.');
    }

    const auth = await resolveVideoDownloadUserId(request, jobId);
    if (!auth.ok) {
      return sendError(reply, auth.code, auth.error);
    }

    if (auth.userId !== job.userId) {
      return sendError(reply, 403, 'Acesso negado ao job.');
    }

    if (job.status !== ProcessingJobStatus.COMPLETED) {
      return sendError(reply, 409, 'Os clipes ainda não estão prontos para download.');
    }

    const result = (job.resultJson || {}) as Record<string, unknown>;
    const outputAvailability = resolveVideoOutputAvailability(result);
    if (outputAvailability.clips === false) {
      return sendError(reply, 409, 'Este job não expõe clipes para download.');
    }
    const compositionId = typeof result.compositionId === 'string' ? result.compositionId : '';
    if (!compositionId) {
      return sendError(reply, 409, 'Este job não possui clipes disponíveis para download.');
    }

    const composition = await prisma.videoComposition.findUnique({
      where: { id: compositionId },
      include: {
        items: {
          orderBy: { orderIndex: 'asc' },
          include: {
            clipAsset: true,
          },
        },
      },
    });

    if (!composition || composition.userId !== job.userId) {
      return sendError(reply, 404, 'Composição de clipes não encontrada.');
    }

    const clipFiles = composition.items
      .map((item) => {
        const filePath =
          typeof item.clipAsset.filePath === 'string' ? item.clipAsset.filePath.trim() : '';
        if (!filePath || !fs.existsSync(filePath)) {
          return null;
        }
        return {
          filePath,
          filename: `scene-${String(item.orderIndex + 1).padStart(2, '0')}.mp4`,
        };
      })
      .filter((item): item is NonNullable<typeof item> => item != null);

    if (!clipFiles.length) {
      return sendError(reply, 404, 'Nenhum clipe encontrado para download.');
    }

    reply.hijack();
    reply.raw.writeHead(200, {
      'Content-Type': 'application/zip',
      'Content-Disposition': 'attachment; filename="storyboard_clips.zip"',
      'Access-Control-Expose-Headers': 'Content-Disposition, Content-Type',
      'Cache-Control': 'no-store',
    });

    const archive = archiver('zip', {
      zlib: { level: 6 },
    });

    archive.on('warning', (warning: any) => {
      request.log.warn(
        {
          job_id: job.id,
          warning: warning?.message || String(warning),
        },
        'video_clips_zip_warning'
      );
    });

    archive.on('error', (archiveError: any) => {
      request.log.error(
        {
          job_id: job.id,
          error: archiveError?.message || String(archiveError),
        },
        'video_clips_zip_failed'
      );
      try {
        reply.raw.destroy(archiveError);
      } catch {
        // No-op
      }
    });

    request.raw.on('aborted', () => {
      if (!archive.readableEnded) {
        void archive.abort();
      }
    });

    archive.pipe(reply.raw);
    for (const clipFile of clipFiles) {
      archive.file(clipFile.filePath, { name: clipFile.filename });
    }

    void archive.finalize();
    return;
  } catch (error: any) {
    return handleRouteError(reply, error, {
      statusCode: 401,
      message: 'Unauthorized',
    });
  }
});

async function ensureAdminAccess(request: any, reply: any) {
  await request.jwtVerify();
  if (request.user?.role !== 'ADMIN') {
    sendError(reply, 403, 'Acesso Negado');
    return false;
  }
  return true;
}

async function auditInfraRequest(request: any, action: string, target: string, result: 'success' | 'failed') {
  const userId = typeof request?.user?.id === 'string' ? request.user.id : '';
  if (!userId) return;
  await recordInfraAudit({
    userId,
    action,
    target,
    result,
    ip: typeof request?.ip === 'string' ? request.ip : null,
  }).catch(() => {});
}

/* =========================
   ADMIN ROUTES
========================= */
app.get('/admin/users', async (req: any, reply: any) => {
  try {
    await req.jwtVerify();

    if (req.user?.role !== 'ADMIN') {
      return sendError(reply, 403, 'Acesso Negado');
    }

    const parsedQuery = adminUsersQuerySchema.parse(req.query || {});
    const page = parsedQuery.page;
    const limit = Math.min(parsedQuery.limit, 80);
    const searchQuery = parsedQuery.q.trim();
    const where: Prisma.UserWhereInput = searchQuery
      ? {
          email: {
            contains: searchQuery,
            mode: 'insensitive',
          },
        }
      : {};

    const total = await prisma.user.count({ where });
    const totalPages = Math.max(1, Math.ceil(total / limit));
    const normalizedPage = Math.min(page, totalPages);
    const skip = (normalizedPage - 1) * limit;

    const users = await prisma.user.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      skip,
      take: limit,
      select: {
        id: true,
        email: true,
        plan: true,
        status: true,
        expiresAt: true,
        role: true,
        whatsapp: true,
        googleApiKey: true,
        togetherApiKey: true,
        openaiApiKey: true,
        createdAt: true,
      },
    });

    return reply.send({
      items: users.map((user) => ({
        id: user.id,
        email: user.email,
        plan: user.plan,
        status: user.status,
        expiresAt: user.expiresAt,
        role: user.role,
        whatsapp: user.whatsapp,
        createdAt: user.createdAt,
        hasGoogleApiKey: !!user.googleApiKey,
        hasTogetherApiKey: !!user.togetherApiKey,
        hasOpenAIApiKey: !!user.openaiApiKey,
      })),
      page: normalizedPage,
      limit,
      total,
      totalPages,
      q: searchQuery,
    });
  } catch (error: any) {
    return handleRouteError(reply, error, { statusCode: 401, message: 'Unauthorized' });
  }
});

app.post('/admin/users/:userId/password', async (req: any, reply: any) => {
  try {
    await req.jwtVerify();

    if (req.user?.role !== 'ADMIN') {
      return sendError(reply, 403, 'Acesso Negado');
    }

    const { userId } = adminUserIdParamSchema.parse(req.params);
    const { newPassword } = adminUpdatePasswordSchema.parse(req.body || {});

    const targetUser = await prisma.user.findUnique({
      where: { id: userId },
      select: { id: true },
    });

    if (!targetUser) {
      return sendError(reply, 404, 'Usuário não encontrado.');
    }

    const passwordHash = await bcrypt.hash(newPassword.trim(), 10);
    await prisma.user.update({
      where: { id: userId },
      data: { passwordHash },
    });

    return sendMessage(reply, 'Senha atualizada com sucesso.');
  } catch (error: any) {
    return handleRouteError(reply, error, {
      statusCode: 400,
      message: 'Falha ao atualizar senha.',
    });
  }
});

app.delete('/admin/users/:userId', async (req: any, reply: any) => {
  try {
    await req.jwtVerify();

    if (req.user?.role !== 'ADMIN') {
      return sendError(reply, 403, 'Acesso Negado');
    }

    const { userId } = adminUserIdParamSchema.parse(req.params);
    if (req.user?.id === userId) {
      return sendError(reply, 400, 'Você não pode excluir sua própria conta.');
    }

    const targetUser = await prisma.user.findUnique({
      where: { id: userId },
      select: { id: true },
    });

    if (!targetUser) {
      return sendError(reply, 404, 'Usuário não encontrado.');
    }

    await prisma.user.delete({
      where: { id: userId },
    });

    return sendMessage(reply, 'Usuário excluído com sucesso.');
  } catch (error: any) {
    return handleRouteError(reply, error, {
      statusCode: 400,
      message: 'Falha ao excluir usuário.',
    });
  }
});

app.post('/admin/change-plan', async (req: any, reply: any) => {
  try {
    await req.jwtVerify();

    if (req.user?.role !== 'ADMIN') {
      return sendError(reply, 403, 'Acesso Negado');
    }

    const { email, newPlan } = req.body || {};
    if (!email || !newPlan) {
      return sendError(reply, 400, 'email e newPlan obrigatórios');
    }

    if (newPlan === 'BAN_USER') {
      await prisma.user.update({
        where: { email },
        data: { status: Status.BANNED },
      });
      return sendMessage(reply, 'Usuário banido');
    }

    const plans: Record<string, number> = {
      MENSAL: 30,
      ANUAL: 365,
      PLAN_30_DAYS: 30,
      PLAN_3_MONTHS: 90,
      PLAN_6_MONTHS: 180,
      PLAN_1_YEAR: 365,
    };

    const days = plans[newPlan];
    if (!days) {
      return sendError(reply, 400, 'Plano inválido');
    }

    const expires = new Date();
    expires.setDate(expires.getDate() + days);

    await prisma.user.update({
      where: { email },
      data: {
        plan: newPlan,
        status: Status.ACTIVE,
        expiresAt: expires,
      } as any,
    });

    return sendMessage(reply, 'Plano atualizado');
  } catch (error: any) {
    return handleRouteError(reply, error, {
      statusCode: 400,
      message: 'Falha ao atualizar plano.',
    });
  }
});

app.get('/admin/infra/overview', async (request: any, reply: any) => {
  try {
    if (!(await ensureAdminAccess(request, reply))) return;
    const query = adminInfraOverviewQuerySchema.parse(request.query || {});
    const payload = await getInfraOverview(query.range);
    await auditInfraRequest(request, 'VIEW_INFRA_OVERVIEW', `range:${query.range}`, 'success');
    return sendPayload(reply, payload);
  } catch (error: any) {
    await auditInfraRequest(request, 'VIEW_INFRA_OVERVIEW', 'overview', 'failed');
    return handleRouteError(reply, error, { statusCode: 401, message: 'Unauthorized' });
  }
});

app.get('/admin/infra/storage', async (request: any, reply: any) => {
  try {
    if (!(await ensureAdminAccess(request, reply))) return;
    const query = adminInfraStorageQuerySchema.parse(request.query || {});
    const payload = await getInfraStorage(query.range);
    await auditInfraRequest(request, 'VIEW_INFRA_STORAGE', `range:${query.range}`, 'success');
    return sendPayload(reply, payload);
  } catch (error: any) {
    await auditInfraRequest(request, 'VIEW_INFRA_STORAGE', 'storage', 'failed');
    return handleRouteError(reply, error, { statusCode: 401, message: 'Unauthorized' });
  }
});

app.get('/admin/infra/alerts', async (request: any, reply: any) => {
  try {
    if (!(await ensureAdminAccess(request, reply))) return;
    const query = adminInfraAlertsQuerySchema.parse(request.query || {});
    const payload = await listInfraAlerts({
      status: query.status,
      severity: query.severity,
      page: query.page,
      limit: query.limit,
    });
    await auditInfraRequest(
      request,
      'VIEW_INFRA_ALERTS',
      `status:${query.status || 'all'}|severity:${query.severity || 'all'}`,
      'success'
    );
    return sendPayload(reply, payload);
  } catch (error: any) {
    await auditInfraRequest(request, 'VIEW_INFRA_ALERTS', 'alerts', 'failed');
    return handleRouteError(reply, error, { statusCode: 401, message: 'Unauthorized' });
  }
});

app.post('/admin/infra/alerts/:alertId/ack', async (request: any, reply: any) => {
  try {
    if (!(await ensureAdminAccess(request, reply))) return;
    const { alertId } = adminInfraAlertParamSchema.parse(request.params || {});
    const payload = await acknowledgeInfraAlert(alertId, request.user.id);
    await auditInfraRequest(request, 'INFRA_ALERT_ACK', alertId, 'success');
    return sendPayload(reply, payload);
  } catch (error: any) {
    const message = String(error?.message || '');
    if (/n[aã]o encontrado/i.test(message)) {
      return sendError(reply, 404, message);
    }
    await auditInfraRequest(request, 'INFRA_ALERT_ACK', 'unknown', 'failed');
    return handleRouteError(reply, error, { statusCode: 400, message: 'Falha ao reconhecer alerta.' });
  }
});

app.post('/admin/infra/alerts/:alertId/silence', async (request: any, reply: any) => {
  try {
    if (!(await ensureAdminAccess(request, reply))) return;
    const { alertId } = adminInfraAlertParamSchema.parse(request.params || {});
    const { minutes } = adminInfraSilenceBodySchema.parse(request.body || {});
    const payload = await silenceInfraAlert(alertId, minutes, request.user.id);
    await auditInfraRequest(request, 'INFRA_ALERT_SILENCE', `${alertId}:${minutes}`, 'success');
    return sendPayload(reply, payload);
  } catch (error: any) {
    const message = String(error?.message || '');
    if (/n[aã]o encontrado/i.test(message)) {
      return sendError(reply, 404, message);
    }
    await auditInfraRequest(request, 'INFRA_ALERT_SILENCE', 'unknown', 'failed');
    return handleRouteError(reply, error, { statusCode: 400, message: 'Falha ao silenciar alerta.' });
  }
});

app.get('/admin/infra/ops', async (request: any, reply: any) => {
  try {
    if (!(await ensureAdminAccess(request, reply))) return;
    adminInfraOpsQuerySchema.parse(request.query || {});
    const payload = await getInfraOps();
    await auditInfraRequest(request, 'VIEW_INFRA_OPS', 'ops', 'success');
    return sendPayload(reply, payload);
  } catch (error: any) {
    await auditInfraRequest(request, 'VIEW_INFRA_OPS', 'ops', 'failed');
    return handleRouteError(reply, error, { statusCode: 401, message: 'Unauthorized' });
  }
});

app.get('/admin/infra/jobs', async (request: any, reply: any) => {
  try {
    if (!(await ensureAdminAccess(request, reply))) return;
    const query = adminInfraJobsQuerySchema.parse(request.query || {});
    const payload = await getInfraJobs(query.range);
    await auditInfraRequest(request, 'VIEW_INFRA_JOBS', `range:${query.range}`, 'success');
    return sendPayload(reply, payload);
  } catch (error: any) {
    await auditInfraRequest(request, 'VIEW_INFRA_JOBS', 'jobs', 'failed');
    return handleRouteError(reply, error, { statusCode: 401, message: 'Unauthorized' });
  }
});

app.get('/admin/infra/audit', async (request: any, reply: any) => {
  try {
    if (!(await ensureAdminAccess(request, reply))) return;
    const query = adminInfraAuditQuerySchema.parse(request.query || {});
    const payload = await listInfraAudit({
      range: query.range,
      page: query.page,
      limit: query.limit,
      userEmail: query.userEmail,
      action: query.action,
    });
    await auditInfraRequest(request, 'VIEW_INFRA_AUDIT', `range:${query.range}`, 'success');
    return sendPayload(reply, payload);
  } catch (error: any) {
    await auditInfraRequest(request, 'VIEW_INFRA_AUDIT', 'audit', 'failed');
    return handleRouteError(reply, error, { statusCode: 401, message: 'Unauthorized' });
  }
});

async function failOrphanedInlineJobsOnStartup() {
  if (getQueueMode() !== 'inline') return;

  const now = new Date();
  const interruptedMessage = 'Job interrompido após reinício do servidor.';
  const result = await prisma.processingJob.updateMany({
    where: {
      status: {
        in: [ProcessingJobStatus.QUEUED, ProcessingJobStatus.PROCESSING],
      },
    },
    data: {
      status: ProcessingJobStatus.FAILED,
      message: interruptedMessage,
      error: interruptedMessage,
      completedAt: now,
    },
  });

  if (result.count > 0) {
    app.log.warn(
      { recovered_jobs: result.count, queue_mode: 'inline' },
      'Jobs órfãos marcados como failed após restart.'
    );
  }
}

/* =========================
   START + SHUTDOWN
========================= */
const start = async () => {
  try {
    await failOrphanedInlineJobsOnStartup();

    if (getQueueMode() === 'inline') {
      registerInlineProcessor(processJobById);
      app.log.warn('Queue mode inline ativo: jobs pesados rodando no processo da API.');
    } else {
      app.log.info('Queue mode bullmq ativo: inicie o worker separado com npm run worker.');
    }

    await app.listen({ port: serverPort, host: '0.0.0.0' });
    app.log.info(`Server running on port ${serverPort}`);
  } catch (err) {
    app.log.error(err);
    process.exit(1);
  }
};

async function gracefulShutdown() {
  await closeQueueResources().catch(() => {});
  await prisma.$disconnect().catch(() => {});
  process.exit(0);
}

process.on('SIGINT', gracefulShutdown);
process.on('SIGTERM', gracefulShutdown);

start();
