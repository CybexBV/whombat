/**
 * What Take over anyway asks first, from Home API 2.14 (docs/decisions/home.md): the Home box refuses a switch on before
 * a rule's check is done, or while a hold keeps it back on a Home box that no longer reads Home Assistant
 * (`check_needed`). The owner is asked whether to take it over anyway, and the ask says why it waits; an admin hears it
 * is the owner's.
 */

import { homeTakeOverAsk, homeTakeOverOwnerOnly } from '@whombat/client/home-box';
import { homeMoveAiSpoken } from '@whombat/client/home-box-app';
import { type HomeRulesAll, useHomeMoveAiHolding } from '@whombat/client/home-box-app/react';
import { useEffect, useRef } from 'react';
import { cx } from '../../components/cx';
import { Modal, ModalTitle } from '../../components/Modal';
import { useToast } from '../../components/Toast';
import styles from './HomeSection.module.css';
import t from './HomeTakeOver.module.css';
import type { HomeRulesHere } from './homeRulesContext';

type RuleRow = HomeRulesAll['rules'][number];

/** What Take over anyway asks first; Take over anyway takes the rule (and its group) over at once. */
function AnywayAsk({
  r,
  rows,
  onClose,
}: {
  r: HomeRulesHere;
  rows: readonly RuleRow[] | null;
  onClose: () => void;
}) {
  // Without a check the rule waits on a hold: the AI move's suggestion for it, or a deleted part.
  const held = !!rows && rows.length > 0 && rows.every((row) => !row.check);
  const holding = useHomeMoveAiHolding(r.app, held && homeMoveAiSpoken({ major: 2, minor: r.minor }));
  const ask = rows ? homeTakeOverAsk(rows, { ...r.o, holding }) : null;
  return (
    <Modal open={!!rows} onOpenChange={(open) => !open && onClose()} padded={false} className={t.dlg}>
      {ask && rows ? (
        <div data-home-takeover-ask="">
          <ModalTitle className={t.dlgTitle}>{ask.title}</ModalTitle>
          <p className={t.ask}>{ask.text}</p>
          <div className={t.dacts}>
            <button
              type="button"
              className={cx(styles.btn, t.lg)}
              onClick={onClose}
              data-home-takeover-keep=""
            >
              {ask.keep}
            </button>
            <button
              type="button"
              className={cx(styles.btn, t.lg, t.pri)}
              onClick={() => {
                const first = rows[0]?.rule;
                // Switched before the ask closes, so a switch held back only for its check keeps what was reviewed.
                if (first) void r.switching.set(first, true, true);
                onClose();
              }}
              data-home-takeover-anyway=""
            >
              {ask.anyway}
            </button>
          </div>
        </div>
      ) : null}
    </Modal>
  );
}

/**
 * A switch on the Home box refused until the rule's check is done (`check_needed`), from any page: the owner is asked
 * whether to take it over anyway; anyone else hears that only the owner can.
 */
export function CheckNeededHere({ r }: { r: HomeRulesHere }) {
  const toast = useToast();
  const need = r.switching.checkNeeded;
  const owner = r.role === 'owner';
  const said = useRef(need);
  const { clearCheckNeeded } = r.switching;
  const all = r.rules.data?.rules ?? [];
  const asked = need ? all.find((row) => row.rule === need.asked) : undefined;
  const ownerOnly = homeTakeOverOwnerOnly(asked, r.o);
  const show = toast.show;
  useEffect(() => {
    if (!need || owner || said.current === need) return;
    said.current = need;
    show(ownerOnly);
    clearCheckNeeded();
  }, [need, owner, ownerOnly, show, clearCheckNeeded]);
  const rows =
    need && owner && asked ? (asked.group ? all.filter((row) => row.group === asked.group) : [asked]) : null;
  return <AnywayAsk r={r} rows={rows} onClose={clearCheckNeeded} />;
}
