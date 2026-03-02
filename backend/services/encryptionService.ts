import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';

const ENCRYPTION_PREFIX = 'v1';
const IV_LENGTH = 12;

function getKeyMaterial() {
  const secret = process.env.API_KEY_ENCRYPTION_SECRET || process.env.JWT_SECRET;
  if (!secret) {
    throw new Error('API_KEY_ENCRYPTION_SECRET or JWT_SECRET is required to encrypt API keys.');
  }
  return createHash('sha256').update(secret).digest();
}

function toBase64Url(value: Buffer) {
  return value.toString('base64url');
}

function fromBase64Url(value: string) {
  return Buffer.from(value, 'base64url');
}

export function isEncryptedApiKey(value: string | null | undefined) {
  return typeof value === 'string' && value.startsWith(`${ENCRYPTION_PREFIX}.`);
}

export function encryptApiKey(apiKey: string) {
  const iv = randomBytes(IV_LENGTH);
  const key = getKeyMaterial();
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(apiKey, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${ENCRYPTION_PREFIX}.${toBase64Url(iv)}.${toBase64Url(tag)}.${toBase64Url(encrypted)}`;
}

export function decryptApiKey(encryptedApiKey: string) {
  const [prefix, ivRaw, tagRaw, encryptedRaw] = encryptedApiKey.split('.');
  if (prefix !== ENCRYPTION_PREFIX || !ivRaw || !tagRaw || !encryptedRaw) {
    throw new Error('Encrypted API key has invalid format.');
  }

  const key = getKeyMaterial();
  const iv = fromBase64Url(ivRaw);
  const tag = fromBase64Url(tagRaw);
  const ciphertext = fromBase64Url(encryptedRaw);
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return decrypted.toString('utf8');
}

export function readApiKeyFromStorage(value: string | null | undefined) {
  if (!value) return null;
  if (isEncryptedApiKey(value)) {
    return decryptApiKey(value);
  }

  // Backward compatibility with previous plain-text records.
  return value;
}
