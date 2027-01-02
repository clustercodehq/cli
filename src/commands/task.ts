import { Command, InvalidArgumentError } from 'commander';
import { ApiError } from '../lib/api.js';
import { cleanRepoUrl } from '../lib/project-link.js';
import { buildAnswers, describeQuestions, type QuestionSet } from '../lib/questions.js';
import { collect, readInput } from '../lib/read-input.js';
import { print, signedIn, signedInOptions, table, type SignedInOptions } from '../lib/signed-in.js';
import { formatTaskRef, parseTaskRef, taskPath, type TaskRef } from '../lib/task-ref.js';
import { runWord, statusWord, stepWord, type StepState, type WorkflowRun } from '../lib/task-words.js';
import { fail } from '../lib/user-error.js';
import { stepName, type WorkflowGraph } from '../lib/workflow-definition.js';
import { pick, type Workspace } from '../lib/workspace.js';

interface Card {
  key: string;
  href: string;
  name: string;
  number: number | null;
  project: { id: string; name: string } | null;
  column: 'needs_you' | 'working' | 'waiting' | 'done';
  state: string;
  line: string | null;
  /** `url` is where the answer goes, which can be a task further down. */
  ask: { who: string; question: string; url: string } | null;
}
interface TaskEvent { role: string; actor: string | null; content: string; toolName: string | null; createdAt: string }
interface TaskDetail {
  execution: { id: string; name: string | null; status: string; startedAt: string; completedAt: string | null; summary: string | null; stoppedReason: string | null };
  pendingQuestion: { set: QuestionSet; askId?: string } | QuestionSet | null;
  /** Beside the question for a schedule's task, inside it for any other. */
  pendingAskId?: string;
  events?: { rows: TaskEvent[] };
}
interface Attempt extends StepState { id: string; nodeId: string; summary: string | null; errorDetail?: string | null }
interface WorkflowDetail {
  run: WorkflowRun & { graphSnapshot?: WorkflowGraph; branchName?: string | null };
  attempts: Attempt[];
  workflowName: string;
  openQuestion: { nodeLabel: string; questionSet: QuestionSet; revision: string | null; askId: string | null } | null;
}

type Known = Exclude<TaskRef, { kind: 'id' }>;

/** What a task waits for a person to say. */
type Ask =
  | { type: 'gate'; attemptId: string; step: string; question: string; answers: string[] }
  /** The approval a schedule stops at. It is decided, not answered. */
  | { type: 'decision'; set: QuestionSet; askId: string | null }
  | { type: 'question'; set: QuestionSet; askId: string | null; revision?: string | null };

interface Found {
  ref: Known;
  name: string;
  word: string;
  status: string;
  url: string;
  ask: Ask | null;
  /** What a task under this one asks, when this one asks nothing itself. */
  below: { ref: string; who: string; question: string } | null;
  detail: TaskDetail | WorkflowDetail;
}

const isWorkflow = (d: TaskDetail | WorkflowDetail): d is WorkflowDetail => 'run' in d;
const readBoard = async (ws: Workspace, who: 'mine' | 'everyone') => (await ws.session.get<{ cards: Card[] }>(`/api/board?who=${who}`)).cards;

/** The task under a card's own that asks its question, if it is not the card's own. */
function answerRef(card: Card): string | null {
  const id = /^\/api\/tasks\/([0-9a-f-]{36})\/answer$/i.exec(card.ask?.url ?? '')?.[1];
  const ref = id && formatTaskRef({ kind: 'task', id });
  return ref && ref !== card.key ? ref : null;
}

async function askedBelow(ws: Workspace, ref: Known): Promise<Found['below']> {
  const key = formatTaskRef(ref);
  const card = (await readBoard(ws, 'everyone')).find((c) => c.key === key);
  const below = card && answerRef(card);
  if (!card?.ask || !below) return null;
  return { ref: below, who: card.ask.who, question: card.ask.question };
}

/** Finds out which kind of task an id alone is. */
async function resolveRef(ws: Workspace, given: string): Promise<Known> {
  const ref = parseTaskRef(given);
  if (ref.kind !== 'id') return ref;
  try {
    await ws.session.get(`/api/tasks/${ref.id}?scope=events-only&eventsPageSize=1`);
    return { kind: 'task', id: ref.id };
  } catch (e) {
    if (!(e instanceof ApiError && e.status === 404)) throw e;
  }
  const card = (await readBoard(ws, 'everyone')).find((c) => c.key.endsWith(`/${ref.id}`));
  const found = card && parseTaskRef(card.key);
  if (found && found.kind !== 'id') return found;
  return fail(`No task ${ref.id} that ${ws.session.email} can see. If a workflow or a schedule started it, use the reference that \`clustercode workflow tasks <workflow>\` or \`clustercode task list\` prints.`);
}

function workflowAsk({ run, attempts, openQuestion }: WorkflowDetail): Ask | null {
  const attempt = [...attempts].reverse().find((a) => a.phase === 'awaiting_approval');
  if (attempt) {
    const node = run.graphSnapshot?.nodes.find((n) => n.id === attempt.nodeId);
    return {
      type: 'gate',
      attemptId: attempt.id,
      step: stepName(run.graphSnapshot, attempt.nodeId),
      question: typeof node?.config.question === 'string' ? node.config.question : '',
      answers: (run.graphSnapshot?.edges ?? []).flatMap((e) => (e.from === attempt.nodeId && e.branchLabel ? [e.branchLabel] : [])),
    };
  }
  return openQuestion && { type: 'question', set: openQuestion.questionSet, askId: openQuestion.askId, revision: openQuestion.revision };
}

function taskAsk({ pendingQuestion, pendingAskId }: TaskDetail): Ask | null {
  if (!pendingQuestion) return null;
  if ('set' in pendingQuestion) return { type: 'question', set: pendingQuestion.set, askId: pendingQuestion.askId ?? null };
  return { type: pendingQuestion.gate ? 'decision' : 'question', set: pendingQuestion, askId: pendingAskId ?? null };
}

/**
 * `latest` is how many of a conversation's last entries to read along.
 * `lookBelow` also asks whether a task under this one waits for an answer; a
 * task can be over its own turn while one of them does.
 */
async function findTask(ws: Workspace, given: string, { latest = 1, lookBelow = false } = {}): Promise<Found> {
  const ref = await resolveRef(ws, given);
  const url = ws.url(taskPath(ref).slice('/api'.length));
  const query = { task: 'eventsLatest=1&', schedule: 'order=desc&', workflow: '' }[ref.kind];
  const detail = await ws.session.get<TaskDetail | WorkflowDetail>(`${taskPath(ref)}?${query}eventsPageSize=${latest}`);
  const status = isWorkflow(detail) ? detail.run.status : detail.execution.status;
  const ask = isWorkflow(detail) ? workflowAsk(detail) : taskAsk(detail);
  const below = lookBelow && !ask ? await askedBelow(ws, ref) : null;
  const name = isWorkflow(detail) ? detail.run.name ?? `${detail.workflowName} #${detail.run.number}` : detail.execution.name ?? 'Task without a name';
  const word = below ? 'Needs you' : isWorkflow(detail) ? runWord(detail.run) : statusWord(status);
  return { ref, url, detail, name, status, word, ask, below };
}

const DECISIONS = ['approve', 'request_changes', 'reject'];

const describeBelow = ({ ref, who, question }: NonNullable<Found['below']>) => `${who}: ${question}\nSee and answer it as ${ref}`;

function describeAsk(ask: Ask): string {
  if (ask.type === 'gate') return `Waits at "${ask.step}" for an answer: ${ask.question}\nAnswers: ${ask.answers.join(' | ')}`;
  if (ask.type === 'decision') return `Waits for your decision:\n${[ask.set.intro, ...ask.set.questions.map((q) => q.question)].filter(Boolean).join('\n')}\nAnswers: ${DECISIONS.join(' | ')}. request_changes needs --feedback "<what to change>"`;
  return `Waits for an answer:\n${describeQuestions(ask.set)}`;
}

const indent = (text: string) => `    ${text.trim().replaceAll('\n', '\n    ')}`;
/** What was said, without the calls an agent made in between. */
const spoken = (events: readonly TaskEvent[]) => events.filter((e) => e.content?.trim() && !e.content.startsWith('{"') && (e.actor === 'user' || (e.role === 'assistant' && !e.toolName)));
/** What it was told comes from people, other agents and ClusterCode alike. Whoever else speaks and is not its own agent is one that it runs. */
const speaker = ({ actor }: TaskEvent) => (actor === 'user' ? 'To it' : actor && actor !== 'nova' ? actor : 'Agent');

function describeTask({ ref, name, word, url, ask, below, detail }: Found): string {
  const body = isWorkflow(detail)
    ? [
      detail.run.branchName ? `Branch: ${detail.run.branchName}` : '',
      ...detail.attempts.map((a) => `  ${stepName(detail.run.graphSnapshot, a.nodeId)}: ${stepWord(a)}${a.summary || a.errorDetail ? `\n${indent([a.summary, a.errorDetail].filter(Boolean).join('\n'))}` : ''}`),
    ]
    : [
      detail.execution.stoppedReason ? `Why it ended: ${detail.execution.stoppedReason}` : '',
      detail.execution.summary ?? '',
      ...spoken(detail.events?.rows ?? []).map((e) => `  ${speaker(e)}, ${e.createdAt}:\n${indent(e.content)}`),
    ];
  return [`${name}: ${word}`, url, formatTaskRef(ref), ...body, ask ? describeAsk(ask) : '', below ? describeBelow(below) : ''].filter(Boolean).join('\n');
}

export const taskCommand = new Command('task').description('See, start and steer tasks, those of workflows and schedules included');

signedInOptions(taskCommand.command('list'), { tenant: false })
  .option('--needs-you', 'Only what waits for you')
  .option('--everyone', 'Also what others in your tenants started')
  .description('List what needs you, works, waits, or ended in the last 24 hours')
  .action(signedIn(async (ws, opts: SignedInOptions & { needsYou?: boolean; everyone?: boolean }) => {
    const order = ['needs_you', 'working', 'waiting', 'done'];
    const cards = (await readBoard(ws, opts.everyone ? 'everyone' : 'mine'))
      // A linked repository is about its own project.
      .filter((c) => !ws.link || c.project?.id === ws.link.projectId)
      .filter((c) => !opts.needsYou || c.column === 'needs_you')
      .sort((a, b) => order.indexOf(a.column) - order.indexOf(b.column));
    print(opts, cards.map((c) => ({ ...c, answerRef: answerRef(c) })), table(
      cards.map((c) => [statusWord(c.state), c.number ? `${c.name} #${c.number}` : c.name, c.ask ? `${c.ask.question}${answerRef(c) ? ` (answer as ${answerRef(c)})` : ''}` : c.line, c.key]),
      `Nothing${opts.needsYou ? ' waits for you' : ''}${ws.link ? ` in ${ws.link.projectName}` : ''}.`,
    ));
  }));

signedInOptions(taskCommand.command('show'))
  .argument('<task>', 'A reference from `task list`, an id, or a link')
  .option('--messages <n>', 'How many of the latest entries of the conversation to look through', (v) => {
    const n = Number(v);
    if (!Number.isInteger(n) || n < 1 || n > 200) throw new InvalidArgumentError('Give a number from 1 to 200.');
    return n;
  }, 30)
  .description('Show how a task is going, what it said, and what it asks')
  .action(signedIn(async (ws, opts: SignedInOptions & { messages: number }, given: string) => {
    const task = await findTask(ws, given, { latest: opts.messages, lookBelow: true });
    print(opts, { ...task.detail, ref: formatTaskRef(task.ref), url: task.url, ask: task.ask, below: task.below }, describeTask(task));
  }));

signedInOptions(taskCommand.command('start'))
  .argument('[text]', 'What to do')
  .option('--file <path>', 'What to do, from a file, or - to read it from a pipe')
  .option('--name <name>', 'What to call it')
  .option('--project <project>', 'Its project. Without it, the one this repository is linked to')
  .option('--repo <url>', 'The repository to work on, instead of the project\'s')
  .option('--worker <worker>', 'Where it works. Without it, ClusterCode chooses, or asks')
  .option('--image <image>', 'The image of its DevBox')
  .option('--autonomous', 'Let it work to the end without asking anything')
  .description('Start a task')
  .action(signedIn(async (ws, opts: SignedInOptions & {
    file?: string; name?: string; project?: string; repo?: string; worker?: string; image?: string; autonomous?: boolean;
  }, text: string | undefined) => {
    if ((text === undefined) === (opts.file === undefined)) fail('Say what to do, as text or with --file.');
    const systemPrompt = (text ?? readInput(opts.file!)).trim() || fail('Say what to do: the text is empty.');
    const project = await ws.project(opts.project);
    const tenantId = project?.tenantId ?? ws.tenant().id;
    const repo = opts.repo ?? project?.repository ?? null;
    const containerRepoUrl = repo && (cleanRepoUrl(repo) ?? fail(`"${repo}" is not the address of a repository.`));
    const worker = opts.worker ? pick((await ws.workers()).filter((w) => w.tenantId === tenantId), opts.worker, 'worker') : null;
    const { run, warning } = await ws.session.post<{ run: { id: string; status: string }; warning?: string }>('/api/tasks', {
      tenantId,
      projectId: project?.id ?? null,
      systemPrompt,
      containerRepoUrl,
      mode: opts.autonomous ? 'autonomous' : 'interactive',
      ...(opts.name ? { name: opts.name } : {}),
      ...(worker ? { targetType: 'worker', targetWorkerId: worker.id } : {}),
      ...(opts.image ? { containerImage: opts.image } : {}),
    });
    const ref = formatTaskRef({ kind: 'task', id: run.id });
    const url = ws.url(`/tasks/${run.id}`);
    print(opts, { ref, url, status: run.status, warning }, `Started: ${url} ${ws.where}\n${ref}${warning ? `\nWarning: ${warning}` : ''}`);
  }));

signedInOptions(taskCommand.command('message'))
  .argument('<task>', 'A reference from `task list`, an id, or a link')
  .argument('[text]', 'What to tell it')
  .option('--file <path>', 'What to tell it, from a file, or - to read it from a pipe')
  .description('Tell a task something while it works, or go on with one that ended')
  .action(signedIn(async (ws, opts: SignedInOptions & { file?: string }, given: string, text: string | undefined) => {
    if ((text === undefined) === (opts.file === undefined)) fail('Say what to send, as text or with --file.');
    const content = (text ?? readInput(opts.file!)).trim() || fail('The message is empty.');
    const task = await findTask(ws, given);
    if (isWorkflow(task.detail)) fail(`${task.name} is a workflow. Message the task of the step that works, which its page shows: ${task.url}`);
    if (task.ask) fail(`${task.name} waits for an answer. Use \`clustercode task answer\`.\n${describeAsk(task.ask)}`);
    if (task.status === 'awaiting_input') fail(`${task.name} waits for an answer that only its page can show: ${task.url}`);
    // One that works takes a message; one whose turn is over starts again with it.
    const works = task.status === 'running';
    if (!works && task.ref.kind === 'schedule') fail(`${task.name} no longer works. Go on with it on its page: ${task.url}`);
    const sent = works
      ? await ws.session.post(`${taskPath(task.ref)}/messages`, { content })
      : await ws.session.post(`${taskPath(task.ref)}/resume`, { instruction: content });
    print(opts, sent, `${works ? 'Sent to' : 'Started again with your message:'} ${task.name} ${ws.where}`);
  }));

signedInOptions(taskCommand.command('answer'))
  .argument('<task>', 'A reference from `task list`, an id, or a link')
  .argument('[answer]', 'The answer, when one thing is asked')
  .option('--answer <id=answer>', 'The answer to one of several questions. Give it again for each', collect)
  .option('--feedback <text>', 'What to say with a decision on a schedule\'s approval')
  .description('Answer what a task asks: a question or an approval')
  .action(signedIn(async (ws, opts: SignedInOptions & { answer?: string[]; feedback?: string }, given: string, answer: string | undefined) => {
    const task = await findTask(ws, given, { lookBelow: true });
    const { ask } = task;
    if (task.below) fail(`${task.name} asks nothing itself. ${describeBelow(task.below)}`);
    if (!ask) return fail(`${task.name} asks nothing now. It is: ${task.word}.`);
    if (answer === undefined && !opts.answer?.length) fail(`What is the answer?\n${describeAsk(ask)}`);

    if (opts.feedback !== undefined && ask.type !== 'decision') fail('--feedback is only for a schedule\'s approval.');
    if (ask.type === 'gate') {
      if (answer === undefined || !ask.answers.includes(answer)) fail(`"${ask.step}" takes one of: ${ask.answers.join(' | ')}`);
      await ws.session.post(`${taskPath(task.ref)}/approve`, { branch: answer, attemptId: ask.attemptId });
      return print(opts, { ref: formatTaskRef(task.ref), step: ask.step, answer }, `Answered "${ask.step}" with "${answer}" ${ws.where}`);
    }
    if (ask.type === 'decision') {
      if (answer === undefined || !DECISIONS.includes(answer)) fail(`It takes one of: ${DECISIONS.join(' | ')}`);
      if (answer === 'request_changes' && !opts.feedback?.trim()) fail('Say what to change with --feedback.');
      await ws.session.post(`${taskPath(task.ref)}/answer`, { decision: answer, askId: ask.askId, ...(opts.feedback?.trim() ? { feedback: opts.feedback.trim() } : {}) });
      return print(opts, { ref: formatTaskRef(task.ref), decision: answer }, `Decided "${answer}" for ${task.name} ${ws.where}`);
    }
    const answers = buildAnswers(ask.set, answer, opts.answer ?? []);
    await ws.session.post(`${taskPath(task.ref)}/answer`, {
      answers: { answers },
      askId: ask.askId,
      ...(ask.revision ? { revision: ask.revision } : {}),
    });
    return print(opts, { ref: formatTaskRef(task.ref), answers }, `Answered ${task.name} ${ws.where}`);
  }));

signedInOptions(taskCommand.command('stop'))
  .argument('<task>', 'A reference from `task list`, an id, or a link')
  .description('End a task that is not over. It cannot be undone')
  .action(signedIn(async (ws, opts, given: string) => {
    const task = await findTask(ws, given);
    const done = await ws.session.post(`${taskPath(task.ref)}/cancel`, task.ref.kind === 'task' ? { expectedStatus: task.status } : {});
    print(opts, done, `Stopped ${task.name} ${ws.where}`);
  }));
