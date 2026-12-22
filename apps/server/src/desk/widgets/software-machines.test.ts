import { DESK_FLOW_MACHINE_POINTS, type DeskFlowShip, type HostServer } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { deskFleetOf } from '../glance';
import {
  ADDRESS_EVERY_MS,
  ADDRESS_RETRY_MS,
  busiestGuests,
  chooseMachines,
  FLEET_EVERY_MS,
  findT3Machine,
  fleetOnce,
  hostOf,
  LINE_EVERY_MS,
  labelNames,
  MACHINE_KEEP_MS,
  type MachineReads,
  machineCaches,
  machineKey,
  machineWork,
  noOrder,
  plainAddress,
  readMachines,
  serverAddresses,
} from './software-machines';

const NOW = new Date('2026-12-04T14:32:30Z');
const T = NOW.getTime();
const later = (ms: number) => new Date(T + ms);

function server(id: string, name: string, over: Partial<HostServer> = {}): HostServer {
  return {
    id,
    name,
    group: 'home',
    status: 'ok',
    statusNote: null,
    platform: 'standard',
    os: 'Debian GNU/Linux 13',
    cpu: { model: 'AMD Ryzen 9 7950X 16-Core Processor', cores: 16, threads: 32 },
    uptimeS: 3 * 86_400 + 42.7,
    cpuPct: 41.6,
    memory: { usedPct: 52.4, usedGb: 66.94, totalGb: 125.6 },
    storage: { usedPct: 40, capacityTb: 4 },
    temperature: { maxC: 71.6, limitC: 90 },
    guests: [],
    agent: { version: '1.0.0', connected: true },
    lastSeen: null,
    cpu24h: [],
    remoteControl: { console: false, power: false },
    ...over,
  } as HostServer;
}

const job = (label: string, state: DeskFlowShip['tests'][number]['state'], what?: string, step?: string) => ({
  label,
  state,
  ...(what ? { what } : {}),
  ...(step ? { step } : {}),
});

function ship(over: Partial<DeskFlowShip> = {}): DeskFlowShip {
  return { tests: [], land: { queue: [] }, ci: [], release: {}, apps: [], ...over };
}

const dragon = { id: 'the-dragon', name: 'The Dragon' };
const beast = { id: 'the-beast', name: 'thebeast' };
const titan = { id: 'the-titan', name: 'The Titan' };

describe('the names a build feed gives its machines', () => {
  it('matches a label to a server’s id or name, without “the”, case or marks', () => {
    expect(machineKey('The Dragon')).toBe('dragon');
    expect(machineKey('the-dragon')).toBe('dragon');
    expect(labelNames('The Dragon', dragon)).toBe(true);
    expect(labelNames('The Beast', beast)).toBe(true);
    expect(labelNames('THE BEAST', { id: 'the-beast', name: 'Beast' })).toBe(true);
    // A label that starts with the machine's name names it too; another word that only starts the same doesn't.
    expect(labelNames('The Beast · nightly full suite', beast)).toBe(true);
    expect(labelNames('Dragonfly', dragon)).toBe(false);
    expect(labelNames('Buildbot', beast)).toBe(false);
    expect(labelNames('', beast)).toBe(false);
  });
});

describe('which machines the page shows', () => {
  const servers = [titan, beast, dragon];
  const choose = (over: Partial<Parameters<typeof chooseMachines>[0]> = {}) =>
    chooseMachines({ servers, chosen: undefined, ship: null, t3: null, order: noOrder(), now: T, ...over });

  it('takes the widget’s own choice in its order, skipping servers it doesn’t know, at most two', () => {
    expect(choose({ chosen: 'the-beast, unknown,the-dragon' })).toEqual(['the-beast', 'the-dragon']);
    expect(choose({ chosen: 'the-titan,the-beast,the-dragon', t3: 'the-dragon' })).toEqual([
      'the-titan',
      'the-beast',
    ]);
    expect(choose({ chosen: 'gone' })).toEqual([]);
  });

  it('chooses the servers the build feed names, in the order of first mention', () => {
    const feed = ship({
      tests: [job('The Beast', 'running'), job('The Dragon', 'idle'), job('The Beast', 'queued')],
    });
    expect(choose({ ship: feed })).toEqual(['the-beast', 'the-dragon']);
    expect(choose({ ship: ship({ land: { now: job('Buildbot', 'running'), queue: [] } }) })).toEqual([]);
  });

  it('remembers the name the feed gives a server, where its label says only that, for the card', () => {
    const order = noOrder();
    chooseMachines({
      servers,
      chosen: 'the-beast',
      ship: ship({ tests: [job('The Beast', 'running'), job('The Dragon · nightly', 'running')] }),
      t3: null,
      order,
      now: T,
    });
    expect(order.names.get('the-beast')).toBe('The Beast');
    // A label that says more than the machine's name isn't its name.
    expect(order.names.has('the-dragon')).toBe(false);
  });

  it('puts T3 Code’s machine first only when the feed doesn’t name it, two at most', () => {
    expect(choose({ ship: ship({ tests: [job('The Beast', 'running')] }), t3: 'the-dragon' })).toEqual([
      'the-dragon',
      'the-beast',
    ]);
    expect(
      choose({
        ship: ship({ tests: [job('The Beast', 'running'), job('The Dragon', 'running')] }),
        t3: 'the-dragon',
      }),
    ).toEqual(['the-beast', 'the-dragon']);
    expect(
      choose({
        ship: ship({ tests: [job('The Titan', 'running'), job('The Beast', 'running')] }),
        t3: 'the-dragon',
      }),
    ).toEqual(['the-dragon', 'the-titan']);
    // A T3 Code machine the fleet doesn't know isn't one.
    expect(choose({ t3: 'gone' })).toEqual([]);
  });

  it('keeps the cards in their places between reads, and a machine named lately keeps its card an hour', () => {
    const order = noOrder();
    const at = (ms: number, feed: DeskFlowShip | null) =>
      chooseMachines({ servers, chosen: undefined, ship: feed, t3: 'the-dragon', order, now: T + ms });
    expect(at(0, ship({ tests: [job('The Beast', 'running')] }))).toEqual(['the-dragon', 'the-beast']);
    // The feed names the Dragon now, after the Beast: the cards stay where they were.
    expect(at(10_000, ship({ tests: [job('The Beast', 'running'), job('The Dragon', 'running')] }))).toEqual([
      'the-dragon',
      'the-beast',
    ]);
    expect(at(20_000, ship())).toEqual(['the-dragon', 'the-beast']);
    expect(at(20_000 + MACHINE_KEEP_MS + 1, ship())).toEqual(['the-dragon']);
  });
});

describe('the machine T3 Code runs on', () => {
  const details: Record<string, unknown> = {
    'the-dragon': {
      server: { id: 'the-dragon', address: null },
      network: [
        { addresses: ['127.0.0.1/8', '::1/128'] },
        { addresses: ['10.100.0.6/24', 'fe80::1/64'] },
        { addresses: ['172.17.0.1/16'] },
      ],
    },
    'the-beast': { server: { id: 'the-beast', address: '10.100.0.7' } },
  };
  const fakeReads = (over: Partial<MachineReads> = {}) => {
    const asked: string[] = [];
    const reads: MachineReads = {
      detail: async (id) => {
        asked.push(`detail:${id}`);
        if (!details[id]) throw new Error('no such server');
        return details[id];
      },
      metrics: async () => ({}),
      lookup: async (host) => {
        asked.push(`lookup:${host}`);
        return host === 'dragon.example.com' ? ['10.100.0.6'] : [];
      },
      ...over,
    };
    return { reads, asked };
  };

  it('reads the host of the connection’s address and the addresses of a server’s page', () => {
    expect(hostOf('http://10.100.0.6:3773')).toBe('10.100.0.6');
    expect(hostOf('http://[fe80::1]:3773/')).toBe('fe80::1');
    expect(hostOf('not a url')).toBeNull();
    expect(plainAddress('::ffff:10.100.0.6')).toBe('10.100.0.6');
    expect(plainAddress('10.100.0.6:22')).toBe('10.100.0.6');
    // What every machine has for itself doesn't say which machine it is.
    expect(serverAddresses(details['the-dragon'])).toEqual(['10.100.0.6', '172.17.0.1']);
    expect(serverAddresses(details['the-beast'])).toEqual(['10.100.0.7']);
  });

  it('finds the server by its address, a host name by what it resolves to, each read every ten minutes', async () => {
    const caches = machineCaches();
    const { reads, asked } = fakeReads();
    const among = [{ id: 'the-beast' }, { id: 'the-dragon' }, { id: 'gone' }];
    expect(await findT3Machine('10.100.0.6', among, reads, T, caches, 100)).toBe('the-dragon');
    expect(await findT3Machine('dragon.example.com', among, reads, T + 10_000, caches, 100)).toBe(
      'the-dragon',
    );
    expect(await findT3Machine('10.100.0.99', among, reads, T + 20_000, caches, 100)).toBeNull();
    expect(await findT3Machine('127.0.0.1', among, reads, T + 20_000, caches, 100)).toBeNull();
    expect(asked.filter((a) => a === 'detail:the-dragon')).toHaveLength(1);
    expect(asked.filter((a) => a === 'lookup:dragon.example.com')).toHaveLength(1);
    // A server whose page couldn't be read is tried again a minute later; the others after ten minutes.
    await findT3Machine('10.100.0.6', among, reads, T + ADDRESS_RETRY_MS, caches, 100);
    expect(asked.filter((a) => a === 'detail:gone')).toHaveLength(2);
    expect(asked.filter((a) => a === 'detail:the-dragon')).toHaveLength(1);
    await findT3Machine('10.100.0.6', among, reads, T + ADDRESS_EVERY_MS, caches, 100);
    expect(asked.filter((a) => a === 'detail:the-dragon')).toHaveLength(2);
  });

  it('says nothing when the servers can’t be read', async () => {
    const { reads } = fakeReads({
      detail: async () => {
        throw new Error('down');
      },
    });
    expect(
      await findT3Machine('10.100.0.6', [{ id: 'the-dragon' }], reads, T, machineCaches(), 100),
    ).toBeNull();
  });
});

describe('the machines’ cards', () => {
  const fleet = deskFleetOf([
    server('pve-01', 'pve-01', { platform: 'proxmox' }),
    server('the-beast', 'thebeast', { cpuPct: 88.4, temperature: { maxC: 92.2, limitC: 90 } }),
    server('the-dragon', 'The Dragon'),
    server('the-titan', 'The Titan', { status: 'offline', cpuPct: 12 }),
  ]);
  /** The hub's last hour of a server: two minutes of points every 30 s, with a gap. */
  const hour = (cpu: number) => {
    const n = 120;
    return {
      server: 'x',
      range: '1h',
      step_seconds: 30,
      as_of: NOW.toISOString(),
      timestamps: Array.from({ length: n }, (_, i) => new Date(T - (n - 1 - i) * 30_000).toISOString()),
      series: {
        cpu_pct: Array.from({ length: n }, (_, i) => (i < 1 ? null : cpu)),
        mem_pct: Array.from({ length: n }, () => 50.4),
      },
    };
  };
  const fakeReads = () => {
    const asked: string[] = [];
    const reads: MachineReads = {
      detail: async (id) => {
        asked.push(`detail:${id}`);
        return id === 'the-dragon' ? { server: { address: '10.100.0.6' } } : { server: { address: null } };
      },
      metrics: async (id) => {
        asked.push(`metrics:${id}`);
        return hour(id === 'the-beast' ? 80 : 20);
      },
      lookup: async () => [],
    };
    return { reads, asked };
  };
  const feed = ship({
    tests: [job('The Dragon', 'running', 't3/house', 'web tests'), job('The Beast', 'queued', 't3/house')],
  });
  const read = (
    over: Partial<Parameters<typeof readMachines>[0]> = {},
    reads = fakeReads().reads,
    caches = machineCaches(),
  ) =>
    readMachines(
      {
        key: 'page',
        fleet,
        fleetDown: false,
        chosen: undefined,
        ship: feed,
        t3Host: '10.100.0.6',
        now: NOW,
        ...over,
      },
      reads,
      caches,
      100,
    );

  it('shows the machines the feed names, T3 Code’s with it, with their figures and their last hour', async () => {
    const got = await read();
    expect(got.state).toBeUndefined();
    expect(got.machines.map((m) => [m.machine.id, m.t3])).toEqual([
      ['the-dragon', true],
      ['the-beast', false],
    ]);
    const [d, b] = got.machines.map((m) => m.machine);
    expect(d).toMatchObject({
      name: 'The Dragon',
      mark: 'debian',
      state: 'ok',
      model: 'AMD Ryzen 9 7950X 16-Core Processor',
      threads: 32,
      cpu: 42,
      memory: 52,
      memoryUsedGb: 66.9,
      memoryGb: 125.6,
      diskPct: 40,
      tempC: 72,
      hot: false,
      upS: 259_242,
    });
    // At most sixty points, oldest first, gaps left out; the line ends at the figure now.
    expect(d?.cpuLine?.length).toBe(DESK_FLOW_MACHINE_POINTS);
    expect(d?.cpuLine?.slice(0, -1).every((p) => p === 20)).toBe(true);
    expect(d?.cpuLine?.at(-1)).toBe(42);
    expect(d?.memoryLine?.at(0)).toBe(50);
    expect(d?.memoryLine?.at(-1)).toBe(52);
    // The Beast is at its sensor's limit: hot, and its card says so; it has the name the feed gives it.
    expect(b).toMatchObject({ name: 'The Beast', cpu: 88, tempC: 92, hot: true, state: 'bad' });
  });

  it('names what else keeps a busy server busy, by how much of its processor each really uses', async () => {
    const guest = (name: string, platform: string, cpu_pct: number, more = {}) => ({
      name,
      platform,
      cpu_pct,
      state: 'running',
      ...more,
    });
    const detail = {
      workloads: {
        // A container's percent is of one thread, a VM's of its own processors.
        docker: { guests: [guest('gradle', 'docker', 900), guest('postgres', 'docker', 4)] },
        incus: {
          guests: [
            guest('ci-worker', 'incus', 80, { vcpu: 16 }),
            guest('old', 'incus', 99, { state: 'stopped' }),
          ],
        },
      },
    };
    expect(busiestGuests(detail, 64)).toEqual(['ci-worker', 'gradle']);
    const got = await read({}, { ...fakeReads().reads, detail: async () => detail });
    expect(got.machines.find((m) => m.machine.id === 'the-beast')?.machine.busyWith).toEqual([
      'ci-worker',
      'gradle',
    ]);
  });

  it('reads a server’s last hour at most once a minute and the fleet once per ten seconds', async () => {
    const caches = machineCaches();
    const { reads, asked } = fakeReads();
    await read({}, reads, caches);
    await read({ now: later(10_000) }, reads, caches);
    expect(asked.filter((a) => a === 'metrics:the-dragon')).toHaveLength(1);
    await read({ now: later(LINE_EVERY_MS) }, reads, caches);
    expect(asked.filter((a) => a === 'metrics:the-dragon')).toHaveLength(2);
    let fleetReads = 0;
    const fleetRead = async () => {
      fleetReads++;
      return fleet;
    };
    await fleetOnce('brw_1', T, fleetRead, caches);
    await fleetOnce('brw_1', T + FLEET_EVERY_MS - 1, fleetRead, caches);
    expect(fleetReads).toBe(1);
    await fleetOnce('brw_1', T + FLEET_EVERY_MS, fleetRead, caches);
    await fleetOnce('brw_2', T + FLEET_EVERY_MS, fleetRead, caches);
    expect(fleetReads).toBe(3);
  });

  it('gives a machine that is off no figures and reads no line for it', async () => {
    const { reads, asked } = fakeReads();
    const got = await read({ chosen: 'the-titan' }, reads);
    const titanCard = got.machines[0]?.machine;
    expect(titanCard).toMatchObject({ id: 'the-titan', state: 'off', threads: 32 });
    expect(titanCard?.cpu).toBeUndefined();
    expect(titanCard?.memory).toBeUndefined();
    expect(titanCard?.cpuLine).toBeUndefined();
    expect(titanCard?.upS).toBeUndefined();
    expect(asked.some((a) => a.startsWith('metrics:'))).toBe(false);
  });

  it('draws no line when the hub’s last hour can’t be read, and keeps the figures', async () => {
    const got = await read(
      {},
      {
        ...fakeReads().reads,
        metrics: async () => {
          throw new Error('down');
        },
      },
    );
    expect(got.machines[0]?.machine.cpu).toBe(42);
    expect(got.machines[0]?.machine.cpuLine).toBeUndefined();
  });

  it('says why there are none: no servers here, none chosen or found, the servers can’t be read', async () => {
    expect(await read({ fleet: null })).toEqual({ machines: [], state: 'none' });
    expect(await read({ fleetDown: true })).toEqual({ machines: [], state: 'down' });
    expect(await read({ chosen: 'gone' })).toEqual({ machines: [], state: 'none' });
    expect(await read({ ship: null, t3Host: null })).toEqual({ machines: [], state: 'none' });
  });
});

describe('what is at work on a machine', () => {
  it('lists T3 Code’s threads, then the steps the feed runs there, at work first, three at most', () => {
    const feed = ship({
      tests: [
        job('The Dragon', 'queued', 't3/finance'),
        job('The Dragon', 'passed', 't3/old'),
        job('The Dragon', 'running', 't3/house', 'web tests'),
        job('The Beast', 'running', 't3/house'),
      ],
      land: { now: job('The Dragon', 'waiting', 't3/fusebox'), queue: [] },
    });
    const work = machineWork(dragon, feed, { n: 5, helpers: 3 });
    expect(work.map((w) => [w.kind, w.state, w.what])).toEqual([
      ['code', 'running', undefined],
      ['tests', 'running', 't3/house'],
      ['land', 'waiting', 't3/fusebox'],
    ]);
    expect(work[0]).toMatchObject({ n: 5, helpers: 3 });
    // The label is the machine's own name: it isn't said again.
    expect(work[1]).toEqual({ kind: 'tests', what: 't3/house', step: 'web tests', state: 'running' });
    expect(machineWork(dragon, feed, { n: 0, helpers: 0 }).map((w) => w.kind)).toEqual([
      'tests',
      'land',
      'tests',
    ]);
  });

  it('keeps a step’s own label, and says an app by its version and platform', () => {
    const feed = ship({
      ci: [job('The Beast · nightly full suite', 'running', 'main')],
      release: { candidate: job('The Beast', 'queued', 'whombat-20261204.31') },
      apps: [{ platform: 'android', version: '3.241.0', to: 'Downloads', job: job('The Beast', 'running') }],
    });
    expect(machineWork(beast, feed, null)).toEqual([
      { kind: 'ci', label: 'The Beast · nightly full suite', what: 'main', state: 'running' },
      { kind: 'app', what: '3.241.0', state: 'running', platform: 'android' },
      { kind: 'candidate', what: 'whombat-20261204.31', state: 'queued' },
    ]);
    expect(machineWork(titan, feed, null)).toEqual([]);
  });
});
