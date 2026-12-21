/**
 * The pieces Settings' pages share (docs/decisions/settings-pages.md): a row that opens a detail page (a chevron, the
 * page's “Back to …” on the other side), a card of such rows, More options folded at the bottom of a page, and the
 * way a section's link goes to another page or to a place on this one.
 */
import { Link, useNavigate } from '@tanstack/react-router';
import { type SettingsPageId, settingsListWords } from '@whombat/client';
import { ChevronRight, type LucideIcon } from 'lucide-react';
import { type ReactNode, useCallback, useId, useLayoutEffect, useRef, useState } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { useLocaleWords } from '../../i18n/words';
import l from './SettingsLayout.module.css';
import styles from './SettingsScreen.module.css';
import tw from './ThisWhombat.module.css';

/** A row opening a page or a detail page: its name, one line, and a chevron. */
export function DetailRow({
  page,
  part,
  hash,
  title,
  line,
  href,
  icon,
}: {
  icon?: LucideIcon;
  page?: SettingsPageId;
  part?: string;
  hash?: string;
  title: string;
  line?: string;
  /** Somewhere outside Settings' pages (Usage keeps its own address). */
  href?: { search: Record<string, string> };
}) {
  return (
    <Link
      to="/settings"
      search={(href?.search ?? { tab: page, ...(part ? { part } : {}) }) as never}
      hash={hash}
      className={cx(styles.row, l.detailRow)}
      data-settings-detail={part ?? page}
    >
      {icon && <Icon icon={icon} size={20} className={l.leading} />}
      <span className={styles.rowMain}>
        <span className={styles.rowTitle}>{title}</span>
        {line ? <span className={styles.rowMeta}>{line}</span> : null}
      </span>
      <span className={l.detailChevron} aria-hidden="true">
        <Icon icon={ChevronRight} size={16} />
      </span>
    </Link>
  );
}

/** A card of rows that open detail pages, named for assistive technology by `label`. */
export function DetailCard({ label, children }: { label: string; children: ReactNode }) {
  return (
    <section className={styles.section} aria-label={label}>
      <div className={styles.card}>{children}</div>
    </section>
  );
}

/** Show a saved value until someone asks to change it. */
export function SettingChoice({
  icon,
  title,
  line,
  children,
  initiallyOpen = false,
}: {
  icon: LucideIcon;
  title: string;
  line?: string | undefined;
  children: ReactNode;
  initiallyOpen?: boolean;
}) {
  const [open, setOpen] = useState(initiallyOpen);
  const id = useId();
  return (
    <>
      <button
        type="button"
        className={cx(styles.row, l.choiceButton)}
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        aria-controls={open ? id : undefined}
      >
        <Icon icon={icon} size={20} className={l.leading} />
        <span className={styles.rowMain}>
          <span className={styles.rowTitle}>{title}</span>
          {line && <span className={styles.rowMeta}>{line}</span>}
        </span>
        <span className={l.moreCaret}>
          <Icon icon={ChevronRight} size={17} />
        </span>
      </button>
      {open && (
        <div id={id} className={l.choiceBody}>
          {children}
        </div>
      )}
    </>
  );
}

/** More options: the page's expert things, folded at its bottom until opened. */
export function MoreOptions({ children }: { children: ReactNode }) {
  const list = useLocaleWords(settingsListWords);
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <div className={l.more} data-settings-more="">
      <button
        type="button"
        className={l.moreToggle}
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen((was) => !was)}
      >
        <span className={l.moreCaret} aria-hidden="true">
          <Icon icon={ChevronRight} size={16} />
        </span>
        {list.more}
      </button>
      {open ? (
        <div id={id} className={l.moreBody}>
          {children}
        </div>
      ) : null}
    </div>
  );
}

/**
 * Goes to another page, at a place on it; on the same page it scrolls there (the address keeps the place, so a reload
 * lands there too).
 */
export function useGoToPage(current: SettingsPageId) {
  const navigate = useNavigate();
  return useCallback(
    (page: SettingsPageId, hash?: string) => {
      if (page === current && hash) document.getElementById(hash)?.scrollIntoView?.({ block: 'start' });
      void navigate({ to: '/settings', search: { tab: page } as never, hash, replace: page === current });
    },
    [navigate, current],
  );
}

/**
 * A page's sections, spaced like the panel. With `empty`, a page whose sections all have nothing to show says so —
 * after a moment, so sections still loading don't flash it.
 */
export function PartBody({ children, empty }: { children: ReactNode; empty?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [nothing, setNothing] = useState(false);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !empty) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const check = () => {
      clearTimeout(timer);
      if (el.childElementCount > 0) setNothing(false);
      else timer = setTimeout(() => setNothing(el.childElementCount === 0), 1_000);
    };
    check();
    const observer = new MutationObserver(check);
    observer.observe(el, { childList: true });
    return () => {
      observer.disconnect();
      clearTimeout(timer);
    };
  }, [empty]);
  return (
    <>
      <div ref={ref} className={tw.partBody}>
        {children}
      </div>
      {empty && nothing ? <p className={tw.nothing}>{empty}</p> : null}
    </>
  );
}
