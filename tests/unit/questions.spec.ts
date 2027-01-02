import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { buildAnswers, type Question } from '../../src/lib/questions.js';

const single: Question = { id: 'q1', question: 'Where?', kind: 'single', options: [{ label: 'Staging' }, { label: 'Production' }] };
const multi: Question = { id: 'q2', question: 'Which?', kind: 'multi', options: [{ label: 'A' }, { label: 'B' }] };
const text: Question = { id: 'q3', question: 'Why?', kind: 'text' };

describe('buildAnswers', () => {
  it('takes an option in any case, and sends it as it is written', () => {
    assert.deepEqual(buildAnswers({ questions: [single] }, 'staging', []), [{ id: 'q1', selectedLabels: ['Staging'] }]);
  });
  it('refuses what is not an option, and says what is', () => {
    assert.throws(() => buildAnswers({ questions: [single] }, 'Moon', []), /Staging \| Production/);
  });
  it('sends other words only where they are allowed', () => {
    assert.deepEqual(buildAnswers({ questions: [{ ...single, allowOther: true }] }, 'Moon', []), [{ id: 'q1', otherText: 'Moon' }]);
  });
  it('takes several for a question that allows them', () => {
    assert.deepEqual(buildAnswers({ questions: [multi] }, undefined, ['q2=A', 'q2=B']), [{ id: 'q2', selectedLabels: ['A', 'B'] }]);
    assert.throws(() => buildAnswers({ questions: [single] }, undefined, ['q1=Staging', 'q1=Production']), /takes one answer/);
  });
  it('keeps everything after the first = of an answer', () => {
    assert.deepEqual(buildAnswers({ questions: [text] }, undefined, ['q3=a=b']), [{ id: 'q3', otherText: 'a=b' }]);
  });
  it('never fills in an answer that is missing', () => {
    assert.throws(() => buildAnswers({ questions: [single, text] }, undefined, ['q1=Staging']), /No answer for: q3/);
    assert.throws(() => buildAnswers({ questions: [single, text] }, 'Staging', []), /Answer each/);
  });
  it('lets a question that takes none stay empty', () => {
    assert.deepEqual(buildAnswers({ questions: [text, { ...multi, allowEmpty: true }] }, undefined, ['q3=x']), [{ id: 'q3', otherText: 'x' }, { id: 'q2', selectedLabels: [] }]);
  });
  it('refuses an id that is not asked', () => {
    assert.throws(() => buildAnswers({ questions: [text] }, undefined, ['q9=x']), /one of these ids: q3/);
  });
});
