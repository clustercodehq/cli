import { fail } from './user-error.js';

/**
 * Where a task is. A task somebody started, one that a workflow is, and one
 * that a schedule started each have another address, so lists print these
 * references and every `task` command takes them back.
 */
export type TaskRef =
  | { kind: 'task'; id: string }
  | { kind: 'workflow'; workflowId: string; id: string }
  | { kind: 'schedule'; scheduleId: string; id: string }
  /** An id alone, which does not say which of the three it is. */
  | { kind: 'id'; id: string };

const ID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const exactly = (pattern: string) => new RegExp(`^${pattern}$`, 'i');

export function parseTaskRef(text: string): TaskRef {
  const given = text.trim();
  let path = given;
  if (/^https?:\/\//i.test(given)) {
    try { path = new URL(given).pathname.replace(/\/$/, ''); } catch { /* reported below */ }
  }

  const alone = exactly(`(?:/workflows/(?:tasks|runs)/)?(${ID})`).exec(path);
  if (alone) return { kind: 'id', id: alone[1] };
  const task = exactly(`(?:task:|/(?:tasks|runs)/)(${ID})`).exec(path);
  if (task) return { kind: 'task', id: task[1] };
  const workflow = exactly(`(?:workflow:(${ID})/|/workflows/(${ID})/(?:tasks|runs)/)(${ID})`).exec(path);
  if (workflow) return { kind: 'workflow', workflowId: workflow[1] ?? workflow[2], id: workflow[3] };
  const schedule = exactly(`(?:schedule:(${ID})/|/schedules/(${ID})/(?:tasks|runs|executions)/)(${ID})`).exec(path);
  if (schedule) return { kind: 'schedule', scheduleId: schedule[1] ?? schedule[2], id: schedule[3] };

  if (/^(loop|prototype):/.test(given)) return fail('Loops and prototypes have no commands here yet. Open them in the console, or use `clustercode api`.');
  return fail(`"${text}" is not a task. Use a reference that \`clustercode task list\` prints, an id, or a link to the task.`);
}

export function formatTaskRef(ref: Exclude<TaskRef, { kind: 'id' }>): string {
  if (ref.kind === 'task') return `task:${ref.id}`;
  return ref.kind === 'workflow' ? `workflow:${ref.workflowId}/${ref.id}` : `schedule:${ref.scheduleId}/${ref.id}`;
}

/** The task's address in the API. */
export function taskPath(ref: Exclude<TaskRef, { kind: 'id' }>): string {
  if (ref.kind === 'task') return `/api/tasks/${ref.id}`;
  return ref.kind === 'workflow' ? `/api/workflows/${ref.workflowId}/tasks/${ref.id}` : `/api/schedules/${ref.scheduleId}/executions/${ref.id}`;
}
