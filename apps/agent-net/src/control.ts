/**
 * The runner's way in (docs/decisions/one-person.md OP-S106): `control.sock`, next to `proxy.sock`, one JSON line in and
 * one out. `policy` replaces what the wall allows (`NetPolicy`: the home networks, the local network, the production
 * servers, the openings of the commands running now); `status` says what it is. The pod gets `proxy.sock` alone, so a
 * command never reaches this socket.
 */
import { chmod, rm } from 'node:fs/promises';
import { connect, createServer, type Server, type Socket } from 'node:net';
import { StringDecoder } from 'node:string_decoder';
import { type NetPolicy, parseNetPolicy } from './rules';

/** Room for the largest policy the daemon takes (`NetPolicy` at every maximum), with its answer to `status`. */
const LINE_MAX = 1024 * 1024;

export type ControlRequest = { op: 'policy'; policy: NetPolicy } | { op: 'status' };

/** Validates and strips a control-socket request without runtime schema dependencies; returns null when invalid. */
export function parseControlRequest(value: unknown): ControlRequest | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const obj = value as Record<string, unknown>;
  if (obj.op === 'status') return { op: 'status' };
  if (obj.op === 'policy') {
    const policy = parseNetPolicy(obj.policy);
    return policy === null ? null : { op: 'policy', policy };
  }
  return null;
}

export type ControlAnswer = { ok: true; policy?: NetPolicy } | { ok: false; error: string };

function firstLine(socket: Socket, ms: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const decoder = new StringDecoder('utf8');
    let buf = '';
    const timer = setTimeout(() => done(new Error('no answer in time')), ms);
    timer.unref?.();
    const onData = (c: Buffer) => {
      buf += decoder.write(c);
      const nl = buf.indexOf('\n');
      if (nl >= 0) done(null, buf.slice(0, nl));
      else if (buf.length > LINE_MAX) done(new Error('a line too long'));
    };
    const onEnd = () => done(new Error('the connection closed'));
    function done(err: Error | null, line?: string) {
      clearTimeout(timer);
      socket.off('data', onData);
      socket.off('end', onEnd);
      socket.off('error', onEnd);
      if (err) reject(err);
      else resolve(line as string);
    }
    socket.on('data', onData);
    socket.once('end', onEnd);
    socket.once('error', onEnd);
  });
}

export interface ControlServer {
  close(): Promise<void>;
}

/** Serves the runner on `path` (mode `mode`): `apply` takes a new policy, `current` answers `status`. */
export async function startControl(o: {
  path: string;
  mode?: number;
  apply: (policy: NetPolicy) => void;
  current: () => NetPolicy;
}): Promise<ControlServer> {
  const server: Server = createServer((socket) => {
    socket.on('error', () => {});
    firstLine(socket, 10_000).then(
      (line) => {
        let parsed: ControlRequest | null;
        try {
          parsed = parseControlRequest(JSON.parse(line));
        } catch {
          socket.end(`${JSON.stringify({ ok: false, error: 'not JSON' })}\n`);
          return;
        }
        if (parsed === null) {
          socket.end(`${JSON.stringify({ ok: false, error: 'not a request this daemon knows' })}\n`);
          return;
        }
        if (parsed.op === 'policy') o.apply(parsed.policy);
        const answer: ControlAnswer =
          parsed.op === 'status' ? { ok: true, policy: o.current() } : { ok: true };
        socket.end(`${JSON.stringify(answer)}\n`);
      },
      () => socket.destroy(),
    );
  });
  await rm(o.path, { force: true });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(o.path, () => {
      server.off('error', reject);
      resolve();
    });
  });
  await chmod(o.path, o.mode ?? 0o600);
  return {
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        void rm(o.path, { force: true }).catch(() => {});
      }),
  };
}

/** The runner's side: one request to `control.sock` and its answer. */
export async function controlRequest(
  path: string,
  request: ControlRequest,
  ms = 5_000,
): Promise<ControlAnswer> {
  const socket = connect(path);
  socket.on('error', () => {});
  try {
    await new Promise<void>((resolve, reject) => {
      socket.once('connect', () => resolve());
      socket.once('error', reject);
    });
    socket.write(`${JSON.stringify(request)}\n`);
    return JSON.parse(await firstLine(socket, ms)) as ControlAnswer;
  } finally {
    socket.destroy();
  }
}
