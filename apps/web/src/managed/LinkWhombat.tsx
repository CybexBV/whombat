/**
 * “Link a Whombat” at app.whombat.com (Whombat own-address.md; design §7.1, §7.5): the person agrees to the Whombat terms, the account shows a one-time code with its countdown, and they type it
 * at their Whombat's own address, which asks “Link to <email>?” itself. The account passkey is offered alongside, with
 * the words that say it doesn't open the Whombat (this page is only ever about Whombats set up at their own address).
 */
import {
  APPLIANCE_TERMS_VERSION,
  type ControlApi,
  ControlError,
  linkCodeTimeLeft,
  type PasskeyPlatform,
  type WhombatLinkCode,
} from '@whombat/client/managed';
import { useEffect, useState } from 'react';
import { AuthLayout } from '../app/auth/AuthLayout';
import { Button } from '../components/Button';
import { SectionLabel } from '../components/SectionLabel';
import { OWN_ADDRESS_TEXT } from '../i18n/clientWords/managed';
import { COPY } from '../i18n/managed';
import styles from './managed.module.css';
import { ErrorLine, TermsCheck } from './screens';

const T = OWN_ADDRESS_TEXT.hosted;

export function LinkWhombatScreen({
  control,
  orgId,
  platform: _platform,
  onBack,
  now = () => Date.now(),
}: {
  control: Pick<ControlApi, 'createWhombatLink'> &
    Partial<Pick<ControlApi, 'passkeyRegisterOptions' | 'passkeyRegisterVerify'>>;
  orgId: string;
  /** Retained in props for compatibility; account passkeys are retired in favor of the unified passkey. */
  platform?: Pick<PasskeyPlatform, 'create'> | null;
  onBack: () => void;
  now?: () => number;
}) {
  const [agreed, setAgreed] = useState(false);
  const [link, setLink] = useState<WhombatLinkCode | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [, tick] = useState(0);

  // The countdown, once a second while a code shows.
  useEffect(() => {
    if (!link) return;
    const t = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, [link]);

  const make = async () => {
    if (!control.createWhombatLink) return setError(T.errors.failed);
    setBusy(true);
    setError(null);
    try {
      setLink(await control.createWhombatLink(orgId, { version: APPLIANCE_TERMS_VERSION }));
    } catch (e) {
      const code = e instanceof ControlError ? e.code : null;
      setError(
        code === 'terms_required'
          ? T.errors.terms
          : code === 'rate_limited'
            ? T.errors.rateLimited
            : T.errors.failed,
      );
    } finally {
      setBusy(false);
    }
  };

  const left = link ? linkCodeTimeLeft(link.expiresAt, now()) : null;
  return (
    <AuthLayout
      kicker={COPY.appliances.kicker}
      title={T.linkTitle}
      sub={T.linkSub}
      tip={OWN_ADDRESS_TEXT.link.tip}
    >
      <div className={styles.form}>
        {link ? (
          <div data-link-code="">
            <SectionLabel>{OWN_ADDRESS_TEXT.link.label}</SectionLabel>
            <p className={styles.code} data-testid="whombat-link-code" aria-live="polite">
              {left ? link.code : '—'}
            </p>
            <p className={styles.hint} role="status">
              {left ? T.left(left) : T.over}
            </p>
          </div>
        ) : (
          <TermsCheck checked={agreed} onChange={setAgreed} />
        )}
        <ErrorLine text={error} />
        <div className={styles.actions}>
          {link && left ? (
            <Button variant="primary" size="lg" onClick={onBack}>
              {T.done}
            </Button>
          ) : (
            <Button
              variant="primary"
              size="lg"
              disabled={busy || (!link && !agreed)}
              onClick={() => void make()}
            >
              {busy ? T.making : link ? T.again : T.linkEntry}
            </Button>
          )}
          {link && left ? null : (
            <Button variant="link" onClick={onBack}>
              {COPY.connection.back}
            </Button>
          )}
        </div>
      </div>
    </AuthLayout>
  );
}
