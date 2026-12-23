/**
 * Devices → PASSKEYS on a box with its own address, on its own pages (Whombat own-address.md; design §7.5): the box's
 * own passkeys, under its host. Add one on this device (at the address only: another page is another RP ID), see them
 * and remove them. The hosted app's shared passkey isn't offered here: inside the own address it can't open the box.
 * After the address changed, the new address asks for a passkey of its own while the person's are all for the old one;
 * at the old address the box makes none (`address_moved`) and offers the way to the new one. Your passkey, the one for
 * every Whombat you're in, comes first (`YourPasskeyRows`); the box's own are then the passkeys for this address only.
 */
import {
  ACCOUNT_SITE_URL,
  ago,
  isPersonalPasskey,
  PRIVACY_PAGE_URL,
  passkeyErrorText,
  passkeyMeta,
} from '@whombat/client/managed';
import { type OwnAddressSummary, type PasskeysList, sessionOps } from '@whombat/client/session';
import { unifiedWords } from '@whombat/client/unified';
import { HOSTED_APP_RP_ID, personalPasskeyRpIdFor } from '@whombat/protocol/session';
import { type ReactNode, useCallback, useEffect, useState } from 'react';
import { useAppServices } from '../../app/providers';
import { Button, ButtonLink } from '../../components/Button';
import { Icon } from '../../components/Icon';
import { SectionLabel } from '../../components/SectionLabel';
import { useToast } from '../../components/Toast';
import { OWN_ADDRESS_TEXT, PASSKEY_COPY, PERSONAL_PASSKEY_TEXT } from '../../i18n/clientWords';
import { useWebI18n } from '../../i18n/provider';
import { removePasskeyHere } from '../../managed/removePasskey';
import styles from './SettingsScreen.module.css';
import {
  myPersonalPasskeys,
  usePersonalPasskeyPage,
  usePersonalPasskeyPageRpId,
  YourPasskeyRows,
  YourPasskeySection,
} from './YourPasskeySection';

/** A member's PASSKEYS on the box's own page, beside the Whombat's own person's. */
export { usePersonalPasskeyPage, YourPasskeySection } from './YourPasskeySection';

/** Renders the right passkey section for DevicesTab across box pages, app.whombat.com, and legacy org boxes. */
export function DevicesPasskeysArea({
  member,
  own,
  fallback,
  onChanged,
}: {
  member: boolean;
  own: OwnAddressSummary | null;
  fallback: ReactNode;
  onChanged?: () => void;
}) {
  const { managed } = useAppServices();
  const personalPage = usePersonalPasskeyPage();
  const pageRpId = usePersonalPasskeyPageRpId();
  const onOwnOrApp = Boolean(managed?.page || personalPage);
  const hostedOrg = Boolean(managed?.control && managed.orgId);
  if (member) {
    return onOwnOrApp ? <YourPasskeySection member onChanged={onChanged} /> : null;
  }
  // On `app.whombat.com`, collapse every passkey area into ONE calm `Your Whombat passkey` card.
  if (pageRpId === HOSTED_APP_RP_ID && !managed?.page) {
    return <YourPasskeySection member={false} {...(onChanged && { onChanged })} />;
  }
  if (hostedOrg) {
    return (
      <>
        {personalPage && <YourPasskeySection member={false} {...(onChanged && { onChanged })} />}
        {fallback}
      </>
    );
  }
  if (own) {
    return <BoxPasskeysSection own={own} {...(onChanged && { onChanged })} />;
  }
  if (managed?.page) {
    return fallback;
  }
  if (personalPage) {
    return <YourPasskeySection member={false} {...(onChanged && { onChanged })} />;
  }
  return null;
}

const T = OWN_ADDRESS_TEXT.settings;

export function BoxPasskeysSection({
  own: _own,
  onChanged,
}: {
  own: OwnAddressSummary;
  onChanged?: () => void;
}) {
  const { session, managed } = useAppServices();
  const { locale } = useWebI18n();
  const signInWords = unifiedWords(locale).signIn;
  const toast = useToast();
  const [list, setList] = useState<PasskeysList | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const load = useCallback(() => {
    sessionOps.passkeysList(session).then(setList, () => setList(null));
  }, [session]);
  useEffect(load, [load]);
  const pageHost = managed?.page?.host ?? window.location.hostname;
  const mine = (list?.passkeys ?? []).filter((p) => !isPersonalPasskey(p));
  const remove = async (id: string, name: string) => {
    if (!window.confirm(PASSKEY_COPY.removeConfirm(name))) return;
    try {
      const { removed } = await removePasskeyHere({
        session,
        appliance: managed?.appliancePeerId ?? '',
        endpoint: managed?.devicePeerId ?? null,
        id,
        onPrompt: setNote,
      });
      setNote(null);
      if (removed) toast.show(PASSKEY_COPY.removed);
    } catch (error) {
      setNote(passkeyErrorText(error) ?? T.failed);
    }
    load();
    onChanged?.();
  };
  const personal = usePersonalPasskeyPage() || myPersonalPasskeys(session, list).length > 0;
  const onHostedApp = personalPasskeyRpIdFor(pageHost) === HOSTED_APP_RP_ID;
  return (
    <section className={styles.section} aria-label={T.passkeys} id="passkeys" data-box-passkeys="">
      <SectionLabel as="h2">{T.passkeys}</SectionLabel>
      <div className={styles.card}>
        <YourPasskeyRows
          list={list}
          onChanged={() => {
            load();
            onChanged?.();
          }}
        />
        <div className={styles.row}>
          <span className={styles.passkeySet} aria-hidden="true">
            <Icon name="key" size={18} />
          </span>
          <span className={styles.rowMain}>
            <span className={styles.rowTitle}>
              {personal
                ? PERSONAL_PASSKEY_TEXT.settings.addressOnly
                : mine.length
                  ? T.passkeyReady
                  : T.passkeyNone}
            </span>
            <span className={styles.rowMeta}>
              <span>
                {signInWords.subdomainPasskeyRetired}{' '}
                <a href={PRIVACY_PAGE_URL} target="_blank" rel="noopener noreferrer">
                  {OWN_ADDRESS_TEXT.passkey.why}
                </a>
              </span>
            </span>
            {note ? (
              <span className={styles.rowMeta} role="status">
                {note}
              </span>
            ) : null}
          </span>
          <ButtonLink
            variant="secondary"
            size="sm"
            href={onHostedApp ? '/migrate' : `${ACCOUNT_SITE_URL}/migrate`}
          >
            {signInWords.subdomainManageAtApp}
          </ButtonLink>
        </div>
        {mine.map((p) => (
          <div key={p.id} className={styles.row} data-row="box-passkey">
            <span className={styles.rowMain}>
              <span className={styles.rowTitle}>{p.name}</span>
              <span className={styles.rowMeta}>{passkeyMeta(p, ago)}</span>
            </span>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => void remove(p.id, p.name)}
              aria-label={`${PASSKEY_COPY.remove} ${p.name}`}
            >
              {PASSKEY_COPY.remove}
            </Button>
          </div>
        ))}
      </div>
    </section>
  );
}
