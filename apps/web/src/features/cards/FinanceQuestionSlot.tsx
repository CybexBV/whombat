/**
 * A Finance question in the owner's Chat (Whombat finance.md, “The web app”): the card shows only where this viewer reads
 * Finance and it is on (`useFinanceStatus`); anyone else sees the message's words alone. The card, To do's pieces and
 * Finance's words load with the first one a chat shows, not with Chat.
 */
import { useFinanceStatus } from '@whombat/client/finance/status';
import type { FinanceQuestionCard } from '@whombat/core';
import { lazy, Suspense } from 'react';
import { withCatalogParts } from '../../i18n/parts';
import styles from './FinanceQuestionSlot.module.css';

const ChatQuestionCard = lazy(
  withCatalogParts(['finance'], () =>
    import('../finance/ChatQuestionCard').then((m) => ({ default: m.ChatQuestionCard })),
  ),
);

export function FinanceQuestionSlot({ burrow, card }: { burrow: string; card: FinanceQuestionCard }) {
  const status = useFinanceStatus(burrow);
  if (!status.available) return null;
  const waiting = (
    <div className={styles.waiting} aria-busy="true" data-card="finance_question">
      <span />
    </div>
  );
  if (!status.data) return status.error ? null : waiting;
  if (!status.shown) return null;
  return (
    <Suspense fallback={waiting}>
      <ChatQuestionCard burrow={burrow} card={card} />
    </Suspense>
  );
}
