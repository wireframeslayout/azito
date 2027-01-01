import { expect, it } from 'vitest';
import { prOtherBaseReason, readPrOtherBase } from './prOtherBase';

it('reads back what it writes, also beside other reasons and with branch names that hold a semicolon', () => {
  const said = { number: 12, base: 'main', shown: 'release/1;2' };
  expect(readPrOtherBase(prOtherBaseReason(said))).toEqual(said);
  expect(readPrOtherBase(`stopped_by_user; ${prOtherBaseReason(said)}; error`)).toEqual(said);
  expect(readPrOtherBase('push_no_pr')).toBeNull();
});
