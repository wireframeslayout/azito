/**
 * The program of the process that holds database locks for the hub (`lockHolder.ts` starts it with `node -e`). It is plain
 * CommonJS text so that it runs the same from a source checkout, a bundle and a test, without a file of its own to find.
 *
 * Why a process of its own: a POSIX file lock belongs to a process, and closing ANY descriptor of the file in that process
 * drops it. The hub reads files for its users (the file screen, search, download), so it must not be the holder.
 *
 * It takes one JSON request per line on stdin and answers one JSON line on stdout. It ends when stdin ends, which is how it
 * learns that the hub is gone (on every OS), and it ignores the signals a terminal or a service manager sends to the whole
 * group, so that the locks outlast the hub's own shutdown and not less.
 */
export const HOLDER_SCRIPT = `
const Database = require(process.argv[1]);
const readline = require('readline');
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => {});
const held = new Map();
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// A short try, then close and try again a little later: two takers that both keep waiting keep each other out.
async function hold({ file, waitMs, create }) {
  const deadline = Date.now() + waitMs;
  for (;;) {
    const db = new Database(file, { fileMustExist: !create, timeout: 20 });
    try {
      db.pragma('locking_mode = EXCLUSIVE');
      db.exec('BEGIN EXCLUSIVE');
      db.exec('COMMIT');
      held.set(file, db);
      return {};
    } catch (err) {
      db.close();
      if (!String(err.code).startsWith('SQLITE_BUSY')) throw err;
      if (Date.now() >= deadline) return { busy: true };
      await sleep(20 + Math.random() * 60);
    }
  }
}

const commands = {
  hold,
  async backup({ file, destination }) {
    await held.get(file).backup(destination);
    return {};
  },
  async held() {
    return { files: [...held.keys()] };
  },
  async release({ file }) {
    held.get(file).close();
    held.delete(file);
    return {};
  },
};

const lines = readline.createInterface({ input: process.stdin });
let queue = Promise.resolve();
lines.on('line', (line) => {
  const request = JSON.parse(line);
  queue = queue.then(async () => {
    let answer;
    try {
      answer = await commands[request.command](request);
    } catch (err) {
      answer = { error: String(err.message) };
    }
    process.stdout.write(JSON.stringify({ id: request.id, ...answer }) + '\\n');
  });
});
lines.on('close', () => process.exit(0));
`;
