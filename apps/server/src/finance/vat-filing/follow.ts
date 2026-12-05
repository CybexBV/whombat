/**
 * Whombat's own draft of a purchase follows what says when its document arrived (docs/architecture/finance.md, “VAT
 * return: filed, settled, paid”): the day the owner gave on its page, or the mailbox's own date looked up after the
 * mail was stored. The rule's untouched draft is made again as the rule makes it now (its day, and the VAT scheme of
 * that day); one whose words or lines someone changed moves to the rule's day, keeping their words; a day the owner or
 * the assistant picked stays theirs. The rule's untouched draft is never moved in place, which would make it look
 * touched: one the rule can't make again now waits as it is, refused at approval until its day is given. A document
 * dated before its business's books start is left as it is: it can't be booked here, and To do offers it to be set
 * aside with Whombat's draft as it stands; so is Whombat's untouched draft of a document in a business that stopped
 * before its day, which stopping routes again. Inside a command.
 */
import { and, eq, sql } from 'drizzle-orm';
import type { ApplyContext } from '../../commit/types';
import type { Tx } from '../../db/client';
import { financeAdministrations, financeProposals } from '../../db/schema/index';
import { type DossierRow, draftFromDossier } from '../booking/dossiers';
import { ruleDated } from '../booking/drafts';
import { redraftUntouched } from '../booking/vat-redraft';
import { isDateBeforeStart } from '../documents/before-start';
import { untouchedInStoppedBusiness } from '../documents/stopped';
import { LATE_DOSSIER_KINDS } from './arrival';
import { lateInvoiceEntryDate } from './late';

/**
 * Dates a purchase's live draft by what says when its document arrived now. `draftReady` drafts a ready document that
 * has none yet (the owner's answer it waited for). True when a draft was made or moved.
 */
export async function draftFollowsArrival(
  tx: Tx,
  ctx: Pick<ApplyContext, 'burrow' | 'now'>,
  dossier: DossierRow,
  options: { draftReady?: boolean } = {},
): Promise<boolean> {
  if (!dossier.adminId || !LATE_DOSSIER_KINDS.includes(dossier.kind)) return false;
  const [admin] = await tx
    .select()
    .from(financeAdministrations)
    .where(eq(financeAdministrations.id, dossier.adminId));
  if (!admin) return false;
  // Moving its draft would make it look touched, so it would leave *Set aside*'s group for a draft nobody can approve.
  if (isDateBeforeStart(dossier.fields.issueDate, admin.startDate)) return false;
  // The same for a document sitting untouched in a business that stopped before its day: routing moves it to the right
  // business only while its draft is Whombat's untouched one.
  if ((await untouchedInStoppedBusiness(tx, dossier, [admin])).ok) return false;
  const [live] = await tx
    .select({
      id: financeProposals.id,
      version: financeProposals.version,
      lines: financeProposals.lines,
      entryDate: financeProposals.entryDate,
      fxDate: financeProposals.fxDate,
      fxFrom: financeProposals.fxFrom,
      madeBy: financeProposals.madeBy,
      edited: financeProposals.edited,
      ruleDay: financeProposals.ruleDay,
    })
    .from(financeProposals)
    .where(and(eq(financeProposals.dossierId, dossier.id), eq(financeProposals.status, 'draft')));
  if (dossier.status === 'ready' && !live) {
    if (!options.draftReady) return false;
    return !('missing' in (await draftFromDossier(tx, ctx, dossier, 'rule')));
  }
  if (dossier.status !== 'proposed' || !live || !ruleDated(live)) return false;
  // The rule's own draft is only made again. Moved in place it would look touched, to *Set aside* and to a stopped
  // business's routing; one it can't make again now (a field it needs went missing) waits as it is.
  if (live.madeBy === 'rule' && !live.edited)
    return (await redraftUntouched(tx, ctx, { proposal: live, dossier })) !== null;
  // New words or lines leave the rule's day in charge: the draft moves to it, as they wrote it.
  const issueDate = dossier.fields.issueDate ?? null;
  if (issueDate === null) return false;
  const day = await lateInvoiceEntryDate(tx, ctx.burrow.timeZone, admin, dossier, issueDate);
  if (day === live.entryDate) return false;
  await tx
    .update(financeProposals)
    .set({
      entryDate: day,
      ruleDay: day,
      version: sql`${financeProposals.version} + 1`,
      updatedAt: ctx.now,
    })
    .where(eq(financeProposals.id, live.id));
  return true;
}
