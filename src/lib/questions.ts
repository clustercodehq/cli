import { fail } from './user-error.js';

export interface Question {
  id: string;
  header?: string;
  question: string;
  kind: 'single' | 'multi' | 'text';
  options?: { label: string; description?: string }[];
  allowOther?: boolean;
  allowEmpty?: boolean;
}

export interface QuestionSet {
  intro?: string;
  questions: Question[];
  /** Set when it is an approval that a schedule stops at. */
  gate?: { id?: string; label?: string };
}

export interface Answer {
  id: string;
  selectedLabels?: string[];
  otherText?: string;
}

function answerOne(q: Question, values: string[]): Answer {
  if (q.kind === 'text') {
    if (values.length > 1) fail(`"${q.question}" takes one answer.`);
    return { id: q.id, otherText: values[0] };
  }
  if (q.kind === 'single' && values.length > 1) fail(`"${q.question}" takes one answer.`);
  const selectedLabels: string[] = [];
  const other: string[] = [];
  for (const value of values) {
    const option = q.options?.find((o) => o.label === value) ?? q.options?.find((o) => o.label.toLowerCase() === value.trim().toLowerCase());
    if (option) selectedLabels.push(option.label);
    else if (q.allowOther) other.push(value);
    else fail(`"${value}" is not an answer to "${q.question}". It takes: ${q.options?.map((o) => o.label).join(' | ')}`);
  }
  if (other.length > 1) fail(`"${q.question}" takes one answer of your own. These are not among its options: ${other.join(' | ')}`);
  return { id: q.id, ...(selectedLabels.length ? { selectedLabels } : {}), ...(other.length ? { otherText: other[0] } : {}) };
}

/**
 * The answers to send. `plain` answers the only question there is; `named`
 * holds `<question id>=<answer>`, more than once for a question that takes
 * several. Nothing is filled in for a question that got no answer.
 */
export function buildAnswers(set: QuestionSet, plain: string | undefined, named: readonly string[]): Answer[] {
  const values = new Map<string, string[]>();
  const add = (id: string, value: string) => values.set(id, [...(values.get(id) ?? []), value]);

  if (plain !== undefined) {
    if (set.questions.length !== 1) fail(`There are ${set.questions.length} questions. Answer each with --answer <id>=<answer>: ${set.questions.map((q) => q.id).join(', ')}`);
    add(set.questions[0].id, plain);
  }
  for (const pair of named) {
    const at = pair.indexOf('=');
    const id = pair.slice(0, at);
    if (at < 1 || !set.questions.some((q) => q.id === id)) fail(`--answer needs <id>=<answer>, with one of these ids: ${set.questions.map((q) => q.id).join(', ')}`);
    add(id, pair.slice(at + 1));
  }

  const missing = set.questions.filter((q) => !values.has(q.id) && !q.allowEmpty);
  if (missing.length) fail(`No answer for: ${missing.map((q) => `${q.id} (${q.question})`).join(', ')}`);
  return set.questions.map((q) => (values.has(q.id) ? answerOne(q, values.get(q.id)!) : { id: q.id, selectedLabels: [] }));
}

export function describeQuestions(set: QuestionSet): string {
  return [
    set.intro,
    ...set.questions.map((q) => [
      `${q.id}: ${q.question}${q.kind === 'multi' ? ' (one or more)' : ''}`,
      ...(q.options ?? []).map((o) => `  - ${o.label}${o.description ? `: ${o.description}` : ''}`),
      q.allowOther || q.kind === 'text' ? '  (any text)' : null,
    ].filter(Boolean).join('\n')),
  ].filter(Boolean).join('\n');
}
