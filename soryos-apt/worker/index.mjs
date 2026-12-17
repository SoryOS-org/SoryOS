const EXCEPTIONS = new Set([
  'lordos-llm-qwen3-1.7b',
  'lordos-llm-qwen3-4b',
]);

function safeRelativePath(pathname) {
  const raw = pathname.replace(/^\/+/, '');
  if (!raw || raw.includes('\\')) return null;
  const segments = raw.split('/');
  try {
    const decoded = segments.map((part) => decodeURIComponent(part));
    if (decoded.some((part) => !part || part === '.' || part === '..' || /[\\/\0]/.test(part))) return null;
    return decoded.join('/');
  } catch {
    return null;
  }
}

function jsonError(message, status) {
  return new Response(`${JSON.stringify({ error: message })}\n`, {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });
}

function upstreamPackage(relative) {
  const parts = relative.split('/');
  if (parts.length < 4 || parts[0] !== 'pool') return null;
  const packageName = parts[3];
  if (!EXCEPTIONS.has(packageName)) return null;
  if (!parts.at(-1).startsWith(`${packageName}_`) || !parts.at(-1).endsWith('.deb')) return null;
  return packageName;
}

export async function handleRequest(request, env, fetchImpl = fetch) {
  if (request.method !== 'GET' && request.method !== 'HEAD') return jsonError('method not allowed', 405);
  const relative = safeRelativePath(new URL(request.url).pathname);
  if (!relative) return jsonError('invalid path', 400);

  const exception = upstreamPackage(relative);
  if (exception) {
    const base = env.UPSTREAM_APT_BASE_URL || 'https://lordos.org/apt/';
    const target = new URL(relative.split('/').map(encodeURIComponent).join('/'), base);
    return Response.redirect(target, 302);
  }

  if (relative.startsWith('pool/')) {
    let map;
    try {
      const response = await fetchImpl(env.ASSET_MAP_URL, { cf: { cacheTtl: 300, cacheEverything: true } });
      if (!response.ok) return jsonError('asset map unavailable', 503);
      map = await response.json();
    } catch {
      return jsonError('asset map unavailable', 503);
    }
    const target = map.assets?.[relative];
    if (typeof target !== 'string') return jsonError('package asset not found', 404);
    let assetUrl;
    try { assetUrl = new URL(target); } catch { return jsonError('invalid asset map entry', 502); }
    if (assetUrl.protocol !== 'https:' || assetUrl.hostname !== 'github.com' || !assetUrl.pathname.includes('/releases/download/')) {
      return jsonError('invalid asset map entry', 502);
    }
    return Response.redirect(assetUrl, 302);
  }

  if (!(relative.startsWith('dists/') || relative.startsWith('keyrings/') || relative.startsWith('catalog/'))) {
    return jsonError('not found', 404);
  }
  const base = env.METADATA_BASE_URL;
  if (!base) return jsonError('metadata origin is not configured', 503);
  const target = new URL(relative.split('/').map(encodeURIComponent).join('/'), `${base.replace(/\/+$/, '')}/`);
  const headers = new Headers(request.headers);
  headers.delete('host');
  const upstream = await fetchImpl(target, { method: request.method, headers, redirect: 'follow' });
  const responseHeaders = new Headers(upstream.headers);
  responseHeaders.set('access-control-allow-origin', '*');
  responseHeaders.set('x-content-type-options', 'nosniff');
  return new Response(request.method === 'HEAD' ? null : upstream.body, {
    status: upstream.status,
    statusText: upstream.statusText,
    headers: responseHeaders,
  });
}

export default { fetch: (request, env) => handleRequest(request, env) };
