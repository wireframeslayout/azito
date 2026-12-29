import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  createFixture, destroyFixture, isAlive, newConversation, runnerRecord, startHarness, until, type Fixture, type Harness,
} from './testing/sessionHarness';

let fixture: Fixture;
let harness: Harness;

beforeEach(async () => {
  fixture = createFixture();
  harness = await startHarness(fixture);
});

afterEach(async () => {
  harness.close();
  await destroyFixture(fixture);
});

const flag = (name: string): string => path.join(fixture.root, name);
const send = (id: number, text: string) => harness.sessions.service.send(id, { id: crypto.randomUUID(), text, kind: 'step' });

describe('halt', { timeout: 60_000 }, () => {
  it('stops a message that is still on its way when it is called', async () => {
    const id = await newConversation(harness.sessions, fixture);
    const sending = send(id, `hold:${flag('never')}`);
    // Long enough for a runner to start on a busy machine.
    await harness.sessions.service.halt(id, 20_000);
    const { turn } = await sending;
    await until(() => harness.sessions.service.detail(id).turns[0].state === 'interrupted', `turn ${turn.id} to be interrupted`);
  });

  it('ends the claude of a runner that was lost in the middle of background work', async () => {
    const id = await newConversation(harness.sessions, fixture);
    const { turn } = await send(id, `bg:${flag('never')}`);
    await until(() => harness.sessions.service.progress(id, turn.commandId).turn?.state === 'completed', 'the turn to end');
    const { pid, claudePid } = runnerRecord(fixture, id);
    process.kill(pid, 'SIGKILL');
    await until(() => !isAlive(pid), 'the runner to be gone');
    // On Windows it may go with its runner, whose pipes it had: there is nothing left to end then.
    if (process.platform !== 'win32') expect(isAlive(claudePid)).toBe(true);
    await harness.sessions.service.halt(id, 5000);
    expect(isAlive(claudePid)).toBe(false);
    expect(fs.existsSync(flag('never'))).toBe(false);
  });

  it('goes on to end claude when the runner is lost while it is being stopped', async () => {
    const id = await newConversation(harness.sessions, fixture);
    await send(id, `bg:${flag('task')} deaf hold:${flag('never')}`);
    await until(() => harness.sessions.service.hasBackground(id), 'the background work');
    const { pid, claudePid } = runnerRecord(fixture, id);
    const halting = harness.sessions.service.halt(id, 15_000);
    await until(() => harness.db.prepare("SELECT 1 FROM session_commands WHERE session_id = ? AND kind = 'interrupt' AND state = 'received'").get(id) !== undefined,
      'the interrupt to arrive');
    process.kill(pid, 'SIGKILL');
    await halting;
    expect(isAlive(claudePid)).toBe(false);
  });

  // Windows has no SIGSTOP to hold a runner with.
  it.skipIf(process.platform === 'win32')('gives up in bounded time on a runner that does not answer', async () => {
    const id = await newConversation(harness.sessions, fixture);
    const { turn } = await send(id, `hold:${flag('never')}`);
    await until(() => harness.sessions.service.progress(id, turn.commandId).turn?.state === 'running', 'the turn to begin');
    const { pid } = runnerRecord(fixture, id);
    process.kill(pid, 'SIGSTOP');
    try {
      await expect(harness.sessions.service.halt(id, 1000)).rejects.toMatchObject({ code: 'runner_still_running' });
    } finally {
      process.kill(pid, 'SIGCONT');
    }
  });

  it('does not call a conversation stopped while a message waits for its claude to start, and stops it after', async () => {
    let letStart = (): void => {};
    const gate = new Promise<void>((resolve) => { letStart = resolve; });
    let waiting = false;
    harness.close();
    harness = await startHarness(fixture, {
      // The first check is made before the message is written down, the second by the start itself.
      duringStartCheck: () => {
        waiting = true;
        return gate;
      },
    });
    const id = await newConversation(harness.sessions, fixture);
    const sending = send(id, `hold:${flag('never')}`);
    await until(() => waiting, 'the start to be under way');
    await expect(harness.sessions.service.halt(id, 500)).rejects.toMatchObject({ code: 'stop_pending' });
    letStart();
    await sending;
    await until(() => harness.sessions.service.detail(id).turns[0]?.state === 'interrupted', 'the turn to be stopped');
  });

  it('stops a message on its way before one sent after it was called, which is left to run', async () => {
    let letStart = (): void => {};
    const gate = new Promise<void>((resolve) => { letStart = resolve; });
    let waiting = false;
    harness.close();
    harness = await startHarness(fixture, {
      // The first check is made before the message is written down, the second by the start itself.
      duringStartCheck: (() => {
        let checks = 0;
        return () => {
          checks += 1;
          if (checks !== 2) return undefined;
          waiting = true;
          return gate;
        };
      })(),
    });
    const id = await newConversation(harness.sessions, fixture);
    const first = send(id, `hold:${flag('never')}`);
    await until(() => waiting, 'the start to be held');
    const halting = harness.sessions.service.halt(id, 200);
    const later = send(id, 'go on');
    await expect(halting).rejects.toMatchObject({ code: 'stop_pending' });
    letStart();
    await first;
    const { turn } = await later;
    await until(() => harness.sessions.service.progress(id, turn.commandId).turn?.state === 'completed', 'the later message to be answered');
    expect(harness.sessions.service.detail(id).turns[0].state).toBe('interrupted');
  });
});
