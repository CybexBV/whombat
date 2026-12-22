/**
 * Reading a room for the room-first page: every page checked against the contract, nothing of another room kept, and
 * the pilot page only where Home says so.
 */
import type { LogicalTarget, TargetClock, TargetReview, TargetsPage } from '@whombat/home-api/v2';
import { describe, expect, it } from 'vitest';
import { homeAppApi } from './api';
import { createFakeHomeApp } from './fake';
import {
  homeRoomWords,
  type RoomPilotInput,
  RoomReadError,
  readRoomTargets,
  roomChoiceFits,
  roomChoiceRequest,
  roomEndAt,
  roomHomeNow,
  roomNightPreview,
  roomNightResults,
  roomPage,
  roomPilotView,
  roomRefusalText,
  roomReviewView,
  roomTargetsCurrent,
} from './roomPilot';
import { EMPTY_ROOM_MEMORY } from './roomPilotMemory';

const NOW = Date.parse('2026-12-12T21:01:30Z');
/** A time of day, as `22:01` or `22.01`. */
const TIME_OF_DAY = /\b\d{1,2}[:.]\d{2}\b/;
const iso = (ms: number) => new Date(ms).toISOString();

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

describe('Home API 2.46', () => {
  const read = (p: TargetsPage) => ({ room: 'living-room', pages: [{ page: p, receivedAt: NOW }] });

  it('shows the pilot page for every room with a light Home controls, whatever an older policy said', async () => {
    const page = await livingRoomPage();
    const existing = { ...page, permissions: { ...page.permissions, policy: 'existing' as const } };
    expect(roomPage(46, read(page))).toBe('pilot');
    expect(roomPage(46, read(existing))).toBe('pilot');
    // No light, or only lights Home can't set: the room's existing page, whose controls Home holds just the same.
    expect(roomPage(46, read({ ...page, targets: [] }))).toBe('existing');
    const blindOnly = page.targets
      .filter((t) => t.kind !== 'light')
      .map((t) => ({ ...t, kind: 'blind' as const }));
    expect(roomPage(46, read({ ...page, targets: blindOnly }))).toBe('existing');
    const unsupported = page.targets.map((t) => ({ ...t, unavailable: 'unsupported' as const }));
    expect(roomPage(46, read({ ...page, targets: unsupported }))).toBe('existing');
  });

  it('says how long is left while Home’s clock isn’t set', async () => {
    const page = await livingRoomPage();
    const lamp = page.targets.find((t) => t.kind === 'light');
    if (!lamp) throw new Error('no light');
    const held: TargetsPage = {
      ...page,
      clock: 'untrusted',
      targets: [
        {
          ...lamp,
          hold: {
            origin: 'another',
            scope: 'target',
            end: { kind: 'timer', at: new Date(Date.parse(page.at) + 25 * 60_000).toISOString() },
            resume: true,
            extend: false,
          },
        },
      ],
    };
    const input = {
      room: 'living-room',
      roomName: 'Living room',
      minor: 46,
      targets: read(held),
      memory: EMPTY_ROOM_MEMORY,
      localNow: NOW,
      o: { locale: 'en', timeZone: 'Europe/Amsterdam' },
    };
    const view = roomPilotView(input);
    expect(view.clock).toBe('Home’s clock isn’t set, so times show how long is left.');
    expect(view.lights[0]?.end).toMatch(/^(Routines resume in|Choice for) 25 minutes( more)?$/);
    const trusted = roomPilotView({ ...input, targets: read({ ...held, clock: 'trusted' }) });
    const overdue = { ...held, at: new Date(Date.parse(page.at) + 26 * 60_000).toISOString() };
    const w = homeRoomWords('en');
    expect(roomPilotView({ ...input, targets: read(overdue) }).lights[0]?.end).toBe(w.end.unknown);
    expect(roomEndAt({ w, now: Date.parse(overdue.at), o: input.o, clock: 'untrusted' }, overdue.at)).toBe(
      w.end.notKnown,
    );
    expect(trusted.clock).toBeNull();
    expect(trusted.lights[0]?.end).not.toContain('minutes');
  });

  it('never puts a time of day on what happened while Home’s clock isn’t set, and keeps local control', async () => {
    const w = homeRoomWords('en');
    // The design's evening: Good night at 22:00, then the wall switch turned the reading lamp back on at 22:01.
    const evening = async (clock: TargetClock): Promise<RoomPilotInput> => {
      const fake = createFakeHomeApp({ as: 'member', room: 'wall', clock, now: () => new Date(NOW) });
      const api = homeAppApi(() => fake.connection.session());
      const page = (await api.call('targets', { room: 'living-room' } as never)) as TargetsPage;
      return {
        room: 'living-room',
        roomName: 'Living room',
        minor: 46,
        targets: read(page),
        memory: { ...EMPTY_ROOM_MEMORY, ...fake.roomPilot?.seed() },
        localNow: NOW,
        o: { locale: 'en', timeZone: 'Europe/Amsterdam' },
      };
    };

    const unset = await evening('untrusted');
    const view = roomPilotView(unset);
    const lamp = view.focus;
    if (!lamp) throw new Error('no light in focus');
    // The wall press keeps its source and what it did; only the time Home can't vouch for goes.
    expect(lamp.why).toBe(w.untimed.wallBackOn);
    expect(lamp.end).toBe(w.end.resumeIn.replace('{left}', w.end.left(1, { count: 1 })));
    expect(view.activity.map((r) => [r.time, r.glyph])).toEqual([
      ['', 'toggle'],
      ['', 'check'],
      ['', 'check'],
      ['', 'moon'],
    ]);
    expect(view.activity[0]?.detail).toBe(w.untimed.wallBackOn);
    // One list without days: no date is known either.
    expect(view.days).toEqual([{ key: 'recent', title: w.recent, date: '', rows: view.activity }]);
    const results = roomNightResults(unset);
    expect(results?.when).toBe('Living room');
    const shown = [
      ...view.lights.flatMap((l) => [l.why, l.detail, l.end]),
      ...view.activity.flatMap((r) => [r.time, r.detail]),
      ...view.days.flatMap((d) => [d.title, d.date]),
      results?.when,
      ...(results?.changed ?? []),
    ];
    for (const text of shown) expect(text ?? '').not.toMatch(TIME_OF_DAY);

    // Home doesn't extend a pause without a set clock; the switch and Resume still go through.
    expect(lamp).toMatchObject({ extend: false, resume: true, set: { on: false, label: w.act.turnOff } });
    const extend = roomChoiceRequest(lamp, 'extend', 'extend-0001');
    expect(extend && roomChoiceFits(unset, extend)).toBe(false);
    const resume = roomChoiceRequest(lamp, 'resume', 'resume-0001');
    expect(resume && roomChoiceFits(unset, resume)).toBe(true);
    const set = roomChoiceRequest(lamp, 'set', 'switch-0001');
    if (!set) throw new Error('no switch');
    expect(roomChoiceFits(unset, set)).toBe(true);
    // Its review says the same facts, and Home's ends as time left.
    const review: Extract<TargetReview, { status: 'review' }> = {
      status: 'review',
      review: 'review-0001',
      request: set,
      expires: iso(NOW + 120_000),
      current: { kind: 'timer', at: iso(NOW + 30_000) },
      proposed: { kind: 'timer', at: iso(NOW + 29.5 * 60_000) },
      confirm: true,
    };
    const words = roomReviewView(unset, review, 'set');
    expect(words?.sub).toContain(w.untimed.wallBackOn);
    for (const text of [words?.sub, words?.current, words?.proposed, words?.hint])
      expect(text ?? '').not.toMatch(TIME_OF_DAY);

    // With Home's clock set, the same evening keeps its times and days.
    const withClock = roomPilotView(await evening('trusted'));
    expect(withClock.focus?.why).toBe(w.why.wallBackOn.replace('{time}', '22:01'));
    expect(withClock.focus?.extend).toBe(true);
    expect(withClock.activity.map((r) => r.time)).toEqual(['22:01', '22:00:25', '22:00:01', '22:00']);
    expect(withClock.days.map((d) => d.title)).toEqual([w.today]);
  });

  it('says who chose a light, and its last reading, without a time of day while Home’s clock isn’t set', async () => {
    const w = homeRoomWords('en');
    const page = await livingRoomPage();
    const lamp = page.targets.find((t) => t.kind === 'light');
    if (!lamp?.channels.power) throw new Error('no light');
    const channel = lamp.channels.power;
    const earlier = NOW - 10 * 60_000; // 21:51 in Amsterdam
    const on = (freshness: 'fresh' | 'stale'): LogicalTarget['state'] => ({
      basis: 'measured',
      reading: { kind: 'on', on: true },
      source: channel,
      freshness:
        freshness === 'fresh'
          ? { state: 'fresh', at: iso(earlier), validUntil: iso(NOW + 60_000) }
          : { state: 'stale', at: iso(earlier), validUntil: iso(earlier + 60_000) },
    });
    const view = (target: LogicalTarget, clock: TargetClock) =>
      roomPilotView({
        room: 'living-room',
        roomName: 'Living room',
        minor: 46,
        targets: read({ ...page, clock, targets: [target] }),
        memory: EMPTY_ROOM_MEMORY,
        localNow: NOW,
        o: { locale: 'en', timeZone: 'Europe/Amsterdam' },
      });
    const reasons = [
      ['rule', w.why.routine, w.untimed.routine],
      ['goal', w.why.plan, w.untimed.plan],
      ['safety', w.why.safety, w.untimed.safety],
      ['manual', w.why.someone, w.untimed.someone],
    ] as const;
    for (const [reason, timed, untimed] of reasons) {
      const chosen: LogicalTarget = {
        ...lamp,
        state: on('fresh'),
        hold: null,
        decision: {
          request: `chosen-${reason}`,
          at: iso(earlier),
          requested: { action: 'power', value: true },
          reason,
          result: {
            kind: 'chosen',
            chosen: { action: 'power', value: true },
            channel,
            feedback: { status: 'confirmed', at: iso(earlier), reading: { kind: 'on', on: true } },
          },
        },
      };
      const unset = view(chosen, 'untrusted');
      const line = untimed.replace('{value}', w.value.on);
      expect(unset.lights[0]?.why, reason).toBe(line);
      expect(unset.activity.find((r) => r.key === `decision:chosen-${reason}`)?.detail, reason).toBe(line);
      expect(view(chosen, 'trusted').lights[0]?.why, reason).toBe(
        timed.replace('{value}', w.value.on).replace('{time}', '21:51'),
      );
    }
    // A current reading: Home can say it is current, not when it came.
    const quiet: LogicalTarget = { ...lamp, state: on('fresh'), hold: null, decision: null };
    expect(view(quiet, 'untrusted').lights[0]?.why).toBe(w.untimed.reported);
    expect(view(quiet, 'trusted').lights[0]?.why).toBe(w.why.reportedAt.replace('{time}', '21:51'));
    // An old reading: its last value, not its time.
    const old: LogicalTarget = { ...lamp, state: on('stale'), hold: null, decision: null };
    expect(view(old, 'untrusted').lights[0]?.detail).toBe(w.untimed.lastSeen.replace('{value}', w.lower.on));
    expect(view(old, 'trusted').lights[0]?.detail).toContain('21:51');
    // Even when a page offers Extend, it waits for Home's clock; a refusal for it says why.
    const held: LogicalTarget = {
      ...quiet,
      hold: {
        origin: 'another',
        scope: 'target',
        end: { kind: 'timer', at: iso(NOW + 25 * 60_000) },
        resume: true,
        extend: true,
      },
    };
    expect(view(held, 'untrusted').lights[0]).toMatchObject({ extend: false, resume: true });
    expect(view(held, 'trusted').lights[0]).toMatchObject({ extend: true, resume: true });
    expect(roomRefusalText('untrusted_clock', 'en')).toBe(w.notice.clockNothing);
  });

  it('says the day of what didn’t happen today: a quiet lamp’s last word can be days old and still hold', async () => {
    const w = homeRoomWords('en');
    const page = await livingRoomPage();
    const lamp = page.targets.find((t) => t.kind === 'light');
    if (!lamp?.channels.power) throw new Error('no light');
    const channel = lamp.channels.power;
    const asked = NOW - 2 * 86_400_000; // Thursday 10 December, 22:01 in Amsterdam
    const view = (decision: LogicalTarget['decision'], heard: number) =>
      roomPilotView({
        room: 'living-room',
        roomName: 'Living room',
        minor: 46,
        targets: read({
          ...page,
          clock: 'trusted',
          targets: [
            {
              ...lamp,
              state: {
                basis: 'measured',
                reading: { kind: 'on', on: true },
                source: channel,
                freshness: { state: 'fresh', at: iso(heard), validUntil: iso(NOW + 30_000) },
              },
              hold: null,
              decision,
            },
          ],
        }),
        memory: EMPTY_ROOM_MEMORY,
        localNow: NOW,
        o: { locale: 'en', timeZone: 'Europe/Amsterdam' },
      });
    expect(view(null, asked).lights[0]?.why).toMatch(/Thu.*10.*22:01/);
    expect(view(null, NOW - 10 * 60_000).lights[0]?.why).toBe(w.why.reportedAt.replace('{time}', '21:51'));

    // Asked on Thursday and confirmed today: the row stands under today, so what was asked needs its day.
    const late = view(
      {
        request: 'asked-thursday',
        at: iso(asked),
        requested: { action: 'power', value: true },
        reason: 'rule',
        result: {
          kind: 'chosen',
          chosen: { action: 'power', value: true },
          channel,
          feedback: { status: 'confirmed', at: iso(NOW - 60_000), reading: { kind: 'on', on: true } },
        },
      },
      NOW - 60_000,
    );
    expect(late.lights[0]?.why).toMatch(/Thu.*10.*22:01/);
    expect(late.days.map((d) => d.title)).toEqual([w.today]);
    expect(late.activity[0]).toMatchObject({
      time: '22:00',
      detail: expect.stringMatching(/Thu.*10.*22:01/),
    });
  });

  it('reads a light that never reports back as sent, not as a failure', async () => {
    const page = await livingRoomPage();
    const lamp = page.targets.find((t) => t.kind === 'light');
    if (!lamp?.channels.power) throw new Error('no light');
    const at = new Date(NOW - 60_000).toISOString();
    const sent: TargetsPage = {
      ...page,
      targets: [
        {
          ...lamp,
          decision: {
            request: 'req-no-feedback',
            at,
            requested: { action: 'power', value: true },
            reason: 'manual',
            result: {
              kind: 'chosen',
              chosen: { action: 'power', value: true },
              channel: lamp.channels.power,
              feedback: { status: 'no_feedback' },
            },
          },
        },
      ],
    };
    const view = roomPilotView({
      room: 'living-room',
      roomName: 'Living room',
      minor: 46,
      targets: read(sent),
      memory: EMPTY_ROOM_MEMORY,
      localNow: NOW,
      o: { locale: 'en', timeZone: 'Europe/Amsterdam' },
    });
    const row = view.activity.find((r) => r.key === 'decision:req-no-feedback');
    expect(row).toMatchObject({ detail: 'Sent. This light doesn’t report back.', tone: null, glyph: 'bulb' });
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

describe('conflicting confirmations and expired Good night presses', () => {
  it('never claims you switched a light On when your confirmed decision was Off', async () => {
    const page = await livingRoomPage();
    const lamp = page.targets.find((t) => t.kind === 'light');
    if (!lamp) throw new Error('no light');
    const modified: TargetsPage = {
      ...page,
      targets: [
        {
          ...lamp,
          state: {
            basis: 'measured',
            reading: { kind: 'on', on: true },
            source: lamp.channels.power ?? 'lamp.on',
            freshness: {
              state: 'fresh',
              at: new Date(NOW - 5_000).toISOString(),
              validUntil: new Date(NOW + 600_000).toISOString(),
            },
          },
          hold: {
            origin: 'yours',
            scope: 'target',
            end: { kind: 'timer', at: new Date(NOW + 600_000).toISOString() },
            resume: true,
            extend: true,
          },
          decision: {
            request: 'req-off',
            at: new Date(NOW - 60_000).toISOString(),
            requested: { action: 'power', value: false },
            reason: 'manual',
            result: {
              kind: 'chosen',
              chosen: { action: 'power', value: false },
              channel: lamp.channels.power ?? 'lamp.on',
              feedback: {
                status: 'confirmed',
                at: new Date(NOW - 55_000).toISOString(),
                reading: { kind: 'on', on: false },
              },
            },
          },
        },
      ],
    };
    const w = homeRoomWords('en');
    const view = roomPilotView({
      room: 'living-room',
      roomName: 'Living room',
      minor: 13,
      targets: { room: 'living-room', pages: [{ page: modified, receivedAt: NOW }] },
      memory: {
        ...EMPTY_ROOM_MEMORY,
        own: [
          {
            request: 'req-off',
            target: lamp.target,
            kind: 'set',
            intent: { action: 'power', value: false },
            at: new Date(NOW - 60_000).toISOString(),
            hold: modified.targets[0]?.hold ?? null,
            decision: modified.targets[0]?.decision ?? null,
          },
        ],
      },
      localNow: NOW,
      o: { locale: 'en', timeZone: 'Europe/Amsterdam' },
    });
    const wrong = w.why.yours.replace('{value}', w.value.on).split('{time}')[0] ?? 'You chose On';
    expect(view.lights[0]?.why).not.toContain(wrong);
  });

  it('lets a newer confirmed wall decision supersede an older pending Good night press and ignores an expired press', async () => {
    const page = await livingRoomPage();
    const lamp = page.targets.find((t) => t.kind === 'light');
    if (!lamp) throw new Error('no light');
    const w = homeRoomWords('en');
    const channel = lamp.channels.power ?? 'lamp.on';
    const withWall: TargetsPage = {
      ...page,
      targets: [
        {
          ...lamp,
          state: {
            basis: 'measured',
            reading: { kind: 'on', on: true },
            source: channel,
            freshness: {
              state: 'fresh',
              at: new Date(NOW - 5_000).toISOString(),
              validUntil: new Date(NOW + 600_000).toISOString(),
            },
          },
          hold: {
            origin: 'wall',
            scope: 'target',
            end: { kind: 'timer', at: new Date(NOW + 600_000).toISOString() },
            resume: true,
            extend: true,
          },
          decision: {
            request: 'req-wall-new',
            at: new Date(NOW - 10_000).toISOString(),
            requested: { action: 'power', value: true },
            reason: 'wall',
            result: {
              kind: 'chosen',
              chosen: { action: 'power', value: true },
              channel,
              feedback: {
                status: 'confirmed',
                at: new Date(NOW - 10_000).toISOString(),
                reading: { kind: 'on', on: true },
              },
            },
          },
        },
      ],
    };
    const superseded = roomPilotView({
      room: 'living-room',
      roomName: 'Living room',
      minor: 13,
      targets: { room: 'living-room', pages: [{ page: withWall, receivedAt: NOW }] },
      memory: {
        ...EMPTY_ROOM_MEMORY,
        press: {
          request: 'req-night',
          at: new Date(NOW - 120_000).toISOString(),
          output: {
            where: { room: 'living-room' },
            at: new Date(NOW - 120_000).toISOString(),
            switched: 1,
            alreadyOff: 0,
            failed: [],
            report: { batch: 'b1', request: 'req-night', expires: new Date(NOW + 300_000).toISOString() },
          },
          reads: [
            {
              at: new Date(NOW - 115_000).toISOString(),
              results: [
                {
                  target: lamp.target,
                  device: lamp.device,
                  value: channel,
                  status: 'pending',
                  command: 'cmd-old',
                },
              ],
            },
          ],
        },
      },
      localNow: NOW,
      o: { locale: 'en', timeZone: 'Europe/Amsterdam' },
    });
    expect(superseded.lights[0]?.why).not.toBe(w.why.nightWaiting);
    expect(superseded.lights[0]?.set).not.toBeNull();

    const expiredPress = roomPilotView({
      room: 'living-room',
      roomName: 'Living room',
      minor: 13,
      targets: { room: 'living-room', pages: [{ page: { ...page, targets: [lamp] }, receivedAt: NOW }] },
      memory: {
        ...EMPTY_ROOM_MEMORY,
        press: {
          request: 'req-night-exp',
          at: new Date(NOW - 900_000).toISOString(),
          output: {
            where: { room: 'living-room' },
            at: new Date(NOW - 900_000).toISOString(),
            switched: 1,
            alreadyOff: 0,
            failed: [],
            report: { batch: 'b2', request: 'req-night-exp', expires: new Date(NOW - 1_000).toISOString() },
          },
          reads: [
            {
              at: new Date(NOW - 895_000).toISOString(),
              results: [
                {
                  target: lamp.target,
                  device: lamp.device,
                  value: channel,
                  status: 'pending',
                  command: 'cmd-exp',
                },
              ],
            },
          ],
        },
      },
      localNow: NOW,
      o: { locale: 'en', timeZone: 'Europe/Amsterdam' },
    });
    expect(expiredPress.lights[0]?.why).not.toBe(w.why.nightWaiting);
  });
});

describe('a light Home can set without knowing what it reads (2.46)', () => {
  const w = homeRoomWords('en');
  const o = { locale: 'en', timeZone: 'Europe/Amsterdam' };
  // The lamp last reported On 40 minutes ago (21:21 in Amsterdam) and has been quiet since.
  const lastHeard = NOW - 40 * 60_000;

  it('requires confirmation in the Ask me rehearsal even without a previous choice', async () => {
    const fake = createFakeHomeApp({ as: 'member', room: 'quiet', now: () => new Date(NOW) });
    const api = homeAppApi(() => fake.connection.session());
    const page = (await api.call('targets', { room: 'living-room' } as never)) as TargetsPage;
    const desk = page.targets.find((t) => t.capabilities.some((cap) => cap.permission === 'ask'));
    if (!desk) throw new Error('Missing Ask me lamp');
    expect(desk.hold).toBeNull();
    const answer = await api.call('targets.review', {
      target: desk.target,
      revision: desk.revision,
      request: 'quietDeskAskFirst',
      choice: { kind: 'set', intent: { action: 'power', value: true } },
    });
    expect(answer).toMatchObject({ status: 'review', current: null, confirm: true });
  });

  async function room(
    change: (lamp: LogicalTarget) => LogicalTarget,
    { minor = 46, localNow = NOW, clock = 'trusted' as TargetClock, memory = EMPTY_ROOM_MEMORY } = {},
  ): Promise<RoomPilotInput> {
    const page = await livingRoomPage();
    const lamp = page.targets.find((t) => t.kind === 'light');
    if (!lamp) throw new Error('no light');
    return {
      room: 'living-room',
      roomName: 'Living room',
      minor,
      targets: {
        room: 'living-room',
        pages: [{ page: { ...page, clock, targets: [change(lamp)] }, receivedAt: NOW }],
      },
      memory,
      localNow,
      o,
    };
  }

  /** Home's mark on a quiet lamp: its last reading has gone old, and Home can still send it an absolute On or Off. */
  const quiet = (lamp: LogicalTarget, over: Partial<LogicalTarget> = {}): LogicalTarget => ({
    ...lamp,
    state: {
      basis: 'measured',
      reading: { kind: 'on', on: true },
      source: lamp.channels.power ?? lamp.device,
      freshness: { state: 'stale', at: iso(lastHeard), validUntil: iso(lastHeard + 30_000) },
    },
    capabilities: lamp.capabilities.map((c) => ({ ...c, permission: 'allowed' as const })),
    unavailable: null,
    hold: null,
    decision: null,
    manualWithoutState: true,
    ...over,
  });
  const lightOf = (input: RoomPilotInput) => {
    const light = roomPilotView(input).lights[0];
    if (!light) throw new Error('no light');
    return light;
  };
  const both = [
    { on: true, label: w.act.turnOn },
    { on: false, label: w.act.turnOff },
  ];

  it('offers Turn on and Turn off apart, never a switch, and still reads Unknown with its last reading', async () => {
    const input = await room((lamp) => quiet(lamp));
    const view = roomPilotView(input);
    const light = lightOf(input);
    expect(light).toMatchObject({ power: 'unknown', value: w.value.unknown, set: null, turn: both });
    expect(light.detail).toBe(w.detail.lastSeen.replace('{time}', '21:21').replace('{value}', w.lower.on));
    expect(view.focus?.target).toBe(light.target);
    // Neither choice comes from the old reading: without saying which, nothing is asked.
    expect(roomChoiceRequest(light, 'set', 'switch-0001')).toBeNull();
    for (const on of [true, false]) {
      const request = roomChoiceRequest(light, 'set', `turn-000${on ? 1 : 2}`, on);
      expect(request?.choice).toEqual({ kind: 'set', intent: { action: 'power', value: on } });
      if (!request) throw new Error('no request');
      expect(roomChoiceFits(input, request)).toBe(true);
      // Its review is the same as for a light with a reading: Home's ends, and the light as Unknown.
      const words = roomReviewView(
        input,
        {
          status: 'review',
          review: 'review-0001',
          request,
          expires: iso(NOW + 120_000),
          current: null,
          proposed: { kind: 'timer', at: iso(NOW + 30 * 60_000) },
          confirm: false,
        },
        'set',
      );
      expect(words?.title).toBe(`${on ? w.act.turnOn : w.act.turnOff} · ${light.name}`);
      expect(words?.sub).toContain(w.value.unknown);
      expect(words?.confirm).toBe(on ? w.act.turnOn : w.act.turnOff);
    }
    // Good night still waits for a reading: a group press never guesses.
    expect(roomNightPreview(input).canStart).toBe(false);
  });

  it('offers the same to a light that never reports back, and says Home has no reading', async () => {
    const input = await room((lamp) => quiet(lamp, { state: { basis: 'unknown', why: 'missing' } }));
    expect(lightOf(input)).toMatchObject({
      value: w.value.unknown,
      detail: w.detail.noReading,
      why: w.why.noReading,
      set: null,
      turn: both,
    });
  });

  it('offers nothing without Home’s mark, to an older app, once the read expired or when the light may not be set', async () => {
    // A reading current when Home sent the page that went old on this device: no mark, so only Check again.
    const aged = await room(
      (lamp) => ({
        ...lamp,
        state: {
          basis: 'measured',
          reading: { kind: 'on', on: true },
          source: lamp.channels.power ?? lamp.device,
          freshness: { state: 'fresh', at: iso(NOW - 25_000), validUntil: iso(NOW + 5_000) },
        },
        hold: null,
        decision: null,
      }),
      { localNow: NOW + 10_000 },
    );
    expect(roomPilotView(aged).current).toBe(true);
    expect(lightOf(aged)).toMatchObject({ power: 'unknown', set: null, turn: [], check: true });

    const older = await room((lamp) => quiet(lamp), { minor: 45 });
    expect(lightOf(older)).toMatchObject({ set: null, turn: [] });
    const asked = roomChoiceRequest({ ...lightOf(older), turn: both }, 'set', 'turn-0003', true);
    if (!asked) throw new Error('no request');
    expect(roomChoiceFits(older, asked)).toBe(false);

    const expired = await room((lamp) => quiet(lamp), { localNow: NOW + 60_000 });
    expect(roomPilotView(expired).current).toBe(false);
    expect(lightOf(expired).turn).toEqual([]);

    const off = await room((lamp) => ({
      ...quiet(lamp),
      capabilities: lamp.capabilities.map((c) => ({ ...c, permission: 'off' as const })),
    }));
    expect(lightOf(off).turn).toEqual([]);
  });

  it('asks Home’s review for a light whose every change must be confirmed, with nobody else’s choice in the way', async () => {
    const input = await room((lamp) => ({
      ...quiet(lamp),
      capabilities: lamp.capabilities.map((c) => ({ ...c, permission: 'ask' as const })),
    }));
    const light = lightOf(input);
    expect(light.turn).toEqual(both);
    const request = roomChoiceRequest(light, 'set', 'turn-0004', false);
    if (!request) throw new Error('no request');
    // The review, not the tap, is what the person confirms; the page always shows it before anything is sent.
    expect(roomChoiceFits(input, request)).toBe(true);
  });

  it('keeps Resume and Extend to what Home allows, and offers nothing while its own request waits', async () => {
    const end = iso(NOW + 20 * 60_000);
    const held = (lamp: LogicalTarget) =>
      quiet(lamp, {
        hold: {
          origin: 'another',
          scope: 'target',
          end: { kind: 'timer', at: end },
          resume: true,
          extend: true,
        },
      });
    const trusted = lightOf(await room(held));
    expect(trusted).toMatchObject({ turn: both, resume: true, extend: true });
    expect(trusted.end).toBe(w.end.resume.replace('{time}', '22:21'));
    expect(lightOf(await room(held, { clock: 'untrusted' }))).toMatchObject({
      turn: both,
      resume: true,
      extend: false,
    });

    // The person's Turn on was accepted and waits for the lamp: nothing more until Home has its answer.
    const request = 'turn-0005';
    const waiting = lightOf(
      await room(
        (lamp) =>
          quiet(lamp, {
            decision: {
              request,
              at: iso(NOW - 2_000),
              requested: { action: 'power', value: true },
              reason: 'manual',
              result: {
                kind: 'chosen',
                chosen: { action: 'power', value: true },
                channel: lamp.channels.power ?? lamp.device,
                feedback: { status: 'pending' },
              },
            },
          }),
        {
          memory: {
            ...EMPTY_ROOM_MEMORY,
            own: [
              {
                request,
                target: 'ht_g4nxa73wsyfkcazv',
                kind: 'set',
                intent: { action: 'power', value: true },
                at: iso(NOW - 2_000),
                hold: null,
                decision: null,
              },
            ],
          },
        },
      ),
    );
    expect(waiting).toMatchObject({
      power: 'unknown',
      set: null,
      turn: [],
      check: true,
      why: w.why.youAskedOn,
    });
  });
});
