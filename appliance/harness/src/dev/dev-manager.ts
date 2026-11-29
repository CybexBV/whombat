/**
 * Dev manager stand-in (IN-09): serves the appliance-local IPC contract's manager socket
 * (`@whombat/control-contracts/local` MANAGER_PATHS, docs/local-ipc.md) for the runtime and calls the runtime's
 * admin socket (`/claim-window`, `/facts`, `/health`), signing device requests to control with the dev
 * appliance's management key exactly as the manager does (`signDeviceRequest`). It has no update engine, TUF or
 * helper: `dev/up --manager=real` runs the real Go manager when its dev configuration is ready.
 *
 * Differences from the real manager, by design of a dev stand-in: peer credentials are not checked (the socket
 * is 0600 and owned by the developer, who is both "runtime" and "manager"); facts are fixed (no backup service
 * status, no update journal).
 *
 * The claim-code lookup lease (CC-03, MG-28) works like the real manager's: `claim.lookup` while unclaimed, renewed
 * after `renewAfterS` (at most half the remaining lifetime), pushed to the runtime (`POST /claim-lookup`) after every
 * renewal and whenever the runtime comes (back) up, `{lookup: null}` once it ran out; released for good on
 * `already_claimed`, on the runtime's claim report, or when the runtime's facts say it is claimed. Like the real manager
 * (MG-32), every successful renewal is followed by one `claim.lookup` forced over the other address family, so control
 * has the box's network tag of both (control CL-36); a family without a route or DNS record is skipped quietly (an IP
 * literal in `controlUrl` has only its own family).
 *
 *   node dev-manager.ts --config <file>
 *   config: { controlUrl, deviceFile, managementKey, socket, adminSocket, env, statusFile }
 */
import { createPrivateKey, randomBytes } from 'node:crypto';
import { chmodSync, existsSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, request, type ServerResponse } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { isIP } from 'node:net';
import { DEVICE_OPS, type DeviceOp, signDeviceRequest } from '@whombat/control-contracts/device';
import {
  ADMIN_PATHS,
  LocalOk,
  MANAGER_PATHS,
  RuntimeClaimedRequest,
  RuntimePushRequest,
  RuntimeRevocationRequest,
  RuntimeTicketRequest,
  type RuntimeTicketResponse,
  revocationRef,
} from '@whombat/control-contracts/local';

interface Config {
  controlUrl: string;
  deviceFile: string;
  managementKey: string;
  socket: string;
  adminSocket: string;
  env: 'local';
  statusFile: string;
}

const cfg = JSON.parse(
  readFileSync(process.argv[process.argv.indexOf('--config') + 1] ?? '', 'utf8'),
) as Config;
const device = JSON.parse(readFileSync(cfg.deviceFile, 'utf8')) as { deviceId: string };
const der = createPrivateKey(readFileSync(cfg.managementKey, 'utf8')).export({
  format: 'der',
  type: 'pkcs8',
});
const seedHex = Buffer.from(der.subarray(der.length - 32)).toString('hex');

const stats = {
  startedAt: new Date().toISOString(),
  tickets: 0,
  ticketErrors: 0,
  claimed: [] as string[],
  revocations: [] as string[],
  pushes: 0,
  lease: { lookup: null as string | null, expiresAt: null as string | null, state: 'pending' as string },
  /** Answered `claim.lookup` calls by the address family they went over (MG-32). */
  lookups: { ipv4: 0, ipv6: 0 },
  adminSocket: {
    claimWindow: 'pending',
    facts: 'pending',
    health: 'unknown' as string,
    lastHealth: null as unknown,
  },
  lastError: null as string | null,
};
const saveStats = () => writeFileSync(cfg.statusFile, `${JSON.stringify(stats, null, 2)}\n`);
const log = (msg: string, extra: Record<string, unknown> = {}) =>
  process.stdout.write(`${JSON.stringify({ t: new Date().toISOString(), msg, ...extra })}\n`);

class ControlError extends Error {
  readonly status: number;
  readonly body: string;
  constructor(status: number, message: string, body = '') {
    super(message);
    this.status = status;
    this.body = body;
  }
  /** Control's `{error: {code, details: {code}}}`. */
  codes(): { code: string; detail: string } {
    try {
      const e = (JSON.parse(this.body) as { error?: { code?: string; details?: { code?: string } } }).error;
      return { code: e?.code ?? '', detail: e?.details?.code ?? '' };
    } catch {
      return { code: '', detail: '' };
    }
  }
}

type Family = 4 | 6;

/** POST to control over `family` (default: whichever the resolver picks); the answer and the family it came over. */
function postControl(
  url: string,
  body: string,
  family?: Family,
): Promise<{ status: number; text: string; reason: string; family: Family | null }> {
  const u = new URL(url);
  return new Promise((resolve, reject) => {
    const req = (u.protocol === 'https:' ? httpsRequest : request)(
      u,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) },
        timeout: 10_000,
        ...(family ? { family } : {}),
      },
      (res) => {
        const remote = res.socket?.remoteFamily;
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('error', reject);
        res.on('end', () =>
          resolve({
            status: res.statusCode ?? 0,
            text: Buffer.concat(chunks).toString('utf8'),
            reason: String(res.headers['x-whombat-reason'] ?? ''),
            family: remote === 'IPv6' ? 6 : remote === 'IPv4' ? 4 : null,
          }),
        );
      },
    );
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    req.end(body);
  });
}

async function deviceOp<Op extends DeviceOp>(op: Op, body: unknown): Promise<unknown> {
  return (await deviceOpOver(op, body)).body;
}

async function deviceOpOver<Op extends DeviceOp>(
  op: Op,
  body: unknown,
  family?: Family,
): Promise<{ body: unknown; family: Family | null }> {
  const envelope = signDeviceRequest(
    {
      aud: `whombat-api:${cfg.env}`,
      device: device.deviceId,
      op,
      ts: Math.floor(Date.now() / 1000),
      nonce: randomBytes(16).toString('hex'),
      body: body as never,
    },
    seedHex,
  );
  let res: Awaited<ReturnType<typeof postControl>>;
  try {
    res = await postControl(`${cfg.controlUrl}/v1/device/${op}`, JSON.stringify(envelope), family);
  } catch (err) {
    throw new ControlError(503, `control unreachable: ${String(err)}`);
  }
  if (res.status < 200 || res.status > 299)
    throw new ControlError(
      res.status,
      `${op}: ${res.status} ${res.reason} ${res.text.slice(0, 300)}`,
      res.text,
    );
  return { body: DEVICE_OPS[op].response.parse(JSON.parse(res.text)), family: res.family };
}

const tickets = new Map<string, { value: RuntimeTicketResponse; exp: number }>();

async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > 65_536) throw new Error('too large');
    chunks.push(c as Buffer);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
}

function send(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}
const localError = (res: ServerResponse, status: number, code: string, message: string) =>
  send(res, status, { error: { code, message: message.replace(/[^\x20-\x7e]/g, '?').slice(0, 500) } });

const server = createServer(async (req, res) => {
  try {
    const path = req.url ?? '/';
    if (req.method === 'GET' && path === '/v1/dev/status') return send(res, 200, stats);
    if (req.method !== 'POST') return localError(res, 405, 'bad_request', 'method not allowed');
    let raw: unknown;
    try {
      raw = await readJson(req);
    } catch {
      return localError(res, 400, 'bad_request', 'invalid JSON');
    }
    switch (path) {
      case MANAGER_PATHS.ticket: {
        const input = RuntimeTicketRequest.safeParse(raw);
        if (!input.success) return localError(res, 400, 'bad_request', input.error.message);
        const cached = tickets.get(input.data.class);
        // Appliance tickets may open data connections until exp: reuse until 60 s before it.
        if (cached && cached.exp - Date.now() > 60_000) return send(res, 200, cached.value);
        try {
          const t = (await deviceOp('ticket.issue', { class: input.data.class })) as {
            ticket: string;
            expiresAt: number;
            relay: { worker: string; url: string };
          };
          const value: RuntimeTicketResponse = {
            ticket: t.ticket,
            relayUrl: t.relay.url,
            worker: t.relay.worker,
            expiresAt: new Date(t.expiresAt * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z'),
          };
          tickets.set(input.data.class, { value, exp: t.expiresAt * 1000 });
          stats.tickets++;
          saveStats();
          return send(res, 200, value);
        } catch (err) {
          stats.ticketErrors++;
          stats.lastError = String(err);
          saveStats();
          const status = err instanceof ControlError && err.status >= 500 ? 503 : 502;
          return localError(res, status, status === 503 ? 'unavailable' : 'control_refused', String(err));
        }
      }
      case MANAGER_PATHS.claimed: {
        const input = RuntimeClaimedRequest.safeParse(raw);
        if (!input.success) return localError(res, 400, 'bad_request', input.error.message);
        try {
          await deviceOp('claim.claimed', {
            claimId: input.data.claimId,
            claimedAt: Math.floor(Date.parse(input.data.claimedAt) / 1000),
          });
        } catch (err) {
          stats.lastError = String(err);
          saveStats();
          return localError(res, 503, 'unavailable', String(err));
        }
        stats.claimed.push(input.data.claimedAt);
        lease.done = 'claimed';
        void pushLease();
        saveStats();
        return send(res, 200, LocalOk.parse({ ok: true }));
      }
      case MANAGER_PATHS.revocations: {
        const input = RuntimeRevocationRequest.safeParse(raw);
        if (!input.success) return localError(res, 400, 'bad_request', input.error.message);
        const at = Math.floor(Date.parse(input.data.revokedAt) / 1000);
        try {
          await deviceOp('revocations.report', {
            revocations: [
              {
                ref: revocationRef(input.data.peerId),
                kind: 'endpoint',
                state: 'applied',
                requestedAt: at,
                appliedAt: at,
              },
            ],
          });
        } catch (err) {
          stats.lastError = String(err);
          saveStats();
          return localError(res, 503, 'unavailable', String(err));
        }
        stats.revocations.push(input.data.peerId);
        saveStats();
        return send(res, 200, { ok: true });
      }
      case MANAGER_PATHS.push: {
        const input = RuntimePushRequest.safeParse(raw);
        if (!input.success) return localError(res, 400, 'bad_request', input.error.message);
        try {
          const out = await deviceOp('push.send', input.data);
          stats.pushes++;
          saveStats();
          return send(res, 200, out);
        } catch (err) {
          return localError(res, 503, 'unavailable', String(err));
        }
      }
      default:
        return localError(res, 404, 'not_found', 'unknown path');
    }
  } catch (err) {
    return localError(res, 500, 'internal', String(err));
  }
});

/** A JSON call on the runtime's admin socket. */
function admin(
  method: 'GET' | 'POST',
  path: string,
  body?: unknown,
): Promise<{ status: number; body: unknown }> {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? undefined : JSON.stringify(body);
    const req = request(
      {
        socketPath: cfg.adminSocket,
        path,
        method,
        headers: data
          ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) }
          : {},
        timeout: 5000,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let parsed: unknown = text;
          try {
            parsed = JSON.parse(text);
          } catch {
            // not JSON
          }
          resolve({ status: res.statusCode ?? 0, body: parsed });
        });
      },
    );
    req.on('error', reject);
    req.on('timeout', () => req.destroy(new Error('timeout')));
    if (data) req.write(data);
    req.end();
  });
}

/* The claim-code lookup lease (CC-03) ------------------------------------------------------------------------ */

const lease = {
  lookup: null as string | null,
  expiresAt: 0,
  next: 0,
  failures: 0,
  done: null as null | 'claimed' | 'retired',
};

function leaseBody() {
  const live = !lease.done && lease.lookup && Date.now() < lease.expiresAt;
  return live
    ? {
        v: 1,
        lookup: lease.lookup,
        expiresAt: new Date(lease.expiresAt).toISOString().replace(/\.\d{3}Z$/, 'Z'),
      }
    : { v: 1, lookup: null };
}

async function pushLease(): Promise<void> {
  const body = leaseBody();
  stats.lease = { lookup: body.lookup, expiresAt: body.expiresAt ?? null, state: lease.done ?? 'unclaimed' };
  if (!existsSync(cfg.adminSocket)) return;
  try {
    const r = await admin('POST', ADMIN_PATHS.claimLookup, body);
    // 404: a runtime before contracts 0.7 has no lease to show.
    if (r.status !== 200 && r.status !== 404)
      log('claim-lookup push refused', { status: r.status, body: r.body });
  } catch (err) {
    log('claim-lookup push failed', { err: String(err) });
  }
}

async function leaseTick(): Promise<void> {
  if (lease.done || Date.now() < lease.next) {
    if (!lease.done && lease.lookup && Date.now() >= lease.expiresAt) {
      lease.lookup = null;
      await pushLease();
    }
    return;
  }
  try {
    const f = await admin('GET', ADMIN_PATHS.facts);
    if (f.status === 200 && (f.body as { claimed?: boolean }).claimed === true) {
      lease.done = 'claimed';
      log('the runtime is claimed: no claim-code lease');
      return pushLease();
    }
  } catch {
    // runtime not up: control still leases; the push follows when it answers
  }
  try {
    const answer = await deviceOpOver('claim.lookup', {});
    const r = answer.body as {
      lookup: string;
      expiresAt: number;
      renewAfterS: number;
    };
    countLookup(answer.family);
    await lookupOverOtherFamily(answer.family);
    if (r.lookup !== lease.lookup) log('claim-code lookup leased', { expiresAt: r.expiresAt });
    lease.lookup = r.lookup;
    lease.expiresAt = r.expiresAt * 1000;
    lease.failures = 0;
    lease.next = Date.now() + Math.min(r.renewAfterS * 1000, (lease.expiresAt - Date.now()) / 2);
  } catch (err) {
    const c = err instanceof ControlError ? err.codes() : { code: '', detail: '' };
    if (err instanceof ControlError && err.status === 409 && c.detail === 'already_claimed')
      lease.done = 'claimed';
    else if (err instanceof ControlError && err.status === 403 && c.code === 'device_revoked')
      lease.done = 'retired';
    else {
      lease.failures++;
      lease.next = Date.now() + Math.min(15_000 * 2 ** (lease.failures - 1), 300_000);
      stats.lastError = String(err);
    }
    if (lease.done) log('claim-code lease released', { why: lease.done });
  }
  await pushLease();
}

function countLookup(family: Family | null) {
  if (family === 4) stats.lookups.ipv4++;
  if (family === 6) stats.lookups.ipv6++;
}

let otherFamilySkipped = '';
/** One `claim.lookup` over the family the normal one didn't use (MG-32); failures are skipped, logged once. */
async function lookupOverOtherFamily(used: Family | null): Promise<void> {
  if (!used) return;
  const other: Family = used === 4 ? 6 : 4;
  const skip = (why: string) => {
    if (why !== otherFamilySkipped)
      log(`claim.lookup over IPv${other} skipped`, { level: 'debug', err: why });
    otherFamilySkipped = why;
  };
  // An address literal has one family only.
  if (isIP(new URL(cfg.controlUrl).hostname.replace(/^\[|\]$/g, ''))) return skip('address literal');
  try {
    countLookup((await deviceOpOver('claim.lookup', {}, other)).family);
    otherFamilySkipped = '';
  } catch (err) {
    skip(String(err));
  }
}

let adminReady = false;
let adminSocketId = '';
async function adminLoop() {
  for (;;) {
    // A new socket file is a new runtime process (MG-31): hand everything over again.
    const id = existsSync(cfg.adminSocket)
      ? `${statSync(cfg.adminSocket).ino}:${statSync(cfg.adminSocket).ctimeMs}`
      : '';
    if (id !== adminSocketId) adminReady = false;
    adminSocketId = id;
    if (!existsSync(cfg.adminSocket)) {
      stats.adminSocket.health = 'no admin socket';
      adminReady = false;
    } else {
      try {
        if (!adminReady) {
          const cw = await admin('POST', ADMIN_PATHS.claimWindow, { v: 1, required: false, openUntil: null });
          stats.adminSocket.claimWindow = `${cw.status}`;
          const facts = await admin('POST', ADMIN_PATHS.facts, { v: 1, backup: null, update: null });
          stats.adminSocket.facts = `${facts.status}`;
          adminReady = cw.status === 200 && facts.status === 200;
          // A (re)started runtime has no lease: hand over the current one (or none) again.
          await pushLease();
          log('pushed claim window and facts to the runtime', {
            claimWindow: cw.status,
            facts: facts.status,
          });
        }
        await leaseTick();
        const h = await admin('GET', ADMIN_PATHS.health);
        stats.adminSocket.health = h.status === 200 ? 'ok' : `status ${h.status}`;
        stats.adminSocket.lastHealth = h.body;
      } catch (err) {
        stats.adminSocket.health = `error: ${String(err)}`;
        adminReady = false;
      }
    }
    saveStats();
    await new Promise((r) => setTimeout(r, 2000));
  }
}

if (existsSync(cfg.socket)) rmSync(cfg.socket);
server.listen(cfg.socket, () => {
  chmodSync(cfg.socket, 0o600);
  log('dev manager listening', { socket: cfg.socket, device: device.deviceId });
  saveStats();
  void adminLoop();
});
const stop = () => {
  server.close();
  if (existsSync(cfg.socket)) rmSync(cfg.socket);
  process.exit(0);
};
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
