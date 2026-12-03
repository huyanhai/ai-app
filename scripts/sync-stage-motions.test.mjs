import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, readFile, readdir, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { syncStageMotions } from './sync-stage-motions.mjs';

const fbx = Buffer.concat([Buffer.from('Kaydara FBX Binary  \0\x1a\0'), Buffer.from([20, 30, 0, 0]), Buffer.alloc(32)]);
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jR5kAAAAASUVORK5CYII=', 'base64');
const jpeg = Buffer.from([255, 216, 255, 224, 0, 2, 255, 217]);
const webp = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBPVP8 ')]);

test('downloads original assets, retains failed URLs, reuses valid files, and reruns safely', async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), 'stage-motion-sync-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const requests = [];
  const server = createServer((request, response) => {
    requests.push(request.url);
    const bytes = { '/motion': fbx, '/preview': png, '/jpeg': jpeg, '/webp': webp }[request.url];
    if (bytes) response.end(bytes);
    else if (request.url === '/invalid') response.end('<html>Expired</html>');
    else { response.statusCode = 403; response.end('Expired'); }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const catalogPath = path.join(directory, 'catalog.json');
  const publicDir = path.join(directory, 'public');
  const reportPath = path.join(directory, 'report.json');
  const original = [
    { id: 'download', name: 'Run', fileUrl: `${origin}/motion`, image: `${origin}/preview`, expiresAt: 1, duration: 4, custom: { keep: true } },
    { id: 'expired', name: 'Expired', fileUrl: `${origin}/expired-motion`, image: `${origin}/expired-image`, expiresAt: 1 },
    { id: 'cached', fileUrl: `${origin}/unused-motion`, image: `${origin}/unused-image` },
    { id: 'invalid', fileUrl: `${origin}/invalid`, image: `${origin}/invalid` },
    { id: 'webp', fileUrl: `${origin}/motion`, image: `${origin}/webp` },
  ];
  await writeFile(catalogPath, JSON.stringify(original));
  const cacheDir = path.join(publicDir, 'stage/motions/cache');
  const imageDir = path.join(publicDir, 'stage/motions/images');
  await mkdir(cacheDir, { recursive: true });
  await mkdir(imageDir, { recursive: true });
  await writeFile(path.join(cacheDir, 'cached.fbx'), fbx);
  await writeFile(path.join(imageDir, 'cached.jpg'), jpeg);
  const options = { catalogPath, publicDir, reportPath, log() {} };
  const report = await syncStageMotions(options);
  const catalog = JSON.parse(await readFile(catalogPath, 'utf8'));
  assert.equal(catalog.length, original.length);
  assert.deepEqual(catalog[0], { ...original[0], sourceFileUrl: original[0].fileUrl, sourceImageUrl: original[0].image, fileUrl: '/stage/motions/cache/download.fbx', image: '/stage/motions/images/download.png' });
  assert.deepEqual(catalog[1], original[1], '403 failures preserve the entire original entry');
  assert.deepEqual(catalog[3], original[3], 'HTML success responses are rejected without catalog mutation');
  assert.equal(catalog[2].image, '/stage/motions/images/cached.jpg');
  assert.equal(catalog[4].image, '/stage/motions/images/webp.webp');
  assert.deepEqual(report.counts, { motions: { downloaded: 2, reused: 1, failed: 2 }, images: { downloaded: 2, reused: 1, failed: 2 } });
  assert.equal(report.errors.filter((error) => error.status === 403).length, 2);
  assert.equal(report.errors.filter((error) => /Invalid .* header/.test(error.error)).length, 2);
  assert.ok(requests.includes('/expired-motion'), 'Expired metadata never skips an actual request');
  assert.ok(!requests.includes('/unused-motion') && !requests.includes('/unused-image'), 'Valid cache avoids HTTP entirely');
  assert.deepEqual(await readFile(path.join(cacheDir, 'download.fbx')), fbx);
  assert.deepEqual(await readFile(path.join(imageDir, 'download.png')), png);
  assert.ok(!(await readdir(cacheDir)).some((name) => name.includes('invalid') || name.includes('.tmp-')));
  assert.ok(!(await readdir(imageDir)).some((name) => name.includes('invalid') || name.includes('.tmp-')));
  assert.deepEqual(JSON.parse(await readFile(reportPath, 'utf8')), report);
  requests.length = 0;
  const rerun = await syncStageMotions(options);
  assert.deepEqual(JSON.parse(await readFile(catalogPath, 'utf8')), catalog, 'Rerunning is idempotent');
  assert.deepEqual(rerun.counts, { motions: { downloaded: 0, reused: 3, failed: 2 }, images: { downloaded: 0, reused: 3, failed: 2 } });
  assert.ok(!requests.includes('/motion') && !requests.includes('/preview') && !requests.includes('/webp'));
});
