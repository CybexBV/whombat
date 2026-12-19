/**
 * Differential tests verifying the zero-dependency validators in `rules.ts` and `control.ts` accept, reject, and strip
 * fields identically to the original Zod v4 schemas across valid, boundary, and adversarial inputs.
 */
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { parseControlRequest } from './control';
import {
  HOME_NETWORKS_MAX,
  OPENING_TTL_MAX_MS,
  OPENINGS_MAX,
  POLICY_ADDRESS_MAX_LEN,
  PRODUCTION_ADDRESSES_MAX,
  parseNetPolicy,
  parseTimedOpening,
} from './rules';

const RefOpening = z.object({
  address: z.string().max(POLICY_ADDRESS_MAX_LEN),
  port: z.number().int().min(1).max(65535).nullable(),
});

const RefTimedOpening = RefOpening.extend({
  ttlMs: z.number().int().min(1).max(OPENING_TTL_MAX_MS),
});

const RefNetPolicy = z.object({
  homeNetworks: z.array(z.string().max(POLICY_ADDRESS_MAX_LEN)).max(HOME_NETWORKS_MAX),
  lan: z.boolean(),
  production: z.array(z.string().max(POLICY_ADDRESS_MAX_LEN)).max(PRODUCTION_ADDRESSES_MAX),
  open: z.array(RefTimedOpening).max(OPENINGS_MAX),
});

const RefControlRequest = z.discriminatedUnion('op', [
  z.object({ op: z.literal('policy'), policy: RefNetPolicy }),
  z.object({ op: z.literal('status') }),
]);

function assertControlParity(input: unknown): void {
  const ref = RefControlRequest.safeParse(input);
  const actual = parseControlRequest(input);
  if (ref.success) {
    expect(actual).toEqual(ref.data);
  } else {
    expect(actual).toBeNull();
  }
}

function assertPolicyParity(input: unknown): void {
  const ref = RefNetPolicy.safeParse(input);
  const actual = parseNetPolicy(input);
  if (ref.success) {
    expect(actual).toEqual(ref.data);
  } else {
    expect(actual).toBeNull();
  }
}

describe('agent-net zero-dep validator parity with Zod v4', () => {
  const validPolicy = {
    homeNetworks: ['10.100.0.0/16'],
    lan: true,
    production: ['203.0.113.10'],
    open: [{ address: '203.0.113.10', port: 443, ttlMs: 60_000 }],
  };

  it('matches Zod on valid requests, null ports, boundary limits, and unknown-key stripping', () => {
    const cases: unknown[] = [
      { op: 'status' },
      { op: 'status', extra: 'ignored', nested: { a: 1 } },
      { op: 'policy', policy: validPolicy },
      { op: 'policy', policy: { ...validPolicy, extra: 123 }, topExtra: true },
      {
        op: 'policy',
        policy: {
          homeNetworks: [],
          lan: false,
          production: [],
          open: [
            { address: '', port: null, ttlMs: 1, extra: 'drop' },
            { address: 'a'.repeat(POLICY_ADDRESS_MAX_LEN), port: 1, ttlMs: OPENING_TTL_MAX_MS },
            { address: '203.0.113.1', port: 65535, ttlMs: 2 },
          ],
        },
      },
      {
        op: 'policy',
        policy: {
          homeNetworks: Array.from({ length: HOME_NETWORKS_MAX }, (_, i) => `10.100.${i}.0/24`),
          lan: true,
          production: Array.from(
            { length: PRODUCTION_ADDRESSES_MAX },
            (_, i) => `203.0.${i >> 8}.${i & 255}`,
          ),
          open: Array.from({ length: OPENINGS_MAX }, (_, i) => ({
            address: `203.0.113.${i & 255}`,
            port: i === 0 ? null : i,
            ttlMs: 1000,
          })),
        },
      },
    ];
    for (const c of cases) assertControlParity(c);
  });

  it('matches Zod on every boundary violation and malformed shape', () => {
    const badPolicies: unknown[] = [
      null,
      undefined,
      false,
      42,
      'policy',
      [],
      {},
      { ...validPolicy, homeNetworks: '10.100.0.0/16' },
      { ...validPolicy, homeNetworks: [123] },
      { ...validPolicy, homeNetworks: ['x'.repeat(POLICY_ADDRESS_MAX_LEN + 1)] },
      { ...validPolicy, homeNetworks: Array.from({ length: HOME_NETWORKS_MAX + 1 }, () => '10.100.0.0/16') },
      { ...validPolicy, lan: 'true' },
      { ...validPolicy, lan: 1 },
      { ...validPolicy, lan: null },
      { ...validPolicy, production: ['x'.repeat(POLICY_ADDRESS_MAX_LEN + 1)] },
      {
        ...validPolicy,
        production: Array.from({ length: PRODUCTION_ADDRESSES_MAX + 1 }, () => '203.0.113.1'),
      },
      { ...validPolicy, open: 'none' },
      {
        ...validPolicy,
        open: Array.from({ length: OPENINGS_MAX + 1 }, () => ({
          address: '203.0.113.1',
          port: 443,
          ttlMs: 1000,
        })),
      },
      { ...validPolicy, open: [{ address: 'x'.repeat(POLICY_ADDRESS_MAX_LEN + 1), port: 443, ttlMs: 1000 }] },
      { ...validPolicy, open: [{ address: 123, port: 443, ttlMs: 1000 }] },
      { ...validPolicy, open: [{ address: '203.0.113.1', port: 0, ttlMs: 1000 }] },
      { ...validPolicy, open: [{ address: '203.0.113.1', port: -1, ttlMs: 1000 }] },
      { ...validPolicy, open: [{ address: '203.0.113.1', port: 65536, ttlMs: 1000 }] },
      { ...validPolicy, open: [{ address: '203.0.113.1', port: 443.5, ttlMs: 1000 }] },
      { ...validPolicy, open: [{ address: '203.0.113.1', port: Number.NaN, ttlMs: 1000 }] },
      { ...validPolicy, open: [{ address: '203.0.113.1', port: Number.POSITIVE_INFINITY, ttlMs: 1000 }] },
      { ...validPolicy, open: [{ address: '203.0.113.1', port: '443', ttlMs: 1000 }] },
      { ...validPolicy, open: [{ address: '203.0.113.1', port: undefined, ttlMs: 1000 }] },
      { ...validPolicy, open: [{ address: '203.0.113.1', port: 443, ttlMs: 0 }] },
      { ...validPolicy, open: [{ address: '203.0.113.1', port: 443, ttlMs: -5 }] },
      { ...validPolicy, open: [{ address: '203.0.113.1', port: 443, ttlMs: OPENING_TTL_MAX_MS + 1 }] },
      { ...validPolicy, open: [{ address: '203.0.113.1', port: 443, ttlMs: 10.5 }] },
      { ...validPolicy, open: [{ address: '203.0.113.1', port: 443, ttlMs: Number.NaN }] },
      { ...validPolicy, open: [{ address: '203.0.113.1', port: 443, ttlMs: '1000' }] },
      { ...validPolicy, open: [null] },
      { ...validPolicy, open: [[]] },
    ];
    for (const p of badPolicies) {
      assertPolicyParity(p);
      assertControlParity({ op: 'policy', policy: p });
    }

    const badRequests: unknown[] = [
      null,
      undefined,
      '',
      123,
      true,
      [],
      {},
      { op: 'unknown' },
      { op: 1 },
      { op: 'policy' },
      { op: 'policy', policy: null },
      JSON.parse(
        '{"op":"policy","__proto__":{"polluted":true},"policy":{"homeNetworks":[],"lan":false,"production":[],"open":[]}}',
      ),
    ];
    for (const r of badRequests) assertControlParity(r);
  });

  it('rejects sparse arrays and matches Zod across deterministic fuzz inputs', () => {
    const sparse = new Array<string>(2);
    sparse[0] = '10.100.0.0/16';
    assertPolicyParity({ ...validPolicy, homeNetworks: sparse });

    let seed = 0x517cc1b7;
    const next = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed;
    };
    const atoms: unknown[] = [
      null,
      undefined,
      true,
      false,
      0,
      -0,
      1,
      443,
      65535,
      65536,
      1.5,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      OPENING_TTL_MAX_MS,
      OPENING_TTL_MAX_MS + 1,
      '',
      'status',
      'policy',
      '203.0.113.1',
      'x'.repeat(61),
      [],
      {},
    ];
    const pick = () => atoms[next() % atoms.length];

    for (let i = 0; i < 400; i++) {
      const opening = { address: pick(), port: pick(), ttlMs: pick() };
      const refOpen = RefTimedOpening.safeParse(opening);
      const actOpen = parseTimedOpening(opening);
      expect(actOpen === null ? { ok: false } : { ok: true, data: actOpen }).toEqual(
        refOpen.success ? { ok: true, data: refOpen.data } : { ok: false },
      );

      const candidate =
        i % 4 === 0
          ? { op: pick(), policy: pick() }
          : {
              op: i % 2 === 0 ? 'policy' : 'status',
              policy: {
                homeNetworks: i % 3 === 0 ? [pick()] : pick(),
                lan: pick(),
                production: i % 5 === 0 ? [pick()] : pick(),
                open: i % 2 === 0 ? [opening] : pick(),
              },
            };
      assertControlParity(candidate);
    }
  });
});
