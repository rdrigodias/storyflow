#!/usr/bin/env node

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { spawn } = require('node:child_process');
const ffmpegPath = require('ffmpeg-static');

const VIDEO_FPS = 30;
const EFFECT_VALUES = ['none', 'zoom_in', 'ken_burns_classic', 'organic', 'organic_v2'];

function parseArgs(argv) {
  const args = {};
  for (let i = 2; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith('--')) continue;
    const key = token.slice(2);
    const value = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : 'true';
    args[key] = value;
  }
  return args;
}

function toNumber(value, fallback) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function pseudoRandom(seed) {
  const raw = Math.sin(seed * 12.9898 + 78.233) * 43758.5453123;
  return raw - Math.floor(raw);
}

function toExpr(value) {
  if (!Number.isFinite(value)) return '0';
  return value.toFixed(8);
}

function resolveEffect(rawEffect) {
  const effect = String(rawEffect || 'zoom_in').toLowerCase();
  if (!EFFECT_VALUES.includes(effect)) {
    throw new Error(`Efeito inválido: ${effect}. Use um de: ${EFFECT_VALUES.join(', ')}`);
  }
  return effect;
}

async function runFfmpeg(args) {
  if (!ffmpegPath) {
    throw new Error('ffmpeg-static não encontrado.');
  }

  return await new Promise((resolve, reject) => {
    const child = spawn(ffmpegPath, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code !== 0) {
        reject(new Error(`ffmpeg saiu com código ${code}\n${stderr}`));
        return;
      }

      const dupMatches = [...stderr.matchAll(/dup=\s*(\d+)/g)];
      const dropMatches = [...stderr.matchAll(/drop=\s*(\d+)/g)];
      const dup = dupMatches.length > 0 ? Number(dupMatches[dupMatches.length - 1][1]) : 0;
      const drop = dropMatches.length > 0 ? Number(dropMatches[dropMatches.length - 1][1]) : 0;
      resolve({ stderr, dup, drop });
    });
  });
}

async function probeMediaInfo(filePath) {
  if (!ffmpegPath) {
    throw new Error('ffmpeg-static não encontrado.');
  }

  const stderr = await new Promise((resolve, reject) => {
    const child = spawn(ffmpegPath, ['-hide_banner', '-i', filePath], {
      stdio: ['ignore', 'ignore', 'pipe'],
    });

    let probeStderr = '';
    child.stderr.on('data', (chunk) => {
      probeStderr += chunk.toString();
    });
    child.on('error', reject);
    child.on('close', () => resolve(probeStderr));
  });

  const durationMatch = stderr.match(/Duration:\s*(\d{2}:\d{2}:\d{2}(?:\.\d+)?)/);
  const fpsMatch = stderr.match(/Stream #0:\d+.*Video:.*?(\d+(?:\.\d+)?)\s*fps\b/);

  if (!durationMatch || !fpsMatch) {
    throw new Error('Não foi possível extrair duração/fps com ffprobe (ffmpeg -i).');
  }

  const [hh, mm, ss] = durationMatch[1].split(':');
  const durationSeconds = Number(hh) * 3600 + Number(mm) * 60 + Number(ss);
  return {
    durationSeconds,
    fps: Number(fpsMatch[1]),
  };
}

function buildKenBurnsTransforms(index, minZoom, maxZoom, maxPanDelta) {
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

function buildSceneMotionFilter({ effect, frameCount, width, height, coverWidth, coverHeight }) {
  const frameCountMinusOne = Math.max(1, frameCount - 1);
  const ease = `(0.5-(0.5*cos(PI*(on/${frameCountMinusOne}))))`;

  if (effect === 'none') {
    return (
      `loop=loop=${Math.max(0, frameCount - 1)}:size=1:start=0,` +
      `trim=end_frame=${frameCount},` +
      `setpts=N/(${VIDEO_FPS}*TB),` +
      `scale=${width}:${height}:flags=lanczos`
    );
  }

  if (effect === 'zoom_in') {
    const z0 = 1.01;
    const z1 = 1.035;
    const z = `${toExpr(z0)}+((${toExpr(z1 - z0)})*${ease})`;
    return (
      `zoompan=` +
      `z='${z}':` +
      `x='(iw-iw/zoom)/2':` +
      `y='(ih-ih/zoom)/2':` +
      `d=${frameCount}:fps=${VIDEO_FPS}:s=${width}x${height}`
    );
  }

  if (effect === 'ken_burns_classic') {
    const motion = buildKenBurnsTransforms(0, 1.02, 1.1, 0.05);
    const z = `${toExpr(motion.startZoom)}+((${toExpr(motion.endZoom - motion.startZoom)})*${ease})`;
    const startViewportWidth = coverWidth / motion.startZoom;
    const startViewportHeight = coverHeight / motion.startZoom;
    const endViewportWidth = coverWidth / motion.endZoom;
    const endViewportHeight = coverHeight / motion.endZoom;
    const startCropX = clamp(motion.startX * coverWidth - startViewportWidth / 2, 0, coverWidth - startViewportWidth);
    const startCropY = clamp(motion.startY * coverHeight - startViewportHeight / 2, 0, coverHeight - startViewportHeight);
    const endCropX = clamp(motion.endX * coverWidth - endViewportWidth / 2, 0, coverWidth - endViewportWidth);
    const endCropY = clamp(motion.endY * coverHeight - endViewportHeight / 2, 0, coverHeight - endViewportHeight);
    const xFloat = `${toExpr(startCropX)}+((${toExpr(endCropX - startCropX)})*${ease})`;
    const yFloat = `${toExpr(startCropY)}+((${toExpr(endCropY - startCropY)})*${ease})`;
    const x = `round((${xFloat})*2)/2`;
    const y = `round((${yFloat})*2)/2`;
    return (
      `zoompan=` +
      `z='${z}':` +
      `x='max(0,min(iw-iw/zoom,${x}))':` +
      `y='max(0,min(ih-ih/zoom,${y}))':` +
      `d=${frameCount}:fps=${VIDEO_FPS}:s=${width}x${height}`
    );
  }

  if (effect === 'organic') {
    const z0 = 1.012;
    const z1 = 1.055;
    const z = `${toExpr(z0)}+((${toExpr(z1 - z0)})*${ease})`;
    const x = `((iw-iw/zoom)/2)+(sin(on*0.002)*${toExpr(width >= 1920 ? 3 : 2.2)})`;
    const y = `((ih-ih/zoom)/2)+(cos(on*0.002)*${toExpr(width >= 1920 ? 2 : 1.6)})`;
    return (
      `zoompan=` +
      `z='${z}':` +
      `x='max(0,min(iw-iw/zoom,${x}))':` +
      `y='max(0,min(ih-ih/zoom,${y}))':` +
      `d=${frameCount}:fps=${VIDEO_FPS}:s=${width}x${height}`
    );
  }

  // organic_v2
  const z0 = 1.02;
  const z1 = 1.04;
  const z = `${toExpr(z0)}+((${toExpr(z1 - z0)})*${ease})`;
  const ampX1 = width >= 1920 ? 2.4 : 1.8;
  const ampX2 = width >= 1920 ? 1.2 : 0.9;
  const ampY1 = width >= 1920 ? 1.8 : 1.4;
  const ampY2 = width >= 1920 ? 0.9 : 0.7;
  const x = `((iw-iw/zoom)/2)+(sin(on*0.0017)*${toExpr(ampX1)})+(sin(on*0.0009)*${toExpr(ampX2)})`;
  const y = `((ih-ih/zoom)/2)+(cos(on*0.0013)*${toExpr(ampY1)})+(cos(on*0.0007)*${toExpr(ampY2)})`;
  return (
    `zoompan=` +
    `z='${z}':` +
    `x='max(0,min(iw-iw/zoom,${x}))':` +
    `y='max(0,min(ih-ih/zoom,${y}))':` +
    `d=${frameCount}:fps=${VIDEO_FPS}:s=${width}x${height}`
  );
}

function shouldApplyBlur(effect) {
  if (effect === 'organic_v2') return true;
  return effect === 'ken_burns_classic' || effect === 'organic';
}

function buildFilterGraph({ effect, frameCount, width, height, coverWidth, coverHeight }) {
  const motionFilter = buildSceneMotionFilter({
    effect,
    frameCount,
    width,
    height,
    coverWidth,
    coverHeight,
  });

  return [
    `[0:v]`,
    'settb=AVTB,',
    `scale=${coverWidth}:${coverHeight}:force_original_aspect_ratio=increase:flags=lanczos,`,
    `crop=${coverWidth}:${coverHeight},`,
    shouldApplyBlur(effect) ? `gblur=sigma=${effect === 'organic_v2' ? '0.2' : '0.15'},` : '',
    `${motionFilter},`,
    `fps=${VIDEO_FPS},`,
    `setpts=N/(${VIDEO_FPS}*TB),`,
    'setsar=1,',
    `setdar=${width}/${height},`,
    'format=yuv420p,',
    'setpts=PTS-STARTPTS[vout]',
  ].join('');
}

async function main() {
  const args = parseArgs(process.argv);
  const input = String(args.input || '').trim();
  if (!input || !fs.existsSync(input)) {
    console.error(
      'Uso: node scripts/kenburns-repro.js --input /caminho/imagem.png --effect none|zoom_in|ken_burns_classic|organic|organic_v2 [--outDir /tmp/kenburns]'
    );
    process.exit(1);
  }

  const effect = resolveEffect(args.effect);
  const duration = Math.max(1, toNumber(args.seconds, 5));
  const width = Math.max(320, Math.floor(toNumber(args.width, 1920)));
  const height = Math.max(180, Math.floor(toNumber(args.height, 1080)));
  const fps = Math.max(1, Math.floor(toNumber(args.fps, VIDEO_FPS)));
  const frameCount = Math.max(2, Math.round(duration * fps));
  const outDir = String(args.outDir || path.join('/tmp', 'storyflow-kenburns-repro'));
  await fsp.mkdir(outDir, { recursive: true });
  const output = path.join(outDir, `kenburns-${effect}.mp4`);

  const coverWidth = Math.round(width * 1.2);
  const coverHeight = Math.round(height * 1.2);
  const filterGraph = buildFilterGraph({
    effect,
    frameCount,
    width,
    height,
    coverWidth,
    coverHeight,
  });

  const renderArgs = [
    '-y',
    '-loglevel',
    'info',
    '-stats',
    '-i',
    input,
    '-filter_complex',
    filterGraph,
    '-map',
    '[vout]',
    '-r:v:0',
    String(fps),
    '-fps_mode:v:0',
    'cfr',
    '-threads',
    '1',
    '-pix_fmt',
    'yuv420p',
    '-c:v',
    'libx264',
    '-preset',
    'superfast',
    '-frames:v',
    String(frameCount),
    output,
  ];

  const renderResult = await runFfmpeg(renderArgs);
  const mediaInfo = await probeMediaInfo(output);

  const summary = {
    effect,
    output,
    expectedDurationSeconds: duration,
    durationSeconds: Number(mediaInfo.durationSeconds.toFixed(3)),
    fps: mediaInfo.fps,
    frameCount,
    dup: renderResult.dup,
    drop: renderResult.drop,
  };

  console.log(JSON.stringify(summary, null, 2));
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
