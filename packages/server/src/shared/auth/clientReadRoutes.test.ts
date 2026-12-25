import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { isClientReadRoute, listClientReadRoutes } from './clientReadRoutes';

const MODULES_DIR = path.join(__dirname, '../../modules');

function moduleSources(dir: string): string {
  return readdirSync(dir, { withFileTypes: true }).map((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return moduleSources(full);
    return entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts') ? readFileSync(full, 'utf-8') : '';
  }).join('\n');
}

describe('client read routes', () => {
  it('names only GET routes that exist', () => {
    const sources = moduleSources(MODULES_DIR);
    const missing = listClientReadRoutes().filter((route) => {
      const escaped = route.replace(/[/]/g, '\\/');
      return !new RegExp(`\\.get(<[\\s\\S]{0,200}?>)?\\(\\s*'${escaped}'`).test(sources);
    });
    expect(missing).toEqual([]);
  });

  it('allows reading methods on listed patterns only', () => {
    expect(isClientReadRoute('GET', '/api/tasks/:id')).toBe(true);
    expect(isClientReadRoute('HEAD', '/api/tasks/:id')).toBe(true);
    expect(isClientReadRoute('DELETE', '/api/tasks/:id')).toBe(false);
    expect(isClientReadRoute('GET', '/api/tasks/:id/logs')).toBe(false);
    expect(isClientReadRoute('GET', undefined)).toBe(false);
  });
});
