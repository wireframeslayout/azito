import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { RunnerSchedule } from '../shared/sessionRunner/protocol';
import { ScheduleFile } from './scheduleFile';

const NOW = 1_800_000_000_000;
let dir: string;
let file: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'azito-schedules-'));
  file = path.join(dir, 'schedules.json');
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const schedule = (id: string, over: Partial<RunnerSchedule> = {}): RunnerSchedule => ({
  id, description: `job ${id}`, humanSchedule: 'h', recurring: true, nextFireAt: NOW + 1000, expiresAt: NOW + 100_000, survivesRestart: true, ...over,
});
const failures: string[] = [];
const scheduleFile = (generation = 1) => new ScheduleFile(file, generation, (reason) => failures.push(reason));
const save = (schedules: RunnerSchedule[], unknown = false) => scheduleFile().save({ conversationId: 'c1', schedules, unknown });
const resume = (conversationId = 'c1', generation = 1) => scheduleFile(generation).open({ conversationId, resumed: true }, NOW);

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
  });

  it.each([['a new conversation', { conversationId: 'c1', resumed: false }], ['another conversation', { conversationId: 'c2', resumed: true }]])('are not taken for %s', (_name, start) => {
    save([schedule('a')]);
    expect(scheduleFile().open(start, NOW).tracker.state.schedules).toEqual([]);
  });

  it.each(['not json', '{"conversationId":"c1","schedules":[{"id":1}]}'])('are not known when the file is %s, and stay unknown to the next one', (content) => {
    fs.writeFileSync(file, content);
    const opened = resume();
    expect(opened.unreadable).not.toBeNull();
    expect(opened.tracker.state.unknown).toBe(true);
    scheduleFile().save(opened.tracker.state);
    expect(resume().tracker.state.unknown).toBe(true);
  });

  it('are not known after a turn of ownership in between, unless there were none', () => {
    save([schedule('a')]);
    expect(resume('c1', 3).tracker.state).toMatchObject({ unknown: true, schedules: [{ id: 'a' }] });
    save([]);
    expect(resume('c1', 3).tracker.state.unknown).toBe(false);
  });

  it('are written again once they can be, after one report, and no old list is left meanwhile', () => {
    save([schedule('old')]);
    fs.mkdirSync(`${file}.tmp`);
    const writing = scheduleFile();
    writing.save({ conversationId: 'c1', schedules: [schedule('new')], unknown: false });
    writing.retry();
    expect(failures).toHaveLength(1);
    expect(fs.existsSync(file)).toBe(false);
    fs.rmdirSync(`${file}.tmp`);
    writing.retry();
    expect(resume().tracker.state.schedules.map((each) => each.id)).toEqual(['new']);
  });
});
