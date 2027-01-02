#!/usr/bin/env node
// A stand-in for `claude -p --input-format stream-json --output-format stream-json`, with the line shapes Claude Code
// 2.1.358 writes (each behaviour below was seen on the real one). No model. What it does is chosen by words:
//   hold:<file>  work until <file> exists      fail  end with an error
//   ask          AskUserQuestion (one single-select, one multi-select with previews) and wait, in any permission mode
//   permit:<cmd> run a command: ask first unless this process was allowed its rule for the session
//   edit:<name>  write a file: the only suggestion is acceptEdits
//   danger       a permission request with no suggestion
//   bg:<file>    start a background task and end the turn; when <file> exists the task ends and a turn of its own
//                starts (no message ID), which works until <file>.done exists
//   later:<file> the same, as the real one times it: the task ends when <file> exists, also in a turn, and the turn of its
//                own begins 50 ms after that (once no turn is under way) and works until <file>.done exists
//   /clear       start a new conversation under another ID
//   cron:<ms> / cron-once:<ms> / cron-question:<ms>
//                CronCreate: recurring every <ms>, once after <ms>, once after <ms> with a turn that asks
//   wakeup:<ms> / wakeup-stop   ScheduleWakeup
//   cron-list / cron-delete     CronList / CronDelete of everything
//   sub-cron:<ms>               a subagent makes a recurring job: its lines carry `parent_tool_use_id` and no
//                               `tool_use_result`; the job is the conversation's all the same
// set_permission_mode is answered as the real one does (any turn state). `bypassPermissions` is refused unless it was
// started with it, and while $FAKE_CLAUDE_STORE/mode-error is there every change is.
// As the real one: a resume brings the CronCreate jobs of that conversation ID back (not after /clear, under the new ID),
// never a wakeup. A fork (`--resume … --fork-session`) is given the source's jobs under the same IDs. A fired schedule is a turn of its own: `command_lifecycle` `started` with `wakeup_source` under an ID
// of its own, then `init`. While $FAKE_CLAUDE_STORE/no-wakeup-source is there the first line is left out (an older one).
//   phase:plan|impl|resolve   the conversation of a workflow step, which reports with the hub's `step_report` tool:
//                (an `impl` step asked to resolve a conflict of a batch does what `resolve` does)
//                `ask-first` asks a question at the plan, `commit:<file>=<word>` is written and committed at `impl`,
//                `resolve` merges the commit named in the message and takes its conflicts as resolved. `ship:<file>`
//                commits that file and pushes, at the step whose message names push.sh; `open-pr:<url>` posts the
//                branch there when the hub says that no pull request is open. `leave:<file>` and `forgot:<file>` are written
//                at `impl` and not added; `run-push` runs the skill's push.sh at the push step, and adds the `forgot:` files
//                the hub names before running it again
//   orphan       exit while a child of its own still holds its output pipes
//   deaf         from here on, interrupt and stop_task are heard and not acted on (`bg:` with `hold:` leaves a task behind)
//   title-return:<text> / title-long / title-newline / title-error / title-silent / title-wait:<file>
//                how generate_session_title is answered (by default `{ title: null }`)
// While `$FAKE_CLAUDE_STORE/hold-all` is there, every message is worked on until that file is gone.
// A message that arrives while it works joins that work: one result for both, the later one completed first.
// Every message it is handed is appended to $FAKE_CLAUDE_LOG (the proof of "given once"); the conversation is a file
// under $FAKE_CLAUDE_STORE, so --session-id / --resume behave like the real ones. So do --fork-session and
// --resume-session-at: the new file is written only once a message arrives, with the lines up to that record under the
// same uuids. While `ignore-resume-at` is in the store, the whole conversation is copied (a claude that ignores the flag).
'use strict';
const fs = require('fs');
const path = require('path');
const { execFileSync, spawn } = require('child_process');
const { randomUUID } = require('crypto');

const argv = process.argv.slice(2);
const flag = (name) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : undefined);
const forking = argv.includes('--fork-session');
const resume = flag('--resume');
let sessionId = forking ? flag('--session-id') : resume || flag('--session-id');
const store = process.env.FAKE_CLAUDE_STORE;
let transcript = path.join(store, `${sessionId}.jsonl`);
const log = (entry) => fs.appendFileSync(process.env.FAKE_CLAUDE_LOG, `${JSON.stringify({ pid: process.pid, ...entry })}\n`);
const out = (line) => process.stdout.write(`${JSON.stringify({ ...line, session_id: sessionId })}\n`);

function refuse(reason) {
  process.stderr.write(`${reason}\n`);
  process.exit(1);
}
if (resume && !fs.existsSync(path.join(store, `${resume}.jsonl`))) refuse(`No conversation found with session ID: ${resume}`);
if ((!resume || forking) && fs.existsSync(transcript)) refuse(`Error: Session ID ${sessionId} is already in use.`);

/** What a fork's file starts with: the source's lines up to and including the record asked for. */
function takenOver() {
  const lines = fs.readFileSync(path.join(store, `${resume}.jsonl`), 'utf8').split('\n').filter(Boolean);
  const at = flag('--resume-session-at');
  const end = at === undefined ? lines.length - 1 : lines.findIndex((line) => JSON.parse(line).uuid === at);
  if (end < 0) refuse(`No message found with message.uuid of: ${at}`);
  const kept = fs.existsSync(path.join(store, 'ignore-resume-at')) ? lines : lines.slice(0, end + 1);
  return [JSON.stringify({ type: 'derived-from', sessionId: resume }), ...kept].map((line) => `${line}\n`).join('');
}
const inherited = forking ? takenOver() : '';
const record = (line) => fs.appendFileSync(transcript, `${JSON.stringify({ ...line, cwd: process.cwd(), timestamp: new Date().toISOString() })}\n`);
// The key is logged for the tests of the hub's tools, which call the hub with what claude was given.
log({ start: argv, env: Object.keys(process.env).sort(), cwd: process.cwd(), key: process.env.AZITO_SESSION_TOKEN, url: process.env.AZITO_URL, uiHash: process.env.AZITO_UI_TOKEN && require('crypto').createHash('sha256').update(process.env.AZITO_UI_TOKEN).digest('hex') });

let current = null; // the turn: { uuids: [], timer, requestId }
const background = new Map(); // task id -> timer
const allowed = new Set(); // rules and modes allowed for this process
const QUESTIONS = [
  { question: 'Which color?', header: 'Color', multiSelect: false, options: [{ label: 'Red', description: 'r' }, { label: 'Blue', description: 'b' }] },
  { question: 'Which extras?', header: 'Extras', multiSelect: true, options: [{ label: 'A', preview: 'a()' }, { label: 'B', preview: 'b()' }] },
];
let inputEnded = false;
let deaf = false;

// What is scheduled: id -> { id, prompt, recurring, everyMs, nextFireAt, wakeup, ask }.
const schedules = new Map();
const cronFile = (id) => path.join(store, `${id}.cron.json`);
const saved = (id) => (fs.existsSync(cronFile(id)) ? JSON.parse(fs.readFileSync(cronFile(id), 'utf8')) : []);
if (forking && saved(resume).length > 0) fs.writeFileSync(cronFile(sessionId), JSON.stringify(saved(resume)));
if (resume) for (const job of saved(sessionId)) schedules.set(job.id, job);

function tool(name, input, result) {
  const id = `toolu_${randomUUID()}`;
  out({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] } });
  out({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] }, tool_use_result: result });
}

function subagentCron(ms) {
  const job = { id: randomUUID().slice(0, 8), prompt: `job ${ms}`, recurring: true, everyMs: ms, nextFireAt: Date.now() + ms };
  schedules.set(job.id, job);
  const id = `toolu_${randomUUID()}`;
  out({ type: 'assistant', parent_tool_use_id: 'toolu_task', message: { role: 'assistant', content: [{ type: 'tool_use', id, name: 'CronCreate', input: { prompt: job.prompt } }] } });
  out({ type: 'user', parent_tool_use_id: 'toolu_task', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] } });
}

function createCron(ms, recurring, ask) {
  const job = { id: randomUUID().slice(0, 8), prompt: `job ${ms}`, recurring, everyMs: ms, nextFireAt: Date.now() + ms, ask };
  schedules.set(job.id, job);
  // A job stays with the conversation it was made in.
  fs.writeFileSync(cronFile(sessionId), JSON.stringify([...saved(sessionId), job]));
  tool('CronCreate', { prompt: job.prompt }, {
    id: job.id, humanSchedule: `every ${ms}ms`, recurring, durable: false, nextFireAt: job.nextFireAt, ...(recurring ? { maxAgeMs: 2592000000 } : {}),
  });
}

function wakeUp(ms) {
  const at = Date.now() + ms;
  // Listed and deleted under an ID its own result does not say.
  schedules.set('wakeup', { id: randomUUID().slice(0, 8), prompt: 'go on', recurring: false, everyMs: ms, nextFireAt: at, wakeup: true });
  tool('ScheduleWakeup', { delaySeconds: ms / 1000, reason: `wake ${ms}`, prompt: 'go on' }, { scheduledFor: at, wasClamped: false });
}

function scheduling(text) {
  const sub = /\bsub-cron:(\d+)/.exec(text);
  if (sub) subagentCron(Number(sub[1]));
  const cron = /(?<!sub-)\bcron(-once|-question)?:(\d+)/.exec(text);
  if (cron) createCron(Number(cron[2]), cron[1] === undefined, cron[1] === '-question');
  const wake = /\bwakeup:(\d+)/.exec(text);
  if (wake) wakeUp(Number(wake[1]));
  if (/\bwakeup-stop\b/.test(text)) {
    schedules.delete('wakeup');
    tool('ScheduleWakeup', { stop: true }, { scheduledFor: 0, stopped: true });
  }
  if (/\bcron-list\b/.test(text)) {
    const jobs = [...schedules.values()];
    tool('CronList', {}, { jobs: jobs.map((job) => ({ id: job.id, cron: '* * * * *', humanSchedule: `every ${job.everyMs}ms`, prompt: job.prompt, durable: false, nextFireAt: job.nextFireAt, ...(job.recurring ? { recurring: true } : {}) })) });
  }
  if (/\bcron-delete\b/.test(text)) {
    for (const [key, job] of [...schedules]) {
      schedules.delete(key);
      tool('CronDelete', { id: job.id }, { id: job.id, ...(job.wakeup ? { endedLoopWakeup: true } : {}) });
    }
    fs.rmSync(cronFile(sessionId), { force: true });
  }
}

setInterval(() => {
  if (current || inputEnded) return;
  const due = [...schedules.values()].find((job) => Date.now() >= job.nextFireAt);
  if (!due) return;
  if (due.recurring) due.nextFireAt = Date.now() + due.everyMs;
  else schedules.delete(due.wakeup ? 'wakeup' : due.id);
  log({ fired: due.id });
  if (fs.existsSync(path.join(store, 'no-wakeup-source'))) {
    current = { uuids: [] };
  } else {
    const uuid = randomUUID();
    current = { uuids: [uuid] };
    out({
      type: 'command_lifecycle', command_uuid: uuid, state: 'started',
      ...(due.wakeup ? { wakeup_source: 'loop_wakeup', scheduled_for: due.nextFireAt } : { wakeup_source: 'schedule_wakeup' }),
    });
  }
  init();
  if (due.ask) return request('AskUserQuestion', { questions: QUESTIONS });
  succeed('fired');
}, 20);

const lifecycle = (id, state) => out({ type: 'command_lifecycle', command_uuid: id, state });
const tasksChanged = () => out({
  type: 'system', subtype: 'background_tasks_changed',
  tasks: [...background.keys()].map((id) => ({ task_id: id, task_type: 'local_bash', description: `task ${id}` })),
});
const init = () => out({ type: 'system', subtype: 'init', cwd: process.cwd() });

// While this file is there, the end of the input does not end it (a claude that goes on without its runner).
const linger = path.join(store, 'linger');

function leaveWhenDone() {
  if (!inputEnded || current || background.size > 0) return;
  if (fs.existsSync(linger)) return void setTimeout(leaveWhenDone, 50);
  process.exit(0);
}

function finish(extra, state) {
  const { uuids, timer } = current;
  clearInterval(timer);
  current = null;
  for (const uuid of uuids.slice(1)) lifecycle(uuid, state);
  out({ type: 'result', user_message_uuids: uuids, usage: { input_tokens: 1, output_tokens: 1 }, ...extra });
  if (uuids.length > 0) lifecycle(uuids[0], state);
  leaveWhenDone();
}

const succeed = (text) => {
  out({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } } });
  const reply = { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }], stop_reason: 'end_turn' } };
  out(reply);
  record({ ...reply, uuid: randomUUID() });
  finish({ subtype: 'success', is_error: false, result: text, terminal_reason: 'completed' }, 'completed');
};

const holdUntil = (file, text) => setInterval(() => { if (fs.existsSync(file)) succeed(text); }, 20);

function startBackground(release) {
  const id = `bg${background.size + 1}`;
  background.set(id, setInterval(() => {
    if (!fs.existsSync(release) || current) return;
    stopTask(id);
    current = { uuids: [] };
    init();
    current.timer = holdUntil(`${release}.done`, 'went on by itself');
  }, 20));
  tasksChanged();
}

function startLater(release) {
  const id = `bg${background.size + 1}`;
  background.set(id, setInterval(() => {
    if (!fs.existsSync(release)) return;
    stopTask(id);
    const waiting = setInterval(() => {
      if (current) return;
      clearInterval(waiting);
      setTimeout(() => {
        current = { uuids: [] };
        log({ ownTurn: release });
        init();
        current.timer = holdUntil(`${release}.done`, 'went on by itself');
      }, 50);
    }, 5);
  }, 10));
  tasksChanged();
}

function stopTask(id) {
  if (!background.has(id)) return;
  clearInterval(background.get(id));
  background.delete(id);
  tasksChanged();
  leaveWhenDone();
}

function clearConversation(uuid) {
  // The ID announced here is not the one the following lines carry: the real one does the same.
  out({ type: 'conversation_reset', new_conversation_id: randomUUID(), trigger: 'clear', user_message_uuid: uuid });
  const chosen = path.join(store, 'next-id');
  sessionId = fs.existsSync(chosen) ? fs.readFileSync(chosen, 'utf8') : randomUUID();
  transcript = path.join(store, `${sessionId}.jsonl`);
  fs.writeFileSync(transcript, '');
  init();
  finish({ subtype: 'success', is_error: false, result: '' }, 'completed');
}

const stepFile = () => path.join(store, `${sessionId}.step`);

async function report(args) {
  const answered = await fetch(`${process.env.AZITO_URL}/api/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env.AZITO_SESSION_TOKEN}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'step_report', arguments: args } }),
  });
  log({ stepReport: args, answered: await answered.text() });
}

function commitStep(phase, text) {
  const git = (...args) => execFileSync('git', ['-c', 'user.name=fake', '-c', 'user.email=fake@example.invalid', ...args], { encoding: 'utf8' });
  if (phase === 'impl') {
    for (const [, file, word] of text.matchAll(/\bcommit:([\w.-]+)=([\w-]+)/g)) {
      fs.writeFileSync(file, `${word}\n`);
      git('add', '--', file);
    }
    for (const [, file] of text.matchAll(/\b(?:leave|forgot):([\w./-]+)/g)) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, 'not added\n');
    }
  }
  if (phase === 'resolve') {
    try {
      git('merge', '--no-edit', /[0-9a-f]{40}/.exec(text)[0]);
    } catch {
      for (const file of git('diff', '--name-only', '--diff-filter=U').split('\n').filter(Boolean)) {
        fs.writeFileSync(file, 'resolved\n');
        git('add', '--', file);
      }
    }
  }
  if (git('status', '--porcelain', '--untracked-files=no') !== '') git('commit', '-qm', `fake ${phase}`);
}

/** What the agent of a push step does: it pushes, and opens a pull request only once it is told that none is open. */
async function pushStep(message, asked) {
  const git = (...args) => execFileSync('git', ['-c', 'user.name=fake', '-c', 'user.email=fake@example.invalid', ...args], { encoding: 'utf8' });
  const ship = /\bship:([\w.-]+)/.exec(asked);
  if (ship && message.includes('scripts/push.sh')) {
    fs.writeFileSync(ship[1], 'shipped\n');
    git('add', '--', ship[1]);
    git('commit', '-qm', 'fake ship');
    git('push', '-q', 'origin', 'HEAD');
  }
  // Only a push step names the script.
  const script = /`([^`]+scripts\/push\.sh)`/.exec(asked)?.[1];
  if (script && /\brun-push\b/.test(asked)) {
    for (const [, file] of asked.matchAll(/\bforgot:([\w./-]+)/g)) {
      if (message.includes(JSON.stringify(file))) git('add', '--', file);
    }
    log({ push: execFileSync('bash', [script], { encoding: 'utf8', env: { ...process.env, AZITO_COMMIT_MESSAGE: 'fake push', AZITO_SKIP_PR: '1' } }) });
  }
  const openPr = /\bopen-pr:(\S+)/.exec(asked);
  if (openPr && message.includes('No open pull request')) {
    await fetch(openPr[1], { method: 'POST', body: git('rev-parse', '--abbrev-ref', 'HEAD').trim() });
  }
}

/** A step is worked on from what its first message asked; a later one (an answer) goes on with that. */
function workflowStep(message) {
  const [text, how] = message.split('\n## How to report this step');
  if (/\bphase:\w+/.test(text)) fs.writeFileSync(stepFile(), message);
  const asked = fs.readFileSync(stepFile(), 'utf8').split('\n## How to report this step')[0];
  const code = /`code` "([^"]+)"/.exec(how ?? message)?.[1] ?? /`code` "([^"]+)"/.exec(fs.readFileSync(stepFile(), 'utf8'))[1];
  // The builtin merge fix runs the skills every work runs with: what it asks for is what says to resolve.
  const named = /\bphase:(\w+)/.exec(asked)[1];
  const phase = named === 'impl' && asked.includes('Files that conflicted') ? 'resolve' : named;
  const finishStep = async () => {
    if (phase === 'plan' && /\bask-first\b/.test(asked) && !fs.existsSync(`${stepFile()}.asked`)) {
      fs.writeFileSync(`${stepFile()}.asked`, '');
      await report({ code, outcome: 'question', summary: 'asked', question: 'Which way?' });
      return succeed('asked');
    }
    commitStep(phase, asked);
    await pushStep(text, asked);
    await report({ code, outcome: 'done', summary: `${phase} done` });
    succeed('reported');
  };
  const hold = phase === 'impl' ? /hold:(\S+)/.exec(asked) : null;
  current.timer = setInterval(() => {
    if (hold && !fs.existsSync(hold[1])) return;
    clearInterval(current.timer);
    finishStep().catch((err) => refuse(err.stack));
  }, 20);
}

function begin(uuid, message) {
  current = { uuids: [uuid] };
  lifecycle(uuid, 'started');
  init();
  // The words that say what to do are the message's own, not those of how a workflow step is to be reported.
  const text = message.split('\n## How to report this step')[0];
  const hold = /hold:(\S+)/.exec(text);
  const bg = /bg:(\S+)/.exec(text);
  if (text === '/clear') return clearConversation(uuid);
  if (/\bphase:(plan|impl|resolve)\b/.test(text) || fs.existsSync(stepFile())) return workflowStep(message);
  if (/\borphan\b/.test(text)) {
    // The store's path says whose it is: the fixture ends only what it can tell is its own.
    const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)', store], { stdio: 'inherit' });
    log({ orphanChild: child.pid });
    process.exit(1);
  }
  if (bg) startBackground(bg[1]);
  const later = /later:(\S+)/.exec(text);
  if (later) startLater(later[1]);
  if (/\bdeaf\b/.test(text)) deaf = true;
  scheduling(text);
  if (hold) { current.timer = holdUntil(hold[1], 'held'); return; }
  const all = path.join(store, 'hold-all');
  if (fs.existsSync(all)) {
    current.timer = setInterval(() => { if (!fs.existsSync(all)) succeed('held'); }, 20);
    return;
  }
  const permit = /permit:(\S+)/.exec(text);
  if (permit) {
    const command = permit[1];
    if (allowed.has(`Bash:${command} *`)) return succeed(`ran ${command}`);
    return request('Bash', { command }, [
      { type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: `${command} *` }], behavior: 'allow', destination: 'localSettings' },
      { type: 'addDirectories', directories: [process.cwd()], destination: 'session' },
      { type: 'setMode', mode: 'acceptEdits', destination: 'session' },
    ]);
  }
  // After the explicit marker: what a step is handed always has the word in it.
  if (/\bask\b/.test(text)) return request('AskUserQuestion', { questions: QUESTIONS });
  const edit = /edit:(\S+)/.exec(text);
  if (edit) {
    if (allowed.has('acceptEdits')) return succeed(`wrote ${edit[1]}`);
    return request('Write', { file_path: edit[1], content: 'x' }, [{ type: 'setMode', mode: 'acceptEdits', destination: 'session' }]);
  }
  if (/\bdanger\b/.test(text)) return request('Bash', { command: 'danger' }, []);
  if (/\bfail\b/.test(text)) return finish({ subtype: 'error_during_execution', is_error: true, errors: ['it failed'] }, 'completed');
  succeed('done');
}

function request(tool, input, suggestions) {
  current.requestId = `req-${randomUUID()}`;
  out({
    type: 'control_request',
    request_id: current.requestId,
    request: { subtype: 'can_use_tool', tool_name: tool, input, ...(suggestions ? { permission_suggestions: suggestions } : {}) },
  });
}

function answered(response) {
  for (const update of response.updatedPermissions ?? []) {
    if (update.destination !== 'session') log({ wroteSettings: update });
    for (const rule of update.rules ?? []) allowed.add(`${rule.toolName}:${rule.ruleContent}`);
    if (update.mode) allowed.add(update.mode);
  }
  current.requestId = undefined;
  succeed(`answered: ${response.behavior}`);
}

function titleRequest(m) {
  const description = typeof m.request.description === 'string' ? m.request.description : '';
  log({ titleRequest: m.request_id, description, persist: m.request.persist });
  if (/\btitle-silent\b/.test(description)) return;
  const answer = () => {
    if (/\btitle-error\b/.test(description)) {
      out({ type: 'control_response', response: { subtype: 'error', request_id: m.request_id, error: 'no title' } });
      return;
    }
    const returned = /title-return:(\S+)/.exec(description);
    const title = returned ? returned[1]
      : /\btitle-long\b/.test(description) ? 'あ'.repeat(80)
        : /\btitle-newline\b/.test(description) ? '一行目\n二行目'
          : null;
    out({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: { title } } });
  };
  const wait = /title-wait:(\S+)/.exec(description);
  if (!wait) return answer();
  const timer = setInterval(() => {
    if (!fs.existsSync(wait[1])) return;
    clearInterval(timer);
    answer();
  }, 20);
}

function receive(line) {
  const m = JSON.parse(line);
  if (m.type === 'user') {
    const text = m.message.content[0].text;
    log({ user: m.uuid, text });
    if (!fs.existsSync(transcript)) fs.writeFileSync(transcript, inherited);
    // A command is recorded as one (`<command-name>…`), under the ID it was sent with.
    record(text === '/compact'
      ? { ...m, message: { role: 'user', content: '<command-name>/compact</command-name>\n<command-message>compact</command-message>\n<command-args></command-args>' } }
      : m);
    lifecycle(m.uuid, 'queued');
    if (!current) return begin(m.uuid, text);
    lifecycle(m.uuid, 'started');
    current.uuids.push(m.uuid);
  } else if (m.type === 'control_request' && m.request.subtype === 'generate_session_title') {
    titleRequest(m);
  } else if (deaf && m.type === 'control_request' && ['interrupt', 'stop_task'].includes(m.request.subtype)) {
    out({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: {} } });
  } else if (m.type === 'control_request' && m.request.subtype === 'set_permission_mode') {
    log({ permissionMode: m.request.mode });
    const notAllowed = m.request.mode === 'bypassPermissions' && flag('--permission-mode') !== 'bypassPermissions';
    if (notAllowed || fs.existsSync(path.join(store, 'mode-error'))) {
      out({ type: 'control_response', response: { subtype: 'error', request_id: m.request_id, error: 'not allowed' } });
      return;
    }
    out({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: { mode: m.request.mode } } });
    out({ type: 'system', subtype: 'status', permissionMode: m.request.mode });
  } else if (m.type === 'control_request' && m.request.subtype === 'interrupt') {
    log({ interrupt: m.request_id });
    out({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id } });
    for (const id of [...background.keys()]) stopTask(id);
    if (current?.requestId) out({ type: 'control_cancel_request', request_id: current.requestId });
    if (current) finish({ subtype: 'error_during_execution', is_error: true, terminal_reason: 'aborted_tools' }, 'cancelled');
  } else if (m.type === 'control_request' && m.request.subtype === 'stop_task') {
    stopTask(m.request.task_id);
    out({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: {} } });
  } else if (m.type === 'control_response' && current && m.response.request_id === current.requestId) {
    log({ response: m.response });
    answered(m.response.response);
  }
}

let buffer = '';
process.stdin.on('data', (chunk) => {
  buffer += chunk;
  for (let at = buffer.indexOf('\n'); at >= 0; at = buffer.indexOf('\n')) {
    const line = buffer.slice(0, at);
    buffer = buffer.slice(at + 1);
    if (line.trim()) receive(line);
  }
});
process.stdin.on('end', () => {
  inputEnded = true;
  // Nobody can answer any more.
  if (current?.requestId) process.exit(1);
  leaveWhenDone();
});
