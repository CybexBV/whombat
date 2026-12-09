/**
 * Where Your Whombats gets what it shows on the phone, and what its buttons do. Signed in to an account
 * (`AccountWhombats`): the account's Whombat Link and its older organization's list from control, and the Whombats this
 * phone keeps in both its registries (the account's, and the ones it joined with a link or its passkey). Without an
 * account (`JoinedWhombats`): the joined ones alone. A Whombat opens through the registry that keeps it; one this phone
 * isn't let in to yet is let in first (its pairing, its setup, or at its own address).
 */
import {
  type ApplianceRegistry,
  type ApplianceSummary,
  accountSiteUrl,
  type ControlSession,
  forgetAppliance,
  type GoneReason,
  goneNotice,
  type KnownAppliance,
  type LinkAccount,
  linkAccountErrorText,
  linkNotice,
  type NearbyClaimStep,
  nearbyClaimStep,
  renameErrorText,
  whombatLinkText,
} from '@whombat/client/managed';
import { useCallback, useEffect, useRef, useState } from 'react';
import { BackHandler, Linking } from 'react-native';
import { WhombatLive } from '../../modules/whombat-live';
import type { HomeOnlyStart } from '../homeBoxApp/homeOnly';
import { nativeHomeDevice } from '../homeBoxApp/native';
import { useI18n } from '../i18n';
import { type BoxAddress, COMMUNITY_ORG, readBoxAddress } from './community';
import { connectJoinedAppliance, connectManagedAppliance } from './connectAppliance';
import { managedCopy } from './copy';
import type { EndpointKey, ManagedEnvironment } from './env';
import { ManageWhombatsScreen } from './ManageWhombatsScreen';
import { lastOpenedOf, NO_LINK_ACCOUNT, nothingToList, type RowOpenWay } from './manageWhombats';
import { pushStore } from './usePush';
import { OFFER_LINK } from './useReach';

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
  onForgotten,
  onClaim,
  onDeleteAccount,
  onSignOut,
  onHomes,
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
  onForgotten: () => void;
  /** Claim a Whombat, with what was found on this network already when there was one. */
  onClaim: (found: NearbyClaimStep | null) => void;
  onDeleteAccount: () => void;
  onSignOut: () => void;
  /** The Home-only pages: adding a Whombat Home, or a home none of the person's Whombats carries. */
  onHomes: (start: HomeOnlyStart) => void;
}) {
  const { rawLocale } = useI18n();
  const [account, setAccount] = useState<LinkAccount | null | 'error'>(null);
  const [hosted, setHosted] = useState<ApplianceSummary[] | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [lookingNearby, setLookingNearby] = useState(false);
  const [, bump] = useState(0);
  const live = useRef(true);
  useEffect(
    () => () => {
      live.current = false;
    },
    [],
  );
  const unreachable = managedCopy(rawLocale).signIn.unreachable;
  const load = useCallback(async () => {
    const [link, list] = await Promise.allSettled([
      // A control from before Whombat Link has no Link to ask: the older organization's list alone.
      env.control.linkAccount ? env.control.linkAccount() : Promise.resolve(NO_LINK_ACCOUNT),
      env.control.appliances(orgId),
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
  }, [env, orgId, unreachable]);
  useEffect(() => {
    void load();
  }, [load]);
  const refresh = () => {
    setRefreshing(true);
    void load().finally(() => live.current && setRefreshing(false));
  };

  const known = [...registry.list(), ...joined.registry.list()];
  const registryOf = (k: KnownAppliance) => (isJoined(k) ? joined.registry : registry);

  // Nothing to list at all: look for a Whombat on this network first, and claim it straight away when there is one.
  // Once per visit; what was found goes to the claim, so it doesn't ask again.
  const lookedNearby = useRef(false);
  const linked = account && account !== 'error' ? account : null;
  const empty = nothingToList(linked, hosted, known);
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
      ownHomes={nativeHomeDevice().own}
      onAddHome={() => onHomes({ screen: 'add' })}
      onOpenHome={(box) => onHomes({ screen: 'box', box })}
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
  onHomes,
}: {
  env: ManagedEnvironment;
  keyPair: EndpointKey;
  joined: JoinedWays;
  onSignIn: () => void;
  /** Android's back: the first screen. */
  onBack: () => void;
  /** The Home-only pages: adding a Whombat Home, or a home none of these Whombats carries. */
  onHomes: (start: HomeOnlyStart) => void;
}) {
  const [, bump] = useState(0);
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
      onAddHome={() => onHomes({ screen: 'add' })}
      onOpenHome={(box) => onHomes({ screen: 'box', box })}
    />
  );
}
