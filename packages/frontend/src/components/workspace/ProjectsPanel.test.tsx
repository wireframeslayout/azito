// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, expect, it, vi } from 'vitest';
import i18n from 'i18next';
import '../../i18n';
import ProjectsPanel from './ProjectsPanel';

const mocks = vi.hoisted(() => ({ projects: [] as { id: number; name: string; windows: []; repositories: [] }[] }));
vi.mock('../../hooks/useApi', () => ({ useApi: () => ({ data: mocks.projects, loading: false }) }));
vi.mock('../../hooks/useIsMobile', () => ({ useIsMobile: () => false }));

beforeEach(async () => {
  await i18n.changeLanguage('en');
  mocks.projects = [{ id: 3, name: 'alpha', windows: [], repositories: [] }];
});

it('has "All" first where it is asked for, and hands over what was chosen', () => {
  const onSelectProject = vi.fn();
  const onSelectAll = vi.fn();
  render(<MemoryRouter><ProjectsPanel onSelectProject={onSelectProject} onSelectAll={onSelectAll} /></MemoryRouter>);
  const rows = screen.getAllByRole('button').filter((button) => /All|alpha/.test(button.textContent ?? ''));
  expect(rows[0]).toHaveTextContent('All');
  fireEvent.click(rows[0]);
  fireEvent.click(rows[1]);
  expect(onSelectAll).toHaveBeenCalled();
  expect(onSelectProject).toHaveBeenCalledWith(3);
});

it('has "All" also without a project, and none where it is not asked for', () => {
  mocks.projects = [];
  const view = render(<MemoryRouter><ProjectsPanel onSelectAll={() => {}} /></MemoryRouter>);
  expect(screen.getByText('Threads that belong to no project')).toBeInTheDocument();
  view.unmount();
  render(<MemoryRouter><ProjectsPanel /></MemoryRouter>);
  expect(screen.queryByText('Threads that belong to no project')).not.toBeInTheDocument();
});
