import { useState } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { NavigableBreadcrumb } from '../files/NavigableBreadcrumb';
import { FilterField } from './FilterField';
import { MenuButton } from './MenuButton';

vi.mock('react-i18next', async (original) => ({ ...await original<typeof import('react-i18next')>(), useTranslation: () => ({ t: (key: string) => key }) }));

describe('MenuButton', () => {
  it('opens a menu under itself, closes on a second press and reports its state', () => {
    const onClick = vi.fn();
    render(<MenuButton label="sort" items={[{ label: 'name', onClick }]}>x</MenuButton>);
    const button = screen.getByRole('button', { name: 'sort' });
    expect(button).toHaveAttribute('aria-expanded', 'false');
    const press = () => { fireEvent.mouseDown(button); fireEvent.click(button); };
    press(); expect(button).toHaveAttribute('aria-expanded', 'true');
    press(); expect(screen.queryByRole('menu')).toBeNull();
    press(); fireEvent.click(screen.getByRole('menuitem', { name: 'name' }));
    expect(onClick).toHaveBeenCalledOnce();
    expect(screen.queryByRole('menu')).toBeNull();
  });
});

describe('FilterField', () => {
  function Harness() { const [value, setValue] = useState(''); return <FilterField label="filter" value={value} onChange={setValue} />; }
  it('offers a clear button only with text, and clears with it or with Escape', () => {
    render(<Harness />);
    const input = screen.getByRole('textbox', { name: 'filter' });
    expect(screen.queryByRole('button')).toBeNull();
    fireEvent.change(input, { target: { value: 'a' } });
    fireEvent.click(screen.getByRole('button', { name: 'actions.clearFilter' }));
    expect(input).toHaveValue(''); expect(input).toHaveFocus();
    fireEvent.change(input, { target: { value: 'b' } });
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(input).toHaveValue('');
  });
});

describe('NavigableBreadcrumb', () => {
  it('shows a short path in full and marks where the list is', () => {
    render(<NavigableBreadcrumb path="a/b/" rootLabel="root" onNavigate={vi.fn()} />);
    expect(screen.getAllByRole('button').map((button) => button.textContent)).toEqual(['root', 'a', 'b']);
    expect(screen.getByRole('button', { name: 'b' })).toHaveAttribute('aria-current', 'location');
  });
  it('folds the middle of a deep path into a menu', () => {
    const navigate = vi.fn();
    render(<NavigableBreadcrumb path="a/b/c/d/" rootLabel="root" onNavigate={navigate} />);
    expect(screen.queryByRole('button', { name: 'a' })).toBeNull();
    expect(screen.getByRole('button', { name: 'c' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'breadcrumb.folded' }));
    expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual(['a', 'b']);
    fireEvent.click(screen.getByRole('menuitem', { name: 'b' }));
    expect(navigate).toHaveBeenCalledWith('a/b/');
  });
});
