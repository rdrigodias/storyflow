import fs from 'node:fs/promises';
import { createWriteStream } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import ffmpegPath from 'ffmpeg-static';
import { logger } from '../lib/logger';
import {
  DEFAULT_MOTION_EFFECT,
  type SceneMotionEffect,
  normalizeSceneMotionEffect,
} from './motionEffect';

export interface VideoSceneInput {
  sceneNumber: number;
  durationSeconds: number;
  imageUrl: string;
  motionEffect?: SceneMotionEffect;
}

interface RenderVideoArgs {
  jobId: string;
  scenes: VideoSceneInput[];
  resolution: '720p' | '1080p';
  motionEffect?: SceneMotionEffect;
  audioDataUrl?: string | null;
  onProgress?: (progress: number, message: string) => void;
}

interface RenderVideoResult {
  filePath: string;
  filename: string;
  mimeType: string;
}

const VIDEO_FPS = 25;
const KEN_BURNS_BASE_SCALE = 1.2;
const KEN_BURNS_MIN_ZOOM = 1.02;
const KEN_BURNS_MAX_ZOOM = 1.1;
const KEN_BURNS_MAX_PAN_DELTA = 0.05;
const KEN_BURNS_EXPR_PRECISION = 8;
const KEN_BURNS_SUBPIXEL_DIVISOR = 2;
const VIDEO_PRESET = 'superfast';
const KEN_BURNS_ENABLE_GBLUR =
  String(process.env.KEN_BURNS_ENABLE_GBLUR || '').toLowerCase() === 'true';
const ORGANIC_V2_DEFAULT_GBLUR =
  String(process.env.ORGANIC_V2_DEFAULT_GBLUR || 'true').toLowerCase() === 'true';
const DEBUG_KEN_BURNS = String(process.env.DEBUG_KEN_BURNS || '').toLowerCase() === 'true';
const DEBUG_KEN_BURNS_JOB_ID = String(process.env.DEBUG_KEN_BURNS_JOB_ID || '').trim();
const DEBUG_KEN_BURNS_SCENE_INDEX = Math.max(
  0,
  Number.isFinite(Number(process.env.DEBUG_KEN_BURNS_SCENE_INDEX))
    ? Math.floor(Number(process.env.DEBUG_KEN_BURNS_SCENE_INDEX))
    : 0
);
const DEBUG_KEN_BURNS_SAMPLE_EVERY = Math.max(
  1,
  Number.isFinite(Number(process.env.DEBUG_KEN_BURNS_SAMPLE_EVERY))
    ? Math.floor(Number(process.env.DEBUG_KEN_BURNS_SAMPLE_EVERY))
    : 5
);

interface KenBurnsFrameSample {
  n: number;
  t: number;
  ease: number;
  z: number;
  x: number;
  y: number;
}

interface KenBurnsSceneDebug {
  sceneIndex: number;
  effect: SceneMotionEffect;
  frames: number;
  z0: number;
  z1: number;
  x0: number;
  x1: number;
  y0: number;
  y1: number;
  filtergraphScene: string;
  samples: KenBurnsFrameSample[];
}

interface KenBurnsFilterGraphBuild {
  filterGraph: string;
  sceneFilters: string[];
  debugScenes: KenBurnsSceneDebug[];
}

interface FfmpegDupDropStats {
  dup: number | null;
  drop: number | null;
}

interface RunFfmpegContext {
  jobId?: string;
  totalDurationSeconds?: number;
  onRenderProgress?: (progress: number, message: string) => void;
  stderrLogPath?: string;
}

interface SceneDurationPlanItem {
  scene: number;
  motionEffect: SceneMotionEffect;
  inputDurationSeconds: number;
  frameCount: number;
  frameDurationSeconds: number;
}

interface SceneDurationPlanSummary {
  expectedSrtDurationSeconds: number;
  sumByFrameCountSeconds: number;
  totalFrames: number;
  perScene: SceneDurationPlanItem[];
}

interface MediaProbeResult {
  durationSeconds: number;
  fps: number;
}

function parseDataUrl(dataUrl: string) {
  const match = dataUrl.match(/^data:(?<mime>[^;]+);base64,(?<content>.+)$/);
  if (!match?.groups?.mime || !match.groups.content) {
    throw new Error('Formato inválido de data URL.');
  }

  return {
    mimeType: match.groups.mime,
    data: Buffer.from(match.groups.content, 'base64'),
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
  return 'bin';
}

async function resolveImageToBuffer(url: string) {
  if (url.startsWith('data:')) {
    return parseDataUrl(url).data;
  }

  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Falha ao baixar imagem da cena (${response.status}).`);
  }

  const arr = await response.arrayBuffer();
  return Buffer.from(arr);
}

function pseudoRandom(seed: number) {
  const raw = Math.sin(seed * 12.9898 + 78.233) * 43758.5453123;
  return raw - Math.floor(raw);
}

function clamp(value: number, min: number, max: number) {
  return Math.max(min, Math.min(max, value));
}

function toExprNumber(value: number) {
  if (!Number.isFinite(value)) return '0';
  return value.toFixed(KEN_BURNS_EXPR_PRECISION);
}

function roundToHalfPixel(value: number) {
  return Math.round(value * KEN_BURNS_SUBPIXEL_DIVISOR) / KEN_BURNS_SUBPIXEL_DIVISOR;
}

function shouldDebugKenBurns(jobId: string) {
  if (!DEBUG_KEN_BURNS) return false;
  if (!DEBUG_KEN_BURNS_JOB_ID) return true;
  return DEBUG_KEN_BURNS_JOB_ID === jobId;
}

function extractFfmpegDupDropStats(stderr: string): FfmpegDupDropStats {
  const dupMatches = [...stderr.matchAll(/dup=\s*(\d+)/g)];
  const dropMatches = [...stderr.matchAll(/drop=\s*(\d+)/g)];
  const dup = dupMatches.length > 0 ? Number(dupMatches[dupMatches.length - 1][1]) : null;
  const drop = dropMatches.length > 0 ? Number(dropMatches[dropMatches.length - 1][1]) : null;
  return { dup, drop };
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

function buildSceneDurationPlan(
  scenes: Array<{ filePath: string; durationSeconds: number; motionEffect: SceneMotionEffect }>
): SceneDurationPlanSummary {
  const perScene: SceneDurationPlanItem[] = scenes.map((scene, index) => {
    const inputDuration = Math.max(0.1, scene.durationSeconds);
    const frameCount = Math.max(2, Math.round(inputDuration * VIDEO_FPS));
    const frameDuration = frameCount / VIDEO_FPS;
    return {
      scene: index + 1,
      motionEffect: scene.motionEffect,
      inputDurationSeconds: Number(inputDuration.toFixed(6)),
      frameCount,
      frameDurationSeconds: Number(frameDuration.toFixed(6)),
    };
  });

  const expectedSrtDurationSeconds = Number(
    perScene.reduce((sum, item) => sum + item.inputDurationSeconds, 0).toFixed(6)
  );
  const sumByFrameCountSeconds = Number(
    perScene.reduce((sum, item) => sum + item.frameDurationSeconds, 0).toFixed(6)
  );
  const totalFrames = perScene.reduce((sum, item) => sum + item.frameCount, 0);

  return {
    expectedSrtDurationSeconds,
    sumByFrameCountSeconds,
    totalFrames,
    perScene,
  };
}

async function probeMediaInfo(filePath: string, logPath?: string): Promise<MediaProbeResult> {
  if (!ffmpegPath) {
    throw new Error('FFmpeg indisponível no servidor.');
  }
  const probeBinaryPath = ffmpegPath;

  const probeStderr = await new Promise<string>((resolve, reject) => {
    const child = spawn(probeBinaryPath, ['-hide_banner', '-i', filePath], {
      stdio: ['ignore', 'ignore', 'pipe'],
    });

    let stderr = '';
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString();
    });

    child.on('error', (error: Error) => {
      reject(error);
    });

    child.on('close', () => {
      resolve(stderr);
    });
  });

  if (logPath) {
    await fs.writeFile(logPath, probeStderr, 'utf8').catch(() => {});
  }

  const durationMatch = probeStderr.match(/Duration:\s*(\d{2}:\d{2}:\d{2}(?:\.\d+)?)/);
  const durationSeconds = durationMatch ? ffmpegTimeToSeconds(durationMatch[1]) : null;
  if (durationSeconds == null) {
    throw new Error('Falha ao medir duração do vídeo renderizado (ffprobe).');
  }

  const fpsMatch = probeStderr.match(/Stream #0:\d+.*Video:.*?(\d+(?:\.\d+)?)\s*fps\b/);
  const fps = fpsMatch ? Number(fpsMatch[1]) : null;
  if (fps == null || !Number.isFinite(fps) || fps <= 0) {
    throw new Error('Falha ao medir FPS do vídeo renderizado (ffprobe).');
  }

  return {
    durationSeconds,
    fps,
  };
}

function getKenBurnsTransforms(
  index: number,
  minZoom = KEN_BURNS_MIN_ZOOM,
  maxZoom = KEN_BURNS_MAX_ZOOM,
  maxPanDelta = KEN_BURNS_MAX_PAN_DELTA
) {
  const zoomIn = pseudoRandom(index * 11 + 7) >= 0.5;
  const startZoom = zoomIn ? minZoom : maxZoom;
  const endZoom = zoomIn ? maxZoom : minZoom;

  const angle = pseudoRandom(index * 19 + 13) * Math.PI * 2;
  const distance = 0.01 + pseudoRandom(index * 23 + 29) * (Math.max(0.01, maxPanDelta) - 0.01);
  const deltaX = Math.cos(angle) * distance;
  const deltaY = Math.sin(angle) * distance;

  const startX = clamp(0.5 - deltaX / 2, 0.02, 0.98);
  const endX = clamp(0.5 + deltaX / 2, 0.02, 0.98);
  const startY = clamp(0.5 - deltaY / 2, 0.02, 0.98);
  const endY = clamp(0.5 + deltaY / 2, 0.02, 0.98);

  return { startZoom, endZoom, startX, endX, startY, endY };
}

function shouldApplyBlur(effect: SceneMotionEffect) {
  const motionBlurEffects = effect === 'ken_burns_classic' || effect === 'organic' || effect === 'organic_v2';
  if (effect === 'organic_v2' && ORGANIC_V2_DEFAULT_GBLUR) return true;
  return motionBlurEffects && KEN_BURNS_ENABLE_GBLUR;
}

function toEasedProgressExpression(frameCountMinusOne: number) {
  // cosine easing makes the movement more natural and less "steppy" to the eye.
  if (frameCountMinusOne <= 0) return '0';
  return `(0.5-(0.5*cos(PI*(on/${frameCountMinusOne}))))`;
}

function sampleKenBurnsSceneMotion(args: {
  frameCount: number;
  coverWidth: number;
  coverHeight: number;
  startZoom: number;
  endZoom: number;
  startCropX: number;
  endCropX: number;
  startCropY: number;
  endCropY: number;
}) {
  const {
    frameCount,
    coverWidth,
    coverHeight,
    startZoom,
    endZoom,
    startCropX,
    endCropX,
    startCropY,
    endCropY,
  } = args;
  const frameCountMinusOne = Math.max(1, frameCount - 1);
  const sampleFrames = new Set<number>();
  for (let n = 0; n < frameCount; n += DEBUG_KEN_BURNS_SAMPLE_EVERY) {
    sampleFrames.add(n);
  }
  sampleFrames.add(frameCount - 1);

  const samples: KenBurnsFrameSample[] = [];
  for (const n of [...sampleFrames].sort((a, b) => a - b)) {
    const t = frameCount <= 1 ? 0 : n / frameCountMinusOne;
    const ease = 0.5 - 0.5 * Math.cos(Math.PI * t);
    const z = startZoom + (endZoom - startZoom) * ease;
    const unclampedX = startCropX + (endCropX - startCropX) * ease;
    const unclampedY = startCropY + (endCropY - startCropY) * ease;
    const roundedX = roundToHalfPixel(unclampedX);
    const roundedY = roundToHalfPixel(unclampedY);
    const maxX = Math.max(0, coverWidth - coverWidth / z);
    const maxY = Math.max(0, coverHeight - coverHeight / z);

    samples.push({
      n,
      t: Number(t.toFixed(6)),
      ease: Number(ease.toFixed(6)),
      z: Number(z.toFixed(6)),
      x: Number(clamp(roundedX, 0, maxX).toFixed(6)),
      y: Number(clamp(roundedY, 0, maxY).toFixed(6)),
    });
  }

  return samples;
}

function buildSceneMotionFilter(args: {
  effect: SceneMotionEffect;
  index: number;
  frameCount: number;
  width: number;
  height: number;
  coverWidth: number;
  coverHeight: number;
}) {
  const { effect, index, frameCount, width, height, coverWidth, coverHeight } = args;
  const frameCountMinusOne = Math.max(1, frameCount - 1);
  const progressExpr = toEasedProgressExpression(frameCountMinusOne);

  if (effect === 'none') {
    return {
      motionFilter:
        `loop=loop=${Math.max(0, frameCount - 1)}:size=1:start=0,` +
        `trim=end_frame=${frameCount},` +
        `setpts=N/(${VIDEO_FPS}*TB),` +
        `scale=${width}:${height}:flags=lanczos`,
      debug: null,
    };
  }

  if (effect === 'zoom_in') {
    const z0 = 1.01;
    const z1 = 1.035;
    const zoomExpr = `${toExprNumber(z0)}+((${toExprNumber(z1 - z0)})*${progressExpr})`;
    return {
      motionFilter:
        `zoompan=` +
        `z='${zoomExpr}':` +
        `x='(iw-iw/zoom)/2':` +
        `y='(ih-ih/zoom)/2':` +
        `d=${frameCount}:` +
        `fps=${VIDEO_FPS}:` +
        `s=${width}x${height}`,
      debug: {
        effect,
        frames: frameCount,
        z0,
        z1,
        x0: 0,
        x1: 0,
        y0: 0,
        y1: 0,
      },
    };
  }

  if (effect === 'ken_burns_classic') {
    const motion = getKenBurnsTransforms(index, 1.02, 1.1, KEN_BURNS_MAX_PAN_DELTA);
    const zoomExpr = `${toExprNumber(motion.startZoom)}+((${toExprNumber(
      motion.endZoom - motion.startZoom
    )})*${progressExpr})`;

    const startViewportWidth = coverWidth / motion.startZoom;
    const startViewportHeight = coverHeight / motion.startZoom;
    const endViewportWidth = coverWidth / motion.endZoom;
    const endViewportHeight = coverHeight / motion.endZoom;

    const startCropX = clamp(
      motion.startX * coverWidth - startViewportWidth / 2,
      0,
      coverWidth - startViewportWidth
    );
    const startCropY = clamp(
      motion.startY * coverHeight - startViewportHeight / 2,
      0,
      coverHeight - startViewportHeight
    );
    const endCropX = clamp(
      motion.endX * coverWidth - endViewportWidth / 2,
      0,
      coverWidth - endViewportWidth
    );
    const endCropY = clamp(
      motion.endY * coverHeight - endViewportHeight / 2,
      0,
      coverHeight - endViewportHeight
    );

    const panXFloatExpr = `${toExprNumber(startCropX)}+((${toExprNumber(
      endCropX - startCropX
    )})*${progressExpr})`;
    const panYFloatExpr = `${toExprNumber(startCropY)}+((${toExprNumber(
      endCropY - startCropY
    )})*${progressExpr})`;
    const panXExpr = panXFloatExpr;
    const panYExpr = panYFloatExpr;

    return {
      motionFilter:
        `zoompan=` +
        `z='${zoomExpr}':` +
        `x='max(0,min(iw-iw/zoom,${panXExpr}))':` +
        `y='max(0,min(ih-ih/zoom,${panYExpr}))':` +
        `d=${frameCount}:` +
        `fps=${VIDEO_FPS}:` +
        `s=${width}x${height}`,
      debug: {
        effect,
        frames: frameCount,
        z0: Number(motion.startZoom.toFixed(6)),
        z1: Number(motion.endZoom.toFixed(6)),
        x0: Number(startCropX.toFixed(6)),
        x1: Number(endCropX.toFixed(6)),
        y0: Number(startCropY.toFixed(6)),
        y1: Number(endCropY.toFixed(6)),
      },
    };
  }

  if (effect === 'organic') {
    const zoomIn = pseudoRandom(index * 41 + 5) >= 0.5;
    const z0 = zoomIn ? 1.012 : 1.055;
    const z1 = zoomIn ? 1.055 : 1.012;
    const zoomExpr = `${toExprNumber(z0)}+((${toExprNumber(z1 - z0)})*${progressExpr})`;
    const ampX = width >= 1920 ? 3 : 2.2;
    const ampY = width >= 1920 ? 2 : 1.6;
    const xExpr = `((iw-iw/zoom)/2)+(sin(on*0.002)*${toExprNumber(ampX)})`;
    const yExpr = `((ih-ih/zoom)/2)+(cos(on*0.002)*${toExprNumber(ampY)})`;

    return {
      motionFilter:
        `zoompan=` +
        `z='${zoomExpr}':` +
        `x='max(0,min(iw-iw/zoom,${xExpr}))':` +
        `y='max(0,min(ih-ih/zoom,${yExpr}))':` +
        `d=${frameCount}:` +
        `fps=${VIDEO_FPS}:` +
        `s=${width}x${height}`,
      debug: {
        effect,
        frames: frameCount,
        z0,
        z1,
        x0: 0,
        x1: 0,
        y0: 0,
        y1: 0,
      },
    };
  }

  // organic_v2
  const zoomIn = pseudoRandom(index * 53 + 9) >= 0.5;
  const z0 = zoomIn ? 1.02 : 1.04;
  const z1 = zoomIn ? 1.04 : 1.02;
  const zoomExpr = `${toExprNumber(z0)}+((${toExprNumber(z1 - z0)})*${progressExpr})`;

  const ampX1 = width >= 1920 ? 2.4 : 1.8;
  const ampX2 = width >= 1920 ? 1.2 : 0.9;
  const ampY1 = width >= 1920 ? 1.8 : 1.4;
  const ampY2 = width >= 1920 ? 0.9 : 0.7;
  const xExpr =
    `((iw-iw/zoom)/2)+` +
    `(sin(on*0.0017)*${toExprNumber(ampX1)})+` +
    `(sin(on*0.0009)*${toExprNumber(ampX2)})`;
  const yExpr =
    `((ih-ih/zoom)/2)+` +
    `(cos(on*0.0013)*${toExprNumber(ampY1)})+` +
    `(cos(on*0.0007)*${toExprNumber(ampY2)})`;

  return {
    motionFilter:
      `zoompan=` +
      `z='${zoomExpr}':` +
      `x='max(0,min(iw-iw/zoom,${xExpr}))':` +
      `y='max(0,min(ih-ih/zoom,${yExpr}))':` +
      `d=${frameCount}:` +
      `fps=${VIDEO_FPS}:` +
      `s=${width}x${height}`,
    debug: {
      effect,
      frames: frameCount,
      z0,
      z1,
      x0: 0,
      x1: 0,
      y0: 0,
      y1: 0,
    },
  };
}

function buildSceneMotionFilterGraph(
  scenes: Array<{ filePath: string; durationSeconds: number; motionEffect: SceneMotionEffect }>,
  width: number,
  height: number,
  options?: { jobId?: string }
): KenBurnsFilterGraphBuild {
  const coverWidth = Math.round(width * KEN_BURNS_BASE_SCALE);
  const coverHeight = Math.round(height * KEN_BURNS_BASE_SCALE);
  const filterParts: string[] = [];
  const sceneFilters: string[] = [];
  const debugScenes: KenBurnsSceneDebug[] = [];
  const concatInputs: string[] = [];
  const debugEnabledForJob = options?.jobId ? shouldDebugKenBurns(options.jobId) : false;

  scenes.forEach((scene, index) => {
    const duration = Math.max(0.1, scene.durationSeconds);
    const frameCount = Math.max(2, Math.round(duration * VIDEO_FPS));
    const effect = normalizeSceneMotionEffect(scene.motionEffect, DEFAULT_MOTION_EFFECT);
    const applyBlur = shouldApplyBlur(effect);
    const { motionFilter, debug } = buildSceneMotionFilter({
      effect,
      index,
      frameCount,
      width,
      height,
      coverWidth,
      coverHeight,
    });

    const chain = [
      'settb=AVTB',
      `scale=${coverWidth}:${coverHeight}:force_original_aspect_ratio=increase:flags=lanczos`,
      `crop=${coverWidth}:${coverHeight}`,
      applyBlur ? `gblur=sigma=${effect === 'organic_v2' ? '0.2' : '0.15'}` : '',
      motionFilter,
      `setpts=N/(${VIDEO_FPS}*TB)`,
      'setsar=1',
      `setdar=${width}/${height}`,
      'format=yuv420p',
      'setpts=PTS-STARTPTS',
    ]
      .filter(Boolean)
      .join(',');

    const sceneFilter =
      `[${index}:v]` +
        `${chain}` +
        `[v${index}]`;

    filterParts.push(sceneFilter);
    sceneFilters.push(sceneFilter);

    concatInputs.push(`[v${index}]`);

    if (debugEnabledForJob && index === DEBUG_KEN_BURNS_SCENE_INDEX && debug) {
      const debugSamples =
        effect === 'ken_burns_classic'
          ? sampleKenBurnsSceneMotion({
              frameCount,
              coverWidth,
              coverHeight,
              startZoom: debug.z0,
              endZoom: debug.z1,
              startCropX: debug.x0,
              endCropX: debug.x1,
              startCropY: debug.y0,
              endCropY: debug.y1,
            })
          : [];

      debugScenes.push({
        sceneIndex: index,
        effect,
        frames: frameCount,
        z0: Number(debug.z0.toFixed(6)),
        z1: Number(debug.z1.toFixed(6)),
        x0: Number(debug.x0.toFixed(6)),
        x1: Number(debug.x1.toFixed(6)),
        y0: Number(debug.y0.toFixed(6)),
        y1: Number(debug.y1.toFixed(6)),
        filtergraphScene: sceneFilter,
        samples: debugSamples,
      });
    }
  });

  filterParts.push(`${concatInputs.join('')}concat=n=${scenes.length}:v=1:a=0[vconcat]`);
  filterParts.push(`[vconcat]fps=${VIDEO_FPS},setpts=N/(${VIDEO_FPS}*TB)[vout]`);
  return {
    filterGraph: filterParts.join(';'),
    sceneFilters,
    debugScenes,
  };
}

async function runFfmpeg(args: string[], context?: RunFfmpegContext) {
  if (!ffmpegPath) {
    throw new Error('FFmpeg indisponível no servidor.');
  }
  const binaryPath = ffmpegPath;

  await new Promise<void>((resolve, reject) => {
    const child = spawn(binaryPath, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stderr = '';
    const stderrStream = context?.stderrLogPath
      ? createWriteStream(context.stderrLogPath, { flags: 'w' })
      : null;
    let lastProgress = 70;
    let lastTimeSeconds = -1;
    child.stderr.on('data', (chunk: Buffer) => {
      const text = chunk.toString();
      stderr += text;
      stderrStream?.write(text);

      if (
        context?.onRenderProgress &&
        typeof context.totalDurationSeconds === 'number' &&
        context.totalDurationSeconds > 0
      ) {
        const timeMatches = [...text.matchAll(/time=(\d{2}:\d{2}:\d{2}(?:\.\d+)?)/g)];
        if (timeMatches.length > 0) {
          const latestTime = timeMatches[timeMatches.length - 1][1];
          const elapsedSeconds = ffmpegTimeToSeconds(latestTime);
          if (elapsedSeconds != null && elapsedSeconds > lastTimeSeconds) {
            lastTimeSeconds = elapsedSeconds;
            const ratio = clamp(elapsedSeconds / context.totalDurationSeconds, 0, 1);
            const nextProgress = Math.min(99, Math.max(70, Math.floor(70 + ratio * 29)));
            if (nextProgress > lastProgress) {
              lastProgress = nextProgress;
              context.onRenderProgress(nextProgress, 'Renderizando vídeo...');
            }
          }
        }
      }
    });

    child.on('error', (error: Error) => {
      stderrStream?.end();
      reject(error);
    });

    child.on('close', (code: number | null) => {
      stderrStream?.end();
      if (code === 0) {
        const stats = extractFfmpegDupDropStats(stderr);
        logger.info(
          {
            job_id: context?.jobId || null,
            ffmpeg_dup: stats.dup,
            ffmpeg_drop: stats.drop,
          },
          'ffmpeg_render_stats'
        );
        resolve();
        return;
      }
      reject(new Error(`FFmpeg finalizou com código ${code}. ${stderr}`));
    });
  });
}

export async function renderVideoOnServer(args: RenderVideoArgs): Promise<RenderVideoResult> {
  const { jobId, scenes, resolution, audioDataUrl, onProgress, motionEffect } = args;
  if (!scenes.length) {
    throw new Error('Nenhuma cena foi informada para renderização.');
  }

  const width = resolution === '1080p' ? 1920 : 1280;
  const height = resolution === '1080p' ? 1080 : 720;
  const workDir = path.join(os.tmpdir(), 'storyflow-video-jobs', jobId);

  await fs.mkdir(workDir, { recursive: true });

  onProgress?.(10, 'Preparando imagens para renderização no servidor...');

  const preparedScenes: Array<{
    filePath: string;
    durationSeconds: number;
    motionEffect: SceneMotionEffect;
  }> = [];
  const projectMotionEffect = normalizeSceneMotionEffect(motionEffect, DEFAULT_MOTION_EFFECT);

  for (let i = 0; i < scenes.length; i += 1) {
    const scene = scenes[i];
    const imageBuffer = await resolveImageToBuffer(scene.imageUrl);
    const imagePath = path.join(workDir, `scene-${randomUUID()}.png`);
    await fs.writeFile(imagePath, imageBuffer);
    preparedScenes.push({
      filePath: imagePath,
      durationSeconds: Math.max(0.1, scene.durationSeconds || 0.1),
      motionEffect: normalizeSceneMotionEffect(scene.motionEffect, projectMotionEffect),
    });

    const progress = 10 + Math.round(((i + 1) / scenes.length) * 30);
    onProgress?.(progress, `Preparando cena ${i + 1}/${scenes.length}...`);
  }

  onProgress?.(45, 'Compilando timeline de renderização...');
  const { filterGraph, sceneFilters, debugScenes } = buildSceneMotionFilterGraph(
    preparedScenes,
    width,
    height,
    { jobId }
  );

  if (debugScenes.length > 0) {
    for (const sceneDebug of debugScenes) {
      logger.info(
        {
          job_id: jobId,
          debug_ken_burns: true,
          scene_index: sceneDebug.sceneIndex,
          effect: sceneDebug.effect,
          frames: sceneDebug.frames,
          z0: sceneDebug.z0,
          z1: sceneDebug.z1,
          x0: sceneDebug.x0,
          x1: sceneDebug.x1,
          y0: sceneDebug.y0,
          y1: sceneDebug.y1,
          filtergraph_scene: sceneDebug.filtergraphScene,
          samples: sceneDebug.samples,
        },
        'kenburns_debug_scene'
      );
    }
  }

  let audioPath: string | null = null;
  if (audioDataUrl) {
    onProgress?.(55, 'Processando trilha de áudio...');
    const parsed = parseDataUrl(audioDataUrl);
    const ext = extensionFromMimeType(parsed.mimeType);
    audioPath = path.join(workDir, `audio.${ext}`);
    await fs.writeFile(audioPath, parsed.data);
  }

  const outputPath = path.join(workDir, `render-${resolution}.mp4`);
  const ffmpegStderrPath = path.join(workDir, 'ffmpeg-stderr.log');
  const ffprobeLogPath = path.join(workDir, 'ffprobe.log');
  const sceneDurationPlan = buildSceneDurationPlan(preparedScenes);
  const expectedSrtDurationSeconds = sceneDurationPlan.expectedSrtDurationSeconds;
  const sumByFrameCountSeconds = sceneDurationPlan.sumByFrameCountSeconds;
  const targetMuxDurationSeconds = Math.max(
    0.1,
    Number(sumByFrameCountSeconds.toFixed(6))
  );

  logger.info(
    {
      job_id: jobId,
      expected_srt_duration_seconds: expectedSrtDurationSeconds,
      sum_by_frame_count_seconds: sumByFrameCountSeconds,
      total_frames: sceneDurationPlan.totalFrames,
      fps: VIDEO_FPS,
      per_scene_duration_plan: sceneDurationPlan.perScene,
    },
    'video_render_duration_plan'
  );

  const ffmpegArgs = ['-y', '-loglevel', 'info', '-stats'];

  for (const scene of preparedScenes) {
    ffmpegArgs.push('-i', scene.filePath);
  }

  if (audioPath) {
    ffmpegArgs.push('-i', audioPath);
  }

  ffmpegArgs.push(
    '-filter_complex',
    filterGraph,
    '-map',
    '[vout]',
    '-frames:v',
    String(sceneDurationPlan.totalFrames),
    '-r:v:0',
    String(VIDEO_FPS),
    '-fps_mode:v:0',
    'cfr',
    '-threads',
    '1',
    '-filter_threads',
    '1',
    '-filter_complex_threads',
    '1',
    '-pix_fmt',
    'yuv420p',
    '-c:v',
    'libx264',
    '-preset',
    VIDEO_PRESET
  );

  if (audioPath) {
    ffmpegArgs.push(
      '-map',
      `${preparedScenes.length}:a`,
      '-c:a',
      'aac',
      '-b:a',
      '192k',
      '-af',
      `apad=pad_dur=${targetMuxDurationSeconds.toFixed(6)}`,
      '-t',
      targetMuxDurationSeconds.toFixed(6)
    );
  }

  ffmpegArgs.push(outputPath);

  if (shouldDebugKenBurns(jobId)) {
    logger.info(
      {
        job_id: jobId,
        debug_ken_burns: true,
        fps: VIDEO_FPS,
        motion_effect_default: projectMotionEffect,
        scene_count: preparedScenes.length,
        scene_filtergraph_example: sceneFilters[DEBUG_KEN_BURNS_SCENE_INDEX] || sceneFilters[0] || null,
      },
      'kenburns_filtergraph_overview'
    );
  }

  onProgress?.(70, 'Renderizando vídeo...');
  const estimatedDurationSeconds = preparedScenes.reduce(
    (total, scene) => total + scene.durationSeconds,
    0
  );
  await runFfmpeg(ffmpegArgs, {
    jobId,
    totalDurationSeconds: estimatedDurationSeconds,
    onRenderProgress: onProgress,
    stderrLogPath: ffmpegStderrPath,
  });

  const probedMedia = await probeMediaInfo(outputPath, ffprobeLogPath);
  const renderedDurationSeconds = probedMedia.durationSeconds;
  const renderedFps = probedMedia.fps;
  const durationLowerLimitSeconds = Number((expectedSrtDurationSeconds * 0.95).toFixed(6));
  const durationUpperLimitSeconds = Number((expectedSrtDurationSeconds * 1.05).toFixed(6));
  logger.info(
    {
      job_id: jobId,
      expected_srt_duration_seconds: expectedSrtDurationSeconds,
      sum_by_frame_count_seconds: sumByFrameCountSeconds,
      rendered_duration_seconds: Number(renderedDurationSeconds.toFixed(6)),
      rendered_fps: Number(renderedFps.toFixed(6)),
      expected_fps: VIDEO_FPS,
      duration_lower_limit_seconds: durationLowerLimitSeconds,
      duration_upper_limit_seconds: durationUpperLimitSeconds,
      ffmpeg_log_path: ffmpegStderrPath,
      ffprobe_log_path: ffprobeLogPath,
    },
    'video_render_duration_check'
  );

  if (Math.abs(renderedFps - VIDEO_FPS) > 0.01) {
    throw new Error(`FPS inválido no output. Esperado ${VIDEO_FPS} e obtido ${renderedFps.toFixed(3)}.`);
  }

  if (
    expectedSrtDurationSeconds > 0 &&
    (renderedDurationSeconds < durationLowerLimitSeconds ||
      renderedDurationSeconds > durationUpperLimitSeconds)
  ) {
    throw new Error(
      `Duração inválida (PTS/timebase). Esperado ${expectedSrtDurationSeconds.toFixed(
        2
      )}s e obtido ${renderedDurationSeconds.toFixed(2)}s.`
    );
  }

  onProgress?.(100, 'Vídeo renderizado no servidor.');

  return {
    filePath: outputPath,
    filename: `storyboard_${resolution}.mp4`,
    mimeType: 'video/mp4',
  };
}
