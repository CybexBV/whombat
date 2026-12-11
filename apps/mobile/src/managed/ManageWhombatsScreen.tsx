/**
 * Your Whombats on the phone: the page “Manage your Whombats” opens, the same page the account site shows at
 * `/whombats` (docs/app/decisions/account-home.md), drawn natively. Every Whombat the person has (their Whombat Link
 * boxes, an older organization's, the ones this phone is let in to) as the name menu draws it: its letter on its colour
 * with a dot for its state, its name, its line and address, its purpose. Under each, its buttons: Settings, Open (or
 * Let this phone in) and ⋯ with the rest (Rename in the row, Purpose and colour, Forget on this phone, Remove from
 * Whombat Link, each asked first where it can't be undone here). Then one way to add a Whombat (and, with none yet, a
 * Whombat Home), the person's Whombat Home boxes under YOUR HOMES as the name menu lists them, the plan and the account;
 * deleting the account sits apart at the very bottom. A home opens on its own pages over this page, which keeps its
 * Whombats' connections meanwhile: one of them is the last way in when the home's own ways don't answer.
 */
import {
  fillWords,
  homeBoxAppWords,
  type ManageHomeRow,
  manageHomeRows,
  type OwnHomeBoxStore,
} from '@whombat/client/home-box-app';
import {
  type ApplianceSummary,
  type HomeRow,
  homePlanLine,
  homeRows,
  homeText,
  type KnownAppliance,
  type LinkAccount,
  type LinkedBox,
  whombatLinkText,
  whombatNameError,
} from '@whombat/client/managed';
import type { ApplianceSession } from '@whombat/client/session';
import { unifiedWords } from '@whombat/client/unified';
import { burrowAccentOf } from '@whombat/core';
import Settings2 from 'lucide-react-native/icons/settings-2';
import { type ReactNode, useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { ActivityIndicator, ScrollView, View } from 'react-native';
import { sheetAgentOf } from '../all/model';
import { HumanAvatar } from '../avatars/Avatars';
import { type NativeMenuSpec, plainMenu } from '../data/nativeMenu';
import type { HomeOnlyStart } from '../homeBoxApp/homeOnly';
import { HomePagesOver, useHomePagesOver } from '../homeBoxApp/over';
import { HomeMark } from '../homeBoxApp/parts';
import { useI18n } from '../i18n';
import { Text } from '../theme/Text';
import { TextInput } from '../theme/TextInput';
import { useTheme } from '../theme/theme';
import { textMetrics } from '../theme/type';
import { tint } from '../ui/glanceColors';
import { Screen } from '../ui/headers';
import { ArrowRight, Ellipsis, KeyRound, Plus } from '../ui/icons';
import { KeyboardAvoidingView } from '../ui/keyboard';
import { hasNativeMenu, MenuSheet, NativeMenu } from '../ui/nativeMenu';
import { Button, ThemedRefreshControl } from '../ui/primitives';
import { useBottomRoom } from '../ui/screenBottom';
import { Sheet } from '../ui/sheet';
import { Touchable } from '../ui/Touchable';
import { WhombatLogo } from '../ui/WhombatLogo';
import { Mark, whombatAccentColor } from '../ui/whombatButton';
import { managedCopy } from './copy';
import { PasskeyCard, RowButton, UnlockSheet } from './ManageWhombatsPasskey';
import { type ManageReach, useManageReach } from './manageReach';
import {
  accountInitial,
  accountMenuSpec,
  accountPickOf,
  changedName,
  LOOK_PATH,
  NO_LINK_ACCOUNT,
  type PhoneRowView,
  phoneRowView,
  type RowOpenWay,
  renameRefusalText,
  renameRoute,
  rowMenuSpec,
  rowPickOf,
  SETTINGS_PATH,
} from './manageWhombats';
import { ErrorLine } from './ui';

export interface ManageWhombatsProps {
  /** Null while it loads; `error` when Whombat Link couldn't be read (the rest still shows). */
  account: LinkAccount | null | 'error';
  /** An older organization's Whombats; null while they load. */
  hosted: readonly ApplianceSummary[] | null;
  /** What this phone keeps: the Whombats it is let in to, and those it remembers. */
  known: readonly KnownAppliance[];
  lastOpened: string | null;
  /** Why the page opened in place of a Whombat (retired, or not this account's any more). */
  notice?: string | null;
  /** Why the organization's list couldn't be read. */
  error?: string | null;
  refreshing: boolean;
  onRefresh: () => void;
  /** A record of a Whombat this phone joined without the account (it joins again rather than pairing). */
  joined: (known: KnownAppliance) => boolean;
  /** A new app session to a Whombat this phone is let in to. */
  connect: (known: KnownAppliance) => ApplianceSession | null;
  /** Opens it (at `path` in it when given), or lets this phone in first. */
  onOpen: (way: NonNullable<RowOpenWay>, path?: string) => void;
  onForget: (known: KnownAppliance) => void;
  /** Keeps a new name in this phone's record, so the name menu says it at once. */
  onNamed: (known: KnownAppliance, name: string) => void;
  /** Names an older organization's Whombat in its directory too: why that failed, or null. */
  onRenameDirectory?: (appliance: ApplianceSummary, name: string) => Promise<string | null>;
  /** Takes it out of Whombat Link: why that failed, or null. */
  onRemove?: (device: string) => Promise<string | null>;
  onAdd: () => void;
  /** The account, with its own ways out: none on a phone that only joined Whombats. */
  you?: {
    email: string;
    name?: string | null;
    onSignOut: () => void;
    onDeleteAccount: () => void;
    /** Account and billing, where the phone may show it (never on the iPhone). */
    onBilling?: () => void;
  } | null;
  /** Without an account: the way to sign in to one. */
  onSignIn?: () => void;
  /** The Whombat Home boxes this phone joined itself; none where the phone keeps no list (a test). */
  ownHomes?: OwnHomeBoxStore | null;
  /** Unified removal of a Home box (stops geofencing, unregisters push, clears widget, removes local record). */
  onRemoveHome?: (box: string) => Promise<void> | void;
  /**
   * A Home box's own pages over this page, at `start` (a home, or Add a Whombat Home, which is offered while there is no
   * Whombat to list); none where the phone opens no home here.
   */
  homePages?: (start: HomeOnlyStart, back: () => void) => ReactNode;
  /** The key of a Whombat Home box the account lists, from what this phone keeps; null when it doesn't know it. */
  homeKeyOf?: (box: LinkedBox) => string | null;
  /** Older passkeys are still in use (or none yet): the calm card that starts the guided passkey setup. */
  needsMigration?: boolean;
  /** No passkey anywhere yet: the card welcomes a first one instead of a switch. */
  firstPasskey?: boolean;
  onMigrate?: () => void;
  /** “Open all with your passkey”: lets this phone in to every Whombat on the one passkey at once. */
  openAllPasskey?: { busy: boolean; error: string | null; run: () => void };
  /** Opens a Whombat Home box this phone knows on its own pages. */
  onOpenHomeBox?: (box: string) => void;
  /** Claims an unclaimed Whombat Home box in the account. */
  onClaimHome?: (device: string) => void;
  /** Lets this phone in to a locked Whombat another way: 6 letters on its screen, another device, or a recovery kit. */
  onUnlockBox?: (row: HomeRow, way: 'screen' | 'pair' | 'recover') => void;
}

const NO_OWN_HOMES: readonly never[] = [];

type Asking = { kind: 'forget' | 'remove'; row: HomeRow };

export function ManageWhombatsScreen(props: ManageWhombatsProps) {
  const reach = useManageReach({ known: props.known, connect: props.connect });
  const homePages = props.homePages;
  const page = <ManagePage {...props} reach={reach} />;
  if (!homePages) return page;
  return <HomePagesOver pages={(start, back) => homePages(start, back)}>{page}</HomePagesOver>;
}

function ManagePage(props: ManageWhombatsProps & { reach: ManageReach }) {
  const theme = useTheme();
  const { rawLocale, tClient } = useI18n();
  const w = homeText(rawLocale);
  const bottomRoom = useBottomRoom();
  const { reach } = props;
  const openPages = useHomePagesOver();
  const [editing, setEditing] = useState<string | null>(null);
  const [asking, setAsking] = useState<Asking | null>(null);
  const [unlocking, setUnlocking] = useState<HomeRow | null>(null);
  const loading = props.account === null || props.hosted === null;
  const linked = props.account && props.account !== 'error' ? props.account : null;
  const rows = loading
    ? []
    : homeRows({
        account: linked ?? NO_LINK_ACCOUNT,
        hosted: props.hosted,
        known: props.known,
        lastOpened: props.lastOpened,
        locale: rawLocale,
        ...(props.homeKeyOf && { homeKeyOf: props.homeKeyOf }),
      });
  const plan = linked ? homePlanLine(linked, undefined, rawLocale) : null;
  const viewOf = (row: HomeRow) =>
    phoneRowView(row, row.known ? reach.reach(row.known.device) : undefined, props.joined, rawLocale);
  // A Home box the list above already shows (its row opens it) isn't listed again under YOUR HOMES.
  const listedHomes = new Set(rows.flatMap((r) => (r.open?.kind === 'home' ? [r.open.box] : [])));
  const homes = useManageHomes(props, rawLocale).filter((h) => !listedHomes.has(h.box));
  // The Unlock sheet closes by itself once its Whombat is let in (or gone from the list).
  const unlockingRow = unlocking ? (rows.find((r) => r.device === unlocking.device) ?? null) : null;
  const stillLocked = unlockingRow ? viewOf(unlockingRow).actions.unlock : false;
  useEffect(() => {
    if (unlocking && !loading && !stillLocked) setUnlocking(null);
  }, [unlocking, loading, stillLocked]);
  // A home opens on its own pages, over this page, whichever way reaches it.
  const openHome = (home: ManageHomeRow) => {
    if (home.opens) openPages?.({ screen: 'box', box: home.box });
  };
  const addHome = openPages ? () => openPages({ screen: 'add' }) : null;
  // Remove: forgets this phone's copy of the Home box through the unified forget path (widget, push, geofence, list).
  const removeHome = async (home: ManageHomeRow) => {
    if (props.onRemoveHome) await props.onRemoveHome(home.box);
    else props.ownHomes?.remove(home.box);
    return [];
  };
  // Asked again: the lists, and the Whombats this page couldn't reach.
  const refresh = () => {
    reach.retry();
    props.onRefresh();
  };

  const rename = async (row: HomeRow, typed: string): Promise<string | null> => {
    const invalid = whombatNameError(typed);
    if (invalid) return invalid;
    const name = changedName(typed, row.name);
    if (name === null) return null;
    const live = row.known ? reach.reach(row.known.device) : undefined;
    const route = renameRoute(row, live);
    if (route.refusal) return renameRefusalText(route.refusal, row.name, rawLocale);
    if (route.box && row.known) {
      const refused = await reach.rename(row.known.device, route.box, name);
      if (refused) return renameRefusalText(refused, row.name, rawLocale);
    }
    if (route.directory && row.appliance && props.onRenameDirectory) {
      const failed = await props.onRenameDirectory(row.appliance, name);
      if (failed) return failed;
    }
    if (row.known) props.onNamed(row.known, name);
    return null;
  };

  // A Home box opens on its own pages; everything else the way the app opens a Whombat.
  const openRow = (view: PhoneRowView, path?: string) => {
    const way = view.way;
    if (!way) return;
    if (way.kind === 'home') {
      if (props.onOpenHomeBox) props.onOpenHomeBox(way.box);
      else openPages?.({ screen: 'box', box: way.box });
      return;
    }
    props.onOpen(way, path);
  };

  const pick = (row: HomeRow, view: PhoneRowView, id: string) => {
    const picked = rowPickOf(id);
    if (picked === 'rename') setEditing(row.device);
    else if (picked === 'look' && view.way) props.onOpen(view.way, LOOK_PATH);
    else if (picked === 'forget' || picked === 'remove') setAsking({ kind: picked, row });
  };

  const column = (children: ReactNode) => (
    <Screen>
      <KeyboardAvoidingView style={{ flex: 1 }}>
        <ScrollView
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={{ paddingBottom: 32 + bottomRoom }}
          refreshControl={<ThemedRefreshControl refreshing={props.refreshing} onRefresh={refresh} />}
        >
          <View
            style={{
              minHeight: 54,
              flexDirection: 'row',
              alignItems: 'center',
              justifyContent: 'space-between',
              paddingHorizontal: 16,
              paddingTop: 8,
              borderBottomWidth: 1,
              borderBottomColor: theme.colors.line,
            }}
          >
            <WhombatLogo variant="lockup" height={18} label="Whombat" />
            {props.you ? <AccountButton you={props.you} /> : null}
          </View>
          <View style={{ paddingHorizontal: 16, paddingTop: 22, gap: 18 }}>{children}</View>
        </ScrollView>
      </KeyboardAvoidingView>
    </Screen>
  );

  const problems = (
    <>
      {props.notice ? (
        <View
          style={{
            paddingVertical: 14,
            paddingHorizontal: 16,
            borderRadius: 16,
            borderWidth: 1,
            borderColor: theme.colors.line,
            backgroundColor: theme.colors.sf,
          }}
        >
          <Text size={14.5} lh={1.45} accessibilityLiveRegion="polite">
            {props.notice}
          </Text>
        </View>
      ) : null}
      <ErrorLine text={props.error} />
      <ErrorLine text={props.account === 'error' ? whombatLinkText(rawLocale).loadFailed : null} />
      {props.error || props.account === 'error' ? (
        <Button label={tClient('settings.retry')} variant="secondary" onPress={refresh} />
      ) : null}
    </>
  );
  const add = <AddRow onPress={props.onAdd} />;
  const apart = (
    <>
      {props.onSignIn ? <Button label={w.menu.signIn} variant="quiet" onPress={props.onSignIn} /> : null}
      {props.you ? (
        // Apart from everything else, and never beside signing out (that is in the account's menu at the top).
        <View style={{ paddingTop: 28 }}>
          <Button
            label={managedCopy(rawLocale).account.deleteEntry}
            variant="quiet"
            onPress={props.you.onDeleteAccount}
          />
        </View>
      ) : null}
    </>
  );

  if (loading)
    return column(
      <View style={{ paddingVertical: 40, alignItems: 'center', gap: 12 }} accessibilityLiveRegion="polite">
        <ActivityIndicator color={theme.colors.mut} />
        <Text size={15} color={theme.colors.mut}>
          {w.loading}
        </Text>
      </View>,
    );

  if (rows.length === 0)
    return column(
      <>
        <Intro title={w.emptyTitle} sub={w.emptySub} />
        {problems}
        {add}
        {addHome ? <AddHomeRow onPress={addHome} /> : null}
        <YourHomes homes={homes} onOpen={openHome} onRemove={removeHome} />
        {apart}
      </>,
    );

  return column(
    <>
      <Intro title={w.title(rows.length)} sub={w.sub(rows.length)} />
      {problems}
      <PasskeyCard
        needsMigration={props.needsMigration === true}
        firstPasskey={props.firstPasskey === true}
        {...(props.onMigrate && { onMigrate: props.onMigrate })}
        {...(props.openAllPasskey && { openAll: props.openAllPasskey })}
      />
      <View
        accessibilityLabel={w.title(rows.length)}
        style={{
          borderRadius: 16,
          borderWidth: 1,
          borderColor: theme.colors.line,
          backgroundColor: theme.colors.sf,
          overflow: 'hidden',
        }}
      >
        {rows.map((row, i) => {
          const view = viewOf(row);
          return (
            <View
              key={row.device}
              testID={`manage-${row.device}`}
              style={{
                padding: 14,
                gap: 14,
                borderTopWidth: i === 0 ? 0 : 1,
                borderTopColor: theme.colors.line,
              }}
            >
              {editing === row.device ? (
                <RowRename
                  row={row}
                  view={view}
                  onSave={(typed) => rename(row, typed)}
                  onClose={() => setEditing(null)}
                />
              ) : (
                <>
                  <RowFace row={row} view={view} />
                  <RowButtons
                    row={row}
                    view={view}
                    lead={i === 0}
                    onOpen={(path) => openRow(view, path)}
                    onUnlock={() => setUnlocking(row)}
                    onClaim={() =>
                      props.onClaimHome ? props.onClaimHome(row.device) : openPages?.({ screen: 'add' })
                    }
                    onForget={() => setAsking({ kind: 'forget', row })}
                    onPick={(id) => pick(row, view, id)}
                  />
                </>
              )}
            </View>
          );
        })}
      </View>
      {add}
      <YourHomes homes={homes} onOpen={openHome} onRemove={removeHome} />
      {plan || props.you?.onBilling ? (
        <View
          style={{
            flexDirection: 'row',
            flexWrap: 'wrap',
            alignItems: 'center',
            justifyContent: 'space-between',
            columnGap: 16,
            rowGap: 10,
            paddingTop: 16,
            borderTopWidth: 1,
            borderTopColor: theme.colors.line,
          }}
        >
          {plan ? (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexShrink: 1 }}>
              <View
                style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: toneColor(theme, plan.tone) }}
              />
              <Text size={14} lh={1.4} color={theme.colors.ink2} style={{ flexShrink: 1 }}>
                {plan.text}
              </Text>
            </View>
          ) : (
            <View />
          )}
          {props.you?.onBilling ? <BillingLink label={w.account} onPress={props.you.onBilling} /> : null}
        </View>
      ) : null}
      {apart}
      <AskSheet
        asking={asking}
        onClose={() => setAsking(null)}
        onForget={(row) => row.known && props.onForget(row.known)}
        {...(props.onRemove && { onRemove: props.onRemove })}
      />
      <UnlockSheet
        row={unlocking}
        view={unlockingRow ? viewOf(unlockingRow) : null}
        renderMark={(row, view) => <RowMark row={row} view={view} />}
        onClose={() => setUnlocking(null)}
        {...(props.openAllPasskey && { openAll: props.openAllPasskey })}
        {...(props.onMigrate && { onMigrate: props.onMigrate })}
        {...(props.onUnlockBox && { onUnlockBox: props.onUnlockBox })}
      />
    </>,
  );
}

/** The person's Whombat Home boxes on this phone, each opening on its own pages. */
function useManageHomes(props: Pick<ManageWhombatsProps, 'ownHomes'>, locale: string): ManageHomeRow[] {
  const store = props.ownHomes ?? null;
  const subscribe = useCallback((listener: () => void) => store?.subscribe(listener) ?? (() => {}), [store]);
  const read = () => store?.list() ?? NO_OWN_HOMES;
  const own = useSyncExternalStore(subscribe, read, read);
  return manageHomeRows({ own, app: 'phone', locale });
}

/** The Home boxes this phone joined itself, under YOUR HOMES, each opening on its own pages (no Whombat here). */
export function OwnHomes({ store, onOpen }: { store: OwnHomeBoxStore; onOpen: (box: string) => void }) {
  const { rawLocale } = useI18n();
  const homes = useManageHomes({ ownHomes: store }, rawLocale);
  return (
    <YourHomes
      homes={homes}
      onOpen={(home) => home.opens && onOpen(home.box)}
      onRemove={async (home) => {
        store.remove(home.box);
        return [];
      }}
    />
  );
}

/**
 * The person's Whombat Home boxes after the Whombats, under YOUR HOMES as the name menu lists them: each with its house
 * and state dot, its name and its line (“On your home network”, “Through Burrow HQ”, “Waiting for the owner’s yes”). A
 * tap opens it on its own pages; a join still waiting, or a home nothing reaches, has nothing to open.
 * Its ⋯ has Remove, asked first, which works on a home that is gone or out of reach too.
 */
function YourHomes({
  homes,
  onOpen,
  onRemove,
}: {
  homes: readonly ManageHomeRow[];
  onOpen: (home: ManageHomeRow) => void;
  /** Resolves to the Whombats that couldn't unlink it now. */
  onRemove: (home: ManageHomeRow) => Promise<string[]>;
}) {
  const theme = useTheme();
  const { rawLocale } = useI18n();
  const [removing, setRemoving] = useState<ManageHomeRow | null>(null);
  if (homes.length === 0) return null;
  const words = homeBoxAppWords(rawLocale).manage;
  return (
    <View style={{ gap: 10 }}>
      <Text
        size={11}
        weight={500}
        mono
        tracking={0.05}
        color={theme.colors.mut}
        accessibilityRole="header"
        style={{ paddingHorizontal: 2 }}
      >
        {homeBoxAppWords(rawLocale).menu.kicker}
      </Text>
      <View
        style={{
          borderRadius: 16,
          borderWidth: 1,
          borderColor: theme.colors.line,
          backgroundColor: theme.colors.sf,
          overflow: 'hidden',
        }}
      >
        {homes.map((home, i) => (
          <View
            key={home.box}
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              paddingRight: 6,
              borderTopWidth: i === 0 ? 0 : 1,
              borderTopColor: theme.colors.line,
            }}
          >
            <Touchable
              onPress={() => onOpen(home)}
              disabled={!home.opens}
              feedback="wash"
              accessibilityRole="button"
              accessibilityState={{ disabled: !home.opens }}
              accessibilityLabel={home.label}
              testID={`manage-home-${home.box}`}
              style={{
                flex: 1,
                minHeight: 72,
                flexDirection: 'row',
                alignItems: 'center',
                gap: 14,
                padding: 14,
                paddingRight: 8,
              }}
            >
              <HomeMark size={44} dot={home.dot} ring={theme.colors.sf} />
              <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
                <Text size={15.5} weight={600} numberOfLines={1}>
                  {home.name}
                </Text>
                <Text size={13.5} color={theme.colors.mut} numberOfLines={1}>
                  {home.line}
                </Text>
              </View>
              {home.opens ? <ArrowRight size={15} color={theme.colors.mut} strokeWidth={2} /> : null}
            </Touchable>
            {home.kept || home.linkedBy.length > 0 ? (
              <MoreButton
                spec={plainMenu(
                  [[{ id: 'remove', title: words.remove, icon: 'trash', destructive: true }]],
                  home.name,
                )}
                label={fillWords(words.more, { home: home.name })}
                onPick={(id) => id === 'remove' && setRemoving(home)}
                face={<Ellipsis size={17} color={theme.colors.mut} strokeWidth={2} />}
              />
            ) : null}
          </View>
        ))}
      </View>
      <RemoveHomeSheet home={removing} onClose={() => setRemoving(null)} onRemove={onRemove} />
    </View>
  );
}

/** Remove, asked first: says which Whombat couldn't unlink it while that one is offline. */
function RemoveHomeSheet({
  home,
  onClose,
  onRemove,
}: {
  home: ManageHomeRow | null;
  onClose: () => void;
  onRemove: (home: ManageHomeRow) => Promise<string[]>;
}) {
  const theme = useTheme();
  const { rawLocale } = useI18n();
  const w = homeBoxAppWords(rawLocale).manage;
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const close = () => {
    if (busy) return;
    setProblem(null);
    onClose();
  };
  const yes = async () => {
    if (!home) return;
    setBusy(true);
    setProblem(null);
    const left = await onRemove(home);
    setBusy(false);
    if (left.length > 0) setProblem(fillWords(w.removeAway, { whombats: left.join(', ') }));
    else onClose();
  };
  const question = home ? fillWords(w.removeConfirm, { home: home.name }) : '';
  return (
    <Sheet visible={home !== null} onClose={close} label={question} surface="sf" maxHeight="60%">
      <View style={{ paddingHorizontal: 20, paddingTop: 6, paddingBottom: 12, gap: 12 }}>
        <Text size={15.5} lh={1.5} color={theme.colors.ink2}>
          {question}
        </Text>
        <ErrorLine text={problem} />
        <View style={{ gap: 10, marginTop: 6 }}>
          <Button label={busy ? w.removing : w.removeIt} size="lg" busy={busy} onPress={() => void yes()} />
          <Button label={w.cancel} variant="quiet" size="lg" onPress={close} />
        </View>
      </View>
    </Sheet>
  );
}

type Theme = ReturnType<typeof useTheme>;

function toneColor(theme: Theme, tone: 'ok' | 'warn' | 'bad' | 'mut'): string {
  return tone === 'ok'
    ? theme.colors.ok
    : tone === 'warn'
      ? theme.colors.warn
      : tone === 'bad'
        ? theme.colors.bad
        : theme.colors.mut;
}

function Intro({ title, sub }: { title: string; sub: string }) {
  const theme = useTheme();
  return (
    <View style={{ gap: 10 }}>
      <Text size={30} weight={700} tracking={-0.02} lh={1.1} accessibilityRole="header">
        {title}
      </Text>
      <Text size={15.5} lh={1.55} color={theme.colors.ink2}>
        {sub}
      </Text>
    </View>
  );
}

function accentOf(k: KnownAppliance | null) {
  return k?.purpose || k?.accent
    ? burrowAccentOf({ purpose: k.purpose ?? null, accent: k.accent ?? null })
    : null;
}

/** The Whombat's mark as the name menu draws it, larger: its letter on its colour, the dot for its state, its agent. */
function RowMark({ row, view }: { row: HomeRow; view: PhoneRowView }) {
  const theme = useTheme();
  const k = row.known;
  if (row.kind === 'homebox')
    return <HomeMark size={44} dot={view.online ? 'on' : 'off'} ring={theme.colors.sf} />;
  return (
    <Mark
      name={row.name}
      accent={accentOf(k)}
      size={44}
      soft
      online={view.online}
      agent={k ? sheetAgentOf(k.assistantName, k.assistantLook) : null}
      ring={theme.colors.sf}
    />
  );
}

/** The Whombat as the name menu draws it, larger: its mark, its name (Opened last), its line and its purpose. */
function RowFace({ row, view }: { row: HomeRow; view: PhoneRowView }) {
  const theme = useTheme();
  const { rawLocale } = useI18n();
  const w = homeText(rawLocale);
  const k = row.known;
  const accent = accentOf(k);
  const purpose = k?.purpose ? unifiedWords(rawLocale).purposes[k.purpose].label : null;
  const spoken = [row.name, row.openedLast ? w.openedLast : null, view.line.text, row.host]
    .filter(Boolean)
    .join(', ');
  return (
    <View
      accessible
      accessibilityLabel={spoken}
      style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 14 }}
    >
      <RowMark row={row} view={view} />
      <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
        <View
          style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 8, rowGap: 6 }}
        >
          <Text
            size={15.5}
            weight={600}
            numberOfLines={1}
            color={row.retired ? theme.colors.mut : theme.colors.ink}
          >
            {row.name}
          </Text>
          {row.openedLast ? (
            <View
              style={{
                paddingVertical: 1,
                paddingHorizontal: 6,
                borderRadius: 6,
                borderWidth: 1,
                borderColor: theme.colors.line2,
              }}
            >
              <Text size={11} weight={500} mono color={theme.colors.mut}>
                {w.openedLast}
              </Text>
            </View>
          ) : null}
        </View>
        {view.line.text || row.host ? (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, minWidth: 0 }}>
            {view.line.text ? (
              <Text
                size={13.5}
                color={theme.colors.mut}
                numberOfLines={1}
                style={{ flexShrink: 0, maxWidth: '100%' }}
              >
                {view.line.text}
              </Text>
            ) : null}
            {view.line.text && row.host ? (
              <Text size={13.5} color={theme.colors.mut}>
                ·
              </Text>
            ) : null}
            {row.host ? (
              <Text size={12.5} mono color={theme.colors.mut} numberOfLines={1} style={{ flexShrink: 1 }}>
                {row.host}
              </Text>
            ) : null}
          </View>
        ) : null}
        {purpose && !row.retired ? (
          <View style={{ flexDirection: 'row', marginTop: 3 }}>
            <PurposePill label={purpose} color={whombatAccentColor(accent, theme)} />
          </View>
        ) : null}
      </View>
    </View>
  );
}

/** Its purpose on a wash of its colour. */
function PurposePill({ label, color }: { label: string; color: string }) {
  return (
    <View
      style={{
        paddingVertical: 2,
        paddingHorizontal: 8,
        borderRadius: 999,
        borderWidth: 1,
        borderColor: tint(color, 0.3),
        backgroundColor: tint(color, 0.14),
      }}
    >
      <Text size={12} weight={500} color={color}>
        {label}
      </Text>
    </View>
  );
}

/** The row's own buttons, under its words: Settings, Open (or Let this phone in) and ⋯; a retired one's Forget. */
function RowButtons({
  row,
  view,
  lead,
  onOpen,
  onUnlock,
  onClaim,
  onForget,
  onPick,
}: {
  row: HomeRow;
  view: PhoneRowView;
  lead: boolean;
  onOpen: (path?: string) => void;
  onUnlock: () => void;
  onClaim: () => void;
  onForget: () => void;
  onPick: (id: string) => void;
}) {
  const theme = useTheme();
  const { rawLocale } = useI18n();
  const w = homeText(rawLocale);
  const phone = w.device('phone');
  const { actions } = view;
  if (row.retired)
    return actions.forget ? (
      <View style={{ flexDirection: 'row', justifyContent: 'flex-end' }}>
        <RowButton label={w.forget} spoken={w.forgetName(row.name)} onPress={onForget} />
      </View>
    ) : null;
  const menu = rowMenuSpec(row.name, actions, rawLocale);
  const words = unifiedWords(rawLocale).signIn;
  if (!actions.settings && !actions.open && !actions.letIn && !actions.unlock && !actions.claim && !menu)
    return null;
  return (
    <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: 8 }}>
      {actions.settings ? (
        <Touchable
          onPress={() => onOpen(SETTINGS_PATH)}
          feedback="wash"
          ringRadius={10}
          accessibilityRole="button"
          accessibilityLabel={w.settingsName(row.name)}
          style={squareButton(theme)}
        >
          <Settings2 size={17} color={theme.colors.ink} strokeWidth={2} />
        </Touchable>
      ) : null}
      {actions.unlock ? (
        <RowButton
          label={words.unlock}
          spoken={words.unlockName(row.name)}
          icon={KeyRound}
          primary={lead}
          grow
          onPress={onUnlock}
          testID={`manage-unlock-${row.device}`}
        />
      ) : actions.claim ? (
        <RowButton
          label={w.homeBox.claim}
          grow
          arrow
          onPress={onClaim}
          testID={`manage-claim-${row.device}`}
        />
      ) : actions.letIn ? (
        <RowButton label={phone.letIn} spoken={phone.letInName(row.name)} grow onPress={() => onOpen()} />
      ) : actions.open ? (
        <RowButton
          label={w.open}
          spoken={w.openName(row.name)}
          primary={lead}
          grow
          arrow
          onPress={() => onOpen()}
        />
      ) : null}
      {menu ? <MoreButton spec={menu} label={w.more(row.name)} onPick={onPick} /> : null}
    </View>
  );
}

function squareButton(theme: Theme) {
  return {
    width: 44,
    height: 44,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: theme.colors.line2,
    alignItems: 'center',
    justifyContent: 'center',
  } as const;
}

/** A ⋯ (44dp): iOS's own menu from the button on iPhone, the same choices in a sheet elsewhere. */
function MoreButton({
  spec,
  label,
  onPick,
  face,
}: {
  spec: NativeMenuSpec;
  label: string;
  onPick: (id: string) => void;
  face?: ReactNode;
}) {
  const theme = useTheme();
  const [open, setOpen] = useState(false);
  const box = face
    ? ({ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' } as const)
    : squareButton(theme);
  const look = face ?? <Ellipsis size={17} color={theme.colors.mut} strokeWidth={2} />;
  if (hasNativeMenu)
    return (
      <NativeMenu spec={spec} onPick={onPick} trigger="tap" label={label} style={box}>
        <View style={box}>{look}</View>
      </NativeMenu>
    );
  return (
    <>
      <Touchable
        onPress={() => setOpen(true)}
        feedback="wash"
        ringRadius={10}
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityState={{ expanded: open }}
        style={box}
      >
        {look}
      </Touchable>
      <MenuSheet
        spec={open ? spec : null}
        visible={open}
        label={label}
        onClose={() => setOpen(false)}
        onPick={onPick}
      />
    </>
  );
}

/** The account's button at the top: its initial; its menu has Account and billing (not on iPhone) and Sign out. */
function AccountButton({ you }: { you: NonNullable<ManageWhombatsProps['you']> }) {
  const theme = useTheme();
  const { rawLocale } = useI18n();
  const w = homeText(rawLocale).menu;
  const spec = accountMenuSpec(you.email, { billing: you.onBilling !== undefined }, rawLocale);
  const face = (
    <View style={{ padding: 3, borderRadius: 999, borderWidth: 1, borderColor: theme.colors.line }}>
      <HumanAvatar initials={accountInitial(you)} size={28} />
    </View>
  );
  return (
    <MoreButton
      spec={spec}
      label={w.label(you.email)}
      face={face}
      onPick={(id) => {
        const picked = accountPickOf(id);
        if (picked === 'account') you.onBilling?.();
        else if (picked === 'signOut') you.onSignOut();
      }}
    />
  );
}

/** A Whombat's name typed in its row, beside its mark: Save takes it to the Whombat, Cancel leaves it as it was. */
function RowRename({
  row,
  view,
  onSave,
  onClose,
}: {
  row: HomeRow;
  view: PhoneRowView;
  onSave: (typed: string) => Promise<string | null>;
  onClose: () => void;
}) {
  const theme = useTheme();
  const { rawLocale } = useI18n();
  const w = homeText(rawLocale).rename;
  const [typed, setTyped] = useState(row.name);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const metrics = textMetrics({ size: 15, family: 'sans' });
  const save = async () => {
    if (busy) return;
    setBusy(true);
    setProblem(null);
    const failed = await onSave(typed);
    setBusy(false);
    if (failed) setProblem(failed);
    else onClose();
  };
  return (
    <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 14 }}>
      <RowMark row={row} view={view} />
      <View style={{ flex: 1, minWidth: 0, gap: 8 }}>
        <Text size={11} weight={500} mono tracking={0.05} color={theme.colors.mut}>
          {w.label.toUpperCase()}
        </Text>
        {/* The field's focus ring: a wash of the brand colour around its border. */}
        <View
          style={{
            padding: 3,
            margin: -3,
            borderRadius: 15,
            backgroundColor: tint(theme.colors.brand, 0.22),
          }}
        >
          <TextInput
            value={typed}
            onChangeText={(v) => {
              setTyped(v);
              setProblem(null);
            }}
            accessibilityLabel={w.labelFor(row.name)}
            placeholder={w.placeholder}
            placeholderTextColor={theme.colors.placeholder}
            selectionColor={theme.colors.brand}
            autoFocus
            selectTextOnFocus
            autoCapitalize="words"
            returnKeyType="done"
            editable={!busy}
            onSubmitEditing={() => void save()}
            style={{
              minHeight: 44,
              paddingHorizontal: 12,
              borderRadius: 12,
              borderWidth: 1,
              borderColor: theme.colors.brand,
              backgroundColor: theme.colors.bg,
              color: theme.colors.ink,
              fontFamily: metrics.fontFamily,
              fontSize: metrics.fontSize,
              includeFontPadding: false,
            }}
          />
        </View>
        <ErrorLine text={problem} />
        <View style={{ flexDirection: 'row', gap: 8 }}>
          <RowButton label={busy ? w.saving : w.save} primary busy={busy} onPress={() => void save()} />
          <RowButton label={w.cancel} quiet onPress={onClose} />
        </View>
      </View>
    </View>
  );
}

/** Add a Whombat: the one way to add one, on a dashed row. */
function AddRow({ onPress }: { onPress: () => void }) {
  const theme = useTheme();
  const { rawLocale } = useI18n();
  const w = homeText(rawLocale);
  return (
    <Touchable
      onPress={onPress}
      feedback="wash"
      ringRadius={16}
      accessibilityRole="button"
      accessibilityLabel={w.add}
      accessibilityHint={w.addHint}
      style={{
        minHeight: 70,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 14,
        paddingVertical: 13,
        paddingHorizontal: 18,
        borderRadius: 16,
        borderWidth: 1.5,
        borderStyle: 'dashed',
        borderColor: theme.colors.line2,
      }}
    >
      <View
        style={{
          width: 44,
          height: 44,
          borderRadius: 22,
          borderWidth: 1,
          borderColor: theme.colors.line2,
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        <Plus size={18} color={theme.colors.ink2} strokeWidth={2} />
      </View>
      <View style={{ flex: 1, gap: 2 }}>
        <Text size={15} weight={500}>
          {w.add}
        </Text>
        <Text size={13} color={theme.colors.mut}>
          {w.addHint}
        </Text>
      </View>
    </Touchable>
  );
}

/** “Add a Whombat Home”: the same dashed row as adding a Whombat, for a person with no Whombat yet. */
function AddHomeRow({ onPress }: { onPress: () => void }) {
  const theme = useTheme();
  const { rawLocale } = useI18n();
  const s = homeBoxAppWords(rawLocale).standalone.phone;
  return (
    <Touchable
      onPress={onPress}
      feedback="wash"
      ringRadius={16}
      accessibilityRole="button"
      accessibilityLabel={s.addHome}
      accessibilityHint={s.addHomeLine}
      testID="manage-add-home"
      style={{
        minHeight: 70,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 14,
        paddingVertical: 13,
        paddingHorizontal: 18,
        borderRadius: 16,
        borderWidth: 1.5,
        borderStyle: 'dashed',
        borderColor: theme.colors.line2,
      }}
    >
      <HomeMark size={44} />
      <View style={{ flex: 1, gap: 2 }}>
        <Text size={15} weight={500}>
          {s.addHome}
        </Text>
        <Text size={13} color={theme.colors.mut}>
          {s.addHomeLine}
        </Text>
      </View>
    </Touchable>
  );
}

/** Account and billing: the account site's page, in the browser. */
function BillingLink({ label, onPress }: { label: string; onPress: () => void }) {
  const theme = useTheme();
  return (
    <Touchable
      onPress={onPress}
      feedback="fade"
      ringRadius={8}
      accessibilityRole="link"
      accessibilityLabel={label}
      style={{ minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 6 }}
    >
      <Text size={13.5} weight={600} color={theme.colors.brand}>
        {label}
      </Text>
      <ArrowRight size={15} color={theme.colors.brand} strokeWidth={2} />
    </Touchable>
  );
}

/** Asked first: forgetting a Whombat on this phone, or taking it out of Whombat Link. */
function AskSheet({
  asking,
  onClose,
  onForget,
  onRemove,
}: {
  asking: Asking | null;
  onClose: () => void;
  onForget: (row: HomeRow) => void;
  onRemove?: (device: string) => Promise<string | null>;
}) {
  const theme = useTheme();
  const { rawLocale } = useI18n();
  const w = homeText(rawLocale);
  const link = whombatLinkText(rawLocale);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const close = () => {
    if (busy) return;
    setProblem(null);
    onClose();
  };
  const row = asking?.row ?? null;
  const forget = asking?.kind === 'forget';
  const yes = async () => {
    if (!row) return;
    if (forget) {
      onForget(row);
      return close();
    }
    if (!onRemove) return;
    setBusy(true);
    setProblem(null);
    const failed = await onRemove(row.device);
    setBusy(false);
    if (failed) setProblem(failed);
    else onClose();
  };
  const question = row
    ? forget
      ? w.device('phone').forgetConfirm(row.name)
      : link.removeConfirm(row.name)
    : '';
  return (
    <Sheet visible={asking !== null} onClose={close} label={question} surface="sf" maxHeight="60%">
      <View style={{ paddingHorizontal: 20, paddingTop: 6, paddingBottom: 12, gap: 12 }}>
        <Text size={15.5} lh={1.5} color={theme.colors.ink2}>
          {question}
        </Text>
        <ErrorLine text={problem} />
        <View style={{ gap: 10, marginTop: 6 }}>
          <Button
            label={forget ? w.forgetIt : busy ? link.removing : link.removeIt}
            size="lg"
            busy={busy}
            onPress={() => void yes()}
          />
          <Button label={forget ? w.rename.cancel : link.cancel} variant="quiet" size="lg" onPress={close} />
        </View>
      </View>
    </Sheet>
  );
}
