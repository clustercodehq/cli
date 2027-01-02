import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fail } from './user-error.js';

/** The project a repository belongs to. Ids and a name, no secrets: it is meant to be committed. */
export interface ProjectLink {
  tenantId: string;
  projectId: string;
  projectName: string;
}

function repoRoot(): string | null {
  const r = spawnSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8', windowsHide: true });
  return r.status === 0 ? r.stdout.trim() : null;
}

const linkIn = (folder: string): string => join(folder, '.clustercode', 'project.json');

export function readLink(): ProjectLink | null {
  const path = linkIn(repoRoot() ?? process.cwd());
  if (!existsSync(path)) return null;
  try {
    const link = JSON.parse(readFileSync(path, 'utf8')) as Partial<ProjectLink>;
    if (link.tenantId && link.projectId) return { tenantId: link.tenantId, projectId: link.projectId, projectName: link.projectName ?? link.projectId };
  } catch {
    // Falls through: never guess the account when the link cannot be read.
  }
  return fail(`${path} cannot be read. Run \`clustercode project link <project>\` to write it again.`);
}

export function writeLink(link: ProjectLink): string {
  // From the home folder it would land among the CLI's own files.
  const path = linkIn(repoRoot() ?? fail('This is not a git repository. Run it in the one to link.'));
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(link, null, 2)}\n`);
  return path;
}

/** `git remote get-url origin` without a login in it, or null. */
export function originUrl(): string | null {
  const r = spawnSync('git', ['remote', 'get-url', 'origin'], { encoding: 'utf8', windowsHide: true });
  return r.status === 0 ? cleanRepoUrl(r.stdout) : null;
}

/** An address ClusterCode can clone: https, and never with a user name or token in it. */
export function cleanRepoUrl(remote: string): string | null {
  const text = remote.trim();
  const ssh = /^(?:ssh:\/\/)?git@([^:/]+)[:/](.+)$/.exec(text);
  try {
    const url = new URL(ssh ? `https://${ssh[1]}/${ssh[2]}` : text);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    url.username = '';
    url.password = '';
    return url.href.replace(/\.git$/, '');
  } catch {
    return null;
  }
}
