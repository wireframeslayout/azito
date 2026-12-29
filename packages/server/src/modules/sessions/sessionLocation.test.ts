import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { createFixture, newConversation, startHarness, type Fixture, type Harness } from './testing/sessionHarness';

let fixture: Fixture;
let harness: Harness;
beforeEach(async () => { fixture = createFixture(); harness = await startHarness(fixture); });
afterEach(() => { harness.close(); fs.rmSync(fixture.root, { recursive: true, force: true }); });

it('gives the folder of a conversation only while it still passes what a start checks', async () => {
  const id = await newConversation(harness.sessions, fixture);
  // In its full name: the temporary folder of Windows may be given by its short one.
  await expect(harness.sessions.service.searchLocation(id)).resolves.toMatchObject({ cwd: fs.realpathSync.native(fixture.project) });

  // The folder is now a link to somewhere else.
  const elsewhere = path.join(fixture.root, 'elsewhere');
  fs.mkdirSync(elsewhere);
  fs.renameSync(fixture.project, `${fixture.project}-old`);
  fs.symlinkSync(elsewhere, fixture.project, 'junction');
  await expect(harness.sessions.service.searchLocation(id)).rejects.toMatchObject({ code: expect.stringMatching(/folder_moved|trust_required|outside_project/) });

  harness.db.prepare('DELETE FROM project_servers WHERE project_id = 1').run();
  await expect(harness.sessions.service.searchLocation(id)).rejects.toMatchObject({ code: 'no_project_folder' });
});
