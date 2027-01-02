import { Command } from 'commander';
import { cleanRepoUrl, originUrl, writeLink } from '../lib/project-link.js';
import { print, signedIn, signedInOptions, table, type SignedInOptions } from '../lib/signed-in.js';
import { fail } from '../lib/user-error.js';
import type { Project, Workspace } from '../lib/workspace.js';

interface Requirement { key: string; severity: 'blocking' | 'warning'; satisfied: boolean; repoUrls?: string[] }

const named = async (ws: Workspace, name: string | undefined): Promise<Project> =>
  (await ws.project(name)) ?? fail('Which project? Name it, or link this repository to one with `clustercode project link`.');

export const projectCommand = new Command('project').description('See, create and link ClusterCode projects');

signedInOptions(projectCommand.command('list'))
  .description('List your projects')
  .action(signedIn(async (ws, opts) => {
    const projects = await ws.projects();
    print(opts, projects, table(projects.map((p) => [p.name, p.id, p.repository, ...(ws.mixed ? [ws.tenantName(p.tenantId)] : [])])));
  }));

signedInOptions(projectCommand.command('create'))
  .argument('<name>', 'What to call it')
  .option('--repo <url>', 'Its repository. Without it, the origin of the repository you are in')
  .option('--no-repo', 'Create it without a repository')
  .description('Create a project')
  .action(signedIn(async (ws, opts: SignedInOptions & { repo?: string | boolean }, name: string) => {
    let repository: string | null = null;
    if (typeof opts.repo === 'string') repository = cleanRepoUrl(opts.repo) ?? fail(`"${opts.repo}" is not the address of a repository.`);
    else if (opts.repo !== false) repository = originUrl();
    const { project } = await ws.session.post<{ project: Project }>('/api/projects', { tenantId: ws.tenant().id, name, repository });
    print(opts, project, `Created project ${project.name} (${project.id})${repository ? ` for ${repository}` : ', without a repository'} ${ws.where}`);
  }));

signedInOptions(projectCommand.command('link'))
  .argument('<project>', 'Its name or id')
  .description('Save which project this repository belongs to, in .clustercode/project.json')
  .action(signedIn(async (ws, opts, name: string) => {
    const p = await named(ws, name);
    const link = { tenantId: p.tenantId, projectId: p.id, projectName: p.name };
    const path = writeLink(link);
    print(opts, { ...link, path }, `Linked to ${p.name}, in tenant ${ws.tenantName(p.tenantId)}: ${path} ${ws.where}`);
  }, { ignoreLink: true }));

signedInOptions(projectCommand.command('check'))
  .argument('[project]', 'Its name or id. Without it, the project this repository is linked to')
  .description('Check what a task in a project needs: a worker that is online, and access to its repository')
  .action(signedIn(async (ws, opts, name: string | undefined) => {
    const project = await named(ws, name);
    const query = new URLSearchParams({ projectId: project.id, ...(project.repository ? { repoUrl: project.repository } : {}) });
    const [{ requirements }, workers] = await Promise.all([
      ws.session.get<{ requirements: Requirement[] }>(`/api/task-readiness?${query}`),
      ws.workers(),
    ]);
    const online = workers.filter((w) => w.tenantId === project.tenantId && w.status === 'online');
    const missing = requirements.filter((r) => !r.satisfied);
    const ready = online.length > 0 && !missing.some((r) => r.severity === 'blocking');
    print(opts, { project, ready, requirements, workersOnline: online.map(({ id, name: n }) => ({ id, name: n })) }, [
      `${project.name}: ${ready ? 'ready' : 'not ready'}`,
      `Workers online: ${online.map((w) => w.name).join(', ') || 'none. Connect one with `clustercode connect`'}`,
      ...requirements.map((r) => `${r.key}: ${r.satisfied ? 'set' : `missing${r.severity === 'blocking' ? '' : ' (a task can start without it)'}. The user adds it in the console's settings`}`),
    ].join('\n'));
    if (!ready) process.exitCode = 1;
  }));
