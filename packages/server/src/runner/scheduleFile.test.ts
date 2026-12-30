import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { claudeReader } from '../shared/sessionRunner/harness/claudeEvents';
import type { RunnerSchedule } from '../shared/sessionRunner/protocol';
import { CommandLedger } from './CommandLedger';
import { Conversation } from './Conversation';
import { OutputLog } from './OutputLog';
import { ScheduleFile, type OpenedSchedules } from './scheduleFile';

const NOW = 1_800_000_000_000;
const HOUR = 60 * 60_000;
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
const scheduleFile = (generation = 1, instance = 2) => new ScheduleFile(file, generation, instance, (reason) => failures.push(reason));
const save = (schedules: RunnerSchedule[], unknown = false) => scheduleFile(1, 1).save({ conversationId: 'c1', schedules, unknown, unconfirmed: [] });
const resume = (conversationId = 'c1', generation = 1) => scheduleFile(generation).open({ conversationId, resumed: true, forkedFrom: null }, NOW, false);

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

  it.each([['a new conversation', { conversationId: 'c1', resumed: false, forkedFrom: null }], ['another conversation', { conversationId: 'c2', resumed: true, forkedFrom: null }]])('are not taken for %s', (_name, start) => {
    save([schedule('a')]);
    expect(scheduleFile().open(start, NOW, false).tracker.state.schedules).toEqual([]);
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
    expect(resume('c1', 3).tracker.state).toMatchObject({ unknown: true, unconfirmed: ['a'], schedules: [{ id: 'a' }] });
    save([]);
    expect(resume('c1', 3).tracker.state.unknown).toBe(false);
  });

  it('are written again once they can be, after one report, and no old list is left meanwhile', () => {
    save([schedule('old')]);
    fs.mkdirSync(`${file}.tmp`);
    const writing = scheduleFile();
    writing.save({ conversationId: 'c1', schedules: [schedule('new')], unknown: false, unconfirmed: [] });
    writing.retry();
    expect(failures).toHaveLength(1);
    expect(fs.existsSync(file)).toBe(false);
    fs.rmdirSync(`${file}.tmp`);
    writing.retry();
    expect(resume().tracker.state.schedules.map((each) => each.id)).toEqual(['new']);
  });
});

describe('a list another runner may have run over (an earlier version writes none)', () => {
  const WRITTEN = NOW - 60_000;
  /** What a launch leaves in the folder of its turn of ownership. */
  const launched = (instance: number, record: { claudePid: number | null; startMs: number | null; pending?: boolean }) => {
    fs.mkdirSync(path.join(dir, '1'), { recursive: true });
    fs.writeFileSync(path.join(dir, '1', `runner-${instance}.json`), JSON.stringify(record));
  };
  const ran = (instance: number, startMs: number) => launched(instance, { claudePid: 100, startMs });
  const open = (instance: number) => scheduleFile(1, instance).open({ conversationId: 'c1', resumed: true, forkedFrom: null }, NOW, false).tracker.state;
  const writtenAt = () => fs.utimesSync(file, new Date(WRITTEN), new Date(WRITTEN));
  /** A list as v0.15.0-rc.1 wrote it: it does not say which runner did. */
  const unsigned = () => {
    fs.writeFileSync(file, JSON.stringify({ conversationId: 'c1', generation: 1, unknown: false, unconfirmed: [], schedules: [schedule('a')] }));
    writtenAt();
  };

  it.each([['with a list', [schedule('a')]], ['with an empty one', []]])('is not known after another ran, %s', (_name, schedules) => {
    save(schedules);
    ran(1, WRITTEN - 1000);
    ran(2, WRITTEN + 30_000);
    expect(open(3)).toMatchObject({ unknown: true, unconfirmed: schedules.map((each) => each.id) });
  });

  it('is not known after a launch whose outcome was never written', () => {
    save([schedule('a')]);
    launched(2, { claudePid: null, startMs: null, pending: true });
    expect(open(3)).toMatchObject({ unknown: true, unconfirmed: ['a'] });
  });

  it('stands after launches that started nothing', () => {
    save([schedule('a')]);
    launched(2, { claudePid: null, startMs: null });
    launched(3, { claudePid: null, startMs: WRITTEN + 30_000 });
    expect(open(4)).toMatchObject({ unknown: false, unconfirmed: [] });
  });

  it('stands, unsigned, when the last runner started before it was written: it wrote it', () => {
    unsigned();
    ran(1, WRITTEN - 90_000);
    ran(2, WRITTEN - 500);
    launched(3, { claudePid: null, startMs: null });
    expect(open(4)).toMatchObject({ unknown: false, unconfirmed: [], schedules: [{ id: 'a' }] });
  });

  /** Whether a runner with this list is still there a day after the last thing that happened. */
  const stays = (tracker: OpenedSchedules['tracker']): boolean => {
    const conversation = new Conversation(
      new CommandLedger(path.join(dir, 'ledger')), new OutputLog(path.join(dir, 'output'), 1 << 20, claudeReader), claudeReader,
      { tracker, save: () => {} },
    );
    return conversation.hasWork(conversation.lastActivity + 25 * HOUR, 24 * HOUR);
  };

  // An earlier version that ran since (and may have deleted them), or a clock put back: the runner that wrote the list
  // seems to have started after it did, and which it was is not told.
  it('is said to be unsure, unsigned, when only the times say another ran, and its schedules still keep the runner', () => {
    unsigned();
    ran(1, WRITTEN + 3_600_000);
    const { tracker } = scheduleFile(1, 2).open({ conversationId: 'c1', resumed: true, forkedFrom: null }, NOW, false);
    expect(tracker.state).toMatchObject({ unknown: true, unconfirmed: [], schedules: [{ id: 'a' }] });
    expect(stays(tracker)).toBe(true);
  });

  it('keeps no runner after a day, signed, when another is known to have run', () => {
    save([schedule('a')]);
    ran(2, WRITTEN + 30_000);
    const { tracker } = scheduleFile(1, 3).open({ conversationId: 'c1', resumed: true, forkedFrom: null }, NOW, false);
    expect(stays(tracker)).toBe(false);
  });
});

describe('a list that may be missing what a CLI made', () => {
  it.each([['there is no file', true], ['it is not a resume', false]])('starts as not known when %s', (_name, resumed) => {
    const opened = scheduleFile().open({ conversationId: 'c1', resumed, forkedFrom: null }, NOW, true);
    expect(opened.tracker.state).toMatchObject({ unknown: true, schedules: [] });
  });

  it('keeps what the file says', () => {
    save([schedule('a')]);
    const opened = scheduleFile().open({ conversationId: 'c1', resumed: true, forkedFrom: null }, NOW, true);
    expect(opened.tracker.state).toMatchObject({ unknown: true, schedules: [{ id: 'a' }] });
  });
});

describe('the schedules a fork is given', () => {
  const root = () => path.join(dir, 'root');
  const fileOf = (session: string) => path.join(root(), session, 'schedules.json');
  const of = (session: string) => new ScheduleFile(fileOf(session), 1, 1, () => {});
  const forkOf = (from: string) => of('fork').open({ conversationId: 'new', resumed: false, forkedFrom: from }, NOW, false);
  const source = (schedules: RunnerSchedule[], unknown = false) => of('source').save({ conversationId: 'c1', schedules, unknown, unconfirmed: [] });

  beforeEach(() => {
    for (const session of ['source', 'fork']) fs.mkdirSync(path.join(root(), session), { recursive: true });
  });

  it.each([
    ['has one', [schedule('a')], false, { copied: true, unknown: true }],
    ['has a list that is not known', [], true, { copied: false, unknown: true }],
    ['has none', [], false, { copied: false, unknown: false }],
    ['has only what a resume does not bring back', [schedule('w', { survivesRestart: false })], false, { copied: false, unknown: false }],
  ])('when the source %s', (_name, schedules, unknown, expected) => {
    source(schedules, unknown);
    const opened = forkOf('c1');
    expect(opened.copied).toBe(expected.copied);
    expect(opened.tracker.state).toMatchObject({ unknown: expected.unknown, schedules: [] });
  });

  it.each([
    ['no list, as one archived or cleared since', null],
    ['a list that is not understood', JSON.stringify({ conversationId: 'c1', schedules: 'other' })],
    ['a list that is no JSON', '{'],
  ])('are not known, and not said to be there, when the source has %s', (_name, content) => {
    if (content !== null) fs.writeFileSync(fileOf('source'), content);
    const opened = forkOf('c1');
    expect(opened.copied).toBe(false);
    expect(opened.tracker.state).toMatchObject({ unknown: true, schedules: [] });
  });
});
