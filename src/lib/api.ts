import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { SavedAccount } from './accounts.js';
import { getOrchestratorUrl } from './config.js';
import { UserError, fail } from './user-error.js';

export class ApiError extends UserError {
  constructor(message: string, readonly status: number, readonly body: unknown) {
    super(message);
  }
}

const TIMEOUT_MS = 30_000;

/** Where an account's requests go: a set variable, else where its worker connects, else ClusterCode. */
export function consoleUrlFor(account: Pick<SavedAccount, 'home'>): string {
  let address = process.env.ORCHESTRATOR_URL || process.env.CLUSTERCODE_ORCHESTRATOR_URL;
  if (!address) {
    try {
      address = (JSON.parse(readFileSync(join(account.home, '.clustercode', 'worker.json'), 'utf8')) as { orchestratorUrl?: string }).orchestratorUrl;
    } catch {
      // No worker is registered for this account.
    }
  }
  let url: URL;
  try {
    // A worker keeps its socket's address, such as wss://host/ws/worker.
    url = new URL((address || getOrchestratorUrl()).replace(/^ws/, 'http'));
  } catch {
    return fail(`"${address}" is not the address of a ClusterCode server.`);
  }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) || url.hostname.endsWith('.localhost');
  if (url.protocol !== 'https:' && !local) fail(`Refusing to send the login to ${url.origin}, which is not encrypted.`);
  return url.origin;
}

function describe(method: string, path: string, status: number, data: unknown): string {
  const body = (data && typeof data === 'object' ? data : {}) as { error?: unknown; message?: unknown; details?: unknown };
  const said = [body.error, body.message].find((x): x is string => typeof x === 'string');
  const details = body.details ? `\n${JSON.stringify(body.details, null, 2)}` : '';
  return `${method} ${path}: ${status} ${said ?? 'unexpected answer'}${details}`;
}

async function send(baseUrl: string, token: string, method: string, path: string, body?: unknown): Promise<unknown> {
  const url = new URL(path, baseUrl);
  // `//host/…` and a full address both leave the server; the login must not go with them.
  if (url.origin !== baseUrl) fail(`${path} is not an address of ${baseUrl}.`);
  let res: Response;
  let text: string;
  try {
    res = await fetch(url, {
      method,
      headers: { Authorization: `Bearer ${token}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
      redirect: 'error',
    });
    text = await res.text();
  } catch (e) {
    const timedOut = e instanceof Error && e.name === 'TimeoutError';
    // It may have arrived: whoever reads this must look before sending it again.
    const unsure = method === 'GET' ? '' : ' It may have arrived: check before you try again.';
    return fail(`${method} ${url.pathname}: ${timedOut ? 'no answer in 30 seconds' : `cannot reach ${baseUrl}`}.${unsure}`);
  }
  let data: unknown;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    if (res.ok) throw new ApiError(`${method} ${url.pathname}: the server did not answer with JSON`, res.status, text);
  }
  if (!res.ok) throw new ApiError(describe(method, url.pathname, res.status, data), res.status, data);
  return data;
}

/** One account, signed in for the length of a command. */
export class Session {
  private constructor(
    readonly baseUrl: string,
    readonly email: string,
    private readonly token: string,
  ) {}

  /**
   * The API does not take the saved login itself. It is exchanged for a token
   * that lasts 10 minutes, which `close` revokes.
   */
  static async open(account: SavedAccount): Promise<Session> {
    const baseUrl = consoleUrlFor(account);
    try {
      const { access_token: token } = (await send(baseUrl, account.apiKey, 'POST', '/api/auth/embed-token')) as { access_token: string };
      return new Session(baseUrl, account.email, token);
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) {
        return fail(`ClusterCode no longer accepts the login of ${account.email}. Run \`clustercode accounts add\` to sign in again.`);
      }
      throw e;
    }
  }

  async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    return (await send(this.baseUrl, this.token, method, path, body)) as T;
  }

  get<T>(path: string): Promise<T> {
    return this.request<T>('GET', path);
  }

  post<T>(path: string, body: unknown = {}): Promise<T> {
    return this.request<T>('POST', path, body);
  }

  async pages<T>(path: string, key: string): Promise<T[]> {
    const items: T[] = [];
    for (let page = 1; ; page++) {
      const data = await this.get<Record<string, unknown> & { pagination?: { totalPages?: number } }>(
        `${path}${path.includes('?') ? '&' : '?'}page=${page}&pageSize=100`,
      );
      items.push(...(data[key] as T[]));
      if (page >= (data.pagination?.totalPages ?? 1)) return items;
    }
  }

  async close(): Promise<void> {
    // The token ends by itself in minutes, so a failure here is not the user's problem.
    await this.request('POST', '/api/auth/embed-token/revoke').catch(() => {});
  }
}
