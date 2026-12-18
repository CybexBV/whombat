/**
 * The phone's Account screen (docs/decisions/multi-box.md, docs/decisions/product-apps.md): what is the person's and not
 * one box's, the same in both apps: their email, Whombat Link's line (and on Android the account site for billing; an
 * iPhone shows no prices and no way to pay), your passkey (in the Whombat app over the open Whombat, in the Home app
 * over the home's own session), and signing out.
 */
import {
  accountPageWords,
  accountSiteUrl,
  type ControlApi,
  homePlanLine,
  type LinkAccount,
} from '@whombat/client/managed';
import { type ComponentType, useEffect, useState } from 'react';
import { Linking } from 'react-native';
import { useI18n } from '../i18n';
import { SettingsPage } from '../settings/SettingsPages';
import { useSignOut } from '../settings/useSignOut';
import { ExternalLink } from '../ui/icons';
import { Button } from '../ui/primitives';
import { useManaged } from './context';
import { usePhoneFrame } from './phoneFrame';
import { Card, LinkRow, Row } from './ui';
import { OFFER_LINK } from './useReach';

/** Your passkey's card on the Account screen: the app's own, or none where it has nothing to set it up over. */
type PasskeyCard = ComponentType<{ control: Pick<ControlApi, 'yourKey'>; managed: boolean }>;

/**
 * Expo inlines the build's product here, so each app's bundle carries only its own card: the Home app's sets your
 * passkey up over the home's own session, the Whombat app's over the open Whombat (none without one).
 */
const AccountPasskeyCard: PasskeyCard =
  process.env.EXPO_PUBLIC_WHOMBAT_PRODUCT === 'home'
    ? ({ control }) => {
        const { HomeAccountPasskeyCard } =
          require('../homeBoxApp/AccountPasskeyPart') as typeof import('../homeBoxApp/AccountPasskeyPart');
        return <HomeAccountPasskeyCard control={control} />;
      }
    : ({ managed }) => {
        if (!managed) return null;
        const { YourPasskeyCard } = require('./YourPasskey') as typeof import('./YourPasskey');
        return <YourPasskeyCard />;
      };

export function AccountScreen() {
  const { rawLocale } = useI18n();
  const words = accountPageWords(rawLocale).screen;
  const frame = usePhoneFrame();
  const account = frame?.account ?? null;
  // A Whombat open around this screen: your passkey is set up over its session.
  const managed = useManaged();
  const signOut = useSignOut(account ? account.signOut : null, rawLocale);
  const [link, setLink] = useState<LinkAccount | null | 'loading' | 'failed'>('loading');
  useEffect(() => {
    const load = account?.control.linkAccount;
    if (!load) {
      setLink(null);
      return;
    }
    let live = true;
    load.call(account.control).then(
      (a) => live && setLink(a),
      () => live && setLink('failed'),
    );
    return () => {
      live = false;
    };
  }, [account]);

  if (!account)
    return (
      <SettingsPage title={words.title}>
        <Card>
          <Row first title={words.noAccount} />
        </Card>
        {frame?.onSignIn ? (
          <Button label={accountPageWords(rawLocale).frame.signIn} size="lg" onPress={frame.onSignIn} />
        ) : null}
      </SettingsPage>
    );
  const plan =
    link === 'loading'
      ? words.linkLoading
      : link === 'failed'
        ? words.linkFailed
        : (homePlanLine(link, undefined, rawLocale)?.text ?? null);
  return (
    <SettingsPage title={words.title}>
      <Card label={words.you}>
        <Row first title={words.email} meta={account.email} />
      </Card>
      {plan || OFFER_LINK ? (
        <Card label={words.link}>
          {plan ? <Row first title={plan} /> : null}
          {/* Billing is on the account site; an iPhone shows no prices and no way to pay. */}
          {OFFER_LINK ? (
            <LinkRow
              first={!plan}
              icon={ExternalLink}
              title={words.billing}
              body={words.billingMeta}
              label={words.billing}
              onPress={() => void Linking.openURL(accountSiteUrl('/account'))}
            />
          ) : null}
        </Card>
      ) : null}
      <AccountPasskeyCard control={account.control} managed={managed !== null} />
      <Button label={words.signOut} variant="secondary" size="lg" busy={signOut.busy} onPress={signOut.ask} />
    </SettingsPage>
  );
}
