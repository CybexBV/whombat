import { androidDownloadFor } from '@whombat/control-contracts';
import { Smartphone } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { Button, ButtonLink } from '../../components/Button';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { SectionLabel } from '../../components/SectionLabel';
import { Tag } from '../../components/Tag';
import type { DownloadLoader, OfferedDownload } from './androidDownload';
import { formatDownloadSize, MOBILE_TEXT } from './copy';
import { MOBILE_BETA_DOWNLOAD, MOBILE_HOME_IPHONE, mobileText } from './homeCopy';
import styles from './mobile.module.css';
import { type AppProduct, hasIphoneListing, homeWebEntry } from './product';
import { PUBLIC_MOBILE_PAGE, publicMobilePage } from './sources';

export type { DownloadLoader, OfferedDownload } from './androidDownload';

/**
 * The APK (a Beta one marked as such), none published (`null`), still asking, or the question failed; `elsewhere`: this
 * page can't ask control (a Whombat's own page), so it links to the public page that can.
 */
export type DownloadState = OfferedDownload | null | 'loading' | 'failed' | 'elsewhere';

export interface AndroidDownloadQuery {
  state: DownloadState;
  /** Asks again (after a failed check). */
  retry: () => void;
}

/**
 * The Android APK control hands out (CT-191), asked for once per mount and again on `retry`. No loader: nothing asked.
 * Only `app`'s own APK counts: an answer for the other app (an older control that doesn't know Home's answers
 * Whombat's) is none published, never offered in its place.
 */
export function useAndroidDownload(
  load: DownloadLoader | null,
  app: AppProduct = 'whombat',
): AndroidDownloadQuery {
  const [state, setState] = useState<DownloadState>('loading');
  const [round, setRound] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `round` asks again
  useEffect(() => {
    if (!load) return;
    let live = true;
    setState('loading');
    load().then(
      (d) =>
        live &&
        setState(typeof d === 'object' && d !== null && androidDownloadFor(app, d) === null ? null : d),
      () => live && setState('failed'),
    );
    return () => {
      live = false;
    };
  }, [load, app, round]);
  const retry = useCallback(() => setRound((r) => r + 1), []);
  return { state, retry };
}

/**
 * “Get the app” (AP-525): the APK while the app isn't in the stores (a plain link to control's file, served as an
 * attachment), its size and what Android asks the first time; then the iPhone app, in testing on TestFlight, with its
 * public link. A Beta APK (Home's, while Production has none) is named Beta on its row, its version and its button,
 * which is a quieter one: nothing downloads until someone chooses it. Give it `download` when the page needs the
 * answer too (the Mobile app page's steps), or `load` and it asks by itself. `app` names the app it offers: Home's card names Whombat Home and, with no iPhone
 * listing to join yet, tells an iPhone to use Home's web pages from its Home Screen instead.
 */
export function DownloadCard({
  load,
  download,
  className,
  app = 'whombat',
}: {
  load?: DownloadLoader;
  download?: AndroidDownloadQuery;
  className?: string;
  app?: AppProduct;
}) {
  const t = mobileText(app).download;
  const own = useAndroidDownload(download ? null : (load ?? null), app);
  const { state, retry } = download ?? own;
  const ready = typeof state === 'object' && state !== null;
  const beta = ready && state.beta === true;
  const b = MOBILE_BETA_DOWNLOAD;
  return (
    <section className={cx(styles.section, className)} aria-label={t.label}>
      <SectionLabel as="h2">{t.label}</SectionLabel>
      <div
        className={styles.card}
        data-testid="android-download"
        data-app={app}
        {...(beta && { 'data-channel': 'beta' })}
      >
        <div className={styles.downloadRow}>
          <span className={styles.appTile} aria-hidden="true">
            <Icon icon={Smartphone} size={22} />
          </span>
          <div className={styles.downloadText}>
            {beta ? (
              <span className={styles.downloadNameLine}>
                <span className={styles.downloadName}>{t.name}</span>
                <Tag variant="outline" tone="warn">
                  {b.tag}
                </Tag>
              </span>
            ) : (
              <span className={styles.downloadName}>{t.name}</span>
            )}
            <span className={ready ? styles.downloadMeta : styles.downloadNote} aria-live="polite">
              {state === 'loading'
                ? t.loading
                : state === 'failed'
                  ? t.failed
                  : state === 'elsewhere'
                    ? t.elsewhere
                    : state === null
                      ? t.none
                      : (beta ? b.meta : t.meta)(state.version, formatDownloadSize(state.size))}
            </span>
          </div>
          {ready ? (
            <ButtonLink
              variant={beta ? 'secondary' : 'primary'}
              size="xl"
              className={styles.downloadButton}
              href={state.url}
              download
              iconStart={<Icon name="download" size={16} />}
            >
              {beta ? b.button : t.button}
            </ButtonLink>
          ) : state === 'elsewhere' ? (
            <ButtonLink
              variant="primary"
              size="xl"
              className={styles.downloadButton}
              href={publicMobilePage(app)}
              target="_blank"
              rel="noopener noreferrer"
              iconStart={<Icon name="download" size={16} />}
            >
              {t.button}
            </ButtonLink>
          ) : state === 'failed' ? (
            <Button variant="secondary" size="lg" className={styles.downloadButton} onClick={retry}>
              {t.retry}
            </Button>
          ) : null}
        </div>
        {ready && (
          <p className={styles.downloadHint}>
            {beta && <span className={styles.downloadBeta}>{b.note} </span>}
            {t.hint}
          </p>
        )}
        {app === 'home' && <HomeIphoneRow elsewhere={state === 'elsewhere'} />}
        {hasIphoneListing(app) && (
          <div className={cx(styles.downloadRow, styles.downloadRowNext)} data-testid="iphone-download">
            <span className={styles.appTile} aria-hidden="true">
              <Icon icon={Smartphone} size={22} />
            </span>
            <div className={styles.downloadText}>
              <span className={styles.downloadName}>{t.iphoneName}</span>
              <span className={styles.downloadNote}>{t.iphoneMeta}</span>
            </div>
            <ButtonLink
              variant="secondary"
              size="lg"
              className={styles.downloadButton}
              href={MOBILE_TEXT.download.iphoneLink}
              target="_blank"
              rel="noopener noreferrer"
            >
              {t.iphoneJoin}
            </ButtonLink>
          </div>
        )}
      </div>
    </section>
  );
}

/**
 * Whombat Home on an iPhone, while it has no iPhone app to install: its web pages in Safari, added to the Home Screen.
 * The address is written out for someone reading this on a computer; the button opens it on the phone reading it.
 */
function HomeIphoneRow({ elsewhere }: { elsewhere: boolean }) {
  const t = MOBILE_HOME_IPHONE;
  const entry = homeWebEntry(window.location.origin, elsewhere ? PUBLIC_MOBILE_PAGE : null);
  return (
    <div className={cx(styles.downloadRow, styles.downloadRowNext)} data-testid="iphone-web">
      <span className={styles.appTile} aria-hidden="true">
        <Icon icon={Smartphone} size={22} />
      </span>
      <div className={styles.downloadText}>
        <span className={styles.downloadName}>{t.name}</span>
        <span className={styles.downloadNote}>{t.web(entry.address)}</span>
      </div>
      <ButtonLink
        variant="secondary"
        size="lg"
        className={styles.downloadButton}
        href={entry.href}
        {...(elsewhere && { target: '_blank', rel: 'noopener noreferrer' })}
      >
        {t.open}
      </ButtonLink>
    </div>
  );
}
