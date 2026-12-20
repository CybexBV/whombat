import {
  type ApplianceRegistry,
  type ControlSession,
  createRegistry,
  type KnownAppliance,
  type SyncStorage,
} from '@whombat/client/managed';
import { useMemo } from 'react';
import { deviceBox } from '../data/secureBoxNative';
import type { HomeSender } from '../push/elsewhere';
import { pushAddress } from '../push/elsewhereStore';
import { createTapRouter } from '../push/legacyTaps';
import { usePushVisit } from '../push/usePushVisit';
import { senderScope } from '../push/visit';
import { COMMUNITY_ORG } from './community';
import { openHomeProduct } from './homeProductLink';
import { BOX_SCOPE_NAMES, storageScopeOf } from './leaving';
import { expoNativePush, pushStore } from './usePush';

/** Forgetting a box from the list also removes a place kept while its app was unmounted. */
export function phoneRegistry(account: string, store: SyncStorage) {
  const records = createRegistry(account, store);
  return {
    ...records,
    remove(device: string) {
      const record = records.get(device);
      records.remove(device);
      if (!record) return;
      if (record.orgId === COMMUNITY_ORG && record.accountId)
        void deviceBox()
          .remove(senderScope(record.peerId, record.accountId), 'device')
          .catch(() => {});
      const scope = storageScopeOf(record.orgId, device);
      for (const name of BOX_SCOPE_NAMES)
        void deviceBox()
          .remove(scope, name)
          .catch(() => {});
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
  const { visit, receive, cancel, generationOf } = usePushVisit({
    endpoint,
    account: accountId,
    starting: cloud === 'loading',
    cloud: accountRegistry,
    joined,
    inJoined,
    readAddress: readTapAddress,
  });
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

  return { visit, cancel, routeTap };
}
