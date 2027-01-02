import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { stepWord } from '../../src/lib/task-words.js';
import { checkInputs, definitionChanges, parseDefinition, type WorkflowDefinition } from '../../src/lib/workflow-definition.js';

const graph = { entryNodeId: 'a', nodes: [{ id: 'a', kind: 'run', config: { prompt: 'x' } }], edges: [] };
const live: WorkflowDefinition = { name: 'W', description: null, timeoutMinutes: 60, graph, updatedAt: 'v1' };

describe('parseDefinition', () => {
  it('reads what `workflow show --json` prints', () => {
    assert.deepEqual(parseDefinition(JSON.stringify(live)), live);
  });
  it('reads a workflow file of the plugin', () => {
    assert.deepEqual(parseDefinition(JSON.stringify({ workflowName: 'W', workflowDescription: 'd', timeoutMinutes: 60, title: 'T', graph })), { name: 'W', description: 'd', timeoutMinutes: 60, graph });
  });
  for (const bad of ['{', 'null', '{}', '{"graph":{"nodes":[]}}']) it(`refuses ${bad}`, () => assert.throws(() => parseDefinition(bad)));
});

describe('definitionChanges', () => {
  it('says nothing for the same definition', () => assert.deepEqual(definitionChanges(live, live), []));
  it('leaves out what the new one does not mention', () => assert.deepEqual(definitionChanges({ graph }, live), []));
  it('names every kind of change', () => {
    const next = { ...live, timeoutMinutes: 90, graph: { entryNodeId: 'b', nodes: [{ id: 'b', kind: 'run', config: {} }], edges: [{ id: 'e', from: 'b', to: 'b' }], inputs: [{ name: 'i' }] } };
    assert.deepEqual(definitionChanges(next, live), [
      'time limit: 60 to 90 minutes', 'step b is added', 'step a is removed', 'connection e is added', 'the first step changes', 'inputs change',
    ]);
  });
});

describe('stepWord', () => {
  for (const [step, word] of [
    [{ kind: 'loop', phase: 'done', result: 'budget_exhausted' }, 'Failed'],
    [{ kind: 'loop', phase: 'done', result: 'verified' }, 'Done'],
    [{ kind: 'loop', phase: 'done', result: 'user_cancelled' }, 'Stopped'],
    [{ kind: 'run', phase: 'done', result: 'completed' }, 'Done'],
    [{ kind: 'approval', phase: 'done', result: 'skip' }, 'Done'],
    [{ kind: 'approval', phase: 'failed', verdict: { expired: true } }, 'No reply'],
    [{ kind: 'run', phase: 'queued' }, 'Waiting'],
    [{ kind: 'run', phase: 'awaiting_answer' }, 'Needs you'],
    [{ kind: 'approval', phase: 'awaiting_approval', waitsFor: 'for Sam' }, 'Waiting'],
  ] as const) it(`${JSON.stringify(step)} is ${word}`, () => assert.equal(stepWord(step), word));
});

describe('checkInputs', () => {
  const declared = [{ name: 'task', required: true }, { name: 'note' }];
  it('accepts what is needed', () => assert.deepEqual(checkInputs(declared, { task: 'x' }), { task: 'x' }));
  it('refuses a blank or unknown one, and lists what it takes', () => {
    assert.throws(() => checkInputs(declared, { task: ' ', nope: '1' }), /Unknown input: nope\nMissing input: task\nThis workflow takes:\n  task\n  note \(optional\)/);
  });
});
