import { createElement } from 'react';
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { InstallSteps } from './InstallSteps';

const steps = [{ step: 'preflight', status: 'error' as const, message: 'refused' }];

describe('InstallSteps', () => {
  it('shows the original message by default', () => {
    expect(renderToStaticMarkup(createElement(InstallSteps, { steps }))).toContain('refused');
  });
  it('uses the supplied renderer', () => {
    const html = renderToStaticMarkup(createElement(InstallSteps, { steps, renderMessage: (step) => `Details: ${step.message}` }));
    expect(html).toContain('Details: refused');
  });

  it('keeps step names on one line and wraps a long path inside the row', () => {
    const html = renderToStaticMarkup(createElement(InstallSteps, { steps: [{
      step: 'Extract', status: 'error', message: 'C:\\Users\\runner\\very-long-folder\\archive.zip',
    }] }));
    expect(html).toContain('white-space:nowrap');
    expect(html).toContain('overflow-wrap:anywhere');
    expect(html).toContain('min-width:0');
  });

  it('renders completed, failed and rollback steps with their own states', () => {
    const html = renderToStaticMarkup(createElement(InstallSteps, { steps: [
      { step: 'switch', status: 'ok', message: 'v0.15.0 selected' },
      { step: 'health check', status: 'error', message: 'server did not respond' },
      { step: 'rollback', status: 'ok', message: 'restored v0.14.0' },
    ] }));
    expect(html).toContain('var(--success)');
    expect(html).toContain('var(--danger)');
    expect(html).toContain('restored v0.14.0');
  });
});
