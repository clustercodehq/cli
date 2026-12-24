import { describe, it, beforeEach, afterEach } from 'node:test';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const cliRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const isWin = process.platform === 'win32';

/** A stand-in for Claude Code: logs its arguments and remembers whether the plugin was installed. */
const FAKE_CLAUDE = `
import { appendFileSync, existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const dir = import.meta.dirname ?? process.env.FAKE_DIR;
const line = process.argv.slice(2).join(' ');
appendFileSync(join(dir, 'calls.log'), line + '\\n');
if (line.startsWith('plugin install')) writeFileSync(join(dir, 'installed'), '');
if (line === 'plugin list --json') {
  const plugin = { id: 'clustercode@clustercode', version: '1.2.0', scope: 'user', enabled: true };
  console.log(JSON.stringify(existsSync(join(dir, 'installed')) ? [plugin] : []));
}
if (line === 'plugin marketplace list --json') console.log('[]');
if (process.env.FAKE_FAIL && line.startsWith(process.env.FAKE_FAIL)) { console.error('blocked by policy'); process.exit(1); }
`;

describe('plugin install', () => {
  let dir: string;
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'clustercode-plugin-')); });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  function writeClaude(binDir: string): void {
    mkdirSync(binDir, { recursive: true });
    const script = join(dir, 'fake.mjs');
    writeFileSync(script, FAKE_CLAUDE);
    const file = join(binDir, isWin ? 'claude.cmd' : 'claude');
    writeFileSync(file, isWin
      ? `@"${process.execPath}" "${script}" %*\r\n`
      : `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`);
    chmodSync(file, 0o755);
  }

  function run(env: NodeJS.ProcessEnv = {}) {
    // Windows spells it `Path`; drop every casing, or the child may see the real one.
    const base = Object.fromEntries(Object.entries(process.env).filter(([k]) => k.toUpperCase() !== 'PATH'));
    const system = isWin ? `;${process.env.SystemRoot}\\System32` : ':/bin:/usr/bin';
    const r = spawnSync(process.execPath, ['--import', 'tsx', join(cliRoot, 'src', 'cli.ts'), 'plugin', 'install'], {
      encoding: 'utf-8',
      cwd: cliRoot,
      timeout: 30_000,
      // An empty home, so that the computer's own Claude Code is neither found nor changed
      env: { ...base, PATH: join(dir, 'bin') + system, HOME: dir, USERPROFILE: dir, FAKE_DIR: dir, NO_COLOR: '1', ...env },
    });
    assert.equal(r.signal, null, 'the command was killed by the test timeout');
    return { output: r.stdout + r.stderr, exitCode: r.status };
  }

  it('installs the plugin and says how to load it', () => {
    writeClaude(join(dir, 'bin'));
    const { output, exitCode } = run();
    assert.equal(exitCode, 0, output);
    assert.match(output, /1\.2\.0 installed/);
    assert.match(output, /Restart Claude Code/);
    assert.match(readFileSync(join(dir, 'calls.log'), 'utf-8'), /plugin install clustercode@clustercode --scope user/);
  });

  it('can be repeated', () => {
    writeClaude(join(dir, 'bin'));
    run();
    const { output, exitCode } = run();
    assert.equal(exitCode, 0, output);
    assert.match(output, /already up to date/);
  });

  it('finds Claude Code in its own install folder when that is not on the PATH', () => {
    writeClaude(join(dir, '.local', 'bin'));
    const { output, exitCode } = run();
    assert.equal(exitCode, 0, output);
  });

  it('exits 1 and links the instructions when Claude Code is missing', () => {
    const { output, exitCode } = run();
    assert.equal(exitCode, 1, output);
    assert.match(output, /Claude Code/);
    assert.match(output, /https:\/\/code\.claude\.com/);
    assert.equal(existsSync(join(dir, 'calls.log')), false);
  });

  it('exits 1 with the reason from Claude Code when a step fails', () => {
    writeClaude(join(dir, 'bin'));
    const { output, exitCode } = run({ FAKE_FAIL: 'plugin marketplace add' });
    assert.equal(exitCode, 1, output);
    assert.match(output, /blocked by policy/);
    assert.doesNotMatch(output, /Restart Claude Code/);
  });
});
