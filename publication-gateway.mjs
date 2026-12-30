import { isArchiveVideo, parseRange, serveArchiveVideo } from './archive-video.mjs';

const apiPath = '/api/publications';
const maxRequestBytes = 8192;
const maxPDFBytes = 100 * 1024 * 1024;
const chunkBytes = 4 * 1024 * 1024;
const books = new Set(['prompt-engineering', 'design-concept', 'digital-transformation', 'architectural-decision']);
const roles = new Set(['student', 'engineer', 'academic']);
const appsScriptHost = 'https://script.google.com';
const googleResponseHost = 'https://script.googleusercontent.com';
let verifiedUpstream;

const downloadPath = apiPath + '/download/';
const downloadRoute = /^\/api\/publications\/download\/([a-z-]+)\/([a-f0-9-]{36})\/(file|view|open)$/;
const grantCookie = '__Secure-publication-grant';
const fileHeaders = {
  'Cache-Control': 'private, no-store',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
};

function reply(status, body) {
  return Response.json(body, { status, headers: {
    'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
  } });
}

async function readBody(request, decode) {
  const reader = request.body?.getReader();
  if (!reader) return null;
  const buffer = new Uint8Array(maxRequestBytes);
  let used = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (used + value.length > buffer.length) {
        await reader.cancel();
        return null;
      }
      buffer.set(value, used);
      used += value.length;
    }
    return decode(new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, used)));
  } catch {
    return null;
  } finally {
    reader.releaseLock();
  }
}

const readPayload = request => readBody(request, JSON.parse);

const text = (value, max) => typeof value === 'string' && value.trim().length > 0 && value.length <= max;
const validRequestId = value => text(value, 100) && /^[a-z0-9][a-z0-9-]{11,99}$/i.test(value);
const validGrant = value => text(value, 1500) && /^[\w-]+\.[\w-]+$/.test(value);

function registration(payload) {
  const { book, occupation, name, email, institution = '', lang, requestId, phone } = payload;
  if (!books.has(book) || !roles.has(occupation) || !text(name, 120) ||
      !text(phone, 32) || !/^\d{7,20}$/.test(phone.replace(/[\u0660-\u0669]/g,c=>String(c.charCodeAt(0)-1632)).replace(/[\u06f0-\u06f9]/g,c=>String(c.charCodeAt(0)-1776)).replace(/[\s()+.\-]/g,'')) ||
      !text(email, 254) || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim()) ||
      typeof institution !== 'string' || institution.length > 180 ||
      !validRequestId(requestId)) return null;
  return { action: 'register', book, occupation, name: name.trim(), phone: phone.trim(), email: email.trim().toLowerCase(),
    institution: institution.trim(), lang: lang === 'en' ? 'en' : 'ar', requestId };
}

async function withTimeout(ms, operation, cancellation) {
  const controller = new AbortController();
  const abort = () => controller.abort();
  cancellation?.addEventListener('abort', abort, { once: true });
  if (cancellation?.aborted) abort();
  const timer = setTimeout(() => controller.abort(), ms);
  try { return await operation(controller.signal); }
  finally {
    clearTimeout(timer);
    cancellation?.removeEventListener('abort', abort);
  }
}

async function verifyChallenge(token, hostname, secret) {
  if (!text(token, 2048)) return false;
  const report = await withTimeout(8000, async signal => {
    const result = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST', body: new URLSearchParams({ secret, response: token }), redirect: 'manual', signal,
    }).catch(() => { throw new Error('challenge_transport'); });
    if (!result.ok) throw new Error('challenge_service');
    return result.json();
  });
  return report.success === true && report.hostname === hostname && report.action === 'publication';
}

async function appsScript(endpoint, secret, payload, cancellation) {
  const address = new URL(endpoint);
  if (address.origin !== appsScriptHost || !/^\/macros\/s\/[\w-]+\/exec$/.test(address.pathname) ||
      address.search || address.hash || address.username || address.password) throw new Error('configuration');
  return withTimeout(35000, async signal => {
    let result = await fetch(address, { method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...payload, gatewaySecret: secret }), redirect: 'manual', signal
    }).catch(() => { throw new Error('upstream_post'); });
    let previous = address;
    for (let hop = 0; [301, 302, 303, 307, 308].includes(result.status); hop++) {
      const target = result.headers.get('location');
      if (hop >= 4 || !target) throw new Error('upstream_redirect');
      const location = new URL(target, previous);
      if (location.origin !== googleResponseHost || location.username || location.password) throw new Error('upstream_redirect');
      result = await fetch(location, { method: 'GET', redirect: 'manual', signal })
        .catch(() => { throw new Error('upstream_get'); });
      previous = location;
    }
    if (!result.ok) throw new Error('upstream_http_' + result.status);
    return result.json().catch(() => { throw new Error('upstream_json'); });
  }, cancellation);
}

// Only Apps Script authenticates the signed grant and binds it to the private Drive file.
function grantDetails(token, book) {
  if (!validGrant(token)) return null;
  try {
    const { bookId, size, exp } = JSON.parse(atob(token.split('.')[0].replace(/-/g, '+').replace(/_/g, '/')));
    if (bookId === book && Number.isSafeInteger(exp) && exp > Date.now() &&
        Number.isSafeInteger(size) && size >= 5 && size <= maxPDFBytes) return { size, exp };
  } catch {}
  return null;
}

function setGrant(response, path, token, exp) {
  const maxAge = Math.max(0, Math.min(1200, Math.ceil((exp - Date.now()) / 1000)));
  response.headers.set('Set-Cookie',
    grantCookie + '=' + token + '; Path=' + path + '; Max-Age=' + maxAge + '; Secure; HttpOnly; SameSite=Strict');
  return response;
}

function downloadPage(status = 200, token = '') {
  const nonce = crypto.randomUUID();
  const message = status === 410
    ? 'انتهت صلاحية رابط التنزيل أو لا يمكن استخدامه في هذا المتصفح. / This download link expired or is unavailable in this browser.'
    : status === 200
      ? 'اختر تنزيل الملف أو فتحه. / Choose to download or view the PDF.'
      : 'تعذّر تجهيز الملف مؤقتًا. حاول مرة أخرى. / The PDF is temporarily unavailable. Please try again.';
  return new Response(`<!doctype html><html lang="ar"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>PDF</title><p id="status" role="status">${message}</p>
<form method="post" action="./file" ${token ? '' : 'hidden'}>
<input type="hidden" name="token" value="${token}">
<p><button type="submit">تنزيل PDF / Download PDF</button></p>
<p><button type="submit" formaction="./view">فتح PDF / View PDF</button></p>
</form>
<p><a id="external" href="./open${token ? '#' + token : ''}" ${token ? '' : 'hidden'}>فتح الرابط في متصفح خارجي / Open link in an external browser</a></p>
<script nonce="${nonce}">
(() => {
  const token = location.pathname.endsWith('/open') && location.hash.slice(1);
  if (!token) return;
  const form = document.querySelector('form');
  form.elements.token.value = token;
  form.hidden = false;
  document.getElementById('status').textContent = 'اختر تنزيل الملف أو فتحه. إذا لم يعمل، افتح رابط هذه الصفحة في متصفح خارجي. / Download or view the PDF. If your app blocks it, open this page’s link in an external browser.';
})();
</script></html>`, {
    status,
    headers: {
      ...fileHeaders,
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': "default-src 'none'; script-src 'nonce-" + nonce +
        "'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
      'X-Frame-Options': 'DENY',
    },
  });
}

async function downloadChunk(env, token, offset, size, signal) {
  const result = await appsScript(env.APPS_SCRIPT_URL, env.APPS_SCRIPT_GATEWAY_SECRET,
    { action: 'chunk', token, offset }, signal);
  if (result.ok !== true) return { error: result.error };
  const length = Math.min(chunkBytes, size - offset);
  if (result.offset !== offset || !text(result.base64, Math.ceil(length / 3) * 4)) throw new Error('Invalid PDF chunk');
  const bytes = typeof Uint8Array.fromBase64 === 'function'
    ? Uint8Array.fromBase64(result.base64) : Uint8Array.from(atob(result.base64), char => char.charCodeAt(0));
  if (bytes.length !== length || (offset === 0 && String.fromCharCode(...bytes.subarray(0, 5)) !== '%PDF-')) {
    throw new Error('Invalid PDF bytes');
  }
  return { bytes };
}

async function download(request, env, url, match) {
  const [, book, , action] = match;
  if (!books.has(book) || url.origin !== env.PUBLICATION_ORIGIN) return reply(404, { ok: false, error: 'not_found' });
  const path = url.pathname.slice(0, -action.length);
  if (action === 'open') {
    if (request.method === 'GET') return downloadPage();
    if (request.method !== 'POST') return reply(405, { ok: false, error: 'method' });
    if (blockedOrigin(request, url) || request.headers.get('content-type') !== 'application/json') {
      return reply(403, { ok: false, error: 'origin' });
    }
    const token = (await readPayload(request))?.token;
    const grant = grantDetails(token, book);
    if (!grant) return reply(410, { ok: false, error: 'grant_invalid' });
    return setGrant(reply(200, { ok: true }), path, token, grant.exp);
  }
  const fromForm = request.method === 'POST';
  if (!fromForm && request.method !== 'GET' && request.method !== 'HEAD') return reply(405, { ok: false, error: 'method' });
  let token;
  if (fromForm) {
    const origin = request.headers.get('origin');
    // Native form navigations can serialize Origin as null under no-referrer.
    // POST authorization is supplied only in the body, never inferred from cookies.
    if ((origin && origin !== 'null' && origin !== url.origin) ||
        request.headers.get('sec-fetch-site') === 'cross-site' ||
        request.headers.get('content-type')?.split(';')[0].trim() !== 'application/x-www-form-urlencoded') {
      return reply(403, { ok: false, error: 'origin' });
    }
    token = await readBody(request, body => new URLSearchParams(body).get('token'));
  } else {
    token = request.headers.get('cookie')?.split(';').map(part => part.trim())
      .find(part => part.startsWith(grantCookie + '='))?.slice(grantCookie.length + 1);
  }
  const source = fromForm ? 'form' : 'cookie';
  const grant = grantDetails(token, book);
  if (!grant) {
    console.info('publication_pdf', action, source, token ? 'invalid_or_expired' : 'missing_grant');
    return downloadPage(410);
  }
  if (!env.APPS_SCRIPT_URL || !(env.APPS_SCRIPT_GATEWAY_SECRET?.length >= 32) || !env.DOWNLOAD_LIMIT) {
    return downloadPage(503, token);
  }
  const client = request.headers.get('CF-Connecting-IP') || 'local';
  const signature = token.split('.')[1];
  const { size } = grant;
  const range = request.headers.get('Range');
  const bounds = range && !request.headers.has('If-Range') ? parseRange(range, size) : null;
  if (bounds === false) {
    return new Response(null, { status: 416, headers: { ...fileHeaders, 'Content-Range': 'bytes */' + size } });
  }
  const { start, end } = bounds || { start: 0, end: size - 1 };
  const offset = Math.floor(start / chunkBytes) * chunkBytes;
  const abort = new AbortController();
  const cancel = () => abort.abort();
  request.signal.addEventListener('abort', cancel, { once: true });
  if (request.signal.aborted) cancel();
  const cleanup = () => request.signal.removeEventListener('abort', cancel);
  const getChunk = async position => {
    if (!await downloadBudget(env, client, signature)) return { error: 'busy' };
    return downloadChunk(env, token, position, size, abort.signal);
  };
  let first;
  try {
    // Validate authorization before returning PDF headers. Never start a fake download.
    first = await getChunk(offset);
  } catch {
    cleanup();
    console.warn('publication_pdf', action, source, 'upstream_before_body');
    return downloadPage(502, token);
  }
  if (!first.bytes) {
    cleanup();
    const status = first.error === 'grant_invalid' ? 410 : first.error === 'busy' ? 429 : 502;
    console.info('publication_pdf', action, source, status);
    return downloadPage(status, status === 410 ? '' : token);
  }
  const headers = new Headers({
    ...fileHeaders,
    'Content-Type': 'application/pdf',
    'Content-Disposition': (action === 'view' ? 'inline' : 'attachment') + '; filename="' + book + '.pdf"',
    'Accept-Ranges': 'bytes',
    'Content-Length': String(end - start + 1),
  });
  if (bounds) headers.set('Content-Range', 'bytes ' + start + '-' + end + '/' + size);
  const status = bounds ? 206 : 200;
  if (request.method === 'HEAD') {
    cleanup();
    return new Response(null, { status, headers });
  }
  let position = offset;
  const stream = new ReadableStream({
    async pull(controller) {
      try {
        const part = first || await getChunk(position);
        first = null;
        if (!part.bytes) throw new Error('PDF transfer interrupted');
        controller.enqueue(part.bytes.subarray(Math.max(0, start - position), end + 1 - position));
        position += chunkBytes;
        if (position > end) {
          cleanup();
          console.info('publication_pdf', action, source, 'body_complete');
          controller.close();
        }
      } catch {
        cleanup();
        console.warn('publication_pdf', action, source, 'body_interrupted');
        controller.error(new Error('PDF transfer interrupted'));
      }
    },
    cancel() {
      cancel();
      cleanup();
      console.info('publication_pdf', action, source, 'body_cancelled');
    },
  }, { highWaterMark: 0 });
  const body = typeof FixedLengthStream === 'function'
    ? stream.pipeThrough(new FixedLengthStream(end - start + 1)) : stream;
  return new Response(body, { status, headers });
}

function blockedOrigin(request, url) {
  const origin = request.headers.get('origin');
  return (origin && origin !== url.origin) || request.headers.get('sec-fetch-site') === 'cross-site';
}

async function downloadBudget(env, client, signature) {
  const [perClient, perGrant] = await Promise.all([
    env.DOWNLOAD_LIMIT.limit({ key: 'ip:' + client }),
    env.DOWNLOAD_LIMIT.limit({ key: 'grant:' + signature }),
  ]);
  return perClient.success && perGrant.success;
}

async function publications(request, env, url) {
  if (request.method !== 'POST') return reply(405, { ok: false, error: 'method' });
  if (blockedOrigin(request, url)) {
    return reply(403, { ok: false, error: 'origin' });
  }
  if (request.headers.get('content-type')?.split(';')[0].trim() !== 'application/json') {
    return reply(415, { ok: false, error: 'content_type' });
  }
  if (Number(request.headers.get('content-length')) > maxRequestBytes) {
    return reply(413, { ok: false, error: 'invalid_request' });
  }
  if (env.PUBLICATION_ORIGIN !== url.origin || !env.TURNSTILE_SECRET || !env.APPS_SCRIPT_URL ||
      !(env.APPS_SCRIPT_GATEWAY_SECRET?.length >= 32) || !env.REGISTRATION_LIMIT || !env.DOWNLOAD_LIMIT) {
    return reply(503, { ok: false, error: 'unavailable' });
  }
  const payload = await readPayload(request);
  if (!payload || typeof payload !== 'object') return reply(400, { ok: false, error: 'invalid_request' });

  const client = request.headers.get('CF-Connecting-IP') || 'local';
  let input;
  if (payload.action === 'chunk') {
    const { token, offset } = payload;
    if (!validGrant(token) || !Number.isSafeInteger(offset) || offset < 0 ||
        offset >= maxPDFBytes || offset % chunkBytes !== 0) return reply(400, { ok: false, error: 'invalid_request' });
    const signature = token.split('.')[1];
    if (!await downloadBudget(env, client, signature)) return reply(429, { ok: false, error: 'busy' });
    input = { action: 'chunk', token, offset };
  } else if (payload.action === 'register') {
    input = registration(payload);
    if (!input) return reply(400, { ok: false, error: 'invalid_request' });
    if (!(await env.REGISTRATION_LIMIT.limit({ key: client })).success) {
      return reply(429, { ok: false, error: 'busy' });
    }
    if (!(await verifyChallenge(payload.challenge, url.hostname, env.TURNSTILE_SECRET))) {
      return reply(403, { ok: false, error: 'challenge' });
    }
  } else {
    return reply(400, { ok: false, error: 'invalid_request' });
  }

  if (verifiedUpstream?.url !== env.APPS_SCRIPT_URL ||
      verifiedUpstream.secret !== env.APPS_SCRIPT_GATEWAY_SECRET || verifiedUpstream.expires <= Date.now()) {
    const health = await appsScript(env.APPS_SCRIPT_URL, env.APPS_SCRIPT_GATEWAY_SECRET, { action: 'health' });
    if (health.ok !== true || health.protocol !== 'gateway-v1') return reply(503, { ok: false, error: 'unavailable' });
    verifiedUpstream = { url: env.APPS_SCRIPT_URL, secret: env.APPS_SCRIPT_GATEWAY_SECRET, expires: Date.now() + 60000 };
  }
  const result = await appsScript(env.APPS_SCRIPT_URL, env.APPS_SCRIPT_GATEWAY_SECRET, input);
  if (result.ok !== true) {
    if (result.error === 'busy') return reply(429, { ok: false, error: 'busy' });
    if (result.error === 'grant_invalid' && input.action === 'chunk') return reply(410, { ok: false, error: 'grant_invalid' });
    if (result.error === 'request_conflict') return reply(409, { ok: false, error: 'request_conflict' });
    return reply(502, { ok: false, error: 'unavailable' });
  }
  if (input.action === 'chunk') {
    if (result.offset !== input.offset || !text(result.base64, Math.ceil(chunkBytes / 3) * 4) ||
        !/^[A-Za-z0-9+/]+={0,2}$/.test(result.base64)) return reply(502, { ok: false, error: 'unavailable' });
    return reply(200, { ok: true, offset: result.offset, base64: result.base64 });
  }
  if (result.requestId !== input.requestId || !validGrant(result.token) ||
      !Number.isSafeInteger(result.size) || result.size < 5 || result.size > maxPDFBytes ||
      result.chunkSize !== chunkBytes) return reply(502, { ok: false, error: 'unavailable' });
  const grant = grantDetails(result.token, input.book);
  if (!grant || grant.size !== result.size) return reply(502, { ok: false, error: 'unavailable' });
  const path = downloadPath + input.book + '/' + crypto.randomUUID() + '/';
  return setGrant(reply(200, { ok: true, requestId: result.requestId, token: result.token,
    size: result.size, chunkSize: result.chunkSize, downloadPath: path }), path, result.token, grant.exp);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/' || url.pathname === '/index.html') {
      if ((request.method === 'GET' || request.method === 'HEAD') &&
          url.origin === 'https://www.shakerkhulief.com' && env.PUBLICATION_ORIGIN === 'https://shakerkhulief.com') {
        return Response.redirect('https://shakerkhulief.com' + url.pathname + url.search, 308);
      }
      return env.ASSETS.fetch(request);
    }
    if (isArchiveVideo(url.pathname)) return serveArchiveVideo(request, env.ASSETS);
    try {
      if (url.pathname === apiPath) return await publications(request, env, url);
      const match = downloadRoute.exec(url.pathname);
      if (match) return await download(request, env, url, match);
      return reply(404, { ok: false, error: 'not_found' });
    } catch (error) {
      const detail = /^(configuration|challenge_service|challenge_transport|upstream_redirect|upstream_post|upstream_get|upstream_json|upstream_http_\d{3})$/.test(error?.message) ? error.message : error?.name;
      console.warn('publication_gateway_upstream_failure', detail);
      return reply(502, { ok: false, error: 'unavailable' });
    }
  },
};
