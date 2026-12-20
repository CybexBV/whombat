import { startedChatPath } from '@whombat/client';
import { useConnectionChat, useTheAgent } from '@whombat/client/react';
import { MessageSquareText } from 'lucide-react';
import { useNavigateHref } from '../../app/routing/navigation';
import { Button } from '../../components/Button';
import { Icon } from '../../components/Icon';
import { useWebI18n } from '../../i18n/provider';
import c from './Connectors.module.css';

export function AskConnection({ burrow, fromVault = false }: { burrow: string; fromVault?: boolean }) {
  const { tag } = useWebI18n();
  const { agent } = useTheAgent(burrow);
  const navigate = useNavigateHref();
  const chat = useConnectionChat(
    burrow,
    agent?.name,
    tag,
    (started) => navigate(startedChatPath(started)),
    fromVault,
  );
  return (
    <div className={c.askConnection}>
      {!fromVault && (
        <div className={c.main}>
          <span className={c.name}>{chat.title}</span>
          <span className={c.meta}>{chat.hint}</span>
        </div>
      )}
      <Button iconStart={<Icon icon={MessageSquareText} size={16} />} disabled={chat.busy} onClick={chat.ask}>
        {chat.label}
      </Button>
      {chat.error && (
        <p role="alert" className={c.error}>
          {chat.error}
        </p>
      )}
    </div>
  );
}
