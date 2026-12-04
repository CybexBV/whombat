/**
 * The runtime's root socket (docs/decisions/remote-help.md RH-19): what root on the box may ask the runtime, so support
 * can try a change the way the owner would and read what came of it without asking the owner to run it and report
 * back. Remote help on “Look and fix” reaches it through its forward to a socket under /run, as root; nothing else
 * does: the socket is 0600 and owned by the runtime's own user, and root could already read everything on the box.
 * HTTP/1.1 with JSON bodies, like the admin socket.
 *
 *   GET  /finance/mail-trials                   the box's mailbox test runs, the newest first, each with its settings
 *   POST /finance/mail-trials                   start one: `{like: <run id>}` the same way as that run, `{}` as the
 *                                               newest run, `{sources: true}` with the saved mail folders, or
 *                                               `{connectionId, folders}` → {trialId}; `burrowId` when the box has
 *                                               several
 *   GET  /finance/mail-trials/<id>              one run
 *   POST /finance/mail-trials/<id>/stop         stop it
 *   GET  /finance/mail-trials/<id>/files/<n>    the run's file n (its items count from 0) read again from the mailbox:
 *                                               everything Finance reads from it and what it would do with it;
 *                                               `?bytes=1` adds the file itself
 *   GET  /finance/bank-links                    the bank link: each link's state, its accounts' status, settled day,
 *                                               consent and why it last waited (`wait`: reason, minutes apart for
 *                                               `cutoff`, when), what its last read stored (counts), and per month the link's
 *                                               lines, booked, and paid before their invoice was booked; never an
 *                                               amount, a name, an IBAN or a credential; and whether the box is in
 *                                               its pilot; `?burrowId=` when the box has several
 *   GET  /finance/bank-links/pilot              whether the box is in the bank link's pilot: `{on}`; `?burrowId=`
 *   POST /finance/bank-links/pilot              `{on: true|false}`: put the box in the bank link's pilot (Settings
 *                                               then offers a new link) or take it out, as the owner; `?burrowId=`
 *
 * Each request is logged by what it asked, never by what it answered.
 */
import { chmodSync, existsSync, unlinkSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { FINANCE_MAIL_TRIAL_FOLDERS_MAX, FinanceMailTrialBody } from '@whombat/core';
import { and, desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { financeAdministrations, financeMailSources } from '../db/schema/index';
import { bankLinkRootAnswer } from '../finance/bank-link/pilot';
import { financeMailTrialsFor } from '../finance/mail/trial';
import { ApiError } from '../lib/errors';
import type { Services } from '../services';

const MAX_BODY = 64 * 1024;

const StartBody = z.union([
  z.strictObject({ like: z.string().min(1).max(64) }),
  z.strictObject({ sources: z.literal(true), burrowId: z.string().min(1).max(64).optional() }),
  FinanceMailTrialBody.extend({ burrowId: z.string().min(1).max(64).optional() }),
  z.strictObject({}),
]);

interface Answer {
  status: number;
  body: unknown;
}

const ok = (body: unknown): Answer => ({ status: 200, body });
const problem = (status: number, code: string, message: string): Answer => ({
  status,
  body: { error: { code, message } },
});

/** The one burrow that has Finance businesses, for a request that names none. */
async function financeBurrow(services: Services): Promise<string> {
  const rows = await services.db
    .selectDistinct({ burrowId: financeAdministrations.burrowId })
    .from(financeAdministrations)
    .limit(2);
  const [only, other] = rows;
  if (!only) throw new ApiError('not_found', 'No burrow on this box has Finance businesses.');
  if (other)
    throw new ApiError('bad_request', 'Several burrows have Finance businesses: name one (burrowId).');
  return only.burrowId;
}

/** A test run's settings from the saved mail folders that are on: the mailbox with the most, each with its businesses. */
async function fromSources(services: Services, burrowId: string): Promise<FinanceMailTrialBody> {
  const rows = await services.db
    .select({
      connectionId: financeMailSources.connectionId,
      folderId: financeMailSources.folderId,
      adminIds: financeMailSources.adminIds,
    })
    .from(financeMailSources)
    .where(and(eq(financeMailSources.burrowId, burrowId), eq(financeMailSources.enabled, true)))
    .orderBy(desc(financeMailSources.createdAt));
  const byConnection = new Map<string, typeof rows>();
  for (const r of rows) byConnection.set(r.connectionId, [...(byConnection.get(r.connectionId) ?? []), r]);
  const [connectionId, folders] =
    [...byConnection.entries()].sort((a, b) => b[1].length - a[1].length)[0] ?? [];
  if (!connectionId || !folders?.length)
    throw new ApiError('not_found', 'This burrow has no saved mail folders.');
  return FinanceMailTrialBody.parse({
    connectionId,
    folders: folders
      .slice(0, FINANCE_MAIL_TRIAL_FOLDERS_MAX)
      .map((f) => ({ folderId: f.folderId, administrationIds: f.adminIds })),
  });
}

/** Answers one request; exported for tests, which call it without a socket. */
export async function rootAnswer(
  services: Services,
  method: string,
  url: string,
  body: unknown,
): Promise<Answer> {
  const { pathname, searchParams } = new URL(url, 'http://root');
  const parts = pathname.split('/').filter(Boolean);
  const trials = financeMailTrialsFor(services);
  if (parts[0] === 'finance' && parts[1] === 'bank-links') {
    const named = searchParams.get('burrowId');
    return bankLinkRootAnswer(
      services,
      method,
      parts.slice(2),
      async () => named ?? financeBurrow(services),
      body,
    );
  }
  if (parts[0] !== 'finance' || parts[1] !== 'mail-trials') return problem(404, 'not_found', 'No such path.');
  const [, , id, what, n, ...extra] = parts;
  if (extra.length > 0) return problem(404, 'not_found', 'No such path.');

  if (!id) {
    if (method === 'GET') return ok({ trials: trials.list() });
    if (method !== 'POST') return problem(405, 'method_not_allowed', 'GET or POST.');
    const parsed = StartBody.safeParse(body);
    if (!parsed.success)
      return problem(
        400,
        'bad_request',
        parsed.error.issues[0]?.message ?? 'That isn’t a test run’s settings.',
      );
    const start = parsed.data;
    let burrowId: string;
    let settings: FinanceMailTrialBody;
    if ('like' in start || !('connectionId' in start || 'sources' in start)) {
      const like = 'like' in start ? trials.forRootOf(start.like) : (trials.list()[0] ?? null);
      if (!like) return problem(404, 'not_found', 'There is no such test run to start again.');
      burrowId = like.burrowId;
      settings = like.settings;
    } else {
      burrowId = start.burrowId ?? (await financeBurrow(services));
      settings =
        'sources' in start
          ? await fromSources(services, burrowId)
          : { connectionId: start.connectionId, folders: start.folders };
    }
    const trialId = await trials.start(burrowId, settings);
    services.log.info(
      { trialId, folders: settings.folders.length },
      'root socket: started a mailbox test run',
    );
    return ok({ trialId });
  }

  const run = trials.forRootOf(id);
  if (!run) return problem(404, 'not_found', 'There is no such test run (any more).');
  if (!what) return method === 'GET' ? ok(run) : problem(405, 'method_not_allowed', 'GET.');
  if (what === 'stop' && !n) {
    if (method !== 'POST') return problem(405, 'method_not_allowed', 'POST.');
    trials.stop(run.burrowId, id);
    return ok({ ok: true });
  }
  if (what === 'files' && n !== undefined && /^\d{1,4}$/.test(n)) {
    if (method !== 'GET') return problem(405, 'method_not_allowed', 'GET.');
    const bytes = searchParams.get('bytes') === '1';
    const file = await trials.explain(id, Number(n), { bytes });
    if (!file) return problem(404, 'not_found', 'That run has no such file.');
    services.log.info({ trialId: id, n: Number(n), bytes }, 'root socket: read a test run’s file again');
    return ok(file);
  }
  return problem(404, 'not_found', 'No such path.');
}

export class RootSocket {
  private server: Server | null = null;

  constructor(private readonly services: Services) {}

  async listen(path: string): Promise<void> {
    if (existsSync(path)) unlinkSync(path);
    const server = createServer((req, res) => {
      this.handle(req, res).catch((err) => {
        this.services.log.error({ err: String(err) }, 'root socket: a request failed');
        send(res, { status: 500, body: { error: { code: 'internal', message: 'internal error' } } });
      });
    });
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(path, () => resolve());
    });
    // Only this user and root: the directory's group (the manager, the backup service) gets nothing here.
    chmodSync(path, 0o600);
    this.server = server;
  }

  async close(): Promise<void> {
    await new Promise<void>((resolve) => (this.server ? this.server.close(() => resolve()) : resolve()));
    this.server = null;
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const body = req.method === 'POST' ? await readJson(req) : {};
    if (body === undefined) {
      send(res, problem(400, 'bad_request', 'The body must be JSON (at most 64 KiB).'));
      return;
    }
    try {
      send(res, await rootAnswer(this.services, req.method ?? 'GET', req.url ?? '/', body));
    } catch (err) {
      if (!(err instanceof ApiError)) throw err;
      send(res, problem(err.status, err.code, err.message));
    }
  }
}

function send(res: ServerResponse, answer: Answer): void {
  const text = JSON.stringify(answer.body);
  res.writeHead(answer.status, {
    'content-type': 'application/json',
    'content-length': Buffer.byteLength(text),
  });
  res.end(text);
}

async function readJson(req: IncomingMessage): Promise<unknown | undefined> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY) return undefined;
    chunks.push(chunk as Buffer);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  if (!text.trim()) return {};
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
