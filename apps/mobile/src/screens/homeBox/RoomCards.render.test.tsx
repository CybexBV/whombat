/**
 * A room's cards on the phone (`RoomCards`): what each card draws from the shared view and what its controls send, the
 * room's All off asking first, arranging the cards and keeping only their order, and choosing another room from the
 * dusk header. The cards come from hand-made views; the controls are a spy.
 */
import type {
  HomeControlTarget,
  HomeRoomCardView,
  HomeRoomRowView,
  HomeStepperView,
  HomeStopView,
} from '@whombat/client/home-box';
import { homeBoxWords } from '@whombat/client/home-box';
import { Alert } from 'react-native';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { memoryStore } from '../../lib/kv';
import { renderOnPhone } from '../../test/render';
import type { HomeControls } from './controls';
import { RoomBanner, RoomCards } from './RoomCards';

const stored = memoryStore();

const run = vi.fn(async () => {});
vi.mock('./QuickAccess', () => ({ useHomeQuickHere: () => ({}) }));
vi.mock('@whombat/client/home-box-app/react', async (original) => ({
  ...(await original<typeof import('@whombat/client/home-box-app/react')>()),
  useHomeLightsOff: () => ({ last: null, run, clear: () => {} }),
}));

const W = homeBoxWords('en').room;
const o = { locale: 'en' };

const target = (device: string, control: string): HomeControlTarget =>
  ({
    device,
    control,
    value: `${device}.${control}`,
    range: { kind: 'number', min: 0, max: 100, step: 1 },
  }) as never;

function row(id: string, name: string, more: Partial<HomeRoomRowView> = {}): HomeRoomRowView {
  return {
    id,
    name,
    maker: 'knx',
    brand: 'knx',
    where: 'KNX 1/1/4',
    value: 'On',
    sub: null,
    off: false,
    differs: false,
    controls: null,
    health: null,
    kind: 'light',
    dial: null,
    blind: null,
    ...more,
  } as HomeRoomRowView;
}

function controlsOf(more: Partial<NonNullable<HomeRoomRowView['controls']>>) {
  return {
    toggle: null,
    stop: null,
    slot: null,
    colour: null,
    warmth: null,
    line: null,
    note: null,
    drawn: [],
    ...more,
  };
}

const stepper = (want: number | null): HomeStepperView => ({
  kind: 'stepper',
  target: target('thermo', 'set-to'),
  label: 'Thermostat set to',
  disabled: false,
  disabledWhy: null,
  range: { kind: 'number', min: 15, max: 25, step: 0.5, unit: '°C' },
  now: 21,
  want,
  lowerLabel: 'Lower the target temperature',
  raiseLabel: 'Raise the target temperature',
  textOf: (n) => `${n.toFixed(1)} °C`,
});

const stop = (device: string, moving = false): HomeStopView => ({
  target: target(device, 'move'),
  word: 'stop',
  label: `Stop ${device}`,
  disabled: false,
  disabledWhy: null,
  moving,
});

const thermostat = (want: number | null = null): HomeRoomCardView => ({
  kind: 'thermostat',
  title: 'Thermostat',
  sub: null,
  readings: [],
  rows: [
    row('thermo', 'Thermostat', {
      kind: 'climate',
      value: '20.4 °C',
      dial: { temperature: '20.4', current: 0.54, target: 0.6, min: '15°', max: '25°', heating: 'Heating' },
      controls: controlsOf({ slot: stepper(want) }) as never,
    }),
  ],
});

const blinds = (n: 1 | 2): HomeRoomCardView => ({
  kind: 'blinds',
  title: 'Blinds',
  sub: n === 2 ? '2 windows' : null,
  readings: [],
  rows: (n === 2 ? ['garden', 'street'] : ['garden']).map((id, i) =>
    row(id, id === 'garden' ? 'Garden blind' : 'Street blind', {
      kind: 'blind',
      value: '40 % closed',
      blind: {
        closed: 40,
        open: { target: target(id, 'move'), value: 'open', disabled: false, label: `Open ${id}` },
        close: { target: target(id, 'move'), value: 'close', disabled: i === 1, label: `Close ${id}` },
      },
      controls: controlsOf({ stop: stop(id, i === 0) }) as never,
    }),
  ),
});

const lights: HomeRoomCardView = {
  kind: 'lights',
  title: 'Lights',
  lights: { on: 1, names: ['Floor lamp'], allOff: 'enabled' },
  sub: '1 on',
  readings: [],
  rows: [
    row('lamp', 'Floor lamp', { value: 'On · 65 %' }),
    row('ceiling', 'Ceiling', { value: 'Off', off: true }),
  ],
};

const readings: HomeRoomCardView = {
  kind: 'readings',
  title: 'Room readings',
  sub: null,
  readings: [{ label: 'Humidity', value: '46 %' }],
  rows: [],
};

const empty: HomeRoomCardView = { kind: 'power', title: 'Power', sub: null, readings: [], rows: [] };

function spyControls() {
  return { tap: vi.fn(), step: vi.fn(), drag: vi.fn(), release: vi.fn() } as unknown as HomeControls & {
    tap: ReturnType<typeof vi.fn>;
    step: ReturnType<typeof vi.fn>;
  };
}

async function draw(cards: HomeRoomCardView[], controls = spyControls()) {
  const onOpen = vi.fn();
  const screen = await renderOnPhone(
    <RoomCards
      cards={cards}
      room="living"
      roomName="Living room"
      controls={controls}
      o={o}
      onOpen={onOpen}
      store={stored}
    />,
  );
  await screen.settle();
  const cardOrder = () =>
    screen
      .all('View')
      .map((n) => String(n.props.testID ?? ''))
      .filter((id) => id.startsWith('room-card-'));
  const button = (label: string) => screen.buttons().find((b) => b.label === label);
  return { screen, controls, onOpen, cardOrder, button };
}

beforeEach(() => {
  stored.data.clear();
  run.mockClear();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('a room’s cards on the phone', () => {
  it('draws the thermostat’s dial, says it heats, and steps what it is set to', async () => {
    const { screen, controls, button } = await draw([thermostat()]);
    const labels = screen.all('View').map((n) => n.props.accessibilityLabel);
    expect(labels).toContain(`${W.now} 20.4 °C`);
    expect(screen.texts()).toContain('Heating');
    expect(screen.texts()).toContain(W.target);
    await button('Raise the target temperature')?.press();
    expect(controls.step).toHaveBeenCalledWith(expect.objectContaining({ control: 'set-to' }), 21, 1);
    await screen.unmount();
  });

  it('only sends an unreported target after the person confirms the new temperature', async () => {
    const card = thermostat();
    const row = card.rows[0];
    if (!row?.dial) throw new Error('missing dial');
    row.dial.target = null;
    row.dial.draft = { ...stepper(null), initial: 20.5 };
    row.controls = null;
    const { screen, controls, button } = await draw([card]);
    expect(screen.texts()).not.toContain(W.target);
    await button(W.chooseTemperature)?.press();
    await button('Raise the target temperature')?.press();
    await button(W.cancel)?.press();
    await button(W.chooseTemperature)?.press();
    await button('Lower the target temperature')?.press();
    expect(controls.step).not.toHaveBeenCalled();
    expect(controls.tap).not.toHaveBeenCalled();
    await button(W.applyTarget)?.press();
    expect(controls.tap).toHaveBeenCalledWith(row.dial.draft.target, 20);
    await screen.unmount();
  });

  it('shows a waiting setting as asked, busy, until the thermostat reports it', async () => {
    const { screen } = await draw([thermostat(22.5)]);
    const figure = screen
      .all('View')
      .find((n) => n.props.accessibilityLabel === 'Thermostat set to, 22.5 °C');
    expect(figure?.props.accessibilityState?.busy).toBe(true);
    await screen.unmount();
  });

  it('draws one blind’s window as far down as it reports, and sends Open, Stop and Close', async () => {
    const { screen, controls, button } = await draw([blinds(1)]);
    const blind = screen.all('View').find((n) => n.props.testID === 'room-window-blind');
    expect(blind?.props.style).toEqual(expect.objectContaining({ height: '40%' }));
    expect(screen.texts()).toEqual(expect.arrayContaining([W.open, W.stop, W.close]));
    await button('Open garden')?.press();
    expect(controls.tap).toHaveBeenLastCalledWith(expect.objectContaining({ device: 'garden' }), 'open');
    await button('Stop garden')?.press();
    expect(controls.tap).toHaveBeenLastCalledWith(expect.objectContaining({ device: 'garden' }), 'stop');
    await screen.unmount();
  });

  it('puts several blinds in compact rows, each with its own Stop, and no window', async () => {
    const { screen, controls, button } = await draw([blinds(2)]);
    expect(screen.all('View').some((n) => n.props.testID === 'room-window-blind')).toBe(false);
    expect(button('Stop garden')).toBeDefined();
    expect(button('Stop street')).toBeDefined();
    expect(button('Close street')?.disabled).toBe(true);
    await button('Stop street')?.press();
    expect(controls.tap).toHaveBeenLastCalledWith(expect.objectContaining({ device: 'street' }), 'stop');
    expect(screen.texts()).toContain('2 windows');
    await screen.unmount();
  });

  it('asks before the room’s All off, naming the room, and switches off only when told', async () => {
    const asked = vi.spyOn(Alert, 'alert');
    const { screen, button } = await draw([lights]);
    expect(screen.texts()).toContain(W.allOff);
    const allOff = screen.buttons().find((b) => b.label.includes('Living room'));
    await allOff?.press();
    expect(asked).toHaveBeenCalledTimes(1);
    const [title, line, choices] = asked.mock.calls[0] as [
      string,
      string,
      { text: string; onPress?: () => void }[],
    ];
    expect(title).toContain('Living room');
    expect(line).toContain('Floor lamp');
    expect(line).not.toContain('Ceiling');
    expect(run).not.toHaveBeenCalled();
    await act(async () => {
      choices.find((c) => c.text === W.switchOff)?.onPress?.();
    });
    expect(run).toHaveBeenCalledWith({ room: 'living' });
    // A row opens its device.
    expect(button('Floor lamp')).toBeDefined();
    await screen.unmount();
  });

  it('leaves out an empty card, and offers no arranging for a single card', async () => {
    const { screen, cardOrder } = await draw([readings, empty]);
    expect(cardOrder()).toEqual(['room-card-readings']);
    expect(screen.texts()).not.toContain(W.arrange);
    await screen.unmount();
  });

  it('arranges the cards and keeps only their order on the phone', async () => {
    const { screen, cardOrder, button } = await draw([lights, thermostat(), readings]);
    expect(cardOrder()).toEqual(['room-card-thermostat', 'room-card-lights', 'room-card-readings']);
    await button(W.arrange)?.press();
    expect(button(`${W.up}, Thermostat`)?.disabled).toBe(true);
    await button(`${W.pin}, Room readings`)?.press();
    expect(cardOrder()).toEqual(['room-card-readings', 'room-card-thermostat', 'room-card-lights']);
    await button(`${W.down}, Thermostat`)?.press();
    expect(cardOrder()).toEqual(['room-card-readings', 'room-card-lights', 'room-card-thermostat']);
    const saved = JSON.parse(stored.data.get('whombat.room-card-order') ?? 'null') as string[];
    // Kinds this room lacks keep their places in the saved order.
    expect(saved.filter((k) => ['readings', 'lights', 'thermostat'].includes(k))).toEqual([
      'readings',
      'lights',
      'thermostat',
    ]);
    await button(W.reset)?.press();
    expect(cardOrder()).toEqual(['room-card-thermostat', 'room-card-lights', 'room-card-readings']);
    expect(stored.data.has('whombat.room-card-order')).toBe(false);
    await button(W.done)?.press();
    expect(button(`${W.up}, Lights`)).toBeUndefined();
    await screen.unmount();
  });
});

describe('the room’s dusk header', () => {
  it('chooses another room of the same Home box from the room’s name', async () => {
    const onRoom = vi.fn();
    const screen = await renderOnPhone(
      <RoomBanner
        art="living"
        name="Living room"
        floor="Ground floor"
        devices="6 devices"
        header={{ tone: 'ok', state: 'Home box connected', live: 'Live', counts: null }}
        rooms={[
          { id: 'living', name: 'Living room', floor: 'Ground floor' },
          { id: 'bedroom', name: 'Bedroom', floor: 'First floor' },
        ]}
        current="living"
        onRoom={onRoom}
        o={o}
      />,
    );
    expect(screen.texts()).toEqual(expect.arrayContaining(['Ground floor', 'Live', 'Living room']));
    await screen
      .buttons()
      .find((b) => b.label === `Living room, ${W.chooseRoom}`)
      ?.press();
    await screen
      .buttons()
      .find((b) => b.label === 'Bedroom')
      ?.press();
    expect(onRoom).toHaveBeenCalledWith('bedroom');
    await screen.unmount();
  });
});
