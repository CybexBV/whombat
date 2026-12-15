/**
 * `change_setting` (docs/decisions/assistant-settings.md): the assistant asking to change one of the person's settings,
 * through the commit pipeline so the `settings.change` key decides. Go ahead runs it at once (the tool runs the op after
 * this commits); Ask me first, and every destructive change or one the settings map says always asks, puts a card in
 * the thread, and the person's yes runs it once, as them, and wakes the assistant there with the result; Just watch
 * refuses it. The card's words are the settings map's and the op's own input, never the assistant's.
 */
import { type Grant, SoftwareSetupSaved, type Tier } from '@whombat/core';
import {
  assistantAccessFor,
  assistantSetting,
  createOperationAllowlist,
  pageWords,
  type SettingsPageId,
} from '@whombat/protocol/session';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { askAgainThread, askAgainTier, askedAgain, askedAgainError } from '../approvals/ask-again';
import { answerAfterApproval, grantedResult } from '../approvals/result';
import { approvalThread } from '../approvals/wake';
import { defineCommand, type KeyRequirement } from '../commit/types';
import { changedSince, heldChanged, signingOnlyAs } from '../connections/bound-targets';
import {
  ChangedWhileAskedError,
  ConnectionChangedError,
  changedJustNowText,
  changedSinceYesText,
} from '../connections/call-target';
import type { Db } from '../db/client';
import { accounts, approvals, principals } from '../db/schema/index';
import { type ApiError, conflict } from '../lib/errors';
import type { RequestAnswer } from '../managed/dispatcher';
import { sessionDispatcherOf } from '../managed/dispatcher-ref';
import { loadConversationRow } from '../read/conversations';
import { loadGrants } from '../read/principals';
import type { Services } from '../services';
import { loadSoftware, setupHash } from '../software/setup';
import { askThingAction, namedTitle, type ThingActionAsk, thingActionConnectionId } from '../things/actions';

/** The key every settings change needs. */
export const SETTINGS_KEY = 'settings.change' as const;

/** Most lines a card shows of a change's input: a change with more is refused before any card, so none is cut. */
export const PREVIEW_LINES = 10;
/** Where a sentence (a memory, a prompt) is cut on a card. */
const PREVIEW_VALUE = 60;
/** The longest value a card shows whole, and the longest line an approval holds. */
export const VALUE_WHOLE = 200;
export const LINE_MAX = 280;
/** What a card to type a secret holds of the change's lines, its own words and the page's name aside. */
const TYPED_TEXT_MAX = 900;

let allowlist: ReturnType<typeof createOperationAllowlist> | null = null;
const specOf = (op: string) => {
  allowlist ??= createOperationAllowlist();
  return allowlist.get(op);
};

/**
 * Whether this change asks the person every time, whatever the key says: destructive, the map says so, or the input
 * sets a part the map guards (a check's address, switching it off).
 */
export function alwaysAsks(op: string, input?: unknown): boolean {
  return assistantAccessFor(op, input) === 'ask' || specOf(op)?.destructive === true;
}

/** The tier that decides this change: none without the key (Just watch), at most Ask for one that always asks, else the key's own. */
export function changeTier(held: Tier | null, op: string, input?: unknown): Tier {
  if (!held || held === 'cannot') return 'cannot';
  if (alwaysAsks(op, input)) return 'ask';
  return held;
}

/** A card's lines for an input, and whether they show it: `long` when a value can't be shown whole. */
export interface Preview {
  lines: string[];
  fits: boolean;
  long: boolean;
}

/**
 * The change's input as the card shows it: `key: value` lines of what it sets, leaving out the Whombat's own slug. One
 * line more than a card shows at most, to tell that it wouldn't fit. A sentence (a memory, a prompt) is cut short, as
 * the chat holds it whole; an address, a name or an id (no spaces) is shown whole or doesn't fit, as its end may be where
 * the change goes. On a card to type a secret (`whole`) nothing is cut: it is where the secret goes. Nothing secret
 * reaches here (secret ops are never the assistant's).
 */
export function preview(input: Record<string, unknown>, whole = false): Preview {
  const out: string[] = [];
  let long = false;
  const walk = (value: unknown, path: string) => {
    if (out.length > PREVIEW_LINES) return;
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
        if (path === 'params' && k === 'burrow') continue;
        walk(v, ['params', 'body', 'query'].includes(path) || path === '' ? k : `${path}.${k}`);
      }
      return;
    }
    const text = typeof value === 'string' ? value : JSON.stringify(value);
    // Only a sentence is cut: a list (of addresses, of people) is shown whole or doesn't fit, whatever its items hold.
    const cut = typeof value === 'string' && text.length > PREVIEW_VALUE && !whole && /\s/.test(text);
    if (!cut && text.length > VALUE_WHOLE) long = true;
    const line = `${path}: ${cut || text.length > VALUE_WHOLE ? `${text.slice(0, PREVIEW_VALUE - 1)}…` : text}`;
    if (line.length > LINE_MAX) long = true;
    out.push(line);
  };
  for (const part of ['params', 'query', 'body'] as const) if (part in input) walk(input[part], part);
  if (!('params' in input) && !('body' in input) && !('query' in input)) walk(input, '');
  if (whole && out.join('\n').length > TYPED_TEXT_MAX) long = true;
  return { lines: out, fits: out.length <= PREVIEW_LINES && !long, long };
}

export function previewLines(input: Record<string, unknown>): string[] {
  return preview(input).lines;
}

const Input = z.object({
  op: z.string().min(3).max(80),
  input: z.record(z.string(), z.unknown()),
  conversationId: z.string().min(1).max(64).nullable(),
  /**
   * What the card shows instead of the input's lines, when the input is ids a person can't read: Whombat's own words for
   * them (the things a bring-back picks, by their titles in the backup), never the assistant's.
   */
  // As long as an approval's WHAT HAPPENS line holds: a kind's warning before a change is one sentence that may run long.
  lines: z.array(z.string().max(280)).max(PREVIEW_LINES).optional(),
  /** The card's title in Whombat's words for this change (“Change a Plex setting”), in place of the map's. */
  title: z.string().min(1).max(160).optional(),
  /**
   * Where each connection the change signs as goes and as whom when it was asked for, by id (`callTarget`; a page
   * action's, `askThingAction`, from the same read as the card's words): the card is saved only while each still goes
   * there, the yes is bound to it, and the change runs only while each still goes there.
   */
  targets: z
    .record(z.string().min(1).max(64), z.string().regex(/^[0-9a-f]{64}$/))
    .refine((t) => Object.keys(t).length <= 8)
    .optional(),
  /** The earlier approval this card asks again for, saved before its yes was bound (`approvals/ask-again.ts`). */
  askAgainOf: z.string().min(1).max(64).optional(),
});

export const changeSetting = defineCommand({
  name: 'change_setting',
  schema: Input,
  async requiredKey(input, { db, actor, approvalId }): Promise<KeyRequirement> {
    // Saved only while each connection it is bound to is still the one its card was made from (held until this
    // commits); an approved change is checked again when it runs (`runApprovedChange`).
    if (input.targets && !approvalId) {
      const changed = await heldChanged(db, input.targets);
      if (changed) throw new ChangedWhileAskedError(changed.id, changed.label);
    }
    const e = assistantSetting(input.op);
    const words = input.title ?? e.words ?? input.op;
    const where = pageWords((e.page ?? 'you.profile') as SettingsPageId, actor.shortName).where;
    const held = (await loadGrants(db, actor.id)).find((g) => g.keyId === SETTINGS_KEY)?.tier ?? null;
    const tier = changeTier(held, input.op, input.input);
    const grants: Grant[] = [
      { agentId: actor.id, keyId: SETTINGS_KEY, tier: input.askAgainOf ? askAgainTier(tier) : tier },
    ];
    const conversation = input.conversationId ? await loadConversationRow(db, input.conversationId) : null;
    const thread =
      input.askAgainOf && conversation ? await askAgainThread(db, input.askAgainOf, conversation.id) : {};
    const lower = words.charAt(0).toLowerCase() + words.slice(1);
    return {
      keyId: SETTINGS_KEY,
      grants,
      attempt: `change a setting (${lower})`,
      action: {
        type: 'custom',
        params: {
          name: 'settings_change',
          keyId: SETTINGS_KEY,
          // Lines in Whombat's own words (a page action's warning) are shown on the Inbox row, which offers Yes too.
          data: {
            op: input.op,
            words,
            where,
            ...(input.lines ? { worded: true } : {}),
            ...(input.op === 'software.save' ? { readBack: true } : {}),
          },
        },
      },
      where: conversation ? 'Chat' : null,
      conversationId: conversation?.id ?? null,
      approval: {
        title: words.slice(0, 160),
        question: `${words}?`.slice(0, 160),
        target: where,
        whatHappens: [`In ${where}`, ...(input.lines ?? previewLines(input.input).slice(0, PREVIEW_LINES))],
        explainer: alwaysAsks(input.op, input.input)
          ? `${actor.shortName} always asks before this change. If you approve, it runs once, as you.`
          : `${actor.shortName} asks before changing your settings. If you approve, it runs once, as you.`,
        cardText: `I need your yes before I change this: ${lower}.`,
        ...thread,
      },
    };
  },
  async apply(_tx, ctx, input) {
    const access = assistantAccessFor(input.op, input.input);
    // A check that asked on a card before checks stopped asking still runs once said yes to.
    const check = assistantSetting(input.op).looksAgain === true;
    if (access !== 'change' && access !== 'ask' && !check)
      throw conflict(`${input.op} isn’t a setting to change.`);
    if (ctx.approvalId && !input.targets && thingActionConnectionId(input.op, input.input)) {
      // Said yes to on a card the previous release saved without binding it to its connection: nothing runs; a fresh
      // card asks again, and this approval ends saying so.
      const services = ctx.services;
      const again = {
        burrowId: ctx.burrow.id,
        agentId: ctx.actor.id,
        approvalId: ctx.approvalId,
        op: input.op,
        input: input.input,
        conversationId: input.conversationId,
        timeZone: ctx.burrow.timeZone,
      };
      ctx.complete(async () => {
        throw await askChangeAgain(services, again);
      });
      return { deferred: true };
    }
    await ctx.emit({
      type: 'setting.changed',
      kind: 'System',
      text: null,
      where: null,
      payload: { op: input.op, deferred: ctx.approvalId !== null },
    });
    if (ctx.approvalId) {
      // Approved after asking: the change runs once, as the person who said yes, after this commit; the assistant is
      // woken with the result in the card's thread to tell them.
      const services = ctx.services;
      const call = {
        burrowId: ctx.burrow.id,
        agentId: ctx.actor.id,
        approvalId: ctx.approvalId,
        op: input.op,
        input: input.input,
        conversationId: input.conversationId,
        ...(input.targets ? { targets: input.targets } : {}),
      };
      // The card records the operation's outcome, even when the owner approved a change that went stale.
      ctx.complete(async () => {
        await runApprovedChange(services, call);
        return [];
      });
    }
    return { deferred: ctx.approvalId !== null };
  },
});

async function approverAccount(db: Db, approvalId: string) {
  const [row] = await db
    .select({ account: accounts })
    .from(approvals)
    .innerJoin(principals, eq(principals.id, approvals.decidedById))
    .innerJoin(accounts, eq(accounts.id, principals.accountId))
    .where(eq(approvals.id, approvalId));
  return row?.account ?? null;
}

/** A change the person approved: run once as them, and the assistant woken with what happened. */
export async function runApprovedChange(
  services: Services,
  call: {
    burrowId: string;
    agentId: string;
    approvalId: string;
    op: string;
    input: Record<string, unknown>;
    conversationId: string | null;
    /** Where each connection it signs as went when it was asked for (`changeSetting`'s `targets`). */
    targets?: Readonly<Record<string, string>>;
  },
): Promise<void> {
  const account = await approverAccount(services.db, call.approvalId);
  const dispatcher = sessionDispatcherOf(services);
  // A page action is always bound (one asked before binding asks again instead, `changeSetting`); other settings sign
  // as no connection.
  const targets = call.targets ?? {};
  const oldCard =
    call.op === 'software.save' &&
    !(call.input.body as { expectedSetupHash?: string } | undefined)?.expectedSetupHash;
  const answer = oldCard
    ? ({
        type: 'error',
        message: 'This card has no preview. Read the current settings and ask again.',
      } as const)
    : account && dispatcher
      ? await runBound(services, targets, changedSinceYesText, () =>
          dispatcher.runForAssistant(account, call.agentId, call.op, call.input),
        )
      : ({ type: 'error', message: 'This Whombat can’t run its settings now.' } as const);
  let result =
    answer.type === 'result'
      ? grantedResult('done', JSON.stringify(answer.output ?? null))
      : answer.type === 'redacted'
        ? grantedResult('done', 'Done.')
        : grantedResult('failed', answer.message);
  // The whole settings object the save answers with tells the assistant nothing a sentence doesn't.
  if (call.op === 'codeProjects.saveSettings' && answer.type === 'result')
    result = grantedResult(
      'done',
      'Saved the approved project settings. Work already running keeps what it started with.',
    );
  if (call.op === 'software.save' && answer.type === 'result') {
    const saved = SoftwareSetupSaved.safeParse((answer.output as { setup?: unknown } | null)?.setup);
    const current = await loadSoftware(services.db, call.burrowId);
    result =
      saved.success && current && setupHash(saved.data) === setupHash(current.setup)
        ? grantedResult(
            'done',
            'Saved and verified the approved software settings. Running work keeps its existing settings.',
          )
        : grantedResult(
            'error',
            'The save returned, but the settings could not be verified. Read software.get before proposing anything else.',
          );
  }
  if (call.conversationId) {
    const threadRootId = await approvalThread(services.db, call.approvalId, call.conversationId).catch(
      () => null,
    );
    await answerAfterApproval(services, {
      burrowId: call.burrowId,
      agentId: call.agentId,
      approvalId: call.approvalId,
      postIn: call.conversationId,
      threadRootId,
      result,
    }).catch((err: unknown) =>
      services.log.warn(
        { err: err instanceof Error ? err.name : 'error', op: call.op },
        'could not answer an approved settings change',
      ),
    );
  }
  if (result.outcome !== 'done')
    throw conflict(
      'The settings change could not be confirmed. Check the current setting before trying again.',
    );
}

/**
 * Runs a settings op signing as each connection in `targets` only where, and as whom, it went when the change was asked
 * for: a connection given another address, account or token since answers `changed(label)` and nothing runs; one that
 * changes while the op runs sends nothing (`bound-targets.ts`).
 */
export async function runBound(
  services: Services,
  targets: Readonly<Record<string, string>>,
  changed: (label: string) => string,
  run: () => Promise<RequestAnswer>,
): Promise<RequestAnswer> {
  const refused = (message: string): RequestAnswer => ({
    type: 'error',
    code: 'conflict',
    message,
    retryable: false,
    replayed: false,
  });
  const label = await changedSince(services, targets);
  if (label) return refused(changed(label));
  try {
    return (await signingOnlyAs(targets, run)).value;
  } catch (err) {
    if (err instanceof ConnectionChangedError) return refused(err.message);
    throw err;
  }
}

/** A card's own words for a page action (`askThingAction`): the kind's, else the map's, naming its connection. */
export function thingCardWords(ask: ThingActionAsk, op: string): { title?: string; lines?: string[] } {
  if (ask.said) return { title: ask.said.title, lines: ask.said.lines.slice(0, PREVIEW_LINES) };
  if (!ask.label) return {};
  return { title: namedTitle(assistantSetting(op).words ?? op, ask.label) };
}

/**
 * A page action said yes to on a card saved before its yes was bound: a fresh card for it, bound to where its connection
 * goes now and worded from that same read, in the earlier card's thread (once). The error the earlier approval ends
 * with.
 */
async function askChangeAgain(
  services: Services,
  call: {
    burrowId: string;
    agentId: string;
    approvalId: string;
    op: string;
    input: Record<string, unknown>;
    conversationId: string | null;
    timeZone: string;
  },
): Promise<ApiError> {
  if (await askedAgain(services.db, call.burrowId, call.approvalId)) return askedAgainError();
  const ask = await askThingAction(services, call.burrowId, call.op, call.input, call.timeZone);
  if (!ask.label) return conflict('That connection isn’t here any more, so nothing was changed.');
  if (ask.changed) return conflict(changedJustNowText(ask.changed));
  try {
    const res = await services.pipeline.commit(
      changeSetting,
      {
        op: call.op,
        input: call.input,
        conversationId: call.conversationId,
        ...thingCardWords(ask, call.op),
        targets: ask.targets,
        askAgainOf: call.approvalId,
      },
      { burrowId: call.burrowId, actorId: call.agentId },
    );
    if (res.status === 'blocked') return conflict(res.message);
  } catch (err) {
    if (err instanceof ChangedWhileAskedError) return conflict(changedJustNowText(err.label));
    throw err;
  }
  return askedAgainError();
}

export const SETTINGS_COMMANDS = [changeSetting];
