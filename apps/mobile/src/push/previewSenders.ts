import type { ApplianceRegistry, KnownAppliance, SwitcherRow } from '@whombat/client/managed';
import { createContext, useContext, useSyncExternalStore } from 'react';
import type { SecureBox } from '../data/secureBox';
import { sameEnrolment, senderScope } from './visit';

type Registry = Pick<ApplianceRegistry, 'list' | 'get'>;

/** Display metadata only. Switching Whombats or visiting a notification keeps the same two
 * lists as a tap. Neither app root gets the other's registry or a way to open a session. */
export function previewSenders(endpoint: string | null, cloud: Registry | null, joined: Registry | null) {
  const names = new Map<string, { saved: KnownAppliance; name: string }>();
  const listeners = new Set<() => void>();
  let version = 0;
  let closed = false;
  function refresh() {
    version++;
    for (const listener of listeners) listener();
  }
  return {
    endpoint,
    records() {
      if (closed) return [];
      const account = (cloud?.list() ?? []).map((record) => {
        const fresh = names.get(record.device);
        if (!fresh || !sameEnrolment(fresh.saved, record) || fresh.saved.name !== record.name) return record;
        return { ...record, name: fresh.name };
      });
      return [...account, ...(joined?.list() ?? [])].filter((record) => record.enrolled);
    },
    // The sheet already asked the directory. It can name a matching pin but can't add a sender.
    directory(rows: readonly SwitcherRow[]) {
      if (closed || !cloud) return;
      for (const { device, name, appliance } of rows) {
        const saved = cloud.get(device);
        if (saved?.enrolled && saved.peerId === appliance.contentPeerId && saved.orgId === appliance.orgId)
          names.set(device, { saved, name });
      }
      refresh();
    },
    changed(device?: string) {
      if (device) names.delete(device);
      else names.clear();
      refresh();
    },
    refresh,
    close() {
      if (closed) return false;
      closed = true;
      names.clear();
      refresh();
      return true;
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    version: () => version,
  };
}

export const PreviewSendersContext = createContext<ReturnType<typeof previewSenders> | null>(null);

/** The phone learns its token before Link replies. Refresh once previews can read Link's sender id. */
export function useSaveJoinedSender(box: Pick<SecureBox, 'save'>, peerId: string, endpoint: string) {
  const previews = useContext(PreviewSendersContext);
  return (device: string, account: string, code: string) => {
    void box
      .save(senderScope(peerId, account), 'device', { endpoint, device, code })
      .then(() => previews?.refresh())
      .catch(() => {});
  };
}

const idle = () => () => {};
const zero = () => 0;

export function usePreviewRecords() {
  const previews = useContext(PreviewSendersContext);
  useSyncExternalStore(previews?.subscribe ?? idle, previews?.version ?? zero);
  return previews?.records();
}
