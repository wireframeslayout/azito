import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import StorageSection from './StorageSection';

const mocks = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock('../../../api/client', () => ({ api: mocks.api }));
vi.mock('./FileUploadLimitField', () => ({ FileUploadLimitField: () => null }));
vi.mock('react-i18next', async (importOriginal) => {
  const t = (key: string, options?: { error?: string }) => (options?.error ? `${key} ${options.error}` : key);
  return { ...await importOriginal<typeof import('react-i18next')>(), useTranslation: () => ({ t }) };
});

const SETTINGS = { endpoint: 'http://minio:9000', bucket: 'files', region: 'r', maxFileSize: 104857600, useSsl: false };

beforeEach(() => mocks.api.mockReset());

it.each([
  ['the hub answers with an error', () => Promise.resolve({ error: 'database is locked' })],
  ['no answer arrives', () => Promise.reject(new Error('database is locked'))],
])('shows why the settings were not read and offers no save (%s), then reads them again', async (_name, failed) => {
  mocks.api.mockImplementationOnce(failed).mockResolvedValue(SETTINGS);
  render(<StorageSection />);
  expect(await screen.findByRole('alert')).toHaveTextContent('database is locked');
  expect(screen.queryByRole('button', { name: 'storage.save' })).toBeNull();
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'common:actions.retry' })); });
  expect(screen.getByDisplayValue('http://minio:9000')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'storage.save' })).toBeEnabled();
  expect(screen.queryByRole('alert')).toBeNull();
});
