/**
 * Incident alerts as their recipient sees them (Home API 2.30), with the contract's own examples: an older Home box is
 * never asked; a tap opens an alert by its ref and anything else where it always did; what an alert offers follows the
 * Home box and this device's clock; an answer goes only for the alert opened, on its own Home box; quiet hours and
 * presence inputs say plainly where they stand.
 */
import type { HomeCallName, OpenedAlert, PresenceInputsOutput } from '@whombat/home-api/v2';
import { TimeZone } from '@whombat/home-api/v2';
import {
  ALERT_REFS,
  INCIDENT_ALERT_ANSWERS,
  INCIDENT_ALERT_CALL_EXAMPLES,
  INES_QUIET,
  OPENED_CELLAR,
  PRESENCE_INPUT_REFS,
} from '@whombat/home-api/v2/examples';
import { describe, expect, it } from 'vitest';
import { HomeBoxV2Error } from '../homeBox/v2/whombat';
import type { HomeAppApi } from './api';
import {
  homeAlertOutcome,
  homeAlertReplyFor,
  homeAlertReplyLine,
  homeAlertReplyState,
  homeAlertsWords,
  homeAlertTapRef,
  homeAlertView,
  homeDeviceTimeZone,
  homeIncidentAlertsSpoken,
  homePresenceInputsRefusalText,
  homePresenceInputsSetInput,
  homePresenceInputsView,
  homeQuietFailedText,
  homeQuietInput,
  homeQuietLine,
  homeQuietProblem,
  homeQuietShown,
  resolveHomePushTap,
} from './incidentAlerts';
import { homePushRest } from './notify';

const V30 = { major: 2, minor: 30 };
const V29 = { major: 2, minor: 29 };
const EN = homeAlertsWords('en');
const NL = homeAlertsWords('nl');
const cellar = OPENED_CELLAR as unknown as OpenedAlert;
/** Ten minutes before the cellar alert's answers close, and two after. */
const BEFORE = new Date(Date.parse(cellar.expires) - 10 * 60_000);
const AFTER = new Date(Date.parse(cellar.expires) + 2 * 60_000);

/** A Home box that answers the calls a test gives, records every call, and fails the rest. */
function stub(answers: Partial<Record<HomeCallName, unknown | (() => unknown)>>) {
  const calls: { call: string; input: unknown }[] = [];
  const app: HomeAppApi = {
    call: (async (call: HomeCallName, input: unknown) => {
      calls.push({ call, input });
      if (!(call in answers)) throw new HomeBoxV2Error({ code: 'not_found' } as never);
      const a = answers[call];
      return typeof a === 'function' ? (a as () => unknown)() : a;
    }) as HomeAppApi['call'],
  };
  return { app, calls };
}

const lastRun = { rules: [{ rule: 'hr_cellarleakaaaaaa', lastRun: { at: BEFORE.toISOString() } }] };

describe('which Home boxes have alerts', () => {
  it('needs Home API 2.30', () => {
    expect(homeIncidentAlertsSpoken(V30)).toBe(true);
    expect(homeIncidentAlertsSpoken(V29)).toBe(false);
    expect(homeIncidentAlertsSpoken({ major: 3, minor: 30 })).toBe(false);
    expect(homeIncidentAlertsSpoken(null)).toBe(false);
  });

  it('opens only an automation’s push with a well-formed ref as an alert', () => {
    expect(homeAlertTapRef(V30, 'run', ALERT_REFS.cellarOpen)).toBe(ALERT_REFS.cellarOpen);
    expect(homeAlertTapRef(V29, 'run', ALERT_REFS.cellarOpen)).toBeNull();
    expect(homeAlertTapRef(V30, 'backup', ALERT_REFS.cellarOpen)).toBeNull();
    expect(homeAlertTapRef(V30, 'run', 'short')).toBeNull();
    expect(homeAlertTapRef(V30, 'run', null)).toBeNull();
  });
});

describe('a tapped notification', () => {
  it('opens the alert the Home box has for this person here, once', async () => {
    const opened = INCIDENT_ALERT_CALL_EXAMPLES['notify.alert.open'].output;
    const { app, calls } = stub({ 'notify.alert.open': opened });
    const out = await resolveHomePushTap(app, { kind: 'run', ref: ALERT_REFS.cellarOpen }, V30);
    expect(out.place).toEqual({ to: 'alert', ref: ALERT_REFS.cellarOpen });
    expect(out.opened).toEqual(opened);
    expect(calls).toEqual([{ call: 'notify.alert.open', input: { ref: ALERT_REFS.cellarOpen } }]);
    expect(homePushRest(out.place)).toBe(`/alerts/${ALERT_REFS.cellarOpen}`);
  });

  it('opens a ref the Home box doesn’t know here where an automation’s message always did', async () => {
    const { app } = stub({ 'notify.alert.open': INCIDENT_ALERT_ANSWERS.unknown, rules: lastRun });
    const out = await resolveHomePushTap(app, { kind: 'run', ref: ALERT_REFS.cellarOpen }, V30, () =>
      BEFORE.getTime(),
    );
    expect(out).toEqual({ place: { to: 'rule', rule: 'hr_cellarleakaaaaaa' }, opened: null });
  });

  it('never asks an older Home box, nor for a box’s own notices', async () => {
    const older = stub({ rules: lastRun });
    await resolveHomePushTap(older.app, { kind: 'run', ref: ALERT_REFS.cellarOpen }, V29);
    expect(older.calls.map((c) => c.call)).toEqual(['rules']);
    const box = stub({});
    expect(
      (await resolveHomePushTap(box.app, { kind: 'backup', ref: ALERT_REFS.cellarOpen }, V30)).place,
    ).toEqual({ to: 'settings' });
    expect(box.calls).toEqual([]);
  });

  it('keeps an alert it couldn’t open yet: no answer came, so its page asks again', async () => {
    const { app } = stub({
      'notify.alert.open': () => {
        throw new HomeBoxV2Error({ code: 'unreachable', since: BEFORE.toISOString() });
      },
    });
    const out = await resolveHomePushTap(app, { kind: 'run', ref: ALERT_REFS.cellarOpen }, V30);
    expect(out).toEqual({ place: { to: 'alert', ref: ALERT_REFS.cellarOpen }, opened: null });
  });
});

describe('a tap on the alarm’s or a detector’s message', () => {
  const V59 = { major: 2, minor: 59 };
  const opened = INCIDENT_ALERT_CALL_EXAMPLES['notify.alert.open'].output;
  const tap = { kind: 'security', ref: ALERT_REFS.cellarOpen };
  const about = (x: string | undefined) => ({
    ...opened,
    alert: { ...opened.alert, ...(x && { about: x }) },
  });

  it('opens the alarm, the detectors or the alert’s own page, as Home says whose it is', async () => {
    for (const [x, to] of [
      ['alarm', 'alarm'],
      ['safety', 'safety'],
      ['rule', 'alert'],
      [undefined, 'alert'],
    ] as const) {
      const { app, calls } = stub({ 'notify.alert.open': about(x) });
      expect((await resolveHomePushTap(app, tap, V59)).place.to).toBe(to);
      expect(calls.map((c) => c.call)).toEqual(['notify.alert.open']);
    }
  });

  it('opens Settings for the other security messages, and always on an older Home box', async () => {
    const { app } = stub({ 'notify.alert.open': INCIDENT_ALERT_ANSWERS.unknown });
    expect((await resolveHomePushTap(app, tap, V59)).place).toEqual({ to: 'settings' });
    const older = stub({});
    expect((await resolveHomePushTap(older.app, tap, { major: 2, minor: 58 })).place).toEqual({
      to: 'settings',
    });
    expect(older.calls).toEqual([]);
  });
});

describe('what an opened alert shows', () => {
  it('offers acknowledge first, in the page’s language, and the rule’s own answers until it closes', () => {
    const view = homeAlertView(cellar, { now: BEFORE });
    expect(view).toMatchObject({ status: 'open', urgent: true, title: cellar.title, says: cellar.says });
    expect(view.answers).toEqual([
      { id: 'acknowledge', label: EN.alert.acknowledge },
      { id: 'close_valve', label: 'Close the valve' },
    ]);
    expect(view.closesInMs).toBe(10 * 60_000);
    expect(view.closes).not.toBeNull();
    expect(homeAlertView(cellar, { now: BEFORE, locale: 'nl' }).answers[0]?.label).toBe(NL.alert.acknowledge);
    expect(NL.alert.acknowledge).not.toBe(EN.alert.acknowledge);
  });

  it('takes the answers away once it closes by this device’s clock, even before the Home box says so', () => {
    const view = homeAlertView(cellar, { now: AFTER });
    expect(view).toMatchObject({ status: 'expired', answers: [], closesInMs: null });
    expect(view.closes).not.toBeNull();
  });

  it('offers nothing on a superseded, answered or resolved alert', () => {
    const late = INCIDENT_ALERT_ANSWERS.late.alert as unknown as OpenedAlert;
    expect(homeAlertView(late, { now: BEFORE })).toMatchObject({
      status: 'updated',
      answers: [],
      closes: null,
    });
    const answered = { ...cellar, actions: [], answered: true };
    expect(homeAlertView(answered, { now: BEFORE })).toMatchObject({ status: 'answered', answers: [] });
    const resolved = { ...cellar, actions: [], state: 'resolved' as const, urgency: 'normal' as const };
    expect(homeAlertView(resolved, { now: BEFORE })).toMatchObject({
      status: 'resolved',
      urgent: false,
      answers: [],
      closes: null,
    });
  });
});

describe('answering', () => {
  const opened = { box: 'box-a', ref: ALERT_REFS.cellarOpen, alert: cellar };
  const here = { box: 'box-a', ref: ALERT_REFS.cellarOpen };

  it('sends only an answer the opened alert offers, for its ref, on its own Home box, before it closes', () => {
    expect(homeAlertReplyFor(opened, here, 'close_valve', BEFORE.getTime())).toEqual({
      ref: ALERT_REFS.cellarOpen,
      action: 'close_valve',
    });
    expect(homeAlertReplyFor(opened, { ...here, box: 'box-b' }, 'close_valve', BEFORE.getTime())).toBeNull();
    expect(
      homeAlertReplyFor(opened, { ...here, ref: ALERT_REFS.freezerOpen }, 'close_valve', BEFORE.getTime()),
    ).toBeNull();
    expect(homeAlertReplyFor(opened, here, 'open_valve', BEFORE.getTime())).toBeNull();
    expect(homeAlertReplyFor(opened, here, 'close_valve', AFTER.getTime())).toBeNull();
    expect(homeAlertReplyFor(null, here, 'acknowledge', BEFORE.getTime())).toBeNull();
  });

  it('says what became of an answer', () => {
    const first = homeAlertReplyState(
      INCIDENT_ALERT_CALL_EXAMPLES['notify.alert.reply'].output,
      'close_valve',
    );
    expect(first).toEqual({ status: 'answered', action: 'close_valve', again: false });
    expect(homeAlertReplyLine(first, 'Close the valve')).toContain('Close the valve');
    const again = homeAlertReplyState(INCIDENT_ALERT_ANSWERS.again, 'close_valve');
    expect(homeAlertReplyLine(again, 'Close the valve')).not.toBe(
      homeAlertReplyLine(first, 'Close the valve'),
    );
    const lines = new Set(
      (
        [
          'unknown',
          'not_allowed',
          'superseded',
          'resolved',
          'expired',
          'unknown_action',
          'already_answered',
        ] as const
      ).map((why) =>
        homeAlertReplyLine({ status: 'refused', action: 'acknowledge', why }, 'x', { locale: 'nl' }),
      ),
    );
    expect(lines.size).toBe(7);
    expect(homeAlertReplyLine({ status: 'lost', action: 'acknowledge' }, 'x')).toBe(EN.alert.lost);
    expect(homeAlertReplyLine({ status: 'idle' }, 'x')).toBeNull();
  });

  it('says an answer taken from this page once, instead of that someone answered', () => {
    const offered = cellar.actions;
    const taken = { status: 'answered', action: 'acknowledge', again: false } as const;
    const answered = homeAlertView({ ...cellar, actions: [], answered: true }, { now: BEFORE, locale: 'nl' });
    const mine = homeAlertOutcome(answered, taken, offered, { locale: 'nl' });
    expect(mine).toMatchObject({ statusShown: false, sendAgain: false });
    expect(mine.line).toContain(NL.alert.acknowledge);
    // Taken while the page still showed it open: the waiting line goes as well.
    expect(homeAlertOutcome(homeAlertView(cellar, { now: BEFORE }), taken, offered).statusShown).toBe(false);
    // Something newer happened to it since: that still shows, beside the answer.
    const resolved = { ...cellar, actions: [], state: 'resolved' as const };
    expect(homeAlertOutcome(homeAlertView(resolved, { now: BEFORE }), taken, offered).statusShown).toBe(true);
    // The stand-alone status stays until a more specific refusal explains who answered first.
    expect(homeAlertOutcome(answered, { status: 'idle' }, offered)).toEqual({
      statusShown: true,
      line: null,
      sendAgain: false,
    });
    const refused = { status: 'refused', action: 'close_valve', why: 'already_answered' } as const;
    expect(homeAlertOutcome(answered, refused, offered)).toMatchObject({
      statusShown: false,
      line: EN.alert.refused.already_answered,
    });
    expect(homeAlertOutcome(homeAlertView(resolved, { now: BEFORE }), refused, offered).statusShown).toBe(
      true,
    );
  });

  it('does not ask someone to correct an answer picked from the supplied buttons', () => {
    const error = new HomeBoxV2Error({ code: 'invalid_input', paths: ['action'] });
    for (const [locale, w] of [
      ['en', EN],
      ['nl', NL],
    ] as const) {
      expect(homeAlertReplyLine({ status: 'failed', action: 'acknowledge', error }, 'x', { locale })).toBe(
        w.alert.answerFailed,
      );
    }
  });

  it('offers Send again only while a lost answer can still be given', () => {
    const lost = { status: 'lost', action: 'close_valve' } as const;
    expect(homeAlertOutcome(homeAlertView(cellar, { now: BEFORE }), lost, cellar.actions)).toEqual({
      statusShown: true,
      line: EN.alert.lost,
      sendAgain: true,
    });
    const closed = homeAlertOutcome(homeAlertView(cellar, { now: AFTER }), lost, cellar.actions);
    expect(closed).toEqual({ statusShown: true, line: null, sendAgain: false });
  });
});

describe('quiet hours', () => {
  it('shows only on a 2.30 Home box whose settings carry them', () => {
    expect(homeQuietShown(V30, { quiet: null })).toBe(true);
    expect(homeQuietShown(V30, { quiet: INES_QUIET })).toBe(true);
    expect(homeQuietShown(V30, {})).toBe(false);
    expect(homeQuietShown(V29, { quiet: null })).toBe(false);
  });

  it('checks a window before it goes', () => {
    expect(homeQuietProblem({ from: '22:30', to: '07:00' })).toBeNull();
    expect(homeQuietProblem({ from: '22:30', to: '22:30' })).toBe('same');
    expect(homeQuietProblem({ from: '7:00', to: '22:30' })).toBe('bad_time');
    expect(homeQuietInput(INES_QUIET)).toEqual(INES_QUIET);
    expect(homeQuietInput({ ...INES_QUIET, to: INES_QUIET.from })).toBeNull();
    expect(homeQuietInput({ ...INES_QUIET, timeZone: 'not a zone' })).toBeNull();
    expect(TimeZone.safeParse(homeDeviceTimeZone()).success).toBe(true);
  });

  it('says a window through the night as one', () => {
    expect(homeQuietLine(INES_QUIET)).toContain('22:30');
    expect(homeQuietLine(INES_QUIET)).not.toBe(homeQuietLine({ ...INES_QUIET, from: '13:00', to: '15:00' }));
    expect(homeQuietLine(null, { locale: 'nl' })).toBe(NL.quiet.off);
  });

  it('names a time zone the Home box doesn’t know', () => {
    const zone = new HomeBoxV2Error({ code: 'invalid_input', paths: ['quiet.timeZone'] });
    expect(homeQuietFailedText(zone, { home: 'Alder Court', timeZone: 'Mars/Base' })).toContain('Mars/Base');
    const other = new HomeBoxV2Error({ code: 'invalid_input', paths: ['quiet.from'] });
    expect(homeQuietFailedText(other, { home: 'Alder Court', timeZone: 'Mars/Base' })).toBe(EN.quiet.failed);
  });
});

describe('presence inputs', () => {
  const inputs = INCIDENT_ALERT_CALL_EXAMPLES['presence.inputs'].output as unknown as PresenceInputsOutput;

  it('asks yes or no of a new input, offers Stop on an allowed one and never shows its topic or ref', () => {
    const view = homePresenceInputsView(inputs, { now: new Date('2026-12-17T21:40:00+01:00') });
    const [keypad, tracker] = view.rows;
    expect(keypad).toMatchObject({
      ref: PRESENCE_INPUT_REFS.keypad,
      name: 'Front door keypad',
      counts: true,
    });
    expect(keypad?.actions.map((a) => a.action)).toEqual(['stop']);
    expect(keypad?.actions[0]?.ariaLabel).toContain('Front door keypad');
    expect(keypad?.about).toContain('30');
    expect(tracker).toMatchObject({ name: EN.inputs.unnamed, consent: 'pending', counts: false });
    expect(tracker?.actions.map((a) => [a.action, a.disabled])).toEqual([
      ['allow', false],
      ['deny', false],
    ]);
    expect(view.notSharing).toBeNull();
    for (const row of view.rows)
      for (const text of [row.name, row.about, row.line]) expect(text).not.toMatch(/pi_|\//);
  });

  it('lets nobody allow one while they don’t share presence, and says why', () => {
    const view = homePresenceInputsView({
      ...inputs,
      sharing: false,
      inputs: inputs.inputs.map((r) => ({
        ...r,
        counts: false,
        consent: 'revoked',
        since: '2026-12-17T21:40:00+01:00',
      })),
    });
    expect(view.notSharing).toBe(EN.inputs.notSharing);
    expect(view.rows.every((r) => r.actions.length === 1 && r.actions[0]?.disabled)).toBe(true);
  });

  it('sends a press at the revision seen, and says each refusal differently', () => {
    expect(homePresenceInputsSetInput(3, PRESENCE_INPUT_REFS.tracker, 'deny')).toEqual(
      INCIDENT_ALERT_CALL_EXAMPLES['presence.inputs.set'].input,
    );
    expect(homePresenceInputsSetInput(3, PRESENCE_INPUT_REFS.tracker, 'allow').consent).toBe(true);
    expect(homePresenceInputsSetInput(3, PRESENCE_INPUT_REFS.keypad, 'stop').consent).toBe(false);
    const lines = new Set(
      (['stale', 'unknown_ref', 'not_sharing'] as const).map((why) => homePresenceInputsRefusalText(why)),
    );
    expect(lines.size).toBe(3);
  });
});
