/**
 * Small pieces the Projects place's pages share (Whombat docs/decisions/projects-place.md): a project's letter tile,
 * a section head with its rule, the way rows, the assistant's face, and the sentence a press that didn't go through
 * shows.
 */
import { toneFor } from '@whombat/avatars';
import { lightWay, type ProjectWayItem } from '@whombat/client';
import { useTheAgent } from '@whombat/client/react';
import type { LightStage } from '@whombat/core';
import type { MessageVars } from '@whombat/core/i18n';
import { Fragment, type ReactNode, useMemo } from 'react';
import { cx } from '../../components/cx';
import { useWebI18n, type WebMessageKey, type WebTranslator } from '../../i18n/provider';
import { outcomeText, refusalText } from '../conversations/refusal';
import { PrincipalAvatar } from '../messaging/PrincipalAvatar';
import styles from './Place.module.css';

export interface PlaceWords extends WebTranslator {
  /** The assistant's name (“Dusty”). */
  assistant: string;
}

/**
 * The web catalog's words with the assistant's name filled in: the place's words name it (`{assistant}`) wherever
 * Dusty appears in the mockup.
 */
export function usePlaceWords(burrow: string): PlaceWords {
  const i18n = useWebI18n();
  const { words } = useTheAgent(burrow);
  const assistant = words.name;
  return useMemo(() => {
    const own = (vars?: MessageVars): MessageVars => ({ assistant, ...vars });
    return {
      ...i18n,
      assistant,
      t: (key: WebMessageKey, vars?: MessageVars) => i18n.t(key, own(vars)),
      tp: (key: WebMessageKey, count: number, vars?: MessageVars) => i18n.tp(key, count, own(vars)),
      tx: (key, slots, count) => i18n.tx(key, { assistant, ...slots }, count),
    };
  }, [i18n, assistant]);
}

/** A project's first letter on its own tone, as its card and its page head show it. */
export function ProjectTile({ name, size = 'md' }: { name: string; size?: 'md' | 'lg' }) {
  const letter = (name.trim()[0] ?? '?').toLocaleUpperCase();
  return (
    <span
      className={cx(styles.tile, size === 'lg' && styles.tileLarge)}
      style={{ background: toneFor(name.toLocaleLowerCase()) }}
      aria-hidden="true"
    >
      {letter}
    </span>
  );
}

/** A section's mono head with the rule after it (“NEEDS YOU · 2”). */
export function SectionHead({ id, children }: { id?: string; children: ReactNode }) {
  return (
    <h2 className={styles.sech} id={id}>
      <span>{children}</span>
      <span className={styles.rule} aria-hidden="true" />
    </h2>
  );
}

interface WayStop {
  key: string;
  word: string;
  state: 'done' | 'now' | 'next';
}

function WayStops({ stops, className }: { stops: WayStop[]; className?: string }) {
  const { t } = useWebI18n();
  return (
    <ol className={cx(styles.way, className)} aria-label={t('cp.way.label')}>
      {stops.map((s, i) => (
        <Fragment key={s.key}>
          {i > 0 ? (
            <li className={styles.waySep} aria-hidden="true">
              ›
            </li>
          ) : null}
          <li
            className={cx(s.state === 'done' && styles.wayDone, s.state === 'now' && styles.wayNow)}
            aria-label={t('cp.way.spoken', { word: s.word, state: t(`cp.way.${s.state}`) })}
          >
            {s.state === 'done' ? '✓ ' : null}
            {s.state === 'now' ? <span className={styles.wayDot} aria-hidden="true" /> : null}
            {s.word}
          </li>
        </Fragment>
      ))}
    </ol>
  );
}

/** The lighter way row (Building › Checks › Landing, and Beta only where it shows). */
export function LightWayRow({
  stage,
  beta,
  className,
}: {
  stage: LightStage | null;
  beta: boolean;
  className?: string;
}) {
  const { t } = useWebI18n();
  const stops = lightWay(stage, beta).map((s) => ({
    key: s.stage,
    word: t(`cp.way.${s.stage}`),
    state: s.state,
  }));
  return <WayStops stops={stops} className={className} />;
}

/** One of Dusty's projects on its way to done; before it has a phase, the line that it is making the plan. */
export function ProjectWayRow({
  items,
  planning,
}: {
  items: ProjectWayItem[] | null;
  planning: string | null;
}) {
  if (!items) return planning ? <div className={styles.way}>{planning}</div> : null;
  return <WayStops stops={items.map((i) => ({ key: i.key, word: i.word, state: i.state }))} />;
}

/** The assistant's face, as its chats show it. */
export function AssistantFace({ burrow, size }: { burrow: string; size: number }) {
  const { agent } = useTheAgent(burrow);
  return <PrincipalAvatar principal={agent} size={size} crop="head" />;
}

/**
 * What a press that didn't go through shows: the Whombat's own sentence (a key it needs, an approval it asked for, a
 * thread that no longer waits), else the words given.
 */
export function pressFailed(err: unknown, fallback: string): string {
  return heldText(err) ?? refusalText(err, fallback);
}

/**
 * The words for a write the Whombat held back rather than refused: its own sentence when it is blocked, the approval
 * it asked for when it waits; null for any other failure.
 */
export function heldText(err: unknown): string | null {
  const outcome = (err as { outcome?: unknown } | null)?.outcome;
  if (!outcome || typeof outcome !== 'object' || !('status' in outcome)) return null;
  const held = outcome as Parameters<typeof outcomeText>[0];
  if (held.status === 'blocked' && held.message.trim()) return held.message;
  return outcomeText(held);
}

/** A link that opens outside the app (T3 Code, GitHub) in a new tab. */
export function OutLink({
  href,
  className,
  children,
  label,
}: {
  href: string;
  className?: string;
  children: ReactNode;
  label?: string;
}) {
  return (
    <a href={href} target="_blank" rel="noreferrer" className={className} aria-label={label}>
      {children}
    </a>
  );
}
