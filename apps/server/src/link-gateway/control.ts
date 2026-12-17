/**
 * The daemon `whombat-link-gateway`'s control socket (docs/link-gateway-protocol.md section 3): HTTP/1.1 over a Unix
 * socket at a fixed path, `POST /v1/<op>` with a JSON body that carries the pairing secret after setup. The server is its
 * only caller. Bodies are checked against the contract's strict shapes before they go, replies are read with the
 * contract's shapes (unknown fields dropped), and nothing here ever puts the secret in an error, a log line or a reply.
 */
import { request } from 'node:http';
import {
  LINK_GATEWAY_CONTROL_DEADLINES_MS,
  LINK_GATEWAY_CONTROL_PATHS,
  LINK_GATEWAY_CONTROL_REPLIES,
  LINK_GATEWAY_CONTROL_REQUESTS,
  LINK_GATEWAY_LIMITS,
  LinkGatewayControlError,
  type LinkGatewayControlErrorCode,
  type LinkGatewayControlOp,
  type LinkGatewayControlReply,
  type LinkGatewayControlRequest,
} from '@whombat/core';

/**
 * Why a control call gave no answer: the daemon's own refusal (its error code), or the server's reading of what
 * happened on the way — no socket on this box (`no_socket`), nobody answering it (`unreachable`), no answer in time
 * (`timeout`), or an answer outside the contract (`bad_reply`).
 */
export type LinkGatewayFailureCode =
  | LinkGatewayControlErrorCode
  | 'no_socket'
  | 'unreachable'
  | 'timeout'
  | 'bad_reply';

/** A control call that got no usable answer. Its message is its code: never the secret, never the daemon's text. */
export class LinkGatewayControlFailure extends Error {
  override name = 'LinkGatewayControlFailure';
  constructor(
    readonly code: LinkGatewayFailureCode,
    /** The HTTP status of the daemon's refusal, when there was one. */
    readonly status: number | null = null,
    /** With `slow_down`: how long the Pixel asked to wait, in seconds. */
    readonly retryAfterS: number | null = null,
    /**
     * The request may have reached the daemon (it was written and no answer came): a change may have happened, so a
     * caller never says it didn't.
     */
    readonly mayHaveActed = false,
  ) {
    super(`link gateway control: ${code}`);
  }
}

/** A body without its secret: the caller adds the secret, the shape is checked with it. */
export type LinkGatewayControlBody<Op extends LinkGatewayControlOp> = Omit<
  LinkGatewayControlRequest<Op>,
  'secret'
>;

/** How long the server waits for an op (`forget` with `unpair` waits for the Pixel too). */
export function controlDeadlineMs(op: LinkGatewayControlOp, body: { unpair?: boolean }): number {
  if (op === 'forget')
    return body.unpair
      ? LINK_GATEWAY_CONTROL_DEADLINES_MS.forgetUnpair
      : LINK_GATEWAY_CONTROL_DEADLINES_MS.forget;
  return LINK_GATEWAY_CONTROL_DEADLINES_MS[op];
}

/** What the transport did: an HTTP status and the body, or why there was none. */
interface Answer {
  status: number;
  body: Buffer;
}

function post(socketPath: string, path: string, payload: Buffer, deadlineMs: number): Promise<Answer> {
  return new Promise((resolve, reject) => {
    let written = false;
    let settled = false;
    let timer: NodeJS.Timeout | undefined;
    const fail = (err: LinkGatewayControlFailure) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      req.destroy();
      reject(err);
    };
    const req = request(
      {
        socketPath,
        method: 'POST',
        path,
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': String(payload.length),
          Connection: 'close',
        },
        // No agent: one connection per call, closed after it.
        agent: false,
        maxHeaderSize: 4096,
      },
      (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        res.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size > LINK_GATEWAY_LIMITS.controlReplyBytes) {
            fail(new LinkGatewayControlFailure('bad_reply', res.statusCode ?? null, null, true));
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks) });
        });
        res.on('error', () => fail(new LinkGatewayControlFailure('unreachable', null, null, true)));
      },
    );
    timer = setTimeout(() => fail(new LinkGatewayControlFailure('timeout', null, null, written)), deadlineMs);
    req.on('error', (err: NodeJS.ErrnoException) => {
      // No socket at the path (or no right to it): this box has no USB phone service. Refused: it isn't running.
      const code =
        err.code === 'ENOENT' || err.code === 'EACCES' || err.code === 'ENOTSOCK'
          ? 'no_socket'
          : 'unreachable';
      fail(new LinkGatewayControlFailure(code, null, null, written && code === 'unreachable'));
    });
    req.end(payload, () => {
      written = true;
    });
  });
}

function parseJson(body: Buffer): unknown {
  try {
    return JSON.parse(body.toString('utf8'));
  } catch {
    return undefined;
  }
}

/**
 * One control call: the body with `secret` checked against the op's strict shape, sent to the socket, and the reply
 * read with the op's shape. Throws `LinkGatewayControlFailure` for every other outcome.
 */
export async function linkGatewayControl<Op extends LinkGatewayControlOp>(
  socketPath: string | null,
  op: Op,
  secret: string | null,
  body: LinkGatewayControlBody<Op>,
  options: { deadlineMs?: number } = {},
): Promise<LinkGatewayControlReply<Op>> {
  if (!socketPath) throw new LinkGatewayControlFailure('no_socket');
  if ((op === 'pair') !== (secret === null)) throw new LinkGatewayControlFailure('bad_request');
  const checked = LINK_GATEWAY_CONTROL_REQUESTS[op].safeParse(secret === null ? body : { ...body, secret });
  // A body outside the contract is the server's own mistake: refused here, and never sent.
  if (!checked.success) throw new LinkGatewayControlFailure('bad_request');
  const payload = Buffer.from(JSON.stringify(checked.data));
  if (payload.length > LINK_GATEWAY_LIMITS.controlRequestBytes)
    throw new LinkGatewayControlFailure('too_large');
  const changes = op !== 'status';
  const answer = await post(
    socketPath,
    LINK_GATEWAY_CONTROL_PATHS[op],
    payload,
    options.deadlineMs ?? controlDeadlineMs(op, body as { unpair?: boolean }),
  );
  const json = parseJson(answer.body);
  if (answer.status === 200) {
    const reply = LINK_GATEWAY_CONTROL_REPLIES[op].safeParse(json);
    if (!reply.success) throw new LinkGatewayControlFailure('bad_reply', 200, null, changes);
    return reply.data as LinkGatewayControlReply<Op>;
  }
  const refusal = LinkGatewayControlError.safeParse(json);
  if (!refusal.success) throw new LinkGatewayControlFailure('bad_reply', answer.status, null, changes);
  // The daemon cannot tell a missing phone from an action whose reply was lost.
  // Never encourage a retry of a change that may already have run.
  const uncertain = (op === 'action' || op === 'adb') && answer.status === 503;
  throw new LinkGatewayControlFailure(
    refusal.data.error,
    answer.status,
    refusal.data.retry_after_s ?? null,
    uncertain,
  );
}
