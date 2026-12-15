import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile, stat } from 'node:fs/promises';

const dist = new URL('../dist/', import.meta.url);

test('generated metadata identifies Shaker and references the published media', async () => {
  const html = await readFile(new URL('index.html', dist), 'utf8');
  const robots = await readFile(new URL('robots.txt', dist), 'utf8');
  const headers = await readFile(new URL('_headers', dist), 'utf8');
  const canonical = html.match(/<link rel="canonical" href="([^"]+)"/)?.[1];
  const graph = JSON.parse(html.match(/<script type="application\/ld\+json">([^<]+)<\/script>/)[1])['@graph'];
  const person = graph.find(entity => entity['@type'] === 'Person');
  const page = graph.find(entity => entity['@type'] === 'ProfilePage');
  const books = graph.filter(entity => entity['@type'] === 'Book');
  const videos = graph.filter(entity => entity['@type'] === 'VideoObject');
  assert.equal(person.name, 'Shaker Khulief');
  assert.ok(person.alternateName.some(name => /[\u0600-\u06ff]/.test(name)));
  assert.equal(page.mainEntity['@id'], person['@id']);
  assert.equal(graph.find(entity => entity['@type'] === 'WebSite').publisher['@id'], person['@id']);
  assert.equal(books.length, 3);
  assert.equal(videos.length, 12);
  assert.equal(page.hasPart.length, 15);
  assert.equal(new Set(graph.map(entity => entity['@id'])).size, graph.length);
  assert.match(html, /class="ar" lang="ar"/);
  assert.match(html, /class="en" lang="en"/);
  for (const book of books) {
    assert.equal(book.author['@id'], person['@id']);
    assert.ok(html.includes('id="' + book.url.split('#')[1] + '"'));
  }
  for (const video of videos) {
    for (const path of [video.contentUrl, video.thumbnailUrl]) {
      const url = new URL(path, canonical || 'https://example.invalid/');
      assert.ok((await stat(new URL('.' + url.pathname, dist))).isFile());
    }
  }
  if (canonical) {
    assert.ok(html.includes('property="og:url" content="' + canonical + '"'));
    const sitemap = await readFile(new URL('sitemap.xml', dist), 'utf8');
    assert.ok(sitemap.includes('<loc>' + canonical + '</loc>'));
    assert.ok(robots.includes('Sitemap: ' + canonical + 'sitemap.xml'));
    assert.match(robots, /Disallow: \/api\//);
    assert.doesNotMatch(headers, /X-Robots-Tag: noindex/);
  } else {
    assert.match(robots, /Disallow: \/(?:\r?\n|$)/);
    assert.match(headers, /X-Robots-Tag: noindex/);
  }
});
