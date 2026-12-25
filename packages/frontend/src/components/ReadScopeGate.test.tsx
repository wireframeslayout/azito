// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import ReadScopeGate from './ReadScopeGate';

vi.mock('react-i18next', async (importOriginal) => {
  const t = (key: string) => key;
  return { ...await importOriginal<typeof import('react-i18next')>(), useTranslation: () => ({ t }) };
});

const answer = (body: unknown) => vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(body), { status: 200 })));
afterEach(() => vi.unstubAllGlobals());

it('says why a read device sees nothing, without mounting the view', async () => {
  answer({ kind: 'client', client: { id: 1, scope: 'read' } });
  const View = vi.fn(() => <div>view</div>);
  render(<ReadScopeGate><View /></ReadScopeGate>);
  expect(await screen.findByText('readOnly.hidden')).toBeInTheDocument();
  expect(screen.getByText('readOnly.hiddenReason')).toBeInTheDocument();
  expect(View).not.toHaveBeenCalled();
});

it.each([{ kind: 'operator' }, { kind: 'client', client: { id: 1, scope: 'operator' } }])('shows the view to %j', async (body) => {
  answer(body);
  render(<ReadScopeGate><div>view</div></ReadScopeGate>);
  expect(await screen.findByText('view')).toBeInTheDocument();
});
