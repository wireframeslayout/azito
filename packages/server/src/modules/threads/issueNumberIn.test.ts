import { describe, expect, it } from 'vitest';
import type { ProjectRepository } from '../projects/Project';
import { issueNumberIn } from './issueSubthread';

const repository = (more: Partial<ProjectRepository> = {}) => (
  { provider: 'github', url: 'https://github.com/o/r.git', owner: 'o', repoName: 'r', ...more } as ProjectRepository
);
const from = (sourceRef: string | null, source = 'github') => issueNumberIn({ source, sourceRef }, repository(), [repository()]);

describe('issueNumberIn', () => {
  it.each([
    'https://github.com/o/r/issues/12', 'https://github.com/O/R/issues/12', 'https://github.com/o/r/issues/12#issuecomment-5',
    'o/r#12',
  ])('reads the number of an issue of the repository from %s', (sourceRef) => {
    expect(from(sourceRef)).toBe(12);
  });

  it.each([
    'https://github.com/x/r/issues/12', 'https://gitlab.com/o/r/-/issues/12', 'https://github.com/o/r/pull/12', 'x/r#12', 'o/r', null,
  ])('says none for %s', (sourceRef) => {
    expect(from(sourceRef)).toBeNull();
  });

  it('says none of a short form another host of the project could mean too, or of a task of its own', () => {
    const elsewhere = repository({ url: 'https://ghe.example.invalid/o/r.git' });
    expect(issueNumberIn({ source: 'github', sourceRef: 'o/r#12' }, repository(), [repository(), elsewhere])).toBeNull();
    expect(from('o/r#12', 'local')).toBeNull();
  });
});
