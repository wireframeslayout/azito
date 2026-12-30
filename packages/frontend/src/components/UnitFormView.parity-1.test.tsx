import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import UnitFormView from './UnitFormView';

const mocks = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock('../api/client', () => ({ api: mocks.api, apiWithStatus: vi.fn() }));
vi.mock('react-i18next', async (importOriginal) => {
  const t = (key: string) => key;
  return { ...await importOriginal<typeof import('react-i18next')>(), useTranslation: () => ({ t, i18n: { language: 'en' } }) };
});
vi.mock('../hooks/useConfirm', () => ({ useConfirm: () => async () => true }));
vi.mock('../hooks/useAgentDefinitions', () => ({
  useAgentDefinitions: (context?: string) => ({
    agents: context === 'subagent'
      ? [{ type: 'codex', label: 'Codex', models: [{ id: 'gpt', label: 'GPT' }] }]
      : [{ type: 'claude', label: 'Claude', launchable: true, launchCommand: 'claude', models: [] }],
    loading: false,
    error: null,
  }),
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
const toggleIn = (text: string) => screen.getByText(text).parentElement!.querySelector('input[type="checkbox"]') as HTMLInputElement;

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
    if (path === '/sidekicks') return [{ name: 'custom-plan', tags: ['planning'], isDefault: false }, { name: 'custom-test', tags: ['testing'], isDefault: true }];
    return [];
  });
});

describe('Unit の作成フォーム', () => {
  it('P0907: 名前と工程の型を選んで作ると、その値を送る', async () => {
    const { onSaved } = await open();
    await change(field('form.unitType'), 'ops');
    expect(await save()).toMatchObject({ name: 'builder', unit_type: 'ops' });
    expect(onSaved).toHaveBeenCalledWith(5, 'builder');
  });

  it('P0908: ワーカーの種類とモデル（候補か自由入力）を選ぶ', async () => {
    await open();
    await change(field('runtime.model'), 'sonnet');
    expect(field('runtime.model').value).toBe('sonnet');
    // From a listed model, "custom" reverts at once (ModelSelect, same file as v0.13.1); the input shows after "default".
    await change(field('runtime.model'), '');
    await change(field('runtime.model'), '__custom__');
    await change(screen.getByLabelText('Custom model ID'), 'claude-x-1');
    expect(await save()).toMatchObject({ worker_type: 'claude', worker_model: 'claude-x-1' });
  });

  it('P0909: 追加の起動引数を書くと起動コマンドがその場で変わり、汎用は起動コマンドそのものになる', async () => {
    await open();
    await change(field('runtime.additionalOptions'), '--verbose');
    expect(screen.getByText("claude --model 'opus' --verbose")).toBeInTheDocument();
    await change(field('runtime.workerType'), 'generic');
    await change(field('runtime.command'), 'my-agent run');
    expect(screen.getByText('my-agent run', { selector: 'code' })).toBeInTheDocument();
    expect(await save()).toMatchObject({ worker_type: 'generic', worker_extra_args: 'my-agent run' });
  });

  it('P0910: ワーカーの動かし方（headless/API は選べない）と完了の検出方式を選ぶ', async () => {
    await open();
    expect(screen.getByRole('option', { name: 'runtime.runtimeHeadless' })).toBeDisabled();
    expect(screen.getByRole('option', { name: 'runtime.runtimeApi' })).toBeDisabled();
    await change(field('runtime.executionMode'), 'http-signal');
    expect(await save()).toMatchObject({ worker_runtime: 'tui', worker_execution_mode: 'http-signal' });
  });

  it('P0911: 工程ごとに実行しないと使うスキルを選ぶ', async () => {
    await open();
    await change(field('phaseConfig.sidekick'), 'custom-plan');
    expect((await save()).phase_config).toEqual({ planning: { sidekick: 'custom-plan' } });
    mocks.api.mockClear();
    await act(async () => { fireEvent.click(toggleIn('Planning')); });
    expect(screen.queryByText('phaseConfig.sidekick')).toBeNull();
    expect((await save()).phase_config).toEqual({ planning: { sidekick: 'custom-plan', enabled: false } });
  });

  it('P0912: レビュー用と実装用のサブエージェントを設定する', async () => {
    await open();
    for (const title of ['subagents.reviewTitle', 'subagents.implementTitle']) {
      await act(async () => { fireEvent.click(toggleIn(title)); });
    }
    for (const select of screen.getAllByText('subagentConfig.agent')) await change(select.parentElement!.querySelector('select')!, 'codex');
    for (const select of screen.getAllByText('subagentConfig.model')) await change(select.parentElement!.querySelector('select')!, 'gpt');
    const config = { enabled: true, provider: 'codex', model: 'gpt' };
    expect(await save()).toMatchObject({ review_subagent: config, implement_subagent: config });
  });

  it('P0913: push 後にウィンドウを休ませる', async () => {
    await open();
    await act(async () => { fireEvent.click(screen.getByText('units:fields.sleepAfterPush').parentElement!.querySelector('input')!); });
    expect(await save()).toMatchObject({ sleep_after_push: true });
  });

  it('P0914: 自己レビューの最大回数とシステムプロンプトを設定する', async () => {
    await open();
    await change(field('advanced.selfReviewMax'), '3');
    await change(field('advanced.systemPrompt'), 'be careful');
    expect(await save()).toMatchObject({ self_review_max_attempts: 3, system_prompt: 'be careful' });
  });
});
