import { describe, expect, it } from 'vitest';
import { DEFAULT_MAX_CHATS, type ServerConfig } from './Server';
import { maxChatsOfServer } from './maxChatsOfServer';

const serverWith = (maxChats: number | null): ServerConfig => ({ maxChats } as ServerConfig);

describe('maxChatsOfServer', () => {
  it('gives the default 8 when the server has no row', () => {
    expect(maxChatsOfServer({ findByName: () => null }, 'gone')).toBe(DEFAULT_MAX_CHATS);
  });

  it('keeps null as unlimited', () => {
    expect(maxChatsOfServer({ findByName: () => serverWith(null) }, 's')).toBeNull();
  });

  it('returns the recorded number', () => {
    expect(maxChatsOfServer({ findByName: () => serverWith(3) }, 's')).toBe(3);
  });
});
