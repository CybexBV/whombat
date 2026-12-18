/**
 * The phone's Account screen (docs/decisions/multi-box.md, docs/decisions/product-apps.md): what is the person's and not
 * one box's, the same in both apps: their email, Whombat Link's line (and on Android the account site for billing; an
 * iPhone shows no prices and no way to pay), your passkey (in the Whombat app over the open Whombat, in the Home app
 * over the home's own session), and signing out. Where the app gives it a way (Whombat Home; the Whombat app has it on
 * Your Whombats), Delete account, apart at the foot: it opens the deletion screen here, and once the account is gone
 * the app has signed out and the screen says so.
 */
import {
  accountPageWords,
  accountSiteUrl,
  type ControlApi,
  homePlanLine,
  type LinkAccount,
} from '@whombat/client/managed';
import { type ComponentType, useEffect, useState } from 'react';
import { BackHandler, Linking, View } from 'react-native';
import { useI18n } from '../i18n';
import { IS_HOME } from '../product';
import { SettingsPage } from '../settings/SettingsPageFrame';
import { useSignOut } from '../settings/useSignOut';
import { ExternalLink } from '../ui/icons';
import { Button } from '../ui/primitives';
import { deleteAccountWords, deleteConfirmedAccount } from './accountDeletion';
import { useManaged } from './context';
import { DeleteAccountScreen } from './DeleteAccountScreen';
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

/** The Account screen as a page of the app's navigator: Back goes to the page under it. */
export function AccountScreen() {
  return <Account />;
}

/**
 * The Account screen with no page under it (Whombat Home's first screen opens it): Back, named `back`, goes to
 * `onBack`.
 */
export function AccountScreenFrom({ back, onBack }: { back: string; onBack: () => void }) {
  return <Account from={{ back, onBack }} />;
}

function Account({ from }: { from?: { back: string; onBack: () => void } }) {
  const { rawLocale } = useI18n();
  const words = accountPageWords(rawLocale).screen;
  const frame = usePhoneFrame();
  const account = frame?.account ?? null;
  // A Whombat open around this screen: your passkey is set up over its session.
  const managed = useManaged();
  const signOut = useSignOut(account ? account.signOut : null, rawLocale);
  const afterDelete = account?.afterDelete ?? null;
  /** The deletion screen is open over the account. */
  const [deleting, setDeleting] = useState(false);
  /** Control deleted the account from here: the signed-out screen says so. */
  const [deleted, setDeleted] = useState(false);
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

  const showDeletion = deleting && account !== null && afterDelete !== null;
  // Android's back closes the deletion screen, back to the account.
  useEffect(() => {
    if (!showDeletion) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      setDeleting(false);
      return true;
    });
    return () => sub.remove();
  }, [showDeletion]);

  if (!account)
    return (
      <SettingsPage title={words.title} {...from}>
        <Card>
          <Row first title={deleted ? deleteAccountWords(rawLocale).done : words.noAccount} />
        </Card>
        {frame?.onSignIn ? (
          <Button label={accountPageWords(rawLocale).frame.signIn} size="lg" onPress={frame.onSignIn} />
        ) : null}
      </SettingsPage>
    );
  if (showDeletion) {
    const del = deleteAccountWords(rawLocale);
    return (
      <DeleteAccountScreen
        email={account.email}
        words={del}
        backLabel={words.title}
        onBack={() => setDeleting(false)}
        onDelete={(typed) =>
          deleteConfirmedAccount({
            control: account.control,
            email: account.email,
            typed,
            words: del,
            afterDelete: () => {
              setDeleted(true);
              return afterDelete();
            },
          })
        }
      />
    );
  }
  const plan =
    link === 'loading'
      ? words.linkLoading
      : link === 'failed'
        ? words.linkFailed
        : (homePlanLine(link, undefined, rawLocale)?.text ?? null);
  return (
    <SettingsPage title={words.title} {...from}>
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
              onPress={() => void Linking.openURL(accountSiteUrl(IS_HOME ? '/account?app=home' : '/account'))}
            />
          ) : null}
        </Card>
      ) : null}
      <AccountPasskeyCard control={account.control} managed={managed !== null} />
      <Button label={words.signOut} variant="secondary" size="lg" busy={signOut.busy} onPress={signOut.ask} />
      {afterDelete ? (
        // Apart from everything else and away from signing out, as on Your Whombats.
        <View style={{ paddingTop: 28 }}>
          <Button
            label={deleteAccountWords(rawLocale).entry}
            variant="quiet"
            onPress={() => setDeleting(true)}
          />
        </View>
      ) : null}
    </SettingsPage>
  );
}
