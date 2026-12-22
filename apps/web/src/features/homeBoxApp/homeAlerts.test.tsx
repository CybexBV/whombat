// @vitest-environment jsdom
/**
 * Incident alerts on the web (Home API 2.30), against a stand-in Home box that answers with the contract's own
 * examples: an alert opened by its ref shows what it said, whether it is urgent and its answers until they close; one
 * press sends one answer and a lost one goes again only on Send again; what became of it names the answer in the page's
 * language after the answered alert offers none, as the one line about it, and only in the session it was given in; the
 * focus goes to that line, or stays where the person moved it and the line is said; a refusal says why; an alert past
 * its close, one
 * for nobody here, an older Home box and a closed session each send nothing. Quiet hours turn on with a window in this
 * browser's time zone, are checked before they go and name a zone the Home box doesn't know. Presence inputs ask yes
 * or no, can't be allowed without sharing, and read again after a refusal. A tapped alert opens once in the session
 * it was tapped in, and a late answer opens nothing after that session ends or the pages move on. The person's phones
 * and browsers say which app gets the messages, and removing one other than this browser asks first.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { HomeBoxV2Error } from '@whombat/client/home-box/v2';
import {
  type HomeAppApi,
  type HomeNotifyDevice,
  homeAlertsWords,
  homeBoxPath,
  homeNotifyWords,
  type OpenedAlert,
  type PresenceInputsOutput,
} from '@whombat/client/home-box-app';
import { makeHomeBoxQueryClient, seedHomeAlert } from '@whombat/client/home-box-app/react';
import { type ReactNode, StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '../../components/Toast';
import { WebI18nProvider } from '../../i18n/provider';
import type { HomeBoxHere } from './context';
import { HomeAlertScreen } from './HomeAlertPage';
import { HomeNotifyBackground, HomeNotifySection } from './HomeNotifyParts';
import { HomePresenceInputsCard } from './HomePresenceInputs';
import { HomeQuietHoursRows } from './HomeQuietHours';
import { holdHomePushTap, takeHomePushTap } from './homeNotify';

/** Where a tapped message sent the page. The router hands out a new navigate on each draw, as an unsettled one may. */
const routed = vi.hoisted(() => [] as unknown[]);
vi.mock('@tanstack/react-router', async (original) => ({
  ...(await original<typeof import('@tanstack/react-router')>()),
  useNavigate: () => async (to: unknown) => void routed.push(to),
}));

const W = homeAlertsWords('en');
/** An invented home's alert about its boiler room, and the inputs bound to one of its people. */
const REF = 'Ym9pbGVyLXJvb20tcmV2MQ';
const INCIDENT = 'aW5jaWRlbnQtYm9pbGVyLXJvb20tMDAwMDAwMDAwMDA';
const INPUT = { door: 'pi_c2lkZS1kb29yLWtleXBhZA', router: 'pi_bG9mdC1yb3V0ZXItYWJjZA' } as const;
type Version = NonNullable<HomeBoxHere['version']>;
const V30 = { major: 2, minor: 30 } as Version;
const V29 = { major: 2, minor: 29 } as Version;

const cellar = (over: Partial<OpenedAlert> = {}): OpenedAlert => ({
  incident: INCIDENT,
  revision: 1,
  state: 'open',
  title: 'Water in the boiler room',
  says: 'The leak sensor under the boiler is wet.',
  urgency: 'urgent',
  actions: [
    { id: 'acknowledge', label: 'Acknowledge' },
    { id: 'close_valve', label: 'Close the valve' },
  ],
  answered: false,
  expires: new Date(Date.now() + 30 * 60_000).toISOString(),
  late: false,
  ...over,
});
const ANSWERED = { status: 'answered', incident: INCIDENT, revision: 1, action: 'close_valve', again: false };
const REFUSED = (why: string) => ({ status: 'refused', why });
const door = {
  ref: INPUT.door,
  kind: 'webhook',
  via: 'wifi',
  name: 'Side door keypad',
  freshSeconds: 1800,
  consent: 'given',
  since: '2026-12-16T18:00:00+01:00',
  counts: true,
} as const;
const router = {
  ref: INPUT.router,
  kind: 'mqtt',
  via: 'wifi',
  name: null,
  freshSeconds: 3600,
  consent: 'pending',
  since: null,
  counts: false,
} as const;
const INPUTS: PresenceInputsOutput = { revision: 7, sharing: true, inputs: [door, router] };

type Answer = (input: Record<string, unknown>, n: number) => unknown;

function homeBox(answers: Partial<Record<string, Answer>>) {
  const sent: { call: string; input: Record<string, unknown> }[] = [];
  const app: HomeAppApi = {
    call: (async (call: string, input: Record<string, unknown>) => {
      sent.push({ call, input });
      const answer = answers[call];
      if (!answer) throw new Error(`unexpected ${call}`);
      return answer(input, sent.filter((s) => s.call === call).length);
    }) as HomeAppApi['call'],
  };
  return { app, sent, of: (call: string) => sent.filter((s) => s.call === call) };
}

function hereOf(app: HomeAppApi, { connected = true, version = V30 } = {}): HomeBoxHere {
  return {
    box: 'box-a',
    base: '/homebox/box-a',
    entry: { box: 'box-a', fingerprint: 'fp', name: 'Alder Court' },
    role: 'member',
    version,
    app,
    state: connected
      ? { phase: 'open', route: 'home_network', api: version, you: null, reach: null }
      : { phase: 'closed', why: 'unreachable', since: new Date().toISOString(), retryAt: null },
  } as unknown as HomeBoxHere;
}

function show(
  node: ReactNode,
  {
    qc = makeHomeBoxQueryClient(),
    locale,
  }: { qc?: ReturnType<typeof makeHomeBoxQueryClient>; locale?: string } = {},
) {
  const inner = (
    <QueryClientProvider client={qc}>
      <ToastProvider>{node}</ToastProvider>
    </QueryClientProvider>
  );
  const wrap = (inner: ReactNode) =>
    locale ? <WebI18nProvider initialLocale={locale}>{inner}</WebI18nProvider> : inner;
  const view = render(wrap(inner));
  return {
    ...view,
    /** Draws `next` in the same query client, as the page draws again after its session changed. */
    redraw: (next: ReactNode) =>
      view.rerender(
        wrap(
          <QueryClientProvider client={qc}>
            <ToastProvider>{next}</ToastProvider>
          </QueryClientProvider>,
        ),
      ),
  };
}

async function found(selector: string): Promise<HTMLElement> {
  return waitFor(() => {
    const el = document.querySelector<HTMLElement>(selector);
    if (!el) throw new Error(`no ${selector} yet`);
    return el;
  });
}

const page = () => document.querySelector<HTMLElement>('[data-home-alert]') as HTMLElement;

afterEach(() => cleanup());

describe('an alert opened on the web', () => {
  it('shows what it said with its answers, and sends one answer per press', async () => {
    const box = homeBox({
      'notify.alert.open': (_i, n) =>
        n === 1
          ? { status: 'alert', alert: cellar() }
          : { status: 'alert', alert: cellar({ actions: [], answered: true }) },
      'notify.alert.reply': () => ANSWERED,
    });
    show(<HomeAlertScreen here={hereOf(box.app)} alertRef={REF} />);
    const card = await found('[data-household-card="alert"]');
    expect(card.textContent).toContain('The leak sensor under the boiler is wet.');
    expect(card.textContent).toContain(W.alert.urgent);
    expect(within(card).getByRole('button', { name: W.alert.acknowledge })).toBeTruthy();
    fireEvent.click(within(card).getByRole('button', { name: 'Close the valve' }));
    await found('[data-household-notice="alert-reply-answered"]');
    expect(box.of('notify.alert.reply').map((s) => s.input)).toEqual([{ ref: REF, action: 'close_valve' }]);
    await waitFor(() => expect(page().dataset.homeAlertStatus).toBe('answered'));
    expect(within(page()).queryByRole('button', { name: 'Close the valve' })).toBeNull();
    // The answered alert offers no answers any more: what became of it still names the answer, never its id.
    const done = await found('[data-household-notice="alert-reply-answered"]');
    expect(done.getAttribute('data-notice-tone')).toBe('plain');
    expect(done.textContent).toContain('Close the valve');
    expect(page().textContent).not.toContain('close_valve');
    // It is the one line about the answer: nothing says that somebody (else) answered.
    expect(page().querySelector('[data-household-row="alert-status"]')).toBeNull();
    expect(page().textContent).not.toContain(W.alert.status.answered);
  });

  it('puts the focus on what became of the answer once the pressed button goes', async () => {
    const box = homeBox({
      'notify.alert.open': (_i, n) =>
        n === 1
          ? { status: 'alert', alert: cellar() }
          : { status: 'alert', alert: cellar({ actions: [], answered: true }) },
      'notify.alert.reply': () => ANSWERED,
    });
    show(<HomeAlertScreen here={hereOf(box.app)} alertRef={REF} />);
    const pressed = await waitFor(() => screen.getByRole('button', { name: 'Close the valve' }));
    pressed.focus();
    fireEvent.click(pressed);
    await waitFor(() => expect(page().dataset.homeAlertStatus).toBe('answered'));
    const outcome = await found('[data-home-alert-outcome]');
    await waitFor(() => expect(document.activeElement).toBe(outcome));
    expect(outcome.textContent).toContain('Close the valve');
    // Heard where the focus landed, so not said once more.
    expect(document.querySelector('[data-household-said]')?.textContent).toBe('');
  });

  it('leaves the focus where the person moved it meanwhile, and says what became of the answer', async () => {
    let reply: (out: unknown) => void = () => {};
    const box = homeBox({
      'notify.alert.open': () => ({ status: 'alert', alert: cellar() }),
      'notify.alert.reply': () =>
        new Promise((resolve) => {
          reply = resolve;
        }),
    });
    show(
      <>
        <button type="button">Elsewhere</button>
        <HomeAlertScreen here={hereOf(box.app)} alertRef={REF} />
      </>,
    );
    const pressed = await waitFor(() => screen.getByRole('button', { name: 'Close the valve' }));
    pressed.focus();
    fireEvent.click(pressed);
    await waitFor(() => expect(box.of('notify.alert.reply')).toHaveLength(1));
    const elsewhere = screen.getByRole('button', { name: 'Elsewhere' });
    elsewhere.focus();
    await act(async () => reply(ANSWERED));
    await found('[data-home-alert-outcome]');
    await waitFor(() =>
      expect(document.querySelector('[data-household-said]')?.textContent).toContain('Close the valve'),
    );
    expect(document.activeElement).toBe(elsewhere);
  });

  it('names an answer only in the session it was given in', async () => {
    let session = {};
    let answered: string | null = null;
    const box = homeBox({
      'notify.alert.open': () => ({
        status: 'alert',
        alert: answered ? cellar({ actions: [], answered: true }) : cellar(),
      }),
      'notify.alert.reply': (input) => {
        answered = String(input.action);
        return { ...ANSWERED, action: answered };
      },
    });
    box.app.reviewSession = () => {
      const asked = session;
      return () => session === asked;
    };
    const view = show(<HomeAlertScreen here={hereOf(box.app)} alertRef={REF} />);
    fireEvent.click(await waitFor(() => screen.getByRole('button', { name: 'Close the valve' })));
    await waitFor(() => expect(page().dataset.homeAlertStatus).toBe('answered'));
    expect((await found('[data-household-notice="alert-reply-answered"]')).textContent).toContain(
      'Close the valve',
    );
    // Another session opens on this page (a drop, or someone else signing in here) and the alert is open in it again.
    session = {};
    answered = null;
    view.redraw(<HomeAlertScreen here={hereOf(box.app)} alertRef={REF} />);
    await waitFor(() => expect(box.of('notify.alert.open')).toHaveLength(3));
    await waitFor(() => screen.getByRole('button', { name: 'Close the valve' }));
    expect(document.querySelector('[data-household-notice^="alert-reply"]')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: W.alert.acknowledge }));
    await waitFor(() => expect(page().dataset.homeAlertStatus).toBe('answered'));
    const line = (await found('[data-household-notice="alert-reply-answered"]')).textContent;
    expect(line).toContain(W.alert.acknowledge);
    expect(line).not.toContain('Close the valve');
    expect(box.of('notify.alert.reply').map((s) => s.input.action)).toEqual(['close_valve', 'acknowledge']);
  });

  it('sends a lost answer again only on Send again, and the Home box takes it once', async () => {
    const box = homeBox({
      'notify.alert.open': () => ({ status: 'alert', alert: cellar() }),
      'notify.alert.reply': (_i, n) => {
        if (n === 1) throw new Error('session dropped');
        return { ...ANSWERED, again: true };
      },
    });
    show(<HomeAlertScreen here={hereOf(box.app)} alertRef={REF} />);
    fireEvent.click(await waitFor(() => screen.getByRole('button', { name: 'Close the valve' })));
    const lost = await found('[data-household-notice="alert-reply-lost"]');
    expect(lost.getAttribute('data-notice-tone')).toBe('bad');
    expect(box.of('notify.alert.reply')).toHaveLength(1);
    // The focus is on the line that says so, with Send again next to it.
    const outcome = await found('[data-home-alert-outcome]');
    await waitFor(() => expect(document.activeElement).toBe(outcome));
    const again = within(lost).getByRole('button', { name: W.alert.sendAgain });
    again.focus();
    fireEvent.click(again);
    const done = await found('[data-household-notice="alert-reply-answered"]');
    expect(done.getAttribute('data-notice-tone')).toBe('plain');
    expect(done.textContent).toContain('Close the valve');
    await waitFor(() =>
      expect(document.activeElement).toBe(document.querySelector('[data-home-alert-outcome]')),
    );
    expect(box.of('notify.alert.reply').map((s) => s.input)).toEqual([
      { ref: REF, action: 'close_valve' },
      { ref: REF, action: 'close_valve' },
    ]);
  });

  it('says why an answer wasn’t taken', async () => {
    const box = homeBox({
      'notify.alert.open': () => ({ status: 'alert', alert: cellar() }),
      'notify.alert.reply': () => REFUSED('already_answered'),
    });
    show(<HomeAlertScreen here={hereOf(box.app)} alertRef={REF} />);
    fireEvent.click(await waitFor(() => screen.getByRole('button', { name: 'Close the valve' })));
    const refused = await found('[data-household-notice="alert-reply-refused"]');
    expect(refused.getAttribute('data-notice-tone')).toBe('bad');
    expect(refused.textContent).toBe(W.alert.refused.already_answered);
    await waitFor(() => expect(box.of('notify.alert.open')).toHaveLength(2));
  });

  it('opens on Try again after it couldn’t, with the focus on its title', async () => {
    const box = homeBox({
      'notify.alert.open': (_i, n) => {
        if (n === 1) throw new HomeBoxV2Error({ code: 'busy' } as never);
        return { status: 'alert', alert: cellar() };
      },
    });
    show(<HomeAlertScreen here={hereOf(box.app)} alertRef={REF} />);
    const failed = await found('[data-household-notice="alert-failed"]');
    expect(failed.getAttribute('data-notice-tone')).toBe('bad');
    const tryAgain = within(failed).getByRole('button', { name: W.alert.tryAgain });
    tryAgain.focus();
    fireEvent.click(tryAgain);
    await found('[data-household-card="alert"]');
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole('heading', { level: 1, name: cellar().title })),
    );
  });

  it('offers no answer once it closed by this browser’s clock', async () => {
    const box = homeBox({
      'notify.alert.open': () => ({
        status: 'alert',
        alert: cellar({ expires: new Date(Date.now() - 1000).toISOString() }),
      }),
    });
    show(<HomeAlertScreen here={hereOf(box.app)} alertRef={REF} />);
    await found('[data-household-card="alert"]');
    expect(page().dataset.homeAlertStatus).toBe('expired');
    expect(within(page()).queryByRole('button')).toBeNull();
  });

  it('shows nothing for an alert that isn’t theirs here, and never asks for a ref that isn’t one', async () => {
    const box = homeBox({ 'notify.alert.open': () => ({ status: 'unknown' }) });
    show(<HomeAlertScreen here={hereOf(box.app)} alertRef={REF} />);
    await found('[data-household-card="alert-unknown"]');
    cleanup();
    const other = homeBox({});
    show(<HomeAlertScreen here={hereOf(other.app)} alertRef="not-a-ref" />);
    await found('[data-household-card="alert-unknown"]');
    expect(other.sent).toEqual([]);
  });

  it('never asks an older Home box, and sends nothing while the Home box can’t be reached', async () => {
    const older = homeBox({});
    show(<HomeAlertScreen here={hereOf(older.app, { version: V29 })} alertRef={REF} />);
    await found('[data-household-notice="alert-older"]');
    expect(older.sent).toEqual([]);
    cleanup();
    const offline = homeBox({});
    const qc = makeHomeBoxQueryClient();
    seedHomeAlert(qc, REF, { status: 'alert', alert: cellar() });
    show(<HomeAlertScreen here={hereOf(offline.app, { connected: false })} alertRef={REF} />, { qc });
    await found('[data-household-notice="alert-offline"]');
    const button = screen.getByRole('button', { name: 'Close the valve' }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    fireEvent.click(button);
    await act(async () => {});
    expect(offline.sent).toEqual([]);
  });

  it.each(['en', 'nl-NL'])(
    'says acknowledge in the page’s language, also once answered (%s)',
    async (locale) => {
      const words = homeAlertsWords(locale);
      const box = homeBox({
        'notify.alert.open': (_i, n) =>
          n === 1
            ? { status: 'alert', alert: cellar() }
            : { status: 'alert', alert: cellar({ actions: [], answered: true }) },
        'notify.alert.reply': () => ({ ...ANSWERED, action: 'acknowledge' }),
      });
      show(<HomeAlertScreen here={hereOf(box.app)} alertRef={REF} />, { locale });
      const acknowledge = await waitFor(() => screen.getByRole('button', { name: words.alert.acknowledge }));
      expect(page().textContent).toContain(words.alert.urgent);
      fireEvent.click(acknowledge);
      await waitFor(() => expect(page().dataset.homeAlertStatus).toBe('answered'));
      const done = (await found('[data-household-notice="alert-reply-answered"]')).textContent;
      expect(done).toContain(words.alert.acknowledge);
      // Neither the rule's own English word nor the answer's id.
      expect(done).not.toMatch(/acknowledge/i);
    },
  );
});

describe('quiet hours on the web', () => {
  const settings = (quiet: unknown) => ({
    rules: true,
    deviceProblems: true,
    boxProblems: true,
    urgent: true,
    link: true,
    quiet,
  });

  it('turns on with a window in this browser’s time zone, and off again', async () => {
    const box = homeBox({ 'notify.settings.set': (input) => settings(input.quiet) });
    show(
      <dl>
        <HomeQuietHoursRows here={hereOf(box.app)} home="Alder Court" quiet={null} />
      </dl>,
    );
    fireEvent.click(await found('[data-home-notify-setting="quiet"]'));
    await waitFor(() => expect(box.of('notify.settings.set')).toHaveLength(1));
    const sent = box.of('notify.settings.set')[0]?.input.quiet as {
      from: string;
      to: string;
      timeZone: string;
    };
    expect(sent).toMatchObject({ from: '22:00', to: '07:00' });
    expect(sent.timeZone.length).toBeGreaterThan(0);
  });

  it('checks the window before it goes, and saves a good one once', async () => {
    const quiet = { from: '22:30', to: '07:00', timeZone: 'Europe/Amsterdam' };
    const box = homeBox({ 'notify.settings.set': (input) => settings(input.quiet) });
    show(
      <dl>
        <HomeQuietHoursRows here={hereOf(box.app)} home="Alder Court" quiet={quiet} />
      </dl>,
    );
    const from = await found('[data-home-quiet-from]');
    fireEvent.change(from, { target: { value: '07:00' } });
    fireEvent.blur(from);
    expect((await found('[data-home-quiet-problem]')).textContent).toBe(W.quiet.same);
    expect(box.sent).toEqual([]);
    fireEvent.change(from, { target: { value: '23:15' } });
    fireEvent.blur(from);
    await waitFor(() => expect(box.of('notify.settings.set')).toHaveLength(1));
    expect(box.of('notify.settings.set')[0]?.input).toEqual({ quiet: { ...quiet, from: '23:15' } });
  });

  it('names a time zone the Home box doesn’t know', async () => {
    const box = homeBox({
      'notify.settings.set': () => {
        throw new HomeBoxV2Error({ code: 'invalid_input', paths: ['quiet.timeZone'] });
      },
    });
    show(
      <dl>
        <HomeQuietHoursRows here={hereOf(box.app)} home="Alder Court" quiet={null} />
      </dl>,
    );
    fireEvent.click(await found('[data-home-notify-setting="quiet"]'));
    await waitFor(() =>
      expect(document.body.textContent).toContain('Alder Court doesn’t know the time zone'),
    );
  });
});

describe('presence inputs on the web', () => {
  const inputs = INPUTS;

  it('asks yes or no of a new input and sends the answer at the revision seen', async () => {
    const box = homeBox({
      'presence.inputs': () => inputs,
      'presence.inputs.set': () => ({
        status: 'inputs',
        revision: 8,
        sharing: true,
        inputs: [door, { ...router, consent: 'revoked', since: new Date().toISOString() }],
      }),
    });
    show(<HomePresenceInputsCard here={hereOf(box.app)} />);
    const pending = await found('[data-household-row="presence-input-pending"]');
    expect(pending.textContent).toContain(W.inputs.unnamed);
    fireEvent.click(within(pending).getByRole('button', { name: `Don’t allow ${W.inputs.unnamed}` }));
    await waitFor(() => expect(box.of('presence.inputs.set')).toHaveLength(1));
    expect(box.of('presence.inputs.set')[0]?.input).toEqual({
      revision: 7,
      ref: INPUT.router,
      consent: false,
    });
    await found('[data-household-row="presence-input-revoked"]');
    expect(document.body.textContent).not.toContain(INPUT.router);
  });

  it('says a refusal and reads the inputs again', async () => {
    const box = homeBox({
      'presence.inputs': () => inputs,
      'presence.inputs.set': () => ({ status: 'refused', why: 'stale', revision: 9 }),
    });
    show(<HomePresenceInputsCard here={hereOf(box.app)} />);
    const given = await found('[data-household-row="presence-input-given"]');
    fireEvent.click(within(given).getByRole('button', { name: 'Stop Side door keypad' }));
    expect((await found('[data-household-notice="presence-inputs-problem"]')).textContent).toBe(
      W.inputs.refused.stale,
    );
    await waitFor(() => expect(box.of('presence.inputs')).toHaveLength(2));
  });

  it('can’t allow one without sharing, and shows nothing on an older Home box', async () => {
    const box = homeBox({ 'presence.inputs': () => ({ ...inputs, sharing: false, inputs: [router] }) });
    show(<HomePresenceInputsCard here={hereOf(box.app)} />);
    await found('[data-household-notice="presence-inputs-not-sharing"]');
    const allow = screen.getByRole('button', { name: `Allow ${W.inputs.unnamed}` }) as HTMLButtonElement;
    expect(allow.disabled).toBe(true);
    cleanup();
    const older = homeBox({});
    const { container } = show(<HomePresenceInputsCard here={hereOf(older.app, { version: V29 })} />);
    await act(async () => {});
    expect(container.querySelector('[data-household-card="presence-inputs"]')).toBeNull();
    expect(older.sent).toEqual([]);
  });
});

describe('your phones and browsers on the web', () => {
  const NW = homeNotifyWords('en');
  const since = '2026-12-03T10:00:00Z';
  const settings = {
    rules: true,
    deviceProblems: true,
    boxProblems: true,
    urgent: true,
    link: true,
    quiet: null,
  };
  const browser: HomeNotifyDevice = {
    way: 'way_here',
    name: 'Firefox on Linux',
    platform: 'webpush',
    thisOne: true,
    registered: true,
    since,
    app: 'browser',
  };
  const phone: HomeNotifyDevice = {
    way: 'way_phone',
    name: 'Pixel 9',
    platform: 'fcm',
    thisOne: false,
    registered: true,
    since,
    app: 'whombat',
  };
  function section(list: { devices: HomeNotifyDevice[] }) {
    const box = homeBox({
      'notify.devices': () => ({ devices: list.devices, link: true }),
      'notify.settings': () => settings,
      'notify.unregister': () => ({ removed: true }),
    });
    const qc = makeHomeBoxQueryClient();
    show(<HomeNotifySection here={hereOf(box.app)} home="Alder Court" />, { qc });
    return { box, qc };
  }
  const removeOf = (way: string) =>
    found(`[data-home-notify-device="${way}"] [data-home-notify-remove]`) as Promise<HTMLButtonElement>;

  it('isolates Android registrations and confirms a preview change by reading the list again', async () => {
    const box = homeBox({
      'notify.devices': (_input, n) => ({
        devices: [browser, { ...phone, previews: n === 1 }, { ...phone, platform: 'apns', way: 'ios' }],
        link: true,
      }),
      'notify.settings': () => settings,
      'notify.settings.set': () => settings,
    });
    show(<HomeNotifySection scope="android" here={hereOf(box.app)} home="Alder Court" />);
    const device = await found('[data-home-notify-device="way_phone"]');
    expect(document.querySelectorAll('[data-home-notify-device]')).toHaveLength(1);
    expect(document.querySelector('[data-home-notify-here]')).toBeNull();
    const toggle = within(device).getByRole('switch');
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    fireEvent.click(toggle);
    await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('false'));
    expect(box.of('notify.settings.set').map((s) => s.input)).toEqual([
      { devicePreview: { way: phone.way, enabled: false } },
    ]);
  });

  it('sends this browser a test, asks whether it rang, and says it arrived only once its own message came', async () => {
    const ref = 'dGVzdC1vZi10aGlzLWJyb3';
    const worker = new EventTarget();
    Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: worker });
    try {
      const box = homeBox({
        'notify.devices': () => ({ devices: [browser], link: true }),
        'notify.settings': () => settings,
        'notify.test': () => ({ status: 'sent', ref }),
      });
      const here = hereOf(box.app, { version: { major: 2, minor: 59 } as typeof V30 });
      show(<HomeNotifySection scope="web" here={here} home="Alder Court" />);
      const row = await found('[data-home-notify-row="test"]');
      expect(box.of('notify.test')).toEqual([]);
      fireEvent.click(within(row).getByRole('button', { name: NW.test.go }));
      await waitFor(() => expect(row.textContent).toContain(NW.test.sent));
      const shown = (of: string) =>
        act(
          () => void worker.dispatchEvent(new MessageEvent('message', { data: { type: 'shown', ref: of } })),
        );
      shown('YW5vdGhlci1tZXNzYWdlLWF');
      expect(row.textContent).not.toContain(NW.test.arrived.browser);
      shown(ref);
      await waitFor(() => expect(row.textContent).toContain(NW.test.arrived.browser));
      expect(box.of('notify.test')).toHaveLength(1);
    } finally {
      Reflect.deleteProperty(navigator, 'serviceWorker');
    }
  });

  it('has no test on an older Home box', async () => {
    const box = homeBox({
      'notify.devices': () => ({ devices: [browser], link: true }),
      'notify.settings': () => settings,
    });
    const here = hereOf(box.app, { version: { major: 2, minor: 58 } as typeof V30 });
    show(<HomeNotifySection scope="web" here={here} home="Alder Court" />);
    await found('[data-home-notify-here]');
    expect(document.querySelector('[data-home-notify-row="test"]')).toBeNull();
  });

  it('names the app of each, marks this browser, and says why messages may come twice', async () => {
    section({ devices: [browser, phone] });
    const row = await found('[data-home-notify-device="way_phone"]');
    expect(row.textContent).toContain(NW.apps.whombat);
    const here = await found('[data-home-notify-device="way_here"]');
    expect(here.textContent).toContain(NW.thisBrowser);
    expect(document.querySelector('[data-home-notify-twice]')).not.toBeNull();
    expect((await removeOf('way_phone')).getAttribute('aria-label')).toContain(NW.apps.whombat);
  });

  it('asks before another one stops, saying which and what stays, and sends its way only on Stop messages', async () => {
    const { box } = section({ devices: [browser, phone] });
    fireEvent.click(await removeOf('way_phone'));
    const ask = await found('[data-home-notify-stop]');
    expect(ask.textContent).toContain('Pixel 9');
    expect(ask.textContent).toContain(NW.apps.whombat);
    expect(ask.textContent).toContain(NW.stop.stays);
    fireEvent.click(within(ask).getByRole('button', { name: NW.stop.cancel }));
    await waitFor(() => expect(document.querySelector('[data-home-notify-stop]')).toBeNull());
    expect(box.of('notify.unregister')).toHaveLength(0);

    fireEvent.click(await removeOf('way_phone'));
    fireEvent.click(await found('[data-home-notify-stop-go]'));
    await waitFor(() => expect(box.of('notify.unregister')).toHaveLength(1));
    expect(box.of('notify.unregister')[0]?.input).toEqual({ way: 'way_phone' });
    await waitFor(() => expect(document.querySelector('[data-home-notify-stop]')).toBeNull());
  });

  it('closes its question when that one leaves the list, and never asks again by itself', async () => {
    const list = { devices: [browser, phone] };
    const { box, qc } = section(list);
    fireEvent.click(await removeOf('way_phone'));
    await found('[data-home-notify-stop]');
    list.devices = [browser];
    await act(() => qc.invalidateQueries());
    await waitFor(() => expect(document.querySelector('[data-home-notify-stop]')).toBeNull());
    list.devices = [browser, phone];
    await act(() => qc.invalidateQueries());
    await found('[data-home-notify-device="way_phone"]');
    expect(document.querySelector('[data-home-notify-stop]')).toBeNull();
    expect(box.of('notify.unregister')).toHaveLength(0);
  });

  it('shows an older Home box’s rows as before and guesses no app', async () => {
    const old = (d: HomeNotifyDevice): HomeNotifyDevice => ({ ...d, app: undefined });
    section({ devices: [old(browser), old(phone)] });
    const here = await found('[data-home-notify-device="way_here"]');
    expect(here.textContent).toContain(NW.thisOne);
    expect(document.querySelector('[data-home-notify-app]')).toBeNull();
    expect(document.querySelector('[data-home-notify-twice]')).toBeNull();
    expect((await removeOf('way_phone')).getAttribute('aria-label')).toBe('Remove Pixel 9');
  });
});

describe('a tapped alert on the web', () => {
  beforeEach(() => {
    routed.length = 0;
    takeHomePushTap('box-a');
  });

  /** A Home box whose opening of the alert waits until `release`, with its sealed sessions one after another. */
  function heldOpening(box = 'box-a') {
    let release = () => {};
    const waiting = new Promise<void>((resolve) => {
      release = resolve;
    });
    const home = homeBox({
      'notify.alert.open': async () => {
        await waiting;
        return { status: 'alert', alert: cellar() };
      },
    });
    let session: object | null = { box };
    // As the app's own API: an answer counts only in the session it was asked in.
    home.app.reviewSession = () => {
      const asked = session;
      return asked ? () => session === asked : null;
    };
    const connection = { session: () => session };
    const here = (): HomeBoxHere =>
      ({
        box,
        base: homeBoxPath(box),
        app: home.app,
        connection,
        state: { phase: 'open', route: 'home_network', api: V30, you: null, reach: null },
        version: V30,
      }) as unknown as HomeBoxHere;
    return {
      ...home,
      release,
      here,
      /** The sealed session ends and another opens, as after a drop or another person signing in. */
      reconnect: () => {
        session = { box };
      },
    };
  }

  function background(here: HomeBoxHere, qc = makeHomeBoxQueryClient()) {
    const node = (h: HomeBoxHere) => (
      <StrictMode>
        <QueryClientProvider client={qc}>
          <HomeNotifyBackground here={h} />
        </QueryClientProvider>
      </StrictMode>
    );
    const view = render(node(here));
    return { qc, view, redraw: (h: HomeBoxHere) => view.rerender(node(h)) };
  }

  /** Lets a released answer run all the way through. */
  const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 0)));
  /** What the alert's page would find already opened. */
  const seeded = (qc: ReturnType<typeof makeHomeBoxQueryClient>) =>
    qc
      .getQueryCache()
      .getAll()
      .filter((q) => q.state.data !== undefined)
      .map((q) => q.state.data);

  it('opens once, though React runs it twice and the pages draw again while it opens', async () => {
    const box = heldOpening();
    holdHomePushTap({ box: 'box-a', kind: 'run', ref: REF });
    const { qc, redraw } = background(box.here());
    await waitFor(() => expect(box.of('notify.alert.open')).toHaveLength(1));
    redraw(box.here());
    redraw(box.here());
    box.release();
    await waitFor(() =>
      expect(routed).toEqual([{ to: homeBoxPath('box-a', `/alerts/${REF}`), replace: true }]),
    );
    await settle();
    redraw(box.here());
    expect(routed).toHaveLength(1);
    expect(box.of('notify.alert.open').map((s) => s.input)).toEqual([{ ref: REF }]);
    expect(seeded(qc)).toMatchObject([{ status: 'alert', alert: { incident: INCIDENT, revision: 1 } }]);
  });

  it('opens nothing when its session ended before the answer came, even before the pages draw again', async () => {
    const box = heldOpening();
    holdHomePushTap({ box: 'box-a', kind: 'run', ref: REF });
    const { qc, redraw } = background(box.here());
    await waitFor(() => expect(box.of('notify.alert.open')).toHaveLength(1));
    box.reconnect();
    box.release();
    await settle();
    redraw(box.here());
    await settle();
    expect(routed).toEqual([]);
    expect(seeded(qc)).toEqual([]);
    expect(box.of('notify.alert.open')).toHaveLength(1);
  });

  it('opens nothing after the pages left, or moved to another Home box', async () => {
    const left = heldOpening();
    holdHomePushTap({ box: 'box-a', kind: 'run', ref: REF });
    const first = background(left.here());
    await waitFor(() => expect(left.of('notify.alert.open')).toHaveLength(1));
    first.view.unmount();
    left.release();
    await settle();
    expect(routed).toEqual([]);
    expect(seeded(first.qc)).toEqual([]);

    const moved = heldOpening();
    const other = heldOpening('box-b');
    holdHomePushTap({ box: 'box-a', kind: 'run', ref: REF });
    const second = background(moved.here());
    await waitFor(() => expect(moved.of('notify.alert.open')).toHaveLength(1));
    second.redraw(other.here());
    moved.release();
    await settle();
    expect(routed).toEqual([]);
    expect(seeded(second.qc)).toEqual([]);
    expect(other.sent).toEqual([]);
  });
});
