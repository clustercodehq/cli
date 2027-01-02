import { print, signedIn, signedInOptions, table } from '../lib/signed-in.js';
import { Command } from 'commander';
import * as clack from '@clack/prompts';
import pc from 'picocolors';
import { spawn, type ChildProcess } from 'node:child_process';
import { dirname } from 'node:path';
import {
  readCredentials,
  readWorkerConfig,
  writeWorkerConfig,
  getOrchestratorUrl,
} from '../lib/config.js';
import { ensureWorkerBinary } from '../lib/worker-binary.js';
import { checkContainerRuntime } from '../lib/checks.js';
import { restoreRawMode, releaseStdin } from '../lib/tty.js';
import { relayWorkerLog } from '../lib/worker-log.js';
import { runDoctor } from './doctor.js';

/** Loopback hosts where the auth bypass is permitted. */
function isLoopbackHost(host: string): boolean {
  return host === 'localhost' || host === '::1' || host === '[::1]' || host.startsWith('127.');
}

/**
 * WS_WORKER_AUTH_BYPASS skips login/registration for local development. It is
 * honored ONLY when the configured orchestrator is on a loopback address, so a
 * set env var can never skip authentication against a remote/production
 * orchestrator. The orchestrator MUST enforce the same gate server-side — this
 * only governs local CLI config setup. Both bypass call sites in this file route
 * through here so the gate can never diverge between them.
 */
function isAuthBypassEnabled(): boolean {
  if (process.env.WS_WORKER_AUTH_BYPASS !== 'true') return false;
  try {
    return isLoopbackHost(new URL(getOrchestratorUrl()).hostname);
  } catch {
    return false;
  }
}

async function fetchTenants(apiKey: string): Promise<Array<{ id: string; name: string }>> {
  const orchestratorUrl = getOrchestratorUrl().replace(/^ws/, 'http').replace(/\/ws\/worker$/, '');
  const res = await fetch(`${orchestratorUrl}/api/tenants`, {
    headers: { Authorization: `Bearer ${apiKey}` },
  });
  if (!res.ok) {
    let serverMessage = '';
    try {
      const json = await res.json();
      serverMessage = json?.error ?? '';
    } catch {
      // ignore parse errors
    }
    if (res.status === 401 || res.status === 403) {
      throw new Error(serverMessage || 'Access denied. Try running "clustercode login" again.');
    }
    throw new Error(
      serverMessage
        ? `Orchestrator error (${res.status}): ${serverMessage}`
        : `Orchestrator returned ${res.status}. Run "clustercode doctor" to diagnose.`,
    );
  }
  return await res.json();
}

export async function ensureWorkerConfig(): Promise<boolean> {
  try {
    return await ensureWorkerConfigInner();
  } finally {
    // Raw mode only — NOT releaseStdin(). Onboarding calls this partway through
    // its wizard and prompts again straight afterwards; unref'ing stdin here
    // made the next prompt render and the process exit without reading it.
    // Whoever owns the command releases stdin when the command is done.
    restoreRawMode();
  }
}

async function ensureWorkerConfigInner(): Promise<boolean> {
  const existing = readWorkerConfig();
  if (existing?.tenantId && existing?.orchestratorUrl) return true;

  const creds = readCredentials();
  if (!creds) {
    clack.log.error('Not logged in. Run ' + pc.bold('clustercode login') + ' first.');
    return false;
  }

  const spinner = clack.spinner();
  spinner.start('Fetching tenants...');

  let tenants: Array<{ id: string; name: string }>;
  try {
    tenants = await fetchTenants(creds.apiKey);
  } catch (err) {
    spinner.stop('Failed to fetch tenants');
    clack.log.error(err instanceof Error ? err.message : 'Could not reach orchestrator.');
    return false;
  }

  spinner.stop(`Found ${tenants.length} ${tenants.length === 1 ? 'tenant' : 'tenants'}`);

  if (tenants.length === 0) {
    clack.log.error('No tenants available. Contact your administrator.');
    return false;
  }

  let selectedTenant: { id: string; name: string };
  if (tenants.length === 1) {
    selectedTenant = tenants[0];
    clack.log.info(`Using tenant: ${pc.bold(selectedTenant.name)}`);
  } else {
    const choice = await clack.select({
      message: 'Select a tenant:',
      options: tenants.map((t) => ({
        value: t.id,
        label: t.name,
        hint: t.id === existing?.tenantId ? 'current' : undefined,
      })),
      initialValue: existing?.tenantId,
    });

    if (clack.isCancel(choice)) {
      clack.cancel('Cancelled.');
      return false;
    }

    selectedTenant = tenants.find((t) => t.id === choice)!;
  }

  const orchestratorUrl = getOrchestratorUrl();
  const wsUrl = orchestratorUrl.startsWith('ws')
    ? orchestratorUrl
    : orchestratorUrl.replace(/^http/, 'ws') + '/ws/worker';

  // A workerId is registered under one tenant, so it cannot be carried across to
  // another: reusing it makes the orchestrator reject the pair. Keep it only
  // while the tenant is unchanged, so re-running setup for the same tenant does
  // not spawn a duplicate worker in the console.
  const keepsTenant = existing?.tenantId === selectedTenant.id;

  writeWorkerConfig({
    workerId: (keepsTenant && existing?.workerId) || crypto.randomUUID(),
    tenantId: selectedTenant.id,
    tenantName: selectedTenant.name,
    orchestratorUrl: wsUrl,
  });

  return true;
}

/**
 * The worker cannot run jobs without a container engine, so refuse to start
 * without one instead of letting the agent fail later with a murkier error.
 *
 * A missing engine is fatal. An engine that is present but not running is only a
 * warning when the user named an engine explicitly (`--podman`/`--docker`),
 * since detection reports the first engine it finds and that may not be theirs.
 * Set CLUSTERCODE_SKIP_RUNTIME_CHECK=1 to bypass.
 *
 * Runs after auth/tenant setup so a brand-new user is told to log in first rather
 * than being sent to fix their container runtime.
 */
function preflightContainerRuntime(explicitRuntime: boolean): void {
  if (process.env.CLUSTERCODE_SKIP_RUNTIME_CHECK === '1') return;

  const check = checkContainerRuntime();
  if (check.status === 'pass') return;

  if (check.engine && explicitRuntime) {
    clack.log.warn(check.detail);
    return;
  }

  clack.log.error(check.detail);
  clack.log.info(`Run ${pc.bold('clustercode onboard')} to set up a container runtime.`);
  process.exit(1);
}

async function startWorkerProcess(
  runtime?: 'podman' | 'docker',
  agent?: { channel?: 'next'; version?: string },
  verbose?: boolean,
): Promise<void> {
  const bypass = isAuthBypassEnabled();

  if (!bypass) {
    const creds = readCredentials();
    if (!creds) {
      console.error(pc.red('Not logged in. Run ') + pc.bold('clustercode login') + pc.red(' first.'));
      process.exit(1);
    }
    const workerConfig = readWorkerConfig();
    if (!workerConfig?.tenantId) {
      console.error(pc.red('No tenant configured. Run ') + pc.bold('clustercode worker'));
      process.exit(1);
    }
  }

  let binary: string;
  const spinner = clack.spinner();
  spinner.start('Preparing worker binary...');
  try {
    const result = await ensureWorkerBinary({ channel: agent?.channel, version: agent?.version });
    switch (result.status) {
      case 'downloaded': spinner.stop(`Downloaded worker ${result.version}`); break;
      case 'up-to-date': spinner.stop(`Worker ${result.version} up to date`); break;
      case 'stale-cache': spinner.stop(`Offline — using cached worker ${result.version}`); break;
      case 'override': spinner.stop('Using local worker binary (CLUSTERCODE_WORKER_BINARY)'); break;
    }
    binary = result.path;
  } catch (err) {
    spinner.stop('Could not prepare worker binary');
    console.error(pc.red(err instanceof Error ? err.message : String(err)));
    process.exit(1);
  }

  // The "Preparing worker binary" spinner above puts stdin into raw mode via
  // @clack/core, and on Windows @clack/core's cleanup skips restoring it (see
  // lib/tty.ts). Restore it BEFORE spawning the child with stdio:'inherit' —
  // otherwise the inherited raw-mode stdin leaves ENABLE_PROCESSED_INPUT off,
  // so Ctrl+C is never translated into a signal and gets swallowed for both the
  // CLI and the worker. Both the normal and auth-bypass paths reach here, so
  // this is the single correct restore point before the worker runs.
  releaseStdin();

  const pkgDir = dirname(binary);

  const env: NodeJS.ProcessEnv = { ...process.env, FORCE_COLOR: '1' };
  if (runtime) env.CONTAINER_RUNTIME = runtime;
  // Verbose is delivered via env, not argv: the agent honors LOG_LEVEL on
  // every released version, whereas its --verbose flag only exists ≥beta.13 —
  // env keeps `clustercode worker --verbose` working with any pinned agent.
  if (verbose) env.LOG_LEVEL = 'debug';

  // stdin stays inherited (the Ctrl+C/TTY fix above depends on it), but
  // stdout/stderr are piped so the agent's slog JSON can be reformatted into
  // readable, colored lines (see lib/worker-log.ts). readline buffers partial
  // chunks into whole lines and flushes the remainder on close, and non-JSON
  // output (panics, raw prints) passes through verbatim.
  const child: ChildProcess = spawn(binary, [], {
    cwd: pkgDir,
    stdio: ['inherit', 'pipe', 'pipe'],
    env,
  });

  for (const [source, sink] of [
    [child.stdout, process.stdout],
    [child.stderr, process.stderr],
  ] as const) {
    if (!source) continue;
    relayWorkerLog(source, sink);
  }

  child.on('exit', (code) => {
    process.exit(code ?? 1);
  });

  const shutdown = () => {
    child.kill('SIGTERM');
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

export interface WorkerOptions {
  podman?: boolean;
  docker?: boolean;
  prerelease?: boolean;
  agentVersion?: string;
  verbose?: boolean;
  doctor?: boolean;
}

export type ResolvedWorkerOptions =
  | { ok: true; runtime: 'podman' | 'docker' | undefined; agent: { channel?: 'next'; version?: string } }
  | { ok: false; error: string };

/**
 * The pure part of the worker's option handling: engine choice and worker-agent
 * version/channel. Kept free of I/O so flags can be validated before anything
 * slow (like `--doctor`) runs.
 */
export function resolveWorkerOptions(opts: WorkerOptions): ResolvedWorkerOptions {
  if (opts.podman && opts.docker) {
    return { ok: false, error: 'Pick one engine: --podman or --docker, not both.' };
  }
  const runtime: 'podman' | 'docker' | undefined = opts.podman
    ? 'podman'
    : opts.docker
      ? 'docker'
      : undefined;

  // Validate a pinned --agent-version as semver (tolerating a leading "v") so a
  // typo can't be interpolated into a bogus release URL and silently 404.
  let agentVersion: string | undefined;
  if (opts.agentVersion) {
    agentVersion = opts.agentVersion.replace(/^v/, '');
    if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(agentVersion)) {
      return {
        ok: false,
        error: `Invalid --agent-version "${opts.agentVersion}". Use a semver like 1.0.0 or 1.0.0-alpha.4.`,
      };
    }
  }

  // Worker-agent version/channel selection (npm-style): --agent-version pins an
  // exact version; --prerelease follows the newest prerelease ('next'); default
  // is the stable 'latest'. --agent-version wins if both are given.
  const agent: { channel?: 'next'; version?: string } = agentVersion
    ? { version: agentVersion }
    : opts.prerelease
      ? { channel: 'next' }
      : {};

  return { ok: true, runtime, agent };
}

export const workerCommand = new Command('worker')
  // `connect` is the same command under the name people reach for when they
  // want this machine online; one Command, so options and behaviour can't drift.
  .alias('connect')
  .description('Start the ClusterCode worker on this machine and connect it to the orchestrator')
  .option('--podman', 'Use Podman as the container engine')
  .option('--docker', 'Use Docker as the container engine')
  .option('--prerelease', 'Use the latest prerelease worker-agent (the "next" channel)')
  .option('--agent-version <version>', 'Pin an exact worker-agent version (e.g. 1.0.0-alpha.4)')
  .option('-v, --verbose', 'Verbose worker-agent logging (debug level)')
  .option('--doctor', 'Run health checks first (offering to fix failures), then connect')
  .action(async (opts: WorkerOptions) => {
    const resolved = resolveWorkerOptions(opts);

    // --doctor runs before the worker's own frame opens (doctor draws and closes
    // its own), and only once the flags are known to be valid, so a typo fails
    // fast instead of after a full round of health checks.
    let doctorUnresolved = false;
    if (opts.doctor && resolved.ok) {
      const outcome = await runDoctor({ keepStdin: true });
      if (outcome.cancelled) {
        releaseStdin();
        // Doctor already closed its frame with clack.cancel(). A clack.log here
        // would draw an orphaned guide bar and a second cancellation line
        // outside that closed box, so write the consequence plainly instead.
        console.error(pc.red('Cancelled — not connecting.'));
        process.exitCode = 1;
        return;
      }
      // Doctor sets a non-zero exit code on failures so it works as a scripted
      // gate. Here it is not the gate — the worker flow owns the exit code.
      process.exitCode = undefined;
      doctorUnresolved = outcome.unresolved;
    }

    clack.intro(pc.bold('ClusterCode Worker'));

    if (!resolved.ok) {
      clack.log.error(resolved.error);
      process.exit(1);
    }
    const { runtime, agent } = resolved;

    // Unresolved doctor failures warn rather than abort: connecting is what was
    // asked for, and the hard prerequisites (login, tenant, container engine)
    // are still enforced below with their own actionable errors.
    if (doctorUnresolved) {
      clack.log.warn(
        `Doctor found issues that are still unresolved — connecting anyway. Run ${pc.bold('clustercode doctor')} to review them.`,
      );
    }

    if (process.env.WS_WORKER_AUTH_BYPASS === 'true' && !isAuthBypassEnabled()) {
      clack.log.warn(
        'WS_WORKER_AUTH_BYPASS is set but ignored — auth bypass is only allowed against a local orchestrator (localhost). Continuing with normal login.',
      );
    }
    const bypass = isAuthBypassEnabled();

    if (bypass) {
      const workerConfig = readWorkerConfig();
      if (!workerConfig) {
        const orchestratorUrl = getOrchestratorUrl();
        const wsUrl = orchestratorUrl.startsWith('ws')
          ? orchestratorUrl
          : orchestratorUrl.replace(/^http/, 'ws') + '/ws/worker';

        writeWorkerConfig({
          workerId: crypto.randomUUID(),
          tenantId: '',
          tenantName: '',
          orchestratorUrl: wsUrl,
        });
        clack.log.info(`Auth bypass — initialized ${pc.dim('~/.clustercode/worker.json')}`);
      }
      preflightContainerRuntime(runtime !== undefined);
      clack.outro('Starting worker (auth bypass)...');
      await startWorkerProcess(runtime, agent, opts.verbose);
      return;
    }

    // Normal mode — ensure login + tenant selection
    const ready = await ensureWorkerConfig();
    if (!ready) {
      // ensureWorkerConfig only restores raw mode (onboarding prompts again after
      // it), so this command has to release stdin itself or a spinner started
      // during tenant setup would keep the event loop alive and hang the exit.
      releaseStdin();
      // Nothing connected, so this is a failure. Without it `--doctor` (which
      // clears doctor's gate code above) would report success to a provisioning
      // script that had just been told the machine is not logged in.
      process.exitCode = 1;
      return;
    }

    // After auth/tenant setup (so a new user sees "not logged in" first, which is
    // the more actionable error) but before the outro, so a runtime failure reads
    // as part of the intro block rather than trailing after "Starting worker...".
    preflightContainerRuntime(runtime !== undefined);

    clack.outro('Starting worker...');
    await startWorkerProcess(runtime, agent, opts.verbose);
  });

// `worker` alone starts one here, so looking at them has a name of its own.
signedInOptions(workerCommand.command('list'))
  .description('List your workers, on this machine and elsewhere. Starts nothing')
  .action(signedIn(async (ws, opts) => {
    const workers = await ws.workers();
    print(opts, workers, table(workers.map((w) => [w.name, w.id, w.status, ...(ws.mixed ? [ws.tenantName(w.tenantId)] : [])])));
  }));
