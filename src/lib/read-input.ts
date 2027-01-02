import { readFileSync } from 'node:fs';
import { fail } from './user-error.js';

/** A file's text, or what is piped in for `-`. */
export function readInput(file: string): string {
  if (file === '-' && process.stdin.isTTY) fail('Nothing is piped in to read.');
  try {
    return readFileSync(file === '-' ? 0 : file, 'utf8');
  } catch (e) {
    return fail(`Cannot read ${file === '-' ? 'what was piped in' : file}: ${(e as Error).message}`);
  }
}

/** Collects an option that may be given more than once. */
export const collect = (value: string, before: string[] = []): string[] => [...before, value];

export function splitPair(pair: string, flag: string): [string, string] {
  const at = pair.indexOf('=');
  if (at < 1) fail(`${flag} needs name=value`);
  return [pair.slice(0, at), pair.slice(at + 1)];
}
