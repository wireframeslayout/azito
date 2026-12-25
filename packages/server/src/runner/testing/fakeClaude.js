#!/usr/bin/env node
// A stand-in for `claude -p --input-format stream-json --output-format stream-json`, with the line shapes Claude Code
// 2.1.358 writes. No model. What it does is chosen by words in the message:
//   hold:<file>  work until <file> exists      ask   request a permission and wait      fail   end with an error
// Every message it is handed is appended to $FAKE_CLAUDE_LOG (the proof of "given once"); the conversation is a file
// under $FAKE_CLAUDE_STORE, so --session-id / --resume behave like the real ones.
'use strict';
const fs = require('fs');
const path = require('path');

const argv = process.argv.slice(2);
const flag = (name) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : undefined);
const resume = flag('--resume');
const sessionId = resume || flag('--session-id');
const store = process.env.FAKE_CLAUDE_STORE;
const transcript = path.join(store, `${sessionId}.jsonl`);
const log = (entry) => fs.appendFileSync(process.env.FAKE_CLAUDE_LOG, `${JSON.stringify({ pid: process.pid, ...entry })}\n`);
const out = (line) => process.stdout.write(`${JSON.stringify({ ...line, session_id: sessionId })}\n`);

if (resume && !fs.existsSync(transcript)) {
  process.stderr.write(`No conversation found with session ID: ${resume}\n`);
  process.exit(1);
}
if (!resume && fs.existsSync(transcript)) {
  process.stderr.write(`Error: Session ID ${sessionId} is already in use.\n`);
  process.exit(1);
}
log({ start: argv, env: Object.keys(process.env).sort(), cwd: process.cwd() });

const queue = [];
let current = null;
let inputEnded = false;

const lifecycle = (id, state) => out({ type: 'command_lifecycle', command_uuid: id, state });

function finish(extra, state) {
  const { uuid, timer } = current;
  clearInterval(timer);
  current = null;
  out({ type: 'result', user_message_uuids: [uuid], usage: { input_tokens: 1, output_tokens: 1 }, ...extra });
  lifecycle(uuid, state);
  next();
}

const succeed = (text) => {
  out({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } } });
  out({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] } });
  finish({ subtype: 'success', is_error: false, result: text, terminal_reason: 'completed' }, 'completed');
};

function next() {
  if (current) return;
  const message = queue.shift();
  if (!message) {
    if (inputEnded) process.exit(0);
    return;
  }
  current = message;
  lifecycle(message.uuid, 'started');
  out({ type: 'system', subtype: 'init', cwd: process.cwd() });
  const hold = /hold:(\S+)/.exec(message.text);
  if (hold) {
    message.timer = setInterval(() => { if (fs.existsSync(hold[1])) succeed('held'); }, 20);
    return;
  }
  if (/\bask\b/.test(message.text)) {
    message.requestId = `req-${message.uuid}`;
    out({ type: 'control_request', request_id: message.requestId, request: { subtype: 'can_use_tool', tool_name: 'AskUserQuestion', input: {} } });
    return;
  }
  if (/\bfail\b/.test(message.text)) return finish({ subtype: 'error_during_execution', is_error: true, errors: ['it failed'] }, 'completed');
  succeed('done');
}

function receive(line) {
  const m = JSON.parse(line);
  if (m.type === 'user') {
    const text = m.message.content[0].text;
    log({ user: m.uuid, text });
    if (!fs.existsSync(transcript)) fs.writeFileSync(transcript, '');
    fs.appendFileSync(transcript, `${JSON.stringify(m)}\n`);
    lifecycle(m.uuid, 'queued');
    queue.push({ uuid: m.uuid, text });
    next();
  } else if (m.type === 'control_request' && m.request.subtype === 'interrupt') {
    out({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id } });
    if (current) finish({ subtype: 'error_during_execution', is_error: true, terminal_reason: 'aborted_tools' }, 'cancelled');
  } else if (m.type === 'control_response' && current && m.response.request_id === current.requestId) {
    log({ response: m.response });
    succeed(`answered: ${m.response.response.behavior}`);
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
  next();
});
