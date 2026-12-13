/**
 * Reading a room for the room-first page: every page checked against the contract, nothing of another room kept, and
 * the pilot page only where Home says so.
 */
import type { TargetsPage } from '@whombat/home-api/v2';
import { describe, expect, it } from 'vitest';
import { homeAppApi } from './api';
import { createFakeHomeApp } from './fake';
import {
  homeRoomWords,
  RoomReadError,
  readRoomTargets,
  roomHomeNow,
  roomPage,
  roomPilotView,
  roomTargetsCurrent,
} from './roomPilot';
import { EMPTY_ROOM_MEMORY } from './roomPilotMemory';

const NOW = Date.parse('2026-12-12T21:01:30Z');

async function livingRoomPage(): Promise<TargetsPage> {
  const fake = createFakeHomeApp({ as: 'member', room: 'ready', now: () => new Date(NOW) });
  const api = homeAppApi(() => fake.connection.session());
  return (await api.call('targets', { room: 'living-room' } as never)) as TargetsPage;
}

const pages = (...list: TargetsPage[]) => {
  let i = 0;
  return async () => list[i++];
};

describe('readRoomTargets', () => {
  it('reads every page in order and keeps when each arrived', async () => {
    const page = await livingRoomPage();
    const [a, b] = [page.targets.slice(0, 2), page.targets.slice(2)];
    const read = await readRoomTargets(
      'living-room',
      pages({ ...page, targets: a, next: 'cursor-1' }, { ...page, targets: b, next: null }),
      () => NOW,
    );
    expect(read.pages.map((p) => p.page.targets.length)).toEqual([a.length, b.length]);
    expect(read.pages.every((p) => p.receivedAt === NOW)).toBe(true);
  });

  it('refuses an answer that breaks the contract instead of showing part of it', async () => {
    const page = await livingRoomPage();
    const other = { ...page, targets: page.targets.slice(0, 1).map((t) => ({ ...t, room: 'kitchen' })) };
    await expect(readRoomTargets('living-room', pages(other))).rejects.toBeInstanceOf(RoomReadError);
    const twice = [
      { ...page, targets: page.targets.slice(0, 1), next: 'c1' },
      { ...page, targets: page.targets.slice(0, 1), next: null },
    ];
    await expect(readRoomTargets('living-room', pages(...twice))).rejects.toBeInstanceOf(RoomReadError);
    const loop = [
      { ...page, targets: [], next: 'c1' },
      { ...page, targets: [], next: 'c1' },
    ];
    await expect(readRoomTargets('living-room', pages(...loop))).rejects.toBeInstanceOf(RoomReadError);
    const mixed = [
      { ...page, targets: [], next: 'c1' },
      { ...page, targets: [], next: null, permissions: { ...page.permissions, policy: 'existing' as const } },
    ];
    await expect(readRoomTargets('living-room', pages(...mixed))).rejects.toBeInstanceOf(RoomReadError);
    await expect(readRoomTargets('living-room', pages({ nope: true } as never))).rejects.toBeInstanceOf(
      RoomReadError,
    );
  });
});

describe('roomPage', () => {
  it('shows the pilot page only for a 2.13 Home box that reports the pilot and a room with lights or nothing', async () => {
    const page = await livingRoomPage();
    const read = (p: TargetsPage) => ({ room: 'living-room', pages: [{ page: p, receivedAt: NOW }] });
    expect(roomPage(13, read(page))).toBe('pilot');
    expect(roomPage(12, read(page))).toBeNull();
    expect(roomPage(13, read({ ...page, targets: [] }))).toBe('pilot');
    const plugsOnly = page.targets.filter((t) => t.kind !== 'light');
    expect(roomPage(13, read({ ...page, targets: plugsOnly }))).toBe('existing');
    const existing = { ...page, permissions: { ...page.permissions, policy: 'existing' as const } };
    expect(roomPage(13, read(existing))).toBe('existing');
  });
});

describe('Home’s clock', () => {
  it('runs from each page’s own time, so a phone whose clock is off still reads Home’s times', async () => {
    const page = await livingRoomPage();
    // This phone's clock is two hours ahead; ten seconds passed on it since the page arrived.
    const phone = NOW + 2 * 3_600_000;
    const read = { room: 'living-room', pages: [{ page, receivedAt: phone }] };
    expect(roomHomeNow(read, phone + 10_000)).toBe(Date.parse(page.at) + 10_000);
    expect(roomTargetsCurrent(13, read, phone + 10_000)).toBe(true);
    // Past the page's expiry the room is no longer current, and its actions go.
    expect(roomTargetsCurrent(13, read, phone + 60_000)).toBe(false);
    const view = roomPilotView({
      room: 'living-room',
      roomName: 'Living room',
      minor: 13,
      targets: read,
      memory: EMPTY_ROOM_MEMORY,
      localNow: phone + 60_000,
      o: { locale: 'en', timeZone: 'Europe/Amsterdam' },
    });
    expect(view.current).toBe(false);
    expect(view.lights.every((l) => l.set === null)).toBe(true);
  });
});

describe('homeRoomWords', () => {
  it('speaks Dutch with the design’s words', () => {
    const nl = homeRoomWords('nl');
    const en = homeRoomWords('en');
    expect(nl.value.on).toBe('Aan');
    expect(nl.act.resume).toBe('Hervatten');
    expect(Object.keys(nl.why)).toEqual(Object.keys(en.why));
  });
});
