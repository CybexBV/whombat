import { describe, expect, it, vi } from 'vitest';
import {
  appChannelOf,
  currentAppChannel,
  noteBoxChannel,
  noteHomeChannel,
  onAppChannel,
  readBoxChannels,
  withBoxChannel,
} from './appChannel';

vi.mock('../product', () => ({ IS_HOME: false, PRODUCT: 'whombat', APP_ID: 'com.whombat.mobile' }));

function memory() {
  const data = new Map<string, string>();
  return {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
    removeItem: (k: string) => void data.delete(k),
  };
}

describe('the app channel', () => {
  it('is Production until a Whombat on Beta is seen, in any registry', () => {
    expect(appChannelOf({})).toBe('production');
    expect(appChannelOf({ account: { a: 'production' } })).toBe('production');
    expect(appChannelOf({ account: { a: 'production' }, community: { c: 'development' } })).toBe('beta');
  });

  it('ignores a Home channel even if the same storage has a Home record', () => {
    const storage = memory();
    storage.setItem('whombat.home-beta', JSON.stringify(['a']));
    noteHomeChannel('a', 'beta');
    expect(currentAppChannel(storage)).toBe('production');
  });

  it('forgets Whombats that left the registry, and writes nothing when nothing changed', () => {
    const start = { account: { a: 'development' as const, b: 'production' as const } };
    expect(withBoxChannel(start, 'account', 'b', 'production', ['a', 'b'])).toBeNull();
    const after = withBoxChannel(start, 'account', 'b', 'production', ['b']);
    expect(after).toEqual({ account: { b: 'production' } });
    expect(appChannelOf(after ?? {})).toBe('production');
  });

  it('reads what it can of what is stored', () => {
    expect(readBoxChannels('not json')).toEqual({});
    expect(readBoxChannels(JSON.stringify({ account: { a: 'development', b: 'nightly' } }))).toEqual({
      account: { a: 'development' },
    });
  });

  it('tells its listeners only when the phone moves to the other channel', () => {
    const storage = memory();
    const heard = vi.fn();
    const stop = onAppChannel(heard);
    noteBoxChannel('account', 'a', 'production', ['a'], storage);
    expect(heard).not.toHaveBeenCalled();
    noteBoxChannel('account', 'b', 'development', ['a', 'b'], storage);
    expect(heard).toHaveBeenLastCalledWith('beta');
    expect(currentAppChannel(storage)).toBe('beta');
    noteBoxChannel('account', 'a', 'development', ['a', 'b'], storage);
    expect(heard).toHaveBeenCalledTimes(1);
    noteBoxChannel('account', 'b', 'production', ['b'], storage);
    expect(heard).toHaveBeenLastCalledWith('production');
    stop();
  });
});
