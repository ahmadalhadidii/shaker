import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile, readdir } from 'node:fs/promises';
import { createHash, createHmac } from 'node:crypto';
import vm from 'node:vm';
import gateway from '../publication-gateway.mjs';

const books = ['prompt-engineering', 'design-concept', 'digital-transformation', 'architectural-decision'];
const pdf = Buffer.from('%PDF-1.4\nShaker test fixture\n%%EOF\n');
const sharedSecret = 'local-fixture-secret-not-for-deployment';
const origin = 'https://publication.example';
const env = {
  PUBLICATION_ORIGIN: origin,
  TURNSTILE_SECRET: 'test fixture',
  APPS_SCRIPT_URL: 'https://script.google.com/macros/s/fixture/exec',
  APPS_SCRIPT_GATEWAY_SECRET: sharedSecret,
  REGISTRATION_LIMIT: { limit: async () => ({ success: true }) },
  DOWNLOAD_LIMIT: { limit: async () => ({ success: true }) },
};

function request(body) {
  return new Request(origin + '/api/publications', { method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: origin },
    body: JSON.stringify(body) });
}

function registration(book = books[0]) {
  return { action: 'register', book, requestId: 'fixture-id-00001', lang: 'en',
    name: 'Test Reader', phone: '+1 202 555 0100', email: 'reader@example.invalid', occupation: 'student', challenge: 'fixture' };
}

test('publication page referrals reach the canonical host without redirecting API requests', async () => {
  const apex = 'https://shakerkhulief.com';
  const alias = 'https://www.shakerkhulief.com';
  const production = { ...env, PUBLICATION_ORIGIN: apex,
    ASSETS: { fetch: request => new Response(request.url) } };
  const suffix = '?fbclid=fixture&utm_source=external';
  for (const path of ['/', '/index.html']) {
    const response = await gateway.fetch(new Request(alias + path + suffix), production);
    assert.equal(response.status, 308);
    assert.equal(response.headers.get('location'), apex + path + suffix);
    const canonical = await gateway.fetch(new Request(apex + path + suffix), production);
    assert.equal(await canonical.text(), apex + path + suffix);
  }
  const crossSite = new Request(apex + '/api/publications', {
    method: 'POST', headers: { Origin: alias, 'Sec-Fetch-Site': 'cross-site', 'Content-Type': 'application/json' },
    body: JSON.stringify(registration()),
  });
  const blocked = await gateway.fetch(crossSite, production);
  assert.equal(blocked.status, 403);
  assert.equal((await blocked.json()).error, 'origin');
});

test('gateway handles registration and chunks for every publication and masks upstream data', async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, options) => {
    const host = new URL(url).hostname;
    if (host === 'challenges.cloudflare.com') {
      const token = options.body.get('response');
      return Response.json({ success: token === 'fixture', hostname: 'publication.example', action: 'publication' });
    }
    if (host === 'script.google.com') {
      const input = JSON.parse(options.body);
      assert.equal(input.gatewaySecret, sharedSecret);
      assert.equal(input.challenge, undefined);
      calls.push(input);
      return new Response(null, { status: 302, headers: { Location: 'https://script.googleusercontent.com/fixture' } });
    }
    assert.equal(host, 'script.googleusercontent.com');
    assert.equal(options.method, 'GET');
    assert.equal(options.body, undefined);
    if (new URL(url).pathname === '/fixture') {
      return new Response(null, { status: 302, headers: { Location: '/content' } });
    }
    const input = calls.at(-1);
    if (input.action === 'health') return Response.json({ ok: true, protocol: 'gateway-v1' });
    if (input.action === 'chunk') return input.token === 'expired.fixture'
      ? Response.json({ ok: false, error: 'grant_invalid' })
      : Response.json({ ok: true, offset: input.offset, base64: pdf.toString('base64'), internal: 'masked' });
    return Response.json({ ok: true, requestId: input.requestId, token: 'grant.fixture',
      size: pdf.length, chunkSize: 4194304, privateEmail: 'masked' });
  };
  try {
    for (const book of books) {
      const response = await gateway.fetch(request(registration(book)), env);
      assert.equal(response.status, 200);
      assert.match(response.headers.get('cache-control'), /no-store/);
      const grant = await response.json();
      assert.equal(grant.privateEmail, undefined);
      assert.equal(calls.at(-1).book, book);
      const part = await gateway.fetch(request({ action: 'chunk', token: grant.token, offset: 0 }), env);
      const payload = await part.json();
      assert.equal(payload.internal, undefined);
      assert.deepEqual(Buffer.from(payload.base64, 'base64'), pdf);
    }
    assert.equal((await gateway.fetch(request({ ...registration(), challenge: 'failed' }), env)).status, 403);
    assert.equal((await gateway.fetch(request(registration()), { ...env, TURNSTILE_SECRET: '' })).status, 503);
    assert.equal((await gateway.fetch(request(registration()), { ...env,
      REGISTRATION_LIMIT: { limit: async () => ({ success: false }) } })).status, 429);
    assert.equal((await gateway.fetch(request({ action: 'chunk', token: 'expired.fixture', offset: 0 }), env)).status, 410);
  } finally { globalThis.fetch = originalFetch; }
});

test('Apps Script authenticates the gateway, deduplicates and binds the opaque grant', async () => {
  const source = await readFile(new URL('../integration/google-apps-script.gs', import.meta.url), 'utf8');
  const rows = [];
  const properties = new Map([
    ['GATEWAY_SHARED_SECRET', sharedSecret], ['DOWNLOAD_TOKEN_SECRET', 'local-grant-fixture'],
    ['SHEET_ID', 'private-sheet-fixture'], ...books.map((book, i) =>
      [['BOOK_PROMPT_ENGINEERING_FILE_ID','BOOK_DESIGN_CONCEPT_FILE_ID','BOOK_DIGITAL_TRANSFORMATION_FILE_ID','BOOK_ARCHITECTURAL_DECISION_FILE_ID'][i],
       'private-drive-' + book]),
  ]);
  const sheet = {
    getLastRow: () => rows.length + 1,
    appendRow: row => rows.push(row),
    getRange(row, column, _count, width) {
      const value = item => String(item).replace(/^'/, '');
      return {
        getValue: () => value(rows[row - 2][column - 1]),
        getDisplayValues: () => [rows[row - 2].slice(column - 1, column - 1 + width).map(value)],
        createTextFinder: search => ({ matchEntireCell: () => {
          const found = rows.flatMap((item, index) => value(item[column - 1]) === search
            ? [{ getRow: () => index + 2 }] : []);
          return { findNext: () => found[0], findAll: () => found };
        } }),
      };
    },
  };
  const context = vm.createContext({
    PropertiesService: { getScriptProperties: () => ({
      getProperty: key => properties.get(key), setProperty: (key, value) => properties.set(key, value),
    }) },
    DriveApp: { getFileById: id => {
      assert.ok(books.some(book => id === 'private-drive-' + book));
      return { getSize: () => pdf.length, getMimeType: () => 'application/pdf', getLastUpdated: () => new Date(100) };
    } },
    SpreadsheetApp: { openById: () => ({ getSheetByName: () => sheet }), flush: () => {} },
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock: () => {}, hasLock: () => true }) },
    Utilities: {
      base64EncodeWebSafe: data => Buffer.from(data).toString('base64url'),
      computeHmacSha256Signature: (data, key) => createHmac('sha256', key).update(data).digest(),
      Charset: { UTF_8: 'UTF-8' }, base64DecodeWebSafe: data => Buffer.from(data, 'base64url'),
      newBlob: bytes => ({ getDataAsString: () => bytes.toString('utf8') }),
      base64Encode: data => Buffer.from(data).toString('base64'),
    },
    ScriptApp: { getOAuthToken: () => 'local OAuth fixture' },
    UrlFetchApp: { fetch: () => ({ getResponseCode: () => 206, getContent: () => pdf }) },
    ContentService: { MimeType: { JSON: 'json' }, createTextOutput: text => ({ setMimeType: () => JSON.parse(text) }) },
  });
  vm.runInContext(source, context);
  const post = payload => context.doPost({ postData: { contents: JSON.stringify(payload) } });
  assert.equal(post(registration()).error, 'unauthorized');
  for (const [i, book] of books.entries()) {
    const input = { ...registration(book), gatewaySecret: sharedSecret, requestId: 'fixture-id-0000' + i };
    const grant = post(input);
    assert.equal(grant.ok, true);
    assert.equal(post(input).ok, true);
    assert.equal(post({ ...input, requestId: 'second-id-0000' + i }).ok, true);
    const content = Buffer.from(grant.token.split('.')[0], 'base64url').toString('utf8');
    assert.ok(!content.includes('private-drive-'));
    assert.equal(JSON.parse(content).bookId, book);
    const result = post({ action: 'chunk', gatewaySecret: sharedSecret, token: grant.token, offset: 0 });
    assert.deepEqual(Buffer.from(result.base64, 'base64'), pdf);
  }
  assert.equal(rows.length, books.length);
  assert.deepEqual(rows.map(row => row[2]), books);
  assert.ok(rows.every(row => row[1] instanceof Date || Object.prototype.toString.call(row[1]) === '[object Date]'));
  assert.match(rows.at(-1)[3], /القرار المعماري في العصر الرقمي/);
  assert.equal(rows[0][4], "'Test Reader");
  assert.equal(rows[0][5], "'+1 202 555 0100");
  assert.equal(rows[0][8], '');
});

test('build excludes internal material and hashes the served HTML', async () => {
  const directory = new URL('../dist/', import.meta.url);
  const names = await readdir(directory);
  assert.deepEqual(names.sort(), names.filter(name =>
    ['_headers', 'index.html', 'sitemap.xml', 'robots.txt', 'assets', 'media-library',
      'book-download-config.js', 'book-download-worker.js'].includes(name)).sort());
  const html = await readFile(new URL('index.html', directory), 'utf8');
  const headers = await readFile(new URL('_headers', directory), 'utf8');
  for (const [, script] of html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)) {
    if (!script) continue;
    const hash = createHash('sha256').update(script.replace(/\r\n?/g, '\n')).digest('base64');
    assert.ok(headers.includes("'sha256-" + hash + "'"));
  }
  assert.ok(!html.includes('github.io'));
  assert.ok(!(await readdir(new URL('media-library/', directory))).some(name => !/^(poster-\d+\.webp|video-\d+\.mp4)$/.test(name)));
});
