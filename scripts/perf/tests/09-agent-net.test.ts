import { isIP } from 'node:net';
import { expect, it } from 'vitest';
import { HeldPolicy } from '../../../apps/agent-net/src/held.ts';
import { decide, type NetPolicy } from '../../../apps/agent-net/src/rules.ts';
import { SeededRng } from '../lib/prng.ts';
import { addressAt, makeWall, productionList, strictIPv4 } from '../prototypes/09-agent-net.ts';

it('matches every verdict across snapshots, openings, host refresh and expiry', () => {
  const rng = new SeededRng(109);
  const walls = [makeWall('9a'), makeWall('9b')];
  let now = 0;
  const held = new HeldPolicy(() => now);
  const host = { hostAddresses: ['127.0.0.1', '10.100.251.7'], deny: ['127.0.0.0/8', '10.100.250.0/24'] };
  const ports = [25, 80, 443, 20000, 20050, 20099, 20100, 0, 65536, 1.5];
  const addresses = [
    '010.0.0.1',
    '::1',
    '1.2.3.256',
    ' 10.100.0.1',
    '10.100.0.1\n',
    '0x0a.100.0.1',
    '127.0.0.1',
    '127.0.0.2',
    '169.254.169.254',
    '10.100.250.1',
    '10.100.251.7',
    '203.0.113.1',
    addressAt(0),
  ];
  function compare(a: string, p: number) {
    const policy = held.get();
    if (!policy) throw Error('missing policy');
    expect(strictIPv4(a) !== null).toBe(isIP(a) === 4);
    const expected = decide(a, p, policy, host);
    for (const wall of walls) expect(wall.decide(a, p, policy, host)).toEqual(expected);
  }
  for (const size of [0, 32, 200, 1024, 1025, 3200, 4096]) {
    const production = productionList(size);
    for (const lan of [true, false]) {
      const policy: NetPolicy = { production, lan, homeNetworks: [], open: [] };
      held.set(policy);
      for (let i = 0; i < 180; i++) {
        const n = rng.u32();
        const a =
          i % 2
            ? `10.100.${n >>> 24}.${n & 255}`
            : [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.');
        compare(a, rng.pick(ports.slice(0, 7)));
      }
      for (const port of [null, 25, 443]) {
        held.set({ ...policy, open: addresses.map((address) => ({ address, port, ttlMs: 10 })) });
        for (const address of addresses) for (const p of ports) compare(address, p);
        now += 10;
        for (const p of ports) compare(addressAt(0), p);
      }
    }
  }
  held.set({
    lan: false,
    homeNetworks: ['10.100.0.0/16'],
    production: ['invalid', '10.100.0.1/29', '10.100.0.2/31'],
    open: [{ address: '10.100.0.1 ', port: 443, ttlMs: 100 }],
  });
  compare(addressAt(0), 443);
  host.hostAddresses = [addressAt(0)];
  compare(addressAt(0), 443);
});

it('reuses unchanged production addresses on a newly decoded policy and refreshes changed ranges', () => {
  const host = { hostAddresses: [], deny: [] };
  for (const wall of [makeWall('9a'), makeWall('9b')]) {
    const base = { production: productionList(4096), open: [], homeNetworks: [], lan: true };
    wall.prepare(base, host);
    const address = addressAt(10);
    const renewed = { ...base, production: [...base.production], open: [{ address, port: 443 }] };
    wall.prepare(renewed, host);
    expect(wall.productionCompilations).toBe(1);
    expect(wall.decide(address, 443, renewed, host)).toEqual({ ok: true });
    const changed = { ...base, production: base.production.filter((_, i) => i !== 10) };
    expect(wall.decide(address, 80, changed, host)).toEqual(decide(address, 80, changed, host));
    expect(wall.productionCompilations).toBe(2);
  }
});
