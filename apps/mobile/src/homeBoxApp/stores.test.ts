/** The phone's own Home boxes: a change before the first read keeps what was saved. */
import type { OwnHomeBox } from '@whombat/client/home-box/v2';
import { describe, expect, it } from 'vitest';
import { deferred } from '../test/deferred';
import { secretOwnHomeBoxStore } from './stores';

const own = (box: string, name: string): OwnHomeBox => ({
  box,
  fingerprint: 'NHZRP-4ZBFM-2NR2L-4L5XF-4M4GB',
  name,
  handle: 'nhzrp4zb',
  address: '10.100.20.40',
  ownLink: false,
  joined: '2026-12-10T19:30:00+01:00',
});
const LINDEN = own('12D3KooWQ9bS5mVd4yTtKX3hZJvnU6b1mRk8pEwzFq2cN7oAxGhL', 'Linden Lane');
const HARBOUR = own('12D3KooWQ9bS5mVd4yTtKX3hZJvnU6b1mRk8pEwzFq2cN7oAxGhM', 'Harbour Street');
const ORCHARD = own('12D3KooWQ9bS5mVd4yTtKX3hZJvnU6b1mRk8pEwzFq2cN7oAxGhN', 'Orchard Road');

function slowStore(saved: OwnHomeBox[]) {
  const read = deferred<string | null>();
  const writes: string[] = [];
  return {
    read,
    writes,
    store: {
      get: () => read.promise,
      set: async (_key: string, value: string) => {
        writes.push(value);
      },
      remove: async () => {},
    },
    saved: JSON.stringify({ v: 1, boxes: saved }),
  };
}

const names = (text: string | undefined) =>
  (JSON.parse(text ?? '{}') as { boxes: OwnHomeBox[] }).boxes.map((b) => b.name);

describe('the phone’s own Home boxes', () => {
  it('a box joined before the saved list was read is added to it, not written over it', async () => {
    const s = slowStore([LINDEN, HARBOUR]);
    const boxes = secretOwnHomeBoxStore(s.store);
    boxes.put(ORCHARD);
    expect(boxes.list().map((b) => b.name)).toEqual(['Orchard Road']);
    expect(s.writes).toEqual([]);
    s.read.resolve(s.saved);
    await boxes.ready;
    expect(boxes.list().map((b) => b.name)).toEqual(['Linden Lane', 'Harbour Street', 'Orchard Road']);
    expect(names(s.writes.at(-1))).toEqual(['Linden Lane', 'Harbour Street', 'Orchard Road']);
  });

  it('a box forgotten before the read is gone from the saved list too', async () => {
    const s = slowStore([LINDEN, HARBOUR]);
    const boxes = secretOwnHomeBoxStore(s.store);
    boxes.remove(LINDEN.box);
    s.read.resolve(s.saved);
    await boxes.ready;
    expect(boxes.list().map((b) => b.name)).toEqual(['Harbour Street']);
    expect(names(s.writes.at(-1))).toEqual(['Harbour Street']);
  });

  it('nothing is written when nothing changed', async () => {
    const s = slowStore([LINDEN]);
    const boxes = secretOwnHomeBoxStore(s.store);
    s.read.resolve(s.saved);
    await boxes.ready;
    expect(boxes.list().map((b) => b.name)).toEqual(['Linden Lane']);
    expect(s.writes).toEqual([]);
    boxes.put(HARBOUR);
    expect(names(s.writes.at(-1))).toEqual(['Linden Lane', 'Harbour Street']);
  });
});
