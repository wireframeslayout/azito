import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { AttachmentStatus } from './AttachmentStatus';
import { WindowAttachmentError } from '../../lib/windowAttachment';

vi.mock('react-i18next', async (importOriginal) => ({
  ...await importOriginal<typeof import('react-i18next')>(),
  useTranslation: () => ({ t: (key: string, options?: Record<string, unknown>) => (options ? `${key} ${JSON.stringify(options)}` : key) }),
}));

function renderFailure(error: WindowAttachmentError): HTMLElement {
  render(<AttachmentStatus progress={{ done: 0, total: 0 }} failures={[{ fileName: 'a.png', error }]} onDismissFailures={vi.fn()} />);
  return screen.getByRole('alert');
}

describe('AttachmentStatus: a refused attachment folder', () => {
  it.each(['link', 'not_directory', 'missing', 'open_permissions', 'outside', 'permission_denied', 'cannot_create'])('says why for the problem %s', (problem) => {
    const alert = renderFailure(new WindowAttachmentError('unsafe_folder', undefined, problem));
    expect(alert).toHaveTextContent(`promptBar.attach.error.unsafe_folder_${problem}`);
  });

  it('falls back to the general text for a problem it does not know (a newer server)', () => {
    expect(renderFailure(new WindowAttachmentError('unsafe_folder', undefined, 'something_new'))).toHaveTextContent('promptBar.attach.error.unsafe_folder');
  });

  it('falls back to the general text when the server gave no problem code (an older hub)', () => {
    expect(renderFailure(new WindowAttachmentError('unsafe_folder'))).toHaveTextContent('promptBar.attach.error.unsafe_folder');
  });
});
