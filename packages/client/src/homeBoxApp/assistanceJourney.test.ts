/**
 * The optional help journey against the made-up Home, story by story (docs/design-handoff/home-assistance/NOTES.md):
 * consent is shown before anything is used and never assumed; declining a suggestion keeps the permission and stopping
 * clears it; an edit starts a separate manual review; either save leaves the routine off and only a separate,
 * confirmed step turns it on, never while paused, after a restore or beside another routine; a lost answer is read,
 * never resent; reviews expire; access ending clears everything; a lost connection stops writes until a fresh read.
 */
import { describe, expect, it } from 'vitest';
import {
  type AssistanceCommand,
  type AssistanceJourney,
  type AssistanceStart,
  createAssistanceJourney,
} from './assistanceJourney';
import { createFakeAssistance, type FakeAssistanceScenario } from './fakeAssistance';

const START = Date.parse('2026-12-12T19:45:00.000Z');

/** A clock the test moves, with the journey's expiry timers on it. */
function testClock() {
  let t = START;
  const pending = new Set<{ at: number; run: () => void }>();
  return {
    now: () => t,
    timers: {
      set(run: () => void, ms: number) {
        const handle = { at: t + ms, run };
        pending.add(handle);
        return handle;
      },
      clear(handle: unknown) {
        pending.delete(handle as { at: number; run: () => void });
      },
    },
    advance(ms: number) {
      t += ms;
      for (const h of [...pending])
        if (h.at <= t) {
          pending.delete(h);
          h.run();
        }
    },
  };
}

async function setup(
  scenario: FakeAssistanceScenario,
  o: { role?: 'owner' | 'admin' | 'member'; start?: AssistanceStart } = {},
) {
  const clock = testClock();
  const role = o.role ?? 'owner';
  const fake = createFakeAssistance({ scenario, role, now: clock.now });
  const journey = createAssistanceJourney({
    source: fake,
    role,
    start: o.start ?? 'help',
    now: clock.now,
    timers: clock.timers,
  });
  await journey.run({ kind: 'open' });
  const run = (command: AssistanceCommand) => journey.run(command);
  const screen = () => journey.state().screen;
  return { fake, journey, clock, run, screen, writes: () => fake.writes.map((x) => x.call) };
}

const kind = (j: AssistanceJourney) => j.state().screen.kind;

/** Resolves once nothing is on its way and the screen isn't loading: a reconnect's read has its answer. */
const settled = (j: AssistanceJourney) =>
  new Promise<void>((resolve) => {
    let stop = () => {};
    const check = () => {
      if (j.state().busy !== null || j.state().screen.kind === 'loading') return;
      stop();
      resolve();
    };
    stop = j.subscribe(check);
    check();
  });

/** A page opened while the connection is away. */
async function openedOffline(scenario: FakeAssistanceScenario, start: AssistanceStart) {
  const clock = testClock();
  const fake = createFakeAssistance({ scenario, role: 'owner', now: clock.now });
  const journey = createAssistanceJourney({
    source: fake,
    role: 'owner',
    start,
    online: false,
    now: clock.now,
    timers: clock.timers,
  });
  await journey.run({ kind: 'open' });
  return { fake, journey };
}

describe('permission', () => {
  it('shows what Home would use first, and No thanks gives nothing', async () => {
    const { fake, screen, run, writes } = await setup('ready');
    const s = screen();
    expect(s.kind).toBe('permission');
    expect(s.kind === 'permission' && s.light.name).toBe('Reading lamp');
    expect(writes()).toEqual([]);
    await run({ kind: 'noThanks' });
    expect(screen()).toEqual({ kind: 'notice', notice: 'noThanks' });
    expect(writes()).toEqual([]);
    expect(fake.granted).toBe(false);
  });

  it('a new permission starts with no earlier choices', async () => {
    const { journey, run, screen, writes, fake } = await setup('ready');
    await run({ kind: 'allow' });
    expect(writes()).toEqual(['allow']);
    expect(fake.granted).toBe(true);
    const s = screen();
    expect(s.kind).toBe('report');
    expect(s.kind === 'report' && s.report.decision).toBeNull();
    expect(s.kind === 'report' && s.report.proposal).toBeNull();
    expect(journey.state().grant?.light.name).toBe('Reading lamp');
  });

  it('the preview expires after 30 seconds: Allow sends nothing, Check again reads a fresh one', async () => {
    const { clock, run, screen, writes, journey } = await setup('ready');
    const before = screen();
    clock.advance(30_000);
    expect(screen()).toMatchObject({ kind: 'permission', expired: true });
    expect(journey.state().said).toBe('expired');
    await run({ kind: 'allow' });
    expect(writes()).toEqual([]);
    await run({ kind: 'check' });
    const after = screen();
    expect(after).toMatchObject({ kind: 'permission', expired: false });
    expect(after.kind === 'permission' && before.kind === 'permission' && after.revision).not.toBe(
      before.kind === 'permission' && before.revision,
    );
  });

  it('two quick presses send one permission', async () => {
    const { run, writes } = await setup('ready');
    await Promise.all([run({ kind: 'allow' }), run({ kind: 'allow' })]);
    expect(writes()).toEqual(['allow']);
  });
});

describe('the report', () => {
  it('keeps a private reason unknown and shows a manual hold as it was', async () => {
    const priv = await setup('private');
    expect(priv.screen()).toMatchObject({ kind: 'report', report: { decision: null } });
    const held = await setup('held');
    const s = held.screen();
    expect(s.kind === 'report' && s.report.decision?.hold).toBe('backed_off');
  });

  it('a reply on its way shows as waiting until Check again finds it', async () => {
    const { run, screen } = await setup('waiting');
    let s = screen();
    expect(s.kind === 'report' && s.report.decision?.outcome).toBe('sent');
    expect(s.kind === 'report' && s.report.conflict).toBe('another_routine');
    await run({ kind: 'check' });
    s = screen();
    expect(s.kind === 'report' && s.report.decision?.outcome).toBe('confirmed');
  });

  it('a member gets the explanation, never a suggestion or a routine', async () => {
    const { run, screen, writes, journey } = await setup('proposal', { role: 'member' });
    expect(kind(journey)).toBe('report');
    await run({ kind: 'save' });
    await run({ kind: 'manual' });
    await run({ kind: 'edit' });
    expect(screen().kind).toBe('report');
    expect(writes()).toEqual([]);
    const manual = await setup('ready', { role: 'member', start: 'manual' });
    expect(manual.screen().kind).toBe('permission');
  });

  it('no suggestion while choices conflict or another routine controls the light', async () => {
    const mixed = await setup('inconsistent');
    expect(mixed.screen()).toMatchObject({ kind: 'report', report: { conflict: 'inconsistent_choices' } });
    const other = await setup('conflict');
    expect(other.screen()).toMatchObject({ kind: 'report', report: { conflict: 'another_routine' } });
  });
});

describe('the suggestion', () => {
  it('Decline cancels only the suggestion: permission stays', async () => {
    const { run, screen, fake, writes } = await setup('proposal');
    expect(screen().kind).toBe('proposal');
    await run({ kind: 'decline' });
    expect(screen()).toEqual({ kind: 'notice', notice: 'declined' });
    expect(writes()).toEqual(['review']);
    expect(fake.writes[0]?.input).toMatchObject({ action: 'cancel' });
    expect(fake.granted).toBe(true);
  });

  it('Save turned off saves it off once and ends the permission', async () => {
    const { run, screen, fake, journey } = await setup('proposal');
    await run({ kind: 'save' });
    expect(screen().kind).toBe('saved');
    expect(journey.state().routine).toMatchObject({ enabled: false, plan: { at: '21:00' } });
    expect(journey.state().grant).toBeNull();
    expect(fake.granted).toBe(false);
    expect(fake.routineList).toHaveLength(1);
    expect(fake.writes.map((x) => x.input)).toEqual([expect.objectContaining({ action: 'accept' })]);
  });

  it('Edit cancels the review and starts a separate manual review that keeps the permission', async () => {
    const { run, screen, fake, journey } = await setup('proposal');
    await run({ kind: 'edit' });
    const form = screen();
    expect(form).toMatchObject({ kind: 'form', draft: { at: '21:00', days: 'every', on: false } });
    expect(fake.writes[0]?.input).toMatchObject({ action: 'cancel' });
    await run({ kind: 'submit', plan: { at: '21:30', days: 'every', on: false } });
    expect(screen()).toMatchObject({ kind: 'manualReview', draft: { at: '21:30' }, conflict: null });
    await run({ kind: 'save' });
    expect(screen().kind).toBe('saved');
    expect(journey.state().routine).toMatchObject({ enabled: false, plan: { at: '21:30' } });
    // The manual save leaves help as the person set it; the suggestion's review was never accepted.
    expect(fake.granted).toBe(true);
    expect(journey.state().grant).not.toBeNull();
    expect(
      fake.writes.some((x) => x.call === 'review' && (x.input as { action: string }).action === 'accept'),
    ).toBe(false);
    // Stopping help afterwards leaves the edited routine as it was.
    await run({ kind: 'withdraw' });
    expect(screen()).toEqual({ kind: 'notice', notice: 'ended' });
    expect(fake.routineList).toEqual([
      expect.objectContaining({ plan: { at: '21:30', days: 'every', on: false } }),
    ]);
  });

  it('an expired review sends nothing: Save is gone and Decline leaves quietly', async () => {
    const { clock, run, screen, writes } = await setup('proposal');
    clock.advance(30_000);
    expect(screen()).toMatchObject({ kind: 'proposal', expired: 'expired' });
    await run({ kind: 'save' });
    await run({ kind: 'edit' });
    expect(writes()).toEqual([]);
    await run({ kind: 'decline' });
    expect(screen()).toEqual({ kind: 'notice', notice: 'declined' });
    expect(writes()).toEqual([]);
  });

  it('something changed: no save, and Check again shows the other routine', async () => {
    const { run, screen, journey } = await setup('changed');
    await run({ kind: 'save' });
    expect(screen()).toMatchObject({ kind: 'proposal', expired: 'changed' });
    expect(journey.state().said).toBe('changed');
    expect(journey.state().routine).toBeNull();
    await run({ kind: 'check' });
    expect(screen()).toMatchObject({
      kind: 'report',
      report: { conflict: 'another_routine', proposal: null },
    });
  });

  it('a review Home timed out asks for a fresh one', async () => {
    const { run, screen } = await setup('timeout');
    await run({ kind: 'save' });
    expect(screen()).toMatchObject({ kind: 'proposal', expired: 'changed' });
    await run({ kind: 'check' });
    expect(screen()).toMatchObject({ kind: 'proposal', expired: null });
  });

  it('an expired permission can’t save', async () => {
    const { run, screen, fake } = await setup('expiredGrant');
    await run({ kind: 'save' });
    expect(screen()).toEqual({ kind: 'notice', notice: 'ended' });
    expect(fake.routineList).toEqual([]);
  });

  it('a lost save is read from the routine list, never sent again', async () => {
    const { run, screen, journey, writes } = await setup('lost');
    await run({ kind: 'save' });
    expect(screen()).toEqual({ kind: 'notice', notice: 'saveUnknown' });
    expect(journey.state().grant).toBeNull();
    await run({ kind: 'save' });
    await run({ kind: 'readRules' });
    expect(screen().kind).toBe('saved');
    expect(journey.state().routine).toMatchObject({ enabled: false });
    expect(writes()).toEqual(['review']);
  });

  it('access ending at the save clears everything at once', async () => {
    const { run, journey, fake } = await setup('refused');
    await run({ kind: 'save' });
    const s = journey.state();
    expect(s.screen.kind).toBe('locked');
    expect([s.grant, s.light, s.routine, s.ask]).toEqual([null, null, null, null]);
    const calls = fake.calls.length;
    await run({ kind: 'open' });
    await run({ kind: 'check' });
    expect(fake.calls.length).toBe(calls);
  });
});

describe('stopping help', () => {
  it('clears the report and keeps saved routines', async () => {
    const { run, screen, fake } = await setup('empty');
    await run({ kind: 'withdraw' });
    expect(screen()).toEqual({ kind: 'notice', notice: 'ended' });
    expect(fake.granted).toBe(false);
  });

  it('a missing answer hides the report at once and reads the status before saying help stopped', async () => {
    const { journey, run, screen } = await setup('late');
    const going = run({ kind: 'withdraw' });
    expect(journey.state().grant).toBeNull();
    await going;
    expect(screen()).toEqual({ kind: 'notice', notice: 'waiting' });
    await run({ kind: 'readStatus' });
    expect(screen()).toEqual({ kind: 'notice', notice: 'ended' });
  });
});

describe('the saved routine', () => {
  it('turns on and off only through its own confirmation', async () => {
    const { run, journey, writes } = await setup('saved', { start: 'routine' });
    expect(kind(journey)).toBe('saved');
    await run({ kind: 'confirm' });
    expect(writes()).toEqual([]);
    await run({ kind: 'ask', ask: 'enable' });
    expect(journey.state().ask).toBe('enable');
    await run({ kind: 'close' });
    expect(journey.state().ask).toBeNull();
    expect(writes()).toEqual([]);
    await run({ kind: 'ask', ask: 'enable' });
    await run({ kind: 'confirm' });
    expect(journey.state().routine?.enabled).toBe(true);
    expect(journey.state().ask).toBeNull();
    // A routine that is on isn't removed: it is turned off first.
    await run({ kind: 'ask', ask: 'remove' });
    expect(journey.state().ask).toBeNull();
    await run({ kind: 'ask', ask: 'disable' });
    await run({ kind: 'confirm' });
    expect(journey.state().routine?.enabled).toBe(false);
    await run({ kind: 'ask', ask: 'remove' });
    await run({ kind: 'confirm' });
    expect(journey.state().screen).toEqual({ kind: 'notice', notice: 'removed' });
    expect(writes()).toEqual(['setRoutine', 'setRoutine', 'removeRoutine']);
  });

  it('never turns on while the owner paused control, after a restore or beside another routine', async () => {
    for (const story of ['paused', 'restore', 'competing'] as const) {
      const { run, journey, writes } = await setup(story, { start: 'routine' });
      expect(kind(journey)).toBe('saved');
      expect(journey.state().blocked).not.toBeNull();
      await run({ kind: 'ask', ask: 'enable' });
      await run({ kind: 'confirm' });
      expect(writes()).toEqual([]);
      expect(journey.state().routine?.enabled).toBe(false);
    }
  });

  it('after a restore nothing new starts, even with permission asked for again', async () => {
    const { screen, run, writes } = await setup('restore');
    expect(screen().kind).toBe('paused');
    await run({ kind: 'allow' });
    await run({ kind: 'manual' });
    expect(writes()).toEqual([]);
  });

  it('a lost switch reads the list without sending it again', async () => {
    const { run, journey, writes } = await setup('unknown', { start: 'routine' });
    await run({ kind: 'ask', ask: 'enable' });
    await run({ kind: 'confirm' });
    expect(journey.state().screen).toEqual({ kind: 'notice', notice: 'ruleUnknown' });
    await run({ kind: 'readRules' });
    expect(kind(journey)).toBe('saved');
    expect(journey.state().routine?.enabled).toBe(false);
    expect(writes()).toEqual(['setRoutine']);
  });

  it('access ending at the confirmation clears the dialog and the routine', async () => {
    const { run, journey } = await setup('revoking', { start: 'routine' });
    await run({ kind: 'ask', ask: 'enable' });
    await run({ kind: 'confirm' });
    expect(journey.state()).toMatchObject({ screen: { kind: 'locked' }, ask: null, routine: null });
  });
});

describe('making a routine by hand', () => {
  it('needs no permission, rejects an impossible time and leaves the routine off', async () => {
    const { run, screen, journey, fake } = await setup('ready', { start: 'manual' });
    expect(screen()).toMatchObject({ kind: 'form', draft: { at: '20:00' } });
    await run({ kind: 'submit', plan: { at: '25:00', days: 'every', on: false } });
    expect(screen()).toMatchObject({ kind: 'form', invalid: true });
    expect(fake.calls).not.toContain('preview');
    await run({ kind: 'submit', plan: { at: '07:15', days: 'weekdays', on: true } });
    await run({ kind: 'save' });
    expect(journey.state().routine).toMatchObject({
      enabled: false,
      plan: { at: '07:15', days: 'weekdays', on: true },
    });
    expect(fake.granted).toBe(false);
  });

  it('a manual preview expires too, and Check again previews afresh', async () => {
    const { run, screen, clock, writes } = await setup('ready', { start: 'manual' });
    await run({ kind: 'submit', plan: { at: '21:30', days: 'every', on: false } });
    clock.advance(30_000);
    expect(screen()).toMatchObject({ kind: 'manualReview', expired: 'expired' });
    await run({ kind: 'save' });
    expect(writes()).toEqual([]);
    await run({ kind: 'check' });
    expect(screen()).toMatchObject({ kind: 'manualReview', expired: null });
  });

  it('Cancel on the form leaves for Routines without sending anything', async () => {
    const { run, screen, writes } = await setup('ready', { start: 'manual' });
    await run({ kind: 'abandon' });
    expect(screen()).toEqual({ kind: 'left' });
    expect(writes()).toEqual([]);
  });
});

describe('reads, the session and stale answers', () => {
  it('says whether Home can’t be reached or didn’t reply, and Try again only reads', async () => {
    const offline = await setup('offline');
    expect(offline.screen()).toEqual({ kind: 'error', offline: true });
    await offline.run({ kind: 'open' });
    expect(offline.screen().kind).toBe('permission');
    const error = await setup('error');
    expect(error.screen()).toEqual({ kind: 'error', offline: false });
    expect(error.writes()).toEqual([]);
  });

  it('shows no help without a suitable light, away from the home network, or for a report it can’t read', async () => {
    expect((await setup('unverified')).screen().kind).toBe('unverified');
    expect((await setup('remote')).screen().kind).toBe('unavailable');
    expect((await setup('unsupported')).screen().kind).toBe('unavailable');
    expect((await setup('invalid')).screen().kind).toBe('unavailable');
  });

  it('a lost connection stops writes; back again, the status is read first', async () => {
    const { journey, run, fake, writes } = await setup('ready');
    journey.session({ online: false, ended: false });
    await run({ kind: 'allow' });
    expect(writes()).toEqual([]);
    const reads = fake.calls.filter((c) => c === 'status').length;
    journey.session({ online: true, ended: false });
    await settled(journey);
    expect(fake.calls.filter((c) => c === 'status').length).toBe(reads + 1);
    expect(kind(journey)).toBe('permission');
  });

  it('a page opened while away opens as itself when the connection is back, never as the help page', async () => {
    const pages: [FakeAssistanceScenario, AssistanceStart, string][] = [
      ['ready', 'entry', 'entry'],
      ['proposal', 'entry', 'entry'],
      ['saved', 'routine', 'saved'],
      ['ready', 'manual', 'form'],
      // The ordinary case stays as it was.
      ['ready', 'help', 'permission'],
    ];
    for (const [scenario, start, shown] of pages) {
      const { journey, fake } = await openedOffline(scenario, start);
      expect(journey.state().screen).toEqual({ kind: 'error', offline: true });
      expect(fake.calls).toEqual([]);
      journey.session({ online: true, ended: false });
      await settled(journey);
      expect([scenario, start, kind(journey)]).toEqual([scenario, start, shown]);
      expect(fake.writes).toEqual([]);
      // Routines' cards read the permission and the routine, never the private report or a review.
      if (start === 'entry') expect(fake.calls).toEqual(['status', 'routines']);
    }
  });

  it('Try again opens the page the person is on', async () => {
    for (const [start, shown] of [
      ['entry', 'entry'],
      ['manual', 'form'],
      ['help', 'permission'],
    ] as const) {
      const { screen, run, fake } = await setup('offline', { start });
      expect(screen()).toEqual({ kind: 'error', offline: true });
      await run({ kind: 'open' });
      expect([start, screen().kind]).toEqual([start, shown]);
      expect(fake.calls).not.toContain('report');
    }
  });

  it('back during a manual review, the form opens again with the same draft', async () => {
    const { journey, run, screen, writes } = await setup('ready', { start: 'manual' });
    await run({ kind: 'submit', plan: { at: '21:30', days: 'weekdays', on: false } });
    expect(screen().kind).toBe('manualReview');
    journey.session({ online: false, ended: false });
    journey.session({ online: true, ended: false });
    await settled(journey);
    expect(screen()).toMatchObject({ kind: 'form', draft: { at: '21:30', days: 'weekdays', on: false } });
    expect(writes()).toEqual([]);
  });

  it('access ending drops an answer still on its way', async () => {
    const { journey, run } = await setup('waiting');
    const going = run({ kind: 'check' });
    journey.session({ online: false, ended: true });
    await going;
    expect(journey.state()).toMatchObject({ screen: { kind: 'locked' }, grant: null });
  });

  it('leaving the page drops answers and timers', async () => {
    const { journey, run, clock } = await setup('proposal');
    const before = journey.state();
    const going = run({ kind: 'check' });
    journey.dispose();
    await going;
    clock.advance(60_000);
    expect(journey.state().screen).toEqual(before.screen);
  });

  it('opening Routines’ entry reads the permission and the routine without offering a decision', async () => {
    const { journey, fake } = await setup('saved', { start: 'entry' });
    expect(kind(journey)).toBe('entry');
    expect(journey.state().routine).not.toBeNull();
    expect(fake.calls).toEqual(['status', 'routines']);
  });
});
