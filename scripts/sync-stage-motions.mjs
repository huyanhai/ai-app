#!/usr/bin/env node
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const root = fileURLToPath(new URL('../', import.meta.url));
const imageExtensions = ['jpg', 'png', 'webp', 'gif', 'avif'];
const fbxHeader = Buffer.from('Kaydara FBX Binary  \0\x1a\0');

function fileExtension(bytes, field) {
  if (field === 'fileUrl') {
    return (bytes.length >= 27 && bytes.subarray(0, 23).equals(fbxHeader))
      || /^\s*;\s*FBX\s+\d+\.\d+\.\d+/.test(bytes.subarray(0, 256).toString()) ? 'fbx' : null;
  }
  if (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return 'png';
  if (bytes.length >= 3 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return 'jpg';
  if (bytes.length >= 12 && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') return 'webp';
  if (/^GIF8[79]a/.test(bytes.toString('ascii', 0, 6))) return 'gif';
  if (bytes.length >= 16 && bytes.toString('ascii', 4, 8) === 'ftyp' && /avif|avis/.test(bytes.toString('ascii', 8, 40))) return 'avif';
  return null;
}

async function atomicWrite(destination, data) {
  await mkdir(path.dirname(destination), { recursive: true });
  const temporary = `${destination}.tmp-${process.pid}-${randomUUID()}`;
  try {
    await writeFile(temporary, data, { flag: 'wx' });
    await rename(temporary, destination);
  } finally { await rm(temporary, { force: true }); }
}

export async function syncStageMotions({
  catalogPath = path.join(root, 'backend/src/modules/stage/motion-catalog.json'),
  publicDir = path.join(root, 'frontend/public'),
  reportPath = path.join(root, 'output/stage-motion-sync-report.json'),
  concurrency = 8,
  timeoutMs = 20_000,
  log = console.log,
} = {}) {
  const catalog = JSON.parse(await readFile(catalogPath, 'utf8'));
  if (!Array.isArray(catalog) || catalog.some((entry) => !/^[A-Za-z0-9_-]+$/.test(entry.id))) {
    throw new Error('Catalog must be an array with safe asset IDs');
  }
  const report = {
    generatedAt: new Date().toISOString(),
    catalog: path.resolve(catalogPath),
    entries: catalog.length,
    counts: { motions: { downloaded: 0, reused: 0, failed: 0 }, images: { downloaded: 0, reused: 0, failed: 0 } },
    errors: [],
  };
  const jobs = catalog.flatMap((entry) => ['fileUrl', 'image'].map((field) => ({ entry, field })));
  let next = 0;
  let completed = 0;
  log(`Syncing ${catalog.length} motions and preview images (concurrency ${concurrency}).`);
  async function syncAsset({ entry, field }) {
    const isMotion = field === 'fileUrl';
    const counts = report.counts[isMotion ? 'motions' : 'images'];
    const sourceField = isMotion ? 'sourceFileUrl' : 'sourceImageUrl';
    const original = entry[field];
    const source = /^https?:\/\//i.test(original ?? '') ? original : entry[sourceField];
    const localPrefix = `/stage/motions/${isMotion ? 'cache' : 'images'}/${entry.id}`;
    try {
      for (const extension of isMotion ? ['fbx'] : imageExtensions) {
        const localUrl = `${localPrefix}.${extension}`;
        let bytes;
        try { bytes = await readFile(path.join(publicDir, localUrl.slice(1))); }
        catch (error) { if (error.code === 'ENOENT') continue; throw error; }
        if (fileExtension(bytes, field) !== extension) continue;
        if (/^https?:\/\//i.test(source ?? '')) entry[sourceField] = source;
        entry[field] = localUrl;
        counts.reused++;
        return;
      }
      if (!/^https?:\/\//i.test(source ?? '')) throw new Error('No HTTP source or valid local file');
      const response = await fetch(source, { signal: AbortSignal.timeout(timeoutMs) });
      if (!response.ok) {
        const error = new Error(`HTTP ${response.status} ${response.statusText}`);
        error.status = response.status;
        throw error;
      }
      const bytes = Buffer.from(await response.arrayBuffer());
      const extension = fileExtension(bytes, field);
      if (!extension) throw new Error(isMotion ? 'Invalid FBX file header' : 'Invalid image file header');
      const localUrl = `${localPrefix}.${extension}`;
      await atomicWrite(path.join(publicDir, localUrl.slice(1)), bytes);
      entry[sourceField] = source;
      entry[field] = localUrl;
      counts.downloaded++;
    } catch (error) {
      counts.failed++;
      report.errors.push({ id: entry.id, name: entry.name ?? null, field, url: source ?? original ?? null, ...(error.status ? { status: error.status } : {}), error: error.message });
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, jobs.length) }, async () => {
    while (next < jobs.length) {
      await syncAsset(jobs[next++]);
      completed++;
      if (completed % 50 === 0 || completed === jobs.length) log(`Processed ${completed}/${jobs.length} resources.`);
    }
  }));
  await atomicWrite(catalogPath, `${JSON.stringify(catalog, null, 2)}\n`);
  await atomicWrite(reportPath, `${JSON.stringify(report, null, 2)}\n`);
  const totals = Object.values(report.counts).reduce((total, counts) => ({
    downloaded: total.downloaded + counts.downloaded,
    reused: total.reused + counts.reused,
    failed: total.failed + counts.failed,
  }), { downloaded: 0, reused: 0, failed: 0 });
  log(`Finished: ${totals.downloaded} downloaded, ${totals.reused} reused, ${totals.failed} failed. Report: ${reportPath}`);
  return report;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    const { values } = parseArgs({ options: {
      catalog: { type: 'string' }, 'public-dir': { type: 'string' }, report: { type: 'string' }, help: { type: 'boolean', short: 'h' },
    } });
    if (values.help) {
      console.log('Usage: node scripts/sync-stage-motions.mjs [--catalog FILE] [--public-dir DIR] [--report FILE]\nDownloads FBX and preview images, reuses valid local files, and updates successful catalog URLs.\nDefaults: backend/src/modules/stage/motion-catalog.json, frontend/public, output/stage-motion-sync-report.json.\nUses 8 concurrent requests and a 20-second timeout. Failures keep their original URLs and appear in the report.');
    } else {
      const report = await syncStageMotions({ catalogPath: values.catalog, publicDir: values['public-dir'], reportPath: values.report });
      if (report.errors.length) process.exitCode = 1;
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
