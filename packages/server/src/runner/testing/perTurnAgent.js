// A stand-in for a harness whose program is started for each message and ends after the reply; its lines are its own.
// It reads one `{ id, text }` line. What it does is chosen by the text:
//   hold        never ends the turn (until it is ended)
//   linger      the turn ends and the process stays
//   die         exits without saying how the turn ended
//   exit-first  the process exits, and only then is the end of the turn written (by a child that holds its output)
// Every message it is handed is appended to $PER_TURN_LOG with its process ID.
'use strict';
const fs = require('fs');
const { spawn } = require('child_process');

const out = (line) => process.stdout.write(`${JSON.stringify(line)}\n`);

process.stdin.once('data', (chunk) => {
  const { id, text } = JSON.parse(String(chunk).split('\n')[0]);
  fs.appendFileSync(process.env.PER_TURN_LOG, `${JSON.stringify({ pid: process.pid, id, text })}\n`);
  out({ t: 'began', id });
  out({ t: 'partial', text: 'thinking' });
  if (text === 'hold') return void setInterval(() => {}, 1000);
  if (text === 'die') process.exit(1);
  const done = { t: 'done', id, ok: true, reply: `re: ${text}` };
  if (text === 'exit-first') {
    const late = `setTimeout(() => process.stdout.write(${JSON.stringify(`${JSON.stringify(done)}\n`)}), 300)`;
    spawn(process.execPath, ['-e', late], { stdio: ['ignore', 'inherit', 'ignore'] }).unref();
    process.exitCode = 0;
    return void process.stdin.destroy();
  }
  out(done);
  if (text === 'linger') return void setInterval(() => {}, 1000);
  process.stdin.destroy();
});
