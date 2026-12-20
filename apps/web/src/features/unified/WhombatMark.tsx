import { WhombatLogo } from '@whombat/brand/logo';
import {
  unifiedWords,
  type WhombatHealthTone,
  type WhombatIcon,
  type WhombatIdentityChoice,
  type WhombatPoolSnapshot,
  whombatIdentity,
} from '@whombat/client/unified';
import { type AgentLook, type BurrowAccent, DEFAULT_AGENT_LOOK } from '@whombat/core';
import {
  Banknote,
  Briefcase,
  Camera,
  Code2,
  Globe,
  Headset,
  House,
  Layers,
  type LucideIcon,
  Music,
  Server,
  Star,
  Zap,
} from 'lucide-react';
import { useContext, useSyncExternalStore } from 'react';
import { useManaged } from '../../app/appServicesContext';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { useWebI18n } from '../../i18n/provider';
import { AllWhombatsContext } from './allContext';
import styles from './unified.module.css';
import { accentClassName } from './WhombatPill';
import { WhombatNames, whombatIdentities } from './whombatIdentity';

/** The assistant named in a row or a conversation, independent of the Whombat's icon. */
export interface MarkAgent {
  name: string;
  look: AgentLook;
}

export function markAgentOf(
  box: Pick<WhombatPoolSnapshot, 'assistantName' | 'assistantLook'> | null | undefined,
): MarkAgent | null {
  const name = box?.assistantName?.trim();
  return name ? { name, look: box?.assistantLook ?? DEFAULT_AGENT_LOOK } : null;
}

/** Keep the name of the assistant available to screen readers alongside the Whombat and its status. */
export function labelWithAgent(label: string, whombat: string, agent: MarkAgent | null): string {
  if (!agent) return label;
  return label.startsWith(whombat)
    ? `${whombat}, ${agent.name}${label.slice(whombat.length)}`
    : `${label}, ${agent.name}`;
}

export const WHOMBAT_GLYPHS = {
  house: House,
  briefcase: Briefcase,
  server: Server,
  code: Code2,
  headset: Headset,
  banknote: Banknote,
  star: Star,
  globe: Globe,
  music: Music,
  camera: Camera,
  zap: Zap,
} satisfies Record<Exclude<WhombatIcon, 'letter'>, LucideIcon>;

/** Rows inside All Whombats can belong to a different box than the one providing the page. */
export function useWhombatIdentity(device?: string, peerId?: string | null) {
  const managed = useManaged();
  const all = useContext(AllWhombatsContext);
  const names = useContext(WhombatNames);
  const peer =
    peerId ||
    (device &&
      ((managed?.applianceId === device && managed.appliancePeerId) ||
        (all?.unified ?? managed?.unified)?.snapshots().find((b) => b.device === device)?.appliance?.peerId ||
        managed?.whombats?.known(device)?.peerId ||
        names.get(device)?.peerId ||
        device));
  const read = () => whombatIdentities.get(peer);
  return useSyncExternalStore(whombatIdentities.subscribe, read, read);
}

interface MarkProps {
  name: string;
  device?: string | undefined;
  peerId?: string | null | undefined;
  accent?: BurrowAccent | null | undefined;
  /** A draft in the picker. */
  choice?: WhombatIdentityChoice;
  online?: boolean | undefined;
  health?: WhombatHealthTone | null;
  /** 22 px in a group, 44 px on Manage, 16 px in a line of text, otherwise 30 px. */
  small?: boolean;
  large?: boolean;
  inline?: boolean;
  all?: boolean;
  home?: boolean;
  agent?: MarkAgent | null;
}

/** A Whombat's mark beside its name. Home and All Whombats keep their own symbols. */
export function WhombatMark(props: MarkProps) {
  if (props.home || props.all || props.choice) return <Tile {...props} />;
  return <SavedMark {...props} />;
}

function SavedMark(props: MarkProps) {
  const choice = useWhombatIdentity(props.device, props.peerId);
  const display = useContext(WhombatNames).get(props.device ?? '');
  const name = display?.label === props.name ? display.name : props.name;
  return <Tile {...props} name={name} choice={choice} />;
}

function Tile({ name, accent, choice, online, health, small, large, inline, all, home }: MarkProps) {
  const mark = whombatIdentity(name, accent, choice);
  const size = inline ? 11 : small ? 13 : large ? 22 : 16;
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
        inline && styles.markInline,
        all ? styles.markAll : home ? styles.markHome : accentClassName(mark.accent),
      )}
      data-whombat-icon={home || all ? undefined : mark.icon}
      data-whombat-accent={home || all ? undefined : mark.accent}
      aria-hidden="true"
    >
      {all ? (
        <Icon icon={Layers} size={size} />
      ) : home ? (
        <WhombatLogo product="home" height={small ? 11 : large ? 22 : 15} />
      ) : mark.icon === 'letter' ? (
        mark.letter
      ) : (
        <Icon icon={WHOMBAT_GLYPHS[mark.icon]} size={size} />
      )}
      {online !== undefined && !all ? (
        <span
          className={cx(styles.markState, dotClass)}
          data-health={online ? (health ?? 'ok') : 'offline'}
        />
      ) : null}
    </span>
  );
}

/** The Whombat a row belongs to. An assistant can be named without replacing the appliance icon. */
export function WhombatTag({
  name,
  device,
  peerId,
  accent,
  agent = null,
  className,
}: Pick<MarkProps, 'name' | 'device' | 'peerId' | 'accent' | 'agent'> & { className?: string }) {
  const { tag: uiLocale } = useWebI18n();
  const display = useContext(WhombatNames).get(device ?? '');
  const fingerprint = display?.label === name ? display.fingerprint : undefined;
  return (
    <span
      className={cx(styles.tag, className)}
      data-whombat-tag=""
      title={fingerprint && `${name} (${fingerprint})`}
    >
      <WhombatMark name={name} device={device} peerId={peerId} accent={accent} inline />
      <span className={styles.tagName}>
        {agent ? unifiedWords(uiLocale).switcher.agentOn(agent.name, name) : name}
      </span>
    </span>
  );
}
