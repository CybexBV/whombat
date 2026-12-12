/** A Home-only navigator deliberately has no Whombat client. Capture only the owner's open Chat destinations
 * before entering it. A Home opened on its own has none. */
import type { HomeChatSource } from '@whombat/client/home-box-app';
import { createContext, type ReactNode, useContext } from 'react';
import { useAllSnapshots, useAllWhombats } from '../all/host';
import { useIsOwner } from '../data/role';
import { ManagedContext, useManaged } from '../managed/context';

const Context = createContext<readonly HomeChatSource[] | null>(null);
function useOpenChats() {
  const current = useManaged();
  const owner = useIsOwner();
  const all = useAllWhombats();
  const pool = useAllSnapshots();
  const sources: HomeChatSource[] = [];
  if (current && owner && current.connection.status === 'open')
    sources.push({
      device: current.applianceId,
      session: current.session,
      name: current.applianceName?.trim() || current.applianceFingerprint,
      owner,
    });
  if (current)
    for (const p of pool) {
      if (p.device === current.applianceId || p.viewerRole !== 'owner' || p.status !== 'open') continue;
      const session = all?.scopeOf(p.device)?.session;
      if (session) sources.push({ device: p.device, name: p.name, session, owner: true });
    }
  return sources;
}
export function HomeChatHost({ children }: { children: ReactNode }) {
  const sources = useOpenChats();
  return (
    <Context.Provider value={sources}>
      <ManagedContext.Provider value={null}>{children}</ManagedContext.Provider>
    </Context.Provider>
  );
}
export function useHomeChats() {
  const host = useContext(Context);
  const own = useOpenChats();
  return host ?? own;
}
