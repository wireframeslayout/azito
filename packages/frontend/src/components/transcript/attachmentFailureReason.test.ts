import { describe, expect, it } from 'vitest';
import type { TFunction } from 'i18next';
import { attachmentFailureReason } from './attachmentFailureReason';
import { WindowAttachmentError } from '../../lib/windowAttachment';

const t = ((key: string) => key) as unknown as TFunction<'transcript'>;
const reason = (problem?: string) => attachmentFailureReason(new WindowAttachmentError('unsafe_folder', undefined, problem), t);

describe('attachmentFailureReason: a refused attachment folder', () => {
  it.each(['link', 'not_directory', 'missing', 'open_permissions', 'outside', 'permission_denied', 'cannot_create'])('says why for the problem %s', (problem) => {
    expect(reason(problem)).toBe(`promptBar.attach.error.unsafe_folder_${problem}`);
  });

  it('falls back to the general text for a problem it does not know (a newer server)', () => {
    expect(reason('something_new')).toBe('promptBar.attach.error.unsafe_folder');
  });

  it('falls back to the general text when the server gave no problem code (an older hub)', () => {
    expect(reason()).toBe('promptBar.attach.error.unsafe_folder');
  });
});
