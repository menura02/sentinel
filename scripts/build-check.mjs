#!/usr/bin/env node
/**
 * Bundles the cron worker and the Pages Functions the way a deploy would,
 * without uploading anything, and checks the worker against the Workers Free
 * plan size limit (3 MiB after compression). Needs no Cloudflare credentials.
 *
 * Usage: npm run build:check
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

/** Workers Free plan: 3 MiB per worker after compression. */
export const WORKER_LIMIT_BYTES = 3 * 1024 * 1024;

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

/**
 * @param {number} bytes
 */
export function formatSize(bytes) {
  return bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(1)} KiB`;
}

/**
 * @param {string[]} args
 * @param {string} cwd
 */
function wrangler(args, cwd) {
  const npx = process.platform === 'win32' ? 'npx.cmd' : 'npx';
  execFileSync(npx, ['wrangler', ...args], { cwd, stdio: ['ignore', 'inherit', 'inherit'], env: { ...process.env, WRANGLER_SEND_METRICS: 'false' } });
}

export function main() {
  const out = mkdtempSync(join(tmpdir(), 'sentinel-build-'));
  try {
    wrangler(['deploy', '--dry-run', '--outdir', join(out, 'worker')], join(root, 'apps/worker'));
    const worker = readFileSync(join(out, 'worker/index.js'));
    const compressed = gzipSync(worker).length;
    console.log(`Worker bundle: ${formatSize(worker.length)}, ${formatSize(compressed)} compressed (limit ${formatSize(WORKER_LIMIT_BYTES)})`);
    if (compressed > WORKER_LIMIT_BYTES) throw new Error('the worker bundle is over the Workers Free plan size limit');

    wrangler(['pages', 'functions', 'build', '--outdir', join(out, 'functions')], join(root, 'apps/panel'));
    const functions = readFileSync(join(out, 'functions/index.js'));
    console.log(`Pages Functions bundle: ${formatSize(functions.length)}, ${formatSize(gzipSync(functions).length)} compressed`);
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    main();
  } catch (err) {
    console.error(`\n✖ ${err instanceof Error ? err.message : err}`);
    process.exit(1);
  }
}
