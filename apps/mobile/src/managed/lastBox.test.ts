/**
 * The box used last on the phone (docs/decisions/multi-box.md): a home's pages set it, a Whombat hands it back to the
 * registry, and a broken record reads as none.
 */
import { describe, expect, it } from 'vitest';
import { notePhoneLastBox, readPhoneLastBox } from './lastBox';

function memory() {
  const data = new Map<string, string>();
  return {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
    removeItem: (k: string) => void data.delete(k),
  };
}

describe('the box used last on the phone', () => {
  it('keeps a home, and gives way to the registry when a Whombat opens', () => {
    const store = memory();
    expect(readPhoneLastBox(store)).toBeNull();
    notePhoneLastBox({ kind: 'home', box: '12D3KooWHome' }, store);
    expect(readPhoneLastBox(store)).toEqual({ kind: 'home', box: '12D3KooWHome' });
    notePhoneLastBox(null, store);
    expect(readPhoneLastBox(store)).toBeNull();
  });

  it('reads a broken record as none', () => {
    const store = memory();
    store.setItem('whombat.last-box', '{not json');
    expect(readPhoneLastBox(store)).toBeNull();
    store.setItem('whombat.last-box', JSON.stringify({ kind: 'home' }));
    expect(readPhoneLastBox(store)).toBeNull();
  });
});
