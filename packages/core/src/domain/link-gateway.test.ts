import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
// The examples the Go client and the daemon check too.
import controlMessages from '../../../../appliance/network/linkgateway/peer/testdata/control-messages.json' with {
  type: 'json',
};
import phoneMessages from '../../../../appliance/network/linkgateway/peer/testdata/phone-messages.json' with {
  type: 'json',
};
import vectors from '../../../../appliance/network/linkgateway/peer/testdata/vectors.json' with {
  type: 'json',
};
import {
  formatLinkGatewayPairingCode,
  LINK_GATEWAY_ACTION_RULES,
  LINK_GATEWAY_ACTIONS,
  LINK_GATEWAY_CONTROL_ERROR_STATUS,
  LINK_GATEWAY_CONTROL_OPS,
  LINK_GATEWAY_CONTROL_PATHS,
  LINK_GATEWAY_CONTROL_REPLIES,
  LINK_GATEWAY_CONTROL_REQUESTS,
  LINK_GATEWAY_LOOK_OPS,
  LINK_GATEWAY_PHONE_ERROR_STATUS,
  LinkGatewayAction,
  LinkGatewayAdb,
  LinkGatewayChallengeReply,
  LinkGatewayChallengeRequest,
  LinkGatewayControlError,
  type LinkGatewayControlOp,
  LinkGatewayExchangeReply,
  LinkGatewayExchangeRequest,
  LinkGatewayPairingCode,
  LinkGatewayPhoneError,
  type LinkGatewayPhoneOp,
  LinkGatewayPhoneReply,
  LinkGatewayPhoneRequest,
  LinkGatewayReport,
  LinkGatewayStatus,
  linkGatewayPhoneReplyFor,
  normalizeLinkGatewayPairingCode,
} from './link-gateway.js';

interface Case {
  kind: string;
  op?: string;
  status?: number;
  why?: string;
  message: unknown;
}
interface Cases {
  valid: Case[];
  invalid: Case[];
}

const PHONE_KINDS: Record<string, z.ZodType> = {
  challenge_request: LinkGatewayChallengeRequest,
  challenge_reply: LinkGatewayChallengeReply,
  exchange_request: LinkGatewayExchangeRequest,
  exchange_reply: LinkGatewayExchangeReply,
  error: LinkGatewayPhoneError,
  request: LinkGatewayPhoneRequest,
  report: LinkGatewayReport,
};

function phoneSchema(c: Case): z.ZodType {
  if (c.kind === 'reply') return linkGatewayPhoneReplyFor(c.op as LinkGatewayPhoneOp);
  const schema = PHONE_KINDS[c.kind];
  if (!schema) throw new Error(`no schema for ${c.kind}`);
  return schema;
}

function controlSchema(c: Case): z.ZodType {
  if (c.kind === 'error') return LinkGatewayControlError;
  const op = c.op as LinkGatewayControlOp;
  return c.kind === 'request' ? LINK_GATEWAY_CONTROL_REQUESTS[op] : LINK_GATEWAY_CONTROL_REPLIES[op];
}

const label = (c: Case) => `${c.kind} ${c.op ?? ''} ${c.why ?? ''}`.trim();

describe('Link Gateway over USB: the shared examples', () => {
  const phone = phoneMessages as Cases;
  const control = controlMessages as Cases;

  it.each(phone.valid.map((c) => [label(c), c] as const))('phone accepts %s', (_, c) => {
    expect(phoneSchema(c).safeParse(c.message).error?.issues).toBeUndefined();
  });
  it.each(phone.invalid.map((c) => [label(c), c] as const))('phone refuses %s', (_, c) => {
    expect(phoneSchema(c).safeParse(c.message).success).toBe(false);
  });
  it.each(control.valid.map((c) => [label(c), c] as const))('control accepts %s', (_, c) => {
    expect(controlSchema(c).safeParse(c.message).error?.issues).toBeUndefined();
    if (c.kind === 'error') {
      const code = (c.message as { error: keyof typeof LINK_GATEWAY_CONTROL_ERROR_STATUS }).error;
      expect(LINK_GATEWAY_CONTROL_ERROR_STATUS[code]).toBe(c.status);
    }
  });
  it.each(control.invalid.map((c) => [label(c), c] as const))('control refuses %s', (_, c) => {
    expect(controlSchema(c).safeParse(c.message).success).toBe(false);
  });

  it('covers every op and every action', () => {
    const ops = (cases: Case[], kind: string) =>
      new Set(cases.filter((c) => c.kind === kind).map((c) => c.op));
    expect([...ops(control.valid, 'request')].sort()).toEqual([...LINK_GATEWAY_CONTROL_OPS].sort());
    expect([...ops(control.valid, 'reply')].sort()).toEqual([...LINK_GATEWAY_CONTROL_OPS].sort());
    const actions = new Set(
      phone.valid
        .filter((c) => c.kind === 'request')
        .map((c) => (c.message as { action?: { action: string } }).action?.action)
        .filter(Boolean),
    );
    expect([...actions].sort()).toEqual([...LINK_GATEWAY_ACTIONS].sort());
  });

  it('drops what a newer daemon adds to a status, and never passes it on', () => {
    const extra = control.valid.find((c) => c.op === 'status' && 'newer_field' in (c.message as object));
    const parsed = LinkGatewayStatus.parse(extra?.message);
    expect(parsed).not.toHaveProperty('newer_field');
    expect(parsed.failover).not.toHaveProperty('newer');
  });
});

describe('Link Gateway over USB: the pairing code', () => {
  it.each(vectors.codes.valid.map((c) => [JSON.stringify(c.input), c] as const))('reads %s', (_, c) => {
    expect(normalizeLinkGatewayPairingCode(c.input)).toBe(c.secret);
    expect(LinkGatewayPairingCode.parse(c.input)).toBe(c.secret);
    expect(formatLinkGatewayPairingCode(c.secret)).toBe(c.code);
  });
  it.each(vectors.codes.invalid.map((c) => [JSON.stringify(c), c] as const))('refuses %s', (_, input) => {
    expect(normalizeLinkGatewayPairingCode(input)).toBeNull();
    expect(LinkGatewayPairingCode.safeParse(input).success).toBe(false);
  });
});

describe('Link Gateway over USB: the rules', () => {
  it('lets the guard refuse only what cuts mobile data, and keeps every action idle-only', () => {
    const cuts = LINK_GATEWAY_ACTIONS.filter((a) => LINK_GATEWAY_ACTION_RULES[a].cutsMobileData);
    expect(cuts).toEqual(['phone_reboot', 'mobile_reconnect', 'tether_repair']);
    expect(LINK_GATEWAY_ACTIONS.every((a) => LINK_GATEWAY_ACTION_RULES[a].idleOnly)).toBe(true);
  });

  it('has one path per op and only status looks', () => {
    expect(new Set(Object.values(LINK_GATEWAY_CONTROL_PATHS)).size).toBe(LINK_GATEWAY_CONTROL_OPS.length);
    expect(LINK_GATEWAY_LOOK_OPS).toEqual(['status']);
  });

  it('reads a phone reply only as the answer to its own request', () => {
    const guard = { op: 'guard', guard: { held: true, remaining_s: 180 } };
    expect(LinkGatewayPhoneReply.safeParse(guard).success).toBe(true);
    expect(linkGatewayPhoneReplyFor('guard').safeParse(guard).success).toBe(true);
    expect(linkGatewayPhoneReplyFor('action').safeParse(guard).success).toBe(false);
  });

  it('gives each phone refusal its status', () => {
    expect(LINK_GATEWAY_PHONE_ERROR_STATUS).toMatchObject({
      stale_challenge: 409,
      bad_box: 401,
      slow_down: 429,
    });
  });

  it('refuses an action that carries another action’s fields', () => {
    expect(LinkGatewayAction.safeParse({ action: 'tether_repair', care: true }).success).toBe(false);
  });
});

describe('the box’s USB debugging status', () => {
  const sample = {
    enabled: true,
    state: 'ready',
    session: 'connected',
    remaining_s: 600,
    fingerprint: 'AB:CD:EF:00:11:22:33:44:55:66:77:88:99:AA:BB:CC',
    version: '0.20.1',
    running: false,
    idle: true,
  };
  it('keeps bounded Android readings without identifiers, logs or network names', () => {
    const safe = {
      complete: false,
      boot: { user_unlocked: true, keyguard_locked: true },
      network: { wifi: { rssi_dbm: -57 } },
    };
    const diagnostics = {
      ...safe,
      serial: 'private',
      log: 'private',
      network: { wifi: { ...safe.network.wifi, ssid: 'private' } },
    };
    expect(LinkGatewayAdb.parse({ ...sample, diagnostics }).diagnostics).toEqual(safe);
  });

  it.each([
    { update: { security_patch: 'private' } },
    { gateway: { permissions: { missing_required: ['unknown'] } } },
    { network: { wifi: { rssi_dbm: 1 } } },
    { hardware: { sim_slots_ready: 2, sim_slots_present: 1 } },
    { system: { storage: { free_mb: 200, total_mb: 100 } } },
    { recovery: { status: 'healthy', can_start: true, recommended_action: 'shell' } },
  ])('refuses invalid Android diagnostics %o', (facts) => {
    expect(LinkGatewayAdb.safeParse({ ...sample, diagnostics: { complete: true, ...facts } }).success).toBe(
      false,
    );
  });

  it('separates the display copy from fresh Android facts', () => {
    const last_check = { age_s: 61, diagnostics: { complete: false } };
    const adb = { enabled: true, state: 'unknown', session: 'closed', remaining_s: 0, last_check };
    expect(LinkGatewayAdb.parse(adb)).toEqual(adb);
    for (const invalid of [
      { enabled: false },
      { state: 'ready' },
      { state: 'unauthorized' },
      { running: false },
      { idle: true },
      { version: '0.21.0' },
      { last_check: { ...last_check, age_s: 59 } },
      { last_check: { ...last_check, age_s: 600 } },
      { last_check: { age_s: 61 } },
    ]) {
      expect(LinkGatewayAdb.safeParse({ ...adb, ...invalid }).success).toBe(false);
    }
  });

  it('only carries the fixed readings and public fingerprint', () => {
    expect(LinkGatewayAdb.parse({ ...sample, serial: 'private', output: 'private' })).toEqual(sample);
    expect(LinkGatewayPhoneRequest.safeParse({ op: 'adb', action: 'open' }).success).toBe(false);
  });

  it.each([
    { version: '1.2.3-beta' },
    { fingerprint: sample.fingerprint.toLowerCase() },
    { fingerprint: sample.fingerprint.slice(3) },
    { result: 'success' },
    { running: 'yes' },
    { enabled: false, recovery: { enabled: false, state: 'paused', attempts: 0 } },
    { enabled: false, diagnostics: { complete: false } },
    { state: 'unauthorized', diagnostics: { complete: false } },
    { recovery: { enabled: true, state: 'starting', attempts: 101 } },
    { recovery: { enabled: true, state: 'watching', attempts: 3, last_attempt_s: 2147483648 } },
    { recovery: { enabled: true, state: 'starting', attempts: -1 } },
    { recovery: { enabled: false, state: 'script', attempts: 0 } },
    { recovery: { enabled: true, state: 'watching', attempts: 0, last_attempt_s: -1 } },
    { remaining_s: -1 },
    { remaining_s: 0.1 },
    { remaining_s: 601 },
    { session: 'waiting', remaining_s: 61 },
    { session: 'closed', remaining_s: 1 },
  ])('refuses invalid readings %o', (change) => {
    expect(LinkGatewayAdb.safeParse({ ...sample, ...change }).success).toBe(false);
  });
});
