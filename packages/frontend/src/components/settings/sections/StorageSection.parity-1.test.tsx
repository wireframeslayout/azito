import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import StorageSection from './StorageSection';

const mocks = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock('../../../api/client', () => ({ api: mocks.api }));
vi.mock('./FileUploadLimitField', () => ({ FileUploadLimitField: () => null }));
vi.mock('react-i18next', async (importOriginal) => {
  const t = (key: string) => key;
  return { ...await importOriginal<typeof import('react-i18next')>(), useTranslation: () => ({ t }) };
});

const field = (label: string) => screen.getByText(label, { selector: 'label' }).parentElement!.querySelector('input')!;
const type = (label: string, value: string) => fireEvent.change(field(label), { target: { value } });
async function save() {
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'storage.save' })); });
  const [path, options] = mocks.api.mock.calls.find(([, o]) => o?.method)!;
  expect([path, options.method]).toEqual(['/storage/settings', 'PUT']);
  return JSON.parse(options.body);
}

beforeEach(async () => {
  mocks.api.mockReset().mockImplementation(async (_p: string, o?: RequestInit) => (o?.method ? { ok: true } : { endpoint: 'http://old', bucket: 'old', region: 'old', maxFileSize: 104857600, useSsl: false }));
  await act(async () => { render(<StorageSection />); });
});

describe('設定 › ストレージ', () => {
  it('P0557: 接続先 URL・バケット名・リージョン・SSL を設定して保存する', async () => {
    type('storage.endpointUrl', 'https://s3');
    type('storage.bucketName', 'files');
    type('storage.region', 'jp');
    fireEvent.click(screen.getByText('storage.useSsl').querySelector('input') ?? screen.getByRole('checkbox'));
    expect(await save()).toMatchObject({ endpoint: 'https://s3', bucket: 'files', region: 'jp', use_ssl: true });
    expect(screen.getByText('storage.saved')).toBeInTheDocument();
  });

  it('P0558: アクセスキー・シークレットキーは入れたときだけ送り、空なら今のまま', async () => {
    const untouched = await save();
    expect(untouched).not.toHaveProperty('access_key');
    expect(untouched).not.toHaveProperty('secret_key');
    mocks.api.mockClear();
    type('storage.accessKey', 'AK');
    type('storage.secretKey', 'SK');
    expect(await save()).toMatchObject({ access_key: 'AK', secret_key: 'SK' });
  });

  it('P0559: 1 ファイルの上限（MB）を変える', async () => {
    type('storage.maxFileSize', '250');
    expect(await save()).toMatchObject({ max_file_size: 250 * 1024 * 1024 });
  });
});
