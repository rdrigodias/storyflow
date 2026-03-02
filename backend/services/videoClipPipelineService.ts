import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import ffmpegPath from 'ffmpeg-static';
import {
  ClipMotionEffect,
  VideoClipAssetStatus,
  VideoCompositionStatus,
} from '@prisma/client';
import { prisma } from '../lib/prisma';
import { logger } from '../lib/logger';

const CLIP_PIPELINE_VERSION = 'clips-v3';
const VIDEO_PRESET = 'superfast';
const CLIPS_ROOT_DIR = path.join(os.tmpdir(), 'storyflow-video-jobs');
const CLIPS_CACHE_DIR = path.join(CLIPS_ROOT_DIR, 'clips-cache');
const CLIP_EXPR_PRECISION = 8;
const CLIP_KEN_BURNS_START_ZOOM = 1.02;
const CLIP_KEN_BURNS_BASE_ZOOM_DELTA = 0.08;
const CLIP_KEN_BURNS_MAX_ZOOM_DELTA = 0.14;
const CLIP_KEN_BURNS_BASE_PAN_AMPLITUDE_X = 0.004;
const CLIP_KEN_BURNS_BASE_PAN_AMPLITUDE_Y = 0.003;
const CLIP_KEN_BURNS_MAX_PAN_AMPLITUDE_X = 0.028;
const CLIP_KEN_BURNS_MAX_PAN_AMPLITUDE_Y = 0.02;
const CLIP_KEN_BURNS_MIN_PAN_STEP_PX = 0.24;

interface SceneClipInput {
  sceneNumber: number;
  durationSeconds: number;
  imageUrl: string;
  motionEffect?: ClipMotionEffect | null;
}

interface RenderVideoFromSceneClipsArgs {
  jobId: string;
  userId: string;
  projectId?: string | null;
  resolution: '720p' | '1080p';
  fps?: number;
  motionEffect?: ClipMotionEffect | null;
  scenes: SceneClipInput[];
  audioDataUrl?: string | null;
  onProgress?: (progress: number, message: string) => Promise<void> | void;
}

interface RenderVideoFromSceneClipsResult {
  filePath: string;
  filename: string;
  mimeType: string;
  clipCount: number;
  reusedClipCount: number;
  compositionId: string;
}

interface ParsedDataUrl {
  mimeType: string;
  data: Buffer;
}

interface ScenePreparedImage {
  imageBuffer: Buffer;
  mimeType: string;
  imageHash: string;
}

function normalizeClipMotionEffect(value: unknown): ClipMotionEffect {
  return value === ClipMotionEffect.ken_burns_classic
    ? ClipMotionEffect.ken_burns_classic
    : ClipMotionEffect.none;
}

function normalizeFps(_value: unknown) {
  return 25;
}

function clamp(value: number, min: number, max: number) {
  return Math.max(min, Math.min(max, value));
}

function toExprNumber(value: number) {
  if (!Number.isFinite(value)) return '0';
  return value.toFixed(CLIP_EXPR_PRECISION);
}

function buildAdaptiveClipKenBurnsProfile(args: {
  frameCount: number;
  coverWidth: number;
  coverHeight: number;
}) {
  const frameCountMinusOne = Math.max(1, args.frameCount - 1);
  const zoomDeltaBoost = Math.max(0, frameCountMinusOne - 60) * 0.0002;
  const zoomDelta = clamp(
    CLIP_KEN_BURNS_BASE_ZOOM_DELTA + zoomDeltaBoost,
    CLIP_KEN_BURNS_BASE_ZOOM_DELTA,
    CLIP_KEN_BURNS_MAX_ZOOM_DELTA
  );
  const startZoom = CLIP_KEN_BURNS_START_ZOOM;
  const endZoom = startZoom + zoomDelta;

  // Increase pan in long scenes to avoid long runs of near-identical frames.
  const panScale = clamp(frameCountMinusOne / 80, 1, 5);
  let panAmplitudeX = CLIP_KEN_BURNS_BASE_PAN_AMPLITUDE_X * panScale;
  let panAmplitudeY = CLIP_KEN_BURNS_BASE_PAN_AMPLITUDE_Y * panScale;

  const startViewportWidth = args.coverWidth / startZoom;
  const endViewportWidth = args.coverWidth / endZoom;
  const startViewportHeight = args.coverHeight / startZoom;
  const endViewportHeight = args.coverHeight / endZoom;
  const zoomPanTermX = (startViewportWidth - endViewportWidth) / 2;
  const zoomPanTermY = (startViewportHeight - endViewportHeight) / 2;

  const targetTotalPanX = Math.max(
    zoomPanTermX,
    Math.min(130, CLIP_KEN_BURNS_MIN_PAN_STEP_PX * frameCountMinusOne)
  );
  const targetTotalPanY = Math.max(zoomPanTermY, Math.min(90, targetTotalPanX * 0.38));
  const requiredPanAmplitudeX = Math.max(0, (targetTotalPanX - zoomPanTermX) / (2 * args.coverWidth));
  const requiredPanAmplitudeY = Math.max(0, (targetTotalPanY - zoomPanTermY) / (2 * args.coverHeight));

  panAmplitudeX = clamp(
    Math.max(panAmplitudeX, requiredPanAmplitudeX),
    CLIP_KEN_BURNS_BASE_PAN_AMPLITUDE_X,
    CLIP_KEN_BURNS_MAX_PAN_AMPLITUDE_X
  );
  panAmplitudeY = clamp(
    Math.max(panAmplitudeY, requiredPanAmplitudeY),
    CLIP_KEN_BURNS_BASE_PAN_AMPLITUDE_Y,
    CLIP_KEN_BURNS_MAX_PAN_AMPLITUDE_Y
  );

  return {
    startZoom,
    endZoom,
    panAmplitudeX,
    panAmplitudeY,
  };
}

function extensionFromMimeType(mimeType: string) {
  if (mimeType.includes('png')) return 'png';
  if (mimeType.includes('jpeg') || mimeType.includes('jpg')) return 'jpg';
  if (mimeType.includes('webp')) return 'webp';
  if (mimeType.includes('mp3')) return 'mp3';
  if (mimeType.includes('wav')) return 'wav';
  if (mimeType.includes('ogg')) return 'ogg';
  if (mimeType.includes('m4a')) return 'm4a';
  if (mimeType.includes('aac')) return 'aac';
  return 'bin';
}

function parseDataUrl(dataUrl: string): ParsedDataUrl {
  const match = dataUrl.match(/^data:(?<mime>[^;]+);base64,(?<content>.+)$/);
  if (!match?.groups?.mime || !match.groups.content) {
    throw new Error('Formato inválido de data URL.');
  }

  return {
    mimeType: match.groups.mime,
    data: Buffer.from(match.groups.content, 'base64'),
  };
}

async function resolveImageToBuffer(imageUrl: string): Promise<ScenePreparedImage> {
  if (imageUrl.startsWith('data:')) {
    const parsed = parseDataUrl(imageUrl);
    return {
      imageBuffer: parsed.data,
      mimeType: parsed.mimeType,
      imageHash: createHash('sha256').update(parsed.data).digest('hex'),
    };
  }

  const response = await fetch(imageUrl);
  if (!response.ok) {
    throw new Error(`Falha ao baixar imagem da cena (${response.status}).`);
  }

  const arrayBuffer = await response.arrayBuffer();
  const imageBuffer = Buffer.from(arrayBuffer);
  const mimeType = response.headers.get('content-type') || 'image/png';
  return {
    imageBuffer,
    mimeType,
    imageHash: createHash('sha256').update(imageBuffer).digest('hex'),
  };
}

function buildClipFingerprint(input: {
  userId: string;
  sceneNumber: number;
  imageHash: string;
  durationSeconds: number;
  fps: number;
  resolution: '720p' | '1080p';
  motionEffect: ClipMotionEffect;
}) {
  const payload = [
    CLIP_PIPELINE_VERSION,
    input.userId,
    input.sceneNumber,
    input.imageHash,
    input.durationSeconds.toFixed(6),
    input.fps,
    input.resolution,
    input.motionEffect,
  ].join('|');
  return createHash('sha256').update(payload).digest('hex');
}

function ffmpegTimeToSeconds(rawTime: string) {
  const match = rawTime.match(/^(\d{2}):(\d{2}):(\d{2}(?:\.\d+)?)$/);
  if (!match) return null;

  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  const seconds = Number(match[3]);
  if (![hours, minutes, seconds].every((value) => Number.isFinite(value))) {
    return null;
  }

  return hours * 3600 + minutes * 60 + seconds;
}

async function pathExists(filePath: string) {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function emitProgress(
  onProgress: RenderVideoFromSceneClipsArgs['onProgress'],
  progress: number,
  message: string
) {
  if (!onProgress) return;
  await onProgress(progress, message);
}

function getOutputDimensions(resolution: '720p' | '1080p') {
  if (resolution === '1080p') {
    return { width: 1920, height: 1080 };
  }
  return { width: 1280, height: 720 };
}

function estimateTimelineDurationSeconds(
  scenes: Array<{ durationSeconds: number }>,
  fps: number
) {
  const total = scenes.reduce((sum, scene) => {
    const frameCount = Math.max(2, Math.round(scene.durationSeconds * fps));
    return sum + frameCount / fps;
  }, 0);
  return Number(total.toFixed(6));
}

async function runFfmpeg(args: string[], context: string) {
  if (!ffmpegPath) {
    throw new Error('FFmpeg indisponível no servidor.');
  }
  const ffmpegBinaryPath = ffmpegPath;

  await new Promise<void>((resolve, reject) => {
    const child = spawn(ffmpegBinaryPath, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stderr = '';
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString();
    });

    child.on('error', (error: Error) => {
      reject(error);
    });

    child.on('close', (code: number | null) => {
      if (code === 0) {
        resolve();
        return;
      }
      reject(
        new Error(
          `FFmpeg (${context}) finalizou com código ${String(code)}. ${stderr}`
        )
      );
    });
  });
}

async function probeDurationSeconds(filePath: string) {
  if (!ffmpegPath) return null;
  const ffmpegBinaryPath = ffmpegPath;

  const stderr = await new Promise<string>((resolve, reject) => {
    const child = spawn(ffmpegBinaryPath, ['-hide_banner', '-i', filePath], {
      stdio: ['ignore', 'ignore', 'pipe'],
    });

    let stream = '';
    child.stderr.on('data', (chunk: Buffer) => {
      stream += chunk.toString();
    });
    child.on('error', reject);
    child.on('close', () => resolve(stream));
  }).catch(() => '');

  const durationMatch = stderr.match(/Duration:\s*(\d{2}:\d{2}:\d{2}(?:\.\d+)?)/);
  if (!durationMatch) return null;
  return ffmpegTimeToSeconds(durationMatch[1]);
}

async function renderSceneClipToPath(args: {
  workDir: string;
  clipOutputPath: string;
  imageBuffer: Buffer;
  imageMimeType: string;
  durationSeconds: number;
  fps: number;
  resolution: '720p' | '1080p';
  motionEffect: ClipMotionEffect;
}) {
  const { width, height } = getOutputDimensions(args.resolution);
  const frameCount = Math.max(2, Math.round(args.durationSeconds * args.fps));
  const imageExt = extensionFromMimeType(args.imageMimeType);
  const imagePath = path.join(args.workDir, `clip-input-${randomUUID()}.${imageExt}`);

  await fs.writeFile(imagePath, args.imageBuffer);

  const commonArgs = [
    '-an',
    '-c:v',
    'libx264',
    '-preset',
    VIDEO_PRESET,
    '-pix_fmt',
    'yuv420p',
    '-movflags',
    '+faststart',
    args.clipOutputPath,
  ];

  if (args.motionEffect === ClipMotionEffect.none) {
    await runFfmpeg(
      [
        '-y',
        '-loop',
        '1',
        '-framerate',
        String(args.fps),
        '-i',
        imagePath,
        '-frames:v',
        String(frameCount),
        '-vf',
        `scale=${width}:${height}:flags=lanczos,format=yuv420p`,
        '-r',
        String(args.fps),
        '-fps_mode',
        'cfr',
        ...commonArgs,
      ],
      'clip-none'
    );
    return;
  }

  const coverWidth = Math.round(width * 1.2);
  const coverHeight = Math.round(height * 1.2);
  const frameCountMinusOne = Math.max(1, frameCount - 1);
  const progressExpr = `(0.5-(0.5*cos(PI*(on/${frameCountMinusOne}))))`;
  const { startZoom, endZoom, panAmplitudeX, panAmplitudeY } = buildAdaptiveClipKenBurnsProfile({
    frameCount,
    coverWidth,
    coverHeight,
  });
  const zoomExpr = `${toExprNumber(startZoom)}+((${toExprNumber(endZoom - startZoom)})*${progressExpr})`;
  const startCenterX = 0.5 - panAmplitudeX;
  const endCenterX = 0.5 + panAmplitudeX;
  const startCenterY = 0.5 + panAmplitudeY;
  const endCenterY = 0.5 - panAmplitudeY;
  const startViewportWidth = coverWidth / startZoom;
  const startViewportHeight = coverHeight / startZoom;
  const endViewportWidth = coverWidth / endZoom;
  const endViewportHeight = coverHeight / endZoom;
  const startCropX = clamp(
    startCenterX * coverWidth - startViewportWidth / 2,
    0,
    coverWidth - startViewportWidth
  );
  const startCropY = clamp(
    startCenterY * coverHeight - startViewportHeight / 2,
    0,
    coverHeight - startViewportHeight
  );
  const endCropX = clamp(
    endCenterX * coverWidth - endViewportWidth / 2,
    0,
    coverWidth - endViewportWidth
  );
  const endCropY = clamp(
    endCenterY * coverHeight - endViewportHeight / 2,
    0,
    coverHeight - endViewportHeight
  );
  const xExpr = `${toExprNumber(startCropX)}+((${toExprNumber(endCropX - startCropX)})*${progressExpr})`;
  const yExpr = `${toExprNumber(startCropY)}+((${toExprNumber(endCropY - startCropY)})*${progressExpr})`;
  const motionFilter =
    `scale=${coverWidth}:${coverHeight}:force_original_aspect_ratio=increase:flags=lanczos,` +
    `crop=${coverWidth}:${coverHeight},` +
    `zoompan=` +
    `z='${zoomExpr}':` +
    `x='max(0,min(iw-iw/zoom,${xExpr}))':` +
    `y='max(0,min(ih-ih/zoom,${yExpr}))':` +
    `d=${frameCount}:fps=${args.fps}:s=${width}x${height},` +
    `format=yuv420p`;

  await runFfmpeg(
    [
      '-y',
      '-loop',
      '1',
      '-framerate',
      String(args.fps),
      '-i',
      imagePath,
      '-frames:v',
      String(frameCount),
      '-vf',
      motionFilter,
      '-r',
      String(args.fps),
      '-fps_mode',
      'cfr',
      ...commonArgs,
    ],
    'clip-ken-burns'
  );
}

async function writeConcatListFile(listPath: string, filePaths: string[]) {
  const escaped = filePaths.map((filePath) => {
    const normalized = filePath.replace(/'/g, "'\\''");
    return `file '${normalized}'`;
  });
  await fs.writeFile(listPath, `${escaped.join('\n')}\n`, 'utf8');
}

async function concatClipFiles(args: {
  listPath: string;
  clipPaths: string[];
  fps: number;
  outputPath: string;
}) {
  await writeConcatListFile(args.listPath, args.clipPaths);

  try {
    await runFfmpeg(
      [
        '-y',
        '-f',
        'concat',
        '-safe',
        '0',
        '-i',
        args.listPath,
        '-c',
        'copy',
        args.outputPath,
      ],
      'concat-copy'
    );
    return;
  } catch (error) {
    logger.warn(
      {
        event: 'clip_concat_copy_failed',
        error: (error as any)?.message || String(error),
      },
      'Concat com copy falhou. Reencodando concat final.'
    );
  }

  await runFfmpeg(
    [
      '-y',
      '-f',
      'concat',
      '-safe',
      '0',
      '-i',
      args.listPath,
      '-r',
      String(args.fps),
      '-c:v',
      'libx264',
      '-preset',
      VIDEO_PRESET,
      '-pix_fmt',
      'yuv420p',
      '-movflags',
      '+faststart',
      args.outputPath,
    ],
    'concat-reencode'
  );
}

async function muxAudioIntoVideo(args: {
  composedVideoPath: string;
  audioDataUrl: string;
  finalOutputPath: string;
  fps: number;
  workDir: string;
  targetDurationSeconds: number;
}) {
  const audio = parseDataUrl(args.audioDataUrl);
  const audioExt = extensionFromMimeType(audio.mimeType);
  const audioPath = path.join(args.workDir, `audio-${randomUUID()}.${audioExt}`);
  await fs.writeFile(audioPath, audio.data);
  const safeTargetDuration = Math.max(0.1, Number(args.targetDurationSeconds.toFixed(6)));

  try {
    await runFfmpeg(
      [
        '-y',
        '-i',
        args.composedVideoPath,
        '-i',
        audioPath,
        '-map',
        '0:v:0',
        '-map',
        '1:a:0',
        '-c:v',
        'copy',
        '-c:a',
        'aac',
        '-b:a',
        '192k',
        '-af',
        `apad=pad_dur=${safeTargetDuration.toFixed(6)}`,
        '-t',
        safeTargetDuration.toFixed(6),
        args.finalOutputPath,
      ],
      'audio-mux-copy'
    );
    return createHash('sha256').update(audio.data).digest('hex');
  } catch (error) {
    logger.warn(
      {
        event: 'clip_audio_mux_copy_failed',
        error: (error as any)?.message || String(error),
      },
      'Mux de áudio com copy falhou. Reencodando vídeo final.'
    );
  }

  await runFfmpeg(
    [
      '-y',
      '-i',
      args.composedVideoPath,
      '-i',
      audioPath,
      '-map',
      '0:v:0',
      '-map',
      '1:a:0',
      '-r',
      String(args.fps),
      '-c:v',
      'libx264',
      '-preset',
      VIDEO_PRESET,
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-b:a',
      '192k',
      '-af',
      `apad=pad_dur=${safeTargetDuration.toFixed(6)}`,
      '-t',
      safeTargetDuration.toFixed(6),
      args.finalOutputPath,
    ],
    'audio-mux-reencode'
  );

  return createHash('sha256').update(audio.data).digest('hex');
}

export async function renderVideoFromSceneClips(
  args: RenderVideoFromSceneClipsArgs
): Promise<RenderVideoFromSceneClipsResult> {
  const fps = normalizeFps(args.fps);
  const jobWorkDir = path.join(CLIPS_ROOT_DIR, args.jobId);
  const defaultMotionEffect = normalizeClipMotionEffect(args.motionEffect);
  const safeProjectId = args.projectId || null;
  const safeScenes = args.scenes.map((scene) => ({
    sceneNumber: Number(scene.sceneNumber),
    durationSeconds: Math.max(0.1, Math.min(300, Number(scene.durationSeconds || 0.1))),
    imageUrl: String(scene.imageUrl || '').trim(),
    motionEffect: normalizeClipMotionEffect(scene.motionEffect || defaultMotionEffect),
  }));
  const expectedTimelineDurationSeconds = estimateTimelineDurationSeconds(safeScenes, fps);

  if (safeScenes.length === 0) {
    throw new Error('Nenhuma cena disponível para pipeline de clips.');
  }

  const composition = await prisma.videoComposition.create({
    data: {
      userId: args.userId,
      projectId: safeProjectId,
      fps,
      resolution: args.resolution,
      status: VideoCompositionStatus.PROCESSING,
    },
  });

  await fs.mkdir(jobWorkDir, { recursive: true });
  await fs.mkdir(CLIPS_CACHE_DIR, { recursive: true });
  await emitProgress(args.onProgress, 8, 'Preparando pipeline de clips...');

  const clipAssets: Array<{ id: string; filePath: string }> = [];
  let reusedClipCount = 0;

  try {
    for (let i = 0; i < safeScenes.length; i += 1) {
      const scene = safeScenes[i];
      const preparedImage = await resolveImageToBuffer(scene.imageUrl);
      const fingerprint = buildClipFingerprint({
        userId: args.userId,
        sceneNumber: scene.sceneNumber,
        imageHash: preparedImage.imageHash,
        durationSeconds: scene.durationSeconds,
        fps,
        resolution: args.resolution,
        motionEffect: scene.motionEffect,
      });

      const cached = await prisma.videoClipAsset.findUnique({
        where: { fingerprint },
      });

      if (
        cached?.status === VideoClipAssetStatus.READY &&
        typeof cached.filePath === 'string' &&
        cached.filePath.length > 0 &&
        (await pathExists(cached.filePath))
      ) {
        reusedClipCount += 1;
        clipAssets.push({ id: cached.id, filePath: cached.filePath });
        const progress = 10 + Math.round(((i + 1) / safeScenes.length) * 58);
        await emitProgress(
          args.onProgress,
          progress,
          `Clip da cena ${scene.sceneNumber} reutilizado do cache (${i + 1}/${safeScenes.length}).`
        );
        continue;
      }

      const clipOutputPath = path.join(CLIPS_CACHE_DIR, `${fingerprint}.mp4`);
      const upserted = await prisma.videoClipAsset.upsert({
        where: { fingerprint },
        update: {
          userId: args.userId,
          projectId: safeProjectId,
          sceneNumber: scene.sceneNumber,
          durationSeconds: scene.durationSeconds,
          fps,
          resolution: args.resolution,
          motionEffect: scene.motionEffect,
          imageSourceHash: preparedImage.imageHash,
          status: VideoClipAssetStatus.PROCESSING,
          filePath: null,
          sizeBytes: null,
          renderMs: null,
          error: null,
        },
        create: {
          userId: args.userId,
          projectId: safeProjectId,
          sceneNumber: scene.sceneNumber,
          durationSeconds: scene.durationSeconds,
          fps,
          resolution: args.resolution,
          motionEffect: scene.motionEffect,
          imageSourceHash: preparedImage.imageHash,
          fingerprint,
          status: VideoClipAssetStatus.PROCESSING,
          error: null,
        },
      });

      const renderStartedAt = Date.now();
      try {
        await renderSceneClipToPath({
          workDir: jobWorkDir,
          clipOutputPath,
          imageBuffer: preparedImage.imageBuffer,
          imageMimeType: preparedImage.mimeType,
          durationSeconds: scene.durationSeconds,
          fps,
          resolution: args.resolution,
          motionEffect: scene.motionEffect,
        });

        const stats = await fs.stat(clipOutputPath);
        const updated = await prisma.videoClipAsset.update({
          where: { id: upserted.id },
          data: {
            status: VideoClipAssetStatus.READY,
            filePath: clipOutputPath,
            sizeBytes: BigInt(stats.size),
            renderMs: Date.now() - renderStartedAt,
            error: null,
          },
        });

        clipAssets.push({ id: updated.id, filePath: String(updated.filePath || '') });
      } catch (error: any) {
        await prisma.videoClipAsset.update({
          where: { id: upserted.id },
          data: {
            status: VideoClipAssetStatus.FAILED,
            error: error?.message || 'Falha ao renderizar clip da cena.',
          },
        });
        throw error;
      }

      const progress = 10 + Math.round(((i + 1) / safeScenes.length) * 58);
      await emitProgress(
        args.onProgress,
        progress,
        `Clip da cena ${scene.sceneNumber} renderizado (${i + 1}/${safeScenes.length}).`
      );
    }

    await prisma.videoCompositionItem.createMany({
      data: clipAssets.map((clip, index) => ({
        compositionId: composition.id,
        orderIndex: index,
        clipAssetId: clip.id,
      })),
    });

    await emitProgress(args.onProgress, 72, 'Concatenando clips...');

    const finalOutputPath = path.join(jobWorkDir, `render-${args.resolution}.mp4`);
    const composedPath = args.audioDataUrl
      ? path.join(jobWorkDir, `composed-${randomUUID()}.mp4`)
      : finalOutputPath;
    const concatListPath = path.join(jobWorkDir, `concat-${randomUUID()}.txt`);

    await concatClipFiles({
      listPath: concatListPath,
      clipPaths: clipAssets.map((clip) => clip.filePath),
      fps,
      outputPath: composedPath,
    });

    let audioHash: string | null = null;
    if (args.audioDataUrl && args.audioDataUrl.trim().length > 0) {
      await emitProgress(args.onProgress, 90, 'Aplicando trilha de áudio...');
      const composedDurationSeconds = await probeDurationSeconds(composedPath);
      const targetDurationSeconds = Math.max(
        0.1,
        Number((composedDurationSeconds ?? expectedTimelineDurationSeconds).toFixed(6))
      );
      audioHash = await muxAudioIntoVideo({
        composedVideoPath: composedPath,
        audioDataUrl: args.audioDataUrl,
        finalOutputPath,
        fps,
        workDir: jobWorkDir,
        targetDurationSeconds,
      });
    }

    const finalStats = await fs.stat(finalOutputPath);
    const finalDurationSeconds = await probeDurationSeconds(finalOutputPath);

    await prisma.videoComposition.update({
      where: { id: composition.id },
      data: {
        status: VideoCompositionStatus.READY,
        audioHash,
        filePath: finalOutputPath,
        sizeBytes: BigInt(finalStats.size),
        durationSeconds: finalDurationSeconds == null ? null : finalDurationSeconds,
        renderMs: null,
        error: null,
      },
    });

    await emitProgress(args.onProgress, 98, 'Pipeline de clips concluído.');

    return {
      filePath: finalOutputPath,
      filename: `storyboard_${args.resolution}.mp4`,
      mimeType: 'video/mp4',
      clipCount: clipAssets.length,
      reusedClipCount,
      compositionId: composition.id,
    };
  } catch (error: any) {
    await prisma.videoComposition.update({
      where: { id: composition.id },
      data: {
        status: VideoCompositionStatus.FAILED,
        error: error?.message || 'Falha no pipeline de clips.',
      },
    }).catch(() => {});
    throw error;
  }
}
