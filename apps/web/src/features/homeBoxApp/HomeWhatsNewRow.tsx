/**
 * What's new in Whombat Home, in a home's Settings on the web: a row of the Home box's card that everyone with the
 * home sees, as This Whombat's Help and about has Whombat's. Read opens Home's own lines and the shared ones in a
 * window over the page; closing it leaves the person where they were and gives the focus back to Read.
 */
import { whatsNewAppText } from '@whombat/client/managed';
import { lazy, Suspense, useMemo, useState } from 'react';
import { cx } from '../../components/cx';
import { useWebI18n } from '../../i18n/provider';
import hb from '../homeBox/HomeBox.module.css';

// The changelog is large: it loads when Read is pressed, not with Settings.
const WhatsNewDialog = lazy(() =>
  import('../whatsNew/WhatsNewDialog').then((m) => ({ default: m.WhatsNewDialog })),
);

export function HomeWhatsNewRow() {
  const { tag } = useWebI18n();
  const words = useMemo(() => whatsNewAppText('home', tag), [tag]);
  const [open, setOpen] = useState(false);
  // Kept once opened, so closing plays out and the window gives the focus back to Read.
  const [opened, setOpened] = useState(false);
  return (
    <div className={cx(hb.row, hb.rowWithAction)} data-home-box-row="whats-new">
      <dt className={hb.rowLabel}>{words.link}</dt>
      <dd className={hb.rowText}>{words.linkMeta}</dd>
      <div className={hb.rowActions}>
        <button
          type="button"
          className={hb.rowAction}
          aria-label={words.readLabel}
          aria-haspopup="dialog"
          data-home-whats-new=""
          onClick={() => {
            setOpened(true);
            setOpen(true);
          }}
        >
          {words.open}
        </button>
      </div>
      {opened ? (
        <Suspense fallback={null}>
          <WhatsNewDialog open={open} onOpenChange={setOpen} app="home" />
        </Suspense>
      ) : null}
    </div>
  );
}
