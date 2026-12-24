import { execSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import type { CheckResult } from './checks.js';

/**
 * Can this Podman apply the limits a DevBox is launched with?
 *
 * Every DevBox is started with a memory limit. That needs the `memory` cgroup
 * controller, and a Podman without it still looks healthy: it answers `info`
 * and builds images, then every launch dies in crun ("open `memory.max` for
 * writing: No such file or directory"). Seen on a Windows worker whose Podman
 * machine had no controllers delegated.
 *
 * The capability is read, never inferred from a version: updating Podman or
 * WSL does not change how an existing machine was set up.
 */

/** Go prints a string slice as `[cpu io memory pids]`, and an empty one as `[]`. */
export const CGROUP_CONTROLLERS_FORMAT = '{{.Host.CgroupControllers}}';

const PROBE_TIMEOUT_MS = 15_000;

/**
 * The controllers Podman reports, or `null` when the answer is not a list.
 * An empty list is an answer (nothing delegated) and must not become `null`.
 */
export function parseCgroupControllers(raw: string | null): string[] | null {
  const match = raw?.trim().match(/^\[([a-z0-9_ ]*)\]$/);
  return match ? match[1].split(' ').filter(Boolean) : null;
}

export function evaluateResourceLimits(controllers: string[] | null): CheckResult {
  const name = 'resource-limits';
  if (controllers === null) {
    return { name, status: 'warn', detail: 'Resource limits unknown — could not read them from Podman' };
  }
  if (!controllers.includes('memory')) {
    return {
      name,
      status: 'fail',
      detail: 'DevBoxes cannot start: Podman cannot apply memory limits (no `memory` cgroup controller)',
    };
  }
  const missing = ['cpu', 'pids'].filter((c) => !controllers.includes(c));
  if (missing.length > 0) {
    return {
      name,
      status: 'warn',
      detail: `Podman cannot apply every limit (missing cgroup controllers: ${missing.join(', ')}) — DevBoxes that set one may not start`,
    };
  }
  return { name, status: 'pass', detail: 'Podman can apply memory, CPU and process limits' };
}

function probeCgroupControllers(): string[] | null {
  try {
    const out = execSync(`podman info --format "${CGROUP_CONTROLLERS_FORMAT}"`, {
      stdio: ['pipe', 'pipe', 'pipe'],
      timeout: PROBE_TIMEOUT_MS,
      cwd: tmpdir(),
      encoding: 'utf-8',
    });
    return parseCgroupControllers(out);
  } catch {
    return null;
  }
}

/**
 * `null` when there is nothing to say: no reachable engine (the runtime check
 * already reports that), or Docker, whose daemon manages its own cgroups.
 */
export function checkResourceLimits(
  runtime: CheckResult,
  probe: () => string[] | null = probeCgroupControllers,
): CheckResult | null {
  if (runtime.status !== 'pass' || runtime.engine?.name !== 'podman') return null;
  return evaluateResourceLimits(probe());
}

/**
 * How to get a Podman that can apply limits. Steps for the person to run, never
 * run by `onboard`: the current machine holds their images, DevBoxes and
 * volumes, so the advice is a second machine beside it.
 */
export function resourceLimitsHint(platform: NodeJS.Platform): string {
  if (platform === 'linux') {
    return [
      'Let your user\'s containers use the memory controller, then log out and back in:',
      '  sudo mkdir -p /etc/systemd/system/user@.service.d',
      '  printf \'[Service]\\nDelegate=cpu cpuset io memory pids\\n\' | sudo tee /etc/systemd/system/user@.service.d/delegate.conf',
      '  sudo systemctl daemon-reload',
      'This needs cgroups v2. Check with: podman info --format "{{.Host.CgroupsVersion}}"',
    ].join('\n');
  }
  return [
    ...(platform === 'win32'
      ? ['Update WSL (2.5.1 or newer) and Podman (6.2 or newer):', '  wsl --update', '  winget upgrade RedHat.Podman']
      : ['Update Podman to the newest version.']),
    'An existing Podman machine keeps its old setup, so create a new one and make it the default:',
    '  podman machine stop',
    '  podman machine init clustercode',
    '  podman machine start clustercode',
    '  podman system connection default clustercode',
    'Your current machine is kept. Its images, DevBoxes and agent sign-ins stay in it and',
    'do not appear in the new one. Do not remove it until you no longer need them.',
  ].join('\n');
}
