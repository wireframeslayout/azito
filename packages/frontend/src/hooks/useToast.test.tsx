// @vitest-environment jsdom
import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import '../i18n';
import { ToastProvider, useToast, type ToastOptions } from './useToast';
import { OPERATOR_REQUIRED_EVENT } from '../api/operatorRequired';

function Trigger({ message, options }: { message: string; options?: ToastOptions }) {
  const { showToast } = useToast();
  return <button onClick={() => showToast(message, options)}>{message}</button>;
}

describe('トーストの読み上げ', () => {
  it('出る前から status と alert の領域がある（後から足すと読み上げられない）', () => {
    render(<ToastProvider><div /></ToastProvider>);
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
    expect(screen.getByRole('alert')).toBeEmptyDOMElement();
  });

  it('お知らせは status、失敗は alert に出し、後のものが前のものを置き換える', () => {
    render(<ToastProvider><Trigger message="done" /><Trigger message="broken" options={{ error: true }} /></ToastProvider>);
    fireEvent.click(screen.getByRole('button', { name: 'done' }));
    expect(screen.getByRole('status')).toHaveTextContent('done');
    expect(screen.getByRole('alert')).toBeEmptyDOMElement();
    fireEvent.click(screen.getByRole('button', { name: 'broken' }));
    expect(screen.getByRole('alert')).toHaveTextContent('broken');
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
  });

  it('オペレーター権限が必要の知らせは失敗として出す', () => {
    render(<ToastProvider><div /></ToastProvider>);
    act(() => { window.dispatchEvent(new CustomEvent(OPERATOR_REQUIRED_EVENT, { detail: { operation: 'x.y' } })); });
    expect(screen.getByRole('alert')).toHaveTextContent('x.y');
  });
});
