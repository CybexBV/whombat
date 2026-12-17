/**
 * Small pieces the Pixel tools share: a tool's head, a grid of facts, a state badge, a progress bar, a line of words
 * after something went wrong or right, and the hook that turns an engine's error into its words.
 */
import { CircleAlert, CircleCheck, Info, Lock, TriangleAlert } from 'lucide-react';
import type { ReactNode } from 'react';
import { cx, variantClass } from '../../../components/cx';
import { Icon } from '../../../components/Icon';
import { useWebI18n } from '../../../i18n/provider';
import styles from './Pixel.module.css';
import { errorKey, wasCancelled } from './words';

export type Tone = 'ok' | 'warn' | 'bad' | 'mut';

const TONE_CLASS: Record<Tone, string | undefined> = {
  ok: styles.toneOk,
  warn: styles.toneWarn,
  bad: styles.toneBad,
  mut: styles.toneMut,
};

/** A tool's head: its name, a muted line, and its buttons on the right. */
export function ToolHead({
  id,
  title,
  meta,
  children,
}: {
  id: string;
  title: string;
  meta?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <header className={styles.toolHead}>
      <div className={styles.toolHeadText}>
        <h3 id={id}>{title}</h3>
        {meta ? <p>{meta}</p> : null}
      </div>
      {children ? <div className={styles.toolHeadActs}>{children}</div> : null}
    </header>
  );
}

/** “Only on this screen”: what the tool shows stays in this browser's memory. */
export function PrivateTag() {
  const { t } = useWebI18n();
  return (
    <span className={styles.private} title={t('px.private.hint')}>
      <Icon icon={Lock} size={12} />
      {t('px.private.tag')}
    </span>
  );
}

export function Badge({ tone, children }: { tone: Tone; children: ReactNode }) {
  return <span className={cx(styles.badge, TONE_CLASS[tone])}>{children}</span>;
}

/** Facts as label over value, two or three to a row; a value of null reads “Unknown”. */
export function Facts({
  items,
  label,
}: {
  items: readonly { key: string; label: string; value: ReactNode | null; tone?: Tone }[];
  label?: string;
}) {
  const { t } = useWebI18n();
  return (
    <dl className={styles.facts} aria-label={label}>
      {items.map((f) => (
        <div key={f.key} className={styles.fact}>
          <dt>{f.label}</dt>
          <dd className={f.tone ? TONE_CLASS[f.tone] : undefined}>
            {f.value ?? <span className={styles.unknown}>{t('px.unknown')}</span>}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** A bar for bytes moved; `label` names it for screen readers. */
export function Progress({ done, total, label }: { done: number; total: number; label: string }) {
  const pct = total > 0 ? Math.max(0, Math.min(100, Math.round((done / total) * 100))) : 0;
  return (
    <div
      className={styles.progress}
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={pct}
    >
      <span style={{ width: `${pct}%` }} />
    </div>
  );
}

const NOTE_ICONS = { ok: CircleCheck, warn: TriangleAlert, bad: CircleAlert, info: Info } as const;

/** A line after a step: how it went, in its tone. */
export function Note({
  tone,
  children,
  action,
}: {
  tone: 'ok' | 'warn' | 'bad' | 'info';
  children: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div
      className={cx(styles.note, variantClass(styles, 'note', tone))}
      role={tone === 'bad' ? 'alert' : 'status'}
    >
      <Icon icon={NOTE_ICONS[tone]} size={16} className={styles.noteIcon} />
      <div className={styles.noteText}>{children}</div>
      {action ? <div className={styles.noteAct}>{action}</div> : null}
    </div>
  );
}

/** A tool's error as a line; a Stop or Cancel says nothing. */
export function ErrorNote({ error, action }: { error: unknown; action?: ReactNode }) {
  const { t } = useWebI18n();
  if (!error || wasCancelled(error)) return null;
  return (
    <Note tone="bad" action={action}>
      {t(errorKey(error))}
    </Note>
  );
}

/** A spinner with its words, for a step that is under way. */
export function Working({ children }: { children: ReactNode }) {
  return (
    <p className={styles.working} role="status">
      <span className={styles.spinner} aria-hidden="true" />
      {children}
    </p>
  );
}
