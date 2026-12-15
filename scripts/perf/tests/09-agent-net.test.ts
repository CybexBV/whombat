import { isIP } from 'node:net';
import { describe, expect, it } from 'vitest';
import { HeldPolicy } from '../../../apps/agent-net/src/held.ts';
import {
  decide,
  inAny,
  ipv4ToNumber,
  type NetPolicy,
  parseV4Cidr,
} from '../../../apps/agent-net/src/rules.ts';
import {
  decideBaseline,
  HeldPolicyBaseline,
  inAnyBaseline,
  ipv4ToNumberBaseline,
  parseV4CidrBaseline,
} from '../baselines/09-agent-net-baseline.ts';
import { SeededRng } from '../lib/prng.ts';
import { addressAt, makeWall, productionList, strictIPv4 } from '../prototypes/09-agent-net.ts';

describe('Path 09: integrated agent-net firewall equivalence', () => {
  it('matches baseline verdicts across small/large policies, openings, expiry, malformed inputs and host refresh', () => {
    const rng = new SeededRng(109);
    const proto9a = makeWall('9a');
    let now = 0;
    const held = new HeldPolicy(() => now);
    const heldBase = new HeldPolicyBaseline(() => now);
    const host = { hostAddresses: ['127.0.0.1', '10.100.251.7'], deny: ['127.0.0.0/8', '10.100.250.0/24'] };
    const ports = [25, 80, 443, 20000, 20050, 20099, 20100, 0, -1, 65536, 1.5, Number.NaN];
    const addresses = [
      '',
      '0.0.0.0',
      '255.255.255.255',
      '010.0.0.1',
      '10.00.0.1',
      '::1',
      '::ffff:10.100.0.1',
      '1.2.3.256',
      '1.2.3',
      '1.2.3.4.5',
      '1.2.3.',
      '.1.2.3',
      '1..2.3',
      ' 10.100.0.1',
      '10.100.0.1\n',
      '0x0a.100.0.1',
      '127.0.0.1',
      '127.0.0.2',
      '169.254.169.254',
      '100.100.100.200',
      '10.100.250.1',
      '10.100.251.7',
      '203.0.113.1',
      addressAt(0),
    ];

    const cidrSamples = [
      '',
      '   ',
      '0.0.0.0/0',
      '0.0.0.0/1',
      '128.0.0.0/1',
      '10.0.0.1/31',
      '10.0.0.1/32',
      '255.255.255.255/32',
      '  10.100.0.5/024  ',
      '10.100.0.5/24/extra',
      '10.100.0.1/',
      '10.100.0.1/33',
      '10.100.0.1/-1',
      '10.100.0.1/1.5',
      '10.100.0.1/ 24',
      '10.100.0.1 /24',
      '10.100.0.1/+24',
      '010.100.0.1/24',
      '::1/128',
      'invalid',
    ];
    for (const c of cidrSamples) {
      expect(parseV4Cidr(c), c).toEqual(parseV4CidrBaseline(c));
    }

    function compare(a: string, p: number) {
      const policy = held.get();
      const basePolicy = heldBase.get();
      if (!policy || !basePolicy) throw Error('missing policy');
      expect(ipv4ToNumber(a)).toBe(ipv4ToNumberBaseline(a));
      expect(ipv4ToNumber(a) !== null).toBe(isIP(a) === 4);
      expect(strictIPv4(a) !== null).toBe(isIP(a) === 4);
      const expected = decideBaseline(a, p, basePolicy, host);
      expect(decide(a, p, policy, host)).toEqual(expected);
      expect(decide(a, p, basePolicy, host)).toEqual(expected);
      expect(proto9a.decide(a, p, basePolicy, host)).toEqual(expected);
    }

    for (const size of [0, 1, 32, 200, 1024, 1025, 3200, 4096]) {
      const production = productionList(size);
      for (const lan of [true, false]) {
        const policy: NetPolicy = { production, lan, homeNetworks: [], open: [] };
        held.set(policy);
        heldBase.set(policy);
        for (let i = 0; i < 180; i++) {
          const n = rng.u32();
          const a =
            i % 2
              ? `10.100.${n >>> 24}.${n & 255}`
              : [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.');
          compare(a, rng.pick(ports.slice(0, 7)));
        }
        for (const port of [null, 25, 443]) {
          const withOpen = { ...policy, open: addresses.map((address) => ({ address, port, ttlMs: 10 })) };
          held.set(withOpen);
          heldBase.set(withOpen);
          for (const address of addresses) for (const p of ports) compare(address, p);
          // 1ms before expiry: still open
          now += 9;
          for (const p of ports) compare(addressAt(0), p);
          // Exact expiry tick: closed
          now += 1;
          for (const p of ports) compare(addressAt(0), p);
        }
      }
    }

    const malformedPolicy: NetPolicy = {
      lan: false,
      homeNetworks: ['10.100.0.0/16', 'bad-cidr', '::1/128'],
      production: ['invalid', '10.100.0.1/29', '10.100.0.2/31', '010.0.0.1/24'],
      open: [{ address: '10.100.0.1 ', port: 443, ttlMs: 100 }],
    };
    held.set(malformedPolicy);
    heldBase.set(malformedPolicy);
    compare(addressAt(0), 443);
    expect(inAny(addressAt(0), malformedPolicy.production)).toBe(
      inAnyBaseline(addressAt(0), malformedPolicy.production),
    );
    host.hostAddresses = [addressAt(0)];
    compare(addressAt(0), 443);
  });

  it('reuses unchanged frozen ranges on renewed policies, refreshes changed ranges, and honors mutable edits', () => {
    const host = { hostAddresses: [] as string[], deny: [] as string[] };
    const held = new HeldPolicy(() => 0);
    const base: NetPolicy = {
      production: productionList(4096),
      open: [],
      homeNetworks: ['10.100.0.0/16'],
      lan: true,
    };
    held.set(base);
    const first = held.get() as NetPolicy;
    const address = addressAt(10);

    // Newly decoded renewal with identical production/home lists reuses frozen compiled arrays.
    const renewed: NetPolicy = {
      ...base,
      homeNetworks: [...base.homeNetworks],
      production: [...base.production],
      open: [{ address, port: 443, ttlMs: 100 }],
    };
    held.set(renewed);
    const afterRenew = held.get() as NetPolicy;
    expect(afterRenew.production).toBe(first.production);
    expect(afterRenew.homeNetworks).toBe(first.homeNetworks);
    expect(decide(address, 443, afterRenew, host)).toEqual(decideBaseline(address, 443, renewed, host));

    // Removing one production entry invalidates the frozen snapshot immediately.
    const changed: NetPolicy = {
      ...base,
      production: base.production.filter((_, i) => i !== 10),
    };
    held.set(changed);
    const afterChange = held.get() as NetPolicy;
    expect(afterChange.production).not.toBe(first.production);
    expect(decide(address, 80, afterChange, host)).toEqual(decideBaseline(address, 80, changed, host));

    // Unfrozen mutable arrays mutated in place still reflect every change immediately.
    const mutable: NetPolicy = {
      homeNetworks: ['10.2.0.0/16'],
      lan: false,
      production: [],
      open: [],
    };
    expect(decide('10.2.3.4', 443, mutable, host)).toEqual(decideBaseline('10.2.3.4', 443, mutable, host));
    mutable.production.push('10.2.3.0/24');
    expect(decide('10.2.3.4', 443, mutable, host)).toEqual(decideBaseline('10.2.3.4', 443, mutable, host));
    host.deny.push('10.2.3.4');
    expect(decide('10.2.3.4', 443, mutable, host)).toEqual(decideBaseline('10.2.3.4', 443, mutable, host));
  });
});
