import {
  type ApplianceRegistry,
  type ControlSession,
  createRegistry,
  type KnownAppliance,
  type SyncStorage,
} from '@whombat/client/managed';
import { DEFAULT_WHOMBAT_IDENTITY } from '@whombat/client/unified';
import { useLayoutEffect, useMemo, useReducer } from 'react';
import { forgetChannelChoices } from '../all/channelChoices';
import { deviceBox } from '../data/secureBoxNative';
import type { HomeSender } from '../push/elsewhere';
import { pushAddress, usePushReset } from '../push/elsewhereStore';
import { createTapRouter } from '../push/legacyTaps';
import { syncPreviewMarks } from '../push/previewMarks';
import { previewSenders } from '../push/previewSenders';
import { usePushVisit } from '../push/usePushVisit';
import { senderScope } from '../push/visit';
import { useTheme } from '../theme/theme';
import { whombatIdentities } from '../ui/whombatIdentity';
import { COMMUNITY_ORG, COMMUNITY_REGISTRY } from './community';
import { openHomeProduct } from './homeProductLink';
import { BOX_SCOPE_NAMES, storageScopeOf } from './leaving';
import { expoNativePush, pushStore } from './usePush';

// Manage can rename or forget a box while neither header is mounted.
const previewsByStore = new WeakMap<
  SyncStorage,
  {
    accountId: string | null;
    previews: ReturnType<typeof previewSenders>;
  }
>();

/** A box may be forgotten from Manage or from a failed connection, with its screens unmounted. */
function forgetLocalBox(record: KnownAppliance) {
  const box = deviceBox();
  whombatIdentities.set(record.peerId, DEFAULT_WHOMBAT_IDENTITY);
  forgetChannelChoices(record.peerId);
  if (record.orgId === COMMUNITY_ORG && record.accountId)
    void box.remove(senderScope(record.peerId, record.accountId), 'device').catch(() => {});
  const scope = storageScopeOf(record.orgId, record.device);
  for (const name of BOX_SCOPE_NAMES) void box.remove(scope, name).catch(() => {});
}

export function phoneRegistry(account: string, store: SyncStorage): ApplianceRegistry {
  const records = createRegistry(account, store);
  const active = () => {
    const current = previewsByStore.get(store);
    return account === COMMUNITY_REGISTRY || current?.accountId === account ? current?.previews : undefined;
  };
  return {
    ...records,
    put(record, options) {
      const previews = active();
      const before = previews && records.get(record.device);
      records.put(record, options);
      if (!previews) return;
      if (
        !before ||
        before.enrolled !== record.enrolled ||
        before.name !== record.name ||
        before.accountId !== record.accountId ||
        before.orgId !== record.orgId ||
        before.peerId !== record.peerId
      )
        previews.changed(record.device);
      else if (before.accent !== record.accent || before.purpose !== record.purpose) previews.refresh();
    },
    clear() {
      const removed = records.list();
      records.clear();
      active()?.changed();
      for (const record of removed) forgetLocalBox(record);
    },
    remove(device: string) {
      const record = records.get(device);
      records.remove(device);
      if (!record) return;
      active()?.changed(device);
      forgetLocalBox(record);
    },
  };
}

async function readTapAddress(): Promise<string | null> {
  const current = pushAddress.get();
  if (current) return current;
  const saved = await pushStore.get().catch(() => null);
  return pushAddress.get() ?? saved?.address ?? expoNativePush.token();
}

export function usePhoneNotifications({
  cloud,
  store,
  endpoint,
  joined,
  inJoined,
  senders,
}: {
  cloud: ControlSession | null | 'loading' | 'unreachable';
  store: SyncStorage;
  endpoint: string | null;
  joined: ApplianceRegistry;
  inJoined: boolean;
  senders: Promise<readonly HomeSender[]>;
}) {
  const accountId = cloud && typeof cloud === 'object' ? cloud.account.accountId : null;
  const accountRegistry = useMemo(() => {
    if (!accountId || typeof cloud !== 'object' || !cloud) return null;
    const records = createRegistry(accountId, store);
    const allowed = (record: KnownAppliance) => cloud.orgs.some((org) => org.orgId === record.orgId);
    return {
      list: () => records.list().filter(allowed),
      get: (device: string) => {
        const record = records.get(device);
        return record && allowed(record) ? record : undefined;
      },
      lastUsed: records.lastUsed,
    };
  }, [accountId, cloud, store]);
  const theme = useTheme();
  const starting = cloud === 'loading';
  const { visit, receive, cancel, generationOf } = usePushVisit({
    endpoint,
    account: accountId,
    starting,
    cloud: accountRegistry,
    joined,
    inJoined,
    readAddress: readTapAddress,
  });
  // Sign-out keeps the pins, but a pin alone mustn't put its name back on a notification.
  const joinedHere = accountId || inJoined || visit || joined.lastUsed() ? joined : null;
  const reset = usePushReset();
  const [wipe, restart] = useReducer((n: number) => n + 1, 0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a wipe invalidates the old reader even with the same registries.
  const previews = useMemo(
    () => previewSenders(endpoint, accountRegistry, joinedHere),
    [endpoint, accountRegistry, joinedHere, wipe],
  );
  useLayoutEffect(() => {
    const { endpoint, records, subscribe } = previews;
    if (!endpoint || starting) return;
    previewsByStore.set(store, { accountId, previews });
    const box = deviceBox();
    const stop = reset.pending ? undefined : syncPreviewMarks({ endpoint, records, subscribe, theme }, box);
    const offWipe = box.onWipe(() => {
      // Sign-out already closed the list. Never reopen it while the old account is still on screen.
      if (previews.close()) restart();
    });
    return () => {
      previewsByStore.delete(store);
      offWipe();
      stop?.();
    };
  }, [store, accountId, starting, previews, theme, reset]);
  const routeTap = useMemo(
    () =>
      createTapRouter({
        senders,
        address: readTapAddress,
        generation: generationOf,
        allowed: async () => (await expoNativePush.permission('look')) === 'granted',
        home: (box) => openHomeProduct({ screen: 'box', box }),
        whombat: receive,
      }),
    [senders, receive, generationOf],
  );

  return { visit, cancel, routeTap, previews };
}
