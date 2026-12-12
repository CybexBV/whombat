/**
 * Finance's questions as the phone reads and answers them (docs/decisions/finance.md, “Finance on the phone”), shared by
 * Finance's questions one at a time (`FinanceQuestionsScreen`) and a question under the assistant's message in Chat
 * (`FinanceQuestionChatCard`), so both read To do alike and an answer is the same command wherever it is pressed:
 *
 * - `useFinanceQuestionCards`: To do (and the businesses) read as cards, in the web's walk order;
 * - `useQuickAnswers`: a payment's card with the quick answers the box lists for it, once read;
 * - `useFinanceAnswer`: a press sends the button's answer; what comes back that asks something more (an offer to answer
 *   the others the same way, a payment's missing invoice) is handed on as the next card.
 */
import { useQueryClient } from '@tanstack/react-query';
import { financeRefusal, newBookAllPressId } from '@whombat/client/finance';
import { invoiceUploadStep, paymentGroupsShown } from '@whombat/client/finance/payments';
import {
  useApproveProposal,
  useBookPair,
  useFinanceAdministrations,
  useFinanceBankAnswers,
  useFinanceChange,
  useFinancePages,
  useFinanceUpload,
} from '@whombat/client/finance/react';
import { paymentGroupEntryKey } from '@whombat/client/finance/review';
import { invalidateFinance } from '@whombat/client/query';
import { useSessionProtocol, useWhombat } from '@whombat/client/react';
import {
  api,
  FINANCE_LIST_MAX,
  type FinancePaymentGroup,
  type FinanceTodoItem,
  QuestionReason,
} from '@whombat/core';
import { FINANCE_FOCUSED_REVIEW_MINOR, protocolAtLeast } from '@whombat/protocol/session';
import { useMemo, useState } from 'react';
import { useBurrowBase } from '../../data/BurrowProvider';
import {
  type InvoiceAsk,
  type InvoiceSource,
  invoiceAddedCard,
  invoiceAskCard,
} from '../../data/financeInvoiceAsk';
import { invoiceGroupRefusals } from '../../data/financeItemGroups';
import {
  financeCardOn,
  financeInvoiceGroupsOn,
  financePaymentRulesOn,
  financeReceiptsOn,
  phoneToday,
} from '../../data/financePhone';
import {
  type AnswerButton,
  bookAllSteps,
  financeQuestionCards,
  type PhoneAnswer,
  paymentGroupRefusals,
  type QuestionCard,
  runBookAll,
  sameSupplierCard,
  sameSupplierChanged,
  sameWayCard,
  withQuickAnswers,
} from '../../data/financeQuestions';
import { releasePrepared } from '../../data/uploadCopies';
import { usePhoneFinance } from '../../data/usePhoneFinance';
import { useI18n, useMobileT } from '../../i18n';
import { expoFileApi } from '../../managed/expoFiles';
import { fileChunkSource } from '../../managed/files';
import { errorText, showFailure, showHeldBack, showNotice } from '../feedback';
import { openFinanceWeb } from './FinanceScreen';

const f = api.finance;
/** How often, and how far apart, an added invoice is read again while Whombat reads it. */
const FOLLOW_TRIES = 8;
const FOLLOW_MS = 1500;

/** What To do is narrowed to, as Finance's questions take it from a link (none in Chat). */
export interface QuestionFilter {
  admin?: string | undefined;
  reason?: string | undefined;
  only?: string | undefined;
  needs?: string | undefined;
}

/** To do and the businesses, read and turned into the phone's cards, while the phone shows Finance. */
export function useFinanceQuestionCards(filter: QuestionFilter = {}) {
  const { slug } = useBurrowBase();
  const { rawLocale } = useI18n();
  const qc = useQueryClient();
  const protocol = useSessionProtocol();
  const on = usePhoneFinance() && (!filter.needs || protocolAtLeast(protocol, FINANCE_FOCUSED_REVIEW_MINOR));
  const cardOn = financeCardOn(protocol);
  const invoiceGroupsOn = financeInvoiceGroupsOn(protocol);
  const rulesOn = financePaymentRulesOn(protocol);
  const receiptsOn = financeReceiptsOn(protocol);
  const today = phoneToday();
  const { admin, reason: givenReason, only, needs } = filter;
  const focused = protocolAtLeast(protocol, FINANCE_FOCUSED_REVIEW_MINOR);

  const query = useMemo(() => {
    const reason = QuestionReason.safeParse(givenReason);
    return {
      limit: FINANCE_LIST_MAX,
      ...(admin === 'staging' ? { staging: true } : admin ? { administrationId: admin } : {}),
      ...(needs ? { period: needs, ...(focused ? { individual: true } : {}) } : {}),
      ...(reason.success ? { reason: reason.data } : {}),
      ...(only === 'bank' ? { only: 'bank' as const } : {}),
    };
  }, [admin, givenReason, only, needs, focused]);
  const pages = useFinancePages(f.todo, on ? { params: { burrow: slug }, query } : null, (p) => p.nextCursor);
  const data = useMemo(() => {
    const first = pages.pages[0];
    if (!first || pages.pages.length === 1) return first;
    return {
      ...first,
      items: pages.pages.flatMap((p) => p.items),
      nextCursor: pages.pages.at(-1)?.nextCursor ?? null,
    };
  }, [pages.pages]);
  const todo = { data, isFetching: pages.busy };
  const admins = useFinanceAdministrations(on ? { params: { burrow: slug } } : null);
  const businesses = useMemo(() => admins.data?.administrations ?? [], [admins.data]);
  // A party's payments as one card, beside everything or one business only, as the web's To do shows them.
  const paymentGroups = useMemo(
    () => (todo.data ? paymentGroupsShown([todo.data], { reason: givenReason, only, needs }, rulesOn) : []),
    [todo.data, givenReason, only, needs, rulesOn],
  );
  const cards = useMemo(
    () =>
      todo.data && admins.data
        ? financeQuestionCards({
            items: todo.data.items,
            supplierCards: todo.data.supplierCards,
            businessGroups: todo.data.businessGroups,
            receiptGroups: todo.data.receiptGroups,
            invoiceGroups: todo.data.invoiceGroups,
            paymentGroups,
            vatLines: todo.data.vatLines,
            cardOn,
            invoiceGroupsOn,
            receiptsOn,
            businesses,
            today,
            locale: rawLocale,
          })
        : [],
    [
      todo.data,
      admins.data,
      businesses,
      today,
      rawLocale,
      cardOn,
      invoiceGroupsOn,
      receiptsOn,
      paymentGroups,
    ],
  );
  const loading = on && ((!pages.loaded && !pages.error) || admins.isLoading);
  const failed = !!pages.error || (!!admins.error && !admins.data);
  const retry = () => {
    if (pages.hasMore && pages.error) pages.more();
    else invalidateFinance(qc);
  };
  const business = businesses.find((a) => a.id === admin);
  return { on, todo, cards, paymentGroups, loading, failed, retry, business, pages };
}

/** A payment's card with the quick answers the box lists for it, once read; the answers every payment takes until then. */
export function useQuickAnswers(asked: QuestionCard | null): QuestionCard | null {
  const { slug } = useBurrowBase();
  const { rawLocale } = useI18n();
  const answers = useFinanceBankAnswers(
    asked?.kind === 'payment' && asked.bankLineId
      ? { params: { burrow: slug, bankLineId: asked.bankLineId } }
      : null,
  );
  return asked && answers.data ? withQuickAnswers(asked, answers.data, rawLocale) : asked;
}

/** What a refusal of one press means here: a ready booking that now needs a look, or one made again meanwhile. */
function passOver(error: unknown): boolean {
  const code = financeRefusal(error)?.code;
  return code === 'needs_look' || code === 'draft_outdated';
}

/**
 * Answers a card's buttons with the box's own commands. `items` are To do's rows (*Book all* books the ready ones) and
 * `paymentGroups` the party's payments as shown (a group's refusals name its payments).
 */
export function useFinanceAnswer(input: {
  items: readonly FinanceTodoItem[];
  paymentGroups: readonly FinancePaymentGroup[];
}) {
  const { slug } = useBurrowBase();
  const { client } = useWhombat();
  const { rawLocale } = useI18n();
  const { t, tp } = useMobileT();
  const [busy, setBusy] = useState<string | null>(null);
  const receiptsOn = financeReceiptsOn(useSessionProtocol());

  const approve = useApproveProposal(slug);
  const bookPair = useBookPair(slug);
  const routeTo = useFinanceChange(slug, f.dossiersRoute);
  const act = useFinanceChange(slug, f.dossiersAct);
  const group = useFinanceChange(slug, f.dossiersAnswerGroup);
  const supplier = useFinanceChange(slug, f.supplierChoice);
  const item = useFinanceChange(slug, f.itemAnswer);
  const items = useFinanceChange(slug, f.itemAnswers);
  const bank = useFinanceChange(slug, f.bankAnswer);
  const bankGroup = useFinanceChange(slug, f.bankAnswerGroup);
  const sameWay = useFinanceChange(slug, f.bankAnswerSame);
  const sameSupplier = useFinanceChange(slug, f.dossiersSameSupplier);
  const payItem = useFinanceChange(slug, f.bankPayItem);
  const finance = useFinanceUpload(slug);

  /** A dossier's change goes against its version, which To do doesn't carry: read it first, as the web does. */
  const version = async (dossierId: string) => {
    const res = await client.request(f.dossiersGet, { params: { burrow: slug, dossierId } });
    if (res.status !== 'ok') throw new Error(res.status);
    return res.data.dossier.version;
  };

  /** What a payment can pay now, as *Add the invoice* lists it: any open item, not only receipts of its amount. */
  const payItems = async (bankLineId: string) => {
    const res = await client.request(f.bankPayItems, { params: { burrow: slug, bankLineId }, query: {} });
    if (res.status !== 'ok') throw new Error(res.status);
    return res.data;
  };

  /** The added document's dossier once Whombat read it, asked a few times while it reads; else as it is then. */
  const readAdded = async (documentId: string) => {
    let dossier = null;
    for (let i = 0; i < FOLLOW_TRIES; i++) {
      const doc = await client.request(f.documentsGet, { params: { burrow: slug, documentId } });
      const dossierId = doc.status === 'ok' ? doc.data.dossierIds[0] : undefined;
      if (dossierId) {
        const res = await client.request(f.dossiersGet, { params: { burrow: slug, dossierId } });
        if (res.status === 'ok') dossier = res.data.dossier;
        if (dossier && dossier.status !== 'new') return dossier;
      }
      await new Promise((done) => setTimeout(done, FOLLOW_MS));
    }
    return dossier;
  };

  /**
   * A payment's missing invoice from the camera, the photos or the files: an e-invoice or PDF goes up as an invoice in
   * the payment's business, a photo as a receipt there; the card after it says what Whombat read and what is next.
   */
  const addInvoice = async (from: InvoiceSource, ask: InvoiceAsk): Promise<QuestionCard | null> => {
    // The pickers are loaded when first used, so the cards that never add a file don't carry the camera.
    const { pickInvoiceFile } = await import('./snap');
    const picked = await pickInvoiceFile(from, rawLocale, t);
    if (!picked) return null;
    const source = fileChunkSource(expoFileApi, picked.file, rawLocale);
    try {
      const sent = await finance.upload(source, {
        purpose: picked.photo && receiptsOn ? 'receipt' : 'dossier',
        administrationId: ask.administrationId,
      });
      const dossier = sent.documentId ? await readAdded(sent.documentId) : null;
      const read = await payItems(ask.bankLineId);
      const fields = dossier && dossier.status !== 'new' ? dossier.fields : null;
      return invoiceAddedCard({
        ask,
        step: invoiceUploadStep({ sent, dossier, choices: read.items }),
        photo: picked.photo,
        read: fields ? { ...fields, supplier: fields.supplier.name } : null,
        dossierId: dossier?.duplicateOf ?? dossier?.id ?? null,
        currentDraft: read.currentDraft,
        locale: rawLocale,
      });
    } catch {
      // Nothing went in, or it couldn't be followed: the payment's card stays, to try again.
      showFailure(t('finance.inv.failed'), rawLocale);
      return null;
    } finally {
      source.close();
      releasePrepared([picked.file]);
    }
  };

  /**
   * Sends one answer; what comes back that asks something more (an offer) is returned as the next card. `remember`:
   * the owner switched on “Also for new payments from {party}” on this card.
   */
  const send = async (
    answer: PhoneAnswer,
    shown: QuestionCard,
    remember: boolean,
  ): Promise<QuestionCard | null> => {
    switch (answer.kind) {
      case 'book':
        await approve.mutateAsync(answer.proposal);
        showNotice(tp('finance.q.booked', 1));
        return null;
      case 'book_pair':
        await bookPair.mutateAsync(answer);
        showNotice(tp('finance.q.booked', 2));
        return null;
      case 'book_all': {
        const pressId = newBookAllPressId();
        const out = await runBookAll(
          bookAllSteps(input.items, rawLocale),
          (p) => approve.mutateAsync({ ...p, bookAll: { pressId } }),
          passOver,
        );
        if (out.stopped)
          showFailure(
            t('finance.q.bookAllStopped', { booked: out.booked, name: out.stopped.name }),
            rawLocale,
          );
        else
          showNotice(
            out.skipped
              ? tp('finance.q.bookedSkipped', out.skipped, { booked: out.booked })
              : tp('finance.q.booked', out.booked),
          );
        return null;
      }
      case 'route': {
        const reply = await routeTo.mutateAsync({
          params: { dossierId: answer.dossierId },
          body: {
            expectedVersion: await version(answer.dossierId),
            administrationId: answer.administrationId,
          },
        });
        return reply.sameSupplier ? sameSupplierCard(answer.dossierId, reply.sameSupplier, rawLocale) : null;
      }
      case 'private': {
        // At the version the card showed: one that changed since is refused, and To do shows it as it is now.
        const reply = await act.mutateAsync({
          params: { dossierId: answer.dossierId },
          body: { action: 'private', expectedVersion: answer.expectedVersion },
        });
        return reply.sameSupplier ? sameSupplierCard(answer.dossierId, reply.sameSupplier, rawLocale) : null;
      }
      case 'not_invoice':
        await act.mutateAsync({
          params: { dossierId: answer.dossierId },
          body: { action: 'not_invoice', expectedVersion: await version(answer.dossierId) },
        });
        return null;
      case 'group': {
        const reply = await group.mutateAsync({ body: answer.body });
        showNotice(tp('finance.q.answered', reply.done));
        return null;
      }
      case 'supplier':
        await supplier.mutateAsync({ params: { counterpartyId: answer.counterpartyId }, body: answer.body });
        return null;
      case 'item':
        await item.mutateAsync({ body: answer.body });
        return null;
      case 'items': {
        const reply = await items.mutateAsync({ body: answer.body });
        // A receipt that changed since the card was read is refused and keeps its own question.
        showNotice(
          [
            tp('finance.rg.done', reply.done),
            reply.refused.length ? tp('finance.rg.refused', reply.refused.length) : null,
          ]
            .filter(Boolean)
            .join(' '),
        );
        return null;
      }
      case 'invoices': {
        const reply = await items.mutateAsync({ body: answer.body });
        // An invoice that changed since the card was read is refused and keeps its own question: named until tapped away.
        const refused = invoiceGroupRefusals(reply, answer.body.answer, answer.names, rawLocale);
        if (refused) showHeldBack(refused);
        else
          showNotice(
            tp(answer.body.answer === 'later' ? 'finance.ig.laterDone' : 'finance.ig.done', reply.done),
          );
        return null;
      }
      case 'bank': {
        const reply = await bank.mutateAsync({
          params: { bankLineId: answer.bankLineId },
          body: answer.body,
        });
        return reply.sameWay ? sameWayCard(reply.sameWay, rawLocale) : null;
      }
      case 'bank_group': {
        const kept = !!shown.remember && remember;
        const reply = await bankGroup.mutateAsync({
          params: { bankLineId: answer.bankLineId },
          body: kept ? { ...answer.body, remember: true } : answer.body,
        });
        const shownGroup = input.paymentGroups.find((g) => paymentGroupEntryKey(g) === shown.key);
        const refused = paymentGroupRefusals(
          reply,
          shownGroup?.lines ?? [],
          shownGroup?.currency ?? 'EUR',
          rawLocale,
        );
        const rule = reply.rule
          ? answer.name
            ? t('finance.pg.ruleSaved', { name: answer.name })
            : t('finance.pg.ruleSavedNoName')
          : null;
        // The ones it couldn't answer stay named until tapped away; otherwise a short notice.
        if (refused)
          showHeldBack({ title: refused.title, body: [refused.body, rule].filter(Boolean).join('\n\n') });
        else showNotice([tp('finance.pg.done', reply.done), rule].filter(Boolean).join(' '));
        return null;
      }
      case 'same_way': {
        const reply = await sameWay.mutateAsync({
          params: { bankLineId: answer.bankLineId },
          body: answer.body,
        });
        showNotice(tp('finance.q.answered', reply.done));
        return reply.next ? sameWayCard(reply.next, rawLocale) : null;
      }
      case 'same_supplier': {
        const reply = await sameSupplier.mutateAsync({
          params: { dossierId: answer.dossierId },
          body: answer.body,
        });
        // A yes that left them all because they changed since says so on the card that asks again, not “0 answered”.
        const changed = sameSupplierChanged(answer.body.dossierIds, reply);
        if (!changed) showNotice(tp('finance.q.answered', reply.done));
        return reply.next ? sameSupplierCard(answer.dossierId, reply.next, rawLocale, changed) : null;
      }
      case 'add_invoice':
        return invoiceAskCard(answer.ask, await payItems(answer.ask.bankLineId), rawLocale);
      case 'invoice_file':
        return addInvoice(answer.from, answer.ask);
      case 'pay_item':
        await payItem.mutateAsync({ params: { bankLineId: answer.bankLineId }, body: answer.body });
        showNotice(t('finance.inv.paid'));
        return null;
      case 'no':
        return null;
      case 'web':
        openFinanceWeb(answer.path);
        return null;
    }
  };

  /**
   * One press: sends the button's answer, one at a time, and hands `done` the next card (an offer) once it went. What
   * went wrong is said: a card changed meanwhile shows as it is now.
   */
  const press = async (
    shown: QuestionCard,
    button: AnswerButton,
    remember: boolean,
    done: (next: QuestionCard | null) => void,
  ) => {
    if (busy) return;
    setBusy(button.id);
    try {
      const next = await send(button.answer, shown, remember);
      // Cancelling the picker or failing to upload leaves the same payment open for another try.
      if (button.answer.kind === 'invoice_file' && !next) return;
      done(next);
    } catch (error) {
      // Changed meanwhile (answered elsewhere, made again): the card shows it as it is now.
      if (financeRefusal(error)?.code === 'stale') showNotice(t('finance.q.stale'));
      else showFailure(errorText(error, rawLocale), rawLocale);
    } finally {
      setBusy(null);
    }
  };

  return { busy, press };
}
