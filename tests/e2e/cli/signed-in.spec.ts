import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/**
 * The signed-in commands against a stand-in for the console. What they send is
 * the point: a command that prints the right words and sends the wrong thing
 * would pass every other test.
 */

const cliRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const TSX = pathToFileURL(join(cliRoot, 'node_modules', 'tsx', 'dist', 'loader.mjs')).href;
const T1 = '00000000-0000-4000-8000-000000000001';
const T2 = '00000000-0000-4000-8000-000000000002';
const P = '00000000-0000-4000-8000-00000000000a';
const W = '00000000-0000-4000-8000-00000000000b';
const R = '00000000-0000-4000-8000-00000000000c';
const TASK = '00000000-0000-4000-8000-00000000000d';
const S = '00000000-0000-4000-8000-00000000000e';
const WORKER = '00000000-0000-4000-8000-00000000000f';

interface Sent { method: string; path: string; query: string; body: unknown; token: string }
type Reply = unknown | ((sent: Sent) => { status: number; body: unknown });

let server: Server;
let base: string;
let home: string;
let cwd: string;
let sent: Sent[];
let routes: Record<string, Reply>;

const graph = {
  entryNodeId: 'gate',
  nodes: [{ id: 'gate', kind: 'approval', label: 'Ship it?', config: { question: 'Ship?' } }, { id: 'end', kind: 'run', config: {} }],
  edges: [{ id: 'e1', from: 'gate', to: 'end', branchLabel: 'ship' }, { id: 'e2', from: 'gate', to: 'end', branchLabel: 'skip' }],
  inputs: [{ name: 'task', required: true }],
};
const workflow = { id: W, name: 'deploy', tenantId: T1, projectId: P, status: 'active', description: null, timeoutMinutes: 60, updatedAt: 'v1', graph, activeRuns: { running: 0, awaitingInput: 1 } };
const question = { questions: [{ id: 'q1', question: 'Where?', kind: 'single', options: [{ label: 'Staging' }, { label: 'Production' }] }] };
const execution = (status: string) => ({ id: TASK, name: 'fix-login', status, startedAt: 'then', completedAt: null, summary: null, stoppedReason: null });

const pageOf = (key: string, rows: unknown[]) => ({ [key]: rows, pagination: { totalPages: 1 } });

before(async () => {
  server = createServer((req, res) => {
    let text = '';
    req.on('data', (c) => { text += c; });
    req.on('end', () => {
      const path = (req.url ?? '').split('?')[0];
      const entry: Sent = { method: req.method ?? '', path, query: (req.url ?? '').split('?')[1] ?? '', body: text ? JSON.parse(text) : undefined, token: (req.headers.authorization ?? '').replace('Bearer ', '') };
      sent.push(entry);
      const reply = routes[`${entry.method} ${path}`];
      const { status, body } = reply === undefined ? { status: 404, body: { error: 'Not found' } }
        : typeof reply === 'function' ? (reply as (s: Sent) => { status: number; body: unknown })(entry) : { status: 200, body: reply };
      res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => { server.closeAllConnections(); server.close(); });

beforeEach((t) => {
  home = mkdtempSync(join(tmpdir(), 'clustercode-signed-in-'));
  cwd = join(home, 'repo');
  mkdirSync(cwd);
  execFileSync('git', ['init', '-q', cwd]);
  sent = [];
  account('me@x.io', 'login-me', '2026-01-02');
  routes = {
    // Each login gets a token of its own, so a test can tell who asked.
    'POST /api/auth/embed-token': (s: Sent) => ({ status: 200, body: { access_token: `token-of-${s.token}` } }),
    'POST /api/auth/embed-token/revoke': {},
    'GET /api/tenants': [{ id: T1, name: 'Team' }],
    'GET /api/projects': pageOf('projects', [{ id: P, name: 'app', tenantId: T1, repository: 'https://github.com/a/b' }]),
    [`GET /api/projects/${P}`]: { project: { id: P, name: 'app', tenantId: T1, repository: 'https://github.com/a/b' } },
    'GET /api/workflows': pageOf('rows', [workflow]),
    'GET /api/board': { cards: [] },
    'GET /api/workers': { workers: [{ id: WORKER, name: 'mac', status: 'online', tenantId: T1 }] },
  };
  // `t` has an `after` only on a test's own context; the folder goes with the suite's temp dir otherwise.
  (t as { after?: (fn: () => void) => void }).after?.(() => rmSync(home, { recursive: true, force: true }));
});

function account(email: string, apiKey: string, createdAt: string): void {
  const dir = join(home, '.clustercode-accounts', email, '.clustercode');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'credentials.json'), JSON.stringify({ email, apiKey, createdAt }));
}
function link(tenantId = T1): void {
  mkdirSync(join(cwd, '.clustercode'), { recursive: true });
  writeFileSync(join(cwd, '.clustercode', 'project.json'), JSON.stringify({ tenantId, projectId: P, projectName: 'app' }));
}

function cli(args: string[], input?: string): Promise<{ code: number; out: string; err: string }> {
  return new Promise((resolve) => {
    const child = execFile(process.execPath, ['--import', TSX, join(cliRoot, 'src', 'cli.ts'), ...args], {
      cwd, timeout: 20_000,
      env: { ...process.env, HOME: home, USERPROFILE: home, ORCHESTRATOR_URL: base, NO_COLOR: '1' },
    }, (error, out, err) => resolve({ code: error ? Number(error.code ?? 1) : 0, out, err }));
    child.stdin?.end(input ?? '');
  });
}
const changes = () => sent.filter((s) => s.method !== 'GET' && !s.path.startsWith('/api/auth/'));

describe('signing in for a command', () => {
  it('uses a token instead of the login, and revokes it, also when the command fails', async () => {
    const { code } = await cli(['workflow', 'show', 'nope']);
    assert.equal(code, 1);
    assert.deepEqual(sent.filter((s) => s.token === 'login-me').map((s) => s.path), ['/api/auth/embed-token']);
    assert.equal(sent.at(-1)?.path, '/api/auth/embed-token/revoke');
    assert.equal(sent.at(-1)?.token, 'token-of-login-me');
  });

  it('says how to sign in when nobody is', async () => {
    rmSync(join(home, '.clustercode-accounts'), { recursive: true });
    const { code, err, out } = await cli(['whoami', '--json']);
    assert.equal(code, 1);
    assert.match(err, /clustercode accounts add/);
    assert.equal(out, '', 'stdout stays empty, so --json is never half an answer');
  });

  it('picks the account that can see a linked project, not the newest', async () => {
    account('other@x.io', 'login-other', '2026-01-09');
    link();
    routes['GET /api/tenants'] = (s: Sent) => ({ status: 200, body: s.token === 'token-of-login-me' ? [{ id: T1, name: 'Team' }] : [{ id: T2, name: 'Else' }] });
    const { out } = await cli(['whoami', '--json']);
    assert.equal(JSON.parse(out).email, 'me@x.io');
    assert.equal(sent.filter((s) => s.path.endsWith('/revoke')).length, 2, 'the account that did not fit is signed out too');
  });

  it('refuses to work elsewhere than the linked project', async () => {
    link();
    routes['GET /api/tenants'] = [{ id: T1, name: 'Team' }, { id: T2, name: 'Else' }];
    const { code, err } = await cli(['workflow', 'list', '--tenant', 'Else']);
    assert.equal(code, 1);
    assert.match(err, /linked to app, in tenant Team/);
  });

  it('asks which tenant only for something new', async () => {
    routes['GET /api/tenants'] = [{ id: T1, name: 'Team' }, { id: T2, name: 'Else' }];
    assert.equal((await cli(['workflow', 'list'])).code, 0);
    const { code, err } = await cli(['project', 'create', 'new', '--no-repo']);
    assert.equal(code, 1);
    assert.match(err, /has 2 tenants/);
    assert.deepEqual(changes(), []);
  });
});

describe('workflow', () => {
  const definition = (over: object) => JSON.stringify({ name: 'deploy', timeoutMinutes: 90, graph, updatedAt: 'v1', ...over });

  it('update sends the new definition and says what changed', async () => {
    routes[`PATCH /api/workflows/${W}`] = { workflow };
    const { code, out } = await cli(['workflow', 'update', 'deploy', '--file', '-'], definition({}));
    assert.equal(code, 0);
    assert.match(out, /60 to 90 minutes/);
    assert.deepEqual(changes().map((s) => s.body), [{ graph, timeoutMinutes: 90 }]);
  });

  for (const [why, over, flags] of [
    ['is based on an older version', { updatedAt: 'v0' }, []],
    ['does not say what it is based on', { updatedAt: undefined }, []],
    ['is only tried', {}, ['--dry-run']],
    ['changes nothing', { timeoutMinutes: 60 }, []],
  ] as const) {
    it(`update sends nothing when the definition ${why}`, async () => {
      const { code } = await cli(['workflow', 'update', 'deploy', '--file', '-', ...flags], definition(over));
      assert.equal(code, 'updatedAt' in over ? 1 : 0);
      assert.deepEqual(changes(), []);
    });
  }

  it('create refuses a name that is taken', async () => {
    const { code, err } = await cli(['workflow', 'create', '--file', '-'], definition({}));
    assert.equal(code, 1);
    assert.match(err, /already a workflow/);
    assert.deepEqual(changes(), []);
  });

  it('update refuses the definition of another workflow, also with --force', async () => {
    const { code, err } = await cli(['workflow', 'update', 'deploy', '--file', '-', '--force'], definition({ name: 'release' }));
    assert.equal(code, 1);
    assert.match(err, /of "release", not "deploy"/);
    assert.deepEqual(changes(), []);
  });

  it('update reads a file as Windows PowerShell writes it', async () => {
    routes[`PATCH /api/workflows/${W}`] = { workflow };
    const file = join(home, 'w.json');
    for (const bytes of [Buffer.from(`\uFEFF${definition({})}`, 'utf16le'), Buffer.from(`\uFEFF${definition({})}`, 'utf8')]) {
      writeFileSync(file, bytes);
      const { code, err } = await cli(['workflow', 'update', 'deploy', '--file', file]);
      assert.equal(code, 0, err);
    }
  });

  it('run starts nothing without a required input, and lists what it takes', async () => {
    const { code, err } = await cli(['workflow', 'run', 'deploy']);
    assert.equal(code, 1);
    assert.match(err, /Missing input: task/);
    assert.deepEqual(changes(), []);
  });

  it('run sends the inputs and prints a reference to follow', async () => {
    routes[`POST /api/workflows/${W}/run`] = { runId: R };
    const { out } = await cli(['workflow', 'run', 'deploy', '--input', 'task=a=b', '--name', 'n', '--json']);
    assert.equal(JSON.parse(out).ref, `workflow:${W}/${R}`);
    assert.deepEqual(changes()[0].body, { firedBy: 'api', inputs: { task: 'a=b' }, name: 'n' });
  });
});

describe('task', () => {
  const atGate = { run: { id: R, number: 3, name: null, status: 'awaiting_input', startedAt: 'then', graphSnapshot: graph }, attempts: [{ id: 'att', nodeId: 'gate', phase: 'awaiting_approval', summary: null }], workflowName: 'deploy', openQuestion: null };

  it('answer sends an approval with the gate it was read from', async () => {
    routes[`GET /api/workflows/${W}/tasks/${R}`] = atGate;
    routes[`POST /api/workflows/${W}/tasks/${R}/approve`] = {};
    const shown = await cli(['task', 'show', `workflow:${W}/${R}`]);
    assert.match(shown.out, /Ship\?\nAnswers: ship \| skip/);
    assert.equal((await cli(['task', 'answer', `workflow:${W}/${R}`, 'merge'])).code, 1);
    assert.deepEqual(changes(), [], 'an answer the gate does not take is not sent');
    assert.equal((await cli(['task', 'answer', `${base}/workflows/${W}/tasks/${R}`, 'ship'])).code, 0);
    assert.deepEqual(changes().map((s) => s.body), [{ branch: 'ship', attemptId: 'att' }]);
  });

  it('answer sends a question\'s answer with the question\'s own id', async () => {
    routes[`GET /api/tasks/${TASK}`] = { execution: execution('awaiting_input'), pendingQuestion: { set: question, askId: 'ask-1' } };
    routes[`POST /api/tasks/${TASK}/answer`] = {};
    assert.equal((await cli(['task', 'answer', TASK, 'staging'])).code, 0);
    assert.deepEqual(changes().map((s) => s.body), [{ answers: { answers: [{ id: 'q1', selectedLabels: ['Staging'] }] }, askId: 'ask-1' }]);
  });

  it('message goes on with a task whose turn is over', async () => {
    routes[`GET /api/tasks/${TASK}`] = { execution: execution('idle'), pendingQuestion: null };
    routes[`POST /api/tasks/${TASK}/resume`] = {};
    const { code, out } = await cli(['task', 'message', TASK, 'And the tests']);
    assert.equal(code, 0);
    assert.match(out, /Started again/);
    assert.deepEqual(changes().map((s) => [s.path, s.body]), [[`/api/tasks/${TASK}/resume`, { instruction: 'And the tests' }]]);
  });

  it('message reaches one that works without ending its turn', async () => {
    routes[`GET /api/tasks/${TASK}`] = { execution: execution('running'), pendingQuestion: null };
    routes[`POST /api/tasks/${TASK}/messages`] = {};
    assert.equal((await cli(['task', 'message', TASK, 'Hi'])).code, 0);
    assert.deepEqual(changes().map((s) => [s.path, s.body]), [[`/api/tasks/${TASK}/messages`, { content: 'Hi' }]]);
  });

  it('leads to the task that asks when it is one further down', async () => {
    // Over its own turn: a subagent of it can still ask.
    routes[`GET /api/tasks/${TASK}`] = { execution: execution('idle'), pendingQuestion: null };
    routes['GET /api/board'] = { cards: [{ key: `task:${TASK}`, name: 'parent', column: 'needs_you', state: 'needs_you', line: null, number: null, project: null, ask: { who: 'Its subagent “db” asks', question: 'Drop the table?', url: `/api/tasks/${R}/answer` } }] };
    const list = await cli(['task', 'list', '--needs-you']);
    assert.match(list.out, new RegExp(`Drop the table\\? \\(answer as task:${R}\\)\\s+task:${TASK}$`, 'm'));
    assert.match((await cli(['task', 'show', TASK])).out, new RegExp(`Needs you[^]*answer it as task:${R}`));
    const { code, err } = await cli(['task', 'answer', TASK, 'yes']);
    assert.equal(code, 1);
    assert.match(err, new RegExp(`task:${R}`));
    assert.deepEqual(changes(), []);
  });

  it('show asks each kind for the end of its conversation', async () => {
    routes[`GET /api/tasks/${TASK}`] = { execution: execution('completed'), pendingQuestion: null, events: { rows: [
      { role: 'system', actor: 'user', content: 'Use port 3000', toolName: null, createdAt: 't1' },
      { role: 'assistant', actor: 'codex', content: 'Inner words', toolName: null, createdAt: 't2' },
    ] } };
    routes[`GET /api/schedules/${S}/executions/${TASK}`] = { execution: execution('completed'), pendingQuestion: null };
    const { out } = await cli(['task', 'show', `task:${TASK}`, '--messages', '5']);
    await cli(['task', 'show', `schedule:${S}/${TASK}`, '--messages', '5']);
    assert.deepEqual(sent.filter((s) => s.path.endsWith(TASK)).map((s) => s.query), ['eventsLatest=1&eventsPageSize=5', 'order=desc&eventsPageSize=5']);
    assert.match(out, /To it, t1:\n\s+Use port 3000\n\s+codex, t2:/);
  });

  it('answer decides a schedule\'s approval instead of answering it', async () => {
    const at = `/api/schedules/${S}/executions/${TASK}`;
    routes[`GET ${at}`] = { execution: execution('awaiting_input'), pendingQuestion: { gate: {}, questions: [{ id: 'q1', question: 'Push it?', kind: 'text' }] }, pendingAskId: 'ask-3' };
    routes[`POST ${at}/answer`] = {};
    assert.equal((await cli(['task', 'answer', `schedule:${S}/${TASK}`, 'yes'])).code, 1);
    assert.equal((await cli(['task', 'answer', `schedule:${S}/${TASK}`, 'request_changes'])).code, 1);
    assert.deepEqual(changes(), []);
    assert.equal((await cli(['task', 'answer', `schedule:${S}/${TASK}`, 'request_changes', '--feedback', 'Smaller'])).code, 0);
    assert.deepEqual(changes().map((s) => s.body), [{ decision: 'request_changes', askId: 'ask-3', feedback: 'Smaller' }]);
  });

  it('answer reads a schedule\'s question where that kind keeps it', async () => {
    routes[`GET /api/schedules/${S}/executions/${TASK}`] = { execution: execution('awaiting_input'), pendingQuestion: question, pendingAskId: 'ask-2' };
    routes[`POST /api/schedules/${S}/executions/${TASK}/answer`] = {};
    assert.equal((await cli(['task', 'answer', `schedule:${S}/${TASK}`, 'Production'])).code, 0);
    assert.equal((changes()[0].body as { askId: string }).askId, 'ask-2');
  });

  it('message is not sent to a task that waits for an answer', async () => {
    routes[`GET /api/tasks/${TASK}`] = { execution: execution('awaiting_input'), pendingQuestion: { set: question, askId: 'ask-1' } };
    const { code, err } = await cli(['task', 'message', TASK, 'staging']);
    assert.equal(code, 1);
    assert.match(err, /task answer/);
    assert.deepEqual(changes(), []);
  });

  it('stop ends it only as it was seen', async () => {
    routes[`GET /api/tasks/${TASK}`] = { execution: execution('running'), pendingQuestion: null };
    routes[`POST /api/tasks/${TASK}/cancel`] = { success: true };
    // Ending one must not depend on the board.
    routes['GET /api/board'] = () => ({ status: 500, body: {} });
    await cli(['task', 'stop', `task:${TASK}`]);
    assert.deepEqual(changes().map((s) => s.body), [{ expectedStatus: 'running' }]);
  });

  it('start works in the linked project, on its repository', async () => {
    link();
    routes['POST /api/tasks'] = { run: { id: TASK, status: 'running' } };
    const { code } = await cli(['task', 'start', '--file', '-', '--worker', 'mac'], 'Fix the login\n');
    assert.equal(code, 0);
    assert.deepEqual(changes()[0].body, {
      tenantId: T1, projectId: P, systemPrompt: 'Fix the login', containerRepoUrl: 'https://github.com/a/b', mode: 'interactive', targetType: 'worker', targetWorkerId: WORKER,
    });
  });

  it('show keeps what a task said from steering the terminal', async () => {
    routes[`GET /api/tasks/${TASK}`] = { execution: execution('running'), pendingQuestion: null, events: { rows: [{ role: 'assistant', content: 'a\x1b[2Jb\x1b]0;title\x07c\rd\ne', toolName: null, createdAt: 'then' }] } };
    const { out } = await cli(['task', 'show', `task:${TASK}`]);
    assert.doesNotMatch(out, /[\x00-\x08\x0b-\x1f]/);
    assert.match(out, /bcd\n\s+e/);
  });

  it('finds out what an id alone is, through the board', async () => {
    routes[`GET /api/workflows/${W}/tasks/${R}`] = atGate;
    routes['GET /api/board'] = { cards: [{ key: `workflow:${W}/${R}`, name: 'x', column: 'needs_you', state: 'needs_you', project: null }] };
    assert.match((await cli(['task', 'show', R])).out, /deploy #3: Needs you/);
  });

  it('list in a linked repository is about its project', async () => {
    link();
    const card = (key: string, id: string) => ({ key, name: key, column: 'working', state: 'working', line: null, ask: null, number: null, project: { id, name: 'x' } });
    routes['GET /api/board'] = { cards: [card('task:ours', P), card('task:theirs', T2)] };
    const { out } = await cli(['task', 'list']);
    assert.match(out, /task:ours/);
    assert.doesNotMatch(out, /task:theirs/);
  });
});

describe('project', () => {
  it('check exits with 1 while something a task needs is missing', async () => {
    routes['GET /api/task-readiness'] = { requirements: [{ key: 'github_pat', severity: 'blocking', satisfied: false }] };
    const { code, out } = await cli(['project', 'check', 'app']);
    assert.equal(code, 1);
    assert.match(out, /app: not ready\nWorkers online: mac\ngithub_pat: missing/);
  });

  it('create never sends a login that is part of the address', async () => {
    routes['POST /api/projects'] = (s: Sent) => ({ status: 201, body: { project: { id: P, ...(s.body as object) } } });
    await cli(['project', 'create', 'new', '--repo', 'https://me:secret@github.com/a/b.git']);
    assert.deepEqual(changes()[0].body, { tenantId: T1, name: 'new', repository: 'https://github.com/a/b' });
  });

  it('link writes ids and a name', async () => {
    await cli(['project', 'link', 'app']);
    assert.deepEqual(JSON.parse(readFileSync(join(cwd, '.clustercode', 'project.json'), 'utf8')), { tenantId: T1, projectId: P, projectName: 'app' });
  });
});

describe('project link', () => {
  it('replaces a link that is broken or of another tenant', async () => {
    for (const before of ['{', JSON.stringify({ tenantId: T2, projectId: T2, projectName: 'old' })]) {
      link();
      writeFileSync(join(cwd, '.clustercode', 'project.json'), before);
      const { code, out, err } = await cli(['project', 'link', 'app']);
      assert.equal(code, 0, err);
      assert.match(out, /in tenant Team.*me@x\.io/);
      assert.equal(JSON.parse(readFileSync(join(cwd, '.clustercode', 'project.json'), 'utf8')).tenantId, T1);
    }
  });

  it('writes nothing outside a repository', async () => {
    const repo = cwd;
    cwd = home;
    const { code, err } = await cli(['project', 'link', 'app']);
    cwd = repo;
    assert.equal(code, 1);
    assert.match(err, /not a git repository/);
  });
});

describe('schedule', () => {
  it('enable says so when the server left it off', async () => {
    routes['GET /api/schedules'] = { schedules: [{ id: S, name: 'sweep', tenantId: T1, enabled: false, timezone: 'UTC' }] };
    routes[`PATCH /api/schedules/${S}`] = { schedule: { id: S, enabled: false } };
    const { code, err } = await cli(['schedule', 'enable', 'sweep']);
    assert.equal(code, 1);
    assert.match(err, /still off/);
  });
});

describe('api', () => {
  it('sends what it is given', async () => {
    routes['PATCH /api/things/1'] = { ok: true };
    const { out } = await cli(['api', '/api/things/1', '-X', 'PATCH', '-d', '{"a":1}']);
    assert.deepEqual(JSON.parse(out), { ok: true });
    assert.deepEqual(changes().map((s) => s.body), [{ a: 1 }]);
  });

  it('never takes the login to another server', async () => {
    const { code, err } = await cli(['api', '//127.0.0.1:1/api/tenants']);
    assert.equal(code, 1);
    assert.match(err, /is not an address of/);
  });
});

describe('accounts', () => {
  it('remove wants the whole address, and leaves the worker\'s login alone', async () => {
    mkdirSync(join(home, '.clustercode'));
    writeFileSync(join(home, '.clustercode', 'credentials.json'), JSON.stringify({ email: 'own@x.io', apiKey: 'k', createdAt: '' }));
    for (const who of ['me', 'own@x.io']) assert.equal((await cli(['accounts', 'remove', who])).code, 1);
    assert.equal((await cli(['accounts', 'remove', 'me@x.io'])).code, 0);
    assert.deepEqual(JSON.parse((await cli(['accounts', '--json'])).out).map((a: { email: string }) => a.email), ['own@x.io']);
  });
});

describe('login --no-browser', () => {
  it('asks for an address to be pasted, and opens nothing', async () => {
    rmSync(join(home, '.clustercode-accounts'), { recursive: true });
    const { code, out } = await cli(['login', '--no-browser']);
    assert.match(out, /Paste the address here/);
    assert.doesNotMatch(out, /Opening browser|Waiting for browser/);
    assert.equal(code, 1, 'nobody signed in');
  });
});
