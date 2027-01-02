/** Something the user can act on. Shown as its message alone, without a stack trace. */
export class UserError extends Error {}

export function fail(message: string): never {
  throw new UserError(message);
}
