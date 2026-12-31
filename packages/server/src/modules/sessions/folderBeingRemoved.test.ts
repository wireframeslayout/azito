import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FolderBeingRemovedError } from '../../shared/folderBeingRemoved';
import { createFixture, destroyFixture, newConversation, startHarness, type Fixture, type Harness } from './testing/sessionHarness';

let fixture: Fixture;
let harness: Harness;
let removing = false;

beforeEach(async () => {
  fixture = createFixture();
  removing = false;
  harness = await startHarness(fixture, { folders: { assertStays: (_server, folder) => { if (removing) throw new FolderBeingRemovedError(folder); } } });
});

afterEach(async () => {
  harness.close();
  await destroyFixture(fixture);
});

describe('a folder that is being removed', { timeout: 120_000 }, () => {
  it('takes no new conversation and no start of one', async () => {
    const id = await newConversation(harness.sessions, fixture);
    removing = true;

    await expect(newConversation(harness.sessions, fixture)).rejects.toMatchObject({ code: 'folder_being_removed' });
    await expect(harness.sessions.service.send(id, { id: 'a1111111-1111-4111-8111-111111111111', text: 'hello', kind: 'typed' }))
      .rejects.toMatchObject({ code: 'folder_being_removed' });
  });
});
