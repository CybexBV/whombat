import * as Dialog from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import { type ReactNode, useRef } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { useWebI18n } from '../../i18n/provider';
import styles from './Drawer.module.css';

export interface DrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The drawer's heading, which also names the dialog. */
  title: string;
  /** The line under the heading. */
  sub?: ReactNode;
  /** Between the head and the scrolling body (the prompt search). */
  top?: ReactNode;
  /** The row at the bottom (“Saved as you go.” and Done; Cancel and Start). */
  footer?: ReactNode;
  children: ReactNode;
  className?: string;
}

/**
 * A drawer from the right, 600px wide over a dimmed page (the Projects place's Start something and Project settings):
 * Esc, the scrim and × close it, and focus goes back to what opened it.
 */
export function Drawer({ open, onOpenChange, title, sub, top, footer, children, className }: DrawerProps) {
  const { t } = useWebI18n();
  const returnFocus = useRef<HTMLElement | null>(null);
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className={styles.scrim} />
        <Dialog.Content
          className={cx(styles.drawer, className)}
          aria-describedby={undefined}
          onOpenAutoFocus={(event) => {
            // The drawer itself takes focus, so no ring shows until the person tabs in.
            event.preventDefault();
            returnFocus.current =
              document.activeElement instanceof HTMLElement ? document.activeElement : null;
            (event.currentTarget as HTMLElement | null)?.focus();
          }}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            if (returnFocus.current?.isConnected) returnFocus.current.focus();
            returnFocus.current = null;
          }}
        >
          <div className={styles.head}>
            <div className={styles.headText}>
              <Dialog.Title className={styles.title}>{title}</Dialog.Title>
              {sub ? <div className={styles.sub}>{sub}</div> : null}
            </div>
            <Dialog.Close className={styles.close} aria-label={t('cp.close')}>
              <Icon icon={X} size={16} />
            </Dialog.Close>
          </div>
          {top}
          <div className={styles.body}>{children}</div>
          {footer ? <div className={styles.foot}>{footer}</div> : null}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** The footer's line on the left (“It shows up under At work.”). */
export function DrawerNote({ children }: { children: ReactNode }) {
  return <span className={styles.note}>{children}</span>;
}
