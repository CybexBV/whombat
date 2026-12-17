/**
 * The owner's answers about the accountant's documents (docs/architecture/finance.md, “The accountant's documents”):
 * about one file (its business, what it is, its period, the current version, AI reading, a person's own, removed), and
 * a press on a finding. Owner only, with no assistant form: which business a file belongs to and what a finding changes
 * are the owner's own calls. A finding's press runs through Finance's own change for it (the accountant's figures to
 * compare with, marking a return filed, the year-end checklist's dividend, a corporate tax bill), with that change's
 * own checks, and only for the figures the owner saw.
 */
import {
  type AccountantFileProblem,
  type FinanceAccountantFile,
  FinanceAccountantFileActBody,
  FinanceAccountantFileId,
  type FinanceAccountantFinding,
  FinanceAccountantFindingActBody,
  type JsonObject,
} from '@whombat/core';
import {
  accountantCorporateTax,
  accountantDescribedTopic,
  accountantDividend,
  accountantIsFiling,
  accountantIsPersonal,
  accountantIsPrint,
  accountantReceipt,
  accountantRoleOf,
  accountantVatBoxes,
  accountantVatPeriodKey,
  fiscalYearOf,
  fiscalYearRange,
  yearEndWindow,
} from '@whombat/core/finance';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import type { ApplyContext } from '../../commit/types';
import type { Tx } from '../../db/client';
import {
  financeAccountantFiles,
  financeAccountantFindingMarks,
  financeAdministrations,
  financeYearEnds,
} from '../../db/schema/index';
import { badRequest, notFound } from '../../lib/errors';
import { financeSetReferenceVat } from '../commands/reports';
import { financeYearEndSave } from '../commands/year-end';
import { dayIn } from '../dates';
import { emitFinanceHook } from '../hooks';
import {
  type FinanceApply,
  financeCommand,
  financeError,
  financeOwnWork,
  publishFinanceChanged,
  staleError,
} from '../module';
import { yearEndFormOf } from '../reports/year-end';
import { financeTaxAssessmentSet, financeVatFile } from '../vat-filing/commands';
import { vatCadence } from '../vat-filing/movement';
import { filingFacts } from '../vat-filing/view';
import type { AdministrationRow } from '../views';
import { liveAccountantReads, stopAccountantFileReads } from './ai/commands';
import { accountantFindingsOf, findingGroupOf } from './findings';
import { regroupAccountant } from './group';
import { accountantFileOf, aiReadingOn, isOwnPersonFile, isPrivateFile, toAccountantFile } from './rows';
import { forgetPersonalRead, readAccountantUpload } from './store';

async function administration(tx: Tx, burrowId: string, id: string): Promise<AdministrationRow> {
  const [row] = await tx
    .select()
    .from(financeAdministrations)
    .where(and(eq(financeAdministrations.id, id), eq(financeAdministrations.burrowId, burrowId)));
  if (!row) throw notFound('Administration');
  return row;
}

async function fileAnswer(tx: Tx, burrowId: string, fileId: string): Promise<FinanceAccountantFile> {
  const view = await accountantFileOf(tx, burrowId, fileId);
  if (!view) throw notFound('File');
  return toAccountantFile(view);
}

/** Problems about where a file belongs: the owner's choice settles them. */
const PLACEMENT: ReadonlySet<string> = new Set(['other_business', 'unknown_business']);
const PRIVATE: ReadonlySet<string> = new Set(['private_person']);

/** Where a file's word is final: AI never reads over its filing's own format, the gateway's answer or the owner. */
const FINAL_SOURCES: ReadonlySet<string> = new Set(['xbrl', 'ixbrl', 'digipoort', 'owner']);

/** The owner's answers that change what a file is or where it is: a reading still going for it ends. */
const ENDS_READING: ReadonlySet<string> = new Set(['assign', 'describe', 'private', 'remove']);

const without = (problems: readonly AccountantFileProblem[], codes: ReadonlySet<string>) =>
  problems.filter((p) => !codes.has(p.code));

export const financeAccountantFileAct = financeCommand({
  name: 'finance_accountant_file_act',
  schema: z.object({ fileId: FinanceAccountantFileId, body: FinanceAccountantFileActBody }),
  // No `assistant`: which business a file belongs to, and what it is, are the owner's own calls.
  async apply(tx, ctx, input, { ownerId }) {
    const [row] = await tx
      .select()
      .from(financeAccountantFiles)
      .where(
        and(eq(financeAccountantFiles.id, input.fileId), eq(financeAccountantFiles.burrowId, ctx.burrow.id)),
      )
      .for('update');
    if (!row) throw notFound('File');
    // Changed on another screen, or removed: the owner looks at it as it is now.
    if (row.version !== input.body.expectedVersion || row.removedAt)
      throw staleError((await fileAnswer(tx, ctx.burrow.id, row.id)) as unknown as JsonObject);
    const action = input.body.action;
    const before = row.adminId;
    const personal = isPrivateFile(row);
    const base = { version: row.version + 1, updatedAt: ctx.now };
    let reread = false;
    // A reading started before this answer would report what it read into a file that is something else now, or
    // elsewhere: it ends, and the file is read again where it waits for AI.
    if (ENDS_READING.has(action.type)) await stopAccountantFileReads(tx, ctx, row.id);
    switch (action.type) {
      case 'assign': {
        const to = action.administrationId;
        const admin = to ? await administration(tx, ctx.burrow.id, to) : null;
        const ownPerson = isOwnPersonFile(row);
        // A person's own file is read for no business; an eenmanszaak is the person's own business.
        if (admin && ownPerson && admin.formKind !== 'eenmanszaak')
          throw badRequest('A person’s own file can only go in an eenmanszaak.');
        // A file made private kept nothing of what was read: it is read again for the business it goes to now.
        reread = Boolean(admin && row.privateAt && !ownPerson);
        const aiOn = admin ? aiReadingOn(admin.aiReading) : false;
        const waiting = row.readState === 'waits_for_ai' || row.readState === 'unread';
        await tx
          .update(financeAccountantFiles)
          .set({
            ...base,
            adminId: admin?.id ?? null,
            // Remember the owner's business choice so a later read (even after a restart) keeps it.
            placedAt: admin ? ctx.now : null,
            // In a business it is that business's file, never a private one only the held list would show.
            privateAt: admin ? null : row.privateAt,
            groupId: null,
            supersededBy: null,
            problems: without(
              row.problems,
              admin && !ownPerson ? new Set([...PLACEMENT, ...PRIVATE]) : PLACEMENT,
            ),
            ...(reread
              ? { readState: 'reading' as const }
              : waiting
                ? { readState: admin && aiOn && !ownPerson ? ('waits_for_ai' as const) : ('unread' as const) }
                : {}),
            ...(admin && aiOn && !ownPerson ? {} : { aiRequestedAt: null }),
          })
          .where(eq(financeAccountantFiles.id, row.id));
        break;
      }
      case 'describe': {
        // A paper that goes with any filing (a receipt, an approval, an assessment) keeps the filing it is with; a
        // letter taken for a person's income tax by its words alone no longer is about it.
        const topic = accountantDescribedTopic(
          { topic: row.topic, privatePerson: row.identifiers.privatePerson },
          action.kind,
        );
        const ownPerson = row.identifiers.privatePerson || accountantIsPersonal({ kind: action.kind, topic });
        const admin = row.adminId ? await administration(tx, ctx.burrow.id, row.adminId) : null;
        // A person's own income tax stays only in an eenmanszaak, and keeps nothing read from it.
        const stays = !ownPerson || admin?.formKind === 'eenmanszaak';
        // Taken for a person's own by its kind alone, and the owner says it isn't: nothing was kept of it, so it is
        // read again as what the owner says it is. One the owner made private stays so until they put it in a business.
        reread = !ownPerson && !row.privateAt && row.problems.some((p) => p.code === 'private_person');
        // Said to be a person's income tax (or a paper of it): nothing read from it stays, and no model gets it.
        if (ownPerson) await forgetPersonalRead(tx, ctx, row);
        await tx
          .update(financeAccountantFiles)
          .set({
            ...base,
            kind: action.kind,
            topic,
            role: action.role ?? accountantRoleOf(action.kind),
            readSource: 'owner',
            readState: reread ? 'reading' : row.readState === 'refused' ? 'refused' : 'read',
            ...(stays ? {} : { adminId: null, placedAt: null, groupId: null, supersededBy: null }),
            ...(reread ? { problems: without(row.problems, new Set(['private_person'])) } : {}),
            // Still private by the owner's own word: marked as theirs, so the screens offer every business again.
            ...(!ownPerson && row.privateAt
              ? {
                  problems: [
                    ...without(row.problems, new Set(['private_person'])),
                    { code: 'private_person' as const, at: 'owner' },
                  ].slice(0, 20),
                }
              : {}),
            ...(ownPerson
              ? {
                  aiRequestedAt: null,
                  problems: [
                    ...without(row.problems, new Set(['private_person'])),
                    { code: 'private_person' as const, at: null },
                  ].slice(0, 20),
                }
              : {}),
          })
          .where(eq(financeAccountantFiles.id, row.id));
        break;
      }
      case 'set_period': {
        if (action.period.to < action.period.from) throw badRequest('The period ends before it starts.');
        const admin = row.adminId ? await administration(tx, ctx.burrow.id, row.adminId) : null;
        // A VAT return is compared with one of the business's own periods: another span would compare the wrong months.
        if (
          admin &&
          row.kind === 'vat_return' &&
          !accountantVatPeriodKey(action.period, await vatCadence(tx, admin))
        )
          throw badRequest('Choose one of the business’s own VAT periods.');
        await tx
          .update(financeAccountantFiles)
          .set({
            ...base,
            periodFrom: action.period.from,
            periodTo: action.period.to,
            fiscalYear: admin
              ? fiscalYearOf(action.period.from, admin.fiscalYearStartMonth)
              : Number(action.period.from.slice(0, 4)),
            problems: without(row.problems, new Set(['ambiguous_period'])),
          })
          .where(eq(financeAccountantFiles.id, row.id));
        break;
      }
      case 'make_current': {
        // A print of a filing may be the current version too: the owner's choice goes before a filed format.
        if (!row.adminId || !(accountantIsFiling(row) || accountantIsPrint(row)))
          throw badRequest('Only a filing in a business can be its current version.');
        await tx
          .update(financeAccountantFiles)
          .set({ ...base, madeCurrentAt: ctx.now })
          .where(eq(financeAccountantFiles.id, row.id));
        break;
      }
      case 'read_with_ai': {
        if (!row.adminId)
          throw financeError('not_ready', 'Choose its business first.', { reason: 'no_business' });
        if (personal)
          throw financeError('not_ready', 'A person’s own file is never read with AI.', {
            reason: 'private',
          });
        if (row.readState === 'refused' || row.readState === 'reading')
          throw financeError('not_ready', 'This file can’t be read with AI.', { reason: row.readState });
        // Its filing's own format, the gateway's answer or the owner's word: AI never reads over it.
        if (row.readSource && FINAL_SOURCES.has(row.readSource))
          throw financeError('not_ready', 'This file is read already.', { reason: 'final' });
        // A reading going now counts its own tries: asking again would lose sight of it.
        if ((await liveAccountantReads(tx, ctx.burrow.id, row.id)).length > 0)
          throw financeError('not_ready', 'AI is reading this file now.', { reason: 'reading' });
        const admin = await administration(tx, ctx.burrow.id, row.adminId);
        if (!aiReadingOn(admin.aiReading))
          throw financeError('not_ready', 'AI reading is off for this business.', { reason: 'ai_off' });
        await tx
          .update(financeAccountantFiles)
          .set({ ...base, aiRequestedAt: ctx.now, readState: 'waits_for_ai' })
          .where(eq(financeAccountantFiles.id, row.id));
        emitFinanceHook(ctx, 'accountantFileWaitsForAi', { burrowId: ctx.burrow.id, fileId: row.id });
        break;
      }
      case 'private': {
        // Nothing read from it stays; put back in a business, it is read again there.
        await forgetPersonalRead(tx, ctx, row);
        await tx
          .update(financeAccountantFiles)
          .set({
            ...base,
            privateAt: ctx.now,
            adminId: null,
            placedAt: null,
            groupId: null,
            supersededBy: null,
            aiRequestedAt: null,
            // Marked by the owner, not found in the file: the screens still offer them every business for it. A mark
            // its reader made stays: such a file is a person's own whatever the owner presses.
            problems: row.problems.some((p) => p.code === 'private_person')
              ? row.problems
              : [...row.problems.slice(0, 19), { code: 'private_person' as const, at: 'owner' }],
            ...(row.readState === 'waits_for_ai' || row.readState === 'reading'
              ? { readState: 'unread' as const }
              : {}),
          })
          .where(eq(financeAccountantFiles.id, row.id));
        break;
      }
      case 'remove': {
        await tx
          .update(financeAccountantFiles)
          .set({
            ...base,
            removedAt: ctx.now,
            placedAt: null,
            groupId: null,
            supersededBy: null,
            aiRequestedAt: null,
          })
          .where(eq(financeAccountantFiles.id, row.id));
        break;
      }
    }
    const [after] = await tx
      .select({ adminId: financeAccountantFiles.adminId })
      .from(financeAccountantFiles)
      .where(eq(financeAccountantFiles.id, row.id));
    const admins = new Set([before, after?.adminId ?? null].filter((a): a is string => a !== null));
    for (const id of admins) await regroupAccountant(tx, ctx, id);
    if (reread) {
      const services = ctx.services;
      const burrowId = ctx.burrow.id;
      // Only a business the owner chose stands over the file's numbers. A file read again as what the owner says it is
      // goes where its numbers say, unless the owner placed it themselves (recorded on `placed_at`).
      const ownersChoice = action.type === 'assign';
      ctx.background(
        'finance accountant file read again',
        async () => {
          await readAccountantUpload(services, burrowId, row.id, ownersChoice);
        },
        `finance-accountant:${row.id}`,
      );
    }
    await ctx.emit({
      type: 'finance.accountant_file_changed',
      kind: 'System',
      text: null,
      where: null,
      payload: { fileId: row.id, action: action.type },
    });
    for (const id of admins) publishFinanceChanged(ctx, ownerId, id, ['documents', 'reports']);
    if (admins.size === 0) publishFinanceChanged(ctx, ownerId, null, ['documents']);
    return { file: await fileAnswer(tx, ctx.burrow.id, row.id) };
  },
});

// ---------------------------------------------------------------------------------------------------------------
// A finding's press
// ---------------------------------------------------------------------------------------------------------------

async function mark(
  tx: Tx,
  ctx: ApplyContext,
  finding: FinanceAccountantFinding,
  state: 'dismissed' | 'done',
): Promise<void> {
  const values = {
    state,
    ours: finding.ours,
    theirs: finding.theirs,
    digest: finding.digest,
    markedAt: ctx.now,
    markedBy: ctx.actor.id,
  };
  await tx
    .insert(financeAccountantFindingMarks)
    .values({ burrowId: ctx.burrow.id, adminId: finding.administrationId, key: finding.key, ...values })
    .onConflictDoUpdate({
      target: [financeAccountantFindingMarks.adminId, financeAccountantFindingMarks.key],
      set: values,
    });
}

/** Runs a finding's suggestion through Finance's own change for it, with that change's own checks and refusals. */
async function applySuggestion(
  tx: Tx,
  ctx: ApplyContext,
  admin: AdministrationRow,
  finding: FinanceAccountantFinding,
  finance: FinanceApply,
): Promise<void> {
  const group = finding.groupId ? await findingGroupOf(tx, admin.id, finding.groupId) : null;
  if (!group) throw badRequest('This finding has nothing to apply.');
  switch (finding.suggestion) {
    case 'use_reference_vat': {
      if (!group.periodKey) throw badRequest('This finding has nothing to apply.');
      // Only figures in the books' currency: one in another currency never goes into its figures.
      const { boxes } = accountantVatBoxes(group, admin.baseCurrency);
      if (boxes.size === 0) throw badRequest('This finding has nothing to apply.');
      // The accountant's return becomes the figures Reports compares with: it replaces what was typed for the period.
      await financeOwnWork(
        financeSetReferenceVat,
        tx,
        ctx,
        {
          administrationId: admin.id,
          period: group.periodKey,
          rubrics: [...boxes].map(([rubric, v]) => ({ rubric, base: v.base, vat: v.vat })),
        },
        finance,
      );
      return;
    }
    case 'mark_vat_filed': {
      const receipt = accountantReceipt(group);
      // Only on the gateway's own answer, never on a status read from a print or by AI.
      if (
        !group.periodKey ||
        receipt?.status !== 'accepted' ||
        !receipt.day ||
        receipt.readSource !== 'digipoort'
      )
        throw badRequest('This finding has nothing to apply.');
      const facts = await filingFacts(tx, admin, group.periodKey);
      await financeOwnWork(
        financeVatFile,
        tx,
        ctx,
        {
          administrationId: admin.id,
          period: group.periodKey,
          filedOn: receipt.day,
          filedBy: 'accountant',
          // The return's total as the accountant filed it: cents of whole euros, as a filing keeps it.
          fiveG:
            finding.theirs !== null
              ? Math.round(finding.theirs / 100) * 100
              : facts.fiveGWhole === null
                ? null
                : facts.fiveGWhole * 100,
          manual: [],
          figuresKey: facts.figuresKey,
        },
        finance,
      );
      return;
    }
    case 'save_dividend_answer': {
      const { amount, day } = accountantDividend(group, admin.baseCurrency);
      if (amount === null || amount < 0 || !day) throw badRequest('This finding has nothing to apply.');
      const fiscalYear = fiscalYearOf(day, admin.fiscalYearStartMonth);
      const [row] = await tx
        .select({ version: financeYearEnds.version })
        .from(financeYearEnds)
        .where(and(eq(financeYearEnds.adminId, admin.id), eq(financeYearEnds.fiscalYear, fiscalYear)));
      await financeOwnWork(
        financeYearEndSave,
        tx,
        ctx,
        {
          administrationId: admin.id,
          fiscalYear,
          answers: { dividend: true, dividendDate: day, dividendAmount: amount },
          expectedVersion: row?.version ?? 0,
          expectedFormKind: yearEndFormOf(admin),
          expectedCurrency: admin.baseCurrency,
          expectedFrom: yearEndWindow(fiscalYear, admin.fiscalYearStartMonth).from,
        },
        finance,
      );
      return;
    }
    case 'add_tax_assessment': {
      // The return's own tax, read again in the books' currency: a tax in another currency is never recorded.
      const tax = accountantCorporateTax(group, admin.baseCurrency);
      if (finding.fiscalYear === null || tax === null || tax < 0 || tax !== finding.theirs)
        throw badRequest('This finding has nothing to apply.');
      const { from, to } = fiscalYearRange(finding.fiscalYear, admin.fiscalYearStartMonth);
      await financeOwnWork(
        financeTaxAssessmentSet,
        tx,
        ctx,
        { administrationId: admin.id, kind: 'vpb', from, to, amount: tax },
        finance,
      );
      return;
    }
    default:
      throw badRequest('This finding has nothing to apply.');
  }
}

export const financeAccountantFindingAct = financeCommand({
  name: 'finance_accountant_finding_act',
  schema: FinanceAccountantFindingActBody,
  // No `assistant`: what a finding changes is the owner's own call.
  async apply(tx, ctx, input, finance) {
    const admin = await administration(tx, ctx.burrow.id, input.administrationId);
    const today = dayIn(ctx.now, ctx.burrow.timeZone);
    const finding = (await accountantFindingsOf(tx, admin, { today })).find((f) => f.key === input.key);
    if (!finding) throw notFound('Finding');
    // What it shows changed since the owner looked (a figure, a box, a day): they press again on what is there now.
    if (
      finding.ours !== input.expected.ours ||
      finding.theirs !== input.expected.theirs ||
      finding.digest !== input.expected.digest
    )
      throw staleError({ finding } as unknown as JsonObject);
    let answer: FinanceAccountantFinding;
    if (input.action === 'dismiss') {
      await mark(tx, ctx, finding, 'dismissed');
      answer = { ...finding, state: 'dismissed' };
    } else if (input.action === 'reopen') {
      await tx
        .delete(financeAccountantFindingMarks)
        .where(
          and(
            eq(financeAccountantFindingMarks.adminId, admin.id),
            eq(financeAccountantFindingMarks.key, finding.key),
          ),
        );
      answer = { ...finding, state: 'open' };
    } else {
      if (finding.state === 'done' || !finding.suggestion)
        throw badRequest('This finding has nothing to apply.');
      await applySuggestion(tx, ctx, admin, finding, finance);
      await mark(tx, ctx, finding, 'done');
      answer = { ...finding, state: 'done' };
    }
    await ctx.emit({
      type: 'finance.accountant_finding_acted',
      kind: 'System',
      text: null,
      where: null,
      payload: { administrationId: admin.id, kind: finding.kind, action: input.action },
    });
    publishFinanceChanged(ctx, finance.ownerId, admin.id, ['documents', 'reports']);
    return { finding: answer };
  },
});
