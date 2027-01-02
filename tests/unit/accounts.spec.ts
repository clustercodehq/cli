import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getAccountsDir, matchAccounts, removeAccount, saveAccount, savedAccounts } from '../../src/lib/accounts.js';
import { consoleUrlFor } from '../../src/lib/api.js';
import { cleanRepoUrl } from '../../src/lib/project-link.js';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { checkToken, parsePastedLogin } from '../../src/commands/login.js';

const KEYS = ['HOME', 'USERPROFILE', 'ORCHESTRATOR_URL', 'CLUSTERCODE_ORCHESTRATOR_URL'] as const;
let before: Record<string, string | undefined>;
let home: string;

beforeEach(() => {
  before = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
  home = mkdtempSync(join(tmpdir(), 'clustercode-accounts-'));
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  delete process.env.ORCHESTRATOR_URL;
  delete process.env.CLUSTERCODE_ORCHESTRATOR_URL;
});
afterEach(() => {
  for (const k of KEYS) if (before[k] === undefined) delete process.env[k]; else process.env[k] = before[k];
  rmSync(home, { recursive: true, force: true });
});

function own(email: string, createdAt: string): void {
  mkdirSync(join(home, '.clustercode'), { recursive: true });
  writeFileSync(join(home, '.clustercode', 'credentials.json'), JSON.stringify({ apiKey: 'own', email, createdAt }));
}

describe('saved accounts', () => {
  it('lists the newest first, each address once, and skips what cannot be read', () => {
    own('me@x.io', '2026-01-01');
    saveAccount({ apiKey: 'k1', email: 'a@x.io', createdAt: '2026-01-02' });
    saveAccount({ apiKey: 'k2', email: 'Me@x.io', createdAt: '2026-01-03' });
    mkdirSync(join(getAccountsDir(), 'broken', '.clustercode'), { recursive: true });
    writeFileSync(join(getAccountsDir(), 'broken', '.clustercode', 'credentials.json'), '{');
    assert.deepEqual(savedAccounts().map((a) => [a.email, a.own]), [['Me@x.io', false], ['a@x.io', false]]);
  });

  it('keeps an account in its own folder, readable by its owner only', () => {
    saveAccount({ apiKey: 'k', email: '../../Evil/x@y.io', createdAt: '' });
    assert.deepEqual(readdirSync(home), ['.clustercode-accounts']);
    const [folder] = readdirSync(getAccountsDir());
    assert.match(folder, /^[^./][^/]*$/);
    if (process.platform !== 'win32') assert.equal(statSync(join(getAccountsDir(), folder, '.clustercode', 'credentials.json')).mode & 0o777, 0o600);
  });

  it('forgets a saved account, and never the CLI\'s own login', () => {
    own('me@x.io', '2026-01-01');
    saveAccount({ apiKey: 'k', email: 'a@x.io', createdAt: '2026-01-02' });
    const [a, mine] = savedAccounts();
    removeAccount(a);
    assert.ok(!existsSync(a.home), 'its folder is gone');
    assert.throws(() => removeAccount(mine));
    assert.deepEqual(savedAccounts().map((x) => x.email), ['me@x.io']);
  });

  it('prefers the exact address to others that contain it', () => {
    for (const email of ['dev@x.io', 'my.dev@x.io']) saveAccount({ apiKey: 'k', email, createdAt: '' });
    assert.deepEqual(matchAccounts(savedAccounts(), 'DEV@x.io').map((a) => a.email), ['dev@x.io']);
    assert.equal(matchAccounts(savedAccounts(), 'dev').length, 2);
  });
});

describe('consoleUrlFor', () => {
  it('goes where the account\'s worker goes, over http', () => {
    mkdirSync(join(home, '.clustercode'), { recursive: true });
    writeFileSync(join(home, '.clustercode', 'worker.json'), JSON.stringify({ orchestratorUrl: 'wss://console.example.test/ws/worker' }));
    assert.equal(consoleUrlFor({ home }), 'https://console.example.test');
  });
  it('is ClusterCode without a worker', () => assert.equal(consoleUrlFor({ home }), 'https://console.clustercode.io'));
  it('never sends a login unencrypted, except to this computer', () => {
    process.env.ORCHESTRATOR_URL = 'http://localhost:3000';
    assert.equal(consoleUrlFor({ home }), 'http://localhost:3000');
    for (const url of ['http://example.test', 'http://localhost.example.test', 'http://127.0.0.1.example.test']) {
      process.env.ORCHESTRATOR_URL = url;
      assert.throws(() => consoleUrlFor({ home }), /not encrypted/, url);
    }
  });
});

describe('cleanRepoUrl', () => {
  it('takes the login out, and turns an ssh remote into an address', () => {
    for (const url of ['https://user:ghp_secret@github.com/a/b.git', 'git@github.com:a/b.git', 'ssh://git@github.com/a/b.git', 'https://github.com/a/b\n']) {
      assert.equal(cleanRepoUrl(url), 'https://github.com/a/b', url);
    }
  });
  it('refuses a folder', () => assert.equal(cleanRepoUrl('/tmp/repo'), null));
});

describe('parsePastedLogin', () => {
  it('takes both halves out of the address', () => {
    assert.deepEqual(parsePastedLogin(' http://127.0.0.1:50000/callback?api_key=a.b.c&email=me%2Bx%40y.io '), { apiKey: 'a.b.c', email: 'me+x@y.io' });
  });
  it('takes a bare token', () => assert.deepEqual(parsePastedLogin('a.b.c'), { apiKey: 'a.b.c' }));
  it('says what is wrong with anything else', () => {
    for (const text of ['', 'two words', 'https://clustercode.io/login?cli=true']) assert.ok('error' in parsePastedLogin(text), text);
    assert.deepEqual(parsePastedLogin('http://127.0.0.1:5/callback?error=token_generation_failed'), { error: 'token generation failed' });
  });
});

describe('checkToken', () => {
  for (const [status, body, expected] of [
    [200, [], { refused: false }],
    [401, { error: 'Unauthorized' }, { refused: true }],
    // The login is good; the account has something left to set up.
    [403, { error: 'No active plan.' }, { refused: false, message: 'No active plan.' }],
    [500, {}, { refused: false, message: 'Could not check the login with ClusterCode. Saving it anyway.' }],
  ] as const) {
    it(`reads ${status}`, async () => {
      const seen: (string | undefined)[] = [];
      const server = createServer((req, res) => { seen.push(req.url, req.headers.authorization); res.writeHead(status).end(JSON.stringify(body)); });
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      process.env.ORCHESTRATOR_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      try {
        assert.deepEqual(await checkToken('tok'), expected);
        assert.deepEqual(seen, ['/api/tenants', 'Bearer tok']);
      } finally {
        server.closeAllConnections();
        server.close();
      }
    });
  }
});
