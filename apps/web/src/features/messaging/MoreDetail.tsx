import { useRequestMore } from '@whombat/client/react';
import { useToast } from '../../components/Toast';
import { liveT } from '../../i18n/live';
import { useWebI18n } from '../../i18n/provider';
import styles from './QuickReplies.module.css';

export interface MoreDetailProps {
  burrow: string;
  /** The agent's short reply that offered more (`Message.more`). */
  messageId: string;
}

/**
 * “More detail” under an agent's short reply (docs/decisions/concise-replies.md): a quick reply's chip that asks
 * the agent for what it left out. It goes once someone asked; the agent's “is thinking” takes over.
 */
export function MoreDetail({ burrow, messageId }: MoreDetailProps) {
  const { t } = useWebI18n();
  const toast = useToast();
  const failed = () => toast.show(liveT('actionText.moreDetailFailed'));
  const ask = useRequestMore(burrow, {
    onSuccess: (result) => {
      if (result.status !== 'ok') failed();
    },
    onError: failed,
  });
  return (
    <div className={styles.replies}>
      <button
        type="button"
        className={styles.reply}
        disabled={ask.isPending}
        onClick={() => ask.mutate({ messageId })}
      >
        {t('common.moreDetail')}
      </button>
    </div>
  );
}
