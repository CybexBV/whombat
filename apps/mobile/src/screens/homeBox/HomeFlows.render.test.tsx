/**
 * Flows and scripts on the phone (Home API 2.36), drawn by the real shared hooks against the stand-in Home box
 * (`createFakeFlows`, whose every answer is read through the contract's schema): who sees them, reading without a
 * connection, an edit checked by Home, reviewed whole and saved switched off, then undone; an unfinished flow that never
 * reaches Home; a saved flow tried; a script changed and one saved flows use; and Dutch. The app's own pick menus are
 * native, so the tests type and press what a person would, and leave the menus to the shared hooks' own tests.
 */
import { homeEditorChoices, NO_RULE_NAMES } from '@whombat/client/home-box';
import { type HomeAppApi, homeFlowsWords } from '@whombat/client/home-box-app';
import { createFakeFlows, FAKE_FLOW_REFS } from '@whombat/client/home-box-app/fake';
import { Alert } from 'react-native';
import type { ReactTestInstance } from 'react-test-renderer';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderOnPhone } from '../../test/render';
import { HomeFlowsArea, homeFlowsHere } from './HomeFlows';
import type { HomeRulesHere } from './rulesHere';

vi.mock('../../ui/haptics', () => ({ haptic: vi.fn() }));
vi.mock('../../ui/headers', () => ({
  BackBar: () => null,
  Screen: ({ children }: { children: unknown }) => children,
}));
vi.mock('../../ui/screenBottom', () => ({ useBottomRoom: () => 0 }));
// The devices and values a choice can take, the Home box's minor and who reads reviews, without the app's data layer.
vi.mock('./rulesHere', async () => {
  const { homeOperationReviewsMay, homeOperationReviewsSpoken } = await import(
    '@whombat/client/home-box-app'
  );
  return {
    useHomeEditorChoices: () => CHOICES,
    useHomeRulesHere: () => ({ minor: 36 }),
    useHomeDeviceNames: () => ({ names: new Map(), rows: [] }),
    homeOperationReviewsHere: (rules: { minor: number; role: never } | null) =>
      !!rules &&
      homeOperationReviewsSpoken({ major: 2, minor: rules.minor }) &&
      homeOperationReviewsMay(rules.role),
  };
});

const light = (id: string, name: string, room: string, roomName: string) => ({
  id,
  name,
  room,
  roomName,
  main: {
    id: `${id}.on`,
    name: 'Light',
    reading: { kind: 'on', on: false },
    range: { kind: 'on' },
    writable: true,
  },
  more: [],
});

const CHOICES = homeEditorChoices(
  [
    light('bedroom-lamp', 'Bedside lamp', 'bedroom', 'Bedroom'),
    light('kitchen-ceiling', 'Ceiling', 'kitchen', 'Kitchen'),
    light('kitchen-island', 'Island', 'kitchen', 'Kitchen'),
    light('kitchen-dining-table', 'Dining table', 'kitchen', 'Kitchen'),
    light('living-reading-lamp', 'Reading lamp', 'living-room', 'Living room'),
    {
      id: 'bathroom-thermostat',
      name: 'Thermostat',
      room: 'bathroom',
      roomName: 'Bathroom',
      main: {
        id: 'bathroom-thermostat.temperature',
        name: 'Temperature',
        reading: { kind: 'number', value: 22, unit: '°C' },
        writable: false,
      },
      more: [],
    },
  ] as never,
  [
    { id: 'bedroom', name: 'Bedroom' },
    { id: 'kitchen', name: 'Kitchen' },
    { id: 'living-room', name: 'Living room' },
    { id: 'bathroom', name: 'Bathroom' },
  ],
);

const W = homeFlowsWords('en');
const NL = homeFlowsWords('nl');

function rulesHere(options: { minor?: number; role?: 'owner' | 'admin' | 'member'; phase?: string } = {}) {
  const fake = createFakeFlows({ now: () => new Date() });
  const calls: { action?: string }[] = [];
  const app: HomeAppApi = {
    reviewSession: () => () => true,
    call: (async (name: string, input: { action?: string }) => {
      if (name === 'rules.flows') {
        calls.push(input);
        return fake.answer(input);
      }
      if (name === 'rules.operations') {
        const review = fake.review(input);
        if (review) return review;
      }
      throw new Error(`not in this test: ${name}`);
    }) as HomeAppApi['call'],
  };
  const role = options.role ?? 'owner';
  const rules = {
    scope: {
      box: 'box-1',
      state: {
        phase: options.phase ?? 'open',
        route: 'home_network',
        you: { person: 'hp_maraokaforaaaaaa' },
      },
    },
    app,
    role,
    minor: options.minor ?? 36,
    may: role !== 'member',
    home: 'Home',
  } as unknown as HomeRulesHere;
  return { fake, calls, rules, of: (action: string) => calls.filter((c) => c.action === action) };
}

function hereOf(rules: HomeRulesHere, locale = 'en') {
  const at = homeFlowsHere(rules, { locale, timeZone: 'Europe/Amsterdam' }, NO_RULE_NAMES);
  if (!at) throw new Error('no flows');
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
  const settle = async () => {
    await screen.settle();
    await screen.settle();
  };
  const press = async (label: string) => {
    await button(label).press();
    await settle();
  };
  const type = async (testID: string, text: string) => {
    const field = screen.all('TextInput').find((n: ReactTestInstance) => n.props.testID === testID);
    if (!field) throw new Error(`no field ${testID}`);
    await act(async () => {
      field.props.onChangeText(text);
    });
    await settle();
  };
  /** Waits for the review to be read whole before Save, as a person reads it. */
  const until = async (ok: () => boolean) => {
    for (let i = 0; i < 20 && !ok(); i++) await settle();
    expect(ok()).toBe(true);
  };
  return { ...screen, button, press, type, settle, until, text: () => screen.texts().join(' ') };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('who sees flows on the phone', () => {
  it('is for owners and admins from 2.36, by any route of their own session; changing waits for the connection', () => {
    const o = {};
    expect(homeFlowsHere(rulesHere({ role: 'member' }).rules, o, NO_RULE_NAMES)).toBeNull();
    expect(homeFlowsHere(rulesHere({ minor: 35 }).rules, o, NO_RULE_NAMES)).toBeNull();
    expect(homeFlowsHere(null, o, NO_RULE_NAMES)).toBeNull();
    expect(homeFlowsHere(rulesHere({ role: 'admin' }).rules, o, NO_RULE_NAMES)?.change).toBe(true);
    expect(homeFlowsHere(rulesHere({ phase: 'connecting' }).rules, o, NO_RULE_NAMES)?.change).toBe(false);
  });

  it('starts fresh when the person, connection or role changes on the same Home box', () => {
    const { rules } = rulesHere();
    const before = hereOf(rules).key;
    expect(hereOf(rulesHere({ phase: 'connecting' }).rules).key).not.toBe(before);
    expect(hereOf(rulesHere({ role: 'admin' }).rules).key).not.toBe(before);
    const state = rules.scope.state;
    if (state.phase !== 'open' || !state.you) throw new Error('missing person');
    const changed = {
      ...rules,
      scope: { ...rules.scope, state: { ...state, you: { ...state.you, person: 'hp_anotherownerabc' } } },
    };
    expect(hereOf(changed).key).not.toBe(before);
  });

  it('reads but changes nothing while the session isn’t connected', async () => {
    const t = rulesHere({ phase: 'connecting' });
    const page = await draw(<HomeFlowsArea at={hereOf(t.rules)} />);
    expect(page.text()).toContain(W.card.readOnly);
    expect(page.text()).toContain('Evening lights in turn');
    const labels = page.buttons().map((b) => b.label);
    expect(labels).not.toContain(W.card.new);
    expect(labels).not.toContain('Edit Evening lights in turn');
    expect(labels).not.toContain('Remove Light for a while');
    expect(labels).toContain('Try Evening lights in turn now');
    await page.unmount();
  });
});

describe('changing a flow on the phone', () => {
  it('checks the edit with Home, shows what changed and every effect, saves it switched off and undoes it', async () => {
    const t = rulesHere();
    const page = await draw(<HomeFlowsArea at={hereOf(t.rules)} />);
    await page.press('Edit Evening lights in turn');
    await page.type('home-flow-name', 'Evening lights, later');
    await page.until(() => !page.button(W.editor.check).disabled);
    await page.press(W.editor.check);

    expect(page.text()).toContain(W.review.changes);
    expect(page.text()).toContain('Evening lights, later');
    expect(page.all('View').some((n) => n.props.testID === 'home-flow-change-changed')).toBe(true);
    // Save waits for the review read whole.
    await page.until(() => !page.button(W.review.save).disabled);
    expect(t.of('save')).toHaveLength(0);
    await page.press(W.review.save);

    expect(page.text()).toContain(W.saved.flow);
    expect(page.text()).toContain(W.card.switchNote);
    expect(t.of('save')[0]).toMatchObject({ reviewed: expect.stringMatching(/^[0-9a-f]{32}$/) });
    expect(t.fake.flows().find((f) => f.rule === FAKE_FLOW_REFS.evening)).toMatchObject({
      name: 'Evening lights, later',
      on: false,
    });
    await page.press(W.saved.undo);
    expect(page.text()).toContain(W.saved.undone);
    expect(t.fake.flows().find((f) => f.rule === FAKE_FLOW_REFS.evening)?.name).toBe(
      'Evening lights in turn',
    );
    await page.unmount();
  });

  it('keeps an unfinished flow from Home and says what to fix', async () => {
    const t = rulesHere();
    const page = await draw(<HomeFlowsArea at={hereOf(t.rules)} />);
    await page.press(W.card.new);
    await page.press(W.editor.check);
    expect(page.text()).toContain(W.editor.problems);
    expect(page.text()).toContain(W.form.name);
    expect(page.all('View').some((n) => n.props.accessibilityRole === 'alert')).toBe(true);
    expect(t.of('draft')).toHaveLength(0);
    await page.unmount();
  });

  it('tries a saved flow without sending anything', async () => {
    const t = rulesHere();
    const page = await draw(<HomeFlowsArea at={hereOf(t.rules)} />);
    await page.press('Try Bathroom light after a warm shower now');
    await page.until(() => page.text().includes(W.dry.sent));
    expect(
      page.all('View').filter((n) => String(n.props.testID).startsWith('home-flow-dry-step-')).length,
    ).toBeGreaterThan(2);
    expect(t.of('dry_run')).toHaveLength(1);
    await page.unmount();
  });
});

describe('scripts on the phone', () => {
  it('changes a script saved flows use, keeping how it runs, and undoes it', async () => {
    const t = rulesHere();
    const page = await draw(<HomeFlowsArea at={hereOf(t.rules)} />);
    await page.press('Edit Light for a while');
    expect(page.text()).toContain(W.runs.inUse);
    expect(page.text()).toContain('Bathroom light after a warm shower');
    await page.type('home-script-name', 'Light for some minutes');
    await page.press(W.script.save);
    expect(page.text()).toContain(W.script.saved);
    expect(t.fake.scripts().find((s) => s.script === FAKE_FLOW_REFS.light)?.name).toBe(
      'Light for some minutes',
    );
    await page.press(W.saved.undo);
    expect(page.text()).toContain(W.script.undone);
    expect(t.fake.scripts().find((s) => s.script === FAKE_FLOW_REFS.light)?.name).toBe('Light for a while');
    await page.unmount();
  });

  it('keeps a script saved flows use, naming them', async () => {
    const t = rulesHere();
    const alert = vi.spyOn(Alert, 'alert').mockImplementation((_title, _message, buttons) => {
      buttons?.find((b) => b.style === 'destructive')?.onPress?.();
    });
    const page = await draw(<HomeFlowsArea at={hereOf(t.rules)} />);
    await page.press('Remove Light for a while');
    expect(alert).toHaveBeenCalledWith(
      'Remove the script “Light for a while”?',
      W.scripts.removeNote,
      expect.any(Array),
    );
    await page.settle();
    const receipt = page
      .all('View')
      .find((n) => String(n.props.testID).startsWith('home-flow-script-removed-'));
    expect(receipt).toBeTruthy();
    expect(page.text()).toMatch(/Bathroom light after a warm shower/);
    expect(t.fake.scripts()).toHaveLength(2);
    await page.unmount();
  });
});

describe('flows in Dutch', () => {
  it('says it all in Dutch', async () => {
    const t = rulesHere();
    const page = await draw(<HomeFlowsArea at={hereOf(t.rules, 'nl')} />, 'nl');
    expect(page.text()).toContain(NL.card.title);
    expect(page.text()).toContain(NL.scripts.sub);
    expect(page.buttons().map((b) => b.label)).toContain(NL.card.new);
    await page.unmount();
  });
});
