/**
 * Whombat Home's own first screen on the phone (docs/decisions/home.md): no Whombat, no account and nothing to buy.
 * The homes this phone opens, each one tap (the one used last opens by itself); your passkey, which lets this phone in
 * at your homes; Add a Whombat Home, which finds a Home box on this Wi-Fi or takes an invite; and the person's Whombat
 * account, which Home needs only for Link: signed in, its Account page opens here too, also before there is a home.
 * A newer app shows first. Without control it still opens every home.
 */
import type { OwnHomeBox, OwnHomeBoxStore } from '@whombat/client/home-box-app';
import { homeBoxAppWords } from '@whombat/client/home-box-app';
import { accountPageWords, type ControlApi, manageHomes } from '@whombat/client/managed';
import { useCallback, useState, useSyncExternalStore } from 'react';
import { Alert } from 'react-native';
import { useI18n } from '../i18n';
import { mobileTranslator } from '../i18n/translate';
import { PhoneYourHomes } from '../managed/ManageWhombatsHomes';
import { Card, ErrorLine, Frame, LinkRow, Note, Row } from '../managed/ui';
import { useAppUpdate } from '../managed/useAppUpdate';
import { YourPasskeyButton } from '../managed/YourPasskey';
import { UpdateRow } from '../settings/UpdateCard';
import { User } from '../ui/icons';
import { Button } from '../ui/primitives';
import type { HomeAccountLine } from './homeEntry';
import { HomeMark } from './parts';

const NO_HOMES: readonly OwnHomeBox[] = [];

/**
 * Sign out, asked first. Home's question says what stays: the homes, which this phone opens with its own key, never
 * with the account. While it runs the button is busy and a second tap does nothing.
 */
function useHomeSignOut(signOut: () => void, locale: string | null | undefined) {
  const [busy, setBusy] = useState(false);
  const ask = () => {
    if (busy) return;
    const { t } = mobileTranslator(locale);
    Alert.alert(t('settings.signOut.title'), t('homeEntry.signOutBody'), [
      { text: t('settings.signOut.cancel'), style: 'cancel' },
      {
        text: t('settings.signOut.confirm'),
        style: 'destructive',
        onPress: () => {
          setBusy(true);
          signOut();
        },
      },
    ]);
  };
  return { busy, ask };
}

/** The Home boxes this phone keeps, in step with its store. */
function useOwnHomes(store: OwnHomeBoxStore): readonly OwnHomeBox[] {
  const subscribe = useCallback((listener: () => void) => store.subscribe(listener), [store]);
  const read = () => store.list() ?? NO_HOMES;
  return useSyncExternalStore(subscribe, read, read);
}

export function HomeWelcome({
  own,
  control,
  account,
  onOpen,
  onAdd,
  onSignIn,
  onSignOut,
  onAccount,
  onPasskey,
}: {
  /** This phone's own list of Home boxes. */
  own: OwnHomeBoxStore;
  /** Control, for a newer app; it answers without an account. */
  control: ControlApi;
  account: HomeAccountLine;
  /** Opens a home's pages (`page`: its Settings). */
  onOpen: (box: string, page?: 'settings') => void;
  /** Add a Whombat Home: on this Wi-Fi, at its address, or with an invite. */
  onAdd: () => void;
  onSignIn: () => void;
  onSignOut: () => void;
  /** Opens the account's page (its email, Link, your passkey, signing out, deleting it); shown while signed in. */
  onAccount?: () => void;
  /** Your passkey for homes; absent where this phone has none. Rejects with the failure. */
  onPasskey?: (() => Promise<void>) | undefined;
}) {
  const { rawLocale } = useI18n();
  const { t } = mobileTranslator(rawLocale);
  const homeWords = homeBoxAppWords(rawLocale).standalone.phone;
  const accountWords = accountPageWords(rawLocale).screen;
  const homes = useOwnHomes(own);
  const rows = manageHomes({ account: null, own: homes, locale: rawLocale });
  const update = useAppUpdate(control);
  const signOut = useHomeSignOut(onSignOut, rawLocale);
  const [passkeyError, setPasskeyError] = useState<string | null>(null);
  const first = rows.length === 0;
  return (
    <Frame
      title={t('homeEntry.title')}
      sub={first ? t('homeEntry.sub') : t('homeEntry.subHomes')}
      hero={<HomeMark size={56} />}
    >
      {/* A newer build first: this is where a home is joined, and an old build may join it the old way. */}
      {update ? (
        <Card>
          <UpdateRow first update={update} />
        </Card>
      ) : null}
      <PhoneYourHomes
        homes={rows}
        labelled
        onOpenHome={onOpen}
        // Only this phone's own homes are listed here: nothing to unlock or claim from the account.
        onUnlock={() => {}}
        onClaim={() => {}}
        onForget={(home) => home.box && own.remove(home.box)}
      />
      {onPasskey ? (
        <>
          <YourPasskeyButton
            onPress={onPasskey}
            onError={setPasskeyError}
            variant={first ? 'primary' : 'secondary'}
          />
          <ErrorLine text={passkeyError} />
        </>
      ) : null}
      <Button
        label={homeWords.addHome}
        variant={first && !onPasskey ? 'primary' : 'secondary'}
        size="lg"
        onPress={onAdd}
        wrap
      />
      <Note text={t('homeEntry.invite')} />
      <Card label={t('homeEntry.account')}>
        {account.kind === 'signedIn' ? (
          <>
            <Row
              first
              title={t('homeEntry.signedIn', { email: account.email })}
              meta={t('homeEntry.accountLine')}
            />
            {onAccount ? (
              <LinkRow
                icon={User}
                title={accountWords.row}
                body={accountWords.rowMeta}
                label={accountWords.row}
                onPress={onAccount}
              />
            ) : null}
          </>
        ) : (
          <Row
            first
            title={account.kind === 'unreachable' ? t('homeEntry.offline') : t('homeEntry.accountLine')}
          />
        )}
      </Card>
      {account.kind === 'signedIn' ? (
        <Button
          label={t('homeEntry.signOut')}
          variant="quiet"
          busy={signOut.busy}
          onPress={signOut.ask}
          wrap
        />
      ) : account.kind === 'loading' ? null : (
        <Button label={t('homeEntry.signIn')} variant="quiet" onPress={onSignIn} wrap />
      )}
    </Frame>
  );
}
