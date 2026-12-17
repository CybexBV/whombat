/**
 * The routine workshop on the web (Home API 2.21), drawn by the real shared hooks against the stand-in workshop
 * (`createFakeWorkshop`, whose every answer is read through the contract's schema): who sees it, the Templates card with
 * remove and undo, using a template through its review to a rule saved off, making a template from an automation with
 * only the choices the person makes, the dry run of an automation, who a run's messages reached, and skipped runs;
 * from 2.32 a template's manual override, made and chosen within its bounds. Words come from the shared tree, so
 * rewording doesn't mean editing these.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { homeEditorChoices } from '@whombat/client/home-box';
import { type HomeAppApi, type HomeStepsBody, homeWorkshopWords } from '@whombat/client/home-box-app';
import { createFakeWorkshop } from '@whombat/client/home-box-app/fake';
import { makeHomeBoxQueryClient } from '@whombat/client/home-box-app/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  HomeWorkshopArea,
  HomeWorkshopJump,
  RuleSkipped,
  RuleWorkshop,
  RunDeliveries,
  type WorkshopHere,
} from './HomeWorkshop';
import { RulesContext } from './homeRulesContext';

const W = homeWorkshopWords('en');
const NL = homeWorkshopWords('nl');

const CHOICES = homeEditorChoices(
  [
    {
      id: 'landing-light',
      name: 'Landing light',
      room: 'landing',
      roomName: 'Landing',
      main: {
        id: 'landing-light.on',
        name: 'Light',
        reading: { kind: 'on', on: false },
        range: { kind: 'on' },
        writable: true,
      },
      more: [],
    },
    {
      id: 'landing-motion',
      name: 'Landing motion',
      room: 'landing',
      roomName: 'Landing',
      main: {
        id: 'landing-motion.present',
        name: 'Presence',
        reading: { kind: 'presence', present: false },
        writable: false,
      },
      more: [],
    },
  ] as never,
  [{ id: 'landing', name: 'Landing' }],
);

vi.mock('./HomeRuleEditorFields', async (original) => ({
  ...(await original<typeof import('./HomeRuleEditorFields')>()),
  useEditorChoices: () => CHOICES,
}));

let route = 'home_network';
vi.mock('../homeBoxApp/context', () => ({
  useHomeBoxHere: () => ({ box: 'box-1', state: { phase: 'open', route } }),
}));

vi.mock('@tanstack/react-router', async (original) => ({
  ...(await original<typeof import('@tanstack/react-router')>()),
  Link: ({ to, children, className }: { to: string; children: ReactNode; className?: string }) => (
    <a href={to} className={className}>
      {children}
    </a>
  ),
}));

/** Home's own template and a run, as the contract's examples name them. */
const MOTION_LIGHT = 'hk_motionlightaaaaa';
const LEFT_RUN = 'hn_everyoneleavesru';

/** The landing's light on movement after sunset, off after two quiet minutes. */
const landing = {
  kind: 'steps',
  when: [{ on: 'value', value: 'landing-motion.present', test: { is: 'present', present: true } }],
  onlyIf: [{ if: 'sun', is: 'down' }],
  do: [{ do: 'set', device: 'landing-light', control: 'on', value: true }],
  until: {
    when: { on: 'value', value: 'landing-motion.present', test: { is: 'present', present: false }, for: 120 },
    do: [{ do: 'set', device: 'landing-light', control: 'on', value: false }],
  },
} as HomeStepsBody;

/** A manual override as a 2.32 Home box lists it on a template: a quarter of an hour, up to two, for that device. */
const HOLD = {
  name: 'Leave a light switched by hand for',
  seconds: 900,
  min: 0,
  max: 7200,
  scope: 'device',
} as const;

/** The stand-in's answers, with each template offering `hold` and each review saying what it keeps, as 2.32 answers. */
function withHold(input: { action: string; hold?: number }, answer: unknown, hold: typeof HOLD) {
  const a = answer as { status: string; template?: object };
  if (a.status === 'template') return { ...a, template: { ...a.template, hold } };
  if (a.status === 'instance' && input.action === 'instantiate')
    return {
      ...a,
      hold: input.hold === 0 ? null : { seconds: input.hold ?? hold.seconds, scope: hold.scope },
    };
  return a;
}

function setup(options: { minor?: number; may?: boolean; locale?: string; hold?: typeof HOLD } = {}) {
  const fake = createFakeWorkshop({
    now: () => new Date(),
    name: (value) => (value === 'landing-light.on' ? 'Landing light' : null),
  });
  const calls: { action: string }[] = [];
  const app: HomeAppApi = {
    reviewSession: () => () => true,
    call: (async (name: string, input: { action: string }) => {
      expect(name).toBe('rules.workshop');
      calls.push(input);
      const answer = fake.answer(input as never);
      return options.hold ? withHold(input, answer, options.hold) : answer;
    }) as HomeAppApi['call'],
  };
  const r = {
    app,
    base: '/homebox/box-1',
    role: 'owner',
    minor: options.minor ?? 21,
    may: options.may ?? true,
    home: 'Home',
    o: { locale: options.locale ?? 'en', timeZone: 'Europe/Amsterdam' },
    roomOrder: ['landing'],
    rooms: [{ id: 'landing', name: 'Landing' }],
    devices: [],
  } as never;
  const qc = makeHomeBoxQueryClient();
  const at: WorkshopHere = {
    r,
    box: 'box-1',
    context: { locale: options.locale ?? 'en', minor: options.minor ?? 21 },
  };
  const wrap = (node: ReactNode) => (
    <QueryClientProvider client={qc}>
      <RulesContext.Provider value={r}>{node}</RulesContext.Provider>
    </QueryClientProvider>
  );
  return { fake, calls, at, wrap, of: (action: string) => calls.filter((c) => c.action === action) };
}

beforeEach(() => {
  route = 'home_network';
});
afterEach(() => cleanup());

describe('who sees the workshop', () => {
  it('is for owners and admins in their own session at 2.21, never through a Whombat', async () => {
    for (const [why, options, via] of [
      ['a member', { may: false }, 'home_network'],
      ['2.20', { minor: 20 }, 'home_network'],
      ['a Whombat’s relay', {}, 'whombat'],
    ] as const) {
      route = via;
      const t = setup(options);
      const view = render(t.wrap(<HomeWorkshopArea helpers={<p>helpers</p>} />));
      expect(view.container.innerHTML, why).toBe('');
      expect(t.calls).toEqual([]);
      view.unmount();
    }
    route = 'own_link';
    const t = setup();
    render(t.wrap(<HomeWorkshopArea helpers={<p data-helpers="">helpers</p>} />));
    expect(await screen.findByText(W.templates.title)).toBeTruthy();
    expect(document.querySelector('[data-helpers]')).toBeTruthy();
  });
});

describe('the way to Templates and helpers beside New automation', () => {
  it('goes straight to the Templates card and gives it the keyboard, only where the workshop shows', async () => {
    const member = setup({ may: false });
    const none = render(member.wrap(<HomeWorkshopJump />));
    expect(none.container.innerHTML).toBe('');
    none.unmount();

    const t = setup({ locale: 'nl' });
    render(
      t.wrap(
        <>
          <HomeWorkshopJump />
          <HomeWorkshopArea />
        </>,
      ),
    );
    const card = await screen.findByRole('region', { name: NL.templates.title });
    const jump = screen.getByRole('link', { name: NL.templates.jump });
    expect(jump.getAttribute('href')).toBe(`#${card.id}`);
    const scrolled = vi.fn();
    card.scrollIntoView = scrolled;
    await userEvent.click(jump);
    expect(scrolled).toHaveBeenCalledOnce();
    expect(document.activeElement).toBe(card);
  });
});

describe('Templates on Automations', () => {
  it('offers Use for Home’s own and Edit and Remove for the household’s, and undoes a removal', async () => {
    const t = setup();
    t.fake.answer({
      action: 'template.save',
      name: 'Porch',
      about: 'Porch light.',
      body: landing,
      params: [],
    });
    const user = userEvent.setup();
    render(t.wrap(<HomeWorkshopArea />));
    const own = await waitForEl(`[data-home-workshop-template="${MOTION_LIGHT}"]`);
    expect(within(own).getByText(W.templates.builtIn)).toBeTruthy();
    expect(within(own).queryByRole('button', { name: 'Remove Light on movement' })).toBeNull();
    const porch = await screen.findByRole('button', { name: 'Remove Porch' });
    await user.click(porch);
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(W.templates.removeNote)).toBeTruthy();
    await user.click(within(dialog).getByRole('button', { name: W.templates.removeYes }));
    expect(await screen.findByText('Template “Porch” removed.')).toBeTruthy();
    await waitFor(() => expect(screen.queryByText('Porch light.')).toBeNull());
    await user.click(screen.getByRole('button', { name: W.common.undo }));
    expect(await screen.findByText(W.make.undone)).toBeTruthy();
    expect(await screen.findByText('Porch light.')).toBeTruthy();
  });

  it('uses a template: the person picks every thing, checks it and saves it switched off, then undoes it', async () => {
    const t = setup();
    const user = userEvent.setup();
    render(t.wrap(<HomeWorkshopArea />));
    await user.click(await screen.findByRole('button', { name: 'Use Light on movement' }));
    const panel = await waitForEl('[data-home-workshop-use]');
    await within(panel).findByText(W.use.name);
    const check = within(panel).getByRole('button', { name: W.use.review });
    expect((check as HTMLButtonElement).disabled).toBe(true);
    expect(within(panel).getByText('Choose Movement sensor, Light.')).toBeTruthy();
    await user.selectOptions(
      within(panel).getByRole('combobox', { name: 'Movement sensor' }),
      'landing-motion.present',
    );
    await user.selectOptions(within(panel).getByRole('combobox', { name: 'Light' }), 'landing-light.on');
    // The optional choice keeps the template's own until the person changes it.
    expect((within(panel).getByRole('checkbox', { name: W.use.keep }) as HTMLInputElement).checked).toBe(
      true,
    );
    await user.click(check);
    expect(await within(panel).findByText(W.dryRun.would.not_met)).toBeTruthy();
    expect(within(panel).getByText(W.dryRun.nothingSent, { exact: false })).toBeTruthy();
    expect(within(panel).getByRole('timer').textContent).toContain(W.common.expires);
    await user.click(within(panel).getByRole('button', { name: W.use.save }));
    expect(await within(panel).findByText(W.use.saved)).toBeTruthy();
    expect(t.of('instance.save')).toHaveLength(1);
    expect(t.fake.reviews.size).toBe(0);
    expect(within(panel).getByRole('link', { name: W.use.openRule }).getAttribute('href')).toMatch(
      /^\/homebox\/box-1\/automations\/hr_/,
    );
    await user.click(within(panel).getByRole('button', { name: W.common.undo }));
    expect(await within(panel).findByText(W.use.undone)).toBeTruthy();
  });

  it('cancels the review when the person goes back', async () => {
    const t = setup();
    const user = userEvent.setup();
    render(t.wrap(<HomeWorkshopArea />));
    await user.click(await screen.findByRole('button', { name: 'Use Light on movement' }));
    const panel = await waitForEl('[data-home-workshop-use]');
    await user.selectOptions(
      await within(panel).findByRole('combobox', { name: 'Movement sensor' }),
      'landing-motion.present',
    );
    await user.selectOptions(within(panel).getByRole('combobox', { name: 'Light' }), 'landing-light.on');
    await user.click(within(panel).getByRole('button', { name: W.use.review }));
    await user.click(await within(panel).findByRole('button', { name: W.use.back }));
    expect(t.of('cancel')).toHaveLength(1);
    expect(t.fake.reviews.size).toBe(0);
  });
});

describe('On an automation’s page', () => {
  it('makes a template with only the parts the person picks', async () => {
    const t = setup();
    const user = userEvent.setup();
    render(
      t.wrap(<RuleWorkshop at={t.at} rule="hr_x" name="Landing" says="Follows movement." body={landing} />),
    );
    await user.click(screen.getByRole('button', { name: W.make.open }));
    const panel = await waitForEl('[data-home-workshop-maker]');
    const save = within(panel).getByRole('button', { name: W.make.save });
    expect((save as HTMLButtonElement).disabled).toBe(true);
    expect(within(panel).getByText(W.make.problems.empty)).toBeTruthy();
    const light = panel.querySelector('[data-home-workshop-slot="do.0.target"] select') as HTMLSelectElement;
    await user.selectOptions(light, 'new');
    expect((save as HTMLButtonElement).disabled).toBe(false);
    await user.click(save);
    expect(await within(panel).findByText(W.make.saved)).toBeTruthy();
    const sent = t.of('template.save')[0] as unknown as { params: { kind: string; param: string }[] };
    expect(sent.params.map((p) => p.kind)).toEqual(['target']);
  });

  it('checks what it would do, for its start and for its stop', async () => {
    const t = setup();
    const rule = t.fake.rules.create('Landing', landing);
    const user = userEvent.setup();
    render(t.wrap(<RuleWorkshop at={t.at} rule={rule} name="Landing" says="Follows." body={landing} />));
    await user.click(screen.getByRole('button', { name: W.dryRun.open }));
    const panel = await waitForEl('[data-home-workshop-dry]');
    expect(await within(panel).findByText(W.dryRun.would.off)).toBeTruthy();
    expect(within(panel).getByText('Landing light')).toBeTruthy();
    await user.click(within(panel).getByRole('button', { name: W.dryRun.stop }));
    await waitFor(() =>
      expect(within(panel).getByRole('button', { name: W.dryRun.stop }).getAttribute('aria-pressed')).toBe(
        'true',
      ),
    );
    expect(t.of('dry_run').map((c) => (c as unknown as { part: string }).part)).toEqual(['do', 'until']);
    await user.keyboard('{Escape}');
    expect(screen.getByRole('button', { name: W.dryRun.open })).toBeTruthy();
  });

  it('says who a run’s messages reached, and why a run was skipped, in Dutch too', async () => {
    const t = setup({ locale: 'nl' });
    const body = {
      ...landing,
      do: [
        {
          do: 'notify',
          to: { everyone: true },
          title: 'Iedereen weg',
          says: 'Het huis is leeg.',
          urgent: false,
        },
      ],
      until: null,
    } as HomeStepsBody;
    const rule = t.fake.rules.create('Weg', body);
    const user = userEvent.setup();
    render(
      t.wrap(
        <>
          <RunDeliveries at={t.at} rule={rule} run={LEFT_RUN} time="08:41" />
          <RuleSkipped at={t.at} rule={rule} body={body} />
        </>,
      ),
    );
    await user.click(
      screen.getByRole('button', { name: NL.deliveries.openLabel.replace('{time}', '08:41') }),
    );
    const who = await waitForEl('[data-home-workshop-deliveries]');
    expect(within(who).getByText('Mara Okafor')).toBeTruthy();
    expect(within(who).getAllByText(/^niet verstuurd/).length).toBe(2);
    const skipped = await waitForEl('[data-home-workshop-skipped]');
    expect(within(skipped).getByText(NL.skipped.title)).toBeTruthy();
    await waitFor(() => expect(skipped.querySelectorAll('[data-home-workshop-skip]').length).toBe(1));
    await user.click(within(skipped).getByRole('button', { name: NL.skipped.more }));
    await waitFor(() => expect(skipped.querySelectorAll('[data-home-workshop-skip]').length).toBe(2));
  });
});

describe('a template’s manual override (2.32)', () => {
  const lengthName = `${W.hold.length} (${W.hold.minutes})`;

  it('chooses its length within the template’s bounds, waits while it doesn’t fit, and says what the review keeps', async () => {
    const t = setup({ minor: 32, hold: HOLD });
    const user = userEvent.setup();
    render(t.wrap(<HomeWorkshopArea />));
    await user.click(await screen.findByRole('button', { name: 'Use Light on movement' }));
    const panel = await waitForEl('[data-home-workshop-use]');
    await user.selectOptions(
      await within(panel).findByRole('combobox', { name: 'Movement sensor' }),
      'landing-motion.present',
    );
    await user.selectOptions(within(panel).getByRole('combobox', { name: 'Light' }), 'landing-light.on');
    const hold = panel.querySelector('[data-home-workshop-use-hold]') as HTMLElement;
    expect(within(hold).getByText(HOLD.name)).toBeTruthy();
    const length = within(hold).getByRole('spinbutton', { name: lengthName }) as HTMLInputElement;
    expect(length.value).toBe('15');
    const review = within(panel).getByRole('button', { name: W.use.review }) as HTMLButtonElement;
    await user.clear(length);
    await user.type(length, '500');
    expect(review.disabled).toBe(true);
    expect(within(hold).getByRole('alert')).toBeTruthy();
    expect(length.getAttribute('aria-invalid')).toBe('true');
    await user.clear(length);
    await user.type(length, '30');
    expect(review.disabled).toBe(false);
    await user.click(review);
    const kept = await waitForEl('[data-home-workshop-use-hold-reviewed]');
    expect(kept.textContent?.startsWith(`${HOLD.name}: 30`)).toBe(true);
    expect(t.of('instantiate').at(-1)).toMatchObject({ hold: 1800 });
  });

  it('is offered when making a template only on a Home box at 2.32, and saved as shown', async () => {
    const older = setup({ minor: 31 });
    const user = userEvent.setup();
    const first = render(
      older.wrap(<RuleWorkshop at={older.at} rule="hr_x" name="Landing" says="Follows." body={landing} />),
    );
    await user.click(screen.getByRole('button', { name: W.make.open }));
    await waitForEl('[data-home-workshop-maker]');
    expect(screen.queryByRole('checkbox', { name: W.hold.offer })).toBeNull();
    first.unmount();

    const t = setup({ minor: 32 });
    render(t.wrap(<RuleWorkshop at={t.at} rule="hr_x" name="Landing" says="Follows." body={landing} />));
    await user.click(screen.getByRole('button', { name: W.make.open }));
    const panel = await waitForEl('[data-home-workshop-maker]');
    await user.click(within(panel).getByRole('checkbox', { name: W.hold.offer }));
    const draft = panel.querySelector('[data-home-workshop-hold-draft]') as HTMLElement;
    expect((within(draft).getByRole('textbox', { name: W.hold.name }) as HTMLInputElement).value).toBe(
      W.hold.namePlaceholder,
    );
    await user.selectOptions(
      panel.querySelector('[data-home-workshop-slot="do.0.target"] select') as HTMLSelectElement,
      'new',
    );
    await user.click(within(panel).getByRole('button', { name: W.make.save }));
    expect(await within(panel).findByText(W.make.saved)).toBeTruthy();
    expect(t.of('template.save').at(-1)).toMatchObject({
      hold: { name: W.hold.namePlaceholder, seconds: 900, min: 0, max: 3600, scope: 'device' },
    });
  });
});

function waitForEl(selector: string) {
  return waitFor(() => {
    const found = document.querySelector(selector);
    if (!found) throw new Error(`no ${selector} yet`);
    return found as HTMLElement;
  });
}
