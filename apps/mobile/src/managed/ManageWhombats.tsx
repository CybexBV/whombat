/**
 * Where Your Whombats gets what it shows on the phone, and what its buttons do. Signed in to an account
 * (`AccountWhombats`): the account's Whombat Link and its older organization's list from control, and the Whombats this
 * phone keeps in both its registries (the account's, and the ones it joined with a link or its passkey). Without an
 * account (`JoinedWhombats`): the joined ones alone. A Whombat opens through the registry that keeps it; one this phone
 * isn't let in to yet is let in first (its pairing, its setup, or at its own address).
 */
import { homeBoxEntries } from '@whombat/client/home-box/v2';
import {
  type HomeAppApi,
  type OwnHomeBox,
  ownHomeBoxOfLinked,
  ownLinkHostOf,
} from '@whombat/client/home-box-app';
import {
  type ApplianceRegistry,
  type ApplianceSummary,
  accountSiteUrl,
  type ControlSession,
  forgetAppliance,
  type GoneReason,
  goneNotice,
  type KnownAppliance,
  knownFor,
  type LinkAccount,
  type LinkedBox,
  linkAccountErrorText,
  linkBoxClaimUrl,
  linkNotice,
  linkWhombatLine,
  type NearbyClaimStep,
  nearbyClaimStep,
  PasskeyCancelled,
  type PersonalSignIn,
  personalPasskeyProblem,
  renameErrorText,
  whombatLinkText,
  type YourKeyHint,
} from '@whombat/client/managed';
import type { HeldHomeSession } from '@whombat/client/managed/react';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { BackHandler, Linking } from 'react-native';
import { WhombatLive } from '../../modules/whombat-live';
import { holdHomeBox } from '../homeBoxApp/held';
import type { HomeOnlyStart } from '../homeBoxApp/homeOnly';
import { nativeHomeDevice } from '../homeBoxApp/native';
import { forgetHomePhonePush } from '../homeBoxApp/notify';
import { connectHomeBox } from '../homeBoxApp/scope';
import { useI18n } from '../i18n';
import { type BoxAddress, COMMUNITY_ORG, readBoxAddress } from './community';
import { connectJoinedAppliance, connectManagedAppliance } from './connectAppliance';
import { managedCopy } from './copy';
import type { EndpointKey, ManagedEnvironment } from './env';
import { HomeOnlyPages } from './HomeOnlyPages';
import { ManageWhombatsScreen } from './ManageWhombatsScreen';
import { MobileDirectEnroll, type MobileDirectEnrollIntent } from './MobileDirectEnroll';
import { openAllWithMobilePasskey } from './MobilePersonalSignIn';
import { lastOpenedOf, NO_LINK_ACCOUNT, nothingToList, type RowOpenWay } from './manageWhombats';
import { PASSKEYS } from './passkeyEnv';
import { pushStore } from './usePush';
import { OFFER_LINK } from './useReach';
import { YourPasskeyProgressScreen, YourPasskeyResultScreen } from './YourPasskey';
import { personalOutcomeRows, personalSignInSummary } from './yourPasskey';

/** The Whombats this phone joined without the account (its community registry), and how the app opens them. */
export interface JoinedWays {
  registry: ApplianceRegistry;
  /** Opens one (at `path` in it when given). */
  open(device: string, path?: string): void;
  /** Lets this phone in at a Whombat Link box's own address; this page comes back afterwards. */
  joinAt(address: BoxAddress): void;
  /** A link or QR code from another of the person's devices: the joined Whombats' way to add one. */
  join(): void;
}

/** This phone forgets a Whombat: its record, its push handle and any home-screen status. */
export function forgetOnPhone(registry: ApplianceRegistry, device: string): void {
  registry.remove(device);
  // Only tidying the local list: a keystore that refuses changes nothing.
  void forgetAppliance(pushStore, device).catch(() => {});
  void WhombatLive.clearStatusWidget(device).catch(() => {});
}

const isJoined = (k: KnownAppliance) => k.orgId === COMMUNITY_ORG;

/**
 * Manage's session to a home this phone keeps: the same one its pages share when they open over Manage, trying the
 * ways this phone's record of it lists at each try (its home network, then its own Link).
 */
export function holdPhoneHome(home: OwnHomeBox, locale: () => string): HeldHomeSession {
  const device = nativeHomeDevice();
  const latest = {
    get current() {
      const now = device.own.list().find((b) => b.box === home.box) ?? home;
      return { entry: homeBoxEntries({ own: [now], app: 'phone' })[0] ?? null, locale: locale() };
    },
  };
  const held = holdHomeBox(home.box, () => connectHomeBox(home.box, device, latest));
  return { connection: held.connection, release: () => held.release() };
}

/** What forgetting a home stops on this phone besides its record, as the home's own Forget does. */
export async function tidyPhoneHome(box: string, api: HomeAppApi | null): Promise<void> {
  void WhombatLive.clearHomeWidget(box).catch(() => {});
  // Who's home stops going to it too (loaded only now: it brings in the phone's location).
  void (require('../homePresence/runtime') as typeof import('../homePresence/runtime'))
    .homeGeofence()
    .stop(box)
    .catch(() => {});
  if (api) await forgetHomePhonePush(nativeHomeDevice().push, api, box);
}

/** The phone's own ways for Manage's homes, in the app's language. */
function usePhoneHomes(locale: string) {
  const latest = useRef(locale);
  latest.current = locale;
  const holdHome = useCallback((home: OwnHomeBox) => holdPhoneHome(home, () => latest.current), []);
  return { holdHome, tidyHome: tidyPhoneHome };
}

export function AccountWhombats({
  env,
  keyPair,
  cloud,
  orgId,
  registry,
  joined,
  gone,
  note,
  onOpenDirectory,
  onOpenKnown,
  onOpenHome,
  onMigrate,
  onForgotten,
  onClaim,
  onDeleteAccount,
  onSignOut,
}: {
  env: ManagedEnvironment;
  keyPair: EndpointKey;
  cloud: ControlSession;
  orgId: string;
  /** The account's registry on this phone. */
  registry: ApplianceRegistry;
  joined: JoinedWays;
  /** Why the page opened in place of a Whombat (retired, or not this account's any more). */
  gone: { device: string; reason: GoneReason; name: string | null } | null;
  /** What the page says after a passkey that couldn't open a Whombat. */
  note: string | null;
  /** An older organization's Whombat: checked against this phone's pin, then opened or let in. */
  onOpenDirectory: (appliance: ApplianceSummary, path?: string) => void;
  /** A Whombat the account's registry keeps: opened, or its pairing. */
  onOpenKnown: (known: KnownAppliance, path?: string) => void;
  /** Opens a Whombat Home box's own pages (or Add a Whombat Home). */
  onOpenHome?: (start: HomeOnlyStart) => void;
  /** Opens the guided 4-step passkey setup / migration wizard. */
  onMigrate?: () => void;
  onForgotten: () => void;
  /** Claim a Whombat, with what was found on this network already when there was one. */
  onClaim: (found: NearbyClaimStep | null) => void;
  onDeleteAccount: () => void;
  onSignOut: () => void;
}) {
  const { rawLocale } = useI18n();
  const phoneHomes = usePhoneHomes(rawLocale);
  const [account, setAccount] = useState<LinkAccount | null | 'error'>(null);
  const [hosted, setHosted] = useState<ApplianceSummary[] | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [lookingNearby, setLookingNearby] = useState(false);
  const [yourKey, setYourKey] = useState<YourKeyHint | null | undefined>(undefined);
  const [accountPasskeys, setAccountPasskeys] = useState<number | null>(null);
  const [passkeyBusy, setPasskeyBusy] = useState(false);
  const [passkeyStep, setPasskeyStep] = useState<'signing_in' | 'opening' | null>(null);
  const [passkeyError, setPasskeyError] = useState<string | null>(null);
  const [personalResult, setPersonalResult] = useState<{
    result: PersonalSignIn;
    open: string | null;
    homes: string[];
  } | null>(null);
  const [inlineEnroll, setInlineEnroll] = useState<MobileDirectEnrollIntent | null>(null);
  const [, bump] = useState(0);
  const live = useRef(true);
  useEffect(
    () => () => {
      live.current = false;
    },
    [],
  );

  const ownStore = nativeHomeDevice().own;
  const subscribeOwn = useCallback((listener: () => void) => ownStore.subscribe(listener), [ownStore]);
  const readOwn = useCallback(() => ownStore.list(), [ownStore]);
  const ownList = useSyncExternalStore(subscribeOwn, readOwn, readOwn);

  const unreachable = managedCopy(rawLocale).signIn.unreachable;
  const load = useCallback(async () => {
    const [link, list, keyHint, passkeys] = await Promise.allSettled([
      // A control from before Whombat Link has no Link to ask: the older organization's list alone.
      env.control.linkAccount ? env.control.linkAccount() : Promise.resolve(NO_LINK_ACCOUNT),
      env.control.appliances(orgId),
      env.control.yourKey ? env.control.yourKey().then((k) => k ?? null) : Promise.resolve(undefined),
      env.control.passkeys().then((rows) => rows.length),
    ]);
    if (!live.current) return;
    setAccount(link.status === 'fulfilled' ? link.value : 'error');
    if (list.status === 'fulfilled') {
      setHosted(list.value);
      setListError(null);
    } else {
      setHosted((h) => h ?? []);
      setListError(unreachable);
    }
    setYourKey(keyHint.status === 'fulfilled' ? keyHint.value : undefined);
    setAccountPasskeys(passkeys.status === 'fulfilled' ? passkeys.value : null);
  }, [env, orgId, unreachable]);
  useEffect(() => {
    void load();
  }, [load]);
  const refresh = () => {
    setRefreshing(true);
    void load().finally(() => live.current && setRefreshing(false));
  };

  const linked = account && account !== 'error' ? account : null;
  // A Home box found by its address alone keeps its device id from now on, so it is still found after a rename.
  useEffect(() => {
    if (!linked) return;
    for (const box of linked.boxes) {
      if (box.kind !== 'homebox') continue;
      const rec = ownHomeBoxOfLinked(ownList, box);
      const host = ownLinkHostOf(box.host);
      if (rec && (!rec.device || (host && rec.host !== host))) {
        ownStore.put({ ...rec, device: box.device, ...(host ? { host } : {}) });
      }
    }
  }, [linked, ownList, ownStore]);

  const known = [...registry.list(), ...joined.registry.list()];
  const enrolledList = known.filter((k) => k.enrolled);
  const registryOf = (k: KnownAppliance) => (isJoined(k) ? joined.registry : registry);

  const homeKeyOf = useCallback((box: LinkedBox) => ownHomeBoxOfLinked(ownList, box)?.box ?? null, [ownList]);
  const linkBoxes = linked?.boxes ?? [];
  const hasUnenrolledLinkBox =
    Boolean(PASSKEYS) &&
    linkBoxes.some((b) =>
      b.kind === 'homebox'
        ? !homeKeyOf(b) && !linkBoxClaimUrl(b) && linkWhombatLine(b).opens
        : !knownFor(enrolledList, b.device, b.host),
    );
  const hasEnrolledHere = enrolledList.length > 0 || ownList.length > 0;
  const needsMigration =
    Boolean(onMigrate && PASSKEYS && linkBoxes.length > 0 && yourKey === null) &&
    (hasUnenrolledLinkBox || hasEnrolledHere);
  const firstPasskey = needsMigration && accountPasskeys === 0 && !hasEnrolledHere;

  const enterUnlocked = useCallback(
    (openDevice: string | null, homes: readonly string[]) => {
      if (openDevice) {
        const k = registry.get(openDevice);
        if (k) {
          joined.registry.setLastUsed(null);
          onOpenKnown(k);
          return;
        }
      }
      if (homes[0] && onOpenHome) {
        onOpenHome({ screen: 'box', box: homes[0] });
      }
    },
    [joined.registry, onOpenHome, onOpenKnown, registry],
  );

  const runOpenAll = useCallback(async () => {
    if (passkeyBusy) return;
    setPasskeyBusy(true);
    setPasskeyError(null);
    try {
      const { result, kept } = await openAllWithMobilePasskey({
        env,
        keyPair,
        registry,
        orgId,
        linkBoxes,
        locale: rawLocale,
        onStep: (step) => {
          if (live.current) setPasskeyStep(step);
        },
      });
      if (!live.current) return;
      bump((n) => n + 1);
      if (kept.needsResult) {
        setPersonalResult({ result, open: kept.open, homes: kept.homes });
      } else {
        enterUnlocked(kept.open, kept.homes);
      }
    } catch (error) {
      if (!live.current) return;
      if (!(error instanceof PasskeyCancelled)) {
        setPasskeyError(personalPasskeyProblem(error, rawLocale));
      }
    } finally {
      if (live.current) {
        setPasskeyStep(null);
        setPasskeyBusy(false);
      }
    }
  }, [enterUnlocked, env, keyPair, linkBoxes, orgId, passkeyBusy, rawLocale, registry]);

  // Nothing to list at all: look for a Whombat on this network first, and claim it straight away when there is one.
  // Once per visit; what was found goes to the claim, so it doesn't ask again.
  const lookedNearby = useRef(false);
  // A person with homes on this phone has something to list: the page doesn't go looking for a Whombat to claim.
  const empty = nothingToList(linked, hosted, known) && ownList.length === 0;
  useEffect(() => {
    if (!empty || lookedNearby.current) return;
    lookedNearby.current = true;
    setLookingNearby(true);
    env.control
      .nearbyClaims(orgId)
      .then(
        (boxes) => {
          if (boxes.length > 0 && live.current) onClaim(nearbyClaimStep(boxes));
        },
        // Not found or not reachable: the page says how to add one.
        () => {},
      )
      .finally(() => live.current && setLookingNearby(false));
  }, [empty, env, orgId, onClaim]);

  // Once the list is there, by the directory's name (a Whombat claimed here has none in this phone's record).
  const notice =
    gone && (hosted || listError)
      ? goneNotice(gone.reason, hosted?.find((a) => a.device === gone.device)?.name ?? gone.name)
      : (note ?? (OFFER_LINK && linked ? linkNotice(linked, undefined, rawLocale) : null));

  const open = (way: NonNullable<RowOpenWay>, path?: string) => {
    if (way.kind === 'home') {
      onOpenHome?.({ screen: 'box', box: way.box });
      return;
    }
    if (way.kind === 'claimHome') {
      onOpenHome?.({ screen: 'add' });
      return;
    }
    if (way.kind === 'unlock') return;
    if (way.kind === 'address') {
      const address = readBoxAddress(way.host);
      if (address) joined.joinAt(address);
      return;
    }
    if (way.kind === 'known' && isJoined(way.known)) return joined.open(way.known.device, path);
    // The account's Whombat opens at the next start too, not the joined one opened before it.
    joined.registry.setLastUsed(null);
    if (way.kind === 'directory') onOpenDirectory(way.appliance, path);
    else onOpenKnown(way.known, path);
  };

  if (inlineEnroll) {
    return (
      <MobileDirectEnroll
        env={env}
        orgId={orgId}
        keyPair={keyPair}
        registry={registry}
        intent={inlineEnroll}
        onEnrolled={(device) => {
          setInlineEnroll(null);
          bump((n) => n + 1);
          const enrolled = registry.get(device);
          if (enrolled) {
            joined.registry.setLastUsed(null);
            onOpenKnown(enrolled);
          }
        }}
        onBack={() => setInlineEnroll(null)}
      />
    );
  }

  if (passkeyStep === 'opening') {
    return <YourPasskeyProgressScreen step="opening" />;
  }

  if (personalResult) {
    const { result, open: openDevice, homes: openedHomes } = personalResult;
    const summary = personalSignInSummary(result.outcomes, rawLocale);
    const nameOf = (peer: string) =>
      registry.list().find((a) => a.peerId === peer)?.name ??
      registry.get(peer)?.name ??
      ownStore.list().find((b) => b.box === peer)?.name;
    const canContinue = Boolean(openDevice || (openedHomes[0] && onOpenHome));
    return (
      <YourPasskeyResultScreen
        title={summary.title}
        text={summary.text}
        rows={personalOutcomeRows(result.outcomes, nameOf, rawLocale)}
        onContinue={
          canContinue
            ? () => {
                setPersonalResult(null);
                enterUnlocked(openDevice, openedHomes);
              }
            : null
        }
        onAgain={async () => {
          setPersonalResult(null);
          await runOpenAll();
        }}
        onOtherWay={() => setPersonalResult(null)}
      />
    );
  }

  return (
    <ManageWhombatsScreen
      account={account}
      hosted={lookingNearby ? null : hosted}
      known={known}
      lastOpened={lastOpenedOf(joined.registry.lastUsed(), registry.lastUsed())}
      notice={notice}
      error={listError}
      refreshing={refreshing}
      onRefresh={refresh}
      joined={isJoined}
      connect={(k) =>
        isJoined(k)
          ? connectJoinedAppliance(env, joined.registry, keyPair, k)
          : connectManagedAppliance(env, registry, keyPair, k)
      }
      onOpen={open}
      onForget={(k) => {
        forgetOnPhone(registryOf(k), k.device);
        onForgotten();
        bump((n) => n + 1);
      }}
      onNamed={(k, name) => {
        const r = registryOf(k);
        const now = r.get(k.device);
        if (now) r.put({ ...now, name });
        bump((n) => n + 1);
      }}
      onRenameDirectory={async (a, name) => {
        try {
          const named = await env.control.renameAppliance({ orgId, device: a.device, name });
          setHosted((list) => list?.map((x) => (x.device === named.device ? named : x)) ?? list);
          return null;
        } catch (e) {
          return renameErrorText(e);
        }
      }}
      onRemove={async (device) => {
        if (!env.control.linkRemove) return whombatLinkText(rawLocale).errors.unavailable;
        try {
          const next = await env.control.linkRemove(device);
          if (live.current) setAccount(next);
          return null;
        } catch (e) {
          return linkAccountErrorText(e, rawLocale);
        }
      }}
      onAdd={() => onClaim(null)}
      ownHomes={ownStore}
      {...phoneHomes}
      needsMigration={needsMigration}
      firstPasskey={firstPasskey}
      {...(onMigrate && { onMigrate })}
      {...(hasUnenrolledLinkBox && {
        openAllPasskey: {
          busy: passkeyBusy,
          error: passkeyError,
          run: () => void runOpenAll(),
        },
      })}
      onUnlockBox={(row, way) => {
        if (!row.host) return;
        setInlineEnroll({ device: row.device, host: row.host, name: row.name, way });
      }}
      {...(onOpenHome && {
        onOpenHomeBox: (box, page) => onOpenHome({ screen: 'box', box, ...(page && { page }) }),
        onClaimHome: () => onOpenHome({ screen: 'add' }),
      })}
      homePages={(start, back) => (
        <HomeOnlyPages start={start} control={env.control} name={cloud.account.name ?? null} onBack={back} />
      )}
      you={{
        email: cloud.account.email,
        name: cloud.account.name ?? null,
        onSignOut,
        onDeleteAccount,
        // Never on the iPhone: no way to buy there (App Store rules).
        ...(OFFER_LINK && { onBilling: () => void Linking.openURL(accountSiteUrl('/account')) }),
      }}
    />
  );
}

/** Without an account: the Whombats this phone joined, each opened in its own way, and joining another. */
export function JoinedWhombats({
  env,
  keyPair,
  joined,
  onSignIn,
  onBack,
}: {
  env: ManagedEnvironment;
  keyPair: EndpointKey;
  joined: JoinedWays;
  onSignIn: () => void;
  /** Android's back: the first screen. */
  onBack: () => void;
}) {
  const [, bump] = useState(0);
  const { rawLocale } = useI18n();
  const phoneHomes = usePhoneHomes(rawLocale);
  const { registry } = joined;
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      onBack();
      return true;
    });
    return () => sub.remove();
  }, [onBack]);
  return (
    <ManageWhombatsScreen
      account={NO_LINK_ACCOUNT}
      hosted={[]}
      known={registry.list()}
      lastOpened={registry.lastUsed()}
      refreshing={false}
      onRefresh={() => bump((n) => n + 1)}
      joined={isJoined}
      connect={(k) => connectJoinedAppliance(env, registry, keyPair, k)}
      onOpen={(way, path) => {
        if (way.kind === 'known') joined.open(way.known.device, path);
      }}
      onForget={(k) => {
        forgetOnPhone(registry, k.device);
        bump((n) => n + 1);
      }}
      onNamed={(k, name) => {
        const now = registry.get(k.device);
        if (now) registry.put({ ...now, name });
        bump((n) => n + 1);
      }}
      onAdd={joined.join}
      onSignIn={onSignIn}
      ownHomes={nativeHomeDevice().own}
      {...phoneHomes}
      homePages={(start, back) => <HomeOnlyPages start={start} control={null} name={null} onBack={back} />}
    />
  );
}
