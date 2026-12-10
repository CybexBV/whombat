/**
 * The account site's first screen with no Whombat yet (docs/app/decisions/account-home.md): adding the first Whombat by
 * the code on its screen, and beside it a Whombat Home, which the phone app claims on the home's Wi-Fi.
 */
import { DOWNLOAD_URL, homeOfferText, type LinkOffer } from '@whombat/client/managed';
import { normalizeLinkCode } from '@whombat/protocol';
import { Download, Smartphone } from 'lucide-react';
import { type FormEvent, useId, useState } from 'react';
import { Button, ButtonLink } from '../components/Button';
import { cx } from '../components/cx';
import { Icon } from '../components/Icon';
import { Input } from '../components/Input';
import { MOBILE_TEXT } from '../features/mobile/copy';
import { WhombatMark } from '../features/unified/WhombatMark';
import { HOME_TEXT, WHOMBAT_LINK_TEXT as T } from '../i18n/clientWords/managed';
import { currentLocale } from '../i18n/provider';
import styles from './home.module.css';
import { typedLinkCode } from './LinkAccount';
import { ErrorLine } from './screens';

/** No Whombat yet: the three steps, with the code field right here. */
export function FirstWhombat({
  onAdd,
  offer,
}: {
  onAdd: (code?: string) => void;
  /** What Link costs, from the account's answer; absent from an older control. */
  offer?: LinkOffer | undefined;
}) {
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const id = useId();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const normal = normalizeLinkCode(code);
    if (!normal) return setError(T.errors.badCode);
    onAdd(normal);
  };
  return (
    <>
      <div className={styles.intro}>
        <h1 className={styles.title}>{HOME_TEXT.emptyTitle}</h1>
        <p className={styles.sub}>{HOME_TEXT.emptySub}</p>
      </div>
      <ol className={styles.steps}>
        {HOME_TEXT.steps.map((step, i) => (
          <li key={step.t} className={cx(styles.step, i === 2 && styles.stepNow)}>
            <span className={styles.stepDot} aria-hidden="true">
              {i + 1}
            </span>
            <b>{step.t}</b>
            <span className={styles.stepText}>{step.d}</span>
            {i === 0 && (
              <ButtonLink
                variant="link"
                href={DOWNLOAD_URL}
                iconStart={<Icon icon={Download} size={15} />}
                className={styles.stepLink}
              >
                {HOME_TEXT.download}
              </ButtonLink>
            )}
          </li>
        ))}
      </ol>
      <form className={styles.codeForm} onSubmit={submit}>
        <label htmlFor={id} className={styles.codeLabel}>
          {T.code}
        </label>
        <div className={styles.codeRow}>
          <Input
            id={id}
            size="lg"
            className={styles.codeInput}
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
            placeholder="ABCD-EFGH"
            value={code}
            onChange={(e) => {
              setError(null);
              setCode(typedLinkCode(e.target.value));
            }}
          />
          <Button variant="primary" size="xl" type="submit" disabled={!code}>
            {T.find}
          </Button>
        </div>
        <ErrorLine text={error} />
      </form>
      <p className={styles.offer}>{homeOfferText(offer, currentLocale())}</p>
    </>
  );
}

/**
 * Or a Whombat Home: the first time it is claimed with the Whombat app on a phone on the home's Wi-Fi (a browser can't
 * look there), and once its own Link is on it opens here too. The app's links: Android's download page on this site,
 * the iPhone's public TestFlight.
 */
export function AddHomeBox({ onPhone }: { onPhone: () => void }) {
  const words = HOME_TEXT.addHome;
  const id = useId();
  return (
    <section className={styles.section} aria-labelledby={id} data-testid="home-add-homebox">
      <h2 id={id} className={styles.sectionLabel}>
        {words.label}
      </h2>
      <div className={styles.homeAdd}>
        <div className={styles.homeAddHead}>
          <WhombatMark large home name={words.title} />
          <span className={styles.addText}>
            <b>{words.title}</b>
            <small>{words.line}</small>
          </span>
        </div>
        <p className={styles.about}>{words.how}</p>
        <div className={styles.homeAddLinks}>
          <ButtonLink
            variant="secondary"
            size="sm"
            href="/mobile"
            iconStart={<Icon icon={Download} size={15} />}
            onClick={(event) => {
              event.preventDefault();
              onPhone();
            }}
          >
            {words.android}
          </ButtonLink>
          <ButtonLink
            variant="secondary"
            size="sm"
            href={MOBILE_TEXT.download.iphoneLink}
            target="_blank"
            rel="noopener noreferrer"
            iconStart={<Icon icon={Smartphone} size={15} />}
          >
            {words.iphone}
          </ButtonLink>
        </div>
        <p className={styles.about}>{words.later}</p>
      </div>
    </section>
  );
}
