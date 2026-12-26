import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import UnitFormView from './UnitFormView';

const mocks = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock('../api/client', () => ({ api: mocks.api, apiWithStatus: vi.fn() }));
vi.mock('react-i18next', async (importOriginal) => {
  const t = (key: string) => key;
  return { ...await importOriginal<typeof import('react-i18next')>(), useTranslation: () => ({ t, i18n: { language: 'en' } }) };
});
vi.mock('../hooks/useConfirm', () => ({ useConfirm: () => async () => true }));
vi.mock('../hooks/useAgentDefinitions', () => ({
  useAgentDefinitions: () => ({ agents: [{ type: 'claude', label: 'Claude', launchable: true, launchCommand: 'claude', models: [] }], loading: false, error: null }),
}));
const UNIT_TYPES = [
  { name: 'dev', label: 'Development', phases: [{ name: 'planning', label: 'Planning' }] },
  { name: 'ops', label: 'Operations', phases: [{ name: 'testing', label: 'Testing' }] },
];
vi.mock('../hooks/useUnitTypes', () => ({
  useUnitTypes: () => ({ unitTypes: UNIT_TYPES }),
  findUnitType: (_: unknown, name: string) => UNIT_TYPES.find((u) => u.name === name),
}));

const field = <T extends HTMLElement = HTMLInputElement>(label: string) => screen.getByText(label, { selector: 'label' }).parentElement!.querySelector('input, select, textarea') as T;
const change = async (element: Element, value: string) => { await act(async () => { fireEvent.change(element, { target: { value } }); }); };

async function open() {
  const onSaved = vi.fn();
  await act(async () => { render(<UnitFormView mode="create" onSaved={onSaved} onCancel={vi.fn()} />); });
  await change(field('form.name'), 'builder');
  return { onSaved };
}
async function save() {
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'common:actions.create' })); });
  const [path, options] = mocks.api.mock.calls.find(([, o]) => o?.method === 'POST')!;
  expect(path).toBe('/units');
  return JSON.parse(options.body);
}

beforeEach(() => {
  vi.clearAllMocks();
  window.matchMedia = ((query: string) => ({ matches: false, media: query, addEventListener: vi.fn(), removeEventListener: vi.fn() })) as unknown as typeof window.matchMedia;
  mocks.api.mockImplementation(async (path: string, options?: RequestInit) => {
    if (options?.method) return { id: 5 };
    if (path === '/workers/types') return ['claude', 'generic'];
    if (path === '/workers/models/claude') return [{ id: 'opus', label: 'Opus' }, { id: 'sonnet', label: 'Sonnet' }];
    if (path === '/workers/models/generic') return [];
    if (path === '/agents?context=subagent') return [{ type: 'codex', label: 'Codex', models: [{ id: 'gpt', label: 'GPT' }] }];
    if (path === '/sidekicks') return [{ name: 'custom-plan', tags: ['planning'], isDefault: false }, { name: 'custom-test', tags: ['testing'], isDefault: true }];
    return [];
  });
});

it('takes a custom model ID while a listed one is chosen', async () => {
  await open();
  await change(field('runtime.model'), 'sonnet');
  await change(field('runtime.model'), '__custom__');
  await change(screen.getByLabelText('Custom model ID'), 'claude-x-1');
  expect(await save()).toMatchObject({ worker_type: 'claude', worker_model: 'claude-x-1' });
});
