/**
 * Link Backup on the account page (Whombat docs/decisions/link-per-account.md): one card under the Link plan, with the
 * state, the space the account's copies use and each Whombat's share (a gone Whombat's with the day its copies are
 * deleted), and turning it on (with the Subscription Terms ticked) or off for every Whombat of the account. Without a
 * running Link there is no *Turn on*, only the line that it comes with Whombat Link. Nothing while it loads, when
 * control doesn't know Link Backup (an older one answers 404) or doesn't offer it. A box's own Settings → Backups turns
 * it on the same way.
 */
import {
  type LinkBackupAccount,
  type LinkBackupSetBody,
  linkAccountErrorText,
  linkBackupText,
  linkBackupView,
  SUBSCRIPTION_TERMS_VERSION,
} from '@whombat/client/managed';
import { useEffect, useState } from 'react';
import { Button } from '../components/Button';
import { StatusDot } from '../components/StatusDot';
import { currentLocale } from '../i18n/provider';
import styles from './managed.module.css';
import { ErrorLine, TermsCheck } from './screens';

export function LinkBackupCard({
  load,
  set,
  linkRuns,
  product,
}: {
  load?: (() => Promise<LinkBackupAccount>) | undefined;
  set?: ((body: LinkBackupSetBody) => Promise<LinkBackupAccount>) | undefined;
  /** The account's Link runs (`linkBackupLinkRuns`): only then can Link Backup be turned on. */
  linkRuns: boolean;
  /** The account page opened from Whombat Home: the same setting, in Home's words. */
  product?: 'home';
}) {
  const [backup, setBackup] = useState<LinkBackupAccount | null>(null);
  const [step, setStep] = useState<'on' | 'off' | null>(null);
  const [agreed, setAgreed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    // An older control has no Link Backup: the card stays away.
    load?.().then(
      (b) => live && setBackup(b),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [load]);
  const view = backup
    ? linkBackupView(backup, { locale: currentLocale(), linkRuns, ...(product && { app: product }) })
    : null;
  if (!view || !set) return null;
  const T = linkBackupText(currentLocale(), product);
  const change = async (on: boolean) => {
    setBusy(true);
    setError(null);
    try {
      setBackup(await set(on ? { on, terms: { version: SUBSCRIPTION_TERMS_VERSION } } : { on }));
      setStep(null);
      setAgreed(false);
    } catch (e) {
      setError(linkAccountErrorText(e, currentLocale()));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <ul className={styles.card} aria-label={view.title} data-testid="link-backup">
        <li className={`${styles.row} ${styles.rowWrap}`}>
          <div className={styles.rowMain}>
            <span className={styles.rowTitle}>{view.title}</span>
            <span className={`${styles.rowMeta} ${styles.rowMetaDot}`}>
              <StatusDot tone={view.tone} size={8} label={null} /> {view.line}
            </span>
            {view.note ? (
              <span className={styles.rowMeta} data-row="link-backup-needs-link">
                {view.note}
              </span>
            ) : null}
          </div>
          {step === null && view.action !== null && (
            <Button
              variant={view.action === 'on' ? 'primary' : 'secondary'}
              size="sm"
              onClick={() => setStep(view.action)}
            >
              {view.action === 'on' ? T.turnOn : T.turnOff}
            </Button>
          )}
        </li>
        {view.spaces.map((line) => (
          <li key={line} className={styles.row}>
            <span className={styles.rowMeta}>{line}</span>
          </li>
        ))}
        {step && (
          <li className={`${styles.row} ${styles.rowWrap}`} data-row={`link-backup-${step}`}>
            <div className={styles.rowMain}>
              <span className={styles.rowMeta}>{step === 'on' ? T.lead : T.offLead}</span>
              {step === 'on' && (
                <TermsCheck
                  checked={agreed}
                  onChange={setAgreed}
                  agree={T.termsAgree}
                  link={T.termsLink}
                  href="/legal/subscription-terms"
                />
              )}
            </div>
            <div className={styles.actions}>
              <Button variant="secondary" size="sm" disabled={busy} onClick={() => setStep(null)}>
                {T.cancel}
              </Button>
              <Button
                variant="primary"
                size="sm"
                disabled={busy || (step === 'on' && !agreed)}
                onClick={() => void change(step === 'on')}
              >
                {step === 'on' ? T.turnOn : T.turnOff}
              </Button>
            </div>
          </li>
        )}
      </ul>
      <ErrorLine text={error} />
    </>
  );
}
