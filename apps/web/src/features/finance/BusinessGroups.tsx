/**
 * “Which business?” in groups, at the top of To do (Whombat finance.md, To do): a card for each group of questions one
 * answer can settle, from the box's `businessGroups`. Invoices addressed to the same person who is none of the
 * businesses (“23 invoices are addressed to Sam de Vries, not to a business”), else invoices from the same supplier
 * (“Zonneplan Energie · 12 invoices”). The card names the suppliers, lists a few invoices and opens to all of them, where
 * the owner unticks the ones that aren't alike; each business and *Private* answer the ticked ones in one tap
 * (`finance.dossiersAnswerGroup`). The business whose account paid the most of them comes first, as evidence only; from
 * session minor 108 the card says Whombat's reasons for each choice (`why`) and the likely one comes first, outlined.
 * A card stands for its questions (a box from `FINANCE_ONE_PAYMENT_ROW_MINOR`): they leave the list, which shows them as
 * rows only where it is narrowed to that question or to one return's period. An older box keeps them as rows too.
 */
import { useQueryClient } from '@tanstack/react-query';
import { invalidateFinance } from '@whombat/client/query';
import { useSessionProtocol, useWhombat } from '@whombat/client/react';
import type {
  FinanceAdministration,
  FinanceBusinessGroup,
  FinanceBusinessGroupDossier,
  FinanceTodoCounts,
} from '@whombat/core';
import { api } from '@whombat/core/contracts';
import { administrationActiveOn } from '@whombat/core/finance';
import {
  FINANCE_BUSINESS_GROUPS_MINOR,
  FINANCE_DOCUMENT_GUESSES_MINOR,
  protocolAtLeast,
} from '@whombat/protocol/session';
import { useState } from 'react';
import { cx } from '../../components/cx';
import { useToast } from '../../components/Toast';
import css from './BusinessGroups.module.css';
import pg from './FinancePages.module.css';
import type { FinanceFormat } from './format';
import { DossierLink, fin, useRefusalWords } from './parts';
import {
  businessesToOffer,
  groupAnswerDossiers,
  groupSuppliers,
  likelyChoice,
  paidByBusiness,
  reasonLines,
} from './whichBusinessModel';

const f = api.finance;

/** Invoices a closed card lists; the rest show when it is opened. */
const SHORT = 3;
/** Suppliers named in an addressee card's line before “and N more”. */
const NAMED = 3;

/** Whether the box groups “Which business?” questions (a session from `FINANCE_BUSINESS_GROUPS_MINOR`). */
export function useBusinessGroupsOn(): boolean {
  return protocolAtLeast(useSessionProtocol(), FINANCE_BUSINESS_GROUPS_MINOR);
}

/**
 * To do's counts with each group's card as one choice: from `FINANCE_ONE_PAYMENT_ROW_MINOR` the box leaves the questions
 * a card stands for out of its counts.
 */
export function withBusinessGroups(
  counts: FinanceTodoCounts | null,
  groups: readonly FinanceBusinessGroup[] | undefined,
): FinanceTodoCounts | null {
  const waiting = groups?.length ?? 0;
  return counts && waiting > 0 ? { ...counts, choice: counts.choice + waiting } : counts;
}

export function BusinessGroups({
  burrow,
  groups,
  admins,
  fmt,
}: {
  burrow: string;
  groups: readonly FinanceBusinessGroup[];
  admins: readonly FinanceAdministration[];
  fmt: FinanceFormat;
}) {
  const on = useBusinessGroupsOn();
  if (!on || groups.length === 0 || admins.length === 0) return null;
  return (
    <div className={css.groups} data-business-groups="">
      {groups.map((g) => (
        // A group answered in part comes back with the same key and fewer invoices: start it afresh.
        <GroupCard
          key={`${g.key}|${g.dossiers.map((d) => `${d.id}@${d.version}`).join(',')}`}
          burrow={burrow}
          group={g}
          admins={admins}
          fmt={fmt}
        />
      ))}
    </div>
  );
}

export function GroupCard({
  burrow,
  group,
  admins,
  fmt,
}: {
  burrow: string;
  group: FinanceBusinessGroup;
  admins: readonly FinanceAdministration[];
  fmt: FinanceFormat;
}) {
  const { t, tp } = fmt;
  const { client } = useWhombat();
  const qc = useQueryClient();
  const toast = useToast();
  const words = useRefusalWords();
  const [open, setOpen] = useState(false);
  const [leftOut, setLeftOut] = useState<ReadonlySet<string>>(new Set());
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const { by, name, dossiers, waiting } = group;
  const title =
    by === 'addressee'
      ? name
        ? tp('fin.group.addressee', waiting, { name })
        : tp('fin.group.addresseeNoName', waiting)
      : name
        ? tp('fin.group.supplier', waiting, { name })
        : tp('fin.group.supplierNoName', waiting);
  const suppliers = groupSuppliers(group);
  const named = suppliers.slice(0, NAMED).map((s) => s ?? t('fin.group.unknownSupplier'));
  const rest = suppliers.length - named.length;
  const list = new Intl.ListFormat(fmt.locale, { type: 'conjunction' }).format(
    rest > 0 ? [...named, tp('fin.group.more', rest)] : named,
  );
  // A list ending in “B.V.” already ends the sentence: no second full stop.
  const line =
    by === 'addressee'
      ? t(list.endsWith('.') ? 'fin.group.fromEndsInStop' : 'fin.group.from', { suppliers: list })
      : t('fin.group.supplierLine');
  const [topPayer] = paidByBusiness(group);
  const payer = topPayer ? admins.find((a) => a.id === topPayer[0]) : undefined;
  // Whombat's reasons, when the box gives them, name the payer among others and point to the likely choice.
  const why = protocolAtLeast(useSessionProtocol(), FINANCE_DOCUMENT_GUESSES_MINOR) ? group.why : undefined;
  const reasons = reasonLines(why, admins, (key, n, values) => tp(key as never, n, values));
  const likely = why ? likelyChoice(why) : (payer?.id ?? null);
  // Only businesses each of its invoices can be for: one stopped before any of their days is left out.
  const offered = businessesToOffer(
    admins.filter((a) => group.dossiers.every((d) => administrationActiveOn(a, d.issueDate))),
    likely,
  );
  const ticked = groupAnswerDossiers(group, leftOut);
  const shown = open ? dossiers : dossiers.slice(0, SHORT);

  const answer = async (to: { to: 'business'; administrationId: string } | { to: 'private' }) => {
    setPending(true);
    setError(null);
    try {
      const result = await client.request(f.dossiersAnswerGroup, {
        params: { burrow },
        body: { by, key: group.key, answer: to, dossiers: ticked },
      });
      // The answer is the owner's alone and never waits for an approval: anything else shows the plain failure line.
      if (result.status !== 'ok') throw new Error(result.status);
      const { done, changed, supplierPrivate } = result.data;
      toast.show(
        [
          done > 0 ? tp('fin.group.done', done) : t('fin.group.none'),
          done > 0 && changed > 0 ? tp('fin.group.changed', changed) : null,
          supplierPrivate && name ? t('fin.group.supplierMarked', { name }) : null,
        ]
          .filter(Boolean)
          .join(' '),
      );
    } catch (e) {
      setError(e);
    } finally {
      setPending(false);
      invalidateFinance(qc);
    }
  };

  const toggle = (id: string) =>
    setLeftOut((was) => {
      const next = new Set(was);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  // An addressee group names each invoice's supplier; a supplier group only its number. The day follows, quieter.
  const itemWords = (d: FinanceBusinessGroupDossier) => {
    const main = [
      by === 'addressee' ? (d.supplierName ?? t('fin.group.unknownSupplier')) : null,
      d.invoiceNumber ? t('fin.group.invoice', { number: d.invoiceNumber }) : null,
    ]
      .filter(Boolean)
      .join(' · ');
    if (!main) return d.issueDate ? fmt.day(d.issueDate) : t('fin.docs.unnamed');
    return (
      <>
        {main}
        {d.issueDate ? <small>{fmt.day(d.issueDate)}</small> : null}
      </>
    );
  };
  const amount = (d: FinanceBusinessGroupDossier) =>
    d.totalGross !== null ? <span className={css.amt}>{fmt.money(d.totalGross, d.currency)}</span> : null;

  return (
    <section
      className={cx(fin.card, fin.qcard)}
      data-business-group={group.key}
      data-group-by={by}
      aria-label={title}
    >
      <div className={fin.ch}>
        <div>
          <h3>{title}</h3>
          <small>{line}</small>
        </div>
      </div>
      <ul className={css.list}>
        {shown.map((d) => (
          <li key={d.id} className={css.item} data-group-item={d.id}>
            {open ? (
              <label className={css.tick}>
                <input
                  type="checkbox"
                  checked={!leftOut.has(d.id)}
                  disabled={pending}
                  onChange={() => toggle(d.id)}
                />
                <span className={css.itemText}>{itemWords(d)}</span>
              </label>
            ) : (
              <DossierLink id={d.id} className={css.itemText}>
                {itemWords(d)}
              </DossierLink>
            )}
            {amount(d)}
          </li>
        ))}
      </ul>
      <div className={css.foot}>
        <button
          type="button"
          className={fin.linkish}
          aria-expanded={open}
          data-group-open=""
          onClick={() => setOpen((o) => !o)}
        >
          {open
            ? t('fin.group.close')
            : dossiers.length > SHORT
              ? tp('fin.group.showAll', dossiers.length)
              : t('fin.group.pick')}
        </button>
        {open ? <span>{t('fin.group.leaveOut')}</span> : null}
        {leftOut.size > 0 ? (
          <span className={css.ticked} data-group-ticked={ticked.length}>
            {t('fin.group.ticked', { n: ticked.length, total: dossiers.length })}
          </span>
        ) : null}
      </div>
      <div className={css.notes}>
        {why ? (
          reasons.map((r) => (
            <p key={r.key} data-group-why={r.for}>
              {r.words}
            </p>
          ))
        ) : payer && topPayer ? (
          <p data-group-paid={payer.id}>{tp('fin.group.paid', topPayer[1], { business: payer.name })}</p>
        ) : null}
        {waiting > dossiers.length ? <p>{tp('fin.group.bound', dossiers.length)}</p> : null}
        <p>
          {by === 'addressee'
            ? t('fin.group.privateAddressee')
            : name
              ? t('fin.group.privateSupplier', { name })
              : t('fin.group.privateSupplierNoName')}
        </p>
      </div>
      {error ? (
        <p className={css.error} role="alert" data-group-error="">
          {words(error)}
        </p>
      ) : ticked.length === 0 ? (
        <p className={css.error} role="status">
          {t('fin.group.noneTicked')}
        </p>
      ) : null}
      <div className={fin.actionbar}>
        {offered.map((a) => (
          <button
            key={a.id}
            type="button"
            className={cx(fin.btn, a.id === likely && fin.suggested)}
            disabled={pending || ticked.length === 0}
            data-group-business={a.id}
            onClick={() => void answer({ to: 'business', administrationId: a.id })}
          >
            {a.name}
          </button>
        ))}
        <button
          type="button"
          className={cx(fin.btn, pg.ghost, likely === 'private' && fin.suggested)}
          disabled={pending || ticked.length === 0}
          data-group-private=""
          onClick={() => void answer({ to: 'private' })}
        >
          {t('fin.todo.private')}
        </button>
      </div>
    </section>
  );
}
