/**
 * In-memory Home API 2.5 responder for the managed fake world (`fakeWorldBox.ts`): answers discovery, place settings,
 * and floor/room/device CRUD so web and mobile tests and fixture mode drive real Home API 2.5 schemas end to end.
 */
import {
  type DeviceRow,
  type DiscoveredDevice,
  type DiscoveryAttention,
  defaultBrandForMaker,
  type FloorSummary,
  type GuideTarget,
  HOME_BRING_MINOR,
  type HomeCallName,
  type HomeError,
  type HomePlace,
  type Maker,
  type RoomSummary,
} from '@whombat/home-api/v2';
import { DISCOVERED_2_9 } from '@whombat/home-api/v2/examples';
import type { FakeHomeState } from '../homeBox/fakeHome';
import { connectorFit } from './connectorFit';
import answers from './fixtures/homeApi261.json' with { type: 'json' };

type CallResult = { ok: true; output: unknown } | { ok: false; error: HomeError };

function slugOf(name: string, used: ReadonlySet<string>, fallback: string): string {
  const base =
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48) || fallback;
  if (!used.has(base)) return base;
  for (let i = 2; i < 1000; i += 1) {
    const candidate = `${base}-${i}`;
    if (!used.has(candidate)) return candidate;
  }
  return `${fallback}-${Date.now().toString(36)}`;
}

export interface FakeHomeDiscovery {
  items(includeIgnored: boolean): DiscoveredDevice[];
  probeHue(address: string): GuideTarget | null;
  added(id: string, device: string | null): void;
  answer(call: HomeCallName, input: Record<string, unknown>, nowIso: string): CallResult | null;
}

export function createFakeHomeDiscovery(options: {
  initialName: string;
  home?: FakeHomeState;
  configure?: (maker: 'knx' | 'p1' | 'zigbee', address: string) => void;
  configured?: (item: DiscoveredDevice) => boolean;
  hueOffline?: (address: string) => boolean;
  addDevice?: (row: DeviceRow, address: string) => DeviceRow;
  /** What Home has already where `onlyNew` asks to replace nothing. Null: nothing. */
  kept?: (maker: string, address: string) => { device: DeviceRow | null } | null;
  removeDevice?: (id: string) => void;
  onNameChange?: (name: string) => void;
  /**
   * Everything a full home has on its network, as a real box hears it: a receiver, ESPHome devices, UniFi and SolarEdge
   * equipment that may have what a connector reads, and things Home could learn or can't read yet.
   */
  busy?: boolean;
}): FakeHomeDiscovery {
  let place: HomePlace = {
    name: options.initialName,
    timeZone: 'Europe/Amsterdam',
    location: { latitude: 52.3676, longitude: 4.9041 },
  };

  const floors = new Map<string, FloorSummary>([
    ['ground-floor', { floor: 'ground-floor', name: 'Ground floor' }],
    ['first-floor', { floor: 'first-floor', name: 'First floor' }],
  ]);

  const rooms = new Map<string, RoomSummary>([
    ['kitchen', { room: 'kitchen', floor: 'ground-floor', name: 'Kitchen', outside: false }],
    ['living-room', { room: 'living-room', floor: 'ground-floor', name: 'Living room', outside: false }],
  ]);

  const { home } = options;
  if (home) {
    floors.clear();
    rooms.clear();
    for (const { id, name } of home.floors) floors.set(id, { floor: id, name });
    for (const { id, ...room } of home.rooms) rooms.set(id, { ...room, room: id });
  }

  // The legacy made-up home's projections read these same arrays on every call.
  function syncRooms() {
    if (!home) return;
    Object.assign(home, {
      floors: Array.from(floors.values(), ({ floor, name }) => ({ id: floor, name })),
      rooms: Array.from(rooms.values(), ({ room, ...rest }) => ({ id: room, ...rest })),
    });
    for (const [i, device] of home.devices.entries()) {
      if (device.room && !rooms.has(device.room)) home.devices[i] = { ...device, room: null };
    }
  }

  const devices = new Map<string, DeviceRow>();
  let lastScanAt: string | null = '2026-12-12T14:30:00+01:00';
  const ignored = new Set<string>();
  const addedMap = new Map<string, string>();
  const added = (id: string, device: string | null) => {
    if (device === null) addedMap.delete(id);
    else addedMap.set(id, device);
  };

  const seedDiscovered: DiscoveredDevice[] = [
    {
      id: 'ha:6d0c4e2a9b8f47c1a3e5d7f9b1c3e5a7',
      category: 'home_assistant',
      maker: null,
      brand: 'home-assistant',
      name: 'Home Assistant',
      model: '2026.12.1',
      address: '10.100.20.10',
      port: 8123,
      via: 'mdns',
      hardwareId: '6d0c4e2a9b8f47c1a3e5d7f9b1c3e5a7',
      state: 'new',
      deviceKind: null,
      needs: null,
      sleeps: false,
      generation: null,
      seenAt: '2026-12-12T14:30:00+01:00',
      existingDevice: null,
    },
    {
      id: 'shelly:a8032abe1234',
      category: 'device',
      maker: 'shelly',
      brand: 'shelly',
      name: 'Shelly Plus 1PM',
      model: 'Shelly Plus 1PM',
      address: '10.100.20.41',
      port: 80,
      via: 'mdns',
      hardwareId: 'a8032abe1234',
      state: 'new',
      deviceKind: 'power',
      needs: null,
      sleeps: false,
      generation: 2,
      seenAt: '2026-12-12T14:30:00+01:00',
      existingDevice: null,
    },
    {
      id: 'victron:venus-10.100.20.112',
      category: 'device',
      maker: 'victron',
      brand: 'victron',
      name: 'Victron Cerbo GX',
      model: 'Cerbo GX',
      address: '10.100.20.112',
      port: 502,
      via: 'mdns',
      hardwareId: 'c0619ab12345',
      state: 'new',
      deviceKind: 'energy',
      needs: null,
      sleeps: false,
      generation: null,
      seenAt: '2026-12-12T14:30:00+01:00',
      existingDevice: null,
    },
    {
      id: 'knx:001122334455',
      category: 'gateway',
      maker: 'knx',
      brand: 'knx',
      name: 'KNX/IP Interface',
      model: 'KNX/IP Interface',
      address: '10.100.20.2',
      port: 3671,
      via: 'knx_search',
      hardwareId: '001122334455',
      state: 'needs_step',
      deviceKind: 'interface',
      needs: 'knx_project_or_ha',
      sleeps: false,
      generation: null,
      seenAt: '2026-12-12T14:30:00+01:00',
      existingDevice: null,
    },
    ...[
      { hardwareId: '001788fffe654321', address: '10.100.20.81', name: 'Hue Bridge downstairs' },
      { hardwareId: '001788fffe654322', address: '10.100.20.82', name: 'Hue Bridge upstairs' },
    ].map(
      ({ hardwareId, address, name }): DiscoveredDevice => ({
        id: `hue:${hardwareId}`,
        category: 'gateway',
        maker: 'hue',
        brand: 'philips-hue',
        name,
        model: 'BSB002',
        address,
        port: 443,
        via: 'mdns',
        hardwareId,
        state: 'needs_step',
        deviceKind: 'interface',
        needs: 'press_link_button',
        sleeps: false,
        generation: null,
        seenAt: '2026-12-12T14:30:00+01:00',
        existingDevice: null,
      }),
    ),
    ...(
      [
        { maker: 'p1', hardwareId: 'usb-ftdi-ft232r-a10k3b7q', name: 'P1 Smart Meter', model: 'DSMR P1' },
        {
          maker: 'zigbee',
          hardwareId: 'usb-sonoff-zigbee-plus-v2',
          name: 'Zigbee coordinator',
          model: 'Sonoff Zigbee 3.0 USB Dongle Plus V2',
        },
      ] as const
    ).map(
      ({ maker, hardwareId, name, model }): DiscoveredDevice => ({
        id: `${maker}:${hardwareId}`,
        category: maker === 'p1' ? 'device' : 'gateway',
        maker,
        brand: maker,
        name,
        model,
        address: '10.100.20.5',
        port: null,
        via: 'usb',
        hardwareId,
        state: 'new',
        deviceKind: maker === 'p1' ? 'energy' : 'interface',
        needs: null,
        sleeps: false,
        generation: null,
        seenAt: '2026-12-12T14:30:00+01:00',
        existingDevice: null,
      }),
    ),
    DISCOVERED_2_9.wled,
    DISCOVERED_2_9.airGradient,
    {
      id: 'matter:4a7d2c19e0b3',
      category: 'device',
      maker: 'matter',
      brand: 'matter',
      name: 'Eve Energy',
      model: 'Eve Energy',
      address: '10.100.20.63',
      port: 5540,
      via: 'mdns',
      hardwareId: '4a7d2c19e0b3',
      state: 'new',
      deviceKind: 'power',
      needs: null,
      sleeps: false,
      generation: null,
      seenAt: '2026-12-12T14:30:00+01:00',
      existingDevice: null,
    },
    {
      id: 'unsupported:hue-10.100.20.80',
      category: 'unsupported',
      maker: null,
      brand: 'philips-hue',
      name: 'Philips Hue Bridge',
      model: 'Hue Bridge',
      address: '10.100.20.80',
      port: 80,
      via: 'mdns',
      hardwareId: '001788fffe123456',
      state: 'new',
      deviceKind: null,
      needs: null,
      sleeps: false,
      generation: null,
      seenAt: '2026-12-12T14:30:00+01:00',
      existingDevice: null,
    },
  ];

  // A gateway of its own is in the list above. The rest is what a real box answered, with invented names.
  if (options.busy) {
    const here = new Set(seedDiscovered.map((d) => d.maker));
    const more = answers.discovery.items as unknown as DiscoveredDevice[];
    // How a box from before it could pair one saw a Hue Bridge. No box today says that.
    const old = seedDiscovered.findIndex((d) => d.id === 'unsupported:hue-10.100.20.80');
    if (old >= 0) seedDiscovered.splice(old, 1);
    seedDiscovered.push(...more.filter((d) => !d.maker || !here.has(d.maker)));
  }

  /** As a 2.62 box says it itself; for an older app the contract leaves these out again. */
  const said = (item: DiscoveredDevice) => connectorFit(item, { major: 2, minor: HOME_BRING_MINOR - 1 });
  const heard = { shellyPushUrl: 'ws://10.100.20.5:4785/shelly/ws', networks: ['10.100.20.0/24'] };
  const listItems = (includeIgnored: boolean): DiscoveredDevice[] =>
    seedDiscovered
      .filter((d) => includeIgnored || !ignored.has(d.id))
      .map((d) => ({
        ...d,
        ...(d.maker && { support: 'built_in' as const }),
        ...said(d),
        state: ignored.has(d.id)
          ? 'ignored'
          : addedMap.has(d.id) || options.configured?.(d)
            ? 'added'
            : d.state,
        existingDevice: addedMap.get(d.id) ?? d.existingDevice,
      }));

  function probeHue(address: string): GuideTarget | null {
    if (options.hueOffline?.(address)) return null;
    // A third bridge answers a manual probe only, like a network that blocks announcements.
    if (address === '10.100.20.83') return { address, bridgeId: '001788fffe654323', name: 'Hue Bridge' };
    const bridge = seedDiscovered.find((d) => d.maker === 'hue' && d.address === address);
    return bridge?.hardwareId ? { address, bridgeId: bridge.hardwareId, name: bridge.name } : null;
  }

  return {
    probeHue,
    items: listItems,
    added,
    answer(call, input, nowIso) {
      switch (call) {
        case 'place':
          return { ok: true, output: place };
        case 'place.set': {
          const next: HomePlace = {
            name: typeof input.name === 'string' ? input.name : place.name,
            timeZone: typeof input.timeZone === 'string' ? input.timeZone : place.timeZone,
            location:
              input.location === undefined ? place.location : (input.location as HomePlace['location']),
          };
          place = next;
          if (typeof input.name === 'string') options.onNameChange?.(input.name);
          return { ok: true, output: place };
        }
        case 'floors.create': {
          const name = String(input.name);
          const id = slugOf(name, new Set([...floors.keys(), ...rooms.keys()]), 'floor');
          const summary = { floor: id, name };
          floors.set(id, summary);
          syncRooms();
          return { ok: true, output: summary };
        }
        case 'floors.rename': {
          const existing = floors.get(String(input.floor));
          if (!existing) return { ok: false, error: { code: 'not_found', what: 'floor' } };
          const updated = { ...existing, name: String(input.name) };
          floors.set(existing.floor, updated);
          syncRooms();
          return { ok: true, output: updated };
        }
        case 'floors.delete': {
          const id = String(input.floor);
          if (!floors.has(id)) return { ok: false, error: { code: 'not_found', what: 'floor' } };
          if ([...rooms.values()].some((r) => r.floor === id)) {
            return { ok: false, error: { code: 'invalid_input', paths: ['floor'] } };
          }
          floors.delete(id);
          syncRooms();
          return { ok: true, output: { deleted: true } };
        }
        case 'rooms.create': {
          const floor = String(input.floor);
          if (!floors.has(floor)) return { ok: false, error: { code: 'not_found', what: 'floor' } };
          const name = String(input.name);
          const id = slugOf(name, new Set([...floors.keys(), ...rooms.keys()]), 'room');
          const summary: RoomSummary = { room: id, floor, name, outside: Boolean(input.outside) };
          rooms.set(id, summary);
          syncRooms();
          return { ok: true, output: summary };
        }
        case 'rooms.update': {
          const existing = rooms.get(String(input.room));
          if (!existing) return { ok: false, error: { code: 'not_found', what: 'room' } };
          const nextFloor = typeof input.floor === 'string' ? input.floor : existing.floor;
          if (!floors.has(nextFloor)) return { ok: false, error: { code: 'not_found', what: 'floor' } };
          const updated: RoomSummary = {
            ...existing,
            name: typeof input.name === 'string' ? input.name : existing.name,
            floor: nextFloor,
            outside: typeof input.outside === 'boolean' ? input.outside : existing.outside,
          };
          rooms.set(existing.room, updated);
          syncRooms();
          return { ok: true, output: updated };
        }
        case 'rooms.delete': {
          const id = String(input.room);
          if (!rooms.has(id)) return { ok: false, error: { code: 'not_found', what: 'room' } };
          rooms.delete(id);
          syncRooms();
          return { ok: true, output: { deleted: true } };
        }
        case 'devices.update': {
          const id = String(input.device);
          const existing = devices.get(id);
          if (!existing) return { ok: false, error: { code: 'not_found', what: 'device' } };
          const roomId = input.room === undefined ? existing.room : (input.room as string | null);
          const roomName = roomId ? (rooms.get(roomId)?.name ?? null) : null;
          if (roomId && !roomName) return { ok: false, error: { code: 'not_found', what: 'room' } };
          const updated: DeviceRow = {
            ...existing,
            name: typeof input.name === 'string' ? input.name : existing.name,
            kind: (input.kind as DeviceRow['kind']) ?? existing.kind,
            room: roomId,
            roomName,
          };
          devices.set(id, updated);
          return { ok: true, output: { device: updated } };
        }
        case 'devices.delete': {
          const id = String(input.device);
          if (!devices.has(id)) return { ok: false, error: { code: 'not_found', what: 'device' } };
          devices.delete(id);
          for (const [discovery, device] of addedMap) {
            if (device === id) addedMap.delete(discovery);
          }
          options.removeDevice?.(id);
          return { ok: true, output: { deleted: true } };
        }
        case 'discovery':
          return {
            ok: true,
            output: {
              scanning: false,
              lastScanAt,
              ...heard,
              items: listItems(Boolean(input.includeIgnored)),
            },
          };
        case 'discovery.scan':
          lastScanAt = nowIso;
          return {
            ok: true,
            output: {
              scanning: false,
              lastScanAt,
              ...heard,
              items: listItems(false),
            },
          };
        case 'discovery.add': {
          const requested =
            (input.items as Array<{
              id: string;
              name?: string;
              room?: string | null;
              kind?: DeviceRow['kind'];
            }>) ?? [];
          const added: DeviceRow[] = [];
          const needsAttention: DiscoveryAttention[] = [];
          for (const req of requested) {
            const found = seedDiscovered.find((d) => d.id === req.id);
            if (!found?.maker) return { ok: false, error: { code: 'not_found', what: 'discovered' } };
            if (req.room && !rooms.has(req.room))
              return { ok: false, error: { code: 'not_found', what: 'room' } };
            if (found.maker === 'hue') {
              needsAttention.push({ id: req.id, need: 'press_link_button', message: found.name });
              continue;
            }
            if (found.maker === 'matter') continue;
            if (
              (found.maker === 'knx' || found.maker === 'p1' || found.maker === 'zigbee') &&
              options.configure
            ) {
              options.configure(found.maker, found.address);
              continue;
            }
            const deviceId = found.hardwareId
              ? `${found.maker}-${found.hardwareId.toLowerCase()}`
              : `${found.maker}-${found.address.replaceAll('.', '-')}`;
            const roomId = req.room ?? null;
            const roomName = roomId ? (rooms.get(roomId)?.name ?? null) : null;
            const row: DeviceRow = {
              id: deviceId,
              name: req.name ?? found.name,
              room: roomId,
              roomName,
              kind: req.kind ?? found.deviceKind ?? 'power',
              maker: found.maker,
              brand: found.brand,
              where: found.model ?? found.address,
              main: null,
              more: [],
              compare: 'not_compared',
            };
            const saved = options.addDevice?.(row, found.address) ?? row;
            devices.set(saved.id, saved);
            addedMap.set(found.id, saved.id);
            added.push(saved);
          }
          return { ok: true, output: { added, needsAttention } };
        }
        case 'discovery.addManual': {
          const maker = input.maker as Maker;
          const address = String(input.address);
          const testOnly = Boolean(input.testOnly);
          if (input.room && !rooms.has(String(input.room)))
            return { ok: false, error: { code: 'not_found', what: 'room' } };
          const model =
            maker === 'menerga'
              ? 'Menerga HRV'
              : maker === 'victron'
                ? 'Victron GX'
                : maker === 'homewizard'
                  ? 'HomeWizard P1'
                  : maker === 'charger'
                    ? 'Victron EVCS'
                    : maker === 'knx'
                      ? 'KNX/IP Interface'
                      : `Shelly Gen ${input.generation ?? 2}`;
          if (maker === 'hue') {
            const reachable = probeHue(address) !== null;
            return {
              ok: true,
              output: {
                reachable,
                problem: reachable ? null : 'unreachable',
                detectedModel: reachable ? 'BSB002' : null,
                detectedGeneration: null,
                device: null,
              },
            };
          }
          if (maker === 'matter' || maker === 'p1' || maker === 'zigbee') {
            return {
              ok: true,
              output: {
                reachable: false,
                problem: 'wrong_device',
                detectedModel: null,
                detectedGeneration: null,
                device: null,
              },
            };
          }
          if (testOnly || (maker === 'knx' && options.configure)) {
            if (!testOnly) options.configure?.('knx', address);
            return {
              ok: true,
              output: {
                reachable: true,
                problem: null,
                detectedModel: model,
                detectedGeneration: maker === 'shelly' ? ((input.generation as 1 | 2 | 3 | 4) ?? 2) : null,
                device: null,
              },
            };
          }
          const deviceId =
            maker === 'shelly'
              ? `shelly-${address.replaceAll('.', '-')}`
              : maker === 'homewizard'
                ? `homewizard-${address.replaceAll('.', '-')}`
                : maker === 'menerga'
                  ? 'ventilation'
                  : maker === 'charger'
                    ? 'car-charger'
                    : maker === 'victron'
                      ? 'victron-gx'
                      : 'knx-interface';
          const there = input.onlyNew === true && options.kept?.(maker, address);
          if (there)
            return {
              ok: true,
              output: {
                reachable: true,
                problem: 'already_added',
                detectedModel: null,
                detectedGeneration: null,
                device: there.device,
              },
            };
          const roomId = (input.room as string | null | undefined) ?? null;
          const row: DeviceRow = {
            id: deviceId,
            name: typeof input.name === 'string' ? input.name : model,
            room: roomId,
            roomName: roomId ? (rooms.get(roomId)?.name ?? null) : null,
            kind:
              (input.kind as DeviceRow['kind']) ??
              (maker === 'menerga'
                ? 'ventilation'
                : maker === 'victron'
                  ? 'energy'
                  : maker === 'charger'
                    ? 'charger'
                    : maker === 'knx'
                      ? 'interface'
                      : 'power'),
            maker,
            brand: defaultBrandForMaker(maker),
            where: model,
            main: null,
            more: [],
            compare: 'not_compared',
          };
          const saved = options.addDevice?.(row, address) ?? row;
          devices.set(saved.id, saved);
          const found = seedDiscovered.find((d) => d.maker === maker && d.address === address);
          if (found) added(found.id, saved.id);
          return {
            ok: true,
            output: {
              reachable: true,
              problem: null,
              detectedModel: model,
              detectedGeneration: maker === 'shelly' ? ((input.generation as 1 | 2 | 3 | 4) ?? 2) : null,
              device: saved,
            },
          };
        }
        case 'discovery.ignore': {
          const id = String(input.id);
          if (!seedDiscovered.some((d) => d.id === id)) {
            return { ok: false, error: { code: 'not_found', what: 'discovered' } };
          }
          if (input.ignored) ignored.add(id);
          else ignored.delete(id);
          return { ok: true, output: { id, ignored: Boolean(input.ignored) } };
        }
        default:
          return null;
      }
    },
  };
}
