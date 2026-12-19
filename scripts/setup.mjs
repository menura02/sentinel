#!/usr/bin/env node
/**
 * One-command setup and deploy for Sentinel. Safe to run again: every step
 * checks what already exists.
 *
 *   1. Creates the D1 database "sentinel" if it does not exist and writes its id
 *      into both wrangler.toml files.
 *   2. Applies the migrations to the remote database.
 *   3. Deploys the cron worker (it must exist before the dashboard's service binding).
 *   4. Creates the Pages project if needed and deploys the dashboard.
 *   5. Uploads secrets passed as JSON in SENTINEL_WORKER_SECRETS and
 *      SENTINEL_PANEL_SECRETS, if set. Values are piped through stdin and never printed.
 *
 * Authentication: run `npx wrangler login` first, or set CLOUDFLARE_API_TOKEN
 * and CLOUDFLARE_ACCOUNT_ID (the GitHub Actions workflow does this).
 *
 * Usage: npm run setup
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const DATABASE = 'sentinel';
export const PAGES_PROJECT = 'sentinel-panel';
const PLACEHOLDER_ID = '00000000-0000-0000-0000-000000000000';
const SECRET_NAME = /^[A-Z][A-Z0-9_]{0,63}$/;

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const workerDir = join(root, 'apps/worker');
const panelDir = join(root, 'apps/panel');

/**
 * @param {unknown} list  output of `wrangler d1 list --json`
 * @param {string} name
 * @returns {string | null}
 */
export function findDatabaseId(list, name = DATABASE) {
  if (!Array.isArray(list)) return null;
  const db = list.find((d) => d && d.name === name);
  return db ? String(db.uuid ?? db.database_id ?? '') || null : null;
}

/**
 * Sets database_id in the [[d1_databases]] block for the given database name.
 * @param {string} toml
 * @param {string} id
 * @param {string} name
 */
export function setDatabaseId(toml, id, name = DATABASE) {
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw new Error(`unexpected database id: ${id}`);
  const block = new RegExp(`(database_name\\s*=\\s*"${name}"[\\s\\S]*?database_id\\s*=\\s*")[^"]*(")`);
  if (!block.test(toml)) throw new Error(`no database_id for "${name}" in wrangler.toml`);
  return toml.replace(block, `$1${id}$2`);
}

/**
 * @param {unknown} list  output of `wrangler pages project list --json`
 * @param {string} name
 */
export function hasPagesProject(list, name = PAGES_PROJECT) {
  return Array.isArray(list) && list.some((p) => p && (p['Project Name'] === name || p.name === name));
}

/**
 * Validates a JSON object of secrets. Empty values are dropped.
 * @param {string | undefined} json
 * @param {string} label  environment variable name, for error messages
 * @returns {Record<string, string> | null}
 */
export function parseSecrets(json, label) {
  if (!json || !json.trim()) return null;
  let data;
  try {
    data = JSON.parse(json);
  } catch {
    throw new Error(`${label} is not valid JSON`);
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error(`${label} must be a JSON object`);
  /** @type {Record<string, string>} */
  const out = {};
  for (const [key, value] of Object.entries(data)) {
    if (!SECRET_NAME.test(key)) throw new Error(`${label}: invalid secret name ${JSON.stringify(key)}`);
    if (typeof value !== 'string') throw new Error(`${label}: ${key} must be a string`);
    if (value !== '') out[key] = value;
  }
  return Object.keys(out).length ? out : null;
}

/**
 * Runs wrangler; returns stdout. Output is shown unless capture is set.
 * @param {string[]} args
 * @param {{ cwd?: string, capture?: boolean, input?: string }} [options]
 */
function wrangler(args, options = {}) {
  const npx = process.platform === 'win32' ? 'npx.cmd' : 'npx';
  return execFileSync(npx, ['wrangler', ...args], {
    cwd: options.cwd ?? root,
    input: options.input,
    encoding: 'utf8',
    stdio: [options.input === undefined ? 'inherit' : 'pipe', options.capture ? 'pipe' : 'inherit', 'inherit'],
  });
}

/** wrangler may print warnings before the JSON. */
export function parseJsonOutput(text) {
  const start = text.search(/^[[{]/m);
  return JSON.parse(start >= 0 ? text.slice(start) : text);
}

function step(text) {
  console.log(`\n▶ ${text}`);
}

export async function main() {
  const workerSecrets = parseSecrets(process.env.SENTINEL_WORKER_SECRETS, 'SENTINEL_WORKER_SECRETS');
  const panelSecrets = parseSecrets(process.env.SENTINEL_PANEL_SECRETS, 'SENTINEL_PANEL_SECRETS');

  step(`D1 database "${DATABASE}"`);
  let id = findDatabaseId(parseJsonOutput(wrangler(['d1', 'list', '--json'], { capture: true })));
  if (id) {
    console.log(`exists: ${id}`);
  } else {
    wrangler(['d1', 'create', DATABASE]);
    id = findDatabaseId(parseJsonOutput(wrangler(['d1', 'list', '--json'], { capture: true })));
    if (!id) throw new Error('the database was created but could not be found');
  }
  for (const dir of [workerDir, panelDir]) {
    const file = join(dir, 'wrangler.toml');
    const before = readFileSync(file, 'utf8');
    const after = setDatabaseId(before, id);
    if (after !== before) writeFileSync(file, after);
  }

  step('Migrations');
  wrangler(['d1', 'migrations', 'apply', DATABASE, '--remote'], { cwd: workerDir });

  step('Cron worker');
  wrangler(['deploy'], { cwd: workerDir });
  if (workerSecrets) wrangler(['secret', 'bulk'], { cwd: workerDir, input: JSON.stringify(workerSecrets) });

  step(`Pages project "${PAGES_PROJECT}"`);
  const projects = parseJsonOutput(wrangler(['pages', 'project', 'list', '--json'], { capture: true }));
  if (!hasPagesProject(projects)) wrangler(['pages', 'project', 'create', PAGES_PROJECT, '--production-branch', 'main']);
  if (panelSecrets) {
    // pages secret bulk reads a file: write it to a private temporary folder and remove it right after.
    const dir = mkdtempSync(join(tmpdir(), 'sentinel-'));
    const file = join(dir, 'secrets.json');
    try {
      writeFileSync(file, JSON.stringify(panelSecrets), { mode: 0o600 });
      wrangler(['pages', 'secret', 'bulk', file, '--project-name', PAGES_PROJECT], { cwd: panelDir });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
  wrangler(['pages', 'deploy', '--project-name', PAGES_PROJECT, '--branch', 'main', '--commit-dirty=true'], { cwd: panelDir });

  console.log(`
✔ Sentinel is deployed.

Before you open the dashboard, protect it with Cloudflare Access (see "Getting started" in README.md).
Until ACCESS_TEAM_DOMAIN and ACCESS_AUD are set, every /api request is refused.`);
  if (!workerSecrets) console.log('No worker secrets were given: set TELEGRAM_BOT_TOKEN and ALERT_EMAIL_FROM to send alerts.');
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((err) => {
    console.error(`\n✖ ${err instanceof Error ? err.message : err}`);
    process.exit(1);
  });
}
