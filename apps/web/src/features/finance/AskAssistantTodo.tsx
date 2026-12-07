/**
 * *Ask {assistant} to help* at the top of To do (Whombat finance.md, “The assistant”): a new thread in the owner's Chat
 * that asks the assistant, in the owner's own words, to go through To do with them a few at a time, then that thread.
 * The assistant reads what waits and puts the owner's answers on one card they check. Shown only while something waits,
 * and only by a box that helps this way (`FINANCE_ASSISTANT_HELP_MINOR`).
 */
import { startedChatPath } from '@whombat/client';
import { useSessionProtocol, useStartChat, useTheAgent } from '@whombat/client/react';
import { FINANCE_ASSISTANT_HELP_MINOR, protocolAtLeast } from '@whombat/protocol/session';
import { useState } from 'react';
import { useNavigateHref } from '../../app/routing/navigation';
import { Button } from '../../components/Button';
import { cx } from '../../components/cx';
import type { FinanceFormat } from './format';
import { fin } from './parts';

export function AskAssistantTodo({
  burrow,
  show,
  fmt,
}: {
  burrow: string;
  show: boolean;
  fmt: FinanceFormat;
}) {
  const on = protocolAtLeast(useSessionProtocol(), FINANCE_ASSISTANT_HELP_MINOR);
  const { words } = useTheAgent(burrow);
  const start = useStartChat(burrow);
  const navigate = useNavigateHref();
  const [failed, setFailed] = useState(false);
  if (!on || !show) return null;
  const agent = words.name;
  const ask = async () => {
    setFailed(false);
    const result = await start.mutateAsync({ text: fmt.t('fin.assist.first') }).catch(() => null);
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
