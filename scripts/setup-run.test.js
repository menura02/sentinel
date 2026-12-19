/**
 * The setup script's deploy sequence, with wrangler and file writes replaced
 * by fakes: nothing here talks to Cloudflare or changes wrangler.toml.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const ID = '3f2a9c1e-1111-4222-8333-944455556666';

const exec = vi.hoisted(() => vi.fn());
const fs = vi.hoisted(() => ({ writeFileSync: vi.fn(), rmSync: vi.fn(), mkdtempSync: vi.fn(() => '/tmp/sentinel-test') }));

vi.mock('node:child_process', () => ({ execFileSync: exec }));
vi.mock('node:fs', async (importOriginal) => ({ ...(await importOriginal()), ...fs }));

const { main, parseJsonOutput } = await import('./setup.mjs');

/**
 * A fake wrangler. state.databases and state.projects are what the account holds.
 * @param {{ databases?: object[], projects?: object[], createFindsDatabase?: boolean }} state
 */
function fakeWrangler(state) {
  exec.mockImplementation((cmd, args) => {
    const command = args.slice(1, 4).join(' ');
    if (command.startsWith('d1 list')) return `Some warning\n${JSON.stringify(state.databases ?? [])}`;
    if (command.startsWith('d1 create')) {
      if (state.createFindsDatabase !== false) state.databases = [{ uuid: ID, name: 'sentinel' }];
      return '';
    }
    if (command.startsWith('pages project list')) return JSON.stringify(state.projects ?? []);
    return '';
  });
}

const calls = () => exec.mock.calls.map(([, args, options]) => ({ args: args.slice(1).join(' '), cwd: options.cwd, input: options.input }));

beforeEach(() => {
  exec.mockReset();
  fs.writeFileSync.mockClear();
  fs.rmSync.mockClear();
  vi.spyOn(console, 'log').mockImplementation(() => {});
  delete process.env.SENTINEL_WORKER_SECRETS;
  delete process.env.SENTINEL_PANEL_SECRETS;
});

describe('parseJsonOutput', () => {
  it('skips warnings printed before the JSON', () => {
    expect(parseJsonOutput('▲ [WARNING] update available\n[{"a":1}]')).toEqual([{ a: 1 }]);
    expect(parseJsonOutput('{"b":2}')).toEqual({ b: 2 });
    expect(() => parseJsonOutput('no json')).toThrow();
  });
});

describe('setup', () => {
  it('creates everything on a fresh account, in order', async () => {
    fakeWrangler({});
    await main();
    expect(calls().map((c) => c.args)).toEqual([
      'd1 list --json',
      'd1 create sentinel',
      'd1 list --json',
      'd1 migrations apply sentinel --remote',
      'deploy',
      'pages project list --json',
      'pages project create sentinel-panel --production-branch main',
      'pages deploy --project-name sentinel-panel --branch main --commit-dirty=true',
    ]);
    expect(calls()[3].cwd).toMatch(/apps[\\/]worker$/);
    expect(calls()[4].cwd).toMatch(/apps[\\/]worker$/);
    expect(calls()[7].cwd).toMatch(/apps[\\/]panel$/);
    // The new id goes into both wrangler.toml files.
    expect(fs.writeFileSync).toHaveBeenCalledTimes(2);
    for (const [file, content] of fs.writeFileSync.mock.calls) {
      expect(file).toMatch(/wrangler\.toml$/);
      expect(content).toContain(`database_id = "${ID}"`);
    }
  });

  it('skips what already exists on a second run', async () => {
    fakeWrangler({ databases: [{ uuid: ID, name: 'sentinel' }], projects: [{ 'Project Name': 'sentinel-panel' }] });
    await main();
    const args = calls().map((c) => c.args);
    expect(args).not.toContain('d1 create sentinel');
    expect(args.some((a) => a.startsWith('pages project create'))).toBe(false);
    expect(args).toContain('deploy');
  });

  it('stops when the new database cannot be found', async () => {
    fakeWrangler({ createFindsDatabase: false });
    await expect(main()).rejects.toThrow('the database was created but could not be found');
    expect(calls().map((c) => c.args)).not.toContain('deploy');
  });

  it('passes worker secrets through stdin, never as arguments', async () => {
    process.env.SENTINEL_WORKER_SECRETS = JSON.stringify({ TELEGRAM_BOT_TOKEN: 'bot-secret-value', EMPTY: '' });
    fakeWrangler({ databases: [{ uuid: ID, name: 'sentinel' }], projects: [{ name: 'sentinel-panel' }] });
    await main();
    const bulk = calls().find((c) => c.args === 'secret bulk');
    expect(JSON.parse(bulk.input)).toEqual({ TELEGRAM_BOT_TOKEN: 'bot-secret-value' });
    for (const c of calls()) expect(c.args).not.toContain('bot-secret-value');
    for (const [message] of vi.mocked(console.log).mock.calls) expect(String(message)).not.toContain('bot-secret-value');
  });

  it('writes panel secrets to a private temporary file and removes it', async () => {
    process.env.SENTINEL_PANEL_SECRETS = JSON.stringify({ ACCESS_AUD: 'aud-value' });
    fakeWrangler({ databases: [{ uuid: ID, name: 'sentinel' }], projects: [{ name: 'sentinel-panel' }] });
    await main();
    const write = fs.writeFileSync.mock.calls.find(([file]) => String(file).endsWith('secrets.json'));
    expect(write[1]).toBe('{"ACCESS_AUD":"aud-value"}');
    expect(write[2]).toEqual({ mode: 0o600 });
    expect(calls().map((c) => c.args)).toContain(`pages secret bulk ${write[0]} --project-name sentinel-panel`);
    expect(fs.rmSync).toHaveBeenCalledWith('/tmp/sentinel-test', { recursive: true, force: true });
  });

  it('removes the secrets file even when the upload fails', async () => {
    process.env.SENTINEL_PANEL_SECRETS = JSON.stringify({ ACCESS_AUD: 'aud-value' });
    fakeWrangler({ databases: [{ uuid: ID, name: 'sentinel' }], projects: [{ name: 'sentinel-panel' }] });
    const fake = exec.getMockImplementation();
    exec.mockImplementation((cmd, args, options) => {
      if (args.slice(1, 4).join(' ') === 'pages secret bulk') throw new Error('upload failed');
      return fake(cmd, args, options);
    });
    await expect(main()).rejects.toThrow('upload failed');
    expect(fs.rmSync).toHaveBeenCalledWith('/tmp/sentinel-test', { recursive: true, force: true });
  });

  it('refuses bad secrets before touching the account', async () => {
    process.env.SENTINEL_WORKER_SECRETS = '{"lowercase":"x"}';
    fakeWrangler({});
    await expect(main()).rejects.toThrow('invalid secret name');
    expect(exec).not.toHaveBeenCalled();
  });
});
