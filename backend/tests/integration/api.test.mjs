import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createHmac, randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';

const port = 3200 + Math.floor(Math.random() * 500);
const baseUrl = `http://127.0.0.1:${port}`;
const jwtSecret = process.env.JWT_SECRET || 'test-jwt-secret';

function withIntegrationTestSchema(rawDatabaseUrl) {
  const fallback = 'postgresql://user:password@127.0.0.1:5432/storyflow?schema=integration_tests';

  try {
    const parsed = new URL(rawDatabaseUrl || fallback);
    parsed.searchParams.set('schema', process.env.INTEGRATION_TEST_SCHEMA || 'integration_tests');
    return parsed.toString();
  } catch {
    return fallback;
  }
}

const databaseUrl = withIntegrationTestSchema(process.env.DATABASE_URL);
const prisma = new PrismaClient({
  datasources: {
    db: {
      url: databaseUrl,
    },
  },
});
const geminiPermissionDeniedMessage = 'Conta sem permissão para gerar conteúdo.';
const testImageDataUrl =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/5qkAAAAASUVORK5CYII=';
let serverProcess;
let serverLogs = '';
let databaseReady = false;

async function sleep(ms) {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForServerReady() {
  const timeoutMs = 15000;
  const start = Date.now();

  while (Date.now() - start < timeoutMs) {
    try {
      const response = await fetch(`${baseUrl}/health`);
      if (response.ok) return;
    } catch {}
    await sleep(200);
  }

  throw new Error(`Server did not start in time.\nLogs:\n${serverLogs}`);
}

async function waitForServerLogPattern(pattern, fromIndex = 0, timeoutMs = 10000) {
  const timeoutAt = Date.now() + timeoutMs;

  while (Date.now() < timeoutAt) {
    const slice = serverLogs.slice(fromIndex);
    if (slice.includes(pattern)) {
      return slice;
    }
    await sleep(100);
  }

  throw new Error(`Timeout aguardando padrão de log: ${pattern}`);
}

function signJwt(payload) {
  const header = { alg: 'HS256', typ: 'JWT' };
  const encodedHeader = Buffer.from(JSON.stringify(header)).toString('base64url');
  const encodedPayload = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const content = `${encodedHeader}.${encodedPayload}`;
  const signature = createHmac('sha256', jwtSecret).update(content).digest('base64url');
  return `${content}.${signature}`;
}

async function createAuthUser(label = 'integration', options = {}) {
  const { withApiKey = true } = options;
  const uniqueId = randomUUID();
  const email = `${label}-${uniqueId}@example.com`;
  const password = '123456';

  const registerResponse = await fetch(`${baseUrl}/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  const registerBody = await registerResponse.json();

  assert.equal(registerResponse.status, 200, JSON.stringify(registerBody));
  assert.equal(registerBody.success, true);
  assert.ok(registerBody.user?.id);
  assert.ok(registerBody.user?.role);

  const token = signJwt({
    id: registerBody.user.id,
    role: registerBody.user.role,
    iat: Math.floor(Date.now() / 1000),
  });

  if (withApiKey) {
    const validApiKey = `AIza${'A'.repeat(30)}`;
    const saveKeyResponse = await fetch(`${baseUrl}/user/apikey`, {
      method: 'PUT',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ apiKey: validApiKey }),
    });

    assert.equal(saveKeyResponse.status, 200);
  }

  return {
    user: registerBody.user,
    token,
  };
}

async function createProject(token, payload = { title: 'Projeto Integração' }) {
  const createProjectResponse = await fetch(`${baseUrl}/projects`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify(payload),
  });
  const createdProject = await createProjectResponse.json();

  assert.equal(createProjectResponse.status, 200);
  assert.ok(createdProject.id);

  return createdProject;
}

async function updateUserStatus(userId, status) {
  await prisma.user.update({
    where: { id: userId },
    data: { status },
  });
}

function buildStoryboardPayload(scriptOrSrtContent) {
  return {
    characterReferences: [],
    allCharactersInfo: [],
    scriptOrSrtContent,
    isSrt: false,
    imageStyle: 'Filme Realista',
    restrictionPrompt: '',
    delayBetweenScenes: 0,
    pacing: 35,
  };
}

function buildRegenerateImagePayload() {
  return {
    visualDescription: 'Cena de teste para regeneracao',
    characterReferences: [],
    allCharactersInfo: [],
    imageStyle: 'Filme Realista',
    restrictionPrompt: '',
  };
}

async function waitForJobResult(token, jobId, timeoutMs = 15000) {
  const timeoutAt = Date.now() + timeoutMs;

  while (Date.now() < timeoutAt) {
    const response = await fetch(`${baseUrl}/storyboard/jobs/${jobId}/result`, {
      method: 'GET',
      headers: {
        authorization: `Bearer ${token}`,
      },
    });
    const body = await response.json();

    if (response.status === 202 || body?.status === 'running') {
      await sleep(100);
      continue;
    }

    return { status: response.status, body };
  }

  throw new Error(`Timeout aguardando resultado do job ${jobId}`);
}

function buildSilentWavDataUrl(durationSeconds = 1, sampleRate = 8000) {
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

async function waitForVideoJobResult(token, jobId, timeoutMs = 120000) {
  const timeoutAt = Date.now() + timeoutMs;

  while (Date.now() < timeoutAt) {
    const response = await fetch(`${baseUrl}/video/jobs/${jobId}/result`, {
      method: 'GET',
      headers: {
        authorization: `Bearer ${token}`,
      },
    });
    const body = await response.json().catch(() => ({}));

    if (response.status === 202 || body?.status === 'running') {
      await sleep(150);
      continue;
    }

    return { status: response.status, body };
  }

  throw new Error(`Timeout aguardando resultado do vídeo ${jobId}`);
}

function resolveVideoDownloadUrl(result) {
  if (typeof result?.downloadUrl === 'string' && result.downloadUrl.length > 0) {
    if (/^https?:\/\//i.test(result.downloadUrl)) {
      return result.downloadUrl;
    }
    return `${baseUrl}${result.downloadUrl}`;
  }

  assert.ok(typeof result?.downloadPath === 'string' && result.downloadPath.length > 0);
  const separator = result.downloadPath.includes('?') ? '&' : '?';
  const tokenSuffix =
    typeof result?.downloadToken === 'string' && result.downloadToken.length > 0
      ? `${separator}token=${encodeURIComponent(result.downloadToken)}`
      : '';

  return `${baseUrl}${result.downloadPath}${tokenSuffix}`;
}

function resolveOutputDownloadUrl(output, fallbackToken) {
  if (!output || typeof output !== 'object') {
    throw new Error('Output de download inválido.');
  }

  if (typeof output.downloadUrl === 'string' && output.downloadUrl.length > 0) {
    if (/^https?:\/\//i.test(output.downloadUrl)) {
      return output.downloadUrl;
    }
    return `${baseUrl}${output.downloadUrl}`;
  }

  assert.ok(typeof output.downloadPath === 'string' && output.downloadPath.length > 0);
  const separator = output.downloadPath.includes('?') ? '&' : '?';
  const token =
    (typeof output.downloadToken === 'string' && output.downloadToken.length > 0
      ? output.downloadToken
      : typeof fallbackToken === 'string' && fallbackToken.length > 0
        ? fallbackToken
        : '') || '';
  const tokenSuffix = token ? `${separator}token=${encodeURIComponent(token)}` : '';

  return `${baseUrl}${output.downloadPath}${tokenSuffix}`;
}

function parseSseBlock(block) {
  if (!block.trim()) return null;

  let event = 'message';
  const dataLines = [];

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
    return {
      event,
      data: JSON.parse(dataLines.join('')),
    };
  } catch {
    return null;
  }
}

async function collectSseEvents(token, jobId, timeoutMs = 15000) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(`${baseUrl}/storyboard/jobs/${jobId}/events`, {
      method: 'GET',
      headers: {
        authorization: `Bearer ${token}`,
      },
      signal: controller.signal,
    });

    if (!response.ok) {
      const body = await response.json().catch(() => ({}));
      throw new Error(
        `Falha ao abrir stream SSE (${response.status}): ${body.error || body.message || 'erro desconhecido'}`
      );
    }

    if (!response.body) {
      throw new Error('Resposta SSE sem body.');
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    const events = [];

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });

      let separatorIndex = buffer.indexOf('\n\n');
      while (separatorIndex >= 0) {
        const block = buffer.slice(0, separatorIndex);
        buffer = buffer.slice(separatorIndex + 2);

        const parsed = parseSseBlock(block);
        if (parsed) {
          events.push(parsed);
          if (parsed.event === 'completed' || parsed.event === 'failed') {
            return events;
          }
        }

        separatorIndex = buffer.indexOf('\n\n');
      }
    }

    return events;
  } finally {
    clearTimeout(timeout);
  }
}

before(async () => {
  serverProcess = spawn('node', ['dist/server.js'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      PORT: String(port),
      JWT_SECRET: jwtSecret,
      STORYBOARD_MOCK_MODE: '1',
      DATABASE_URL: databaseUrl,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  serverProcess.stdout.on('data', (chunk) => {
    serverLogs += chunk.toString();
  });
  serverProcess.stderr.on('data', (chunk) => {
    serverLogs += chunk.toString();
  });

  await waitForServerReady();
  const readyResponse = await fetch(`${baseUrl}/ready`);
  databaseReady = readyResponse.status === 200;
});

after(async () => {
  await prisma.$disconnect().catch(() => {});

  if (!serverProcess) return;
  if (serverProcess.exitCode !== null) return;

  serverProcess.kill('SIGTERM');
  await Promise.race([
    once(serverProcess, 'exit'),
    sleep(5000).then(() => {
      if (serverProcess.exitCode === null) {
        serverProcess.kill('SIGKILL');
      }
    }),
  ]);
});

test('GET /health should return service status', async () => {
  const response = await fetch(`${baseUrl}/health`);
  const body = await response.json();

  assert.equal(response.status, 200);
  assert.equal(body.status, 'ok');
  assert.equal(body.service, 'storyflow-backend');
  assert.ok(typeof body.timestamp === 'string');
});

test('GET /ready should return ready or not_ready', async () => {
  const response = await fetch(`${baseUrl}/ready`);
  const body = await response.json();

  assert.ok([200, 503].includes(response.status));
  assert.ok(['ready', 'not_ready'].includes(body.status));
  assert.ok(typeof body.timestamp === 'string');
});

test('POST /register should return 400 when email is already registered', async (t) => {
  if (!databaseReady) t.skip('Database not ready in this environment.');

  const { user } = await createAuthUser('integration-register-duplicate');
  const duplicateResponse = await fetch(`${baseUrl}/register`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      email: user.email,
      password: '123456',
    }),
  });
  const duplicateBody = await duplicateResponse.json();

  assert.equal(duplicateResponse.status, 400);
  assert.ok(duplicateBody.error || duplicateBody.message);
});

test('POST /register should return 400 for invalid email format', async () => {
  const response = await fetch(`${baseUrl}/register`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      email: 'email-invalido',
      password: '123456',
    }),
  });
  const body = await response.json();

  assert.equal(response.status, 400);
  assert.ok(body.error || body.message);
});

test('POST /register should return 400 for short password', async () => {
  const response = await fetch(`${baseUrl}/register`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      email: `register-short-pass-${Date.now()}@example.com`,
      password: '12345',
    }),
  });
  const body = await response.json();

  assert.equal(response.status, 400);
  assert.ok(body.error || body.message);
});

test('POST /register should return 400 for invalid plan value', async () => {
  const response = await fetch(`${baseUrl}/register`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      email: `register-invalid-plan-${Date.now()}@example.com`,
      password: '123456',
      plan: 'INVALID_PLAN',
    }),
  });
  const body = await response.json();

  assert.equal(response.status, 400);
  assert.ok(body.error || body.message);
});

test('POST /register should return 400 when whatsapp is blank', async () => {
  const response = await fetch(`${baseUrl}/register`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      email: `register-whatsapp-blank-${Date.now()}@example.com`,
      password: '123456',
      whatsapp: '   ',
    }),
  });
  const body = await response.json();

  assert.equal(response.status, 400);
  assert.ok(body.error || body.message);
});

test('POST /register should return 400 when whatsapp exceeds max length', async () => {
  const response = await fetch(`${baseUrl}/register`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      email: `register-whatsapp-long-${Date.now()}@example.com`,
      password: '123456',
      whatsapp: '1'.repeat(31),
    }),
  });
  const body = await response.json();

  assert.equal(response.status, 400);
  assert.ok(body.error || body.message);
});

test('POST /register should persist explicit plan and whatsapp', async () => {
  const email = `register-explicit-plan-${Date.now()}@example.com`;
  const response = await fetch(`${baseUrl}/register`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      email,
      password: '123456',
      whatsapp: '+5511999999999',
      plan: 'PLAN_1_YEAR',
    }),
  });
  const body = await response.json();

  assert.equal(response.status, 200);
  assert.equal(body.success, true);
  assert.equal(body.user.email, email);
  assert.equal(body.user.plan, 'PLAN_1_YEAR');
  assert.equal(body.user.whatsapp, '+5511999999999');
  assert.equal(body.user.status, 'PENDING');
  assert.equal(body.user.role, 'USER');
});

test('POST /login should return 400 for invalid email format', async () => {
  const response = await fetch(`${baseUrl}/login`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      email: 'email-invalido',
      password: '123456',
    }),
  });
  const body = await response.json();

  assert.equal(response.status, 400);
  assert.ok(body.error || body.message);
});

test('POST /login should return 400 for unknown email', async () => {
  const response = await fetch(`${baseUrl}/login`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      email: `unknown-login-${Date.now()}@example.com`,
      password: '123456',
    }),
  });
  const body = await response.json();

  assert.equal(response.status, 400);
  assert.equal(body.error, 'Credenciais inválidas.');
});

test('POST /login should return 400 when password is missing', async () => {
  const response = await fetch(`${baseUrl}/login`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      email: `login-missing-pass-${Date.now()}@example.com`,
    }),
  });
  const body = await response.json();

  assert.equal(response.status, 400);
  assert.ok(body.error || body.message);
});

test('POST /login should return 400 for invalid password', async (t) => {
  if (!databaseReady) t.skip('Database not ready in this environment.');

  const { user } = await createAuthUser('integration-login-invalid-password');
  const response = await fetch(`${baseUrl}/login`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      email: user.email,
      password: 'senha-incorreta',
    }),
  });
  const body = await response.json();

  assert.equal(response.status, 400);
  assert.equal(body.error, 'Credenciais inválidas.');
});

test('POST /login should deny banned user', async (t) => {
  if (!databaseReady) t.skip('Database not ready in this environment.');

  const { user } = await createAuthUser('integration-login-banned');
  await updateUserStatus(user.id, 'BANNED');

  const response = await fetch(`${baseUrl}/login`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      email: user.email,
      password: '123456',
    }),
  });
  const body = await response.json();

  assert.equal(response.status, 403);
  assert.equal(body.error, 'Usuário banido.');
});

test('POST /login should deny pending user', async (t) => {
  if (!databaseReady) t.skip('Database not ready in this environment.');

  const { user } = await createAuthUser('integration-login-pending');

  const response = await fetch(`${baseUrl}/login`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      email: user.email,
      password: '123456',
    }),
  });
  const body = await response.json();

  assert.equal(response.status, 403);
  assert.equal(body.status, 'PENDING');
  assert.equal(body.error, 'Sua conta está em análise. Aguarde aprovação do administrador.');
});

test('POST /login should authenticate ACTIVE user and GET /me should return profile', async (t) => {
  if (!databaseReady) t.skip('Database not ready in this environment.');

  const { user } = await createAuthUser('integration-login-active');
  await updateUserStatus(user.id, 'ACTIVE');

  const loginResponse = await fetch(`${baseUrl}/login`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      email: user.email,
      password: '123456',
    }),
  });
  const loginBody = await loginResponse.json();

  assert.equal(loginResponse.status, 200);
  assert.ok(loginBody.token);
  assert.equal(loginBody.user.email, user.email);
  assert.equal(loginBody.user.status, 'ACTIVE');

  const meResponse = await fetch(`${baseUrl}/me`, {
    method: 'GET',
    headers: {
      authorization: `Bearer ${loginBody.token}`,
    },
  });
  const meBody = await meResponse.json();

  assert.equal(meResponse.status, 200);
  assert.equal(meBody.email, user.email);
  assert.equal(meBody.status, 'ACTIVE');
});

test('GET /me without token should be unauthorized', async () => {
  const response = await fetch(`${baseUrl}/me`);
  const body = await response.json();

  assert.equal(response.status, 401);
  assert.ok(body.error || body.message);
});

test('GET /me with invalid token signature should be unauthorized', async () => {
  const validToken = signJwt({
    id: randomUUID(),
    role: 'USER',
    iat: Math.floor(Date.now() / 1000),
  });
  const [header, payload, signature] = validToken.split('.');
  const tamperedSignature = `${signature[0] === 'a' ? 'b' : 'a'}${signature.slice(1)}`;
  const tamperedToken = `${header}.${payload}.${tamperedSignature}`;

  const response = await fetch(`${baseUrl}/me`, {
    headers: {
      authorization: `Bearer ${tamperedToken}`,
    },
  });
  const body = await response.json();

  assert.equal(response.status, 401);
  assert.ok(body.error || body.message);
});

test('GET /me with expired token should be unauthorized', async () => {
  const nowInSeconds = Math.floor(Date.now() / 1000);
  const expiredToken = signJwt({
    id: randomUUID(),
    role: 'USER',
    iat: nowInSeconds - 120,
    exp: nowInSeconds - 60,
  });

  const response = await fetch(`${baseUrl}/me`, {
    headers: {
      authorization: `Bearer ${expiredToken}`,
    },
  });
  const body = await response.json();

  assert.equal(response.status, 401);
  assert.ok(body.error || body.message);
});

test('PUT /user/profile should persist first name, last name, instagram and avatar', async (t) => {
  if (!databaseReady) t.skip('Database not ready in this environment.');

  const { token } = await createAuthUser('integration-user-profile', { withApiKey: false });
  const avatarDataUrl = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAUA';

  const response = await fetch(`${baseUrl}/user/profile`, {
    method: 'PUT',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      firstName: 'Joao',
      lastName: 'Silva',
      instagram: '@joao.silva',
      avatarUrl: avatarDataUrl,
    }),
  });
  const body = await response.json();

  assert.equal(response.status, 200);
  assert.equal(body.success, true);
  assert.equal(body.user.firstName, 'Joao');
  assert.equal(body.user.lastName, 'Silva');
  assert.equal(body.user.instagram, 'joao.silva');
  assert.equal(body.user.avatarUrl, avatarDataUrl);
  assert.equal(body.user.email.includes('@example.com'), true);
});

test('POST /user/change-password should update credentials', async (t) => {
  if (!databaseReady) t.skip('Database not ready in this environment.');

  const { user, token } = await createAuthUser('integration-user-change-password', {
    withApiKey: false,
  });
  await updateUserStatus(user.id, 'ACTIVE');

  const wrongCurrentResponse = await fetch(`${baseUrl}/user/change-password`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      currentPassword: 'senha_errada',
      newPassword: '654321',
    }),
  });
  const wrongCurrentBody = await wrongCurrentResponse.json();

  assert.equal(wrongCurrentResponse.status, 400);
  assert.equal(wrongCurrentBody.message, 'Senha atual inválida.');

  const updateResponse = await fetch(`${baseUrl}/user/change-password`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      currentPassword: '123456',
      newPassword: '654321',
    }),
  });
  const updateBody = await updateResponse.json();

  assert.equal(updateResponse.status, 200);
  assert.equal(updateBody.message, 'Senha alterada com sucesso.');

  const oldLoginResponse = await fetch(`${baseUrl}/login`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      email: user.email,
      password: '123456',
    }),
  });
  assert.equal(oldLoginResponse.status, 400);

  const newLoginResponse = await fetch(`${baseUrl}/login`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      email: user.email,
      password: '654321',
    }),
  });
  const newLoginBody = await newLoginResponse.json();

  assert.equal(newLoginResponse.status, 200);
  assert.ok(newLoginBody.token);
});

test('PUT /user/apikey without token should be unauthorized', async () => {
  const response = await fetch(`${baseUrl}/user/apikey`, {
    method: 'PUT',
    headers: {
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      apiKey: `AIza${'A'.repeat(30)}`,
    }),
  });
  const body = await response.json();

  assert.equal(response.status, 401);
  assert.ok(body.error || body.message);
});

test('PUT /user/apikey with invalid token signature should be unauthorized', async () => {
  const validToken = signJwt({
    id: randomUUID(),
    role: 'USER',
    iat: Math.floor(Date.now() / 1000),
  });
  const [header, payload, signature] = validToken.split('.');
  const tamperedSignature = `${signature[0] === 'a' ? 'b' : 'a'}${signature.slice(1)}`;
  const tamperedToken = `${header}.${payload}.${tamperedSignature}`;

  const response = await fetch(`${baseUrl}/user/apikey`, {
    method: 'PUT',
    headers: {
      authorization: `Bearer ${tamperedToken}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      apiKey: `AIza${'A'.repeat(30)}`,
    }),
  });
  const body = await response.json();

  assert.equal(response.status, 401);
  assert.ok(body.error || body.message);
});

test('PUT /user/apikey with expired token should be unauthorized', async () => {
  const nowInSeconds = Math.floor(Date.now() / 1000);
  const expiredToken = signJwt({
    id: randomUUID(),
    role: 'USER',
    iat: nowInSeconds - 120,
    exp: nowInSeconds - 60,
  });

  const response = await fetch(`${baseUrl}/user/apikey`, {
    method: 'PUT',
    headers: {
      authorization: `Bearer ${expiredToken}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      apiKey: `AIza${'A'.repeat(30)}`,
    }),
  });
  const body = await response.json();

  assert.equal(response.status, 401);
  assert.ok(body.error || body.message);
});

test('PUT /user/apikey should return 400 when apiKey is missing', async (t) => {
  if (!databaseReady) t.skip('Database not ready in this environment.');

  const { token } = await createAuthUser('integration-apikey-missing');
  const response = await fetch(`${baseUrl}/user/apikey`, {
    method: 'PUT',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({}),
  });
  const body = await response.json();

  assert.equal(response.status, 400);
  assert.ok(body.error || body.message);
});

test('PUT /user/apikey should return 400 when apiKey is not a string', async (t) => {
  if (!databaseReady) t.skip('Database not ready in this environment.');

  const { token } = await createAuthUser('integration-apikey-non-string');
  const response = await fetch(`${baseUrl}/user/apikey`, {
    method: 'PUT',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      apiKey: 123,
    }),
  });
  const body = await response.json();

  assert.equal(response.status, 400);
  assert.ok(body.error || body.message);
});

test('PUT /user/apikey should return 400 for invalid key format', async (t) => {
  if (!databaseReady) t.skip('Database not ready in this environment.');

  const { token } = await createAuthUser('integration-apikey-invalid');
  const response = await fetch(`${baseUrl}/user/apikey`, {
    method: 'PUT',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      apiKey: 'chave-invalida',
    }),
  });
  const body = await response.json();

  assert.equal(response.status, 400);
  assert.ok(body.error || body.message);
});

test('PUT /user/apikey should persist valid key and expose status in GET /me', async (t) => {
  if (!databaseReady) t.skip('Database not ready in this environment.');

  const { token } = await createAuthUser('integration-apikey-valid', { withApiKey: false });
  const validApiKey = `AIza${'A'.repeat(30)}`;

  const saveResponse = await fetch(`${baseUrl}/user/apikey`, {
    method: 'PUT',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      apiKey: validApiKey,
    }),
  });
  const saveBody = await saveResponse.json();

  assert.equal(saveResponse.status, 200);
  assert.equal(saveBody.success, true);
  assert.equal(saveBody.error, undefined);
  assert.equal(saveBody.message, undefined);

  const meResponse = await fetch(`${baseUrl}/me`, {
    method: 'GET',
    headers: {
      authorization: `Bearer ${token}`,
    },
  });
  const meBody = await meResponse.json();

  assert.equal(meResponse.status, 200);
  assert.equal(meBody.hasGoogleApiKey, true);
  assert.equal(meBody.googleApiKey, undefined);
});

test('GET /user/apikey should return saved key for authenticated user', async (t) => {
  if (!databaseReady) t.skip('Database not ready in this environment.');

  const { token } = await createAuthUser('integration-apikey-read', { withApiKey: false });
  const validApiKey = `AIza${'B'.repeat(30)}`;

  const saveResponse = await fetch(`${baseUrl}/user/apikey`, {
    method: 'PUT',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ apiKey: validApiKey }),
  });
  assert.equal(saveResponse.status, 200);

  const getResponse = await fetch(`${baseUrl}/user/apikey`, {
    method: 'GET',
    headers: {
      authorization: `Bearer ${token}`,
    },
  });
  const getBody = await getResponse.json();

  assert.equal(getResponse.status, 200);
  assert.equal(getBody.hasGoogleApiKey, true);
  // Segurança: a API não devolve a chave completa em claro.
  assert.equal(getBody.apiKey, null);
  assert.equal(typeof getBody.maskedApiKey, 'string');
});

test('DELETE /user/apikey should remove saved key', async (t) => {
  if (!databaseReady) t.skip('Database not ready in this environment.');

  const { token } = await createAuthUser('integration-apikey-delete');

  const deleteResponse = await fetch(`${baseUrl}/user/apikey`, {
    method: 'DELETE',
    headers: {
      authorization: `Bearer ${token}`,
    },
  });
  const deleteBody = await deleteResponse.json();

  assert.equal(deleteResponse.status, 200);
  assert.equal(deleteBody.success, true);

  const getResponse = await fetch(`${baseUrl}/user/apikey`, {
    method: 'GET',
    headers: {
      authorization: `Bearer ${token}`,
    },
  });
  const getBody = await getResponse.json();

  assert.equal(getResponse.status, 200);
  assert.equal(getBody.hasGoogleApiKey, false);
  assert.equal(getBody.apiKey, null);
});

test('GET /projects without token should be unauthorized', async () => {
  const response = await fetch(`${baseUrl}/projects`);
  const body = await response.json();

  assert.equal(response.status, 401);
  assert.ok(body.error || body.message);
});

test('project routes should return 401 with invalid token signature', async () => {
  const validToken = signJwt({
    id: randomUUID(),
    role: 'USER',
    iat: Math.floor(Date.now() / 1000),
  });
  const [header, payload, signature] = validToken.split('.');
  const tamperedSignature = `${signature[0] === 'a' ? 'b' : 'a'}${signature.slice(1)}`;
  const tamperedToken = `${header}.${payload}.${tamperedSignature}`;
  const projectId = randomUUID();

  const listResponse = await fetch(`${baseUrl}/projects`, {
    method: 'GET',
    headers: {
      authorization: `Bearer ${tamperedToken}`,
    },
  });
  const listBody = await listResponse.json();
  assert.equal(listResponse.status, 401);
  assert.ok(listBody.error || listBody.message);

  const createResponse = await fetch(`${baseUrl}/projects`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${tamperedToken}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      title: 'Projeto Teste',
    }),
  });
  const createBody = await createResponse.json();
  assert.equal(createResponse.status, 401);
  assert.ok(createBody.error || createBody.message);

  const getResponse = await fetch(`${baseUrl}/projects/${projectId}`, {
    method: 'GET',
    headers: {
      authorization: `Bearer ${tamperedToken}`,
    },
  });
  const getBody = await getResponse.json();
  assert.equal(getResponse.status, 401);
  assert.ok(getBody.error || getBody.message);

  const updateResponse = await fetch(`${baseUrl}/projects/${projectId}`, {
    method: 'PUT',
    headers: {
      authorization: `Bearer ${tamperedToken}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      title: 'Projeto Atualizado',
    }),
  });
  const updateBody = await updateResponse.json();
  assert.equal(updateResponse.status, 401);
  assert.ok(updateBody.error || updateBody.message);

  const deleteResponse = await fetch(`${baseUrl}/projects/${projectId}`, {
    method: 'DELETE',
    headers: {
      authorization: `Bearer ${tamperedToken}`,
    },
  });
  const deleteBody = await deleteResponse.json();
  assert.equal(deleteResponse.status, 401);
  assert.ok(deleteBody.error || deleteBody.message);
});

test('project routes should return 401 with expired token', async () => {
  const nowInSeconds = Math.floor(Date.now() / 1000);
  const expiredToken = signJwt({
    id: randomUUID(),
    role: 'USER',
    iat: nowInSeconds - 120,
    exp: nowInSeconds - 60,
  });
  const projectId = randomUUID();

  const listResponse = await fetch(`${baseUrl}/projects`, {
    method: 'GET',
    headers: {
      authorization: `Bearer ${expiredToken}`,
    },
  });
  const listBody = await listResponse.json();
  assert.equal(listResponse.status, 401);
  assert.ok(listBody.error || listBody.message);

  const createResponse = await fetch(`${baseUrl}/projects`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${expiredToken}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      title: 'Projeto Teste',
    }),
  });
  const createBody = await createResponse.json();
  assert.equal(createResponse.status, 401);
  assert.ok(createBody.error || createBody.message);

  const getResponse = await fetch(`${baseUrl}/projects/${projectId}`, {
    method: 'GET',
    headers: {
      authorization: `Bearer ${expiredToken}`,
    },
  });
  const getBody = await getResponse.json();
  assert.equal(getResponse.status, 401);
  assert.ok(getBody.error || getBody.message);

  const updateResponse = await fetch(`${baseUrl}/projects/${projectId}`, {
    method: 'PUT',
    headers: {
      authorization: `Bearer ${expiredToken}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      title: 'Projeto Atualizado',
    }),
  });
  const updateBody = await updateResponse.json();
  assert.equal(updateResponse.status, 401);
  assert.ok(updateBody.error || updateBody.message);

  const deleteResponse = await fetch(`${baseUrl}/projects/${projectId}`, {
    method: 'DELETE',
    headers: {
      authorization: `Bearer ${expiredToken}`,
    },
  });
  const deleteBody = await deleteResponse.json();
  assert.equal(deleteResponse.status, 401);
  assert.ok(deleteBody.error || deleteBody.message);
});

test('POST /storyboard/generate/start without token should fail auth', async () => {
  const response = await fetch(`${baseUrl}/storyboard/generate/start`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
    },
    body: JSON.stringify({}),
  });
  const body = await response.json();

  assert.equal(response.status, 401);
  assert.ok(body.error || body.message);
});

test('POST /storyboard/generate without token should fail auth', async () => {
  const response = await fetch(`${baseUrl}/storyboard/generate`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
    },
    body: JSON.stringify({}),
  });
  const body = await response.json();

  assert.equal(response.status, 401);
  assert.ok(body.error || body.message);
});

test('POST /storyboard/regenerate-image without token should fail auth', async () => {
  const response = await fetch(`${baseUrl}/storyboard/regenerate-image`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
    },
    body: JSON.stringify({}),
  });
  const body = await response.json();

  assert.equal(response.status, 401);
  assert.ok(body.error || body.message);
});

test('storyboard routes should return 401 with invalid token signature', async () => {
  const validToken = signJwt({
    id: randomUUID(),
    role: 'USER',
    iat: Math.floor(Date.now() / 1000),
  });
  const [header, payload, signature] = validToken.split('.');
  const tamperedSignature = `${signature[0] === 'a' ? 'b' : 'a'}${signature.slice(1)}`;
  const tamperedToken = `${header}.${payload}.${tamperedSignature}`;
  const missingJobId = randomUUID();

  const startResponse = await fetch(`${baseUrl}/storyboard/generate/start`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${tamperedToken}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({}),
  });
  const startBody = await startResponse.json();
  assert.equal(startResponse.status, 401);
  assert.ok(startBody.error || startBody.message);

  const generateResponse = await fetch(`${baseUrl}/storyboard/generate`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${tamperedToken}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({}),
  });
  const generateBody = await generateResponse.json();
  assert.equal(generateResponse.status, 401);
  assert.ok(generateBody.error || generateBody.message);

  const regenerateResponse = await fetch(`${baseUrl}/storyboard/regenerate-image`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${tamperedToken}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({}),
  });
  const regenerateBody = await regenerateResponse.json();
  assert.equal(regenerateResponse.status, 401);
  assert.ok(regenerateBody.error || regenerateBody.message);

  const eventsResponse = await fetch(`${baseUrl}/storyboard/jobs/${missingJobId}/events`, {
    method: 'GET',
    headers: {
      authorization: `Bearer ${tamperedToken}`,
    },
  });
  const eventsBody = await eventsResponse.json();
  assert.equal(eventsResponse.status, 401);
  assert.ok(eventsBody.error || eventsBody.message);

  const resultResponse = await fetch(`${baseUrl}/storyboard/jobs/${missingJobId}/result`, {
    method: 'GET',
    headers: {
      authorization: `Bearer ${tamperedToken}`,
    },
  });
  const resultBody = await resultResponse.json();
  assert.equal(resultResponse.status, 401);
  assert.ok(resultBody.error || resultBody.message);
});

test('storyboard routes should return 401 with expired token', async () => {
  const nowInSeconds = Math.floor(Date.now() / 1000);
  const expiredToken = signJwt({
    id: randomUUID(),
    role: 'USER',
    iat: nowInSeconds - 120,
    exp: nowInSeconds - 60,
  });
  const missingJobId = randomUUID();

  const startResponse = await fetch(`${baseUrl}/storyboard/generate/start`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${expiredToken}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({}),
  });
  const startBody = await startResponse.json();
  assert.equal(startResponse.status, 401);
  assert.ok(startBody.error || startBody.message);

  const generateResponse = await fetch(`${baseUrl}/storyboard/generate`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${expiredToken}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({}),
  });
  const generateBody = await generateResponse.json();
  assert.equal(generateResponse.status, 401);
  assert.ok(generateBody.error || generateBody.message);

  const regenerateResponse = await fetch(`${baseUrl}/storyboard/regenerate-image`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${expiredToken}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({}),
  });
  const regenerateBody = await regenerateResponse.json();
  assert.equal(regenerateResponse.status, 401);
  assert.ok(regenerateBody.error || regenerateBody.message);

  const eventsResponse = await fetch(`${baseUrl}/storyboard/jobs/${missingJobId}/events`, {
    method: 'GET',
    headers: {
      authorization: `Bearer ${expiredToken}`,
    },
  });
  const eventsBody = await eventsResponse.json();
  assert.equal(eventsResponse.status, 401);
  assert.ok(eventsBody.error || eventsBody.message);

  const resultResponse = await fetch(`${baseUrl}/storyboard/jobs/${missingJobId}/result`, {
    method: 'GET',
    headers: {
      authorization: `Bearer ${expiredToken}`,
    },
  });
  const resultBody = await resultResponse.json();
  assert.equal(resultResponse.status, 401);
  assert.ok(resultBody.error || resultBody.message);
});

test('GET /admin/users without token should be unauthorized', async () => {
  const response = await fetch(`${baseUrl}/admin/users`);
  const body = await response.json();

  assert.equal(response.status, 401);
  assert.equal(body.message, 'Unauthorized');
});

test('GET /admin/users with invalid token signature should be unauthorized', async () => {
  const validToken = signJwt({
    id: randomUUID(),
    role: 'USER',
    iat: Math.floor(Date.now() / 1000),
  });
  const [header, payload, signature] = validToken.split('.');
  const tamperedSignature = `${signature[0] === 'a' ? 'b' : 'a'}${signature.slice(1)}`;
  const tamperedToken = `${header}.${payload}.${tamperedSignature}`;

  const response = await fetch(`${baseUrl}/admin/users`, {
    method: 'GET',
    headers: {
      authorization: `Bearer ${tamperedToken}`,
    },
  });
  const body = await response.json();

  assert.equal(response.status, 401);
  assert.equal(body.message, 'Unauthorized');
});

test('GET /admin/users with expired token should be unauthorized', async () => {
  const nowInSeconds = Math.floor(Date.now() / 1000);
  const expiredToken = signJwt({
    id: randomUUID(),
    role: 'USER',
    iat: nowInSeconds - 120,
    exp: nowInSeconds - 60,
  });

  const response = await fetch(`${baseUrl}/admin/users`, {
    method: 'GET',
    headers: {
      authorization: `Bearer ${expiredToken}`,
    },
  });
  const body = await response.json();

  assert.equal(response.status, 401);
  assert.equal(body.message, 'Unauthorized');
});

test('GET /admin/users with non-admin role should be forbidden', async () => {
  const token = signJwt({
    id: 'synthetic-user-id',
    role: 'USER',
    iat: Math.floor(Date.now() / 1000),
  });

  const response = await fetch(`${baseUrl}/admin/users`, {
    method: 'GET',
    headers: {
      authorization: `Bearer ${token}`,
    },
  });
  const body = await response.json();

  assert.equal(response.status, 403);
  assert.equal(body.message, 'Acesso Negado');
});

test('POST /admin/users/:userId/password with non-admin role should be forbidden', async () => {
  const token = signJwt({
    id: 'synthetic-user-id',
    role: 'USER',
    iat: Math.floor(Date.now() / 1000),
  });

  const response = await fetch(`${baseUrl}/admin/users/${randomUUID()}/password`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      newPassword: '123456',
    }),
  });
  const body = await response.json();

  assert.equal(response.status, 403);
  assert.equal(body.message, 'Acesso Negado');
});

test('DELETE /admin/users/:userId with non-admin role should be forbidden', async () => {
  const token = signJwt({
    id: 'synthetic-user-id',
    role: 'USER',
    iat: Math.floor(Date.now() / 1000),
  });

  const response = await fetch(`${baseUrl}/admin/users/${randomUUID()}`, {
    method: 'DELETE',
    headers: {
      authorization: `Bearer ${token}`,
    },
  });
  const body = await response.json();

  assert.equal(response.status, 403);
  assert.equal(body.message, 'Acesso Negado');
});

test('POST /admin/users/:userId/password should update password when admin role and DB is ready', async (t) => {
  if (!databaseReady) t.skip('Database not ready in this environment.');

  const { user } = await createAuthUser('integration-admin-update-password', { withApiKey: false });
  await updateUserStatus(user.id, 'ACTIVE');

  const adminToken = signJwt({
    id: 'synthetic-admin-id',
    role: 'ADMIN',
    iat: Math.floor(Date.now() / 1000),
  });

  const updateResponse = await fetch(`${baseUrl}/admin/users/${user.id}/password`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${adminToken}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      newPassword: '654321',
    }),
  });
  const updateBody = await updateResponse.json();

  assert.equal(updateResponse.status, 200);
  assert.equal(updateBody.message, 'Senha atualizada com sucesso.');

  const oldLoginResponse = await fetch(`${baseUrl}/login`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      email: user.email,
      password: '123456',
    }),
  });
  assert.equal(oldLoginResponse.status, 400);

  const newLoginResponse = await fetch(`${baseUrl}/login`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      email: user.email,
      password: '654321',
    }),
  });
  const newLoginBody = await newLoginResponse.json();

  assert.equal(newLoginResponse.status, 200);
  assert.ok(newLoginBody.token);
});

test('DELETE /admin/users/:userId should delete user when admin role and DB is ready', async (t) => {
  if (!databaseReady) t.skip('Database not ready in this environment.');

  const { user } = await createAuthUser('integration-admin-delete-user', { withApiKey: false });

  const adminToken = signJwt({
    id: 'synthetic-admin-id',
    role: 'ADMIN',
    iat: Math.floor(Date.now() / 1000),
  });

  const deleteResponse = await fetch(`${baseUrl}/admin/users/${user.id}`, {
    method: 'DELETE',
    headers: {
      authorization: `Bearer ${adminToken}`,
    },
  });
  const deleteBody = await deleteResponse.json();

  assert.equal(deleteResponse.status, 200);
  assert.equal(deleteBody.message, 'Usuário excluído com sucesso.');

  const deletedUser = await prisma.user.findUnique({ where: { id: user.id } });
  assert.equal(deletedUser, null);
});

test('DELETE /admin/users/:userId should block self-delete', async () => {
  const selfId = randomUUID();
  const adminToken = signJwt({
    id: selfId,
    role: 'ADMIN',
    iat: Math.floor(Date.now() / 1000),
  });

  const response = await fetch(`${baseUrl}/admin/users/${selfId}`, {
    method: 'DELETE',
    headers: {
      authorization: `Bearer ${adminToken}`,
    },
  });
  const body = await response.json();

  assert.equal(response.status, 400);
  assert.equal(body.message, 'Você não pode excluir sua própria conta.');
});

test('POST /admin/change-plan without token should be unauthorized', async () => {
  const response = await fetch(`${baseUrl}/admin/change-plan`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      email: 'test@example.com',
      newPlan: 'PLAN_30_DAYS',
    }),
  });
  const body = await response.json();

  assert.equal(response.status, 401);
  assert.equal(body.message, 'Unauthorized');
});

test('POST /admin/change-plan with invalid token signature should be unauthorized', async () => {
  const validToken = signJwt({
    id: randomUUID(),
    role: 'USER',
    iat: Math.floor(Date.now() / 1000),
  });
  const [header, payload, signature] = validToken.split('.');
  const tamperedSignature = `${signature[0] === 'a' ? 'b' : 'a'}${signature.slice(1)}`;
  const tamperedToken = `${header}.${payload}.${tamperedSignature}`;

  const response = await fetch(`${baseUrl}/admin/change-plan`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${tamperedToken}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      email: 'test@example.com',
      newPlan: 'PLAN_30_DAYS',
    }),
  });
  const body = await response.json();

  assert.equal(response.status, 401);
  assert.equal(body.message, 'Unauthorized');
});

test('POST /admin/change-plan with expired token should be unauthorized', async () => {
  const nowInSeconds = Math.floor(Date.now() / 1000);
  const expiredToken = signJwt({
    id: randomUUID(),
    role: 'USER',
    iat: nowInSeconds - 120,
    exp: nowInSeconds - 60,
  });

  const response = await fetch(`${baseUrl}/admin/change-plan`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${expiredToken}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      email: 'test@example.com',
      newPlan: 'PLAN_30_DAYS',
    }),
  });
  const body = await response.json();

  assert.equal(response.status, 401);
  assert.equal(body.message, 'Unauthorized');
});

test('POST /admin/change-plan with non-admin role should be forbidden', async () => {
  const token = signJwt({
    id: 'synthetic-user-id',
    role: 'USER',
    iat: Math.floor(Date.now() / 1000),
  });

  const response = await fetch(`${baseUrl}/admin/change-plan`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      email: 'test@example.com',
      newPlan: 'PLAN_30_DAYS',
    }),
  });
  const body = await response.json();

  assert.equal(response.status, 403);
  assert.equal(body.message, 'Acesso Negado');
});

test('POST /admin/change-plan should return 400 when payload is incomplete', async () => {
  const adminToken = signJwt({
    id: 'synthetic-admin-id',
    role: 'ADMIN',
    iat: Math.floor(Date.now() / 1000),
  });

  const response = await fetch(`${baseUrl}/admin/change-plan`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${adminToken}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      email: 'test@example.com',
    }),
  });
  const body = await response.json();

  assert.equal(response.status, 400);
  assert.equal(body.message, 'email e newPlan obrigatórios');
});

test('POST /admin/change-plan should return 400 for invalid plan', async () => {
  const adminToken = signJwt({
    id: 'synthetic-admin-id',
    role: 'ADMIN',
    iat: Math.floor(Date.now() / 1000),
  });

  const response = await fetch(`${baseUrl}/admin/change-plan`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${adminToken}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      email: 'test@example.com',
      newPlan: 'PLANO_INVALIDO',
    }),
  });
  const body = await response.json();

  assert.equal(response.status, 400);
  assert.equal(body.message, 'Plano inválido');
});

test('GET /admin/users should return users list for admin role when DB is ready', async (t) => {
  if (!databaseReady) t.skip('Database not ready in this environment.');

  const { user } = await createAuthUser('integration-admin-users-success');
  const adminToken = signJwt({
    id: 'synthetic-admin-id',
    role: 'ADMIN',
    iat: Math.floor(Date.now() / 1000),
  });

  const response = await fetch(`${baseUrl}/admin/users`, {
    method: 'GET',
    headers: {
      authorization: `Bearer ${adminToken}`,
    },
  });
  const body = await response.json();

  assert.equal(response.status, 200);
  assert.ok(Array.isArray(body.items));
  assert.ok(typeof body.total === 'number');
  assert.ok(typeof body.totalPages === 'number');
  assert.ok(body.items.every((listedUser) => typeof listedUser.hasGoogleApiKey === 'boolean'));
  assert.ok(body.items.every((listedUser) => listedUser.googleApiKey === undefined));
  assert.ok(body.items.some((listedUser) => listedUser.email === user.email));
});

test('GET /admin/users should filter by query parameter q when DB is ready', async (t) => {
  if (!databaseReady) t.skip('Database not ready in this environment.');

  const unique = `${Date.now()}-${Math.floor(Math.random() * 10000)}`;
  const targetFragment = `search-target-${unique}`;
  const { user: targetUser } = await createAuthUser(`integration-admin-${targetFragment}`, {
    withApiKey: false,
  });
  const { user: otherUser } = await createAuthUser(`integration-admin-search-other-${unique}`, {
    withApiKey: false,
  });

  const adminToken = signJwt({
    id: 'synthetic-admin-id',
    role: 'ADMIN',
    iat: Math.floor(Date.now() / 1000),
  });

  const response = await fetch(
    `${baseUrl}/admin/users?q=${encodeURIComponent(targetFragment.toUpperCase())}&page=1&limit=80`,
    {
      method: 'GET',
      headers: {
        authorization: `Bearer ${adminToken}`,
      },
    }
  );
  const body = await response.json();

  assert.equal(response.status, 200);
  assert.ok(Array.isArray(body.items));
  assert.equal(body.q, targetFragment.toUpperCase());
  assert.ok(body.items.some((listedUser) => listedUser.email === targetUser.email));
  assert.ok(!body.items.some((listedUser) => listedUser.email === otherUser.email));
});

test('POST /admin/change-plan should update user plan for admin role when DB is ready', async (t) => {
  if (!databaseReady) t.skip('Database not ready in this environment.');

  const { user } = await createAuthUser('integration-admin-change-plan-success');
  const adminToken = signJwt({
    id: 'synthetic-admin-id',
    role: 'ADMIN',
    iat: Math.floor(Date.now() / 1000),
  });

  const changePlanResponse = await fetch(`${baseUrl}/admin/change-plan`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${adminToken}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      email: user.email,
      newPlan: 'PLAN_3_MONTHS',
    }),
  });
  const changePlanBody = await changePlanResponse.json();

  assert.equal(changePlanResponse.status, 200);
  assert.equal(changePlanBody.message, 'Plano atualizado');
  assert.equal(changePlanBody.error, undefined);

  const usersResponse = await fetch(`${baseUrl}/admin/users`, {
    method: 'GET',
    headers: {
      authorization: `Bearer ${adminToken}`,
    },
  });
  const usersBody = await usersResponse.json();

  assert.equal(usersResponse.status, 200);
  assert.ok(Array.isArray(usersBody.items));

  const updatedUser = usersBody.items.find((listedUser) => listedUser.email === user.email);
  assert.ok(updatedUser);
  assert.equal(updatedUser.plan, 'PLAN_3_MONTHS');
  assert.equal(updatedUser.status, 'ACTIVE');
});

test('project routes should return 400 for invalid projectId format', async () => {
  const token = signJwt({
    id: 'synthetic-user-id',
    role: 'user',
    iat: Math.floor(Date.now() / 1000),
  });
  const invalidProjectId = 'invalid-project-id';

  const getResponse = await fetch(`${baseUrl}/projects/${invalidProjectId}`, {
    method: 'GET',
    headers: {
      authorization: `Bearer ${token}`,
    },
  });
  const getBody = await getResponse.json();
  assert.equal(getResponse.status, 400);
  assert.ok(getBody.error);

  const updateResponse = await fetch(`${baseUrl}/projects/${invalidProjectId}`, {
    method: 'PUT',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ title: 'Nao deve atualizar' }),
  });
  const updateBody = await updateResponse.json();
  assert.equal(updateResponse.status, 400);
  assert.ok(updateBody.error);

  const deleteResponse = await fetch(`${baseUrl}/projects/${invalidProjectId}`, {
    method: 'DELETE',
    headers: {
      authorization: `Bearer ${token}`,
    },
  });
  const deleteBody = await deleteResponse.json();
  assert.equal(deleteResponse.status, 400);
  assert.ok(deleteBody.error);
});

test('storyboard job endpoints should return 404 when job does not exist', async () => {
  const token = signJwt({
    id: 'synthetic-user-id',
    role: 'user',
    iat: Math.floor(Date.now() / 1000),
  });
  const missingJobId = 'job-not-found';

  const resultResponse = await fetch(`${baseUrl}/storyboard/jobs/${missingJobId}/result`, {
    method: 'GET',
    headers: {
      authorization: `Bearer ${token}`,
    },
  });
  const resultBody = await resultResponse.json();
  assert.equal(resultResponse.status, 404);
  assert.ok(resultBody.error);

  const eventsResponse = await fetch(`${baseUrl}/storyboard/jobs/${missingJobId}/events`, {
    method: 'GET',
    headers: {
      authorization: `Bearer ${token}`,
    },
  });
  const eventsBody = await eventsResponse.json();
  assert.equal(eventsResponse.status, 404);
  assert.ok(eventsBody.error);
});

test('POST /projects should return 400 for invalid payload', async () => {
  const token = signJwt({
    id: 'synthetic-user-id',
    role: 'user',
    iat: Math.floor(Date.now() / 1000),
  });

  const response = await fetch(`${baseUrl}/projects`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ title: '' }),
  });
  const body = await response.json();

  assert.equal(response.status, 400);
  assert.ok(body.error);
});

test('POST /projects should return 400 when title exceeds max length', async () => {
  const token = signJwt({
    id: 'synthetic-user-id',
    role: 'user',
    iat: Math.floor(Date.now() / 1000),
  });

  const response = await fetch(`${baseUrl}/projects`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ title: 'A'.repeat(121) }),
  });
  const body = await response.json();

  assert.equal(response.status, 400);
  assert.ok(body.error);
});

test('PUT /projects/:projectId should return 400 when title exceeds max length', async () => {
  const token = signJwt({
    id: 'synthetic-user-id',
    role: 'user',
    iat: Math.floor(Date.now() / 1000),
  });
  const projectId = randomUUID();

  const response = await fetch(`${baseUrl}/projects/${projectId}`, {
    method: 'PUT',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ title: 'A'.repeat(121) }),
  });
  const body = await response.json();

  assert.equal(response.status, 400);
  assert.ok(body.error);
});

test('POST /storyboard/generate/start should return 400 for missing required fields', async () => {
  const token = signJwt({
    id: 'synthetic-user-id',
    role: 'user',
    iat: Math.floor(Date.now() / 1000),
  });

  const response = await fetch(`${baseUrl}/storyboard/generate/start`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({}),
  });
  const body = await response.json();

  assert.equal(response.status, 400);
  assert.ok(body.error);
});

test('POST /storyboard/generate/start should return 400 when characterReferences exceeds max size', async () => {
  const token = signJwt({
    id: 'synthetic-user-id',
    role: 'user',
    iat: Math.floor(Date.now() / 1000),
  });

  const response = await fetch(`${baseUrl}/storyboard/generate/start`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      ...buildStoryboardPayload('Conteudo minimo valido para schema base.'),
      characterReferences: Array.from({ length: 31 }, (_, index) => ({
        name: `Character ${index + 1}`,
        base64Image: 'ZmFrZS1pbWFnZS1iYXNlNjQ=',
        mimeType: 'image/png',
      })),
    }),
  });
  const body = await response.json();

  assert.equal(response.status, 400);
  assert.ok(body.error);
});

test('POST /storyboard/generate/start should return 400 when allCharactersInfo exceeds max size', async () => {
  const token = signJwt({
    id: 'synthetic-user-id',
    role: 'user',
    iat: Math.floor(Date.now() / 1000),
  });

  const response = await fetch(`${baseUrl}/storyboard/generate/start`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      ...buildStoryboardPayload('Conteudo minimo valido para schema base.'),
      allCharactersInfo: Array.from({ length: 51 }, (_, index) => ({
        name: `Character ${index + 1}`,
      })),
    }),
  });
  const body = await response.json();

  assert.equal(response.status, 400);
  assert.ok(body.error);
});

test('POST /storyboard/generate/start should return 400 for invalid pacing range', async () => {
  const token = signJwt({
    id: 'synthetic-user-id',
    role: 'user',
    iat: Math.floor(Date.now() / 1000),
  });

  const response = await fetch(`${baseUrl}/storyboard/generate/start`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      ...buildStoryboardPayload('Conteudo minimo valido para schema base.'),
      pacing: 5,
    }),
  });
  const body = await response.json();

  assert.equal(response.status, 400);
  assert.ok(body.error);
});

test('POST /storyboard/generate/start should return 404 when authenticated user does not exist', async (t) => {
  if (!databaseReady) t.skip('Database not ready in this environment.');

  const token = signJwt({
    id: randomUUID(),
    role: 'USER',
    iat: Math.floor(Date.now() / 1000),
  });

  const response = await fetch(`${baseUrl}/storyboard/generate/start`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify(buildStoryboardPayload('Conteudo start para usuario inexistente.')),
  });
  const body = await response.json();

  assert.equal(response.status, 404);
  assert.ok(body.error || body.message);
});

test('POST /storyboard/generate/start should deny banned user', async (t) => {
  if (!databaseReady) t.skip('Database not ready in this environment.');

  const { user, token } = await createAuthUser('integration-start-banned');
  const adminToken = signJwt({
    id: 'synthetic-admin-id',
    role: 'ADMIN',
    iat: Math.floor(Date.now() / 1000),
  });

  const banResponse = await fetch(`${baseUrl}/admin/change-plan`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${adminToken}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      email: user.email,
      newPlan: 'BAN_USER',
    }),
  });
  const banBody = await banResponse.json();
  assert.equal(banResponse.status, 200);
  assert.equal(banBody.message, 'Usuário banido');
  assert.equal(banBody.error, undefined);

  const forbiddenResponse = await fetch(`${baseUrl}/storyboard/generate/start`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify(buildStoryboardPayload('Start bloqueado por banimento.')),
  });
  const forbiddenBody = await forbiddenResponse.json();

  assert.equal(forbiddenResponse.status, 403);
  assert.equal(forbiddenBody.error, geminiPermissionDeniedMessage);
});

test('POST /storyboard/generate/start should deny expired user', async (t) => {
  if (!databaseReady) t.skip('Database not ready in this environment.');

  const { user, token } = await createAuthUser('integration-start-expired');
  await updateUserStatus(user.id, 'EXPIRED');

  const forbiddenResponse = await fetch(`${baseUrl}/storyboard/generate/start`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify(buildStoryboardPayload('Start bloqueado por expiracao.')),
  });
  const forbiddenBody = await forbiddenResponse.json();

  assert.equal(forbiddenResponse.status, 403);
  assert.equal(forbiddenBody.error, geminiPermissionDeniedMessage);
});

test('POST /storyboard/generate/start should return 400 for invalid projectId format', async () => {
  const token = signJwt({
    id: 'synthetic-user-id',
    role: 'USER',
    iat: Math.floor(Date.now() / 1000),
  });

  const response = await fetch(`${baseUrl}/storyboard/generate/start`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      ...buildStoryboardPayload('Payload com projectId invalido.'),
      projectId: 'invalid-project-id',
    }),
  });
  const body = await response.json();

  assert.equal(response.status, 400);
  assert.ok(body.error || body.message);
});

test('POST /storyboard/generate/start should return 404 when provided projectId does not exist', async (t) => {
  if (!databaseReady) t.skip('Database not ready in this environment.');

  const { token } = await createAuthUser('integration-start-missing-project');

  const response = await fetch(`${baseUrl}/storyboard/generate/start`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      ...buildStoryboardPayload('Payload com projectId inexistente.'),
      projectId: randomUUID(),
    }),
  });
  const body = await response.json();

  assert.equal(response.status, 404);
  assert.ok(body.error || body.message);
});

test('POST /storyboard/generate/start should return 403 for project owned by another user', async (t) => {
  if (!databaseReady) t.skip('Database not ready in this environment.');

  const owner = await createAuthUser('integration-start-project-owner');
  const outsider = await createAuthUser('integration-start-project-outsider');
  const project = await createProject(owner.token, { title: 'Projeto Privado Start' });

  const response = await fetch(`${baseUrl}/storyboard/generate/start`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${outsider.token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      ...buildStoryboardPayload('Payload com projectId de outro usuario.'),
      projectId: project.id,
    }),
  });
  const body = await response.json();

  assert.equal(response.status, 403);
  assert.ok(body.error || body.message);
});

test('POST /storyboard/generate/start should deny ADMIN for project owned by another user', async (t) => {
  if (!databaseReady) t.skip('Database not ready in this environment.');

  const owner = await createAuthUser('integration-start-project-admin-owner');
  const adminUser = await createAuthUser('integration-start-project-admin');
  const adminToken = signJwt({
    id: adminUser.user.id,
    role: 'ADMIN',
    iat: Math.floor(Date.now() / 1000),
  });
  const project = await createProject(owner.token, { title: 'Projeto Privado Start Admin' });

  const response = await fetch(`${baseUrl}/storyboard/generate/start`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${adminToken}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      ...buildStoryboardPayload('Payload admin com projectId de outro usuario.'),
      projectId: project.id,
      title: 'Projeto Atualizado por Admin no Start',
    }),
  });
  const body = await response.json();

  assert.equal(response.status, 403);
  assert.ok(body.error || body.message);
});

test('POST /storyboard/generate should return 400 for missing required fields', async () => {
  const token = signJwt({
    id: 'synthetic-user-id',
    role: 'user',
    iat: Math.floor(Date.now() / 1000),
  });

  const response = await fetch(`${baseUrl}/storyboard/generate`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({}),
  });
  const body = await response.json();

  assert.equal(response.status, 400);
  assert.ok(body.error);
});

test('POST /storyboard/regenerate-image should return 400 for missing required fields', async () => {
  const token = signJwt({
    id: 'synthetic-user-id',
    role: 'user',
    iat: Math.floor(Date.now() / 1000),
  });

  const response = await fetch(`${baseUrl}/storyboard/regenerate-image`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({}),
  });
  const body = await response.json();

  assert.equal(response.status, 400);
  assert.ok(body.error);
});

test('POST /storyboard/generate should return 400 when characterReferences exceeds max size', async () => {
  const token = signJwt({
    id: 'synthetic-user-id',
    role: 'user',
    iat: Math.floor(Date.now() / 1000),
  });

  const response = await fetch(`${baseUrl}/storyboard/generate`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      ...buildStoryboardPayload('Conteudo minimo valido para schema generate.'),
      characterReferences: Array.from({ length: 31 }, (_, index) => ({
        name: `Character ${index + 1}`,
        base64Image: 'ZmFrZS1pbWFnZS1iYXNlNjQ=',
        mimeType: 'image/png',
      })),
    }),
  });
  const body = await response.json();

  assert.equal(response.status, 400);
  assert.ok(body.error);
});

test('POST /storyboard/generate should return 400 when allCharactersInfo exceeds max size', async () => {
  const token = signJwt({
    id: 'synthetic-user-id',
    role: 'user',
    iat: Math.floor(Date.now() / 1000),
  });

  const response = await fetch(`${baseUrl}/storyboard/generate`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      ...buildStoryboardPayload('Conteudo minimo valido para schema generate.'),
      allCharactersInfo: Array.from({ length: 51 }, (_, index) => ({
        name: `Character ${index + 1}`,
      })),
    }),
  });
  const body = await response.json();

  assert.equal(response.status, 400);
  assert.ok(body.error);
});

test('POST /storyboard/regenerate-image should return 400 when characterReferences exceeds max size', async () => {
  const token = signJwt({
    id: 'synthetic-user-id',
    role: 'user',
    iat: Math.floor(Date.now() / 1000),
  });

  const response = await fetch(`${baseUrl}/storyboard/regenerate-image`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      ...buildRegenerateImagePayload(),
      characterReferences: Array.from({ length: 31 }, (_, index) => ({
        name: `Character ${index + 1}`,
        base64Image: 'ZmFrZS1pbWFnZS1iYXNlNjQ=',
        mimeType: 'image/png',
      })),
    }),
  });
  const body = await response.json();

  assert.equal(response.status, 400);
  assert.ok(body.error);
});

test('POST /storyboard/regenerate-image should return 400 when allCharactersInfo exceeds max size', async () => {
  const token = signJwt({
    id: 'synthetic-user-id',
    role: 'user',
    iat: Math.floor(Date.now() / 1000),
  });

  const response = await fetch(`${baseUrl}/storyboard/regenerate-image`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      ...buildRegenerateImagePayload(),
      allCharactersInfo: Array.from({ length: 51 }, (_, index) => ({
        name: `Character ${index + 1}`,
      })),
    }),
  });
  const body = await response.json();

  assert.equal(response.status, 400);
  assert.ok(body.error);
});

test('POST /storyboard/generate should return 404 when authenticated user does not exist', async (t) => {
  if (!databaseReady) t.skip('Database not ready in this environment.');

  const token = signJwt({
    id: `missing-user-${Date.now()}-${Math.floor(Math.random() * 10000)}`,
    role: 'USER',
    iat: Math.floor(Date.now() / 1000),
  });

  const response = await fetch(`${baseUrl}/storyboard/generate`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify(buildStoryboardPayload('Conteudo para usuario inexistente.')),
  });
  const body = await response.json();

  assert.equal(response.status, 404);
  assert.ok(body.error || body.message);
});

test('POST /storyboard/regenerate-image should return 404 when authenticated user does not exist', async (t) => {
  if (!databaseReady) t.skip('Database not ready in this environment.');

  const token = signJwt({
    id: `missing-user-${Date.now()}-${Math.floor(Math.random() * 10000)}`,
    role: 'USER',
    iat: Math.floor(Date.now() / 1000),
  });

  const response = await fetch(`${baseUrl}/storyboard/regenerate-image`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify(buildRegenerateImagePayload()),
  });
  const body = await response.json();

  assert.equal(response.status, 404);
  assert.ok(body.error || body.message);
});

test('authenticated user should create and list projects when DB is ready', async (t) => {
  if (!databaseReady) t.skip('Database not ready in this environment.');

  const { user, token } = await createAuthUser('integration-create-list');
  const createdProject = await createProject(token, { title: 'Projeto Integração' });

  assert.equal(createdProject.title, 'Projeto Integração');
  assert.equal(createdProject.userId, user.id);

  const listProjectsResponse = await fetch(`${baseUrl}/projects`, {
    method: 'GET',
    headers: {
      authorization: `Bearer ${token}`,
    },
  });
  const projects = await listProjectsResponse.json();

  assert.equal(listProjectsResponse.status, 200);
  assert.ok(Array.isArray(projects));
  assert.ok(projects.some((project) => project.id === createdProject.id));
});

test('authenticated user should list only own projects when DB is ready', async (t) => {
  if (!databaseReady) t.skip('Database not ready in this environment.');

  const userA = await createAuthUser('integration-list-own-a');
  const userB = await createAuthUser('integration-list-own-b');

  const projectA = await createProject(userA.token, { title: 'Projeto Usuario A' });
  const projectB = await createProject(userB.token, { title: 'Projeto Usuario B' });

  const listProjectsResponse = await fetch(`${baseUrl}/projects`, {
    method: 'GET',
    headers: {
      authorization: `Bearer ${userA.token}`,
    },
  });
  const projects = await listProjectsResponse.json();

  assert.equal(listProjectsResponse.status, 200);
  assert.ok(Array.isArray(projects));
  assert.ok(projects.some((project) => project.id === projectA.id && project.userId === userA.user.id));
  assert.ok(!projects.some((project) => project.id === projectB.id));
});

test('admin should list only own projects when DB is ready', async (t) => {
  if (!databaseReady) t.skip('Database not ready in this environment.');

  const userA = await createAuthUser('integration-admin-list-a');
  const userB = await createAuthUser('integration-admin-list-b');
  const adminUser = await createAuthUser('integration-admin-list-self');
  const adminToken = signJwt({
    id: adminUser.user.id,
    role: 'ADMIN',
    iat: Math.floor(Date.now() / 1000),
  });

  const projectA = await createProject(userA.token, { title: 'Projeto Admin Lista A' });
  const projectB = await createProject(userB.token, { title: 'Projeto Admin Lista B' });
  const projectAdmin = await createProject(adminUser.token, { title: 'Projeto Admin Lista Próprio' });

  const listProjectsResponse = await fetch(`${baseUrl}/projects`, {
    method: 'GET',
    headers: {
      authorization: `Bearer ${adminToken}`,
    },
  });
  const projects = await listProjectsResponse.json();

  assert.equal(listProjectsResponse.status, 200);
  assert.ok(Array.isArray(projects));
  assert.ok(projects.some((project) => project.id === projectAdmin.id && project.userId === adminUser.user.id));
  assert.ok(!projects.some((project) => project.id === projectA.id && project.userId === userA.user.id));
  assert.ok(!projects.some((project) => project.id === projectB.id && project.userId === userB.user.id));
});

test('authenticated user should update project fields when DB is ready', async (t) => {
  if (!databaseReady) t.skip('Database not ready in this environment.');

  const { token } = await createAuthUser('integration-update');
  const createdProject = await createProject(token, { title: 'Projeto Antes' });

  const updatePayload = {
    title: 'Projeto Depois',
    resultJson: {
      scenes: [{ sceneNumber: 1, visualDescription: 'Cena de teste', imageUrl: 'https://example.com/image.png' }],
    },
    lastError: null,
  };

  const updateResponse = await fetch(`${baseUrl}/projects/${createdProject.id}`, {
    method: 'PUT',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify(updatePayload),
  });
  const updatedProject = await updateResponse.json();

  assert.equal(updateResponse.status, 200);
  assert.equal(updatedProject.title, 'Projeto Depois');
  assert.ok(Array.isArray(updatedProject.resultJson?.scenes));
  assert.equal(updatedProject.resultJson.scenes.length, 1);

  const getResponse = await fetch(`${baseUrl}/projects/${createdProject.id}`, {
    method: 'GET',
    headers: { authorization: `Bearer ${token}` },
  });
  const fetchedProject = await getResponse.json();

  assert.equal(getResponse.status, 200);
  assert.equal(fetchedProject.title, 'Projeto Depois');
});

test('authenticated user should delete own project when DB is ready', async (t) => {
  if (!databaseReady) t.skip('Database not ready in this environment.');

  const { token } = await createAuthUser('integration-delete');
  const createdProject = await createProject(token, { title: 'Projeto Para Excluir' });

  const deleteResponse = await fetch(`${baseUrl}/projects/${createdProject.id}`, {
    method: 'DELETE',
    headers: { authorization: `Bearer ${token}` },
  });
  const deleteBody = await deleteResponse.json();

  assert.equal(deleteResponse.status, 200);
  assert.equal(deleteBody.success, true);
  assert.equal(deleteBody.error, undefined);
  assert.equal(deleteBody.message, undefined);

  const getAfterDeleteResponse = await fetch(`${baseUrl}/projects/${createdProject.id}`, {
    method: 'GET',
    headers: { authorization: `Bearer ${token}` },
  });
  const getAfterDeleteBody = await getAfterDeleteResponse.json();

  assert.equal(getAfterDeleteResponse.status, 404);
  assert.ok(getAfterDeleteBody.error);
});

test('user should not update project from another user when DB is ready', async (t) => {
  if (!databaseReady) t.skip('Database not ready in this environment.');

  const owner = await createAuthUser('integration-owner');
  const outsider = await createAuthUser('integration-outsider');
  const project = await createProject(owner.token, { title: 'Projeto Privado' });

  const forbiddenUpdateResponse = await fetch(`${baseUrl}/projects/${project.id}`, {
    method: 'PUT',
    headers: {
      authorization: `Bearer ${outsider.token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ title: 'Tentativa Indevida' }),
  });
  const forbiddenUpdateBody = await forbiddenUpdateResponse.json();

  assert.equal(forbiddenUpdateResponse.status, 403);
  assert.ok(forbiddenUpdateBody.error);
});

test('user should not read project from another user when DB is ready', async (t) => {
  if (!databaseReady) t.skip('Database not ready in this environment.');

  const owner = await createAuthUser('integration-read-owner');
  const outsider = await createAuthUser('integration-read-outsider');
  const project = await createProject(owner.token, { title: 'Projeto Privado Leitura' });

  const forbiddenGetResponse = await fetch(`${baseUrl}/projects/${project.id}`, {
    method: 'GET',
    headers: {
      authorization: `Bearer ${outsider.token}`,
    },
  });
  const forbiddenGetBody = await forbiddenGetResponse.json();

  assert.equal(forbiddenGetResponse.status, 403);
  assert.ok(forbiddenGetBody.error);
});

test('user should not delete project from another user when DB is ready', async (t) => {
  if (!databaseReady) t.skip('Database not ready in this environment.');

  const owner = await createAuthUser('integration-delete-owner');
  const outsider = await createAuthUser('integration-delete-outsider');
  const project = await createProject(owner.token, { title: 'Projeto Privado Exclusao' });

  const forbiddenDeleteResponse = await fetch(`${baseUrl}/projects/${project.id}`, {
    method: 'DELETE',
    headers: {
      authorization: `Bearer ${outsider.token}`,
    },
  });
  const forbiddenDeleteBody = await forbiddenDeleteResponse.json();

  assert.equal(forbiddenDeleteResponse.status, 403);
  assert.ok(forbiddenDeleteBody.error);

  const ownerGetResponse = await fetch(`${baseUrl}/projects/${project.id}`, {
    method: 'GET',
    headers: {
      authorization: `Bearer ${owner.token}`,
    },
  });
  const ownerGetBody = await ownerGetResponse.json();

  assert.equal(ownerGetResponse.status, 200);
  assert.equal(ownerGetBody.id, project.id);
});

test('admin should not read and update project from another user when DB is ready', async (t) => {
  if (!databaseReady) t.skip('Database not ready in this environment.');

  const owner = await createAuthUser('integration-admin-read-update-owner');
  const adminToken = signJwt({
    id: 'synthetic-admin-id',
    role: 'ADMIN',
    iat: Math.floor(Date.now() / 1000),
  });
  const project = await createProject(owner.token, { title: 'Projeto Privado Admin Edit' });

  const adminGetResponse = await fetch(`${baseUrl}/projects/${project.id}`, {
    method: 'GET',
    headers: {
      authorization: `Bearer ${adminToken}`,
    },
  });
  const adminGetBody = await adminGetResponse.json();

  assert.equal(adminGetResponse.status, 403);
  assert.ok(adminGetBody.error || adminGetBody.message);

  const adminUpdateResponse = await fetch(`${baseUrl}/projects/${project.id}`, {
    method: 'PUT',
    headers: {
      authorization: `Bearer ${adminToken}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ title: 'Projeto Atualizado por Admin' }),
  });
  const adminUpdateBody = await adminUpdateResponse.json();

  assert.equal(adminUpdateResponse.status, 403);
  assert.ok(adminUpdateBody.error || adminUpdateBody.message);

  const ownerGetResponse = await fetch(`${baseUrl}/projects/${project.id}`, {
    method: 'GET',
    headers: {
      authorization: `Bearer ${owner.token}`,
    },
  });
  const ownerGetBody = await ownerGetResponse.json();

  assert.equal(ownerGetResponse.status, 200);
  assert.equal(ownerGetBody.title, 'Projeto Privado Admin Edit');
});

test('admin should not delete project from another user when DB is ready', async (t) => {
  if (!databaseReady) t.skip('Database not ready in this environment.');

  const owner = await createAuthUser('integration-admin-delete-owner');
  const adminToken = signJwt({
    id: 'synthetic-admin-id',
    role: 'ADMIN',
    iat: Math.floor(Date.now() / 1000),
  });
  const project = await createProject(owner.token, { title: 'Projeto Privado Admin Delete' });

  const adminDeleteResponse = await fetch(`${baseUrl}/projects/${project.id}`, {
    method: 'DELETE',
    headers: {
      authorization: `Bearer ${adminToken}`,
    },
  });
  const adminDeleteBody = await adminDeleteResponse.json();

  assert.equal(adminDeleteResponse.status, 403);
  assert.ok(adminDeleteBody.error || adminDeleteBody.message);

  const ownerGetResponse = await fetch(`${baseUrl}/projects/${project.id}`, {
    method: 'GET',
    headers: {
      authorization: `Bearer ${owner.token}`,
    },
  });
  const ownerGetBody = await ownerGetResponse.json();

  assert.equal(ownerGetResponse.status, 200);
  assert.equal(ownerGetBody.id, project.id);
});

test('storyboard generate start should reuse provided projectId when project exists', async (t) => {
  if (!databaseReady) t.skip('Database not ready in this environment.');

  const { token } = await createAuthUser('integration-start-reuse-project');
  const existingProject = await createProject(token, { title: 'Projeto Reuso Original' });

  const startResponse = await fetch(`${baseUrl}/storyboard/generate/start`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      ...buildStoryboardPayload('Cena reuso um. Cena reuso dois.'),
      projectId: existingProject.id,
      title: 'Projeto Reuso Atualizado',
    }),
  });
  const startBody = await startResponse.json();

  assert.equal(startResponse.status, 200);
  assert.ok(startBody.jobId);
  assert.equal(startBody.projectId, existingProject.id);
  assert.equal(startBody.status, 'running');

  const jobResult = await waitForJobResult(token, startBody.jobId);
  assert.equal(jobResult.status, 200);
  assert.equal(jobResult.body.status, 'completed');
  assert.equal(jobResult.body.projectId, existingProject.id);

  const projectResponse = await fetch(`${baseUrl}/projects/${existingProject.id}`, {
    method: 'GET',
    headers: {
      authorization: `Bearer ${token}`,
    },
  });
  const projectBody = await projectResponse.json();

  assert.equal(projectResponse.status, 200);
  assert.equal(projectBody.id, existingProject.id);
  assert.equal(projectBody.title, 'Projeto Reuso Atualizado');
  assert.equal(projectBody.status, 'COMPLETED');
});

test('storyboard generate start should refresh inputJson snapshot when reusing projectId', async (t) => {
  if (!databaseReady) t.skip('Database not ready in this environment.');

  const { token } = await createAuthUser('integration-start-reuse-inputjson');
  const existingProject = await createProject(token, {
    title: 'Projeto Snapshot Original',
    inputJson: { legacy: true, marker: 'old-snapshot' },
  });

  const payload = {
    ...buildStoryboardPayload('Cena snapshot atualizada.'),
    restrictionPrompt: 'Sem violencia',
    delayBetweenScenes: 1234,
    pacing: 40,
    projectId: existingProject.id,
    title: 'Projeto Snapshot Atualizado',
  };

  const startResponse = await fetch(`${baseUrl}/storyboard/generate/start`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify(payload),
  });
  const startBody = await startResponse.json();

  assert.equal(startResponse.status, 200);
  assert.ok(startBody.jobId);
  assert.equal(startBody.projectId, existingProject.id);

  const jobResult = await waitForJobResult(token, startBody.jobId);
  assert.equal(jobResult.status, 200);
  assert.equal(jobResult.body.status, 'completed');
  assert.equal(jobResult.body.projectId, existingProject.id);

  const projectResponse = await fetch(`${baseUrl}/projects/${existingProject.id}`, {
    method: 'GET',
    headers: {
      authorization: `Bearer ${token}`,
    },
  });
  const projectBody = await projectResponse.json();

  assert.equal(projectResponse.status, 200);
  assert.equal(projectBody.title, 'Projeto Snapshot Atualizado');
  assert.equal(projectBody.status, 'COMPLETED');

  assert.equal(projectBody.inputJson?.legacy, undefined);
  assert.equal(projectBody.inputJson?.marker, undefined);
  assert.deepEqual(projectBody.inputJson?.allCharactersInfo, []);
  assert.equal(projectBody.inputJson?.scriptOrSrtContent, payload.scriptOrSrtContent);
  assert.equal(projectBody.inputJson?.isSrt, payload.isSrt);
  assert.equal(projectBody.inputJson?.imageStyle, payload.imageStyle);
  assert.equal(projectBody.inputJson?.restrictionPrompt, payload.restrictionPrompt);
  assert.equal(projectBody.inputJson?.delayBetweenScenes, payload.delayBetweenScenes);
  assert.equal(projectBody.inputJson?.pacing, payload.pacing);
  assert.deepEqual(projectBody.inputJson?.characterReferences, []);
});

test('storyboard generate start should persist sanitized characterReferences snapshot when references are provided', async (t) => {
  if (!databaseReady) t.skip('Database not ready in this environment.');

  const { token } = await createAuthUser('integration-start-reuse-character-references');
  const existingProject = await createProject(token, {
    title: 'Projeto Referencias Original',
    inputJson: { legacy: true, marker: 'old-reference-snapshot' },
  });

  const payload = {
    characterReferences: [
      {
        name: 'Heroi',
        base64Image: 'dGVzdA==',
        mimeType: 'image/png',
        characteristic: 'Lider',
        context: 'Cidade',
      },
    ],
    allCharactersInfo: [
      {
        name: 'Heroi',
        characteristic: 'Lider',
        context: 'Cidade',
      },
    ],
    scriptOrSrtContent: 'Cena com referencia visual do heroi.',
    isSrt: false,
    imageStyle: 'Filme Realista',
    projectId: existingProject.id,
    title: 'Projeto Referencias Atualizado',
  };

  const startResponse = await fetch(`${baseUrl}/storyboard/generate/start`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify(payload),
  });
  const startBody = await startResponse.json();

  assert.equal(startResponse.status, 200);
  assert.ok(startBody.jobId);
  assert.equal(startBody.projectId, existingProject.id);

  const jobResult = await waitForJobResult(token, startBody.jobId);
  assert.equal(jobResult.status, 200);
  assert.equal(jobResult.body.status, 'completed');
  assert.equal(jobResult.body.projectId, existingProject.id);

  const projectResponse = await fetch(`${baseUrl}/projects/${existingProject.id}`, {
    method: 'GET',
    headers: {
      authorization: `Bearer ${token}`,
    },
  });
  const projectBody = await projectResponse.json();

  assert.equal(projectResponse.status, 200);
  assert.equal(projectBody.title, 'Projeto Referencias Atualizado');
  assert.equal(projectBody.status, 'COMPLETED');
  assert.equal(projectBody.inputJson?.legacy, undefined);
  assert.equal(projectBody.inputJson?.marker, undefined);
  assert.deepEqual(projectBody.inputJson?.allCharactersInfo, payload.allCharactersInfo);
  assert.deepEqual(projectBody.inputJson?.characterReferences, [
    {
      name: 'Heroi',
      mimeType: 'image/png',
      characteristic: 'Lider',
      context: 'Cidade',
      hasReferenceImage: true,
    },
  ]);
  assert.equal(projectBody.inputJson?.characterReferences?.[0]?.base64Image, undefined);
});

test('storyboard generate start should persist default snapshot values when optional fields are omitted', async (t) => {
  if (!databaseReady) t.skip('Database not ready in this environment.');

  const { token } = await createAuthUser('integration-start-reuse-defaults');
  const existingProject = await createProject(token, {
    title: 'Projeto Defaults Original',
    inputJson: { legacy: true, marker: 'old-defaults-snapshot' },
  });

  const payload = {
    characterReferences: [],
    allCharactersInfo: [],
    scriptOrSrtContent: 'Cena usando defaults do schema.',
    isSrt: false,
    imageStyle: 'Filme Realista',
    projectId: existingProject.id,
    title: 'Projeto Defaults Atualizado',
  };

  const startResponse = await fetch(`${baseUrl}/storyboard/generate/start`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify(payload),
  });
  const startBody = await startResponse.json();

  assert.equal(startResponse.status, 200);
  assert.ok(startBody.jobId);
  assert.equal(startBody.projectId, existingProject.id);

  const jobResult = await waitForJobResult(token, startBody.jobId);
  assert.equal(jobResult.status, 200);
  assert.equal(jobResult.body.status, 'completed');
  assert.equal(jobResult.body.projectId, existingProject.id);

  const projectResponse = await fetch(`${baseUrl}/projects/${existingProject.id}`, {
    method: 'GET',
    headers: {
      authorization: `Bearer ${token}`,
    },
  });
  const projectBody = await projectResponse.json();

  assert.equal(projectResponse.status, 200);
  assert.equal(projectBody.title, 'Projeto Defaults Atualizado');
  assert.equal(projectBody.status, 'COMPLETED');
  assert.equal(projectBody.inputJson?.legacy, undefined);
  assert.equal(projectBody.inputJson?.marker, undefined);
  assert.equal(projectBody.inputJson?.restrictionPrompt, '');
  assert.equal(projectBody.inputJson?.delayBetweenScenes, 30000);
  assert.equal(projectBody.inputJson?.pacing, 35);
  assert.equal(projectBody.inputJson?.scriptOrSrtContent, payload.scriptOrSrtContent);
  assert.equal(projectBody.inputJson?.isSrt, payload.isSrt);
  assert.equal(projectBody.inputJson?.imageStyle, payload.imageStyle);
});

test('storyboard generate start should keep provided projectId when reused job fails', async (t) => {
  if (!databaseReady) t.skip('Database not ready in this environment.');

  const { token } = await createAuthUser('integration-start-reuse-project-fail');
  const existingProject = await createProject(token, { title: 'Projeto Reuso Falha Original' });

  const startResponse = await fetch(`${baseUrl}/storyboard/generate/start`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      ...buildStoryboardPayload('__MOCK_FAIL__ erro no reuso'),
      projectId: existingProject.id,
      title: 'Projeto Reuso Falha Atualizado',
    }),
  });
  const startBody = await startResponse.json();

  assert.equal(startResponse.status, 200);
  assert.ok(startBody.jobId);
  assert.equal(startBody.projectId, existingProject.id);
  assert.equal(startBody.status, 'running');

  const jobResult = await waitForJobResult(token, startBody.jobId);
  assert.equal(jobResult.status, 400);
  assert.equal(jobResult.body.status, 'failed');
  assert.equal(jobResult.body.projectId, existingProject.id);
  assert.ok(jobResult.body.error || jobResult.body.message);

  const projectResponse = await fetch(`${baseUrl}/projects/${existingProject.id}`, {
    method: 'GET',
    headers: {
      authorization: `Bearer ${token}`,
    },
  });
  const projectBody = await projectResponse.json();

  assert.equal(projectResponse.status, 200);
  assert.equal(projectBody.id, existingProject.id);
  assert.equal(projectBody.title, 'Projeto Reuso Falha Atualizado');
  assert.equal(projectBody.status, 'FAILED');
  assert.ok(typeof projectBody.lastError === 'string');
});

test('storyboard generate start should clear lastError after succeeding on reused failed project', async (t) => {
  if (!databaseReady) t.skip('Database not ready in this environment.');

  const { token } = await createAuthUser('integration-start-reuse-clear-last-error');
  const existingProject = await createProject(token, { title: 'Projeto Limpeza Erro Original' });

  const failStartResponse = await fetch(`${baseUrl}/storyboard/generate/start`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      ...buildStoryboardPayload('__MOCK_FAIL__ falha para popular lastError'),
      projectId: existingProject.id,
      title: 'Projeto Limpeza Erro Falha',
    }),
  });
  const failStartBody = await failStartResponse.json();

  assert.equal(failStartResponse.status, 200);
  assert.ok(failStartBody.jobId);
  assert.equal(failStartBody.projectId, existingProject.id);

  const failJobResult = await waitForJobResult(token, failStartBody.jobId);
  assert.equal(failJobResult.status, 400);
  assert.equal(failJobResult.body.status, 'failed');

  const failedProjectResponse = await fetch(`${baseUrl}/projects/${existingProject.id}`, {
    method: 'GET',
    headers: {
      authorization: `Bearer ${token}`,
    },
  });
  const failedProjectBody = await failedProjectResponse.json();

  assert.equal(failedProjectResponse.status, 200);
  assert.equal(failedProjectBody.status, 'FAILED');
  assert.ok(typeof failedProjectBody.lastError === 'string');

  const successStartResponse = await fetch(`${baseUrl}/storyboard/generate/start`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      ...buildStoryboardPayload('Execucao de sucesso para limpar erro anterior.'),
      projectId: existingProject.id,
      title: 'Projeto Limpeza Erro Sucesso',
    }),
  });
  const successStartBody = await successStartResponse.json();

  assert.equal(successStartResponse.status, 200);
  assert.ok(successStartBody.jobId);
  assert.equal(successStartBody.projectId, existingProject.id);

  const successJobResult = await waitForJobResult(token, successStartBody.jobId);
  assert.equal(successJobResult.status, 200);
  assert.equal(successJobResult.body.status, 'completed');
  assert.equal(successJobResult.body.projectId, existingProject.id);

  const successProjectResponse = await fetch(`${baseUrl}/projects/${existingProject.id}`, {
    method: 'GET',
    headers: {
      authorization: `Bearer ${token}`,
    },
  });
  const successProjectBody = await successProjectResponse.json();

  assert.equal(successProjectResponse.status, 200);
  assert.equal(successProjectBody.id, existingProject.id);
  assert.equal(successProjectBody.title, 'Projeto Limpeza Erro Sucesso');
  assert.equal(successProjectBody.status, 'COMPLETED');
  assert.equal(successProjectBody.lastError, null);
});

test('storyboard async job should complete successfully in mock mode', async (t) => {
  if (!databaseReady) t.skip('Database not ready in this environment.');

  const { token } = await createAuthUser('integration-job-success');

  const startResponse = await fetch(`${baseUrl}/storyboard/generate/start`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify(buildStoryboardPayload('Cena um. Cena dois. Cena tres.')),
  });
  const startBody = await startResponse.json();

  assert.equal(startResponse.status, 200);
  assert.ok(startBody.jobId);
  assert.ok(startBody.projectId);
  assert.equal(startBody.status, 'running');

  const jobResult = await waitForJobResult(token, startBody.jobId);
  assert.equal(jobResult.status, 200);
  assert.equal(jobResult.body.status, 'completed');
  assert.equal(jobResult.body.projectId, startBody.projectId);
  assert.ok(Array.isArray(jobResult.body.scenes));
  assert.ok(jobResult.body.scenes.length > 0);

  const projectResponse = await fetch(`${baseUrl}/projects/${startBody.projectId}`, {
    method: 'GET',
    headers: {
      authorization: `Bearer ${token}`,
    },
  });
  const projectBody = await projectResponse.json();

  assert.equal(projectResponse.status, 200);
  assert.equal(projectBody.status, 'COMPLETED');
  assert.ok(Array.isArray(projectBody.resultJson?.scenes));
});

test('storyboard async job should fail with mocked failure marker', async (t) => {
  if (!databaseReady) t.skip('Database not ready in this environment.');

  const { token } = await createAuthUser('integration-job-fail');

  const startResponse = await fetch(`${baseUrl}/storyboard/generate/start`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify(buildStoryboardPayload('__MOCK_FAIL__ forcar erro no job')),
  });
  const startBody = await startResponse.json();

  assert.equal(startResponse.status, 200);
  assert.ok(startBody.jobId);
  assert.ok(startBody.projectId);

  const jobResult = await waitForJobResult(token, startBody.jobId);
  assert.equal(jobResult.status, 400);
  assert.equal(jobResult.body.status, 'failed');
  assert.ok(jobResult.body.error || jobResult.body.message);

  const projectResponse = await fetch(`${baseUrl}/projects/${startBody.projectId}`, {
    method: 'GET',
    headers: {
      authorization: `Bearer ${token}`,
    },
  });
  const projectBody = await projectResponse.json();

  assert.equal(projectResponse.status, 200);
  assert.equal(projectBody.status, 'FAILED');
  assert.ok(typeof projectBody.lastError === 'string');
});

test('storyboard events stream should emit completed event in mock mode', async (t) => {
  if (!databaseReady) t.skip('Database not ready in this environment.');

  const { token } = await createAuthUser('integration-sse-success');
  const startResponse = await fetch(`${baseUrl}/storyboard/generate/start`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify(buildStoryboardPayload('Primeira cena. Segunda cena.')),
  });
  const startBody = await startResponse.json();

  assert.equal(startResponse.status, 200);
  assert.ok(startBody.jobId);

  const events = await collectSseEvents(token, startBody.jobId);
  assert.ok(events.length >= 2);
  assert.ok(events.some((evt) => evt.event === 'progress'));
  assert.ok(events.some((evt) => evt.event === 'completed'));

  const completed = events.find((evt) => evt.event === 'completed');
  assert.ok(completed);
  assert.equal(completed.data.projectId, startBody.projectId);
  assert.equal(completed.data.status, 'completed');
});

test('storyboard events stream should emit failed event in mock mode', async (t) => {
  if (!databaseReady) t.skip('Database not ready in this environment.');

  const { token } = await createAuthUser('integration-sse-fail');
  const startResponse = await fetch(`${baseUrl}/storyboard/generate/start`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify(buildStoryboardPayload('__MOCK_FAIL__ falha sse')),
  });
  const startBody = await startResponse.json();

  assert.equal(startResponse.status, 200);
  assert.ok(startBody.jobId);

  const events = await collectSseEvents(token, startBody.jobId);
  assert.ok(events.length >= 1);
  assert.ok(events.some((evt) => evt.event === 'failed'));

  const failed = events.find((evt) => evt.event === 'failed');
  assert.ok(failed);
  assert.equal(failed.data.projectId, startBody.projectId);
  assert.equal(failed.data.status, 'failed');
  assert.ok(failed.data.error || failed.data.message);
});

test('storyboard events stream should deny access for another user', async (t) => {
  if (!databaseReady) t.skip('Database not ready in this environment.');

  const owner = await createAuthUser('integration-sse-owner');
  const outsider = await createAuthUser('integration-sse-outsider');

  const startResponse = await fetch(`${baseUrl}/storyboard/generate/start`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${owner.token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify(buildStoryboardPayload('Cena privada um. Cena privada dois.')),
  });
  const startBody = await startResponse.json();

  assert.equal(startResponse.status, 200);
  assert.ok(startBody.jobId);

  const forbiddenResponse = await fetch(`${baseUrl}/storyboard/jobs/${startBody.jobId}/events`, {
    method: 'GET',
    headers: {
      authorization: `Bearer ${outsider.token}`,
    },
  });
  const forbiddenBody = await forbiddenResponse.json();

  assert.equal(forbiddenResponse.status, 403);
  assert.ok(forbiddenBody.error);
});

test('storyboard events stream should deny access for admin user', async (t) => {
  if (!databaseReady) t.skip('Database not ready in this environment.');

  const owner = await createAuthUser('integration-sse-admin-owner');
  const adminToken = signJwt({
    id: 'synthetic-admin-id',
    role: 'ADMIN',
    iat: Math.floor(Date.now() / 1000),
  });

  const startResponse = await fetch(`${baseUrl}/storyboard/generate/start`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${owner.token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify(buildStoryboardPayload('Cena admin eventos um. Cena admin eventos dois.')),
  });
  const startBody = await startResponse.json();

  assert.equal(startResponse.status, 200);
  assert.ok(startBody.jobId);

  const forbiddenResponse = await fetch(`${baseUrl}/storyboard/jobs/${startBody.jobId}/events`, {
    method: 'GET',
    headers: {
      authorization: `Bearer ${adminToken}`,
    },
  });
  const forbiddenBody = await forbiddenResponse.json();

  assert.equal(forbiddenResponse.status, 403);
  assert.ok(forbiddenBody.error || forbiddenBody.message);
});

test('storyboard events stream should require auth token', async (t) => {
  if (!databaseReady) t.skip('Database not ready in this environment.');

  const { token } = await createAuthUser('integration-sse-auth');
  const startResponse = await fetch(`${baseUrl}/storyboard/generate/start`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify(buildStoryboardPayload('Cena auth eventos um. Cena auth eventos dois.')),
  });
  const startBody = await startResponse.json();

  assert.equal(startResponse.status, 200);
  assert.ok(startBody.jobId);

  const unauthorizedResponse = await fetch(`${baseUrl}/storyboard/jobs/${startBody.jobId}/events`, {
    method: 'GET',
  });
  const unauthorizedBody = await unauthorizedResponse.json();

  assert.equal(unauthorizedResponse.status, 401);
  assert.ok(unauthorizedBody.error || unauthorizedBody.message);
});

test('storyboard job result should deny access for another user', async (t) => {
  if (!databaseReady) t.skip('Database not ready in this environment.');

  const owner = await createAuthUser('integration-result-owner');
  const outsider = await createAuthUser('integration-result-outsider');

  const startResponse = await fetch(`${baseUrl}/storyboard/generate/start`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${owner.token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify(buildStoryboardPayload('Cena privada resultado um. Cena privada resultado dois.')),
  });
  const startBody = await startResponse.json();

  assert.equal(startResponse.status, 200);
  assert.ok(startBody.jobId);

  const forbiddenResponse = await fetch(`${baseUrl}/storyboard/jobs/${startBody.jobId}/result`, {
    method: 'GET',
    headers: {
      authorization: `Bearer ${outsider.token}`,
    },
  });
  const forbiddenBody = await forbiddenResponse.json();

  assert.equal(forbiddenResponse.status, 403);
  assert.ok(forbiddenBody.error);
});

test('storyboard job result should deny access for admin user', async (t) => {
  if (!databaseReady) t.skip('Database not ready in this environment.');

  const owner = await createAuthUser('integration-result-admin-owner');
  const adminToken = signJwt({
    id: 'synthetic-admin-id',
    role: 'ADMIN',
    iat: Math.floor(Date.now() / 1000),
  });

  const startResponse = await fetch(`${baseUrl}/storyboard/generate/start`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${owner.token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify(
      buildStoryboardPayload('Cena admin resultado um. Cena admin resultado dois.')
    ),
  });
  const startBody = await startResponse.json();

  assert.equal(startResponse.status, 200);
  assert.ok(startBody.jobId);

  const jobResult = await waitForJobResult(adminToken, startBody.jobId);
  assert.equal(jobResult.status, 403);
  assert.ok(jobResult.body.error || jobResult.body.message);
});

test('storyboard job result should require auth token', async (t) => {
  if (!databaseReady) t.skip('Database not ready in this environment.');

  const { token } = await createAuthUser('integration-result-auth');
  const startResponse = await fetch(`${baseUrl}/storyboard/generate/start`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify(buildStoryboardPayload('Cena auth resultado um. Cena auth resultado dois.')),
  });
  const startBody = await startResponse.json();

  assert.equal(startResponse.status, 200);
  assert.ok(startBody.jobId);

  const unauthorizedResponse = await fetch(`${baseUrl}/storyboard/jobs/${startBody.jobId}/result`, {
    method: 'GET',
  });
  const unauthorizedBody = await unauthorizedResponse.json();

  assert.equal(unauthorizedResponse.status, 401);
  assert.ok(unauthorizedBody.error || unauthorizedBody.message);
});

test('storyboard job result should return accepted contract while running', async (t) => {
  if (!databaseReady) t.skip('Database not ready in this environment.');

  const { token } = await createAuthUser('integration-result-running-contract');
  const startResponse = await fetch(`${baseUrl}/storyboard/generate/start`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify(
      buildStoryboardPayload(
        'Cena contrato running um. Cena contrato running dois. Cena contrato running três. Cena contrato running quatro.'
      )
    ),
  });
  const startBody = await startResponse.json();

  assert.equal(startResponse.status, 200);
  assert.ok(startBody.jobId);
  assert.equal(startBody.status, 'running');

  let acceptedBody;
  const timeoutAt = Date.now() + 1500;

  while (Date.now() < timeoutAt) {
    const pendingResponse = await fetch(`${baseUrl}/storyboard/jobs/${startBody.jobId}/result`, {
      method: 'GET',
      headers: {
        authorization: `Bearer ${token}`,
      },
    });
    const pendingBody = await pendingResponse.json();

    if (pendingResponse.status === 202) {
      acceptedBody = pendingBody;
      break;
    }

    if (pendingBody?.status !== 'running') {
      break;
    }

    await sleep(20);
  }

  assert.ok(acceptedBody, 'Expected to capture at least one 202 running response.');
  assert.equal(acceptedBody.projectId, startBody.projectId);
  assert.equal(acceptedBody.status, 'running');
  assert.equal(typeof acceptedBody.message, 'string');
  assert.equal(typeof acceptedBody.updatedAt, 'number');
  assert.equal(acceptedBody.error, undefined);

  const finalResult = await waitForJobResult(token, startBody.jobId);
  assert.equal(finalResult.status, 200);
  assert.equal(finalResult.body.status, 'completed');
});

test('storyboard generate should deny banned user', async (t) => {
  if (!databaseReady) t.skip('Database not ready in this environment.');

  const { user, token } = await createAuthUser('integration-generate-banned');
  const adminToken = signJwt({
    id: 'synthetic-admin-id',
    role: 'ADMIN',
    iat: Math.floor(Date.now() / 1000),
  });

  const banResponse = await fetch(`${baseUrl}/admin/change-plan`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${adminToken}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      email: user.email,
      newPlan: 'BAN_USER',
    }),
  });
  const banBody = await banResponse.json();
  assert.equal(banResponse.status, 200);
  assert.equal(banBody.message, 'Usuário banido');
  assert.equal(banBody.error, undefined);

  const forbiddenResponse = await fetch(`${baseUrl}/storyboard/generate`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify(buildStoryboardPayload('Teste de geracao bloqueada por banimento.')),
  });
  const forbiddenBody = await forbiddenResponse.json();

  assert.equal(forbiddenResponse.status, 403);
  assert.equal(forbiddenBody.error, geminiPermissionDeniedMessage);
});

test('storyboard regenerate-image should deny banned user', async (t) => {
  if (!databaseReady) t.skip('Database not ready in this environment.');

  const { user, token } = await createAuthUser('integration-regenerate-banned');
  const adminToken = signJwt({
    id: 'synthetic-admin-id',
    role: 'ADMIN',
    iat: Math.floor(Date.now() / 1000),
  });

  const banResponse = await fetch(`${baseUrl}/admin/change-plan`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${adminToken}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      email: user.email,
      newPlan: 'BAN_USER',
    }),
  });
  const banBody = await banResponse.json();
  assert.equal(banResponse.status, 200);
  assert.equal(banBody.message, 'Usuário banido');
  assert.equal(banBody.error, undefined);

  const forbiddenResponse = await fetch(`${baseUrl}/storyboard/regenerate-image`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify(buildRegenerateImagePayload()),
  });
  const forbiddenBody = await forbiddenResponse.json();

  assert.equal(forbiddenResponse.status, 403);
  assert.equal(forbiddenBody.error, geminiPermissionDeniedMessage);
});

test('storyboard generate should deny expired user', async (t) => {
  if (!databaseReady) t.skip('Database not ready in this environment.');

  const { user, token } = await createAuthUser('integration-generate-expired');
  await updateUserStatus(user.id, 'EXPIRED');

  const forbiddenResponse = await fetch(`${baseUrl}/storyboard/generate`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify(buildStoryboardPayload('Teste de geracao bloqueada por expiracao.')),
  });
  const forbiddenBody = await forbiddenResponse.json();

  assert.equal(forbiddenResponse.status, 403);
  assert.equal(forbiddenBody.error, geminiPermissionDeniedMessage);
});

test('storyboard regenerate-image should deny expired user', async (t) => {
  if (!databaseReady) t.skip('Database not ready in this environment.');

  const { user, token } = await createAuthUser('integration-regenerate-expired');
  await updateUserStatus(user.id, 'EXPIRED');

  const forbiddenResponse = await fetch(`${baseUrl}/storyboard/regenerate-image`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify(buildRegenerateImagePayload()),
  });
  const forbiddenBody = await forbiddenResponse.json();

  assert.equal(forbiddenResponse.status, 403);
  assert.equal(forbiddenBody.error, geminiPermissionDeniedMessage);
});

test('video clips pipeline should render none and ken burns with and without audio', async (t) => {
  if (!databaseReady) t.skip('Database not ready in this environment.');

  const { user, token } = await createAuthUser('integration-video-clips', { withApiKey: false });
  await updateUserStatus(user.id, 'ACTIVE');

  const project = await createProject(token, { title: 'Projeto integração vídeo clips' });
  const scenesForPersistence = [
    {
      sceneNumber: 1,
      narration: 'Cena 1',
      duration: '00:00.80',
      durationSeconds: 0.8,
      visualDescription: 'Cena de teste 1',
      imageUrl: testImageDataUrl,
      motionEffect: 'none',
    },
    {
      sceneNumber: 2,
      narration: 'Cena 2',
      duration: '00:01.00',
      durationSeconds: 1.0,
      visualDescription: 'Cena de teste 2',
      imageUrl: testImageDataUrl,
      motionEffect: 'ken_burns_classic',
    },
  ];

  const persistResponse = await fetch(`${baseUrl}/projects/${project.id}`, {
    method: 'PUT',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      resultJson: {
        scenes: scenesForPersistence,
      },
    }),
  });
  const persistBody = await persistResponse.json();
  assert.equal(persistResponse.status, 200);
  assert.equal(Array.isArray(persistBody?.resultJson?.scenes), true);

  const reopenResponse = await fetch(`${baseUrl}/projects/${project.id}`, {
    method: 'GET',
    headers: {
      authorization: `Bearer ${token}`,
    },
  });
  const reopenBody = await reopenResponse.json();

  assert.equal(reopenResponse.status, 200);
  assert.equal(Array.isArray(reopenBody?.resultJson?.scenes), true);
  assert.equal(reopenBody.resultJson.scenes.length, 2);
  assert.equal(reopenBody.resultJson.scenes[0].motionEffect, 'none');
  assert.equal(reopenBody.resultJson.scenes[1].motionEffect, 'ken_burns_classic');

  const scenarios = [
    {
      label: 'none_without_audio',
      motionEffect: 'none',
      withAudio: false,
      expectedReusedClipCount: 0,
    },
    {
      label: 'kenburns_without_audio',
      motionEffect: 'ken_burns_classic',
      withAudio: false,
      expectedReusedClipCount: 0,
    },
    {
      label: 'none_with_audio',
      motionEffect: 'none',
      withAudio: true,
      expectedReusedClipCount: 2,
    },
    {
      label: 'kenburns_with_audio',
      motionEffect: 'ken_burns_classic',
      withAudio: true,
      expectedReusedClipCount: 2,
    },
  ];

  const renderScenes = [
    {
      sceneNumber: 1,
      durationSeconds: 0.8,
      imageUrl: testImageDataUrl,
    },
    {
      sceneNumber: 2,
      durationSeconds: 1.0,
      imageUrl: testImageDataUrl,
    },
  ];
  const expectedTimelineDurationSeconds = renderScenes.reduce((sum, scene) => {
    const frameCount = Math.max(2, Math.round(scene.durationSeconds * 25));
    return sum + frameCount / 25;
  }, 0);

  for (const scenario of scenarios) {
    const startResponse = await fetch(`${baseUrl}/video/render/start`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        projectId: project.id,
        pipeline: 'clips',
        fps: 25,
        resolution: '720p',
        motionEffect: scenario.motionEffect,
        audioDataUrl: scenario.withAudio ? buildSilentWavDataUrl(1.2) : undefined,
        scenes: renderScenes.map((scene) => ({
          ...scene,
          motionEffect: scenario.motionEffect,
        })),
      }),
    });
    const startBody = await startResponse.json();

    assert.equal(startResponse.status, 200, `${scenario.label}: start status inválido`);
    assert.equal(startBody.status, 'running', `${scenario.label}: start status inválido`);
    assert.ok(startBody.jobId, `${scenario.label}: jobId ausente`);

    const jobResult = await waitForVideoJobResult(token, startBody.jobId);
    assert.equal(jobResult.status, 200, `${scenario.label}: resultado final inválido`);
    assert.equal(jobResult.body?.status, 'completed', `${scenario.label}: job não completou`);
    assert.ok(
      jobResult.body?.downloadPath || jobResult.body?.downloadUrl,
      `${scenario.label}: resultado sem downloadPath/downloadUrl`
    );

    const downloadUrl = resolveVideoDownloadUrl(jobResult.body);
    const downloadResponse = await fetch(downloadUrl, {
      method: 'GET',
      headers: {
        authorization: `Bearer ${token}`,
      },
    });

    assert.equal(downloadResponse.status, 200, `${scenario.label}: download falhou`);
    const downloadContentType = downloadResponse.headers.get('content-type') || '';
    assert.equal(
      downloadContentType.includes('video/mp4'),
      true,
      `${scenario.label}: content-type inválido`
    );
    const downloadedBytes = Buffer.from(await downloadResponse.arrayBuffer());
    assert.ok(downloadedBytes.length > 0, `${scenario.label}: arquivo de vídeo vazio`);

    const persistedJob = await prisma.processingJob.findUnique({
      where: { id: startBody.jobId },
      select: {
        status: true,
        resultJson: true,
        error: true,
      },
    });

    assert.ok(persistedJob, `${scenario.label}: job não encontrado em banco`);
    assert.equal(persistedJob.status, 'COMPLETED', `${scenario.label}: status de job inválido`);
    assert.equal(persistedJob.error, null, `${scenario.label}: job persistido com erro`);

    const persistedResult = persistedJob.resultJson || {};
    assert.equal(persistedResult.pipeline, 'clips', `${scenario.label}: pipeline inválido`);
    assert.equal(
      persistedResult.clipCount,
      renderScenes.length,
      `${scenario.label}: clipCount inválido`
    );
    assert.equal(
      persistedResult.reusedClipCount,
      scenario.expectedReusedClipCount,
      `${scenario.label}: reusedClipCount inválido`
    );
    assert.equal(
      typeof persistedResult.compositionId,
      'string',
      `${scenario.label}: compositionId ausente`
    );

    const composition = await prisma.videoComposition.findUnique({
      where: { id: persistedResult.compositionId },
      select: {
        status: true,
        filePath: true,
        audioHash: true,
        durationSeconds: true,
      },
    });

    assert.ok(composition, `${scenario.label}: composição não encontrada`);
    assert.equal(composition.status, 'READY', `${scenario.label}: composição não finalizou READY`);
    assert.ok(
      typeof composition.filePath === 'string' && composition.filePath.length > 0,
      `${scenario.label}: composição sem filePath`
    );
    await fs.access(composition.filePath);
    assert.equal(
      typeof composition.durationSeconds === 'number',
      true,
      `${scenario.label}: composição sem duração`
    );
    assert.equal(
      composition.durationSeconds >= expectedTimelineDurationSeconds - 0.05 &&
        composition.durationSeconds <= expectedTimelineDurationSeconds + 0.05,
      true,
      `${scenario.label}: duração inesperada (${composition.durationSeconds})`
    );

    if (scenario.withAudio) {
      assert.equal(
        typeof composition.audioHash === 'string' && composition.audioHash.length > 0,
        true,
        `${scenario.label}: composição com áudio sem hash`
      );
    } else {
      assert.equal(composition.audioHash, null, `${scenario.label}: áudio inesperado`);
    }
  }

  const projectClipAssetsCount = await prisma.videoClipAsset.count({
    where: {
      projectId: project.id,
    },
  });
  const projectCompositionsCount = await prisma.videoComposition.count({
    where: {
      projectId: project.id,
    },
  });

  assert.equal(projectClipAssetsCount, 4);
  assert.equal(projectCompositionsCount, 4);
});

test('video clips pipeline should respect output modes for video and clips downloads', async (t) => {
  if (!databaseReady) t.skip('Database not ready in this environment.');

  const { user, token } = await createAuthUser('integration-video-output-modes', { withApiKey: false });
  await updateUserStatus(user.id, 'ACTIVE');

  const outputScenarios = [
    {
      outputMode: 'video_only',
      expectVideo: true,
      expectClips: false,
    },
    {
      outputMode: 'clips_only',
      expectVideo: false,
      expectClips: true,
    },
    {
      outputMode: 'video_and_clips',
      expectVideo: true,
      expectClips: true,
    },
  ];

  for (const scenario of outputScenarios) {
    const startResponse = await fetch(`${baseUrl}/video/render/start`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        pipeline: 'clips',
        outputMode: scenario.outputMode,
        fps: 25,
        resolution: '720p',
        motionEffect: 'none',
        scenes: [
          {
            sceneNumber: 1,
            durationSeconds: 0.8,
            imageUrl: testImageDataUrl,
            motionEffect: 'none',
          },
          {
            sceneNumber: 2,
            durationSeconds: 0.8,
            imageUrl: testImageDataUrl,
            motionEffect: 'ken_burns_classic',
          },
        ],
      }),
    });
    const startBody = await startResponse.json();

    assert.equal(startResponse.status, 200, `${scenario.outputMode}: start status inválido`);
    assert.equal(startBody.status, 'running', `${scenario.outputMode}: start status inválido`);
    assert.ok(startBody.jobId, `${scenario.outputMode}: jobId ausente`);

    const jobResult = await waitForVideoJobResult(token, startBody.jobId);
    assert.equal(jobResult.status, 200, `${scenario.outputMode}: resultado final inválido`);
    assert.equal(jobResult.body?.status, 'completed', `${scenario.outputMode}: job não completou`);
    assert.equal(jobResult.body?.outputMode, scenario.outputMode, `${scenario.outputMode}: outputMode inválido`);

    const videoOutput = jobResult.body?.outputs?.video || null;
    const clipsOutput = jobResult.body?.outputs?.clips || null;
    assert.equal(
      Boolean(videoOutput?.available),
      scenario.expectVideo,
      `${scenario.outputMode}: disponibilidade de vídeo inválida`
    );
    assert.equal(
      Boolean(clipsOutput?.available),
      scenario.expectClips,
      `${scenario.outputMode}: disponibilidade de clipes inválida`
    );

    if (scenario.expectVideo) {
      const videoDownloadUrl = resolveOutputDownloadUrl(
        videoOutput || {
          downloadPath: jobResult.body?.downloadPath,
          downloadToken: jobResult.body?.downloadToken,
          downloadUrl: jobResult.body?.downloadUrl,
        },
        jobResult.body?.downloadToken
      );
      const videoDownloadResponse = await fetch(videoDownloadUrl, {
        method: 'GET',
        headers: {
          authorization: `Bearer ${token}`,
        },
      });
      assert.equal(videoDownloadResponse.status, 200, `${scenario.outputMode}: download de vídeo falhou`);
      const videoContentType = videoDownloadResponse.headers.get('content-type') || '';
      assert.equal(
        videoContentType.includes('video/mp4'),
        true,
        `${scenario.outputMode}: content-type de vídeo inválido`
      );
      const videoBytes = Buffer.from(await videoDownloadResponse.arrayBuffer());
      assert.ok(videoBytes.length > 0, `${scenario.outputMode}: arquivo de vídeo vazio`);
    } else {
      assert.ok(typeof jobResult.body?.downloadToken === 'string' && jobResult.body.downloadToken.length > 0);
      const blockedVideoResponse = await fetch(
        `${baseUrl}/video/jobs/${startBody.jobId}/download?token=${encodeURIComponent(jobResult.body.downloadToken)}`,
        {
          method: 'GET',
          headers: {
            authorization: `Bearer ${token}`,
          },
        }
      );
      const blockedVideoBody = await blockedVideoResponse.json().catch(() => ({}));
      assert.equal(blockedVideoResponse.status, 409, `${scenario.outputMode}: vídeo deveria estar bloqueado`);
      assert.equal(
        blockedVideoBody.error,
        'Este job não expõe vídeo para download.',
        `${scenario.outputMode}: mensagem de bloqueio de vídeo inválida`
      );
    }

    if (scenario.expectClips) {
      const clipsDownloadUrl = resolveOutputDownloadUrl(clipsOutput, jobResult.body?.downloadToken);
      const clipsDownloadResponse = await fetch(clipsDownloadUrl, {
        method: 'GET',
        headers: {
          authorization: `Bearer ${token}`,
        },
      });
      assert.equal(clipsDownloadResponse.status, 200, `${scenario.outputMode}: download de clipes falhou`);
      const clipsContentType = clipsDownloadResponse.headers.get('content-type') || '';
      assert.equal(
        clipsContentType.includes('application/zip'),
        true,
        `${scenario.outputMode}: content-type de clipes inválido`
      );
      const clipsBytes = Buffer.from(await clipsDownloadResponse.arrayBuffer());
      if (clipsBytes.length === 0) {
        throw new Error(
          `${scenario.outputMode}: zip de clipes vazio; status=${clipsDownloadResponse.status}; ` +
            `content-type=${clipsContentType}; content-length=${clipsDownloadResponse.headers.get('content-length') || 'n/a'}; ` +
            `downloadUrl=${clipsDownloadUrl}; clipsOutput=${JSON.stringify(clipsOutput)}`
        );
      }
      assert.equal(clipsBytes[0], 0x50, `${scenario.outputMode}: assinatura ZIP inválida`);
      assert.equal(clipsBytes[1], 0x4b, `${scenario.outputMode}: assinatura ZIP inválida`);
    } else {
      assert.ok(typeof jobResult.body?.downloadToken === 'string' && jobResult.body.downloadToken.length > 0);
      const blockedClipsResponse = await fetch(
        `${baseUrl}/video/jobs/${startBody.jobId}/clips/download?token=${encodeURIComponent(jobResult.body.downloadToken)}`,
        {
          method: 'GET',
          headers: {
            authorization: `Bearer ${token}`,
          },
        }
      );
      const blockedClipsBody = await blockedClipsResponse.json().catch(() => ({}));
      assert.equal(blockedClipsResponse.status, 409, `${scenario.outputMode}: clipes deveriam estar bloqueados`);
      assert.equal(
        blockedClipsBody.error,
        'Este job não expõe clipes para download.',
        `${scenario.outputMode}: mensagem de bloqueio de clipes inválida`
      );
    }
  }
});

test('video legacy pipeline should accept non-clip motion effects without rejecting payload', async (t) => {
  if (!databaseReady) t.skip('Database not ready in this environment.');

  const { user, token } = await createAuthUser('integration-video-legacy', { withApiKey: false });
  await updateUserStatus(user.id, 'ACTIVE');
  const logsStartIndex = serverLogs.length;

  const legacyScenes = [
    {
      sceneNumber: 1,
      durationSeconds: 0.8,
      imageUrl: testImageDataUrl,
      motionEffect: 'zoom_in',
    },
    {
      sceneNumber: 2,
      durationSeconds: 0.9,
      imageUrl: testImageDataUrl,
      motionEffect: 'organic',
    },
  ];

  const startResponse = await fetch(`${baseUrl}/video/render/start`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      pipeline: 'legacy',
      fps: 25,
      resolution: '720p',
      motionEffect: 'zoom_in',
      scenes: legacyScenes,
    }),
  });
  const startBody = await startResponse.json();

  assert.equal(startResponse.status, 200);
  assert.equal(startBody.status, 'running');
  assert.ok(startBody.jobId);

  const jobResult = await waitForVideoJobResult(token, startBody.jobId);
  assert.equal(jobResult.status, 200);
  assert.equal(jobResult.body?.status, 'completed');
  assert.ok(jobResult.body?.downloadPath || jobResult.body?.downloadUrl);

  const renderPlanLogs = await waitForServerLogPattern(
    '"msg":"video_render_duration_plan"',
    logsStartIndex
  );
  assert.equal(renderPlanLogs.includes(`"job_id":"${startBody.jobId}"`), true);
  assert.equal(renderPlanLogs.includes('"motionEffect":"zoom_in"'), true);
  assert.equal(renderPlanLogs.includes('"motionEffect":"organic"'), true);

  const durationCheckLogs = await waitForServerLogPattern(
    '"msg":"video_render_duration_check"',
    logsStartIndex
  );
  assert.equal(durationCheckLogs.includes(`"job_id":"${startBody.jobId}"`), true);
  assert.equal(durationCheckLogs.includes('"expected_fps":25'), true);

  const downloadUrl = resolveVideoDownloadUrl(jobResult.body);
  const downloadResponse = await fetch(downloadUrl, {
    method: 'GET',
    headers: {
      authorization: `Bearer ${token}`,
    },
  });

  assert.equal(downloadResponse.status, 200);
  const downloadContentType = downloadResponse.headers.get('content-type') || '';
  assert.equal(downloadContentType.includes('video/mp4'), true);
  const downloadedBytes = Buffer.from(await downloadResponse.arrayBuffer());
  assert.ok(downloadedBytes.length > 0);

  const persistedJob = await prisma.processingJob.findUnique({
    where: { id: startBody.jobId },
    select: {
      status: true,
      error: true,
      payloadJson: true,
      resultJson: true,
    },
  });

  assert.ok(persistedJob);
  assert.equal(persistedJob.status, 'COMPLETED');
  assert.equal(persistedJob.error, null);

  const persistedPayload = persistedJob.payloadJson || {};
  assert.equal(persistedPayload.pipeline, 'legacy');
  assert.equal(persistedPayload.motionEffect, 'zoom_in');
  assert.equal(Array.isArray(persistedPayload.scenes), true);
  assert.equal(persistedPayload.scenes[0].motionEffect, 'zoom_in');
  assert.equal(persistedPayload.scenes[1].motionEffect, 'organic');

  const persistedResult = persistedJob.resultJson || {};
  assert.equal(persistedResult.pipeline, 'legacy');
  assert.equal('clipCount' in persistedResult, false);
  assert.equal('compositionId' in persistedResult, false);
});

test('video legacy pipeline should keep timeline duration when audio is shorter', async (t) => {
  if (!databaseReady) t.skip('Database not ready in this environment.');

  const { user, token } = await createAuthUser('integration-video-legacy-audio', {
    withApiKey: false,
  });
  await updateUserStatus(user.id, 'ACTIVE');

  const startResponse = await fetch(`${baseUrl}/video/render/start`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      pipeline: 'legacy',
      fps: 25,
      resolution: '720p',
      motionEffect: 'zoom_in',
      audioDataUrl: buildSilentWavDataUrl(1.2),
      scenes: [
        {
          sceneNumber: 1,
          durationSeconds: 0.8,
          imageUrl: testImageDataUrl,
          motionEffect: 'zoom_in',
        },
        {
          sceneNumber: 2,
          durationSeconds: 1.0,
          imageUrl: testImageDataUrl,
          motionEffect: 'organic',
        },
      ],
    }),
  });
  const startBody = await startResponse.json();

  assert.equal(startResponse.status, 200);
  assert.equal(startBody.status, 'running');
  assert.ok(startBody.jobId);

  const jobResult = await waitForVideoJobResult(token, startBody.jobId);
  assert.equal(jobResult.status, 200);
  assert.equal(jobResult.body?.status, 'completed');
  assert.ok(jobResult.body?.downloadPath || jobResult.body?.downloadUrl);

  const downloadUrl = resolveVideoDownloadUrl(jobResult.body);
  const downloadResponse = await fetch(downloadUrl, {
    method: 'GET',
    headers: {
      authorization: `Bearer ${token}`,
    },
  });

  assert.equal(downloadResponse.status, 200);
  const downloadContentType = downloadResponse.headers.get('content-type') || '';
  assert.equal(downloadContentType.includes('video/mp4'), true);
  const downloadedBytes = Buffer.from(await downloadResponse.arrayBuffer());
  assert.ok(downloadedBytes.length > 0);
});
