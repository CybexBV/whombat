/**
 * Finance's questions as the phone reads and answers them (docs/decisions/finance.md, “Finance on the phone”), shared by
 * Finance's questions one at a time (`FinanceQuestionsScreen`) and a question under the assistant's message in Chat
 * (`FinanceQuestionChatCard`), so both read To do alike and an answer is the same command wherever it is pressed:
 *
 * - `useFinanceQuestionCards`: To do (and the businesses) read as cards, in the web's walk order;
 * - `useQuickAnswers`: a payment's card with the quick answers the box lists for it, once read;
 * - `useFinanceAnswer`: a press sends the button's answer; what comes back that asks something more (an offer to answer
 *   the others the same way) is handed on as the next card.
 */
import { financeRefusal, newBookAllPressId } from '@whombat/client/finance';
import { paymentGroupsShown } from '@whombat/client/finance/payments';
import {
  useApproveProposal,
  useBookPair,
  useFinanceAdministrations,
  useFinanceBankAnswers,
  useFinanceChange,
  useFinanceTodo,
} from '@whombat/client/finance/react';
import { paymentGroupEntryKey } from '@whombat/client/finance/review';
import { useSessionProtocol, useWhombat } from '@whombat/client/react';
import {
  api,
  FINANCE_LIST_MAX,
  type FinancePaymentGroup,
  type FinanceTodoItem,
  QuestionReason,
} from '@whombat/core';
import { useMemo, useState } from 'react';
import { useBurrowBase } from '../../data/BurrowProvider';
import { invoiceGroupRefusals } from '../../data/financeItemGroups';
import {
  financeCardOn,
  financeInvoiceGroupsOn,
  financePaymentRulesOn,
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
import { usePhoneFinance } from '../../data/usePhoneFinance';
import { useI18n, useMobileT } from '../../i18n';
import { errorText, showFailure, showHeldBack, showNotice } from '../feedback';
import { openFinanceWeb } from './FinanceScreen';

const f = api.finance;

/** What To do is narrowed to, as Finance's questions take it from a link (none in Chat). */
export interface QuestionFilter {
  admin?: string | undefined;
  reason?: string | undefined;
  only?: string | undefined;
}

/** To do and the businesses, read and turned into the phone's cards, while the phone shows Finance. */
export function useFinanceQuestionCards(filter: QuestionFilter = {}) {
  const { slug } = useBurrowBase();
  const { rawLocale } = useI18n();
  const on = usePhoneFinance();
  const protocol = useSessionProtocol();
  const cardOn = financeCardOn(protocol);
  const invoiceGroupsOn = financeInvoiceGroupsOn(protocol);
  const rulesOn = financePaymentRulesOn(protocol);
  const today = phoneToday();
  const { admin, reason: givenReason, only } = filter;

  const query = useMemo(() => {
    const reason = QuestionReason.safeParse(givenReason);
    return {
      limit: FINANCE_LIST_MAX,
      ...(admin === 'staging' ? { staging: true } : admin ? { administrationId: admin } : {}),
      ...(reason.success ? { reason: reason.data } : {}),
      ...(only === 'bank' ? { only: 'bank' as const } : {}),
    };
  }, [admin, givenReason, only]);
  const todo = useFinanceTodo(on ? { params: { burrow: slug }, query } : null);
  const admins = useFinanceAdministrations(on ? { params: { burrow: slug } } : null);
  const businesses = useMemo(() => admins.data?.administrations ?? [], [admins.data]);
  // A party's payments as one card, beside everything or one business only, as the web's To do shows them.
  const paymentGroups = useMemo(
    () => (todo.data ? paymentGroupsShown([todo.data], { reason: givenReason, only }, rulesOn) : []),
    [todo.data, givenReason, only, rulesOn],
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
            businesses,
            today,
            locale: rawLocale,
          })
        : [],
    [todo.data, admins.data, businesses, today, rawLocale, cardOn, invoiceGroupsOn, paymentGroups],
  );
  const loading = on && (todo.isLoading || admins.isLoading);
  const failed = (!!todo.error && !todo.data) || (!!admins.error && !admins.data);
  const retry = () => {
    void todo.refetch();
    void admins.refetch();
  };
  return { on, todo, cards, paymentGroups, loading, failed, retry };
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

  /** A dossier's change goes against its version, which To do doesn't carry: read it first, as the web does. */
  const version = async (dossierId: string) => {
    const res = await client.request(f.dossiersGet, { params: { burrow: slug, dossierId } });
    if (res.status !== 'ok') throw new Error(res.status);
    return res.data.dossier.version;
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
      done(await send(button.answer, shown, remember));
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
