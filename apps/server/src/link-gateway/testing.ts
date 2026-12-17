/**
 * Tests only: a stand-in for the box's USB phone service on a Unix socket of a test's own, speaking the control
 * socket's contract (docs/link-gateway-protocol.md section 3), and the shared status example every side checks.
 * It keeps one lease like the daemon, answers `no_lease` for a code that holds none, and records each call without
 * its secret (only whether it was the leased one).
 */
import { createPublicKey, publicEncrypt } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import {
  LINK_GATEWAY_CONTROL_ERROR_STATUS,
  LINK_GATEWAY_CONTROL_PATHS,
  LINK_GATEWAY_CONTROL_REPLIES,
  type LinkGatewayAdb,
  type LinkGatewayControlErrorCode,
  type LinkGatewayControlOp,
  type LinkGatewayFailoverSettings,
  type LinkGatewayPhoneState,
  type LinkGatewayStatus,
} from '@whombat/core';

const EXAMPLES = new URL(
  '../../../../appliance/network/linkgateway/peer/testdata/control-messages.json',
  import.meta.url,
);

/** The shared examples' status reply: a paired Pixel 9 Pro XL that is fine, the backup on and ready. */
export function exampleStatus(): LinkGatewayStatus {
  const file = JSON.parse(readFileSync(EXAMPLES, 'utf8')) as {
    valid: { kind: string; op?: string; message: unknown }[];
  };
  const found = file.valid.find((m) => m.kind === 'reply' && m.op === 'status');
  if (!found) throw new Error('no status example');
  return LINK_GATEWAY_CONTROL_REPLIES.status.parse(found.message) as LinkGatewayStatus;
}

/** One call the fake took: its op, its body without the secret, and whether its secret was the leased one then. */
export interface FakeCall {
  op: LinkGatewayControlOp;
  body: Record<string, unknown>;
  leased: boolean;
  secret: string;
}

export interface FakeLinkGateway {
  readonly socketPath: string;
  /** The code the service holds a lease for now; null: none (a restart, a forget). */
  lease: string | null;
  /** The code the Pixel shows: a lease of any other code answers `wrong_key`. Null: any code pairs. */
  pixelCode: string | null;
  /** The Pixel's state when it isn't about the code (absent, not_enabled …). */
  phone: LinkGatewayPhoneState;
  /** The latest USB diagnostics. A test sets the operation reply with raw.adb. */
  adb: LinkGatewayAdb | null;
  /** The backup's saved settings. */
  failover: LinkGatewayFailoverSettings;
  /** The next action's immediate outcome. */
  outcome: 'accepted' | 'busy_call' | 'busy_guard';
  /** What the Pixel answers to `forget` with `unpair`. */
  unpair: 'done' | 'unreachable' | 'refused' | 'skipped';
  /** An op that gets no answer at all (the request is read, nothing is written back). */
  silent: LinkGatewayControlOp | null;
  /** An op answered with this raw reply instead. */
  raw: Partial<Record<LinkGatewayControlOp, { status: number; body: string }>>;
  readonly calls: FakeCall[];
  close(): Promise<void>;
}

/** Starts the fake on `socketPath` (a path in the test's own temporary folder). */
export async function startFakeLinkGateway(socketPath: string): Promise<FakeLinkGateway> {
  const ops = new Map(
    (Object.entries(LINK_GATEWAY_CONTROL_PATHS) as [LinkGatewayControlOp, string][]).map(([op, path]) => [
      path,
      op,
    ]),
  );
  const fake: FakeLinkGateway = {
    socketPath,
    lease: null,
    pixelCode: null,
    phone: 'ready',
    adb: null,
    failover: { enabled: false, budget_mb: null },
    outcome: 'accepted',
    unpair: 'done',
    silent: null,
    raw: {},
    calls: [],
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
  const phoneNow = (secret: string): LinkGatewayStatus['phone'] => {
    if (fake.pixelCode !== null && secret !== fake.pixelCode) return { state: 'wrong_key' };
    if (fake.phone !== 'ready') return { state: fake.phone };
    const example = exampleStatus().phone;
    return example;
  };
  const failoverNow = (): LinkGatewayStatus['failover'] => {
    const base = exampleStatus().failover;
    return fake.failover.enabled
      ? { ...base, enabled: true, state: 'standby', readiness: 'ready', budget_mb: fake.failover.budget_mb }
      : { ...base, enabled: false, state: 'off', readiness: 'disabled', budget_mb: fake.failover.budget_mb };
  };
  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const op = ops.get(req.url ?? '');
      const send = (status: number, body: unknown) => {
        const text = typeof body === 'string' ? body : JSON.stringify(body);
        res.writeHead(status, {
          'content-type': 'application/json',
          'content-length': Buffer.byteLength(text),
        });
        res.end(text);
      };
      const refuse = (code: LinkGatewayControlErrorCode) =>
        send(LINK_GATEWAY_CONTROL_ERROR_STATUS[code], { error: code });
      if (!op || req.method !== 'POST') return refuse('not_found');
      let body: Record<string, unknown>;
      try {
        body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
      } catch {
        return refuse('bad_request');
      }
      const { secret, ...rest } = body;
      const code = typeof secret === 'string' ? secret : '';
      fake.calls.push({ op, body: rest, leased: fake.lease !== null && fake.lease === code, secret: code });
      if (fake.silent === op) return;
      const raw = fake.raw[op];
      if (raw) return send(raw.status, raw.body);
      const active = { state: 'active' as const, expires_in_s: 600 };
      switch (op) {
        case 'pair': {
          if (fake.lease || !fake.pixelCode || fake.phone === 'not_enabled') return refuse('not_enabled');
          if (secret !== undefined || typeof rest.public_key !== 'string') return refuse('bad_request');
          const key = createPublicKey({
            key: Buffer.from(rest.public_key, 'base64'),
            type: 'spki',
            format: 'der',
          });
          const wrapped = publicEncrypt({ key, oaepHash: 'sha256' }, Buffer.from(fake.pixelCode, 'hex'));
          return send(200, { wrapped: wrapped.toString('base64') });
        }
        case 'provision': {
          fake.lease = code;
          return send(200, { lease: active, phone: phoneNow(code) });
        }
        case 'renew':
          return fake.lease === code ? send(200, { lease: active }) : refuse('no_lease');
        case 'forget': {
          if (fake.lease !== code) return send(200, { lease: { state: 'none' }, unpair: 'skipped' });
          fake.lease = null;
          return send(200, { lease: { state: 'none' }, unpair: rest.unpair ? fake.unpair : 'skipped' });
        }
        case 'status':
          if (fake.lease !== code) return refuse('no_lease');
          return send(200, {
            v: 1,
            lease: active,
            usb: { state: 'ready' },
            phone: phoneNow(code),
            failover: failoverNow(),
            ...(fake.adb ? { adb: fake.adb } : {}),
          });
        case 'adb':
          if (fake.lease !== code) return refuse('no_lease');
          return fake.adb ? send(200, { adb: fake.adb }) : refuse('not_found');
        case 'action':
          if (fake.lease !== code) return refuse('no_lease');
          return send(
            200,
            fake.outcome === 'accepted'
              ? { result: { outcome: 'accepted', id: '0123456789abcdef' } }
              : { result: { outcome: fake.outcome } },
          );
        case 'settings': {
          if (fake.lease !== code) return refuse('no_lease');
          fake.failover = rest.failover as LinkGatewayFailoverSettings;
          return send(200, { failover: failoverNow() });
        }
      }
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(socketPath, () => resolve());
  });
  return fake;
}
