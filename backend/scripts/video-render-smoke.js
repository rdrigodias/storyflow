#!/usr/bin/env node

const { randomUUID } = require('node:crypto');

const TEST_IMAGE_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/5qkAAAAASUVORK5CYII=';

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

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function toBoolean(value, fallback = false) {
  if (value == null) return fallback;
  const raw = String(value).trim().toLowerCase();
  if (['1', 'true', 'yes', 'y', 'on'].includes(raw)) return true;
  if (['0', 'false', 'no', 'n', 'off'].includes(raw)) return false;
  return fallback;
}

function toInteger(value, fallback) {
  const parsed = Number(value);
  return Number.isInteger(parsed) ? parsed : fallback;
}

function normalizeBaseUrl(value) {
  const raw = String(value || 'http://127.0.0.1:3001').trim();
  return raw.replace(/\/+$/, '');
}

function normalizeResolution(value) {
  return value === '1080p' ? '1080p' : '720p';
}

function normalizeString(value) {
  const raw = String(value || '').trim();
  return raw.length > 0 ? raw : null;
}

function normalizeOutputMode(value) {
  if (value === 'clips_only') return 'clips_only';
  if (value === 'video_and_clips') return 'video_and_clips';
  return 'video_only';
}

function buildSilentWavDataUrl(durationSeconds = 1.2, sampleRate = 8000) {
  const channels = 1;
  const bitsPerSample = 16;
  const bytesPerSample = bitsPerSample / 8;
  const sampleCount = Math.max(1, Math.floor(durationSeconds * sampleRate));
  const dataSize = sampleCount * channels * bytesPerSample;
  const buffer = Buffer.alloc(44 + dataSize);

  buffer.write('RIFF', 0);
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write('WAVE', 8);
  buffer.write('fmt ', 12);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(channels, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * channels * bytesPerSample, 28);
  buffer.writeUInt16LE(channels * bytesPerSample, 32);
  buffer.writeUInt16LE(bitsPerSample, 34);
  buffer.write('data', 36);
  buffer.writeUInt32LE(dataSize, 40);

  return `data:audio/wav;base64,${buffer.toString('base64')}`;
}

async function parseJsonSafe(response) {
  const text = await response.text();
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    return {};
  }
}

async function requestJson(baseUrl, endpoint, method, token, body) {
  const response = await fetch(`${baseUrl}${endpoint}`, {
    method,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body != null ? { 'content-type': 'application/json' } : {}),
    },
    ...(body != null ? { body: JSON.stringify(body) } : {}),
  });

  const payload = await parseJsonSafe(response);
  return { response, payload };
}

async function resolveAuthToken(baseUrl, args) {
  const explicitToken = normalizeString(args.token);
  if (explicitToken) return explicitToken;

  const email = normalizeString(args.email);
  const password = normalizeString(args.password);
  if (!email || !password) {
    throw new Error(
      'Forneça --token ou --email/--password para autenticação no smoke test.'
    );
  }

  const login = await requestJson(baseUrl, '/login', 'POST', null, { email, password });
  if (!login.response.ok || !login.payload?.token) {
    throw new Error(
      `Falha no login (${login.response.status}): ${login.payload?.error || login.payload?.message || 'sem detalhe'}`
    );
  }

  return String(login.payload.token);
}

async function createProject(baseUrl, token) {
  const createPayload = {
    title: `Smoke Render ${new Date().toISOString()} ${randomUUID().slice(0, 8)}`,
  };
  const created = await requestJson(baseUrl, '/projects', 'POST', token, createPayload);
  if (!created.response.ok || !created.payload?.id) {
    throw new Error(
      `Falha ao criar projeto (${created.response.status}): ${created.payload?.error || created.payload?.message || 'sem detalhe'}`
    );
  }
  return String(created.payload.id);
}

async function waitForVideoJobResult(baseUrl, token, jobId, timeoutMs) {
  const timeoutAt = Date.now() + timeoutMs;

  while (Date.now() < timeoutAt) {
    const result = await requestJson(baseUrl, `/video/jobs/${jobId}/result`, 'GET', token);
    const status = result.response.status;
    const body = result.payload || {};

    if (status === 202 || body.status === 'running') {
      await sleep(1500);
      continue;
    }

    return result;
  }

  throw new Error(`Timeout aguardando resultado do job de vídeo ${jobId}.`);
}

function resolveDownloadUrl(baseUrl, resultBody) {
  if (typeof resultBody?.downloadUrl === 'string' && resultBody.downloadUrl.length > 0) {
    if (/^https?:\/\//i.test(resultBody.downloadUrl)) {
      return resultBody.downloadUrl;
    }
    return `${baseUrl}${resultBody.downloadUrl}`;
  }

  if (typeof resultBody?.downloadPath !== 'string' || resultBody.downloadPath.length === 0) {
    throw new Error('Resultado do job sem downloadPath/downloadUrl.');
  }

  const separator = resultBody.downloadPath.includes('?') ? '&' : '?';
  const tokenSuffix =
    typeof resultBody?.downloadToken === 'string' && resultBody.downloadToken.length > 0
      ? `${separator}token=${encodeURIComponent(resultBody.downloadToken)}`
      : '';
  return `${baseUrl}${resultBody.downloadPath}${tokenSuffix}`;
}

function resolveOutputDownloadUrl(baseUrl, output, fallbackToken) {
  if (typeof output?.downloadUrl === 'string' && output.downloadUrl.length > 0) {
    if (/^https?:\/\//i.test(output.downloadUrl)) return output.downloadUrl;
    return `${baseUrl}${output.downloadUrl}`;
  }

  if (typeof output?.downloadPath !== 'string' || output.downloadPath.length === 0) {
    throw new Error('Output sem downloadPath/downloadUrl.');
  }

  const separator = output.downloadPath.includes('?') ? '&' : '?';
  const token =
    (typeof output?.downloadToken === 'string' && output.downloadToken.length > 0
      ? output.downloadToken
      : typeof fallbackToken === 'string' && fallbackToken.length > 0
        ? fallbackToken
        : '') || '';
  const tokenSuffix = token ? `${separator}token=${encodeURIComponent(token)}` : '';
  return `${baseUrl}${output.downloadPath}${tokenSuffix}`;
}

async function downloadBinary(downloadUrl, token, expectedContentTypeContains) {
  const response = await fetch(downloadUrl, {
    method: 'GET',
    headers: token ? { authorization: `Bearer ${token}` } : {},
  });
  if (!response.ok) {
    const body = await parseJsonSafe(response);
    throw new Error(
      `Falha no download (${response.status}) ${body?.error || body?.message || ''}`.trim()
    );
  }

  const contentType = response.headers.get('content-type') || '';
  if (!contentType.includes(expectedContentTypeContains)) {
    throw new Error(`Content-Type inválido no download: ${contentType}`);
  }

  const fileBytes = Buffer.from(await response.arrayBuffer());
  if (fileBytes.length === 0) {
    throw new Error('Arquivo de vídeo vazio.');
  }

  return {
    contentType,
    sizeBytes: fileBytes.length,
  };
}

async function expectBlockedDownload(downloadUrl, token, expectedStatus) {
  const response = await fetch(downloadUrl, {
    method: 'GET',
    headers: token ? { authorization: `Bearer ${token}` } : {},
  });
  if (response.status !== expectedStatus) {
    const body = await parseJsonSafe(response);
    throw new Error(
      `Download deveria falhar com ${expectedStatus}, retornou ${response.status}: ${body?.error || body?.message || 'sem detalhe'}`
    );
  }
}

function buildClipScenarios() {
  return [
    { label: 'clips_none_without_audio', motionEffect: 'none', withAudio: false },
    { label: 'clips_kenburns_without_audio', motionEffect: 'ken_burns_classic', withAudio: false },
    { label: 'clips_none_with_audio', motionEffect: 'none', withAudio: true },
    { label: 'clips_kenburns_with_audio', motionEffect: 'ken_burns_classic', withAudio: true },
  ];
}

function buildOutputModeScenarios() {
  return [
    {
      label: 'output_mode_video_only',
      motionEffect: 'none',
      withAudio: false,
      outputMode: 'video_only',
      expectVideo: true,
      expectClips: false,
    },
    {
      label: 'output_mode_clips_only',
      motionEffect: 'ken_burns_classic',
      withAudio: false,
      outputMode: 'clips_only',
      expectVideo: false,
      expectClips: true,
    },
    {
      label: 'output_mode_video_and_clips',
      motionEffect: 'none',
      withAudio: false,
      outputMode: 'video_and_clips',
      expectVideo: true,
      expectClips: true,
    },
  ];
}

function buildScenesForMotion(motionEffect) {
  return [
    {
      sceneNumber: 1,
      durationSeconds: 0.8,
      imageUrl: TEST_IMAGE_DATA_URL,
      motionEffect,
    },
    {
      sceneNumber: 2,
      durationSeconds: 1.0,
      imageUrl: TEST_IMAGE_DATA_URL,
      motionEffect,
    },
  ];
}

async function runVideoScenario({
  baseUrl,
  token,
  timeoutMs,
  scenario,
  resolution,
  pipeline,
  projectId,
}) {
  const startedAt = Date.now();

  const startPayload = {
    projectId: projectId || undefined,
    pipeline,
    outputMode: scenario.outputMode ? normalizeOutputMode(scenario.outputMode) : undefined,
    fps: 25,
    resolution,
    motionEffect: scenario.motionEffect,
    scenes:
      pipeline === 'legacy'
        ? [
            {
              sceneNumber: 1,
              durationSeconds: 0.8,
              imageUrl: TEST_IMAGE_DATA_URL,
              motionEffect: 'zoom_in',
            },
            {
              sceneNumber: 2,
              durationSeconds: 1.0,
              imageUrl: TEST_IMAGE_DATA_URL,
              motionEffect: 'organic',
            },
          ]
        : buildScenesForMotion(scenario.motionEffect),
    ...(scenario.withAudio ? { audioDataUrl: buildSilentWavDataUrl(1.2) } : {}),
  };

  const started = await requestJson(baseUrl, '/video/render/start', 'POST', token, startPayload);
  if (!started.response.ok || !started.payload?.jobId) {
    throw new Error(
      `${scenario.label}: falha ao iniciar (${started.response.status}) ${started.payload?.error || started.payload?.message || ''}`.trim()
    );
  }

  const jobId = String(started.payload.jobId);
  const finalResult = await waitForVideoJobResult(baseUrl, token, jobId, timeoutMs);
  if (finalResult.response.status !== 200 || finalResult.payload?.status !== 'completed') {
    throw new Error(
      `${scenario.label}: job não concluiu (${finalResult.response.status}) ${finalResult.payload?.error || finalResult.payload?.message || ''}`.trim()
    );
  }

  let videoDownloadBytes = null;
  let clipsDownloadBytes = null;
  const outputVideo = finalResult.payload?.outputs?.video || null;
  const outputClips = finalResult.payload?.outputs?.clips || null;
  const expectedVideo = scenario.expectVideo ?? true;
  const expectedClips = scenario.expectClips ?? false;

  if (expectedVideo) {
    const videoDownloadUrl = outputVideo
      ? resolveOutputDownloadUrl(baseUrl, outputVideo, finalResult.payload?.downloadToken)
      : resolveDownloadUrl(baseUrl, finalResult.payload);
    const downloadedVideo = await downloadBinary(videoDownloadUrl, token, 'video/mp4');
    videoDownloadBytes = downloadedVideo.sizeBytes;
  } else {
    const tokenSuffix =
      typeof finalResult.payload?.downloadToken === 'string' && finalResult.payload.downloadToken.length > 0
        ? `?token=${encodeURIComponent(finalResult.payload.downloadToken)}`
        : '';
    const blockedVideoUrl = `${baseUrl}/video/jobs/${jobId}/download${tokenSuffix}`;
    await expectBlockedDownload(blockedVideoUrl, token, 409);
  }

  if (expectedClips) {
    if (!outputClips) {
      throw new Error(`${scenario.label}: outputs.clips ausente no resultado.`);
    }
    const clipsDownloadUrl = resolveOutputDownloadUrl(
      baseUrl,
      outputClips,
      finalResult.payload?.downloadToken
    );
    const downloadedClips = await downloadBinary(clipsDownloadUrl, token, 'application/zip');
    clipsDownloadBytes = downloadedClips.sizeBytes;
  } else if (scenario.outputMode) {
    const tokenSuffix =
      typeof finalResult.payload?.downloadToken === 'string' && finalResult.payload.downloadToken.length > 0
        ? `?token=${encodeURIComponent(finalResult.payload.downloadToken)}`
        : '';
    const blockedClipsUrl = `${baseUrl}/video/jobs/${jobId}/clips/download${tokenSuffix}`;
    await expectBlockedDownload(blockedClipsUrl, token, 409);
  }

  return {
    label: scenario.label,
    pipeline,
    outputMode: scenario.outputMode || null,
    motionEffect: scenario.motionEffect,
    withAudio: !!scenario.withAudio,
    jobId,
    videoDownloadBytes,
    clipsDownloadBytes,
    durationMs: Date.now() - startedAt,
  };
}

function printUsage() {
  console.log(
    [
      'Uso:',
      '  node scripts/video-render-smoke.js --baseUrl http://127.0.0.1:3001 --token <jwt>',
      '  node scripts/video-render-smoke.js --baseUrl https://api.seudominio.com --email user@x.com --password secret',
      '',
      'Opções:',
      '  --baseUrl <url>             API base URL (default: http://127.0.0.1:3001)',
      '  --token <jwt>               Token JWT já emitido pelo backend',
      '  --email <email>             Login via /login (alternativa ao token)',
      '  --password <password>       Senha do login',
      '  --resolution 720p|1080p     Resolução (default: 720p)',
      '  --timeoutMs <ms>            Timeout por cenário (default: 600000)',
      '  --legacy true|false         Inclui cenário legacy com zoom_in/organic (default: true)',
      '  --outputModes true|false    Inclui cenários de outputMode (default: true)',
      '  --projectId <uuid>          Reusa projeto existente (opcional)',
      '  --createProject true|false  Cria projeto novo quando projectId não for informado (default: true)',
      '',
      'Saída:',
      '  JSON com cenários executados, jobId e bytes de download.',
    ].join('\n')
  );
}

async function main() {
  const args = parseArgs(process.argv);
  if (toBoolean(args.help, false)) {
    printUsage();
    return;
  }

  const baseUrl = normalizeBaseUrl(args.baseUrl);
  const resolution = normalizeResolution(args.resolution);
  const timeoutMs = Math.max(30_000, toInteger(args.timeoutMs, 600_000));
  const includeLegacy = toBoolean(args.legacy, true);
  const includeOutputModes = toBoolean(args.outputModes, true);
  const shouldCreateProject = toBoolean(args.createProject, true);

  const token = await resolveAuthToken(baseUrl, args);

  let projectId = normalizeString(args.projectId);
  if (!projectId && shouldCreateProject) {
    projectId = await createProject(baseUrl, token);
  }

  const results = [];

  for (const scenario of buildClipScenarios()) {
    const summary = await runVideoScenario({
      baseUrl,
      token,
      timeoutMs,
      scenario,
      resolution,
      pipeline: 'clips',
      projectId,
    });
    results.push(summary);
  }

  if (includeOutputModes) {
    for (const outputScenario of buildOutputModeScenarios()) {
      const outputSummary = await runVideoScenario({
        baseUrl,
        token,
        timeoutMs,
        scenario: outputScenario,
        resolution,
        pipeline: 'clips',
        projectId,
      });
      results.push(outputSummary);
    }
  }

  if (includeLegacy) {
    const legacySummary = await runVideoScenario({
      baseUrl,
      token,
      timeoutMs,
      scenario: {
        label: 'legacy_zoom_organic',
        motionEffect: 'zoom_in',
        withAudio: false,
      },
      resolution,
      pipeline: 'legacy',
      projectId,
    });
    results.push(legacySummary);
  }

  console.log(
    JSON.stringify(
      {
        ok: true,
        baseUrl,
        resolution,
        projectId: projectId || null,
        scenarioCount: results.length,
        results,
      },
      null,
      2
    )
  );
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
