/**
 * Two of the person's Whombats have an agent of the same name (Whombat docs/decisions/agent-looks.md): one calm notice
 * at the top of the Whombat's Inbox, for its owner, until the name changes or they keep it (“Keep both”, remembered in
 * this browser with the Whombat). Only the app knows the person's other Whombats, so only it can tell.
 */
import { WhombatAvatar } from '@whombat/avatars/react';
import { agentNameClash } from '@whombat/client';
import { tClient } from '@whombat/client/i18n';
import { useTheAgent } from '@whombat/client/react';
import { useNavigateHref } from '../../app/routing/navigation';
import { Button } from '../../components/Button';
import { useWebI18n } from '../../i18n/provider';
import { useKnownAgents } from './look';
import styles from './NameClashNotice.module.css';

/** Settings → the agent, where its name and look are. */
export const AGENT_NAME_SETTINGS_HREF = '/settings?tab=assistant';

export function NameClashNotice({ burrow }: { burrow: string }) {
  const { tag } = useWebI18n();
  const navigateHref = useNavigateHref();
  const { agent } = useTheAgent(burrow);
  const { device, boxes, keepName } = useKnownAgents();
  if (!device || !agent) return null;
  // The name as this Whombat says it now; what the browser kept is for the others (and for “Keep both”).
  const here = boxes.find((b) => b.device === device);
  const name = agent.name.trim();
  const other = agentNameClash(
    {
      device,
      name: here?.name ?? null,
      assistantName: name,
      keptAgentName: here?.keptAgentName ?? null,
    },
    boxes,
  );
  if (!other?.name) return null;
  const title = tClient(tag, 'agent.clash.title', { name });
  return (
    <section className={styles.notice} aria-label={title} data-agent-name-clash="">
      <WhombatAvatar size={40} crop="head" decorative className={styles.face} />
      <div className={styles.words}>
        <h2 className={styles.title}>{title}</h2>
        <p className={styles.body}>{tClient(tag, 'agent.clash.body', { other: other.name, name })}</p>
        <div className={styles.actions}>
          <Button variant="secondary" size="sm" onClick={() => navigateHref(AGENT_NAME_SETTINGS_HREF)}>
            {tClient(tag, 'agent.clash.pick')}
          </Button>
          <Button variant="ghost" size="sm" onClick={() => keepName(name)}>
            {tClient(tag, 'agent.clash.keep')}
          </Button>
        </div>
      </div>
    </section>
  );
}
