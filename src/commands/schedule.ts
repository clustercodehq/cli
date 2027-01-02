import { Command } from 'commander';
import { print, signedIn, signedInOptions, table } from '../lib/signed-in.js';
import { fail } from '../lib/user-error.js';
import { pick, type Workspace } from '../lib/workspace.js';

interface Schedule { id: string; name: string; tenantId: string; enabled: boolean; cronExpression: string | null; timezone: string; nextRunAt: string | null }

const listSchedules = async (ws: Workspace) => ws.within((await ws.session.get<{ schedules: Schedule[] }>('/api/schedules')).schedules);
const findSchedule = async (ws: Workspace, name: string) => pick(await listSchedules(ws), name, 'schedule');

export const scheduleCommand = new Command('schedule').description('See, start and switch schedules');

signedInOptions(scheduleCommand.command('list'))
  .description('List your schedules')
  .action(signedIn(async (ws, opts) => {
    const schedules = await listSchedules(ws);
    print(opts, schedules, table(schedules.map((s) => [
      s.name, s.id, s.enabled ? 'on' : 'off', s.cronExpression, s.timezone, `next ${s.enabled ? s.nextRunAt ?? 'unknown' : 'never'}`, ...(ws.mixed ? [ws.tenantName(s.tenantId)] : []),
    ])));
  }));

signedInOptions(scheduleCommand.command('run'))
  .argument('<schedule>', 'Its name or id')
  .description('Start a schedule\'s work now')
  .action(signedIn(async (ws, opts, name: string) => {
    const schedule = await findSchedule(ws, name);
    const { execution } = await ws.session.post<{ execution: { status: string; skipReason?: string | null } }>(`/api/schedules/${schedule.id}/run`);
    print(opts, execution, `${schedule.name}: ${execution.status}${execution.skipReason ? ` (${execution.skipReason})` : ''} ${ws.where}`);
    // It was asked to start and did not.
    if (execution.status === 'skipped' || execution.status === 'failed') process.exitCode = 1;
  }));

for (const [command, enabled, description] of [
  ['enable', true, 'Turn a schedule on. It then starts work by itself'],
  ['disable', false, 'Turn a schedule off. What already works goes on'],
] as const) {
  signedInOptions(scheduleCommand.command(command))
    .argument('<schedule>', 'Its name or id')
    .description(description)
    .action(signedIn(async (ws, opts, name: string) => {
      const schedule = await findSchedule(ws, name);
      const { schedule: now } = await ws.session.request<{ schedule: Schedule }>('PATCH', `/api/schedules/${schedule.id}`, { enabled });
      // It is left off, without an error, when it has no next time to run.
      if (now.enabled !== enabled) fail(`${schedule.name} is still ${now.enabled ? 'on' : 'off'}. Look at its times: ${ws.url(`/schedules/${schedule.id}`)}`);
      print(opts, { id: schedule.id, enabled }, `${schedule.name} is ${enabled ? 'on' : 'off'} ${ws.where}`);
    }));
}
