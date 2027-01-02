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
  awaiting_approval: 'Needs you',
  idle: 'Needs you',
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

export function runWord(run: Pick<WorkflowRun, 'status' | 'parkedReason' | 'stopDetail' | 'waitsFor'>): string {
  if (run.status === 'running' && run.parkedReason) return 'Waiting';
  if (run.status === 'awaiting_input' && run.waitsFor) return 'Waiting';
  if (run.status === 'failed' && run.stopDetail === 'approval_expired') return 'No reply';
  return statusWord(run.status);
}
