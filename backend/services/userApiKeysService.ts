import { prisma } from '../lib/prisma';
import { encryptApiKey, readApiKeyFromStorage } from './encryptionService';

const DEFAULT_OPENAI_MODEL =
  String(process.env.OPENAI_TEXT_MODEL || 'gpt-4o-mini').trim() || 'gpt-4o-mini';

export type UserGenerationCapabilities = {
  canGenerateText: boolean;
  canGenerateImagesNoRefs: boolean;
  canGenerateImagesWithRefs: boolean;
};

export function buildUserGenerationCapabilities(args: {
  hasGoogleApiKey: boolean;
  hasTogetherApiKey: boolean;
  hasOpenAIApiKey: boolean;
}): UserGenerationCapabilities {
  return {
    canGenerateText: args.hasGoogleApiKey || args.hasOpenAIApiKey,
    canGenerateImagesNoRefs: args.hasGoogleApiKey || args.hasTogetherApiKey,
    canGenerateImagesWithRefs: args.hasGoogleApiKey,
  };
}

function normalizeOpenAIModel(model: string | null | undefined) {
  const normalized = String(model || '').trim();
  return normalized || DEFAULT_OPENAI_MODEL;
}

function maskApiKeyForDisplay(apiKey: string | null) {
  if (!apiKey) return null;
  const normalized = String(apiKey).trim();
  if (!normalized) return null;
  const last4 = normalized.slice(-4);
  return `********${last4}`;
}

function getApiKeyLast4(apiKey: string | null) {
  if (!apiKey) return null;
  const normalized = String(apiKey).trim();
  if (!normalized) return null;
  return normalized.slice(-4);
}

async function ensureUserExists(userId: string) {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true },
  });

  if (!user) {
    throw new Error('Usuário não encontrado.');
  }
}

export async function saveUserGoogleApiKey(userId: string, apiKey: string) {
  await ensureUserExists(userId);
  await prisma.user.update({
    where: { id: userId },
    data: {
      googleApiKey: encryptApiKey(apiKey),
    },
  });
}

export async function saveUserTogetherApiKey(userId: string, apiKey: string) {
  await ensureUserExists(userId);
  await prisma.user.update({
    where: { id: userId },
    data: {
      togetherApiKey: encryptApiKey(apiKey),
    },
  });
}

export async function saveUserOpenAIApiKey(userId: string, apiKey: string, model?: string | null) {
  await ensureUserExists(userId);
  await prisma.user.update({
    where: { id: userId },
    data: {
      openaiApiKey: encryptApiKey(apiKey),
      openaiModel: normalizeOpenAIModel(model),
    },
  });
}

export async function getUserGoogleApiKey(userId: string) {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      googleApiKey: true,
    },
  });

  if (!user) {
    throw new Error('Usuário não encontrado.');
  }

  return readApiKeyFromStorage(user.googleApiKey);
}

export async function getUserTogetherApiKey(userId: string) {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      togetherApiKey: true,
    },
  });

  if (!user) {
    throw new Error('Usuário não encontrado.');
  }

  return readApiKeyFromStorage(user.togetherApiKey);
}

export async function getUserOpenAIApiKey(userId: string) {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      openaiApiKey: true,
      openaiModel: true,
    },
  });

  if (!user) {
    throw new Error('Usuário não encontrado.');
  }

  return {
    apiKey: readApiKeyFromStorage(user.openaiApiKey),
    model: normalizeOpenAIModel(user.openaiModel),
  };
}

export async function deleteUserGoogleApiKey(userId: string) {
  await ensureUserExists(userId);
  await prisma.user.update({
    where: { id: userId },
    data: {
      googleApiKey: null,
    },
  });
}

export async function deleteUserTogetherApiKey(userId: string) {
  await ensureUserExists(userId);
  await prisma.user.update({
    where: { id: userId },
    data: {
      togetherApiKey: null,
    },
  });
}

export async function deleteUserOpenAIApiKey(userId: string) {
  await ensureUserExists(userId);
  await prisma.user.update({
    where: { id: userId },
    data: {
      openaiApiKey: null,
    },
  });
}

export async function getUserApiKeysStatus(userId: string) {
  const [googleApiKey, togetherApiKey, openAI] = await Promise.all([
    getUserGoogleApiKey(userId),
    getUserTogetherApiKey(userId),
    getUserOpenAIApiKey(userId),
  ]);

  const hasGoogleApiKey = !!googleApiKey;
  const hasTogetherApiKey = !!togetherApiKey;
  const hasOpenAIApiKey = !!openAI.apiKey;
  const capabilities = buildUserGenerationCapabilities({
    hasGoogleApiKey,
    hasTogetherApiKey,
    hasOpenAIApiKey,
  });

  return {
    hasGoogleApiKey,
    hasTogetherApiKey,
    hasOpenAIApiKey,
    maskedGoogleApiKey: maskApiKeyForDisplay(googleApiKey),
    maskedTogetherApiKey: maskApiKeyForDisplay(togetherApiKey),
    maskedOpenAIApiKey: maskApiKeyForDisplay(openAI.apiKey),
    openaiModel: openAI.model,
    canGenerateText: capabilities.canGenerateText,
    canGenerateImagesNoRefs: capabilities.canGenerateImagesNoRefs,
    canGenerateImagesWithRefs: capabilities.canGenerateImagesWithRefs,
    capabilities,
    google: {
      configured: hasGoogleApiKey,
      last4: getApiKeyLast4(googleApiKey),
      maskedKey: maskApiKeyForDisplay(googleApiKey),
    },
    together: {
      configured: hasTogetherApiKey,
      last4: getApiKeyLast4(togetherApiKey),
      maskedKey: maskApiKeyForDisplay(togetherApiKey),
    },
    openai: {
      configured: hasOpenAIApiKey,
      last4: getApiKeyLast4(openAI.apiKey),
      maskedKey: maskApiKeyForDisplay(openAI.apiKey),
      model: openAI.model,
    },
    providers: {
      google: {
        configured: hasGoogleApiKey,
        last4: getApiKeyLast4(googleApiKey),
        maskedKey: maskApiKeyForDisplay(googleApiKey),
      },
      together: {
        configured: hasTogetherApiKey,
        last4: getApiKeyLast4(togetherApiKey),
        maskedKey: maskApiKeyForDisplay(togetherApiKey),
      },
      openai: {
        configured: hasOpenAIApiKey,
        last4: getApiKeyLast4(openAI.apiKey),
        maskedKey: maskApiKeyForDisplay(openAI.apiKey),
        model: openAI.model,
      },
    },
  };
}
