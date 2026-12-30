import videoSizes from './archive-video-sizes.json' with { type: 'json' };

const videoPath = /^\/media-library\/video-(?:0[1-9]|1[0-2])\.mp4$/;

export function isArchiveVideo(path) {
  return videoPath.test(path);
}

export function parseRange(header, size) {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(header);
  if (!match || (!match[1] && !match[2])) return null;
  if (!match[1]) {
    const length = Number(match[2]);
    return length > 0 ? { start: Math.max(0, size - length), end: size - 1 } : false;
  }
  const start = Number(match[1]);
  const end = match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
  return start < size && start <= end ? { start, end } : false;
}

function sliceStream(body, start, end) {
  let offset = 0;
  const transform = new TransformStream({
    transform(chunk, controller) {
      const next = offset + chunk.byteLength;
      if (next > start) controller.enqueue(chunk.subarray(Math.max(0, start - offset), end + 1 - offset));
      offset = next;
      if (offset > end) controller.terminate();
    },
  });
  const sliced = body.pipeThrough(transform);
  // Workers derives the wire Content-Length from a fixed-length stream.
  return typeof FixedLengthStream === 'function'
    ? sliced.pipeThrough(new FixedLengthStream(end - start + 1))
    : sliced;
}

export async function serveArchiveVideo(request, assets) {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD' } });
  }

  const range = request.headers.get('Range');
  const ifRange = request.headers.get('If-Range');
  const upstream = new Request(request);
  upstream.headers.delete('Range');
  upstream.headers.delete('If-Range');
  const response = await assets.fetch(upstream);
  if (response.status !== 200) return response;

  const headers = new Headers(response.headers);
  headers.set('Accept-Ranges', 'bytes');
  const full = () => new Response(response.body, { status: 200, headers });
  if (request.method !== 'GET' || !range || !response.body) return full();
  if (ifRange && !(
    (ifRange.startsWith('"') && ifRange === headers.get('ETag')) ||
    ifRange === headers.get('Last-Modified')
  )) return full();

  const size = Number(headers.get('Content-Length')) || videoSizes[new URL(request.url).pathname.split('/').at(-1)];
  if (!Number.isSafeInteger(size) || size <= 0 || headers.has('Content-Encoding')) return full();
  const bounds = parseRange(range, size);
  if (bounds === null) return full();
  if (bounds === false) {
    await response.body.cancel();
    headers.set('Content-Range', 'bytes */' + size);
    headers.delete('Content-Length');
    return new Response(null, { status: 416, headers });
  }

  const { start, end } = bounds;
  headers.set('Content-Range', 'bytes ' + start + '-' + end + '/' + size);
  headers.set('Content-Length', String(end - start + 1));
  return new Response(sliceStream(response.body, start, end), { status: 206, headers });
}
