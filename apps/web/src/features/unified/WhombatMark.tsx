import { WhombatAvatar } from '@whombat/avatars/react';
import { WhombatLogo } from '@whombat/brand/logo';
import {
  unifiedWords,
  type WhombatHealthTone,
  type WhombatPoolSnapshot,
  whombatLetter,
} from '@whombat/client/unified';
import { type AgentLook, agentLookCharacter, type BurrowAccent, DEFAULT_AGENT_LOOK } from '@whombat/core';
import { Layers } from 'lucide-react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { useWebI18n } from '../../i18n/provider';
import styles from './unified.module.css';
import { accentClassName } from './WhombatPill';

/** The chip behind the agent's picture (mirrors `@whombat/client`'s `agentLookBackground`). */
function agentLookBackground(look?: AgentLook | null): string {
  return `color-mix(in srgb, ${agentLookCharacter(look ?? DEFAULT_AGENT_LOOK).accent} 14%, transparent)`;
}

/** A Whombat's agent as its mark's badge shows it. */
export interface MarkAgent {
  name: string;
  look: AgentLook;
}

/** The agent a Whombat's snapshot names, for its mark's badge; null until its name is known. */
export function markAgentOf(
  box: Pick<WhombatPoolSnapshot, 'assistantName' | 'assistantLook'> | null | undefined,
): MarkAgent | null {
  const name = box?.assistantName?.trim();
  return name ? { name, look: box?.assistantLook ?? DEFAULT_AGENT_LOOK } : null;
}

/**
 * A row's spoken label with its agent's name after the Whombat's (“Home, Penny, Online”): the mark is hidden from
 * screen readers, so the badge's name is said here.
 */
export function labelWithAgent(label: string, whombat: string, agent: MarkAgent | null): string {
  if (!agent) return label;
  return label.startsWith(whombat)
    ? `${whombat}, ${agent.name}${label.slice(whombat.length)}`
    : `${label}, ${agent.name}`;
}

/**
 * A Whombat's mark (unified-app.md): the first letter of its name on its own colour, as the phone's switcher draws it,
 * with its state at the corner (green while healthy, amber when something needs attention, red on a problem, grey offline).
 * With its agent known, the agent's small head sits at the lower right (agent-looks.md), so someone with several
 * Whombats sees whose each one is; the state moves to the upper right then.
 */
export function WhombatMark({
  name,
  accent,
  online,
  health,
  small = false,
  large = false,
  all = false,
  home = false,
  agent = null,
}: {
  name: string;
  accent?: BurrowAccent | null;
  /** Its state dot; absent: none. */
  online?: boolean;
  /** Health tone from `home.overview.things` while online; absent or `'ok'` draws green. */
  health?: WhombatHealthTone | null;
  small?: boolean;
  /** The size of a row on Manage your Whombats (44 px). */
  large?: boolean;
  all?: boolean;
  /** A shared Home box: a house on Home's wood tone instead of the letter. */
  home?: boolean;
  /** Its agent, drawn as a badge; absent or null: none. */
  agent?: MarkAgent | null;
}) {
  const badge = all ? null : agent;
  const badgeSize = small ? 16 : large ? 20 : 18;
  const dotClass = !online
    ? styles.markOff
    : health === 'bad'
      ? styles.markBad
      : health === 'warn'
        ? styles.markWarn
        : styles.markOn;
  return (
    <span
      className={cx(
        styles.mark,
        small && styles.markSmall,
        large && styles.markLarge,
        all ? styles.markAll : home ? styles.markHome : accentClassName(accent ?? null),
        badge && styles.markWithAgent,
      )}
      aria-hidden="true"
    >
      {all ? (
        <Icon icon={Layers} size={small ? 13 : large ? 20 : 16} />
      ) : home ? (
        <WhombatLogo product="home" height={small ? 11 : large ? 22 : 15} />
      ) : (
        whombatLetter(name)
      )}
      {online !== undefined && !all ? (
        <span
          className={cx(styles.markState, dotClass)}
          data-health={online ? (health ?? 'ok') : 'offline'}
        />
      ) : null}
      {badge ? (
        <span
          className={styles.markAgent}
          style={{
            width: badgeSize,
            height: badgeSize,
            // The look's tint over the surface, so the letter under it doesn't show through.
            backgroundImage: `linear-gradient(${agentLookBackground(badge.look)}, ${agentLookBackground(badge.look)})`,
          }}
          data-mark-agent={badge.name}
        >
          <WhombatAvatar look={badge.look} size={badgeSize} decorative />
        </span>
      ) : null}
    </span>
  );
}

/**
 * The Whombat a row belongs to in All Whombats: its name, quiet, after a dot in its colour (where a thread's repository
 * name sits). Read as part of the row's own words. With its agent (a thread's head): “Penny on Finance”, after the
 * agent's small head ringed in the Whombat's colour.
 */
export function WhombatTag({
  name,
  accent,
  agent = null,
  className,
}: {
  name: string;
  accent?: BurrowAccent | null;
  agent?: MarkAgent | null;
  className?: string;
}) {
  const { tag: uiLocale } = useWebI18n();
  return (
    <span className={cx(styles.tag, accentClassName(accent ?? null), className)} data-whombat-tag="">
      {agent ? (
        <span
          className={styles.tagAgent}
          style={{
            backgroundImage: `linear-gradient(${agentLookBackground(agent.look)}, ${agentLookBackground(agent.look)})`,
          }}
          aria-hidden="true"
        >
          <WhombatAvatar look={agent.look} size={TAG_AGENT_SIZE} decorative />
        </span>
      ) : (
        <span className={styles.tagDot} aria-hidden="true" />
      )}
      {agent ? unifiedWords(uiLocale).switcher.agentOn(agent.name, name) : name}
    </span>
  );
}

/** The agent's head in a tag: the small head, as tall as the tag's words. */
const TAG_AGENT_SIZE = 16;
