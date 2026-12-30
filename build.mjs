import { createHash } from 'node:crypto';
import { cp, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';

const root = new URL('./', import.meta.url);
const output = new URL('dist/', root);
const branch = process.env.WORKERS_CI_BRANCH || process.env.CF_PAGES_BRANCH;
const staging = process.env.SITE_PREVIEW === '1';
const origin = (!branch || branch === 'main') && !staging && process.env.SITE_ORIGIN?.trim();
const preview = !origin;
const siteKey = (!branch || branch === 'main' || staging) ? process.env.TURNSTILE_SITE_KEY?.trim() || '' : '';
if (siteKey && !/^[A-Za-z0-9_-]{10,100}$/.test(siteKey)) throw new Error('Invalid TURNSTILE_SITE_KEY');
if (!preview && !siteKey) throw new Error('Set TURNSTILE_SITE_KEY for production');
if (origin && !/^https:\/\/[^/]+$/.test(origin)) {
  throw new Error('SITE_ORIGIN must be an HTTPS origin with no trailing slash');
}
if (origin) {
  const url = new URL(origin);
  if (url.origin !== origin || url.username || url.password) {
    throw new Error('SITE_ORIGIN must be a normalized HTTPS origin');
  }
}

const read = path => readFile(new URL(path, root), 'utf8');
const emit = (path, data) => writeFile(new URL(path, output), data);
const copy = path => cp(new URL(path, root), new URL(path, output));
const videoSizes = JSON.parse(await read('archive-video-sizes.json'));
for (const [name, size] of Object.entries(videoSizes)) {
  if ((await stat(new URL('media-library/' + name, root))).size !== size) {
    throw new Error('Update archive-video-sizes.json for ' + name);
  }
}
const fileNames = await readdir(output).catch(error => {
  if (error.code === 'ENOENT') return [];
  throw error;
});
if (fileNames.some(name => !['index.html', 'robots.txt', 'sitemap.xml', '_headers',
  'assets', 'media-library', 'book-download-config.js', 'book-download-worker.js'].includes(name))) {
  throw new Error('dist contains unexpected files. Move them out before rebuilding.');
}
await rm(output, { recursive: true, force: true });
await mkdir(new URL('assets/', output), { recursive: true });
await mkdir(new URL('media-library/', output));

let html = await read('index.html');
const embedded = new Map();
html = html.replace(/data:image\/webp;base64,([\w+/=]+)/g, (_, data) => {
  const bytes = Buffer.from(data, 'base64');
  const digest = createHash('sha256').update(bytes).digest('hex').slice(0, 24);
  const path = 'assets/photo-' + digest + '.webp';
  embedded.set(path, bytes);
  return './' + path;
});
for (const [path, bytes] of embedded) await emit(path, bytes);

if (origin) {
  const canonical = new URL('/', origin).href;
  html = html.replace('<meta name="description"', '<link rel="canonical" href="' + canonical +
    '"/>\n<meta property="og:url" content="' + canonical + '"/>\n<meta name="description"');
  html = html.replace(/(<meta (?:property="og:image"|name="twitter:image") content=")\.\//g, '$1' + canonical);
  html = html.replace(/(<script type="application\/ld\+json">)(.*?)(<\/script>)/,
    (_, open, json, close) => open + json.replaceAll('"./', '"' + canonical) + close);
  await emit('sitemap.xml', (await read('sitemap.xml')).replace('SITE_ORIGIN', origin));
}
await emit('robots.txt', preview ? await read('robots.txt') :
  'User-agent: *\nAllow: /\nDisallow: /api/\nDisallow: /__book_download__/\nSitemap: ' + origin + '/sitemap.xml\n');

const hashes = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)]
  .map(match => match[1].replace(/\r\n?/g, '\n'))
  .filter(Boolean)
  .map(script => "'sha256-" + createHash('sha256').update(script).digest('base64') + "'");
const imageHosts = [...new Set([...html.matchAll(/\bsrc="(https:\/\/[^"]+)"/g)]
  .map(match => new URL(match[1]).origin))];
const csp = [
  "default-src 'none'",
  "script-src 'self' https://challenges.cloudflare.com " + hashes.join(' '),
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: " + imageHosts.join(' '),
  "font-src 'self' data:",
  "media-src 'self' blob:",
  "connect-src 'self' https://challenges.cloudflare.com",
  "frame-src 'self' https://challenges.cloudflare.com",
  "worker-src 'self'",
  "frame-ancestors 'none'",
  "base-uri 'none'",
  "object-src 'none'",
  "form-action " + (origin ? origin + '/api/publications/download/' : "'self'"),
].join('; ');
await emit('_headers', [
  '/*',
  '  Content-Security-Policy: ' + csp,
  '  Referrer-Policy: no-referrer',
  '  X-Content-Type-Options: nosniff',
  '  X-Frame-Options: DENY',
  '  Permissions-Policy: camera=(), microphone=(), geolocation=()',
  '  Strict-Transport-Security: max-age=31536000',
  ...(preview ? ['  X-Robots-Tag: noindex, nofollow'] : []),
  '/assets/photo-*',
  '  Cache-Control: public, max-age=31536000, immutable',
  '/book-download-worker.js',
  '  Cache-Control: no-cache',
  '/book-download-config.js',
  '  Cache-Control: no-cache',
  '',
].join('\n'));
await emit('index.html', html);
await copy('assets/shaker-khulief.webp');
await copy('assets/sh-k.svg');
await cp(new URL('assets/fonts/', root), new URL('assets/fonts/', output), { recursive: true });
await cp(new URL('assets/articles/', root), new URL('assets/articles/', output), { recursive: true });
await copy('book-download-worker.js');
await emit('book-download-config.js', (await read('book-download-config.js')).replace("BOOK_TURNSTILE_SITE_KEY = '';",
  'BOOK_TURNSTILE_SITE_KEY = ' + JSON.stringify(siteKey) + ';'));
for (let number = 1; number <= 12; number++) {
  const id = String(number).padStart(2, '0');
  const video = 'video-' + id + '.mp4';
  if (!Object.hasOwn(videoSizes, video)) throw new Error('Missing archive video size for ' + video);
  await copy('media-library/' + video);
  await copy('media-library/poster-' + id + '.webp');
}
console.log('Built dist with ' + embedded.size + ' deduplicated photos (' + (preview ? 'preview' : 'production') + ').');
