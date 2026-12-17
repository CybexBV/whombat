/**
 * Finance's hand-offs between its own parts (docs/architecture/finance.md), so each part can be written and tested on
 * its own: documents say when dossiers are ready to book, imports say when bank lines arrived, approvals say which items
 * a document booked, and booking listens and makes draft proposals. A hand-off runs after the commit as background work,
 * one burrow at a time, and a failing listener is logged, never thrown back at the person whose change it followed.
 */
import type { ApplyContext } from '../commit/types';
import type { Services } from '../services';
import { loggedError } from './log';

export interface FinanceHookEvents {
  /** Dossiers that became `ready`: checked fields and a known administration. Booking makes their drafts. */
  dossiersReady: { burrowId: string; dossierIds: string[] };
  /** Bank lines an import stored (new ones only). Booking matches them with open items and makes drafts. */
  bankLinesStored: { burrowId: string; bankLineIds: string[] };
  /** Booking found ready documents in other currencies it has no rate for. The ECB rates are asked for soon. */
  ratesWanted: { burrowId: string; currencies: string[] };
  /**
   * Items an approved document (`dossierId`) booked in one business. Booking drafts the payments that arrived before
   * them, first those the owner said are the same purchase as that document.
   */
  itemsBooked: { burrowId: string; adminId: string; itemRefs: string[]; dossierId?: string };
  /** A receipt photo or unreadable PDF that may need quiet AI reading if its business opted in. */
  dossierNeedsAiRead: { burrowId: string; dossierId: string };
  /**
   * One of the accountant's files waits for AI reading (`read_state` `waits_for_ai`, or the owner asked with
   * `ai_requested_at`): it is read now when its business allows it, else on the next round once it does.
   */
  accountantFileWaitsForAi: { burrowId: string; fileId: string };
  /** AI read one of the accountant's files and its facts were stored (source `ai`): group and compare it again. */
  accountantFileRead: { burrowId: string; adminId: string; fileId: string };
}

export type FinanceHookName = keyof FinanceHookEvents;
export type FinanceHookHandler<K extends FinanceHookName> = (
  services: Services,
  event: FinanceHookEvents[K],
) => Promise<void>;

const handlers: { [K in FinanceHookName]: Set<FinanceHookHandler<K>> } = {
  dossiersReady: new Set(),
  bankLinesStored: new Set(),
  ratesWanted: new Set(),
  itemsBooked: new Set(),
  dossierNeedsAiRead: new Set(),
  accountantFileWaitsForAi: new Set(),
  accountantFileRead: new Set(),
};

/** Listens to `name` from now on. Returns a function that stops listening, for tests. */
export function onFinanceHook<K extends FinanceHookName>(
  name: K,
  handler: FinanceHookHandler<K>,
): () => void {
  const set = handlers[name] as Set<FinanceHookHandler<K>>;
  set.add(handler);
  return () => set.delete(handler);
}

/** Tells the listeners of `name` after this command commits. Nothing happens when nobody listens or nothing changed. */
export function emitFinanceHook<K extends FinanceHookName>(
  ctx: Pick<ApplyContext, 'background' | 'services'>,
  name: K,
  event: FinanceHookEvents[K],
): void {
  const set = handlers[name] as Set<FinanceHookHandler<K>>;
  if (set.size === 0) return;
  const services = ctx.services;
  ctx.background(
    `finance ${name}`,
    async () => {
      for (const handler of [...set]) {
        try {
          await handler(services, event);
        } catch (err) {
          services.log.warn({ err: loggedError(err), hook: name }, 'finance hand-off failed');
        }
      }
    },
    `finance-hook:${event.burrowId}`,
  );
}
