import { useState } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import SubagentConfigCard, { type SubagentConfig } from './SubagentConfigCard';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('../../api/contractClient', () => ({
  callApiAt: async () => [{ type: 'codex', label: 'Codex', models: [{ id: 'gpt', label: 'GPT' }] }],
}));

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
