/**
 * Synchronous transport classification for UI hints only. The sync client
 * intentionally does not block HTTP: the caller gets a warning and decides.
 */
export function describeWebDavTransport(rawUrl) {
  const raw = String(rawUrl || '').trim();
  if (!raw) return { kind: 'unconfigured', secure: false, warning: false };
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    return { kind: 'invalid', secure: false, warning: true };
  }
  if (parsed.protocol === 'https:') {
    return { kind: 'https', secure: true, warning: false };
  }
  if (parsed.protocol !== 'http:') {
    return { kind: 'invalid', secure: false, warning: true };
  }
  const host = parsed.hostname.toLowerCase();
  const bareHost = host.replace(/^\[|\]$/g, '');
  if (bareHost === 'localhost' || bareHost === '127.0.0.1' || bareHost === '::1') {
    return { kind: 'loopback', secure: false, warning: false };
  }
  if (bareHost.endsWith('.ts.net')) {
    return { kind: 'tailscale', secure: false, warning: false };
  }
  const ipv4 = bareHost.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4) {
    const [a, b] = [Number(ipv4[1]), Number(ipv4[2])];
    if (a === 100 && b >= 64 && b <= 127) {
      return { kind: 'tailscale', secure: false, warning: false };
    }
  }
  if (bareHost.startsWith('fd7a:115c:a1e0:')) {
    return { kind: 'tailscale', secure: false, warning: false };
  }
  return { kind: 'http', secure: false, warning: true };
}
