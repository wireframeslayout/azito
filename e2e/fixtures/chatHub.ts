// A hub whose `claude` is a script: the chat's process is `fakeClaude.js` (no model), and the interactive one of a CLI
// window only says how it was started and waits. It has a home of its own, so that the shell of a window finds this
// `claude` and never one installed for the user.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Harness } from './harness';

const FAKE = path.resolve(__dirname, '..', '..', 'packages', 'server', 'src', 'runner', 'testing', 'fakeClaude.js');

// What `fakeClaude.js` writes is also kept where Claude Code keeps a conversation, in its shape: the hub reads it from there.
const launcher = `#!/usr/bin/env node
'use strict';
const fs = require('fs');
const path = require('path');
const argv = process.argv.slice(2);
if (!argv.includes('-p')) {
  process.stdout.write('fake claude CLI ' + argv.join(' ') + '\\n');
  setInterval(() => {}, 1000);
} else {
  const store = path.join(process.env.CLAUDE_CONFIG_DIR, 'projects', process.cwd().replace(/[^a-zA-Z0-9]/g, '-'));
  fs.mkdirSync(store, { recursive: true });
  process.env.FAKE_CLAUDE_STORE = store;
  process.env.FAKE_CLAUDE_LOG = path.join(path.dirname(__filename), 'claude.log');
  const flag = argv.indexOf('--resume') >= 0 ? '--resume' : '--session-id';
  const session = argv[argv.indexOf(flag) + 1];
  const write = process.stdout.write.bind(process.stdout);
  process.stdout.write = (chunk, ...rest) => {
    for (const line of String(chunk).split('\\n').filter(Boolean)) {
      const message = JSON.parse(line);
      if (message.type !== 'assistant') continue;
      fs.appendFileSync(path.join(store, session + '.jsonl'), JSON.stringify({ ...message, uuid: require('crypto').randomUUID(), sessionId: session, cwd: process.cwd(), timestamp: new Date().toISOString() }) + '\\n');
    }
    return write(chunk, ...rest);
  };
  const start = () => {
    // As Claude Code does: what it is given is written down under the ID it was sent with.
    let buffered = '';
    process.stdin.on('data', (chunk) => {
      const lines = (buffered + chunk).split('\\n');
      buffered = lines.pop();
      for (const line of lines.filter(Boolean)) {
        const message = JSON.parse(line);
        if (message.type !== 'user') continue;
        fs.appendFileSync(path.join(store, session + '.jsonl'), JSON.stringify({ ...message, sessionId: session, cwd: process.cwd(), timestamp: new Date().toISOString() }) + '\\n');
      }
    });
    require(${JSON.stringify(FAKE)});
  };
  // \`slow\` beside this file: a machine on which Claude Code takes that many milliseconds to start.
  const slow = path.join(path.dirname(__filename), 'slow');
  setTimeout(start, fs.existsSync(slow) ? Number(fs.readFileSync(slow, 'utf8')) : 0);
}
`;

export interface ChatHub {
  harness: Harness;
  /** The folder of the project that was made for the chat. */
  projectDir: string;
  projectId: number;
  /** Claude Code started from now on takes this long before it does anything. */
  slowStart(ms: number): void;
  /** How many times a message with this text was handed to `claude`. */
  given(text: string): number;
  stop(): Promise<void>;
}

export async function startChatHub(): Promise<ChatHub> {
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'azito-e2e-claude-'));
  fs.writeFileSync(path.join(bin, 'claude'), launcher, { mode: 0o755 });
  const PATH = `${bin}${path.delimiter}${path.dirname(process.execPath)}${path.delimiter}${process.env.PATH}`;
  // Without a UTF-8 locale tmux prints a tab of its formats as `_`.
  const harness = await Harness.start({ path: PATH, ownHome: true, env: { SHELL: '/bin/sh', LANG: 'C.UTF-8', LC_ALL: 'C.UTF-8' } });
  // A login shell (a tmux window's) sets PATH anew: put this `claude` back in front.
  fs.writeFileSync(path.join(harness.rootDir, 'home', '.profile'), `export PATH='${PATH}'\n`);
  const projectDir = path.join(harness.rootDir, 'chat-project');
  fs.mkdirSync(projectDir);
  const projectId = await harness.createProject('chat');
  await harness.api(`/projects/${projectId}/servers/local`, { method: 'PUT', body: JSON.stringify({ working_directory: projectDir }) });
  return {
    harness, projectDir, projectId,
    slowStart: (ms) => fs.writeFileSync(path.join(bin, 'slow'), String(ms)),
    given: (text) => fs.readFileSync(path.join(bin, 'claude.log'), 'utf8').split('\n').filter((line) => line.includes(`"text":${JSON.stringify(text)}`)).length,
    stop: async () => {
      await harness.stop();
      fs.rmSync(bin, { recursive: true, force: true });
    },
  };
}
