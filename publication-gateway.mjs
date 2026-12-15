import { isArchiveVideo, serveArchiveVideo } from './archive-video.mjs';

const apiPath = '/api/publications';
const maxRequestBytes = 8192;
const maxPDFBytes = 100 * 1024 * 1024;
const chunkBytes = 4 * 1024 * 1024;
const books = new Set(['prompt-engineering', 'design-concept', 'digital-transformation']);
const roles = new Set(['student', 'engineer', 'academic']);
const appsScriptHost = 'https://script.google.com';
const googleResponseHost = 'https://script.googleusercontent.com';
let verifiedUpstream;

function reply(status, body) {
  return Response.json(body, { status, headers: {
    'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
  } });
}

async function readPayload(request) {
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
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, used)));
  } catch {
    return null;
  } finally {
    reader.releaseLock();
  }
}

const text = (value, max) => typeof value === 'string' && value.trim().length > 0 && value.length <= max;
const validRequestId = value => text(value, 100) && /^[a-z0-9][a-z0-9-]{11,99}$/i.test(value);
const validGrant = value => text(value, 1500) && /^[\w-]+\.[\w-]+$/.test(value);

function registration(payload) {
  const { book, occupation, name, email, institution = '', lang, requestId, consent } = payload;
  if (!books.has(book) || !roles.has(occupation) || !text(name, 120) ||
      !text(email, 254) || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim()) ||
      typeof institution !== 'string' || institution.length > 180 ||
      consent !== true || !validRequestId(requestId)) return null;
  return { action: 'register', book, occupation, name: name.trim(), email: email.trim().toLowerCase(),
    institution: institution.trim(), lang: lang === 'en' ? 'en' : 'ar', requestId, consent };
}

async function verifyChallenge(token, hostname, secret) {
  if (!text(token, 2048)) return false;
  const result = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
    method: 'POST', body: new URLSearchParams({ secret, response: token }),
    redirect: 'error', signal: AbortSignal.timeout(8000),
  });
  if (!result.ok) throw new Error('challenge_service');
  const report = await result.json();
  return report.success === true && report.hostname === hostname && report.action === 'publication';
}

async function appsScript(endpoint, secret, payload) {
  const address = new URL(endpoint);
  if (address.origin !== appsScriptHost || !/^\/macros\/s\/[\w-]+\/exec$/.test(address.pathname) ||
      address.search || address.hash || address.username || address.password) throw new Error('configuration');
  const signal = AbortSignal.timeout(20000);
  let result = await fetch(address, { method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...payload, gatewaySecret: secret }), redirect: 'manual', signal });
  if (result.status === 302 || result.status === 303) {
    const location = new URL(result.headers.get('location'), address);
    if (location.origin !== googleResponseHost || location.username || location.password) throw new Error('upstream_redirect');
    result = await fetch(location, { redirect: 'error', signal });
  }
  if (!result.ok) throw new Error('upstream');
  return result.json();
}

async function publications(request, env, url) {
  if (request.method !== 'POST') return reply(405, { ok: false, error: 'method' });
  const origin = request.headers.get('origin');
  if ((origin && origin !== url.origin) || request.headers.get('sec-fetch-site') === 'cross-site') {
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
    const [perClient, perGrant] = await Promise.all([
      env.DOWNLOAD_LIMIT.limit({ key: 'ip:' + client }),
      env.DOWNLOAD_LIMIT.limit({ key: 'grant:' + signature }),
    ]);
    if (!perClient.success || !perGrant.success) return reply(429, { ok: false, error: 'busy' });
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
  return reply(200, { ok: true, requestId: result.requestId, token: result.token,
    size: result.size, chunkSize: result.chunkSize });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (isArchiveVideo(url.pathname)) return serveArchiveVideo(request, env.ASSETS);
    if (url.pathname !== apiPath) return reply(404, { ok: false, error: 'not_found' });
    try {
      return await publications(request, env, url);
    } catch {
      console.warn('publication_gateway_upstream_failure');
      return reply(502, { ok: false, error: 'unavailable' });
    }
  },
};
