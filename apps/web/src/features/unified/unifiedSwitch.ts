import type { ApplianceSession } from '@whombat/client/session';
import type { WhombatPoolSnapshot } from '@whombat/client/unified';

/** An enrolled Whombat in this browser that “Use your passkey on all your Whombats” can connect to and link. */
export interface UnifiedLinkTarget {
  device: string;
  peerId: string;
  name: string | null;
  connect(): ApplianceSession | null;
}

/**
 * What the Whombat name's menu needs on app.whombat.com while the app holds several Whombats (unified-app.md): the
 * pool's live snapshots and the ways to All Whombats, another Whombat, adding one, the list and the account. One
 * stable object for the app's life, so a Whombat's services never change because a count did.
 */
export interface UnifiedSwitch {
  subscribe(listener: () => void): () => void;
  snapshots(): readonly WhombatPoolSnapshot[];
  /** All Whombats: Chat and Inbox of every Whombat. */
  openAll(): void;
  /** One Whombat; `path` opens a page in it (`/chat?thread=…`). */
  open(device: string, path?: string): void;
  add?: () => void;
  /** The list of the person's Whombats (rename, forget, set up). */
  manage?: () => void;
  account?: () => void;
  /** Enrolled Whombats in this browser for one-touch personal passkey linking across all of them. */
  targets?: () => readonly UnifiedLinkTarget[];
}
