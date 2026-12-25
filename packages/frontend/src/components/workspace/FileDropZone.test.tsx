import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import FileDropZone from './FileDropZone';

const mocks = vi.hoisted(() => ({ upload: vi.fn(), toast: vi.fn() }));
vi.mock('../StoragePanel', () => ({ uploadAndGetUrl: mocks.upload }));
vi.mock('react-i18next', async (importOriginal) => {
  const t = (key: string, options?: { name?: string }) => (options?.name ? `${key} ${options.name}` : key);
  return { ...await importOriginal<typeof import('react-i18next')>(), useTranslation: () => ({ t }) };
});

const setClipboard = (writeText: (text: string) => Promise<void>) => Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });

async function drop() {
  render(<FileDropZone style={{}} projectId={1} projectName="p" showToast={mocks.toast} mobile={false}><div>inside</div></FileDropZone>);
  const file = new File(['x'], 'a.txt');
  await act(async () => { fireEvent.drop(screen.getByText('inside'), { dataTransfer: { files: [file], types: ['Files'] } }); });
}

beforeEach(() => { vi.clearAllMocks(); mocks.upload.mockResolvedValue('http://hub/a.txt'); });
afterEach(() => Reflect.deleteProperty(navigator, 'clipboard'));

it('says the URL was copied when it was', async () => {
  setClipboard(vi.fn().mockResolvedValue(undefined));
  await drop();
  expect(mocks.toast).toHaveBeenCalledWith('dropZone.uploadedAndCopied a.txt');
});

it('does not claim a copy that failed', async () => {
  setClipboard(vi.fn().mockRejectedValue(new Error('denied')));
  await drop();
  expect(mocks.toast).toHaveBeenCalledWith('dropZone.uploadedNotCopied a.txt');
});

it('says the upload failed', async () => {
  mocks.upload.mockResolvedValue(null);
  await drop();
  expect(mocks.toast).toHaveBeenCalledWith('dropZone.uploadFailed a.txt');
});
