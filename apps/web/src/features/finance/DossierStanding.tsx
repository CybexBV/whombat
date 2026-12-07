/**
 * Where a document stands, first on its page (Whombat finance.md, the document page): one plain sentence saying whether
 * it is booked, in which business, and the one thing left. For a booked invoice or receipt whose payment isn't clear,
 * that question's answers are right under it, as To do's row offers them: a payment the bank shows that looks like it
 * (*Yes, that's it*), else own money, cash, *Later*. Everything else is done with the page's own controls; the sentence
 * only names it. The words are fixed sentences filled in with the box's exact facts (`@whombat/client/finance/standing`),
 * the same the phone's card says.
 */

import {
  dossierStanding,
  type DossierStanding as Standing,
  type StandingFacts,
  standingWords,
  standingYes,
} from '@whombat/client/finance/standing';
import { useSessionProtocol } from '@whombat/client/react';
import type {
  FinanceAdministration,
  FinanceDossier,
  FinanceDossierItem,
  FinanceProposal,
} from '@whombat/core';
import {
  FINANCE_DOCUMENT_GUESSES_MINOR,
  FINANCE_GUARDS_MINOR,
  protocolAtLeast,
} from '@whombat/protocol/session';
import { useState } from 'react';
import { cx } from '../../components/cx';
import css from './DossierStanding.module.css';
import type { FinanceFormat } from './format';
import { fin, Refusal } from './parts';
import { itemAnswerActions } from './receiptModel';
import { actionLabel, formOpeners, NO_FORM, runAction, TodoForms, useTodoAnswer } from './todoAnswers';
import type { TodoAction } from './todoModel';

/** The look of the sentence's mark: done, one thing for the owner, or neither. */
const TONE: Partial<Record<Standing['kind'], 'ok' | 'ask'>> = {
  paid: 'ok',
  ready: 'ok',
  how_paid: 'ask',
  looks_paid: 'ask',
  which_business: 'ask',
  copy: 'ask',
  type_receipt: 'ask',
  check_fields: 'ask',
  amounts: 'ask',
  vat: 'ask',
  paid_by_other: 'ask',
  credit_link: 'ask',
  arrival: 'ask',
  unreadable: 'ask',
  held: 'ask',
};

/** The answers the sentence offers: only for how a booked invoice or receipt was paid, as To do's row offers them. */
export function standingActions(
  item: FinanceDossierItem | null | undefined,
  administrationId: string | null,
  cardOn: boolean,
): TodoAction[] {
  const ask = item?.ask;
  if (!ask || !administrationId) return [];
  if (!ask.paidBy) return itemAnswerActions(ask, administrationId, cardOn);
  // The payment the bank shows: one press books it when the two fit only each other; else a receipt is added to it and
  // an invoice is paid from it, itself first in the picker.
  const pair = item.pair?.item;
  if (pair) return [{ kind: 'book_pair', bankLineId: ask.paidBy.id, proposal: null, item: pair }];
  return [
    ask.documentKind === 'receipt'
      ? { kind: 'add_receipt', bankLine: ask.paidBy }
      : { kind: 'pays_item', bankLine: ask.paidBy, itemRef: ask.itemRef },
  ];
}

export function DossierStanding({
  burrow,
  dossier,
  proposal,
  item,
  admins,
  facts,
  fmt,
}: {
  burrow: string;
  dossier: FinanceDossier;
  proposal: FinanceProposal | null;
  /** A booked document's money (from minor 114); undefined from an older box. */
  item: FinanceDossierItem | undefined;
  admins: readonly FinanceAdministration[];
  /** What the page itself works out: whether it asks the business or the day it arrived, its checks, its draft. */
  facts: Pick<StandingFacts, 'asksBusiness' | 'arrivalAsked' | 'checksOk'> & { canApprove: boolean };
  fmt: FinanceFormat;
}) {
  const protocol = useSessionProtocol();
  const guardsOn = protocolAtLeast(protocol, FINANCE_GUARDS_MINOR);
  const cardOn = protocolAtLeast(protocol, FINANCE_DOCUMENT_GUESSES_MINOR);
  const [form, setForm] = useState(NO_FORM);
  const answering = useTodoAnswer(burrow, guardsOn, () => undefined);
  // Its draft is read apart from the document: until it is, the sentence waits rather than say there is none.
  if (dossier.status !== 'booked' && dossier.proposalId && !proposal) return null;
  const standing = dossierStanding({
    status: dossier.status,
    kind: dossier.kind,
    setAside: dossier.setAside,
    beforeStart: dossier.beforeStart,
    problem: dossier.problem,
    typeFirst: dossier.typeFirst,
    reason: dossier.questions.find((q) => q.status === 'open')?.reason ?? null,
    asksBusiness: facts.asksBusiness,
    arrivalAsked: facts.arrivalAsked,
    checksOk: facts.checksOk,
    draft: facts.canApprove ? 'bookable' : proposal?.status === 'draft' ? 'held' : 'none',
    business: admins.find((a) => a.id === dossier.administrationId)?.name ?? null,
    item,
  });
  if (!standing) return null;
  const { lead, rest } = standingWords(standing, { locale: fmt.locale, money: fmt.money, day: fmt.dayMonth });
  const actions = standingActions(item, dossier.administrationId, cardOn);
  const tone = TONE[standing.kind];
  return (
    <section className={css.standing} data-dossier-standing={standing.kind} aria-live="polite">
      <p className={css.line}>
        <span
          className={cx(css.mark, tone === 'ok' && css.ok, tone === 'ask' && css.ask)}
          aria-hidden="true"
        />
        <span>
          <strong className={css.lead}>{lead}</strong>
          {rest ? ` ${rest}` : null}
        </span>
      </p>
      {actions.length > 0 ? (
        <div className={css.answers} data-standing-answers="">
          {actions.map((a, i) => {
            // A payment the bank shows is Whombat's own find: its one answer is the main button, in plain words.
            const main = standing.kind === 'looks_paid' && i === 0;
            return (
              <button
                key={a.kind === 'item_answer' ? `${a.answer}${a.keepVat ? ':vat' : ''}` : a.kind}
                type="button"
                className={cx(fin.btn, fin.small, main && fin.primary)}
                disabled={answering.pending}
                data-todo-action={a.kind}
                {...(a.kind === 'item_answer' ? { 'data-answer': a.answer } : {})}
                onClick={() => runAction(a, formOpeners(setForm), (x) => void answering.answer(x))}
              >
                {main ? standingYes(fmt.locale) : actionLabel(a, fmt)}
              </button>
            );
          })}
        </div>
      ) : null}
      <Refusal error={answering.error} />
      <TodoForms burrow={burrow} admins={admins} state={form} fmt={fmt} onClose={() => setForm(NO_FORM)} />
    </section>
  );
}
