import { useState } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import SubagentConfigCard, { type SubagentConfig } from './SubagentConfigCard';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
const answer = (status: number, body: unknown) => vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(body), { status })));
beforeEach(() => answer(200, [{ type: 'codex', label: 'Codex', models: [{ id: 'gpt', label: 'GPT' }] }]));
afterEach(() => vi.unstubAllGlobals());

let current: SubagentConfig | null = null;
function Form() {
  const [value, setValue] = useState<SubagentConfig | null>({ enabled: true, provider: 'codex', model: 'gpt' });
  current = value;
  return <SubagentConfigCard title="review" description="" value={value} onChange={setValue} />;
}

it('takes a custom model ID while a listed one is chosen', async () => {
  await act(async () => { render(<Form />); });
  const model = screen.getAllByRole<HTMLSelectElement>('combobox').at(-1)!;
  fireEvent.change(model, { target: { value: '__custom__' } });
  fireEvent.change(screen.getByLabelText('Custom model ID'), { target: { value: 'gpt-x' } });
  expect(current?.model).toBe('gpt-x');
});

it('says why when the agents cannot be read, and does not fail', async () => {
  answer(500, { error: 'no agents' });
  await act(async () => { render(<Form />); });
  expect(screen.getByRole('alert')).toHaveTextContent('no agents');
});
