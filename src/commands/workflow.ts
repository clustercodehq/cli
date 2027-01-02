import { Command } from 'commander';
import { collect, readInput, splitPair } from '../lib/read-input.js';
import { print, signedIn, signedInOptions, table, type SignedInOptions } from '../lib/signed-in.js';
import { formatTaskRef } from '../lib/task-ref.js';
import { runWord, type WorkflowRun } from '../lib/task-words.js';
import { fail } from '../lib/user-error.js';
import { checkInputs, definitionChanges, describeWorkflow, parseDefinition, type WorkflowDefinition } from '../lib/workflow-definition.js';
import { pick, type Workspace } from '../lib/workspace.js';

interface Workflow extends WorkflowDefinition {
  id: string;
  name: string;
  tenantId: string;
  status: string;
  updatedAt: string;
  activeRuns: { running: number; awaitingInput: number };
}

const listWorkflows = async (ws: Workspace) => ws.within(await ws.session.pages<Workflow>('/api/workflows', 'rows'));
const findWorkflow = async (ws: Workspace, name: string) => pick(await listWorkflows(ws), name, 'workflow');

/** Only what may be written back. `updatedAt` says which version an update was based on. */
const definitionOf = (w: Workflow): WorkflowDefinition & { id: string } => ({
  id: w.id, name: w.name, description: w.description ?? null, timeoutMinutes: w.timeoutMinutes, graph: w.graph, updatedAt: w.updatedAt,
});

export const workflowCommand = new Command('workflow').description('See, change and start workflows');

signedInOptions(workflowCommand.command('list'))
  .description('List your workflows and what is going on in them')
  .action(signedIn(async (ws, opts) => {
    const workflows = await listWorkflows(ws);
    print(opts, workflows, table(workflows.map((w) => [
      w.name, w.id, w.status, `working ${w.activeRuns.running}`, `needs you ${w.activeRuns.awaitingInput}`, ...(ws.mixed ? [ws.tenantName(w.tenantId)] : []),
    ])));
  }));

signedInOptions(workflowCommand.command('show'))
  .argument('<workflow>', 'Its name or id')
  .description('Show a workflow\'s inputs and steps. With --json, its whole definition, to edit and give to `update`')
  .action(signedIn(async (ws, opts, name: string) => {
    const workflow = await findWorkflow(ws, name);
    print(opts, definitionOf(workflow), `${describeWorkflow(workflow)}\n${ws.url(`/workflows/${workflow.id}`)}`);
  }));

signedInOptions(workflowCommand.command('create'))
  .requiredOption('--file <path>', 'The definition as JSON, or - to read it from a pipe')
  .option('--name <name>', 'What to call it, instead of the name in the definition')
  .option('--project <project>', 'The project it belongs to. Without it, the one this repository is linked to')
  .description('Create a workflow from a definition')
  .action(signedIn(async (ws, opts: SignedInOptions & { file: string; name?: string; project?: string }) => {
    const { graph, description, timeoutMinutes, ...read } = parseDefinition(readInput(opts.file));
    const name = opts.name ?? read.name ?? fail('What is it called? Add --name.');
    const project = await ws.project(opts.project);
    const tenantId = project?.tenantId ?? ws.tenant().id;
    // Two with one name cannot be told apart by it afterwards.
    if ((await listWorkflows(ws)).some((w) => w.tenantId === tenantId && w.name === name)) fail(`There is already a workflow "${name}". Change it with \`clustercode workflow update\`, or choose another name.`);
    const { workflow } = await ws.session.post<{ workflow: Workflow }>('/api/workflows', { tenantId, projectId: project?.id ?? null, name, description, timeoutMinutes, graph });
    print(opts, definitionOf(workflow), `Created ${workflow.name}: ${ws.url(`/workflows/${workflow.id}`)} ${ws.where}`);
  }));

signedInOptions(workflowCommand.command('update'))
  .argument('<workflow>', 'Its name or id')
  .requiredOption('--file <path>', 'The new definition as JSON, or - to read it from a pipe')
  .option('--dry-run', 'Only say what would change')
  .option('--force', 'Replace it even if it changed after the definition was read, or the definition does not say when that was')
  .description('Change a workflow to a new definition, and say what changed')
  .action(signedIn(async (ws, opts: SignedInOptions & { file: string; dryRun?: boolean; force?: boolean }, name: string) => {
    const next = parseDefinition(readInput(opts.file));
    const live = await findWorkflow(ws, name);
    // Most likely the wrong file, which would replace every step.
    if (next.name !== undefined && next.name !== live.name) fail(`That definition is of "${next.name}", not "${live.name}". An update does not rename a workflow: do that in the console, or take the name out.`);
    const changes = definitionChanges(next, live);
    const done = (updated: boolean, text: string) => print(opts, { id: live.id, updated, changes }, text);
    const listed = changes.map((c) => `  ${c}`).join('\n');
    if (changes.length === 0) return done(false, `${live.name} is already like that.`);
    const stale = !opts.force && next.updatedAt !== live.updatedAt;
    if (opts.dryRun) return done(false, `${live.name} would change:\n${listed}${stale ? '\nIt needs --force: the definition is not based on the version in ClusterCode.' : ''}`);
    if (stale) {
      fail(`${next.updatedAt ? `${live.name} changed in ClusterCode after that definition was read` : 'That definition does not say which version it is based on'}. Read it again with \`workflow show --json\`, or add --force to replace it. It would change:\n${listed}`);
    }
    const { graph, description, timeoutMinutes } = next;
    await ws.session.request('PATCH', `/api/workflows/${live.id}`, { graph, description, timeoutMinutes });
    return done(true, `Updated ${live.name}: ${ws.url(`/workflows/${live.id}`)} ${ws.where}\n${listed}`);
  }));

signedInOptions(workflowCommand.command('run'))
  .argument('<workflow>', 'Its name or id')
  .option('--input <name=value>', 'A value it takes. Give it again for each', collect)
  .option('--input-file <name=path>', 'A value from a file', collect)
  .option('--name <name>', 'What to call this task')
  .description('Start a workflow')
  .action(signedIn(async (ws, opts: SignedInOptions & { input?: string[]; inputFile?: string[]; name?: string }, name: string) => {
    const given: Record<string, string> = {};
    for (const pair of opts.input ?? []) { const [k, v] = splitPair(pair, '--input'); given[k] = v; }
    for (const pair of opts.inputFile ?? []) { const [k, v] = splitPair(pair, '--input-file'); given[k] = readInput(v); }
    const workflow = await findWorkflow(ws, name);
    const inputs = checkInputs(workflow.graph.inputs ?? [], given);
    const { runId } = await ws.session.post<{ runId: string }>(`/api/workflows/${workflow.id}/run`, { firedBy: 'api', inputs, ...(opts.name ? { name: opts.name } : {}) });
    const ref = formatTaskRef({ kind: 'workflow', workflowId: workflow.id, id: runId });
    const url = ws.url(`/workflows/${workflow.id}/tasks/${runId}`);
    print(opts, { ref, url }, `Started ${workflow.name}: ${url} ${ws.where}\n${ref}`);
  }));

signedInOptions(workflowCommand.command('tasks'))
  .argument('<workflow>', 'Its name or id')
  .description('List a workflow\'s latest tasks')
  .action(signedIn(async (ws, opts, name: string) => {
    const workflow = await findWorkflow(ws, name);
    const { rows } = await ws.session.get<{ rows: WorkflowRun[] }>(`/api/workflows/${workflow.id}/tasks?pageSize=20`);
    print(opts, rows, table(rows.map((r) => [`#${r.number}`, runWord(r), r.startedAt, r.name, formatTaskRef({ kind: 'workflow', workflowId: workflow.id, id: r.id })])));
  }));
