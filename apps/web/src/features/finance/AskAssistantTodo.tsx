/**
 * *Ask {assistant} to help* at the top of To do (Whombat finance.md, “The assistant”): a new thread in the owner's Chat
 * that asks the assistant, in the owner's own words, to go through To do with them a few at a time, then that thread.
 * The assistant reads what waits and puts the owner's answers on one card they check. Shown only while something waits,
 * and only by a box that helps this way (`FINANCE_ASSISTANT_HELP_MINOR`). With a business or a VAT period picked in To
 * do, the thread keeps to that selection (`FINANCE_FOCUSED_REVIEW_MINOR`): it travels as data with the first message,
 * and the selection's words show on it.
 */
import { startedChatPath } from '@whombat/client';
import { useSessionProtocol, useStartChat, useTheAgent } from '@whombat/client/react';
import type { FinanceAdministration, FinanceChatStart } from '@whombat/core';
import {
  FINANCE_ASSISTANT_HELP_MINOR,
  FINANCE_FOCUSED_REVIEW_MINOR,
  protocolAtLeast,
} from '@whombat/protocol/session';
import { useState } from 'react';
import { useNavigateHref } from '../../app/routing/navigation';
import { Button } from '../../components/Button';
import { cx } from '../../components/cx';
import type { FinanceFormat } from './format';
import { fin } from './parts';

/**
 * The selection To do shows, as the thread keeps to it: the business picked (not the documents without one) and the VAT
 * period, with the words for each. Null when nothing is picked.
 */
export function todoSelection(
  business: Pick<FinanceAdministration, 'id' | 'name'> | null,
  needs: string | undefined,
  fmt: Pick<FinanceFormat, 'period'>,
): { start: FinanceChatStart; words: string } | null {
  if (!business && !needs) return null;
  const parts = [business?.name ?? null, needs ? fmt.period(needs) : null].filter((p): p is string => !!p);
  return {
    start: {
      scope: { ...(business ? { administrationId: business.id } : {}), ...(needs ? { period: needs } : {}) },
      label: parts.join(' · ').slice(0, 120),
    },
    words: parts.join(', '),
  };
}

export function AskAssistantTodo({
  burrow,
  show,
  fmt,
  business = null,
  needs,
}: {
  burrow: string;
  show: boolean;
  fmt: FinanceFormat;
  /** The business picked in To do, when one is. */
  business?: Pick<FinanceAdministration, 'id' | 'name'> | null;
  /** The VAT period picked in To do, when one is. */
  needs?: string | undefined;
}) {
  const protocol = useSessionProtocol();
  const selection = todoSelection(business, needs, fmt);
  // Only offer help when the box can keep the thread to the owner's selection.
  const on = protocolAtLeast(
    protocol,
    selection ? FINANCE_FOCUSED_REVIEW_MINOR : FINANCE_ASSISTANT_HELP_MINOR,
  );
  const { words } = useTheAgent(burrow);
  const start = useStartChat(burrow);
  const navigate = useNavigateHref();
  const [failed, setFailed] = useState(false);
  if (!on || !show) return null;
  const agent = words.name;
  const ask = async () => {
    setFailed(false);
    const result = await start
      .mutateAsync(
        selection
          ? { text: fmt.t('fin.assist.firstIn', { selection: selection.words }), finance: selection.start }
          : { text: fmt.t('fin.assist.first') },
      )
      .catch(() => null);
    if (result?.status === 'ok') navigate(startedChatPath(result.data));
    else setFailed(true);
  };
  return (
    <div className={cx(fin.card, fin.todoCard)} data-todo-assist="">
      <div className={fin.todoRow}>
        <div className={fin.todoMain}>
          <b className={fin.todoTitle}>{fmt.t('fin.assist.title', { agent })}</b>
          <small className={fin.todoLine}>
            {failed ? <span role="status">{fmt.t('fin.assist.failed')}</span> : fmt.t('fin.assist.line')}
          </small>
        </div>
        <div className={fin.todoActs}>
          <Button
            variant="secondary"
            size="sm"
            disabled={start.isPending}
            onClick={() => void ask()}
            data-todo-assist-ask=""
          >
            {fmt.t('fin.assist.button', { agent })}
          </Button>
        </div>
      </div>
    </div>
  );
}
