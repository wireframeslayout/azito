// The recorded answers are taken on Linux and compared on Windows too: what a Windows host would answer must read the same.
import { describe, expect, it } from 'vitest';
import { normalizeRecord } from './recordResponses';

const dir = 'C:\\Users\\a b\\AppData\\Local\\Temp\\contract-x1';
const replace = { [dir]: '<root>' };
const json = JSON.stringify;

describe('normalizeRecord', () => {
  it.each([
    ['a path in a body', json({ path: `${dir}\\work\\a.txt` }), '{"path":"<root>/work/a.txt"}'],
    ['the drive letter in another case', json({ path: `c${dir.slice(1)}\\work` }), '{"path":"<root>/work"}'],
    ['a path git printed with `/`', json({ error: `fatal: ${dir.replaceAll('\\', '/')}/repo` }), '{"error":"fatal: <root>/repo"}'],
    ['a path in a URL', `GET /x?path=${encodeURIComponent(`${dir}\\work\\a.txt`)}&projectId=1`, 'GET /x?path=<root>/work/a.txt&projectId=1'],
    ['folders that begin like an escape', json({ path: `${dir}\\new\\repo\\task-1` }), '{"path":"<root>/new/repo/task-1"}'],
    ['paths quoted in a message', json({ error: `link '${dir}\\work\\.azito-upload-0f.part' -> '${dir}\\work\\u.txt'` }), '{"error":"link \'<root>/work/.azito-upload-<random>.part\' -> \'<root>/work/u.txt\'"}'],
  ])('reads %s as on Linux', (_name, record, expected) => {
    expect(normalizeRecord(record, replace)).toBe(expected);
  });

  it('reads a URL of a Linux path the same way', () => {
    expect(normalizeRecord('?path=%2Ftmp%2Fx%2Fwork', { '/tmp/x': '<root>' })).toBe('?path=<root>/work');
  });

  it('leaves the escapes of a text alone', () => {
    expect(normalizeRecord(json({ content: '<root> line\n"q"\t', path: 'a\\b' }), replace)).toBe(json({ content: '<root> line\n"q"\t', path: 'a\\b' }));
  });
});
