import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { RunnerSchedule } from '../shared/sessionRunner/protocol';
import { openSchedules, saveSchedules } from './scheduleFile';

const NOW = 1_800_000_000_000;
let dir: string;
let file: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'azito-schedules-'));
  file = path.join(dir, 'schedules.json');
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const schedule = (id: string, over: Partial<RunnerSchedule> = {}): RunnerSchedule => ({
  id, description: `job ${id}`, humanSchedule: 'h', recurring: true, nextFireAt: NOW + 1000, expiresAt: null, survivesRestart: true, ...over,
});
const save = (schedules: RunnerSchedule[]) => saveSchedules(file, { conversationId: 'c1', schedules, unknown: false });
const resume = (conversationId = 'c1') => openSchedules(file, { conversationId, resumed: true }, NOW);

describe('the schedules an earlier runner wrote down', () => {
  it('are none when there is no file', () => {
    expect(resume()).toMatchObject({ lost: [], unreadable: null });
    expect(resume().tracker.state).toMatchObject({ schedules: [], unknown: false });
  });

  it('are read for a resume, without what will not run', () => {
    save([
      schedule('kept'), schedule('once', { recurring: false }),
      schedule('passed', { recurring: false, nextFireAt: NOW - 1 }),
      schedule('old', { expiresAt: NOW - 1 }),
      schedule('wakeup', { recurring: false, survivesRestart: false }),
    ]);
    const opened = resume();
    expect(opened.tracker.state.schedules.map((each) => each.id)).toEqual(['kept', 'once']);
    expect(opened.lost).toEqual(['job passed', 'job old', 'job wakeup']);
    // Said once.
    expect(resume().lost).toEqual([]);
  });

  it.each([['a new conversation', { conversationId: 'c1', resumed: false }], ['another conversation', { conversationId: 'c2', resumed: true }]])('go for %s', (_name, start) => {
    save([schedule('a')]);
    expect(openSchedules(file, start, NOW).tracker.state.schedules).toEqual([]);
    expect(fs.existsSync(file)).toBe(false);
  });

  it.each(['not json', '{"conversationId":"c1","schedules":[{"id":1}]}'])('are not known when the file is %s, which stays', (content) => {
    fs.writeFileSync(file, content);
    const opened = resume();
    expect(opened.unreadable).not.toBeNull();
    expect(opened.tracker.state.unknown).toBe(true);
    saveSchedules(file, opened.tracker.state);
    expect(fs.readFileSync(file, 'utf8')).toBe(content);
  });
});
