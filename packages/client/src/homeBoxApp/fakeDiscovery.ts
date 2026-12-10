/**
 * In-memory Home API 2.5 responder for the managed fake world (`fakeWorldBox.ts`): answers discovery, place settings,
 * and floor/room/device CRUD so web and mobile tests and fixture mode drive real Home API 2.5 schemas end to end.
 */
import {
  type DeviceRow,
  type DiscoveredDevice,
  defaultBrandForMaker,
  type FloorSummary,
  type HomeCallName,
  type HomeError,
  type HomePlace,
  type Maker,
  type RoomSummary,
} from '@whombat/home-api/v2';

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
  answer(call: HomeCallName, input: Record<string, unknown>, nowIso: string): CallResult | null;
}

export function createFakeHomeDiscovery(options: {
  initialName: string;
  onNameChange?: (name: string) => void;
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

  const devices = new Map<string, DeviceRow>();
  let lastScanAt: string | null = '2026-12-12T14:30:00+01:00';
  const ignored = new Set<string>();
  const addedMap = new Map<string, string>();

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
    {
      id: 'hue:001788fffe654321',
      category: 'gateway',
      maker: 'hue',
      brand: 'philips-hue',
      name: 'Hue Bridge',
      model: 'BSB002',
      address: '10.100.20.81',
      port: 443,
      via: 'mdns',
      hardwareId: '001788fffe654321',
      state: 'needs_step',
      deviceKind: 'interface',
      needs: 'press_link_button',
      sleeps: false,
      generation: null,
      seenAt: '2026-12-12T14:30:00+01:00',
      existingDevice: null,
    },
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

  const listItems = (includeIgnored: boolean): DiscoveredDevice[] =>
    seedDiscovered
      .filter((d) => includeIgnored || !ignored.has(d.id))
      .map((d) => ({
        ...d,
        state: ignored.has(d.id) ? 'ignored' : addedMap.has(d.id) ? 'added' : d.state,
        existingDevice: addedMap.get(d.id) ?? d.existingDevice,
      }));

  return {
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
          return { ok: true, output: summary };
        }
        case 'floors.rename': {
          const existing = floors.get(String(input.floor));
          if (!existing) return { ok: false, error: { code: 'not_found', what: 'floor' } };
          const updated = { ...existing, name: String(input.name) };
          floors.set(existing.floor, updated);
          return { ok: true, output: updated };
        }
        case 'floors.delete': {
          const id = String(input.floor);
          if (!floors.has(id)) return { ok: false, error: { code: 'not_found', what: 'floor' } };
          if ([...rooms.values()].some((r) => r.floor === id)) {
            return { ok: false, error: { code: 'invalid_input', paths: ['floor'] } };
          }
          floors.delete(id);
          return { ok: true, output: { deleted: true } };
        }
        case 'rooms.create': {
          const floor = String(input.floor);
          if (!floors.has(floor)) return { ok: false, error: { code: 'not_found', what: 'floor' } };
          const name = String(input.name);
          const id = slugOf(name, new Set([...floors.keys(), ...rooms.keys()]), 'room');
          const summary: RoomSummary = { room: id, floor, name, outside: Boolean(input.outside) };
          rooms.set(id, summary);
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
          return { ok: true, output: updated };
        }
        case 'rooms.delete': {
          const id = String(input.room);
          if (!rooms.has(id)) return { ok: false, error: { code: 'not_found', what: 'room' } };
          rooms.delete(id);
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
          return { ok: true, output: { deleted: true } };
        }
        case 'discovery':
          return {
            ok: true,
            output: {
              scanning: false,
              lastScanAt,
              shellyPushUrl: 'ws://10.100.20.5:4785/shelly/ws',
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
              shellyPushUrl: 'ws://10.100.20.5:4785/shelly/ws',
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
          for (const req of requested) {
            const found = seedDiscovered.find((d) => d.id === req.id);
            if (!found?.maker) return { ok: false, error: { code: 'not_found', what: 'discovered' } };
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
            devices.set(deviceId, row);
            addedMap.set(found.id, deviceId);
            added.push(row);
          }
          return { ok: true, output: { added, needsAttention: [] } };
        }
        case 'discovery.addManual': {
          const maker = input.maker as Maker;
          const address = String(input.address);
          const testOnly = Boolean(input.testOnly);
          const model =
            maker === 'menerga'
              ? 'Menerga HRV'
              : maker === 'victron'
                ? 'Victron GX'
                : maker === 'charger'
                  ? 'Victron EVCS'
                  : maker === 'knx'
                    ? 'KNX/IP Interface'
                    : `Shelly Gen ${input.generation ?? 2}`;
          if (testOnly) {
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
              : maker === 'menerga'
                ? 'ventilation'
                : maker === 'charger'
                  ? 'car-charger'
                  : maker === 'victron'
                    ? 'victron-gx'
                    : 'knx-interface';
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
          devices.set(deviceId, row);
          return {
            ok: true,
            output: {
              reachable: true,
              problem: null,
              detectedModel: model,
              detectedGeneration: maker === 'shelly' ? ((input.generation as 1 | 2 | 3 | 4) ?? 2) : null,
              device: row,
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
