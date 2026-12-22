/**
 * Buttons and switching a room off on the phone (Home API 2.54), over the made-up Home box: a push heard while the sheet
 * is open becomes the start, a scene key takes a number, what goes off with a room is changed in its sheet, and a
 * button's page starts an automation with that button. An older Home box shows none of it.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import {
  type HomeButtonRow,
  type HomeDoForm,
  type HomeWhenForm,
  homeBlankDo,
  homeBlankWhen,
  homeButtonChoices,
  homeEditorChoices,
  homeRuleEditorWords,
} from '@whombat/client/home-box';
import { createFakeHomeApp } from '@whombat/client/home-box-app/fake';
import { makeHomeBoxQueryClient, useHomeButtonStartTaken } from '@whombat/client/home-box-app/react';
import { type ReactNode, useState } from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderOnPhone } from '../../test/render';
import { HomeButtonCard } from './HomeButtonCard';
import { OpenConnectors, RoomOffHere } from './HomeRuleEditorButtons';
import { DoRows, WhenRows } from './HomeRuleEditorParts';

vi.mock('../../ui/haptics', () => ({ haptic: vi.fn() }));
// The page's frame is every page's, and pulls in the app's navigation, which a test doesn't load.
vi.mock('../../ui/headers', () => ({
  BackBar: () => null,
  Screen: ({ children }: { children: ReactNode }) => children,
}));
vi.mock('../../ui/screenBottom', () => ({ useBottomRoom: () => 0 }));
const go = { push: vi.fn() };
const rules = vi.hoisted(() => ({ now: null as unknown }));
vi.mock('./rulesHere', () => ({ useHomeRulesHere: () => rules.now }));

const E = homeRuleEditorWords('en');
const ROOMS = [
  { id: 'kitchen', name: 'Kitchen' },
  { id: 'study', name: 'Study' },
];
const REMOTE = { value: 'study-remote.button-1' };

type Drawn = Awaited<ReturnType<typeof renderOnPhone>>;
let drawn: Drawn | null = null;
afterEach(async () => {
  await drawn?.unmount();
  drawn = null;
  go.push.mockClear();
});

async function world(minor = 54) {
  const fake = createFakeHomeApp({ buttons: true, buttonHeardMs: null });
  rules.now = {
    app: fake.session,
    minor,
    may: true,
    scope: { box: fake.box, connection: fake.connection },
  };
  const rows = (await fake.session.call('buttons', {})).buttons as HomeButtonRow[];
  const choices = {
    ...homeEditorChoices([], ROOMS),
    allRooms: ROOMS,
    buttons: homeButtonChoices(rows, ROOMS),
  };
  const qc = makeHomeBoxQueryClient();
  const draw = async (page: ReactNode) => {
    drawn = await renderOnPhone(<QueryClientProvider client={qc}>{page}</QueryClientProvider>);
    return drawn;
  };
  return { fake, choices, qc, draw };
}

const text = (screen: Drawn) => JSON.stringify(screen.all('Text').map((t) => t.props.children));
const press = async (screen: Drawn, label: string) => {
  const button = screen.buttons().find((b) => b.label === label);
  if (!button) throw new Error(`no “${label}” among ${screen.buttons().map((b) => b.label)}`);
  await act(async () => button.press());
};
/** Lets the made-up Home box answer. */
const answered = () => act(async () => new Promise((done) => setTimeout(done, 20)));

describe('the start on a button', () => {
  it('takes the button someone pushes', async () => {
    const { fake, choices, draw } = await world();
    const changed = vi.fn();
    function When() {
      const [when, setWhen] = useState<HomeWhenForm>(homeBlankWhen('button'));
      return (
        <WhenRows
          when={when}
          onChange={(next) => {
            setWhen(next);
            changed(next);
          }}
          choices={choices}
          w={E}
          locale="en"
        />
      );
    }
    const connectors = vi.fn();
    const screen = await draw(
      <OpenConnectors.Provider value={connectors}>
        <When />
      </OpenConnectors.Provider>,
    );
    await press(screen, E.find.open);
    await answered();
    await act(async () => fake.buttons.pressUnknown());
    await press(screen, E.find.add);
    expect(connectors).toHaveBeenCalledExactlyOnceWith({ address: '6/1/9', scene: null });
    await press(screen, E.find.open);
    await answered();
    await act(async () => fake.buttons.press(REMOTE, { is: 'long' }));
    expect(text(screen)).toContain('Study remote · Button 1');
    const use = screen.buttons().find((b) => b.label.includes('Study remote · Button 1') && b.label !== '');
    await act(async () => use?.press());
    expect(changed).toHaveBeenLastCalledWith({ on: 'button', button: REMOTE, press: { is: 'long' } });
  });
});

describe('the step that switches a room off', () => {
  it('says what goes off now and changes it in its sheet', async () => {
    const { choices, draw } = await world();
    const step: HomeDoForm = {
      ...homeBlankDo('room_off'),
      room: 'study',
      what: 'lights_and_devices',
    } as never;
    const screen = await draw(<DoRows step={step} onChange={() => {}} choices={choices} w={E} locale="en" />);
    await answered();
    expect(text(screen)).toContain('Desk lamp');
    expect(text(screen)).not.toContain('Screens');
    await press(screen, E.room.choose);
    await answered();
    const switches = () => screen.all('Switch');
    const of = (device: string) => switches().find((s) => s.props.testID === `home-room-off-${device}`);
    expect(of('study-router')?.props).toMatchObject({ value: false, disabled: true });
    await act(async () => of('study-screens')?.props.onValueChange?.(true));
    await answered();
    expect(of('study-screens')?.props.value).toBe(true);
  });

  it('is on the room’s page from 2.54 only', async () => {
    const { draw } = await world(53);
    const screen = await draw(<RoomOffHere room="study" roomName="Study" />);
    expect(screen.buttons()).toEqual([]);
  });
});

describe('a button’s page', () => {
  it('starts an automation with that button', async () => {
    const { fake, draw } = await world();
    let taken: unknown = null;
    function Taken() {
      taken = useHomeButtonStartTaken(fake.box, true);
      return null;
    }
    function Page() {
      const [made, setMade] = useState(false);
      return made ? (
        <Taken />
      ) : (
        <HomeButtonCard
          device="study-remote"
          back="Study"
          navigation={{
            push: ((...to: unknown[]) => {
              go.push(...to);
              setMade(true);
            }) as never,
          }}
          o={{ locale: 'en' }}
        />
      );
    }
    const screen = await draw(<Page />);
    await answered();
    await press(screen, E.page.makeFor.replace('{name}', 'Study remote · Button 1'));
    expect(go.push).toHaveBeenCalledWith('HomeRuleEdit', { back: 'Study', homeBox: fake.box });
    expect(taken).toEqual({ on: 'button', button: REMOTE, press: { is: 'short' } });
  });
});
