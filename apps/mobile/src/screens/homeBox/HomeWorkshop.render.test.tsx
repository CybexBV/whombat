/**
 * The routine workshop on the phone (Home API 2.21), drawn by the real shared hooks against the stand-in workshop
 * (`createFakeWorkshop`, whose every answer is read through the contract's schema): who sees it, Templates with remove
 * and undo, using a template through its review to an automation saved off, making a template with only the parts the
 * person picks, the dry run of an automation, who a run's messages reached and its skipped runs, in Dutch too; from 2.32
 * a template's manual override, made and chosen within its bounds. The app's own pick menus are native, so a pick goes
 * through the hook the screen draws, as Copy to another room's does.
 */
import { homeEditorChoices, NO_RULE_NAMES } from '@whombat/client/home-box';
import { type HomeAppApi, type HomeStepsBody, homeWorkshopWords } from '@whombat/client/home-box-app';
import { createFakeWorkshop } from '@whombat/client/home-box-app/fake';
import * as homeReact from '@whombat/client/home-box-app/react';
import { Alert } from 'react-native';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderOnPhone } from '../../test/render';
import {
  HomeRuleSkipped,
  HomeRuleWorkshop,
  HomeRunDeliveries,
  HomeWorkshopTemplates,
  homeWorkshopHere,
} from './HomeWorkshop';
import type { HomeRulesHere } from './rulesHere';

vi.mock('../../ui/haptics', () => ({ haptic: vi.fn() }));
// The pickers' page frame is every page's; drawn plainly here.
vi.mock('../../ui/headers', () => ({
  BackBar: () => null,
  Screen: ({ children }: { children: unknown }) => children,
}));
vi.mock('../../ui/screenBottom', () => ({ useBottomRoom: () => 0 }));
// The devices and values a choice can take: the landing's, without the app's data layer.
vi.mock('./rulesHere', () => ({ useHomeEditorChoices: () => CHOICES, useHomeRulesHere: () => null }));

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
  ] as never,
  [{ id: 'landing', name: 'Landing' }],
);

const W = homeWorkshopWords('en');
const NL = homeWorkshopWords('nl');
const LEFT_RUN = 'hn_everyoneleavesru';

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

function rulesHere(
  options: { minor?: number; may?: boolean; route?: string; review?: boolean; hold?: typeof HOLD } = {},
) {
  const fake = createFakeWorkshop({
    now: () => new Date(),
    name: (value) => (value === 'landing-light.on' ? 'Landing light' : null),
  });
  const calls: { action: string }[] = [];
  const app: HomeAppApi = {
    call: (async (name: string, input: { action: string }) => {
      expect(name).toBe('rules.workshop');
      calls.push(input);
      const answer = fake.answer(input as never);
      return options.hold ? withHold(input, answer, options.hold) : answer;
    }) as HomeAppApi['call'],
    ...(options.review === false ? {} : { reviewSession: () => () => true }),
  };
  const rules = {
    scope: {
      box: 'box-1',
      state: {
        phase: 'open',
        route: options.route ?? 'home_network',
        you: { person: 'hp_maraokaforaaaaaa' },
      },
    },
    app,
    role: 'owner',
    minor: options.minor ?? 21,
    may: options.may ?? true,
    home: 'Home',
  } as unknown as HomeRulesHere;
  return { fake, calls, rules, of: (action: string) => calls.filter((c) => c.action === action) };
}

function hereOf(rules: HomeRulesHere, locale = 'en') {
  const at = homeWorkshopHere(rules, { locale }, NO_RULE_NAMES);
  if (!at) throw new Error('no workshop');
  return at;
}

async function draw(node: React.ReactNode, locale = 'en') {
  const screen = await renderOnPhone(node, { locale });
  await screen.settle();
  await screen.settle();
  const button = (label: string) => {
    const found = screen.buttons().find((b) => b.label === label);
    if (!found)
      throw new Error(
        `no button ${label}: ${screen
          .buttons()
          .map((b) => b.label)
          .join(', ')}`,
      );
    return found;
  };
  const press = async (label: string) => {
    await button(label).press();
    await screen.settle();
    await screen.settle();
  };
  return { ...screen, button, press, text: () => screen.texts().join(' ') };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('who sees the workshop on the phone', () => {
  it('is for owners and admins in their own session at 2.21, never through a Whombat', () => {
    expect(homeWorkshopHere(rulesHere().rules, {}, NO_RULE_NAMES)).not.toBeNull();
    expect(homeWorkshopHere(rulesHere({ route: 'own_link' }).rules, {}, NO_RULE_NAMES)).not.toBeNull();
    expect(homeWorkshopHere(rulesHere({ route: 'whombat' }).rules, {}, NO_RULE_NAMES)).toBeNull();
    expect(homeWorkshopHere(rulesHere({ minor: 20 }).rules, {}, NO_RULE_NAMES)).toBeNull();
    expect(homeWorkshopHere(rulesHere({ may: false }).rules, {}, NO_RULE_NAMES)).toBeNull();
    expect(homeWorkshopHere(rulesHere({ review: false }).rules, {}, NO_RULE_NAMES)).toBeNull();
    expect(homeWorkshopHere(null, {}, NO_RULE_NAMES)).toBeNull();
  });
});

describe('Templates on the phone', () => {
  it('removes a household template after asking, and undoes it', async () => {
    const t = rulesHere();
    t.fake.answer({
      action: 'template.save',
      name: 'Porch',
      about: 'Porch light.',
      body: landing,
      params: [],
    });
    const alert = vi.spyOn(Alert, 'alert').mockImplementation((_title, _message, buttons) => {
      buttons?.find((b) => b.style === 'destructive')?.onPress?.();
    });
    const page = await draw(<HomeWorkshopTemplates at={hereOf(t.rules)} onOpenRule={vi.fn()} />);
    expect(page.text()).toContain('Light on movement');
    expect(page.buttons().some((b) => b.label === 'Remove Light on movement')).toBe(false);
    await page.press('Remove Porch');
    expect(alert).toHaveBeenCalledWith(
      'Remove the template “Porch”?',
      W.templates.removeNote,
      expect.any(Array),
    );
    expect(page.text()).toContain('Template “Porch” removed.');
    expect(t.fake.templates.size).toBe(1);
    await page.press(W.common.undo);
    expect(page.text()).toContain(W.make.undone);
    expect(t.fake.templates.size).toBe(2);
    await page.unmount();
  });

  it('uses a template through its review to an automation saved off, and undoes it', async () => {
    const t = rulesHere();
    type Use = ReturnType<typeof homeReact.useHomeTemplateUse>;
    let flow: Use | null = null;
    const real = homeReact.useHomeTemplateUse;
    vi.spyOn(homeReact, 'useHomeTemplateUse').mockImplementation((...args) => {
      flow = real(...args);
      return flow;
    });
    const opened = vi.fn();
    const page = await draw(<HomeWorkshopTemplates at={hereOf(t.rules)} onOpenRule={opened} />);
    await page.press('Use Light on movement');
    expect(page.text()).toContain('Choose Movement sensor, Light.');
    expect(page.button(W.use.review).disabled).toBe(true);
    await act(async () => {
      (flow as unknown as Use).setAnswer('movement', { kind: 'source', value: 'landing-motion.present' });
    });
    await act(async () => {
      (flow as unknown as Use).setAnswer('light', { kind: 'target', value: 'landing-light.on' });
    });
    await page.press(W.use.review);
    expect(page.text()).toContain(W.dryRun.would.not_met);
    expect(page.text()).toContain(W.dryRun.nothingSent);
    expect(page.text()).toContain(W.common.expires);
    await page.press(W.use.save);
    expect(page.text()).toContain(W.use.saved);
    expect(t.of('instance.save')).toHaveLength(1);
    await page.press(W.use.openRule);
    expect(opened).toHaveBeenCalledWith(expect.stringMatching(/^hr_/));
    await page.press(W.common.undo);
    expect(page.text()).toContain(W.use.undone);
    await page.unmount();
  });

  it('cancels a review it leaves', async () => {
    const t = rulesHere();
    type Use = ReturnType<typeof homeReact.useHomeTemplateUse>;
    let flow: Use | null = null;
    const real = homeReact.useHomeTemplateUse;
    vi.spyOn(homeReact, 'useHomeTemplateUse').mockImplementation((...args) => {
      flow = real(...args);
      return flow;
    });
    const page = await draw(<HomeWorkshopTemplates at={hereOf(t.rules)} onOpenRule={vi.fn()} />);
    await page.press('Use Light on movement');
    await act(async () => {
      (flow as unknown as Use).setAnswer('movement', { kind: 'source', value: 'landing-motion.present' });
    });
    await act(async () => {
      (flow as unknown as Use).setAnswer('light', { kind: 'target', value: 'landing-light.on' });
    });
    await page.press(W.use.review);
    expect(t.fake.reviews.size).toBe(1);
    await page.press(W.common.close);
    expect(t.of('cancel')).toHaveLength(1);
    expect(t.fake.reviews.size).toBe(0);
    await page.unmount();
  });
});

describe('An automation’s page on the phone', () => {
  it('makes a template with only the parts the person picks', async () => {
    const t = rulesHere();
    type Maker = ReturnType<typeof homeReact.useHomeTemplateMaker>;
    let flow: Maker | null = null;
    const real = homeReact.useHomeTemplateMaker;
    vi.spyOn(homeReact, 'useHomeTemplateMaker').mockImplementation((...args) => {
      flow = real(...args);
      return flow;
    });
    const page = await draw(
      <HomeRuleWorkshop
        at={hereOf(t.rules)}
        rule="hr_x"
        name="Landing"
        says="Follows movement."
        body={landing}
      />,
    );
    await page.press(W.make.open);
    expect(page.text()).toContain(W.make.problems.empty);
    expect(page.button(W.make.save).disabled).toBe(true);
    await act(async () => {
      (flow as unknown as Maker).bind('do.0.target', 'new');
    });
    expect(page.button(W.make.save).disabled).toBe(false);
    await page.press(W.make.save);
    expect(page.text()).toContain(W.make.saved);
    const sent = t.of('template.save')[0] as unknown as { params: { kind: string }[] };
    expect(sent.params.map((p) => p.kind)).toEqual(['target']);
    await page.unmount();
  });

  it('checks what it would do when it starts and when it stops', async () => {
    const t = rulesHere();
    const rule = t.fake.rules.create('Landing', landing);
    const page = await draw(
      <HomeRuleWorkshop at={hereOf(t.rules)} rule={rule} name="Landing" says="Follows." body={landing} />,
    );
    await page.press(W.dryRun.open);
    expect(page.text()).toContain(W.dryRun.would.off);
    expect(page.text()).toContain('Landing light');
    await page.press(W.dryRun.stop);
    expect(t.of('dry_run').map((c) => (c as unknown as { part: string }).part)).toEqual(['do', 'until']);
    await page.press(W.common.close);
    expect(page.buttons().some((b) => b.label === W.dryRun.open)).toBe(true);
    await page.unmount();
  });

  it('says who a run’s messages reached and why runs were skipped, in Dutch', async () => {
    const t = rulesHere();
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
    const at = hereOf(t.rules, 'nl');
    const page = await draw(
      <>
        <HomeRunDeliveries at={at} rule={rule} run={LEFT_RUN} time="08:41" />
        <HomeRuleSkipped at={at} rule={rule} body={body} />
      </>,
      'nl',
    );
    await page.press(NL.deliveries.openLabel.replace('{time}', '08:41'));
    expect(page.text()).toContain('Mara Okafor');
    expect(page.texts().filter((line) => line.startsWith('niet verstuurd'))).toHaveLength(2);
    expect(page.text()).toContain(NL.skipped.title);
    await page.press(NL.skipped.more);
    expect(t.of('skipped')).toHaveLength(2);
    await page.unmount();
  });
});

describe('a template’s manual override on the phone (2.32)', () => {
  const lengthLabel = `${W.hold.length} (${W.hold.minutes})`;

  it('chooses its length within the template’s bounds, waits while it doesn’t fit, and says what the review keeps', async () => {
    const t = rulesHere({ minor: 32, hold: HOLD });
    type Use = ReturnType<typeof homeReact.useHomeTemplateUse>;
    let flow: Use | null = null;
    const real = homeReact.useHomeTemplateUse;
    vi.spyOn(homeReact, 'useHomeTemplateUse').mockImplementation((...args) => {
      flow = real(...args);
      return flow;
    });
    const page = await draw(<HomeWorkshopTemplates at={hereOf(t.rules)} onOpenRule={vi.fn()} />);
    await page.press('Use Light on movement');
    await act(async () => {
      (flow as unknown as Use).setAnswer('movement', { kind: 'source', value: 'landing-motion.present' });
    });
    await act(async () => {
      (flow as unknown as Use).setAnswer('light', { kind: 'target', value: 'landing-light.on' });
    });
    expect(page.text()).toContain(HOLD.name);
    const length = () => page.all('TextInput').find((n) => n.props.accessibilityLabel === lengthLabel);
    expect(length()?.props.value).toBe('15');
    // The field's hint says what it leaves alone, until a length that doesn't fit says why instead.
    expect(length()?.props.accessibilityHint).toBe(W.hold.device);
    await act(async () => length()?.props.onChangeText('500'));
    expect(page.button(W.use.review).disabled).toBe(true);
    expect(length()?.props.accessibilityHint).not.toBe(W.hold.device);
    expect(length()?.props.value).toBe('500');
    await act(async () => length()?.props.onChangeText('30'));
    expect(page.button(W.use.review).disabled).toBe(false);
    await page.press(W.use.review);
    expect(t.of('instantiate').at(-1)).toMatchObject({ hold: 1800 });
    expect(page.texts()).toContainEqual(expect.stringMatching(new RegExp(`^${HOLD.name}: 30`)));
    await page.press(W.common.close);
    await page.unmount();
  });

  it('is offered when making a template only on a Home box at 2.32, and saved as shown', async () => {
    for (const minor of [31, 32]) {
      const t = rulesHere({ minor });
      type Maker = ReturnType<typeof homeReact.useHomeTemplateMaker>;
      let flow: Maker | null = null;
      const real = homeReact.useHomeTemplateMaker;
      const spy = vi.spyOn(homeReact, 'useHomeTemplateMaker').mockImplementation((...args) => {
        flow = real(...args);
        return flow;
      });
      const page = await draw(
        <HomeRuleWorkshop at={hereOf(t.rules)} rule="hr_x" name="Landing" says="Follows." body={landing} />,
      );
      await page.press(W.make.open);
      const offer = () =>
        page.all('Pressable').find((n) => n.props.accessibilityLabel === W.hold.offer && n.props.onPress);
      if (minor === 31) {
        expect(offer()).toBeUndefined();
      } else {
        await act(async () => offer()?.props.onPress({}));
        await act(async () => {
          (flow as unknown as Maker).bind('do.0.target', 'new');
        });
        await page.press(W.make.save);
        expect(t.of('template.save').at(-1)).toMatchObject({
          hold: { name: W.hold.namePlaceholder, seconds: 900, min: 0, max: 3600, scope: 'device' },
        });
      }
      await page.unmount();
      spy.mockRestore();
    }
  });
});
