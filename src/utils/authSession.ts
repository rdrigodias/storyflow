const AUTH_TOKEN_KEY = 'token';
const AUTH_USER_KEY = 'user';
const AUTH_NOTICE_KEY = 'auth_notice';
const LEGACY_PROJECT_KEY = 'storyboardProjectId';
const PROJECT_KEY_PREFIX = `${LEGACY_PROJECT_KEY}:`;
export const AUTH_INVALID_EVENT = 'storyflow:auth-invalid';

function decodeBase64Url(payload: string) {
  const normalized = payload.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
  return atob(padded);
}

export function isJwtExpired(token: string, leewaySeconds = 15) {
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return true;
    const payloadRaw = decodeBase64Url(parts[1]);
    const payload = JSON.parse(payloadRaw) as { exp?: number };
    if (typeof payload?.exp !== 'number') return false;
    const now = Math.floor(Date.now() / 1000);
    return payload.exp <= now + leewaySeconds;
  } catch {
    return true;
  }
}

export function clearStoredAuth() {
  localStorage.removeItem(AUTH_TOKEN_KEY);
  localStorage.removeItem(AUTH_USER_KEY);
  localStorage.removeItem(LEGACY_PROJECT_KEY);
  for (let i = localStorage.length - 1; i >= 0; i -= 1) {
    const key = localStorage.key(i);
    if (key && key.startsWith(PROJECT_KEY_PREFIX)) {
      localStorage.removeItem(key);
    }
  }
}

export function getStoredAuthNotice() {
  const value = sessionStorage.getItem(AUTH_NOTICE_KEY);
  if (value) {
    sessionStorage.removeItem(AUTH_NOTICE_KEY);
  }
  return value;
}

export function notifyUnauthorized(reason = 'Sua sessão expirou. Faça login novamente.') {
  try {
    sessionStorage.setItem(AUTH_NOTICE_KEY, reason);
  } catch {}

  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent(AUTH_INVALID_EVENT, {
        detail: { reason },
      })
    );
  }
}

export function handleUnauthorizedStatus(status: number, reason?: string) {
  if (status !== 401) return false;
  notifyUnauthorized(reason);
  return true;
}
