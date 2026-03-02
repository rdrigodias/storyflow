function normalizeApiBase(base: string) {
  return base.replace(/\/$/, '');
}

function isLocalHost(hostname: string) {
  return hostname === 'localhost' || hostname === '127.0.0.1';
}

export function getApiBase() {
  const envBase = String(import.meta.env.VITE_API_BASE || '').trim();
  if (envBase && typeof window !== 'undefined') {
    try {
      const parsed = new URL(envBase, window.location.origin);
      const currentHost = window.location.hostname;
      const envHost = parsed.hostname;

      // Ignore local API base when app is running on public domain.
      if (!(isLocalHost(envHost) && !isLocalHost(currentHost))) {
        return normalizeApiBase(parsed.toString());
      }
    } catch {
      // Falls through to runtime host-based resolution.
    }
  } else if (envBase) {
    return normalizeApiBase(envBase);
  }

  if (typeof window !== 'undefined') {
    const { protocol, hostname, origin } = window.location;

    if (hostname === 'app.storyflowai.com.br') {
      return 'https://api.storyflowai.com.br';
    }

    if (hostname.startsWith('app.') && hostname.endsWith('storyflowai.com.br')) {
      return normalizeApiBase(`${protocol}//${hostname.replace(/^app\./, 'api.')}`);
    }

    if (hostname === 'localhost' || hostname === '127.0.0.1') {
      return 'http://localhost:3001';
    }

    return normalizeApiBase(origin);
  }

  return '';
}
