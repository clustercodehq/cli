/** The words ClusterCode's own pages use. `--json` keeps the stored status. */
export interface WorkflowRun {
  id: string;
  number: number;
  name: string | null;
  status: string;
  startedAt: string;
  parkedReason?: string | null;
  stopDetail?: string | null;
  waitsFor?: string | null;
}

const WORDS: Record<string, string> = {
  running: 'Working',
  awaiting_input: 'Needs you',
  // Its turn is over and nothing is asked; a message starts the next one.
  idle: 'Done',
  completed: 'Done',
  partial: 'Failed',
  failed: 'Failed',
  cancelled: 'Stopped',
  stopped: 'Stopped',
  skipped: 'Skipped',
  expired: 'No reply',
  needs_you: 'Needs you',
  working: 'Working',
  waiting: 'Waiting',
  no_reply: 'No reply',
  done: 'Done',
};

export const statusWord = (status: string): string => WORDS[status] ?? status;

const OPEN_STEP_WORDS: Record<string, string> = {
  queued: 'Waiting',
  dispatched: 'Waiting',
  running: 'Working',
  deciding: 'Working',
  awaiting_approval: 'Needs you',
  awaiting_answer: 'Needs you',
};

export interface StepState {
  kind?: string;
  phase: string;
  result?: string | null;
  verdict?: { expired?: boolean } | null;
  waitsFor?: string | null;
}

/** How a workflow's step stands. One that closed says only in its result how it went. */
export function stepWord({ kind, phase, result, verdict, waitsFor }: StepState): string {
  if (waitsFor && (phase === 'running' || phase === 'awaiting_approval')) return 'Waiting';
  if (OPEN_STEP_WORDS[phase]) return OPEN_STEP_WORDS[phase];
  if (phase === 'cancelled') return 'Stopped';
  if (result && { run: 'stopped', loop: 'user_cancelled', prototype: 'cancelled' }[kind ?? ''] === result) return 'Stopped';
  if (phase === 'done') {
    const good = { run: 'completed', prototype: 'completed', workflow: 'completed', loop: 'verified' }[kind ?? ''];
    // Decisions and approvals have a branch for a result, and any branch is a good one.
    return !result || !good || result === good ? 'Done' : 'Failed';
  }
  return verdict?.expired ? 'No reply' : 'Failed';
}

export function runWord(run: Pick<WorkflowRun, 'status' | 'parkedReason' | 'stopDetail' | 'waitsFor'>): string {
  if (run.status === 'running' && run.parkedReason) return 'Waiting';
  if (run.status === 'awaiting_input' && run.waitsFor) return 'Waiting';
  if (run.status === 'failed' && run.stopDetail === 'approval_expired') return 'No reply';
  return statusWord(run.status);
}
