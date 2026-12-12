import test from 'node:test';
import assert from 'node:assert/strict';
import { BACKDROP_NAMES, backdropResponse } from '../src/backdrops.js';

test('backdrop photos are served as cached webp images and nothing else', async () => {
  assert.deepEqual([...BACKDROP_NAMES].sort(), ['coupe', 'garage', 'highway', 'mountain', 'warehouse']);
  for (const name of BACKDROP_NAMES) {
    const res = backdropResponse(`/media/backdrops/${name}.webp`, 'GET', { 'x-content-type-options': 'nosniff' });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'image/webp');
    assert.match(res.headers.get('cache-control'), /max-age=\d+/);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    const bytes = new Uint8Array(await res.arrayBuffer());
    assert.equal(String.fromCharCode(...bytes.slice(0, 4)), 'RIFF');
    assert.equal(String.fromCharCode(...bytes.slice(8, 12)), 'WEBP');
    assert.ok(bytes.length > 5000 && bytes.length < 120000, `${name} stays small`);
  }
  const head = backdropResponse('/media/backdrops/coupe.webp', 'HEAD', {});
  assert.equal(head.status, 200);
  assert.equal(await head.text(), '');
  for (const path of ['/media/backdrops/../worker.js', '/media/backdrops/toString.webp', '/media/backdrops/coupe.png', '/media/backdrops/', '/api/x'])
    assert.equal(backdropResponse(path, 'GET', {}), null, path);
  assert.equal(backdropResponse('/media/backdrops/coupe.webp', 'POST', {}), null);
});
