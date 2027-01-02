import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { formatTaskRef, parseTaskRef, taskPath } from '../../src/lib/task-ref.js';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const site = 'https://console.clustercode.io';

describe('parseTaskRef', () => {
  const cases: [string, ReturnType<typeof parseTaskRef>][] = [
    [`task:${A}`, { kind: 'task', id: A }],
    [`${site}/tasks/${A}`, { kind: 'task', id: A }],
    [`${site}/runs/${A}?task=x#y`, { kind: 'task', id: A }],
    [`workflow:${A}/${B}`, { kind: 'workflow', workflowId: A, id: B }],
    [`${site}/workflows/${A}/tasks/${B}/`, { kind: 'workflow', workflowId: A, id: B }],
    [`${site}/workflows/${A}/runs/${B}`, { kind: 'workflow', workflowId: A, id: B }],
    [`schedule:${A}/${B}`, { kind: 'schedule', scheduleId: A, id: B }],
    [`${site}/schedules/${A}/executions/${B}`, { kind: 'schedule', scheduleId: A, id: B }],
    [A, { kind: 'id', id: A }],
    [`${site}/workflows/runs/${A}`, { kind: 'id', id: A }],
  ];
  for (const [text, expected] of cases) it(`reads ${text}`, () => assert.deepEqual(parseTaskRef(text), expected));

  for (const bad of ['', 'harness resume', `task:${A}/../../projects`, `workflow:${A}`, `loop:${A}`, `${site}/projects/${A}`]) {
    it(`refuses "${bad}"`, () => assert.throws(() => parseTaskRef(bad)));
  }

  it('reads back what it prints', () => {
    for (const ref of [{ kind: 'task', id: A }, { kind: 'workflow', workflowId: A, id: B }, { kind: 'schedule', scheduleId: A, id: B }] as const) {
      assert.deepEqual(parseTaskRef(formatTaskRef(ref)), ref);
    }
  });

  it('knows each kind\'s address', () => {
    assert.equal(taskPath({ kind: 'workflow', workflowId: A, id: B }), `/api/workflows/${A}/tasks/${B}`);
    assert.equal(taskPath({ kind: 'schedule', scheduleId: A, id: B }), `/api/schedules/${A}/executions/${B}`);
  });
});
