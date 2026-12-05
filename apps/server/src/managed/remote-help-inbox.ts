/**
 * The Inbox's heads-up while someone is in this Whombat through remote help (docs/decisions/remote-help.md RH-18): one
 * calm line per visit, “Support is looking at your Whombat”, with the way to where it is stopped. It follows the
 * support service's state (no store): it shows while the visit is connected and goes when it ends. It is a heads-up,
 * folded and never counted, so the person's Chat stays for conversations and the many short visits of support work
 * leave nothing behind there. It starts on: someone is on the box now, and the person can stop it (watch-defaults.md).
 */
import type { SupportState } from '@whombat/control-contracts/local';
import { type NeedsYouItem, remoteHelpWho } from '@whombat/core';
import { burrows } from '../db/schema/index';
import { homeAudience, publishHomeChanged } from '../home/notify';
import { registerNeedsYouSource, type SourceCtx, sourceLocale } from '../home/registry';
import { tServer } from '../i18n/catalog';
import { loadPrincipalRow } from '../read/principals';
import type { Services } from '../services';
import { checkStartsOn, registerChecks } from '../things/quiet/defaults';
import { REMOTE_HELP_HREF } from './security-push';

/** The check behind the item. */
export const REMOTE_HELP_VISIT_CHECK = 'remote_help.visit';
registerChecks([
  // Someone is on the box through remote help right now: the person should see who, and can stop it.
  { check: REMOTE_HELP_VISIT_CHECK, startsOn: true },
]);

/** The item's words in a locale. */
export function remoteHelpVisitWords(who: string, locale?: string | null) {
  return {
    title: tServer(locale, 'managed.remoteHelp.visitTitle', { who }),
    body: tServer(locale, 'managed.remoteHelp.visitBody'),
    open: tServer(locale, 'managed.remoteHelp.visitOpen'),
  };
}

/** The items for who is connected now (pure): one per visit, the newest first. */
export function remoteHelpVisitItems(state: SupportState | null, locale?: string | null): NeedsYouItem[] {
  if (!state?.grant) return [];
  return [...state.connected]
    .sort((a, b) => Date.parse(b.since) - Date.parse(a.since))
    .map((c) => {
      const words = remoteHelpVisitWords(remoteHelpWho(c.who), locale);
      return {
        id: `remote_help:${c.visitId}`.slice(0, 200),
        ref: { kind: 'remote_help', id: c.visitId },
        kind: 'alert',
        severity: 'info',
        nature: 'fyi',
        title: words.title,
        body: words.body,
        at: new Date(c.since).toISOString(),
        actions: [
          { id: 'open', label: words.open, style: 'secondary', kind: 'open', href: REMOTE_HELP_HREF },
        ],
        href: REMOTE_HELP_HREF,
      } satisfies NeedsYouItem;
    });
}

/** The visits connected now, as a key that changes when one starts or ends. */
function connectedKey(state: SupportState | null): string {
  if (!state?.grant) return '';
  return state.connected
    .map((c) => c.visitId)
    .sort()
    .join(',');
}

/**
 * Registers the source (idempotent; the managed runtime does at its start) and reads the Inbox again whenever a visit
 * starts or ends. Returns what stops the listening.
 */
export function startRemoteHelpInbox(
  services: Services,
  remoteHelp: { peek(): SupportState | null; onChange(fn: () => void): () => void },
): () => void {
  const offSource = registerNeedsYouSource(
    'remote-help-visit',
    async (ctx: SourceCtx): Promise<NeedsYouItem[]> => {
      if (!checkStartsOn(REMOTE_HELP_VISIT_CHECK)) return [];
      const state = remoteHelp.peek();
      if (!state?.connected.length) return [];
      const person = ctx.reads?.person ?? (await loadPrincipalRow(ctx.db, ctx.personId));
      if (person?.kind !== 'person') return [];
      return remoteHelpVisitItems(state, await sourceLocale(ctx));
    },
  );
  let last = connectedKey(remoteHelp.peek());
  const offChange = remoteHelp.onChange(() => {
    const now = connectedKey(remoteHelp.peek());
    if (now === last) return;
    last = now;
    void tellInbox(services).catch((err) =>
      services.log.warn({ err: String(err).slice(0, 200) }, 'remote help: the Inbox wasn’t told'),
    );
  });
  return () => {
    offChange();
    offSource();
  };
}

async function tellInbox(services: Services): Promise<void> {
  const rows = await services.db.select({ id: burrows.id }).from(burrows);
  await services.pipeline.transactAccount(async (tx, session) => {
    for (const { id } of rows) publishHomeChanged(session, await homeAudience({ tx }, id), ['needsYou']);
  });
}
