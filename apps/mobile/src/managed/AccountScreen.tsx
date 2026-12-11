/**
 * The phone's Account screen (docs/decisions/multi-box.md): what is the person's and not one box's, the same from a
 * Whombat's Settings and a home's: their email, Whombat Link's line (and on Android the account site for billing; an
 * iPhone shows no prices and no way to pay), your passkey (over the open Whombat, or the home's own session inside a
 * home's pages), and signing out.
 */
import { accountPageWords, accountSiteUrl, homePlanLine, type LinkAccount } from '@whombat/client/managed';
import { useEffect, useState } from 'react';
import { Linking } from 'react-native';
import { HomeAccountPasskeyCard } from '../homeBoxApp/AccountPasskeyPart';
import { useI18n } from '../i18n';
import { SettingsPage } from '../settings/SettingsPages';
import { useSignOut } from '../settings/useSignOut';
import { ExternalLink } from '../ui/icons';
import { Button } from '../ui/primitives';
import { useManaged } from './context';
import { usePhoneFrame } from './phoneFrame';
import { Card, LinkRow, Row } from './ui';
import { OFFER_LINK } from './useReach';
import { YourPasskeyCard } from './YourPasskey';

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
      {/* Over the open Whombat's session; inside a home's pages, over the home's own. */}
      {managed ? <YourPasskeyCard /> : <HomeAccountPasskeyCard control={account.control} />}
      <Button label={words.signOut} variant="secondary" size="lg" busy={signOut.busy} onPress={signOut.ask} />
    </SettingsPage>
  );
}
