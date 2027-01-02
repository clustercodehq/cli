import { isDeepStrictEqual } from 'node:util';
import { fail } from './user-error.js';

export interface WorkflowNode {
  id: string;
  kind: string;
  label?: string;
  parent?: string;
  config: Record<string, unknown>;
}
export interface WorkflowEdge { id: string; from: string; to: string; branchLabel?: string | null }
export interface WorkflowInput { name: string; required?: boolean; description?: string }
export interface WorkflowGraph {
  entryNodeId?: string;
  nodes: WorkflowNode[];
  edges: WorkflowEdge[];
  inputs?: WorkflowInput[];
}

/** What of a workflow is written and changed here. Where it runs is left to the console. */
export interface WorkflowDefinition {
  name?: string;
  description?: string | null;
  timeoutMinutes?: number;
  graph: WorkflowGraph;
  /** The version it was read from. */
  updatedAt?: string;
}

/** Reads what `workflow show --json` prints, or a workflow file as the ClusterCode plugin writes it. */
export function parseDefinition(text: string): WorkflowDefinition {
  let data: Record<string, unknown>;
  try {
    data = JSON.parse(text) as Record<string, unknown>;
  } catch (e) {
    return fail(`That is not JSON: ${(e as Error).message}`);
  }
  const graph = data?.graph as WorkflowGraph | undefined;
  if (!graph || !Array.isArray(graph.nodes) || !Array.isArray(graph.edges)) {
    return fail('That is not a workflow: it needs a graph with nodes and edges. `clustercode workflow show <name> --json` prints one to start from.');
  }
  const pluginFile = typeof data.workflowName === 'string';
  const name = pluginFile ? data.workflowName : data.name;
  const description = pluginFile ? data.workflowDescription : data.description;
  return {
    graph,
    ...(typeof name === 'string' ? { name } : {}),
    ...(typeof description === 'string' || description === null ? { description } : {}),
    ...(typeof data.timeoutMinutes === 'number' ? { timeoutMinutes: data.timeoutMinutes } : {}),
    ...(typeof data.updatedAt === 'string' ? { updatedAt: data.updatedAt } : {}),
  };
}

/** What would change, in words. Leaves out what `next` does not mention, which stays as it is. */
export function definitionChanges(next: WorkflowDefinition, live: WorkflowDefinition): string[] {
  const out: string[] = [];
  if (next.description !== undefined && (next.description ?? '') !== (live.description ?? '')) out.push('description changes');
  if (next.timeoutMinutes !== undefined && next.timeoutMinutes !== live.timeoutMinutes) out.push(`time limit: ${live.timeoutMinutes} to ${next.timeoutMinutes} minutes`);
  for (const [kind, one] of [['nodes', 'step'], ['edges', 'connection']] as const) {
    const before = new Map<string, WorkflowNode | WorkflowEdge>(live.graph[kind].map((x) => [x.id, x]));
    const after = new Map<string, WorkflowNode | WorkflowEdge>(next.graph[kind].map((x) => [x.id, x]));
    for (const [id, x] of after) {
      if (!before.has(id)) out.push(`${one} ${id} is added`);
      else if (!isDeepStrictEqual(x, before.get(id))) out.push(`${one} ${id} changes`);
    }
    for (const id of before.keys()) if (!after.has(id)) out.push(`${one} ${id} is removed`);
  }
  if (next.graph.entryNodeId !== live.graph.entryNodeId) out.push('the first step changes');
  if (!isDeepStrictEqual(next.graph.inputs ?? [], live.graph.inputs ?? [])) out.push('inputs change');
  return out;
}

/** "Deploy · Approve" for a step inside a workflow that runs as a step. */
export function stepName(graph: WorkflowGraph | undefined, id: string): string {
  const names: string[] = [];
  const seen = new Set<string>();
  for (let node = graph?.nodes.find((n) => n.id === id); node && !seen.has(node.id); node = graph?.nodes.find((n) => n.id === node?.parent)) {
    seen.add(node.id);
    names.unshift(node.label ?? node.id);
  }
  return names.join(' · ') || id;
}

export function describeWorkflow(w: WorkflowDefinition): string {
  const inputs = w.graph.inputs ?? [];
  return [
    `${w.name}${w.description ? `: ${w.description}` : ''}`,
    `Time limit: ${w.timeoutMinutes} minutes`,
    inputs.length ? 'Inputs:' : 'Inputs: none',
    ...describeInputs(inputs),
    'Steps:',
    ...w.graph.nodes.map((n) => {
      const next = w.graph.edges.filter((e) => e.from === n.id).map((e) => `${e.branchLabel ? `${e.branchLabel}: ` : ''}${stepName(w.graph, e.to)}`);
      return `  ${stepName(w.graph, n.id)} (${n.kind}, ${n.id})${next.length ? ` -> ${next.join(', ')}` : ''}`;
    }),
  ].join('\n');
}

export const describeInputs = (inputs: readonly WorkflowInput[]): string[] =>
  inputs.map((i) => `  ${i.name}${i.required ? '' : ' (optional)'}${i.description ? `: ${i.description}` : ''}`);

/** The values to start with, checked against what the workflow takes. */
export function checkInputs(declared: readonly WorkflowInput[], given: Record<string, string>): Record<string, string> {
  const unknown = Object.keys(given).filter((k) => !declared.some((d) => d.name === k));
  const missing = declared.filter((d) => d.required && !given[d.name]?.trim()).map((d) => d.name);
  if (unknown.length || missing.length) {
    fail([
      unknown.length ? `Unknown input: ${unknown.join(', ')}` : '',
      missing.length ? `Missing input: ${missing.join(', ')}` : '',
      declared.length ? 'This workflow takes:' : 'This workflow takes no inputs.',
      ...describeInputs(declared),
    ].filter(Boolean).join('\n'));
  }
  return given;
}
