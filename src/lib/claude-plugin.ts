import { runProcess, type ProcessResult } from './run-process.js';

/**
 * The marketplace index that Claude Code installs from and updates by.
 *
 * It lives on a branch, not in a release: Claude Code takes any github.com
 * address, a release asset included, for a repository to clone. The plugin's zip
 * is a release asset, which the index names together with its SHA-256.
 */
export const PLUGIN_INDEX_URL =
  'https://raw.githubusercontent.com/clustercodehq/dist/claude-plugin/marketplace.json';

const MARKETPLACE = 'clustercode';
export const PLUGIN_ID = `clustercode@${MARKETPLACE}`;

/** Claude Code gives up on its own downloads after 2 minutes. */
const COMMAND_TIMEOUT_MS = 3 * 60_000;

export type RunClaude = (args: string[]) => Promise<ProcessResult>;

/**
 * Run `claude` from the PATH.
 *
 * On Windows an npm installation is a `.cmd` file, which Node cannot start
 * directly, so `cmd` looks it up. Pass only fixed arguments: `cmd` would
 * interpret characters such as `&`.
 */
export const runClaude: RunClaude = (args) =>
  process.platform === 'win32'
    ? runProcess('cmd', ['/d', '/c', 'claude', ...args], COMMAND_TIMEOUT_MS)
    : runProcess('claude', args, COMMAND_TIMEOUT_MS);

export type InstallFailure =
  | { ok: false; reason: 'no-claude' | 'not-loaded'; output: string; previous?: PreviousInstall }
  | { ok: false; reason: 'command-failed'; command: string; output: string; previous?: PreviousInstall };

export type InstallResult =
  | { ok: true; version: string; previous: string | null; moved: boolean; enabled: boolean }
  | InstallFailure;

/** What became of an installation that had to be removed before a failure. Absent when nothing was removed. */
type PreviousInstall = 'restored' | 'lost';

interface PluginEntry {
  id: string;
  version: string;
  scope: string;
  enabled: boolean;
  errors?: string[];
}

interface MarketplaceEntry {
  name: string;
  // Which one is there depends on the kind of source
  url?: string;
  repo?: string;
  path?: string;
}

class InstallError extends Error {
  constructor(readonly failure: InstallFailure) {
    super(failure.reason);
  }
}

/** Install the plugin for the user, in every project, or update it when it is there. */
export async function installClaudePlugin(
  run: RunClaude = runClaude,
  indexUrl: string = PLUGIN_INDEX_URL,
): Promise<InstallResult> {
  const claude = async (...args: string[]): Promise<ProcessResult> => {
    const result = await run(args);
    if (result.code !== 0) {
      const output = result.timedOut ? `${result.output}\nIt did not finish in time.` : result.output;
      throw new InstallError({ ok: false, reason: 'command-failed', command: `claude ${args.join(' ')}`, output: output.trim() });
    }
    return result;
  };
  const list = async <T>(...args: string[]): Promise<T[]> => {
    const { stdout } = await claude(...args, '--json');
    try {
      const entries: unknown = JSON.parse(stdout);
      if (Array.isArray(entries)) return entries as T[];
    } catch {
      // Reported below, like any other answer that is not a list
    }
    throw new InstallError({ ok: false, reason: 'command-failed', command: `claude ${args.join(' ')} --json`, output: stdout.trim() });
  };
  const installed = async (): Promise<PluginEntry | undefined> =>
    (await list<PluginEntry>('plugin', 'list')).find((p) => p.id === PLUGIN_ID && p.scope === 'user');
  const addAndInstall = async (source: string, action: 'install' | 'update' | null, enabled: boolean): Promise<void> => {
    // Adding a known marketplace does nothing, and does not fetch the newest
    // index either, so that is a step of its own.
    await claude('plugin', 'marketplace', 'add', source);
    await claude('plugin', 'marketplace', 'update', MARKETPLACE);
    if (action) await claude('plugin', action, PLUGIN_ID, '--scope', 'user');
    // A new installation is always turned on
    if (action === 'install' && !enabled) await claude('plugin', 'disable', PLUGIN_ID, '--scope', 'user');
  };

  const version = await run(['--version']);
  if (version.code !== 0) return { ok: false, reason: 'no-claude', output: version.output.trim() };

  let restore: (() => Promise<void>) | null = null;
  try {
    const before = await installed();
    const known = (await list<MarketplaceEntry>('plugin', 'marketplace', 'list')).find((m) => m.name === MARKETPLACE);
    const moved = known !== undefined && known.url !== indexUrl;
    const enabled = before?.enabled ?? true;
    if (moved) {
      // Claude Code refuses to change a marketplace's source. Removing it also
      // uninstalls the plugin, so a failure from here on puts the old one back.
      const source = known.url ?? known.repo ?? known.path ?? '';
      await claude('plugin', 'marketplace', 'remove', MARKETPLACE);
      restore = async () => {
        await run(['plugin', 'marketplace', 'remove', MARKETPLACE]);
        await addAndInstall(source, before ? 'install' : null, enabled);
      };
    }
    await addAndInstall(indexUrl, before && !moved ? 'update' : 'install', enabled);

    const after = await installed();
    if (!after || after.errors?.length) {
      throw new InstallError({ ok: false, reason: 'not-loaded', output: after?.errors?.join('\n') ?? '' });
    }
    return { ok: true, version: after.version, previous: before?.version ?? null, moved, enabled: after.enabled };
  } catch (err) {
    if (!(err instanceof InstallError)) throw err;
    if (!restore) return err.failure;
    const previous = await restore().then(() => 'restored' as const, () => 'lost' as const);
    return { ...err.failure, previous };
  }
}
