/**
 * The assistant's test run of a mailbox (`finance_mail_test`): the same run the owner's mailbox dialog starts
 * (`../mail/trial`). It reads the folders Finance reads of that mailbox, each with its businesses; a mailbox not added
 * yet is read in the folder the dialog suggests (all received mail on Gmail, else the inbox), for every business. One
 * call waits a while; a run still reading answers how far it got, and the next call with its `trialId` waits for the
 * rest.
 */
import type { FinanceMailTestInput, FinanceMailTestOutput, FinanceMailTrialBody } from '@whombat/core';
import { MAIL_FOLDER_INBOX, MAIL_FOLDER_RECEIVED, mailFolderKind } from '@whombat/core/finance';
import { asc, eq } from 'drizzle-orm';
import { financeAdministrations } from '../../db/schema/index';
import { badRequest, notFound } from '../../lib/errors';
import type { Services } from '../../services';
import { foldersOf } from '../mail/mailbox';
import { type ConnectionRow, listMailSources, ownerMailConnections } from '../mail/sources';
import { financeMailTrialsFor } from '../mail/trial';

/** How long one call waits for a run before it answers how far it got. */
export const MAIL_TEST_WAIT_MS = 50_000;

/** What the assistant's answer says around a run, kept per run while the run is kept. */
type Around = Omit<FinanceMailTestOutput, 'trial'>;
const around = new Map<string, Around>();
/** The runs whose words are kept; older ones go (their runs are gone too by then). */
const AROUND_MAX = 20;

/** The mailbox the assistant means: the one it names, else the only one Finance reads, else the only one there is. */
async function whichMailbox(
  services: Services,
  burrowId: string,
  named: string | undefined,
): Promise<ConnectionRow> {
  const mailboxes = await ownerMailConnections(services.db, burrowId);
  if (mailboxes.length === 0)
    throw badRequest('No mailbox is connected yet: the owner connects one in Settings → Connections.');
  const list = () => mailboxes.map((m) => m.email).join(', ');
  if (named) {
    const found = mailboxes.find((m) => m.email.toLowerCase() === named.trim().toLowerCase());
    if (!found) throw badRequest(`No connected mailbox has that address. Connected: ${list()}.`);
    return found;
  }
  if (mailboxes.length === 1) return mailboxes[0] as ConnectionRow;
  const read = new Set((await listMailSources(services.db, burrowId)).map((s) => s.connectionId));
  const finance = mailboxes.filter((m) => read.has(m.id));
  if (finance.length === 1) return finance[0] as ConnectionRow;
  throw badRequest(`Name the mailbox: ${list()}.`);
}

/** The folders to read and their businesses: those Finance reads of the mailbox, else the suggested one for every one. */
async function whatToRead(
  services: Services,
  burrowId: string,
  conn: ConnectionRow,
): Promise<{ body: FinanceMailTrialBody; around: Around }> {
  const businesses = await services.db
    .select({ id: financeAdministrations.id, name: financeAdministrations.name })
    .from(financeAdministrations)
    .where(eq(financeAdministrations.burrowId, burrowId))
    .orderBy(asc(financeAdministrations.createdAt), asc(financeAdministrations.id));
  if (businesses.length === 0) throw badRequest('Finance has no business yet: add one first.');
  const sources = (await listMailSources(services.db, burrowId)).filter((s) => s.connectionId === conn.id);
  if (sources.length > 0) {
    const named = new Set(sources.flatMap((s) => s.administrationIds));
    return {
      body: {
        connectionId: conn.id,
        folders: sources
          .slice(0, 20)
          .map((s) => ({ folderId: s.folderId, administrationIds: s.administrationIds })),
      },
      around: {
        mailbox: conn.email,
        added: true,
        folders: sources.slice(0, 20).map((s) => s.folderName),
        businesses: businesses.filter((b) => named.has(b.id)),
      },
    };
  }
  const listed = await foldersOf(services, conn);
  const suggested =
    listed.find((f) => f.id === MAIL_FOLDER_RECEIVED && mailFolderKind(conn.provider, f.id) === 'received') ??
    listed.find((f) => f.id === MAIL_FOLDER_INBOX) ??
    listed[0];
  if (!suggested) throw badRequest('This mailbox has no folder Finance can read.');
  const kind = mailFolderKind(conn.provider, suggested.id);
  return {
    body: {
      connectionId: conn.id,
      folders: [{ folderId: suggested.id, administrationIds: businesses.map((b) => b.id) }],
    },
    around: {
      mailbox: conn.email,
      added: false,
      folders: [kind === 'received' ? 'All received mail' : kind === 'inbox' ? 'Inbox' : suggested.name],
      businesses,
    },
  };
}

/** Starts a test run (or goes on waiting for one), waits a while for it, and answers it as it stands. */
export async function testMailbox(
  services: Services,
  burrowId: string,
  input: FinanceMailTestInput,
  waitMs = MAIL_TEST_WAIT_MS,
): Promise<FinanceMailTestOutput> {
  const trials = financeMailTrialsFor(services);
  let id = input.trialId;
  if (!id) {
    const conn = await whichMailbox(services, burrowId, input.mailbox);
    const plan = await whatToRead(services, burrowId, conn);
    id = (await trials.start(burrowId, plan.body)) as typeof id & string;
    around.set(id, plan.around);
    while (around.size > AROUND_MAX) around.delete(around.keys().next().value as string);
  }
  await trials.waitFor(burrowId, id, waitMs);
  const trial = trials.view(burrowId, id);
  const words = around.get(id);
  if (!trial || !words) throw notFound('Test run');
  return { ...words, trial };
}
