/**
 * Whombat Home's own first screen on the phone (docs/decisions/home.md, docs/decisions/product-apps.md): no Whombat, no
 * account and nothing to buy. Every home the person has, each one tap (the one used last opens by itself): the ones
 * this phone opens, and once signed in the ones the account's Whombat Link lists, with Claim for one nobody set up yet
 * and Unlock for one this phone isn't let in to yet; Rename, Forget and Remove from Whombat Link behind ⋯. Then your
 * passkey, which lets this phone in at your homes; Add a Whombat Home, which finds a Home box on this Wi-Fi or takes an
 * invite; a Home box's code of eight letters, which adds it to Link; and the person's Whombat account, which Home needs
 * only for Link. A newer app shows first. Without control it still opens every home this phone keeps.
 */
import type { HomeAppApi, OwnHomeBox, OwnHomeBoxStore } from '@whombat/client/home-box-app';
import { homeBoxAppWords } from '@whombat/client/home-box-app';
import {
  accountPageWords,
  type ControlApi,
  type HomeRow,
  homeText,
  type ManageHome,
  manageHomes,
  whombatNameError,
} from '@whombat/client/managed';
import { type HeldHomeSession, useManageHomeReach } from '@whombat/client/managed/react';
import { useCallback, useState, useSyncExternalStore } from 'react';
import { Alert } from 'react-native';
import { useI18n } from '../i18n';
import { mobileTranslator } from '../i18n/translate';
import { changedName } from '../managed/manageWhombats';
import { Card, ErrorLine, Frame, LinkRow, Note, Row } from '../managed/ui';
import { useAppUpdate } from '../managed/useAppUpdate';
import { YourPasskeyButton } from '../managed/YourPasskeyButton';
import { phonePersonalProblem } from '../managed/yourPasskey';
import { UpdateRow } from '../settings/UpdateCard';
import { User } from '../ui/icons';
import { Button } from '../ui/primitives';
import type { HomeAccountLine } from './homeEntry';
import { type HomeClaimTarget, type HomeLinkList, homeClaimTargetOf, linkedOf } from './homeLinkAccount';
import { PhoneYourHomes } from './PhoneYourHomes';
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
  link = 'none',
  holdHome,
  tidyHome,
  onOpen,
  onAdd,
  onCode,
  onClaim,
  onRemove,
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
  /** The account's Whombat Link, while signed in: its homes join this phone's own. */
  link?: HomeLinkList;
  /**
   * The screen's own session to a home this phone keeps (shared with the home's pages when they open): its line, its
   * devices that need a look and its rename. None where the screen holds none (a test): then a row says what its Link
   * says.
   */
  holdHome?: ((home: OwnHomeBox) => HeldHomeSession | null) | undefined;
  /** What forgetting a home stops on this phone besides its record (its messages, its widget, who's home). */
  tidyHome?: ((box: string, api: HomeAppApi | null) => Promise<unknown>) | undefined;
  /** Opens a home's pages (`page`: its Settings). */
  onOpen: (box: string, page?: 'settings') => void;
  /** Add a Whombat Home: on this Wi-Fi, at its address, or with an invite. */
  onAdd: () => void;
  /** A Home box's code of eight letters, which adds it to the account's Link. */
  onCode?: (() => void) | undefined;
  /** Claims an unclaimed home in the account's Link at its own address. */
  onClaim?: ((target: HomeClaimTarget) => void) | undefined;
  /** Takes a home out of the account's Whombat Link: why it failed, or null. */
  onRemove?: ((device: string) => Promise<string | null>) | undefined;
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
  const linked = linkedOf(link);
  const rows = manageHomes({ account: linked, own: homes, locale: rawLocale });
  const reach = useManageHomeReach({ own: homes, hold: holdHome });
  const update = useAppUpdate(control);
  const signOut = useHomeSignOut(onSignOut, rawLocale);
  const [passkeyError, setPasskeyError] = useState<string | null>(null);
  const first = rows.length === 0;

  // A home only the account's Link lists: this phone gets in with the person's passkey, or else the six letters on
  // its screen, an invite or the owner's recovery code on its Wi-Fi.
  const unlock = (_row: HomeRow) => {
    if (!onPasskey) return onAdd();
    setPasskeyError(null);
    onPasskey().catch((e: unknown) => setPasskeyError(phonePersonalProblem(e, rawLocale)));
  };
  // Claimed at its own address when control gave its claim link; else on the home's Wi-Fi.
  const claim = (got: { device: string; claimUrl: string }) => {
    const target = homeClaimTargetOf(got);
    if (target && onClaim) onClaim(target);
    else onAdd();
  };
  // A home's new name goes to the home itself; this phone's record takes it once the home did.
  const rename = async (home: ManageHome, typed: string): Promise<string | null> => {
    const words = homeText(rawLocale);
    const invalid = whombatNameError(typed);
    if (invalid) return invalid;
    const name = changedName(typed, home.name);
    if (name === null) return null;
    if (!home.box || !home.kept) return words.rename.away(home.name);
    const done = await reach.rename(home.box, name);
    if ('refused' in done)
      return done.refused === 'away'
        ? words.rename.away(home.name)
        : done.refused === 'owners'
          ? words.homeRow.owners
          : words.rename.failed;
    own.rename(home.box, done.name);
    return null;
  };
  const forget = (home: ManageHome) => {
    const box = home.box;
    if (!box) return;
    reach.forget(box, {
      remove: () => own.remove(box),
      ...(tidyHome && { tidy: (api: HomeAppApi | null) => tidyHome(box, api) }),
    });
  };
  const remove = onRemove
    ? async (home: ManageHome) => (home.link ? onRemove(home.link.device) : null)
    : undefined;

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
        reach={reach.reach}
        onOpenHome={onOpen}
        onUnlock={unlock}
        onClaim={claim}
        onRename={rename}
        onForget={forget}
        {...(remove && { onRemove: remove })}
      />
      {account.kind === 'signedIn' && link === 'error' ? <Note text={t('homeLink.listFailed')} /> : null}
      {onPasskey ? (
        <YourPasskeyButton
          onPress={onPasskey}
          onError={setPasskeyError}
          variant={first ? 'primary' : 'secondary'}
        />
      ) : null}
      <ErrorLine text={passkeyError} />
      <Button
        label={homeWords.addHome}
        variant={first && !onPasskey ? 'primary' : 'secondary'}
        size="lg"
        onPress={onAdd}
        wrap
      />
      {onCode ? <Button label={t('homeLink.entry')} variant="quiet" onPress={onCode} wrap /> : null}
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
