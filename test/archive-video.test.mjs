import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isArchiveVideo, serveArchiveVideo } from '../archive-video.mjs';

const url = 'https://shaker.example/media-library/video-01.mp4';
const sample = Uint8Array.from({ length: 48 }, (_, index) => index);
const assets = { fetch(request) {
  assert.equal(request.headers.has('Range'), false);
  assert.equal(request.headers.has('If-Range'), false);
  return new Response(request.method === 'HEAD' ? null : sample, { headers: {
    'Content-Length': String(sample.length), 'Content-Type': 'video/mp4', ETag: '"fixture"',
  } });
} };
const get = (range, ifRange) => serveArchiveVideo(new Request(url, { headers: {
  ...(range ? { Range: range } : {}), ...(ifRange ? { 'If-Range': ifRange } : {}),
} }), assets);

test('archive routes are limited to the twelve published MP4s', () => {
  assert.ok(isArchiveVideo('/media-library/video-01.mp4'));
  assert.ok(isArchiveVideo('/media-library/video-12.mp4'));
  assert.ok(!isArchiveVideo('/media-library/video-13.mp4'));
  assert.ok(!isArchiveVideo('/media-library/README.md'));
});

test('archive serves exact single, open-ended and suffix byte ranges', async () => {
  for (const [range, start, end] of [['bytes=4-8', 4, 8], ['bytes=45-', 45, 47], ['bytes=-3', 45, 47]]) {
    const response = await get(range, '"fixture"');
    assert.equal(response.status, 206);
    assert.equal(response.headers.get('Accept-Ranges'), 'bytes');
    assert.equal(response.headers.get('Content-Range'), 'bytes ' + start + '-' + end + '/48');
    assert.equal(response.headers.get('Content-Length'), String(end - start + 1));
    assert.deepEqual(new Uint8Array(await response.arrayBuffer()), sample.slice(start, end + 1));
  }
});

test('archive respects If-Range, returns 416 for unsatisfiable bounds and supports HEAD', async () => {
  const full = await get('bytes=2-3', '"previous"');
  assert.equal(full.status, 200);
  assert.deepEqual(new Uint8Array(await full.arrayBuffer()), sample);
  const unavailable = await get('bytes=48-49');
  assert.equal(unavailable.status, 416);
  assert.equal(unavailable.headers.get('Content-Range'), 'bytes */48');
  const head = await serveArchiveVideo(new Request(url, { method: 'HEAD' }), assets);
  assert.equal(head.status, 200);
  assert.equal(head.body, null);
  assert.equal(head.headers.get('Accept-Ranges'), 'bytes');
});
