/**
 * Pure app shell layout and mobile Places drawer frame, kept free of `@whombat/client/react`
 * and Work-only i18n barrels so both Whombat Work (`ShellLayout`) and Whombat Home (`HomeBoxShell`)
 * share the exact layout and drawer behavior without cross-product imports.
 */
import { X } from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useId, useRef, useState } from 'react';
import { IconButton } from '../../components/Button';
import { Icon } from '../../components/Icon';
import { liveT } from '../../i18n/live';
import { useReadingPosition } from '../routing/readingPosition';
import styles from './ShellLayout.module.css';

export interface ShellFrameProps {
  sidebar: ReactNode;
  /** The screen (route outlet). */
  children: ReactNode;
  /** Right pane (thread 400 / agent profile 380), inline ≥ 1240px and overlaid below. */
  pane?: ReactNode;
  /** Route-driven modals (they portal to <body>). */
  modals?: ReactNode;
  /** A burrow-wide notice above the screen (agents can't reply yet). */
  notice?: ReactNode;
  /** Thread focus mode: the pane takes the main column's place while keeping the screen mounted. */
  paneFocus?: boolean;
  /** Chat's or Feedback's thread beside its list on a wide screen. */
  paneBeside?: boolean;
  /** The current address: a new one closes the Places drawer (below 1024 px). */
  navKey?: string;
  /** On the right of the narrow screen's top bar. */
  barEnd?: ReactNode;
  /** Optional status overlay rendered at the end of the frame (e.g. Work's realtime indicator). */
  footer?: ReactNode;
}

export function ShellFrame({
  sidebar,
  children,
  pane,
  modals,
  notice,
  paneFocus = false,
  paneBeside = false,
  navKey,
  barEnd,
  footer,
}: ShellFrameProps) {
  useReadingPosition(navKey);
  const drawer = useSidebarDrawer(navKey);
  const placesLabel = liveT('places.places');
  const closeLabel = liveT('places.close');
  return (
    <div className={styles.frame}>
      {/* Under the drawer: a tap on it closes the drawer. */}
      {drawer.open && <div className={styles.scrim} aria-hidden="true" onClick={drawer.close} />}
      <div
        id={drawer.id}
        ref={drawer.ref}
        className={styles.sidebarSlot}
        data-open={drawer.open || undefined}
        {...(drawer.open
          ? { role: 'dialog', 'aria-modal': true, 'aria-labelledby': `${drawer.id}-title` }
          : {})}
      >
        {/* First in the drawer, so Close takes the focus when it opens; drawn only below 1024 px. */}
        <div className={styles.drawerHead}>
          <h2 id={`${drawer.id}-title`} className={styles.drawerHeading}>
            {placesLabel}
          </h2>
          <IconButton label={closeLabel} className={styles.drawerClose} onClick={drawer.close}>
            <Icon icon={X} size={20} />
          </IconButton>
        </div>
        {sidebar}
      </div>
      <main
        className={styles.main}
        onScrollCapture={({ target }) => {
          if (target instanceof HTMLElement && !target.matches('input, textarea, [data-reading-list]'))
            target.dataset.readingList = '';
        }}
        hidden={paneFocus}
        data-beside={paneBeside || undefined}
        inert={drawer.open || undefined}
      >
        <div className={styles.drawerBar}>
          <button
            ref={drawer.buttonRef}
            type="button"
            aria-haspopup="dialog"
            aria-expanded={drawer.open}
            aria-controls={drawer.id}
            className={styles.drawerButton}
            onClick={drawer.toggle}
          >
            <Icon name="menu" size={20} />
            <span>{placesLabel}</span>
          </button>
          {barEnd ? <div className={styles.drawerBarEnd}>{barEnd}</div> : null}
        </div>
        {notice}
        {children}
      </main>
      <div className={styles.paneSlot} inert={drawer.open || undefined}>
        {pane}
      </div>
      {modals}
      {footer}
    </div>
  );
}

/**
 * Below this the sidebar is a drawer (WE-15; ShellLayout.module.css's media query says the same). Not a token: a new
 * token would ship in the Feedback widget's loader too, which has no byte to spare.
 */
export const DRAWER_MEDIA = '(max-width: 1023.98px)';

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** The sidebar drawer's state and wiring below the drawer breakpoint (WE-15). */
function useSidebarDrawer(navKey: string | undefined) {
  const id = useId();
  const ref = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  const toggle = useCallback(() => setOpen((o) => !o), []);
  // A new page closes it (a sidebar link, a shortcut, the back button).
  // biome-ignore lint/correctness/useExhaustiveDependencies: closes on every new address
  useEffect(() => setOpen(false), [navKey]);
  // Wide again: no drawer, nothing inert.
  useEffect(() => {
    if (!open || typeof window.matchMedia !== 'function') return;
    const narrow = window.matchMedia(DRAWER_MEDIA);
    const onChange = () => {
      if (!narrow.matches) setOpen(false);
    };
    narrow.addEventListener('change', onChange);
    return () => narrow.removeEventListener('change', onChange);
  }, [open]);
  // Open: focus goes into the drawer; closed again: back to the menu button, if focus was in the drawer.
  useEffect(() => {
    const slot = ref.current;
    if (!open || !slot) return;
    // Once it shows: a hidden drawer can't take focus, and under reduced motion its contents become visible a few
    // frames later (the global 0.01 ms transitions), so try each frame for a moment.
    let frame = 0;
    let tries = 0;
    const focusFirst = () => {
      const first = slot.querySelector<HTMLElement>(FOCUSABLE);
      first?.focus();
      if (first && document.activeElement !== first && ++tries < 20)
        frame = requestAnimationFrame(focusFirst);
    };
    frame = requestAnimationFrame(focusFirst);
    return () => {
      cancelAnimationFrame(frame);
      const active = document.activeElement;
      if (!active || active === document.body || slot.contains(active)) buttonRef.current?.focus();
    };
  }, [open]);
  // While open: Esc closes it (before the shell's Esc, modal → pane → search, which skips handled events), Tab stays
  // inside, and a link in it closes it as it navigates (the address may not change: the page you're on).
  useEffect(() => {
    const slot = ref.current;
    if (!open || !slot) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setOpen(false);
        return;
      }
      if (event.key !== 'Tab') return;
      const items = [...slot.querySelectorAll<HTMLElement>(FOCUSABLE)];
      const first = items[0];
      const last = items[items.length - 1];
      if (!first || !last) return;
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    const onClick = (event: MouseEvent) => {
      if (event.target instanceof Element && event.target.closest('a[href]')) setOpen(false);
    };
    slot.addEventListener('keydown', onKeyDown);
    slot.addEventListener('click', onClick);
    return () => {
      slot.removeEventListener('keydown', onKeyDown);
      slot.removeEventListener('click', onClick);
    };
  }, [open]);
  return { id, ref, buttonRef, open, close, toggle };
}
