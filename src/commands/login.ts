import { Command } from 'commander';
import * as clack from '@clack/prompts';
import pc from 'picocolors';
import { randomBytes, randomInt } from 'node:crypto';
import { createServer } from 'node:http';
import type { Socket } from 'node:net';
import { getOrchestratorUrl, getPortalUrl, readCredentials, saveLogin, type Credentials } from '../lib/config.js';
import { releaseStdin } from '../lib/tty.js';

/** Escape HTML special characters to prevent XSS when interpolating user-controlled strings. */
function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function callbackPage(title: string, message: string, success: boolean, actionUrl?: string, actionLabel?: string): string {
  const safeTitle = escapeHtml(title);
  const safeMessage = escapeHtml(message);
  const safeActionUrl = actionUrl ? encodeURI(actionUrl) : undefined;
  const safeActionLabel = actionLabel ? escapeHtml(actionLabel) : 'Continue';
  const icon = success
    ? '<svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="#10c0f0" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="M9 12l2 2 4-4"/></svg>'
    : '<svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="#e55" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="M15 9l-6 6"/><path d="M9 9l6 6"/></svg>';

  const actionHtml = safeActionUrl
    ? `<a href="${safeActionUrl}" class="action">${safeActionLabel}</a>`
    : '';

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <link rel="icon" type="image/png" href="data:image/png;base64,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" />
  <title>${title} — ClusterCode</title>
  <style>
    * { margin: 0; padding: 0; box-sizing: border-box; }
    body {
      font-family: Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
      background: #1e1e1e;
      color: #e0e0e0;
      display: flex;
      align-items: center;
      justify-content: center;
      min-height: 100vh;
    }
    .card {
      text-align: center;
      padding: 3rem 2.5rem;
      background: #252526;
      border: 1px solid #333;
      border-radius: 12px;
      max-width: 420px;
      width: 90%;
    }
    .icon { margin-bottom: 1.5rem; }
    h1 {
      font-size: 1.5rem;
      font-weight: 600;
      margin-bottom: 0.5rem;
      color: #fff;
    }
    p {
      color: #888;
      font-size: 0.95rem;
      line-height: 1.5;
    }
    .action {
      display: inline-block;
      margin-top: 1.25rem;
      padding: 0.6rem 1.5rem;
      background: #10c0f0;
      color: #fff;
      font-weight: 600;
      font-size: 0.95rem;
      border-radius: 6px;
      text-decoration: none;
      transition: opacity 0.15s;
    }
    .action:hover { opacity: 0.85; }
    .brand {
      margin-top: 2rem;
      font-family: 'JetBrains Mono', monospace;
      font-size: 0.75rem;
      color: #555;
      letter-spacing: 0.05em;
    }
  </style>
</head>
<body>
  <div class="card">
    <div class="icon">${icon}</div>
    <h1>${safeTitle}</h1>
    <p>${safeMessage}</p>
    ${actionHtml}
    <div class="brand">CLUSTERCODE</div>
  </div>
</body>
</html>`;
}

function isHeadless(): boolean {
  if (process.env.SSH_TTY || process.env.SSH_CONNECTION) return true;
  if (process.platform === 'linux' && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) return true;
  return false;
}

async function openBrowser(url: string): Promise<void> {
  const open = (await import('open')).default;
  await open(url);
}

/** "3 minutes" / "45 seconds", for the timeout message. */
function describeTimeout(ms: number): string {
  if (ms >= 60_000) {
    const minutes = Math.round(ms / 60_000);
    return `${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`;
  }
  const seconds = Math.round(ms / 1000);
  return `${seconds} ${seconds === 1 ? 'second' : 'seconds'}`;
}

export interface BrowserLoginResult {
  success: boolean;
  error?: string;
  /** True when this login replaced a different account's credentials. */
  switchedAccount?: boolean;
}

export interface BrowserLoginOptions {
  /** Hands the login URL to the user. Overridable so tests can play the browser. */
  openUrl?: (loginUrl: string) => Promise<void>;
  /** How long to wait for the callback. */
  timeoutMs?: number;
  save?: SaveLogin;
}

const DEFAULT_LOGIN_TIMEOUT_MS = 3 * 60 * 1000;

/** Where a finished login goes. The CLI's own by default; `accounts add` keeps it beside that one. */
export type SaveLogin = (creds: Credentials) => { switchedAccount: boolean };

function buildLoginUrl(callbackUrl: string): string {
  return `${getPortalUrl()}/login?redirect_url=${encodeURIComponent(callbackUrl)}&cli=true`;
}

async function defaultOpenUrl(loginUrl: string): Promise<void> {
  clack.log.info(`Opening browser for authentication...\n  ${pc.dim(loginUrl)}`);

  if (process.env.CLUSTERCODE_NO_OPEN_BROWSER) {
    clack.log.info(`Visit this URL manually:\n  ${pc.cyan(loginUrl)}`);
    return;
  }

  try {
    await openBrowser(loginUrl);
  } catch {
    clack.log.warn(`Could not open browser. Visit this URL manually:\n  ${pc.cyan(loginUrl)}`);
  }
}

export async function loginWithBrowser(
  options: BrowserLoginOptions = {},
): Promise<BrowserLoginResult> {
  const save = options.save ?? saveLogin;
  const openUrl = options.openUrl ?? defaultOpenUrl;
  const timeoutMs = options.timeoutMs ?? DEFAULT_LOGIN_TIMEOUT_MS;

  return new Promise<BrowserLoginResult>((resolve) => {
    let timeout: ReturnType<typeof setTimeout> | undefined;
    let settled = false;
    const sockets = new Set<Socket>();

    function done(result: BrowserLoginResult) {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      server.close();
      // A browser does not hang up when it is done with us. It leaves the
      // keep-alive connection that carried the callback open, and typically a
      // speculative one it opened and never sent anything on. server.close()
      // stops the listener but touches neither, and every one of those sockets
      // keeps the event loop alive — so the CLI would print "Logged in as ..."
      // and then sit there until the user gave up and hit Ctrl+C. The response
      // is already flushed by the time we get here (see the res.end callbacks
      // below), so there is nothing left to deliver.
      for (const socket of sockets) socket.destroy();
      resolve(result);
    }

    // Only the browser that was sent here knows this path. Anything else that
    // finds the port could otherwise hand over a login of its own choosing.
    const callbackPath = `/callback/${randomBytes(16).toString('hex')}`;
    const server = createServer((req, res) => {
      const url = new URL(req.url ?? '/', `http://localhost`);

      if (url.pathname === callbackPath) {
        const apiKey = url.searchParams.get('api_key');
        const email = url.searchParams.get('email');
        const error = url.searchParams.get('error');

        if (error) {
          const message = error.replace(/_/g, ' ');
          const setupUrl = url.searchParams.get('setup_url');
          res.writeHead(200, { 'Content-Type': 'text/html' });
          res.end(callbackPage(
            'Authentication failed',
            setupUrl
              ? `${message}. Complete your account setup to continue.`
              : `${message}. Please return to your terminal and try again.`,
            false,
            setupUrl ?? undefined,
            'Complete setup',
          ), () => done({ success: false, error: message }));
          return;
        }

        if (apiKey && email) {
          const { switchedAccount } = save({
            apiKey,
            email,
            createdAt: new Date().toISOString(),
          });

          res.writeHead(200, { 'Content-Type': 'text/html' });
          // done() only runs once the page is on the wire: it destroys the very
          // socket this response is being written to.
          res.end(
            callbackPage('You\'re logged in!', 'You can close this tab and return to your terminal.', true),
            () => done({ success: true, switchedAccount }),
          );
          return;
        }

        res.writeHead(400, { 'Content-Type': 'text/html' });
        res.end(
          callbackPage('Missing credentials', 'The authentication response was incomplete. Please try again.', false),
          () => done({ success: false }),
        );
        return;
      }

      res.writeHead(404);
      res.end();
    });

    server.on('connection', (socket) => {
      sockets.add(socket);
      socket.on('close', () => sockets.delete(socket));
    });

    server.listen(0, '127.0.0.1', async () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        done({ success: false });
        return;
      }

      const callbackUrl = `http://127.0.0.1:${address.port}${callbackPath}`;
      const loginUrl = buildLoginUrl(callbackUrl);

      // Arm the timeout BEFORE handing the URL over. Arming it afterwards left a
      // window either side of `await openUrl(...)`: a callback that landed first
      // cleared a timer that did not exist yet, and this line then armed one
      // against a login that had already finished. Nothing ever cleared it, so
      // the command hung for the full timeout and signed off by reporting a
      // failure for a login that worked.
      timeout = setTimeout(() => {
        clack.log.error(`Authentication timed out after ${describeTimeout(timeoutMs)}.`);
        clack.log.info(`Try again, or use ${pc.bold('clustercode login --no-browser')} to sign in from another computer.`);
        done({ success: false });
      }, timeoutMs);

      try {
        await openUrl(loginUrl);
      } catch (err) {
        done({ success: false, error: err instanceof Error ? err.message : String(err) });
      }
    });
  });
}

/**
 * The login out of what the user pasted: the address the browser ended up at,
 * which carries both halves, or a bare token.
 */
export function parsePastedLogin(text: string): { apiKey: string; email?: string } | { error: string } {
  const pasted = text.trim();
  if (!pasted) return { error: 'Nothing was pasted.' };
  if (!/^https?:\/\//i.test(pasted)) {
    return /\s/.test(pasted) ? { error: 'That is neither an address nor a token.' } : { apiKey: pasted };
  }
  let params: URLSearchParams;
  try {
    params = new URL(pasted).searchParams;
  } catch {
    return { error: 'That address is not complete.' };
  }
  const error = params.get('error');
  if (error) return { error: error.replace(/_/g, ' ') };
  const apiKey = params.get('api_key');
  if (!apiKey) return { error: 'That address holds no login. Copy the one that starts with http://127.0.0.1 after you sign in.' };
  return { apiKey, email: params.get('email') || undefined };
}

/**
 * What is wrong with a token, or nothing. Asks an address that needs one:
 * /api/health answers anybody. Only 401 is about the token; 403 is an account
 * that has something left to set up, and its login is good.
 */
export async function checkToken(apiKey: string): Promise<{ refused: boolean; message?: string }> {
  const orchestratorUrl = getOrchestratorUrl().replace(/^ws/, 'http').replace(/\/ws\/worker$/, '');
  try {
    const res = await fetch(`${orchestratorUrl}/api/tenants`, {
      headers: { Authorization: `Bearer ${apiKey}` },
      signal: AbortSignal.timeout(15_000),
    });
    if (res.ok) return { refused: false };
    if (res.status === 401) return { refused: true };
    const said = ((await res.json().catch(() => null)) as { error?: string } | null)?.error;
    return { refused: false, message: res.status === 403 && said ? said : 'Could not check the login with ClusterCode. Saving it anyway.' };
  } catch {
    return { refused: false, message: 'Could not check the login with ClusterCode. Saving it anyway.' };
  }
}

async function loginWithToken(save: SaveLogin = saveLogin): Promise<BrowserLoginResult> {
  // Nothing listens there, and that is the point: the browser may be on another
  // computer. It fails to open the page and keeps the login in its address bar.
  const callbackUrl = `http://127.0.0.1:${randomInt(49152, 65536)}/callback`;
  clack.log.info(
    `Open this link in a browser on any computer and sign in:\n  ${pc.cyan(buildLoginUrl(callbackUrl))}\n` +
    'The browser then says it cannot open a page at 127.0.0.1. That is expected: copy that page\'s whole address.',
  );

  // A password prompt: the address holds the login, and a terminal keeps what it shows.
  const pasted = await clack.password({
    message: 'Paste the address here:',
    validate: (value = '') => {
      const parsed = parsePastedLogin(value);
      return 'error' in parsed ? parsed.error : undefined;
    },
  });
  if (clack.isCancel(pasted)) return { success: false, error: 'Login cancelled.' };

  const parsed = parsePastedLogin(pasted);
  if ('error' in parsed) return { success: false, error: parsed.error };

  let { email } = parsed;
  if (!email) {
    const typed = await clack.text({
      message: 'Email associated with this token:',
      validate: (value = '') => (value.includes('@') ? undefined : 'Invalid email'),
    });
    if (clack.isCancel(typed)) return { success: false, error: 'Login cancelled.' };
    email = typed.trim();
  }

  const { refused, message } = await checkToken(parsed.apiKey);
  if (refused) return { success: false, error: 'ClusterCode did not accept that login. Sign in again for a new one.' };
  if (message) clack.log.warn(message);

  const { switchedAccount } = save({ apiKey: parsed.apiKey, email, createdAt: new Date().toISOString() });
  return { success: true, switchedAccount };
}

/** Signs somebody in, with this computer's browser or with a pasted address. */
export async function signIn(options: { browser?: boolean; save?: SaveLogin }): Promise<BrowserLoginResult> {
  if (options.browser === false || isHeadless()) {
    if (options.browser !== false) clack.log.info('This computer has no browser to open.');
    return loginWithToken(options.save);
  }
  const spinner = clack.spinner();
  spinner.start('Waiting for browser authentication (3 min timeout)...');
  const result = await loginWithBrowser({ save: options.save });
  spinner.stop(result.success ? 'Authentication complete' : 'Authentication failed');
  return result;
}

/** Returns whether somebody is signed in at the end. */
export async function runLogin(options: { browser?: boolean }): Promise<boolean> {
  const existing = readCredentials();
  if (existing) {
    const action = await clack.select({
      message: `Already logged in as ${pc.bold(existing.email)}`,
      options: [
        { value: 'keep', label: 'Keep current session' },
        { value: 'reauth', label: 'Log in with a different account' },
      ],
    });

    if (clack.isCancel(action) || action === 'keep') {
      clack.log.info(`Logged in as ${pc.bold(existing.email)}`);
      return true;
    }
  }

  const result = await signIn(options);
  if (!result.success) {
    clack.log.error(result.error || 'Login failed. Please try again.');
    return false;
  }

  const creds = readCredentials();
  clack.log.success(`Logged in as ${pc.bold(creds?.email ?? 'unknown')}`);

  if (result.switchedAccount) {
    // The worker registration that just got dropped belonged to the previous
    // account. Say so, or the next `clustercode worker` looks like it forgot the
    // setup for no reason.
    clack.log.info(
      `Switched account — this machine's worker registration belonged to the previous one and was cleared.\n` +
      `  Run ${pc.bold('clustercode worker')} to pick a tenant and register again.`
    );
  }
  return true;
}

export const loginCommand = new Command('login')
  .description('Authenticate with ClusterCode')
  .option('--no-browser', 'Sign in with a browser on another computer, and paste the result here')
  // Commander turns `--no-browser` into `browser: false`; there is never a `noBrowser`.
  .action(async (options: { browser: boolean }) => {
    // First, not last: with no terminal a prompt never answers, and Node then
    // ends here without an error.
    process.exitCode = 1;
    try {
      clack.intro(pc.bold('ClusterCode Login'));
      if (await runLogin(options)) process.exitCode = 0;
      clack.outro('');
    } finally {
      releaseStdin();
    }
  });
