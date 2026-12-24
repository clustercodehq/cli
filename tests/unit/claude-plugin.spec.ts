import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { installClaudePlugin, PLUGIN_INDEX_URL, type RunClaude } from '../../src/lib/claude-plugin.js';

const ID = 'clustercode@clustercode';
const entry = (version: string, extra: object = {}) => ({ id: ID, version, scope: 'user', enabled: true, ...extra });

const current = { name: 'clustercode', source: 'url', url: PLUGIN_INDEX_URL };

/** Answers `plugin list` from `lists` in turn and every other command with success, unless `fail` matches it. */
function fakeClaude(
  lists: unknown[][],
  fail?: { match: string; output: string; code?: number | null },
  marketplaces: unknown[] = [current],
) {
  const calls: string[] = [];
  const run: RunClaude = async (args) => {
    const line = args.join(' ');
    calls.push(line);
    if (fail && line.startsWith(fail.match)) {
      return { code: fail.code === undefined ? 1 : fail.code, stdout: fail.output, output: fail.output, timedOut: false };
    }
    const stdout =
      line === 'plugin list --json' ? JSON.stringify(lists.shift() ?? [])
      : line === 'plugin marketplace list --json' ? JSON.stringify(marketplaces)
      : 'ok';
    return { code: 0, stdout, output: stdout, timedOut: false };
  };
  return { run, calls };
}

describe('installClaudePlugin', () => {
  it('installs for the user when the plugin is not there', async () => {
    const { run, calls } = fakeClaude([[], [entry('1.2.0')]], undefined, []);
    assert.deepEqual(await installClaudePlugin(run), { ok: true, version: '1.2.0', previous: null, moved: false, enabled: true });
    assert.deepEqual(calls, [
      '--version',
      'plugin list --json',
      'plugin marketplace list --json',
      `plugin marketplace add ${PLUGIN_INDEX_URL}`,
      'plugin marketplace update clustercode',
      `plugin install ${ID} --scope user`,
      'plugin list --json',
    ]);
  });

  it('updates an existing installation instead of installing again', async () => {
    const { run, calls } = fakeClaude([[entry('1.1.0')], [entry('1.2.0')]]);
    assert.deepEqual(await installClaudePlugin(run), { ok: true, version: '1.2.0', previous: '1.1.0', moved: false, enabled: true });
    assert.ok(calls.includes(`plugin update ${ID} --scope user`), 'the update ran');
    assert.ok(!calls.some((c) => c.startsWith('plugin install')), 'no second install ran');
    assert.ok(!calls.some((c) => c.includes('remove')), 'nothing was removed');
  });

  const oldSources = [
    ['a git repository', { name: 'clustercode', source: 'git', url: 'https://example.com/plugin.git' }, 'https://example.com/plugin.git'],
    ['a GitHub repository', { name: 'clustercode', source: 'github', repo: 'someone/plugin' }, 'someone/plugin'],
    ['a local folder', { name: 'clustercode', source: 'directory', path: '/src/plugin' }, '/src/plugin'],
  ] as const;
  const other = { name: 'other', source: 'git', url: 'https://example.com/other.git' };

  for (const [name, old, source] of oldSources) {
    it(`moves an installation that came from ${name}`, async () => {
      const { run, calls } = fakeClaude([[entry('1.2.0')], [entry('1.2.0')]], undefined, [other, old]);
      assert.deepEqual(await installClaudePlugin(run), { ok: true, version: '1.2.0', previous: '1.2.0', moved: true, enabled: true });
      assert.deepEqual(calls.slice(3, 7), [
        'plugin marketplace remove clustercode',
        `plugin marketplace add ${PLUGIN_INDEX_URL}`,
        'plugin marketplace update clustercode',
        `plugin install ${ID} --scope user`,
      ]);
    });

    it(`puts back an installation from ${name} when the move fails`, async () => {
      const { run, calls } = fakeClaude([[entry('1.1.0')]], { match: `plugin marketplace add ${PLUGIN_INDEX_URL}`, output: '404' }, [old]);
      const result = await installClaudePlugin(run);
      assert.ok(!result.ok && result.previous === 'restored', JSON.stringify(result));
      assert.equal(result.output, '404');
      assert.deepEqual(calls.slice(-3), [
        `plugin marketplace add ${source}`,
        'plugin marketplace update clustercode',
        `plugin install ${ID} --scope user`,
      ]);
    });
  }

  it('also puts it back when the new plugin does not load', async () => {
    const { run } = fakeClaude([[entry('1.1.0')], []], undefined, [oldSources[0][1]]);
    const result = await installClaudePlugin(run);
    assert.ok(!result.ok && result.reason === 'not-loaded' && result.previous === 'restored', JSON.stringify(result));
  });

  it('says so when the old installation cannot be put back', async () => {
    const { run } = fakeClaude([[entry('1.1.0')]], { match: 'plugin marketplace add', output: 'offline' }, [oldSources[0][1]]);
    const result = await installClaudePlugin(run);
    assert.ok(!result.ok && result.previous === 'lost', JSON.stringify(result));
  });

  it('keeps a plugin turned off when it moves', async () => {
    const off = entry('1.2.0', { enabled: false });
    const { run, calls } = fakeClaude([[off], [off]], undefined, [oldSources[0][1]]);
    await installClaudePlugin(run);
    assert.equal(calls.at(-2), `plugin disable ${ID} --scope user`);
  });

  it('installs for the user when only a project has the plugin', async () => {
    const { run, calls } = fakeClaude([[entry('1.2.0', { scope: 'project' })], [entry('1.2.0')]]);
    assert.equal((await installClaudePlugin(run)).ok, true);
    assert.ok(calls.includes(`plugin install ${ID} --scope user`), 'the user-wide install ran');
  });

  it('reports a plugin the user has turned off', async () => {
    const { run } = fakeClaude([[entry('1.2.0', { enabled: false })], [entry('1.2.0', { enabled: false })]]);
    assert.deepEqual(await installClaudePlugin(run), { ok: true, version: '1.2.0', previous: '1.2.0', moved: false, enabled: false });
  });

  it('changes nothing when Claude Code does not run', async () => {
    const { run, calls } = fakeClaude([], { match: '--version', output: '', code: null });
    assert.deepEqual(await installClaudePlugin(run), { ok: false, reason: 'no-claude', output: '' });
    assert.deepEqual(calls, ['--version']);
  });

  for (const match of ['plugin marketplace list', 'plugin marketplace add', 'plugin marketplace update', 'plugin list', 'plugin install']) {
    it(`stops at a failing "${match}" and passes on what Claude Code said`, async () => {
      const { run, calls } = fakeClaude([[]], { match, output: 'boom' });
      const result = await installClaudePlugin(run);
      assert.ok(!result.ok && result.reason === 'command-failed', JSON.stringify(result));
      assert.ok(result.command.startsWith(`claude ${match}`), result.command);
      assert.equal(result.output, 'boom');
      assert.ok(calls.at(-1)?.startsWith(match), 'nothing ran after the failure');
    });
  }

  it('says so when a command never finishes', async () => {
    const run: RunClaude = async (args) =>
      args[0] === '--version'
        ? { code: 0, stdout: '', output: '', timedOut: false }
        : { code: null, stdout: '', output: '', timedOut: true };
    const result = await installClaudePlugin(run);
    assert.ok(!result.ok && result.reason === 'command-failed', JSON.stringify(result));
    assert.match(result.output, /did not finish/);
  });

  it('does not trust a success that left no plugin behind', async () => {
    const { run } = fakeClaude([[], []]);
    assert.deepEqual(await installClaudePlugin(run), { ok: false, reason: 'not-loaded', output: '' });
  });

  it('does not trust a plugin that Claude Code cannot load', async () => {
    const { run } = fakeClaude([[], [entry('1.2.0', { errors: ['cache-miss'] })]]);
    assert.deepEqual(await installClaudePlugin(run), { ok: false, reason: 'not-loaded', output: 'cache-miss' });
  });

  it('fails when the plugin list is not JSON', async () => {
    const { run } = fakeClaude([]);
    const garbled: RunClaude = async (args) =>
      args[1] === 'list' ? { code: 0, stdout: 'hello', output: 'hello', timedOut: false } : run(args);
    const result = await installClaudePlugin(garbled);
    assert.ok(!result.ok && result.reason === 'command-failed', JSON.stringify(result));
    assert.equal(result.command, 'claude plugin list --json');
  });
});
