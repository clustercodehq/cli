import { stripVTControlCharacters } from 'node:util';
import type { Command } from 'commander';
import pc from 'picocolors';
import { UserError } from './user-error.js';
import { Workspace, type ConnectOptions } from './workspace.js';

export interface SignedInOptions extends ConnectOptions {
  json?: boolean;
}

/** The options a signed-in command takes. `tenant: false` is for one that cannot tell tenants apart. */
export function signedInOptions(command: Command, { tenant = true } = {}): Command {
  command.option('--account <email>', 'Use this saved account');
  if (tenant) command.option('--tenant <name>', 'Work in this tenant');
  return command.option('--json', 'Output raw JSON');
}

/** Says what went wrong on stderr, so that `--json` on stdout stays parseable. */
export async function reportErrors(run: () => Promise<void>): Promise<void> {
  try {
    await run();
  } catch (e) {
    if (!(e instanceof UserError)) throw e;
    process.stderr.write(`${pc.red('✗')} ${plain(e.message)}\n`);
    process.exitCode = 1;
  }
}

/** Runs a command's work signed in, and signs out again however it ends. */
export function signedIn<A extends unknown[], O extends SignedInOptions>(
  work: (ws: Workspace, opts: O, ...args: A) => Promise<void>,
  how: { ignoreLink?: boolean } = {},
): (...all: unknown[]) => Promise<void> {
  // Commander passes the arguments, then the options, then the command itself.
  return (...all) => reportErrors(async () => {
    const opts = all.at(-2) as O;
    const ws = await Workspace.connect(opts, how);
    try {
      await work(ws, opts, ...(all.slice(0, -2) as A));
    } finally {
      await ws.session.close();
    }
  });
}

/** Agents, tickets and other people wrote much of what is shown; none of it may steer the terminal. */
export const plain = (text: string): string => stripVTControlCharacters(text).replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '');

export function print(opts: { json?: boolean }, data: unknown, text: string): void {
  console.log(opts.json ? JSON.stringify(data, null, 2) : plain(text));
}

export function table(rows: readonly (readonly (string | number | null | undefined)[])[], empty = 'none'): string {
  if (rows.length === 0) return empty;
  const cells = rows.map((r) => r.map((c) => String(c ?? '-').replace(/\s+/g, ' ')));
  const widths = cells[0].map((_, i) => Math.max(...cells.map((r) => r[i].length)));
  return cells.map((r) => r.map((c, i) => (i === r.length - 1 ? c : c.padEnd(widths[i]))).join('  ')).join('\n');
}
