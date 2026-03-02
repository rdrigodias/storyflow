import {
  ProcessingJobStatus,
  ProcessingJobType,
  ProjectStatus,
  Status,
  type ProcessingJob,
} from '@prisma/client';
import { prisma } from '../lib/prisma';
import { logger } from '../lib/logger';
import {
  generateStoryboard as generateStoryboardWithGemini,
  regenerateSceneImage as regenerateSceneImageWithGemini,
  type Scene as StoryboardScene,
  type ImageGenerationMode,
} from './storyboardService';
import { readApiKeyFromStorage } from './encryptionService';
import {
  decrementJobsInFlight,
  incrementJobsInFlight,
  recordProcessingJobFailure,
  recordProcessingJobStatus,
  recordStoryboardGenerationDuration,
  recordUserUsage,
} from './metricsService';
import { updateProjectWithVersion } from './projectVersionService';
import { toPrismaJson } from './jsonService';
import { renderVideoOnServer } from './videoRenderService';
import { renderVideoFromSceneClips } from './videoClipPipelineService';
import type { SceneMotionEffect } from './motionEffect';
import { buildUserGenerationCapabilities } from './userApiKeysService';

interface StoryboardPayload {
  characterReferences: Array<{
    name: string;
    base64Image: string;
    mimeType: string;
    characteristic?: string;
    context?: string;
  }>;
  allCharactersInfo: Array<{
    name: string;
    characteristic?: string;
    context?: string;
  }>;
  scriptOrSrtContent: string;
  isSrt: boolean;
  imageStyle: string;
  restrictionPrompt: string;
  delayBetweenScenes: number;
  pacing: number;
  imageGenerationMode?: ImageGenerationMode;
  generationMode?: 'standard' | 'no_google';
}

interface BatchPayload {
  projectId?: string;
  scenes: Array<{
    sceneNumber: number;
    visualDescription: string;
  }>;
  characterReferences: StoryboardPayload['characterReferences'];
  allCharactersInfo: StoryboardPayload['allCharactersInfo'];
  imageStyle: string;
  restrictionPrompt: string;
  imageGenerationMode?: ImageGenerationMode;
  generationMode?: 'standard' | 'no_google';
}

interface VideoPayload {
  projectId?: string;
  pipeline?: 'legacy' | 'clips';
  fps?: 25;
  resolution: '720p' | '1080p';
  outputMode?: 'video_only' | 'clips_only' | 'video_and_clips';
  motionEffect?: SceneMotionEffect | 'none' | 'ken_burns_classic';
  audioDataUrl?: string | null;
  scenes: Array<{
    sceneNumber: number;
    durationSeconds: number;
    imageUrl: string;
    motionEffect?: SceneMotionEffect | 'none' | 'ken_burns_classic';
  }>;
}

type ClipPipelineMotionEffect = 'none' | 'ken_burns_classic';
type VideoOutputMode = 'video_only' | 'clips_only' | 'video_and_clips';

function normalizeClipPipelineMotionEffect(value: unknown): ClipPipelineMotionEffect {
  return value === 'ken_burns_classic' ? 'ken_burns_classic' : 'none';
}

function normalizeVideoOutputMode(value: unknown): VideoOutputMode {
  if (value === 'clips_only') return 'clips_only';
  if (value === 'video_and_clips') return 'video_and_clips';
  return 'video_only';
}

function toExternalJobStatus(status: ProcessingJobStatus): 'running' | 'completed' | 'failed' {
  if (status === ProcessingJobStatus.COMPLETED) return 'completed';
  if (status === ProcessingJobStatus.FAILED) return 'failed';
  return 'running';
}

function classifyErrorType(error: unknown) {
  const message = String((error as any)?.message || '').toLowerCase();
  if (message.includes('api key') || message.includes('token')) return 'auth';
  if (message.includes('quota') || message.includes('billing')) return 'quota';
  if (message.includes('timeout')) return 'timeout';
  if (message.includes('ffmpeg')) return 'render';
  return 'unknown';
}

function buildMissingGenerationCapabilitiesMessage(capabilities: {
  canGenerateText: boolean;
  canGenerateImagesNoRefs: boolean;
}) {
  const missing: string[] = [];

  if (!capabilities.canGenerateText) {
    missing.push('geração de texto (configure Google AI Studio ou OpenAI API Key)');
  }
  if (!capabilities.canGenerateImagesNoRefs) {
    missing.push('geração de imagens sem referência (configure Google AI Studio ou Together API Key)');
  }

  return `Geração indisponível: faltam capacidades obrigatórias: ${missing.join(' e ')}.`;
}

async function getUserProviderKeys(userId: string) {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      id: true,
      status: true,
      googleApiKey: true,
      togetherApiKey: true,
      openaiApiKey: true,
      openaiModel: true,
    },
  });

  if (!user) {
    throw new Error('Usuário não encontrado.');
  }

  if (user.status === Status.BANNED || user.status === Status.EXPIRED) {
    throw new Error('Conta sem permissão para gerar conteúdo.');
  }

  const storedGoogleApiKey = readApiKeyFromStorage(user.googleApiKey);
  const storedTogetherApiKey = readApiKeyFromStorage(user.togetherApiKey);
  const storedOpenAIApiKey = readApiKeyFromStorage(user.openaiApiKey);
  const capabilities = buildUserGenerationCapabilities({
    hasGoogleApiKey: !!storedGoogleApiKey,
    hasTogetherApiKey: !!storedTogetherApiKey,
    hasOpenAIApiKey: !!storedOpenAIApiKey,
  });
  if (!capabilities.canGenerateText || !capabilities.canGenerateImagesNoRefs) {
    throw new Error(buildMissingGenerationCapabilitiesMessage(capabilities));
  }

  const openAITextModel =
    String(user.openaiModel || process.env.OPENAI_TEXT_MODEL || 'gpt-4o-mini').trim() ||
    'gpt-4o-mini';
  return {
    googleApiKey: storedGoogleApiKey,
    togetherApiKey: storedTogetherApiKey,
    openAIApiKey: storedOpenAIApiKey,
    openAITextModel,
    capabilities,
  };
}

async function updateJobProgress(jobId: string, progress: number, message: string) {
  await prisma.processingJob.update({
    where: { id: jobId },
    data: {
      progress: Math.max(0, Math.min(100, Math.round(progress))),
      message,
      updatedAt: new Date(),
    },
  });
}

async function completeJob(
  job: ProcessingJob,
  payload: Record<string, unknown>
) {
  await prisma.processingJob.update({
    where: { id: job.id },
    data: {
      status: ProcessingJobStatus.COMPLETED,
      progress: 100,
      resultJson: toPrismaJson(payload),
      error: null,
      completedAt: new Date(),
      updatedAt: new Date(),
    },
  });

  recordProcessingJobStatus(job.type, 'completed');
  logger.info(
    {
      job_id: job.id,
      user_id: job.userId,
      job_type: job.type,
      status: 'completed',
    },
    'job_completed'
  );
}

async function failJob(job: ProcessingJob, error: unknown) {
  const message = (error as any)?.message || 'Falha ao processar job.';

  await prisma.processingJob.update({
    where: { id: job.id },
    data: {
      status: ProcessingJobStatus.FAILED,
      message,
      error: message,
      completedAt: new Date(),
      updatedAt: new Date(),
    },
  });

  recordProcessingJobStatus(job.type, 'failed');
  recordProcessingJobFailure(job.type, classifyErrorType(error));
  logger.error(
    {
      job_id: job.id,
      user_id: job.userId,
      job_type: job.type,
      status: 'failed',
      error: message,
    },
    'job_failed'
  );
}

async function processStoryboardGenerationJob(job: ProcessingJob) {
  const startedAt = Date.now();
  const payload = ((job.payloadJson || {}) as unknown) as StoryboardPayload;
  const providerKeys = await getUserProviderKeys(job.userId);
  const generationMode =
    payload.generationMode === 'no_google' || !providerKeys.googleApiKey
      ? 'no_google'
      : 'standard';

  let progress = 15;
  await updateJobProgress(job.id, progress, 'Preparando geração do storyboard...');

  try {
    const scenes = await generateStoryboardWithGemini({
      ...payload,
      apiKey: providerKeys.googleApiKey || '',
      generationMode,
      togetherApiKey: providerKeys.togetherApiKey,
      openAIApiKey: providerKeys.openAIApiKey,
      openAITextModel: providerKeys.openAITextModel,
      onProgress: (message) => {
        progress = Math.min(95, progress + 3);
        void updateJobProgress(job.id, progress, message).catch(() => {});
      },
    });

    if (job.projectId) {
      await updateProjectWithVersion(
        job.projectId,
        {
          status: ProjectStatus.COMPLETED,
          resultJson: toPrismaJson({ scenes }),
          lastError: null,
        },
        job.userId
      );
    }

    await completeJob(job, {
      projectId: job.projectId,
      status: toExternalJobStatus(ProcessingJobStatus.COMPLETED),
      message: 'Storyboard completo!',
      scenes,
      updatedAt: Date.now(),
    });

    recordStoryboardGenerationDuration((Date.now() - startedAt) / 1000, 'completed');
  } catch (error) {
    if (job.projectId) {
      const errorMessage = (error as any)?.message || 'Falha no job de geração de storyboard.';
      await updateProjectWithVersion(
        job.projectId,
        {
          status: ProjectStatus.FAILED,
          lastError: errorMessage,
        },
        job.userId
      ).catch(() => {});
    }

    await failJob(job, error);
    recordStoryboardGenerationDuration((Date.now() - startedAt) / 1000, 'failed');
  }
}

async function processBatchJob(job: ProcessingJob) {
  const payload = ((job.payloadJson || {}) as unknown) as BatchPayload;
  const providerKeys = await getUserProviderKeys(job.userId);
  const generationMode =
    payload.generationMode === 'no_google' || !providerKeys.googleApiKey
      ? 'no_google'
      : 'standard';

  if (!Array.isArray(payload.scenes) || payload.scenes.length === 0) {
    throw new Error('Nenhuma cena foi informada para processamento em lote.');
  }

  const updates: Array<{
    sceneNumber: number;
    visualDescription: string;
    imageUrl: string;
  }> = [];

  for (let i = 0; i < payload.scenes.length; i += 1) {
    const scene = payload.scenes[i];
    const imageUrl = await regenerateSceneImageWithGemini({
      visualDescription: scene.visualDescription,
      characterReferences: payload.characterReferences || [],
      allCharactersInfo: payload.allCharactersInfo || [],
      imageStyle: payload.imageStyle,
      restrictionPrompt: payload.restrictionPrompt,
      apiKey: providerKeys.googleApiKey || '',
      imageGenerationMode: payload.imageGenerationMode || 'standard',
      generationMode,
      togetherApiKey: providerKeys.togetherApiKey,
      sceneNumber: scene.sceneNumber,
    });

    updates.push({
      sceneNumber: scene.sceneNumber,
      visualDescription: scene.visualDescription,
      imageUrl,
    });

    const progress = 10 + Math.round(((i + 1) / payload.scenes.length) * 85);
    await updateJobProgress(job.id, progress, `Regenerando cenas (${i + 1}/${payload.scenes.length})...`);
  }

  if (payload.projectId) {
    const project = await prisma.storyboardProject.findUnique({ where: { id: payload.projectId } });
    const currentScenes = Array.isArray((project?.resultJson as any)?.scenes)
      ? ((project?.resultJson as any).scenes as StoryboardScene[])
      : [];

    const mergedScenes = currentScenes.map((scene) => {
      const update = updates.find((item) => item.sceneNumber === scene.sceneNumber);
      if (!update) return scene;
      return {
        ...scene,
        visualDescription: update.visualDescription,
        imageUrl: update.imageUrl,
      };
    });

    await updateProjectWithVersion(
      payload.projectId,
      {
        resultJson: toPrismaJson({ scenes: mergedScenes }),
        lastError: null,
      },
      job.userId
    );
  }

  await completeJob(job, {
    projectId: payload.projectId || job.projectId,
    status: toExternalJobStatus(ProcessingJobStatus.COMPLETED),
    message: 'Processamento em lote concluído.',
    updates,
    updatedAt: Date.now(),
  });
}

async function processVideoRenderJob(job: ProcessingJob) {
  const payload = ((job.payloadJson || {}) as unknown) as VideoPayload;

  if (!Array.isArray(payload.scenes) || payload.scenes.length === 0) {
    throw new Error('Nenhuma cena disponível para renderização de vídeo.');
  }

  const pipeline = payload.pipeline === 'clips' ? 'clips' : 'legacy';
  const resolution = payload.resolution || '720p';
  const outputMode = normalizeVideoOutputMode(payload.outputMode);
  const onProgress = async (progress: number, message: string) => {
    await updateJobProgress(job.id, progress, message);
  };

  let render:
    | {
        filePath: string;
        filename: string;
        mimeType: string;
      }
    | {
        filePath: string;
        filename: string;
        mimeType: string;
        clipCount: number;
        reusedClipCount: number;
        compositionId: string;
      };
  let clipMetadata:
    | {
        clipCount: number;
        reusedClipCount: number;
        compositionId: string;
      }
    | null = null;

  if (pipeline === 'clips') {
    const defaultMotionEffect = normalizeClipPipelineMotionEffect(payload.motionEffect);
    const clipRender = await renderVideoFromSceneClips({
      jobId: job.id,
      userId: job.userId,
      projectId: payload.projectId || job.projectId || undefined,
      resolution,
      fps: payload.fps,
      motionEffect: defaultMotionEffect,
      audioDataUrl: payload.audioDataUrl || null,
      scenes: payload.scenes.map((scene) => ({
        sceneNumber: scene.sceneNumber,
        durationSeconds: scene.durationSeconds,
        imageUrl: scene.imageUrl,
        motionEffect: normalizeClipPipelineMotionEffect(scene.motionEffect ?? defaultMotionEffect),
      })),
      onProgress,
    });
    render = clipRender;
    clipMetadata = {
      clipCount: clipRender.clipCount,
      reusedClipCount: clipRender.reusedClipCount,
      compositionId: clipRender.compositionId,
    };
  } else {
    render = await renderVideoOnServer({
      jobId: job.id,
      scenes: payload.scenes,
      resolution,
      motionEffect: payload.motionEffect,
      audioDataUrl: payload.audioDataUrl || null,
      onProgress,
    });
  }

  const videoDownloadPath = `/video/jobs/${job.id}/download`;
  const clipsDownloadPath = clipMetadata ? `/video/jobs/${job.id}/clips/download` : undefined;
  const canExposeClips = Boolean(
    clipMetadata && (outputMode === 'clips_only' || outputMode === 'video_and_clips')
  );
  const canExposeVideo = outputMode !== 'clips_only';

  await completeJob(job, {
    status: toExternalJobStatus(ProcessingJobStatus.COMPLETED),
    message: 'Vídeo renderizado com sucesso.',
    filename: render.filename,
    mimeType: render.mimeType,
    filePath: render.filePath,
    pipeline,
    outputMode,
    ...(clipMetadata || {}),
    downloadPath: videoDownloadPath,
    clipDownloadPath: clipsDownloadPath,
    outputs: {
      video: {
        available: canExposeVideo,
        downloadPath: canExposeVideo ? videoDownloadPath : null,
        filename: canExposeVideo ? render.filename : null,
        mimeType: canExposeVideo ? render.mimeType : null,
      },
      clips: {
        available: canExposeClips,
        downloadPath: canExposeClips ? clipsDownloadPath : null,
        filename: canExposeClips ? 'storyboard_clips.zip' : null,
        clipCount: clipMetadata?.clipCount ?? 0,
        reusedClipCount: clipMetadata?.reusedClipCount ?? 0,
        compositionId: clipMetadata?.compositionId ?? null,
      },
    },
    updatedAt: Date.now(),
  });
}

export async function processJobById(jobId: string) {
  const job = await prisma.processingJob.findUnique({ where: { id: jobId } });
  if (!job) return;

  if (job.status === ProcessingJobStatus.COMPLETED || job.status === ProcessingJobStatus.FAILED) {
    return;
  }

  await prisma.processingJob.update({
    where: { id: job.id },
    data: {
      status: ProcessingJobStatus.PROCESSING,
      progress: Math.max(5, job.progress),
      startedAt: job.startedAt || new Date(),
      updatedAt: new Date(),
      message: job.message || 'Processando job...',
    },
  });

  recordProcessingJobStatus(job.type, 'processing');
  recordUserUsage(job.userId, job.type);
  incrementJobsInFlight(job.type);
  logger.info(
    {
      job_id: job.id,
      user_id: job.userId,
      job_type: job.type,
      status: 'processing',
    },
    'job_processing_started'
  );

  try {
    if (job.type === ProcessingJobType.STORYBOARD_GENERATION) {
      await processStoryboardGenerationJob(job);
    } else if (job.type === ProcessingJobType.BATCH_PROCESSING) {
      await processBatchJob(job);
    } else if (job.type === ProcessingJobType.VIDEO_RENDER) {
      await processVideoRenderJob(job);
    }
  } catch (error) {
    await failJob(job, error);
  } finally {
    decrementJobsInFlight(job.type);
    logger.info(
      {
        job_id: job.id,
        user_id: job.userId,
        job_type: job.type,
        status: 'processing_finished',
      },
      'job_processing_finished'
    );
  }
}

export function toPublicJobPayload(job: ProcessingJob & { resultJson: any }) {
  const result = (job.resultJson || {}) as Record<string, unknown>;
  return {
    jobId: job.id,
    projectId: (result.projectId as string) || job.projectId,
    status: toExternalJobStatus(job.status),
    progress: job.progress,
    message: job.message || (result.message as string) || '',
    error: job.error || (result.error as string) || null,
    result,
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
    type: job.type,
  };
}
