import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import TaskFormView from './TaskFormView';

const mocks = vi.hoisted(() => ({ api: vi.fn(), toast: vi.fn() }));
vi.mock('../api/client', () => ({ api: mocks.api }));
vi.mock('../hooks/useToast', () => ({ useToast: () => ({ showToast: mocks.toast }) }));
vi.mock('../hooks/useUnitTypes', () => ({ useUnitTypes: () => ({ unitTypes: [] }), findUnitType: () => undefined }));
vi.mock('./TaskFormFields', () => ({
  default: ({ value, onChange }: { value: { title: string }; onChange: (v: unknown) => void }) => (
    <input aria-label="title" value={value.title} onChange={(e) => onChange({ ...value, title: e.target.value })} />
  ),
}));
vi.mock('./IssueImportModal', () => ({ default: () => null }));
vi.mock('react-i18next', async (importOriginal) => {
  const t = (key: string, options?: { error?: string }) => (options?.error ? `${key} ${options.error}` : key);
  return { ...await importOriginal<typeof import('react-i18next')>(), useTranslation: () => ({ t, i18n: { language: 'en' } }) };
});

beforeEach(() => {
  vi.clearAllMocks();
  window.matchMedia = ((query: string) => ({ matches: false, media: query, addEventListener: vi.fn(), removeEventListener: vi.fn() })) as unknown as typeof window.matchMedia;
});

const view = (mode: 'create' | 'edit', onSaved: () => void, initial: Record<string, unknown> = { title: 'typed' }) => render(
  <TaskFormView mode={mode} taskId={mode === 'edit' ? 4 : undefined} initial={initial} projects={[]} units={[]} repositories={[]} projectId={1} onSaved={onSaved} onCancel={vi.fn()} />,
);

it.each([['create', 'form.createTask'], ['edit', 'form.saveChanges']] as const)('keeps the form and says why when the hub refuses to %s the task', async (mode, submit) => {
  mocks.api.mockResolvedValue({ error: 'refused by the hub' });
  const onSaved = vi.fn();
  view(mode, onSaved);
  fireEvent.change(screen.getByLabelText('title'), { target: { value: 'my long task' } });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: submit })); });
  expect(onSaved).not.toHaveBeenCalled();
  expect(screen.getByText(/refused by the hub/)).toBeInTheDocument();
  expect(screen.getByLabelText('title')).toHaveValue('my long task');
});

it('does not claim a pre-approval the hub refused', async () => {
  const approval = { title: 'typed', description: '', fingerprint: 'f', secretNames: [], execution: { unitId: null, unitName: null, serverName: null, workingDirectory: null, branches: { base: '', target: '', work: '' }, phases: [], repository: null } };
  mocks.api.mockImplementation(async (path: string) => {
    if (path.endsWith('/secrets')) return [];
    if (path === '/tasks') return { id: 9 };
    if (path.endsWith('/execution-approval')) return approval;
    if (path.endsWith('/approve-execution')) return { error: 'refused by the hub' };
    return {};
  });
  const onSaved = vi.fn();
  view('create', onSaved, { title: 'typed', source: { source: 'github', sourceRef: 'o/r#1' } });
  await act(async () => {});
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'form.createTaskApproved' })); });
  expect(mocks.toast.mock.calls).toEqual([['untrustedImport.preApprovalFailedToast refused by the hub']]);
  expect(onSaved).toHaveBeenCalledWith(9, 'typed');
});
