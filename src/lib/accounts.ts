import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { Credentials } from './config-store/index.js';

/**
 * Several saved accounts.
 *
 * `~/.clustercode` holds one login, and the worker on this machine runs as it.
 * The others are kept beside it, each in a folder laid out like a home folder.
 * The ClusterCode plugin for Claude Code made that layout and reads it too, so a
 * sign-in through either one is seen by both.
 */
export const getAccountsDir = (): string => join(homedir(), '.clustercode-accounts');

const credentialsIn = (home: string) => join(home, '.clustercode', 'credentials.json');

export interface SavedAccount {
  /** The folder that stands in for the home folder; the real one for the CLI's own login. */
  home: string;
  email: string;
  apiKey: string;
  createdAt: string;
  /** The login in `~/.clustercode`, which the worker uses. */
  own: boolean;
}

function readAccount(home: string, own: boolean): SavedAccount | null {
  try {
    const { email, apiKey, createdAt } = JSON.parse(readFileSync(credentialsIn(home), 'utf8')) as Partial<Credentials>;
    return email && apiKey ? { home, email, apiKey, createdAt: createdAt ?? '', own } : null;
  } catch {
    return null;
  }
}

/** Every saved account once, newest sign-in first. */
export function savedAccounts(): SavedAccount[] {
  const dir = getAccountsDir();
  const homes = existsSync(dir)
    ? readdirSync(dir).filter((name) => !name.startsWith('.')).map((name) => join(dir, name))
    : [];
  const all = [...homes.map((home) => readAccount(home, false)), readAccount(homedir(), true)]
    .filter((a): a is SavedAccount => a !== null)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const seen = new Set<string>();
  return all.filter(({ email }) => {
    const key = email.toLowerCase();
    return seen.has(key) ? false : seen.add(key);
  });
}

/** One folder name for each address, and never one that leaves the accounts folder. */
const folderFor = (email: string) =>
  join(getAccountsDir(), email.trim().toLowerCase().replace(/[^a-z0-9@._+-]/g, '_').replace(/^\.+/, '') || '_');

export function saveAccount(creds: Credentials): void {
  const dir = join(folderFor(creds.email), '.clustercode');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = join(dir, 'credentials.json');
  writeFileSync(file, `${JSON.stringify(creds, null, 2)}\n`, { mode: 0o600 });
  // `mode` applies only to a file that is new.
  if (process.platform !== 'win32') chmodSync(file, 0o600);
}

/** Forgets a saved account on this computer. Never the CLI's own login. */
export function removeAccount(account: SavedAccount): void {
  if (account.own) throw new Error('The CLI\'s own login is not a saved account');
  rmSync(account.home, { recursive: true, force: true });
}

/** The accounts `wanted` may mean: the exact address, else every address that contains it. */
export function matchAccounts(accounts: readonly SavedAccount[], wanted: string): SavedAccount[] {
  const key = wanted.trim().toLowerCase();
  const exact = accounts.filter((a) => a.email.toLowerCase() === key);
  return exact.length ? exact : accounts.filter((a) => a.email.toLowerCase().includes(key));
}
