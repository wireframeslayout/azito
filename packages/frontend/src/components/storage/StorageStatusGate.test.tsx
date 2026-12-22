import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StorageStatusGate } from './StorageStatusGate';

const { apiWithStatus } = vi.hoisted(() => ({ apiWithStatus: vi.fn() }));
vi.mock('react-i18next', async (original) => ({ ...await original<typeof import('react-i18next')>(), useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('../../api/client', () => ({ apiWithStatus }));
const originalMatchMedia = window.matchMedia;
const show = () => render(<MemoryRouter><StorageStatusGate projectId={1}><p>browser</p></StorageStatusGate></MemoryRouter>);

describe('StorageStatusGate', () => {
  beforeEach(() => { window.matchMedia = vi.fn().mockReturnValue({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }); });
  // Unmount first: a late render still asks for it.
  afterEach(() => { cleanup(); window.matchMedia = originalMatchMedia; });
  it('keeps the title over the ways to connect', async () => {
    apiWithStatus.mockResolvedValue({ status: 200, body: { state: 'unconfigured', onboarding: { source: 'oss', heading: '', body: '', dismissible: true, options: [{ id: 's3', kind: 'connect-s3', title: '', description: '' }, { id: 'minio', kind: 'local-minio', title: '', description: '' }] } } });
    show();
    expect(await screen.findByRole('button', { name: /onboarding\.settings\.title/ })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'list.root' })).toBeInTheDocument();
  });
  it('says why storage cannot be reached and tries again', async () => {
    apiWithStatus.mockResolvedValueOnce({ status: 200, body: { state: 'unreachable', reason: 'refused', message: '' } }).mockResolvedValueOnce({ status: 200, body: { state: 'ready' } });
    show();
    expect(await screen.findByRole('heading', { name: 'unreachable.title' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'list.root' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'unreachable.retry' }));
    await waitFor(() => expect(screen.getByText('browser')).toBeInTheDocument());
  });
});
