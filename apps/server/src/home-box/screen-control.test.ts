/**
 * End-to-end backend test for Control from Screens over a real Noise TCP Home link:
 * - Real `startFakeHomeBoxV2` enforcing `@whombat/home-api` `screenMayControl` and `unlock_first`.
 * - Real `HomeBoxService`, `WidgetResolver`, `homeboxScreenControl`, and `ScreenSessions`.
 * - Proves real per-screen ids/lock state/shown widgets (never `'screens'`), cross-room light switching,
 *   blind movement, climate setpoint changes, out-of-scope refusal, door lock/unlock enforcement (including
 *   when `lockedView === 'everything'`), and pause refusal.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  type DeskCalm,
  type DeskCalmView,
  type DeskGrid,
  type DeskLayout,
  type DeskWidgetView,
  deskLayoutWidgets,
} from '@whombat/core';
import { type ControlTarget, type HomeWidgetView, screenMayControl } from '@whombat/home-api';
import { HOME_API, type LinkFrame, type PeerIdString } from '@whombat/home-api/v2';

type LinkAskFrame = Extract<LinkFrame, { t: 'ask' }>;
type LinkAskResult = Extract<LinkFrame, { t: 'answer' }>['result'];

import { generateIdentity } from '@whombat/secure-channel';
import { afterEach, describe, expect, it } from 'vitest';
import { ScreenSessions } from '../desk/screen-sessions';
import { homeboxScreenControl, homeboxShownRefs } from '../desk/widgets/homebox';
import { screenViews, WidgetResolver } from '../desk/widgets/resolve';
import type { ScreenRecord, ScreensApi, WidgetCtx } from '../desk/widgets/types';
import type { PrincipalRow } from '../read/principals';
import { RealtimeBus } from '../realtime/bus';
import type { Services } from '../services';
import { HomeBoxService } from './service';
import { homeLinksDir, saveHomeLinkFile } from './store';
import { startFakeHomeBoxV2 } from './testing';

type DeskHomeboxView = Extract<DeskWidgetView, { kind: 'homebox' }>;

const AT = '2026-12-12T14:32:00+01:00';
const PIN = '2580';

const DEVICES: Record<string, ControlTarget & { name: string }> = {
  'kitchen-ceiling': {
    device: 'kitchen-ceiling',
    name: 'Ceiling',
    kind: 'light',
    room: 'kitchen',
    floor: 'ground-floor',
  },
  'living-room-ceiling': {
    device: 'living-room-ceiling',
    name: 'Ceiling',
    kind: 'light',
    room: 'living-room',
    floor: 'ground-floor',
  },
  'living-room-blind-left': {
    device: 'living-room-blind-left',
    name: 'Blind left',
    kind: 'blind',
    room: 'living-room',
    floor: 'ground-floor',
  },
  'kitchen-thermostat': {
    device: 'kitchen-thermostat',
    name: 'Thermostat',
    kind: 'climate',
    room: 'kitchen',
    floor: 'ground-floor',
  },
  'garden-gate': { device: 'garden-gate', name: 'Gate', kind: 'contact', room: 'garden', floor: null },
  'office-desk': {
    device: 'office-desk',
    name: 'Desk lamp',
    kind: 'light',
    room: 'office',
    floor: 'first-floor',
  },
};

const KITCHEN_WALL_LAYOUT: DeskLayout = {
  pages: [
    {
      id: 'p_kitchen',
      name: 'Kitchen',
      layouts: {
        '8x5': [
          { id: 'w_room', type: 'panel', ref: 'homebox:room:kitchen', opts: {}, x: 0, y: 0, w: 3, h: 3 },
          {
            id: 'w_living_lights',
            type: 'panel',
            ref: 'homebox:lights:living-room',
            opts: {},
            x: 3,
            y: 0,
            w: 3,
            h: 2,
          },
          {
            id: 'w_living_blinds',
            type: 'panel',
            ref: 'homebox:blinds:living-room',
            opts: {},
            x: 3,
            y: 2,
            w: 3,
            h: 2,
          },
          {
            id: 'w_climate',
            type: 'panel',
            ref: 'homebox:climate:kitchen',
            opts: {},
            x: 6,
            y: 0,
            w: 2,
            h: 2,
          },
          { id: 'w_gate', type: 'panel', ref: 'homebox:door:garden-gate', opts: {}, x: 6, y: 2, w: 2, h: 2 },
        ],
      },
      last: '8x5',
    },
  ],
  turn: 'touch',
  size: 'normal',
};

const KITCHEN_SCREEN: ScreenRecord = {
  id: 'scr_kitchenwall',
  burrowId: 'bur_home',
  kind: 'device',
  name: 'Kitchen wall',
  popups: 'problems',
  doorbell: 'big',
  layout: KITCHEN_WALL_LAYOUT,
  show: {} as ScreenRecord['show'],
  endpointId: 'ep_kitchenwall',
  personId: 'prn_owner',
  device: 'Wall display',
  size: { width: 1280, height: 800 },
  lastSeenAt: null,
};

async function waitFor(predicate: () => boolean, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 15));
  }
  throw new Error(`Condition not met within ${timeoutMs}ms`);
}

describe('Control from Screens over a real Home link', () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()?.();
    }
  });

  it('sends real per-screen askers, controls lights/blinds/climate across shown rooms, and keeps doors locked until unlocked', async () => {
    const home = mkdtempSync(join(tmpdir(), 'whombat-screen-ctrl-'));
    cleanups.push(() => rmSync(home, { recursive: true, force: true }));

    const whombatId = await generateIdentity();
    const state = {
      paused: false,
      kitchenCeilingOn: true,
      livingCeilingOn: false,
      livingBlindClosed: 30,
      kitchenSetTo: 21.5,
      gateOpen: false,
    };
    const seenAsks: LinkAskFrame[] = [];

    const fakeBox = await startFakeHomeBoxV2({
      seedOwner: { name: 'Mara', whombatKey: whombatId.peerId as PeerIdString, jobs: ['screens'] },
      onLinkAsk: (frame): LinkAskResult => {
        seenAsks.push(frame);
        if (frame.call === 'widget') {
          const ref = (frame.input as { ref: string }).ref;
          const view: HomeWidgetView | null =
            ref === 'homebox:room:kitchen'
              ? {
                  view: 'room',
                  at: AT,
                  paused: state.paused,
                  room: 'kitchen',
                  roomName: 'Kitchen',
                  temperature: 21.8,
                  humidity: 49,
                  setTo: state.kitchenSetTo,
                  heating: 12,
                  someoneHere: true,
                  lights: {
                    on: state.kitchenCeilingOn ? 1 : 0,
                    of: 1,
                    rows: [
                      {
                        row: 'light',
                        device: 'kitchen-ceiling',
                        name: 'Ceiling',
                        on: state.kitchenCeilingOn,
                        level: state.kitchenCeilingOn ? 80 : 0,
                        controls: { on: 'on', level: 'level' },
                      },
                    ],
                  },
                  setpoint: {
                    device: 'kitchen-thermostat',
                    control: 'set-to',
                    range: { kind: 'number', min: 5, max: 30, step: 0.5, unit: '°C' },
                  },
                }
              : ref === 'homebox:lights:living-room'
                ? {
                    view: 'lights',
                    at: AT,
                    paused: state.paused,
                    place: { kind: 'room', id: 'living-room', name: 'Living room' },
                    on: state.livingCeilingOn ? 1 : 0,
                    of: 1,
                    rows: [
                      {
                        row: 'light',
                        device: 'living-room-ceiling',
                        name: 'Ceiling',
                        on: state.livingCeilingOn,
                        level: state.livingCeilingOn ? 100 : 0,
                        controls: { on: 'on', level: 'level' },
                      },
                    ],
                  }
                : ref === 'homebox:blinds:living-room'
                  ? {
                      view: 'blinds',
                      at: AT,
                      paused: state.paused,
                      place: { kind: 'room', id: 'living-room', name: 'Living room' },
                      rows: [
                        {
                          row: 'blind',
                          device: 'living-room-blind-left',
                          name: 'Blind left',
                          closed: state.livingBlindClosed,
                          controls: { closed: 'closed' },
                        },
                      ],
                    }
                  : ref === 'homebox:climate:kitchen'
                    ? {
                        view: 'climate',
                        at: AT,
                        paused: state.paused,
                        room: 'kitchen',
                        roomName: 'Kitchen',
                        temperature: 21.8,
                        setTo: state.kitchenSetTo,
                        heating: 12,
                        humidity: 49,
                        setpoint: {
                          device: 'kitchen-thermostat',
                          control: 'set-to',
                          range: { kind: 'number', min: 5, max: 30, step: 0.5, unit: '°C' },
                        },
                      }
                    : ref === 'homebox:door:garden-gate'
                      ? {
                          view: 'door',
                          at: AT,
                          paused: state.paused,
                          device: 'garden-gate',
                          name: 'Gate',
                          roomName: 'Garden',
                          open: state.gateOpen,
                          since: AT,
                          compare: 'matches',
                          controls: { open: 'open' },
                        }
                      : null;
          return view
            ? { ok: true, output: view }
            : { ok: false, error: { code: 'not_found', what: 'room' } };
        }

        if (frame.call === 'control') {
          const inp = frame.input as { device: string; control: string; value: unknown; request: string };
          if (state.paused) return { ok: false, error: { code: 'paused', by: 'Mara', since: AT } };
          const target = DEVICES[inp.device];
          if (!target) return { ok: false, error: { code: 'not_found', what: 'device' } };
          if (frame.asker.who === 'screen') {
            const allowed = screenMayControl(frame.asker.shows ?? [], target, frame.asker.locked);
            if (allowed === 'no') {
              return {
                ok: false,
                error: {
                  code: 'not_controllable',
                  value: `${inp.device}.${inp.control}`,
                  why: 'not_on_this_screen',
                },
              };
            }
            if (allowed === 'unlock_first') {
              return {
                ok: false,
                error: {
                  code: 'not_controllable',
                  value: `${inp.device}.${inp.control}`,
                  why: 'unlock_first',
                },
              };
            }
          }
          if (
            inp.device === 'living-room-ceiling' &&
            inp.control === 'on' &&
            typeof inp.value === 'boolean'
          ) {
            state.livingCeilingOn = inp.value;
            return {
              ok: true,
              output: {
                request: inp.request,
                value: `${inp.device}.on`,
                outcome: 'confirmed',
                reading: { kind: 'on', on: state.livingCeilingOn },
                at: AT,
                again: false,
              },
            };
          }
          if (
            inp.device === 'living-room-blind-left' &&
            inp.control === 'closed' &&
            typeof inp.value === 'number'
          ) {
            state.livingBlindClosed = inp.value;
            return {
              ok: true,
              output: {
                request: inp.request,
                value: `${inp.device}.closed`,
                outcome: 'on_its_way',
                reading: { kind: 'number', value: state.livingBlindClosed, unit: '%' },
                at: AT,
                again: false,
              },
            };
          }
          if (
            inp.device === 'kitchen-thermostat' &&
            inp.control === 'set-to' &&
            typeof inp.value === 'number'
          ) {
            state.kitchenSetTo = inp.value;
            return {
              ok: true,
              output: {
                request: inp.request,
                value: `${inp.device}.set-to`,
                outcome: 'confirmed',
                reading: { kind: 'number', value: state.kitchenSetTo, unit: '°C' },
                at: AT,
                again: false,
              },
            };
          }
          if (inp.device === 'garden-gate' && inp.control === 'open' && typeof inp.value === 'boolean') {
            state.gateOpen = inp.value;
            return {
              ok: true,
              output: {
                request: inp.request,
                value: `${inp.device}.open`,
                outcome: 'confirmed',
                reading: { kind: 'open', open: state.gateOpen },
                at: AT,
                again: false,
              },
            };
          }
          return {
            ok: false,
            error: { code: 'not_controllable', value: `${inp.device}.${inp.control}`, why: 'read_only' },
          };
        }

        return { ok: false, error: { code: 'unknown_call', call: frame.call } };
      },
    });
    cleanups.push(() => fakeBox.close());

    saveHomeLinkFile(homeLinksDir(home), {
      v: 1,
      box: fakeBox.peerId,
      fingerprint: fakeBox.fingerprint,
      reach: {
        route: 'home_network',
        handle: fakeBox.boxHandle,
        address: fakeBox.host,
        port: fakeBox.linkPort,
      },
      whombat: whombatId.peerId as PeerIdString,
      principal: 'prn_owner',
      link: {
        state: 'linked',
        name: 'Linden Lane',
        you: { person: 'hp_maraokaforaaaaaa', name: 'Mara', role: 'owner' },
        jobs: ['screens'],
      },
      version: '0.2.0',
      api: HOME_API,
      since: '2026-12-12T10:00:00.000Z',
      seen: '2026-12-12T10:01:00.000Z',
    });

    const nowMs = Date.parse('2026-12-12T13:40:00.000Z');
    const services = {
      config: { WHOMBAT_HOME: home },
      bus: new RealtimeBus(),
      clock: () => new Date(nowMs),
      log: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} },
    } as unknown as Services;

    const homeBox = new HomeBoxService(services, {
      whombatIdentity: whombatId,
      linksDir: homeLinksDir(home),
      discover: async () => [fakeBox.discovered()],
      link: { reconnectBaseMs: 50, reconnectMaxMs: 100 },
    });
    homeBox.start();
    cleanups.push(() => homeBox.close());
    await waitFor(() => homeBox.linkState(fakeBox.peerId)?.state === 'connected');

    const resolver = new WidgetResolver(
      services,
      () => ({ groups: async () => [], resolve: async () => new Map() }),
      { homebox: (ref, lang, asker) => homeBox.screenWidget(ref, lang, asker) },
    );

    const api: ScreensApi = {
      list: async () => [KITCHEN_SCREEN],
      get: async () => KITCHEN_SCREEN,
      byEndpoint: async () => KITCHEN_SCREEN,
      addDevice: async () => KITCHEN_SCREEN,
      seen: async () => {},
      draw: async (screen, view: DeskCalmView, locked = view !== 'everything') => {
        const specs = deskLayoutWidgets(screen.layout);
        const wctx: WidgetCtx = {
          services,
          viewer: {
            accountId: 'acc_owner',
            burrowId: screen.burrowId,
            principal: { id: 'prn_owner', burrowId: screen.burrowId } as PrincipalRow,
          },
          now: new Date(nowMs),
          timeZone: 'Europe/Amsterdam',
          assistant: 'Dusty',
          screen: { id: screen.id, name: screen.name, locked, shows: homeboxShownRefs(screen.layout) },
        };
        const resolved = await resolver.resolve(wctx, specs, null, 2_000);
        return {
          calm: { headline: { text: 'All fine' } } as unknown as DeskCalm,
          grid: {
            screen: screen.id,
            layout: screen.layout,
            views: screenViews(specs, resolved, view),
            attention: { items: [], more: 0 },
            popups: screen.popups,
          } as DeskGrid,
        };
      },
      control: async (screen, input, locked) => {
        const out = await homeboxScreenControl(homeBox, screen, screen.layout, input, locked, 'en-GB');
        if (out.ok) resolver.invalidateHomebox(screen.burrowId, 'changed');
        return out;
      },
      picture: async () => null,
      timeZone: async () => 'Europe/Amsterdam',
    };

    const sessions = new ScreenSessions({
      api,
      clock: () => nowMs,
      // Even with lockedView === 'everything', the screen is still locked until unlocked with PIN.
      lockSettings: async () => ({ view: 'everything', pinHash: 'h_2580', wrongPins: 0, retryAt: null }),
      whombatName: async () => 'Home',
      checkPin: async (pin) =>
        pin === PIN ? { result: 'right', pinHash: 'h_2580' } : { result: 'wrong', triesLeft: 4 },
    });

    const drawState = async () => {
      const s = await sessions.state(KITCHEN_SCREEN, { size: { width: 1280, height: 800 } });
      if ('same' in s) throw new Error('expected full state');
      return s;
    };
    const viewById = (views: DeskWidgetView[] | undefined, id: string) =>
      views?.find((v) => v.id === id) as DeskHomeboxView | undefined;

    // 1. Initial locked draw: every Home widget carries device ids and controls; asker has real screen id.
    const initial = await drawState();
    expect(initial.lock.state).toBe('locked');
    expect(viewById(initial.grid?.views, 'w_living_lights')?.rows?.[0]).toMatchObject({
      device: 'living-room-ceiling',
      lit: false,
      controls: { on: 'on', level: 'level' },
    });
    expect(viewById(initial.grid?.views, 'w_living_blinds')?.rows?.[0]).toMatchObject({
      device: 'living-room-blind-left',
      closed: 30,
      controls: { closed: 'closed' },
    });
    expect(viewById(initial.grid?.views, 'w_climate')?.setpoint).toMatchObject({
      device: 'kitchen-thermostat',
      control: 'set-to',
      value: 21.5,
    });
    expect(viewById(initial.grid?.views, 'w_gate')?.door).toEqual({
      device: 'garden-gate',
      open: 'open',
      isOpen: false,
    });

    // 2. While locked: switch a light in ANOTHER room (living room) and move a blind + climate setpoint.
    expect(
      await sessions.control(KITCHEN_SCREEN, {
        device: 'living-room-ceiling',
        control: 'on',
        value: true,
        request: 'req_light_01',
      }),
    ).toMatchObject({ ok: true, outcome: 'confirmed' });
    expect(
      await sessions.control(KITCHEN_SCREEN, {
        device: 'living-room-blind-left',
        control: 'closed',
        value: 50,
        request: 'req_blind_01',
      }),
    ).toMatchObject({ ok: true, outcome: 'on_its_way' });
    expect(
      await sessions.control(KITCHEN_SCREEN, {
        device: 'kitchen-thermostat',
        control: 'set-to',
        value: 22,
        request: 'req_temp_01',
      }),
    ).toMatchObject({ ok: true, outcome: 'confirmed' });

    const afterControls = await drawState();
    expect(viewById(afterControls.grid?.views, 'w_living_lights')?.rows?.[0]).toMatchObject({
      device: 'living-room-ceiling',
      lit: true,
    });
    expect(viewById(afterControls.grid?.views, 'w_living_blinds')?.rows?.[0]).toMatchObject({
      device: 'living-room-blind-left',
      closed: 50,
    });
    expect(viewById(afterControls.grid?.views, 'w_climate')?.setpoint?.value).toBe(22);

    // 3. A device NOT shown on this screen is refused.
    expect(
      await sessions.control(KITCHEN_SCREEN, {
        device: 'office-desk',
        control: 'on',
        value: true,
        request: 'req_office_01',
      }),
    ).toMatchObject({ ok: false, error: { code: 'not_controllable', why: 'not_on_this_screen' } });

    // 4. Door stays locked while screen is locked (even though lockedView === 'everything').
    expect(
      await sessions.control(KITCHEN_SCREEN, {
        device: 'garden-gate',
        control: 'open',
        value: true,
        request: 'req_gate_01',
      }),
    ).toMatchObject({ ok: false, error: { code: 'not_controllable', why: 'unlock_first' } });

    // 5. After unlocking with PIN, the door opens cleanly; locking again re-locks the door.
    expect((await sessions.unlock(KITCHEN_SCREEN, PIN)).state).toBe('unlocked');
    expect(
      await sessions.control(KITCHEN_SCREEN, {
        device: 'garden-gate',
        control: 'open',
        value: true,
        request: 'req_gate_02',
      }),
    ).toMatchObject({ ok: true, outcome: 'confirmed' });

    await sessions.lock(KITCHEN_SCREEN);
    expect(
      await sessions.control(KITCHEN_SCREEN, {
        device: 'garden-gate',
        control: 'open',
        value: false,
        request: 'req_gate_03',
      }),
    ).toMatchObject({ ok: false, error: { code: 'not_controllable', why: 'unlock_first' } });

    // 6. Pause stops control and marks drawn views as paused.
    state.paused = true;
    resolver.invalidateHomebox(KITCHEN_SCREEN.burrowId, 'changed');
    expect(
      await sessions.control(KITCHEN_SCREEN, {
        device: 'living-room-ceiling',
        control: 'on',
        value: false,
        request: 'req_pause_01',
      }),
    ).toEqual({ ok: false, error: { code: 'paused', by: 'Mara', since: AT } });
    const whilePaused = await drawState();
    expect(viewById(whilePaused.grid?.views, 'w_living_lights')?.paused).toBe(true);

    // 7. Every ask sent over the link carried the real per-screen id, name, lock state, and shown widgets (never 'screens').
    expect(seenAsks.length).toBeGreaterThan(10);
    for (const ask of seenAsks) {
      expect(ask.asker).toMatchObject({
        who: 'screen',
        screen: 'scr_kitchenwall',
        name: 'Kitchen wall',
        shows: homeboxShownRefs(KITCHEN_WALL_LAYOUT),
      });
      if (ask.asker.who === 'screen') {
        expect(ask.asker.screen).not.toBe('screens');
      }
    }
    const gateAsks = seenAsks.filter(
      (a) => a.call === 'control' && (a.input as { device?: string }).device === 'garden-gate',
    );
    expect(gateAsks.map((a) => (a.asker.who === 'screen' ? a.asker.locked : null))).toEqual([
      true,
      false,
      true,
    ]);
  });
});
