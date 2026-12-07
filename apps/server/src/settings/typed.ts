/**
 * Settings the person finishes on a card (docs/decisions/assistant-settings.md): a change that needs something only they
 * may type, like a Wi-Fi password, an API key, a screen's PIN or the code a screen shows. The assistant fills in the
 * rest with `settings_change`; Whombat posts a card in the thread with a form for just those parts. The person types
 * them and presses the button: the server puts what they typed into the input and runs the op once, as them. What they
 * typed goes from the card to the op only, never into a message, the assistant's turn or a log; the card keeps only how
 * it went, and the assistant is woken with that.
 */
import { GuideCard, type GuideSettingAsk } from '@whombat/core';
import {
  assistantSetting,
  pageWords,
  type SettingsPageId,
  TYPED_FIELDS,
  type TypedField,
  type TypedPart,
} from '@whombat/protocol/session';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { defineCommand, type KeyRequirement } from '../commit/types';
import { changedSince, signingOnlyAs } from '../connections/bound-targets';
import { ConnectionChangedError } from '../connections/call-target';
import type { Db } from '../db/client';
import { accounts } from '../db/schema/index';
import { postMessage } from '../domain/messages';
import { guideError, type PersonalPlace } from '../guides/place';
import { tServer } from '../i18n/catalog';
import { forbidden, notFound } from '../lib/errors';
import { sessionDispatcherOf } from '../managed/dispatcher-ref';
import { loadConversationRow } from '../read/conversations';
import { loadGrants } from '../read/principals';
import type { Services } from '../services';
import { PREVIEW_LINES, preview, SETTINGS_KEY } from './command';

/** The card's form and its decline, by id. */
export const TYPED_FORM = 'setting';
export const TYPED_DECLINE = 'no';

/** Each typed field's label on the card, in the person's language. */
const FIELD_LABEL = {
  wifiPassword: 'settings.typed.field.wifiPassword',
  password: 'settings.typed.field.password',
  backupPassword: 'settings.typed.field.backupPassword',
  apiKey: 'settings.typed.field.apiKey',
  pin: 'settings.typed.field.pin',
  secretAccessKey: 'settings.typed.field.secretAccessKey',
  token: 'settings.typed.field.token',
  clientSecret: 'settings.typed.field.clientSecret',
  oneTimeCode: 'settings.typed.field.oneTimeCode',
  accessKeyId: 'settings.typed.field.accessKeyId',
  screenCode: 'settings.typed.field.screenCode',
  hostKey: 'settings.typed.field.hostKey',
} as const satisfies Record<TypedField, string>;

/** Longest input the card keeps. A part longer than a card shows whole (a backup place's own certificate) is refused
 * before any card, so that one is set on the page. */
const INPUT_MAX = 20_000;

/** The value at a dotted path of an input, or undefined. */
export function valueAt(input: unknown, path: string): unknown {
  let at: unknown = input;
  for (const part of path.split('.')) {
    if (!at || typeof at !== 'object' || !Object.hasOwn(at, part)) return undefined;
    at = (at as Record<string, unknown>)[part];
  }
  return at;
}

/** A copy of `input` with `value` at the dotted `path`, making the objects on the way. */
export function withValueAt(
  input: Record<string, unknown>,
  path: string,
  value: unknown,
): Record<string, unknown> {
  const out = structuredClone(input);
  const parts = path.split('.');
  let at: Record<string, unknown> = out;
  for (const part of parts.slice(0, -1)) {
    const next = at[part];
    at[part] = next && typeof next === 'object' && !Array.isArray(next) ? next : {};
    at = at[part] as Record<string, unknown>;
  }
  at[parts.at(-1) as string] = value;
  return out;
}

/** The typed parts the assistant filled in itself: never allowed, since it would have had the secret. */
export function typedPartsGiven(
  typed: Readonly<Record<string, TypedPart>>,
  input: Record<string, unknown> | undefined,
): string[] {
  return Object.keys(typed).filter((path) => valueAt(input ?? {}, path) !== undefined);
}

/** What each kind of backup place signs in with, by how its repository starts. */
const BACKUP_PARTS: readonly [prefix: string, parts: readonly string[]][] = [
  ['rest:', ['restPassword']],
  ['s3:', ['s3AccessKeyId', 's3SecretAccessKey']],
  ['sftp', ['sftpHostKey']],
];

/**
 * The parts the card asks for with this input: a backup place asks only for what its kind of place signs in with (and
 * the backups' password, when it joins one that is there already); a server's sign-in with a password needs it; an
 * optional part whose place isn't in the input (testing the saved model, not a new one) isn't asked for.
 */
export function typedFor(
  op: string,
  typed: Readonly<Record<string, TypedPart>>,
  input: Record<string, unknown>,
): Readonly<Record<string, TypedPart>> {
  if (op === 'backup.configureDestination') {
    const repository = typeof input.repository === 'string' ? input.repository : '';
    const own = BACKUP_PARTS.find(([prefix]) => repository.startsWith(prefix))?.[1] ?? [];
    return Object.fromEntries(
      Object.entries(typed).filter(([p]) => p === 'adoptPassword' || own.includes(p)),
    );
  }
  const auth = (input.body as { auth?: { kind?: unknown } } | undefined)?.auth;
  if (op === 'hosts.startInstall' && auth?.kind === 'password')
    return { 'body.auth.password': { field: 'password' } };
  // Without a new client ID, the new secret is the whole change: it can't be left empty.
  if (op === 'connectors.setApp' && !(input.body as { clientId?: unknown } | undefined)?.clientId)
    return { 'body.clientSecret': { field: 'clientSecret' } };
  return Object.fromEntries(Object.entries(typed).filter(([p, part]) => !part.optional || placeOf(input, p)));
}

/**
 * Whether the object a path's last part goes in is in the input already: the op's own body, params or query always
 * is (what is typed makes it), a part inside them (a draft) only when the assistant gave it.
 */
function placeOf(input: Record<string, unknown>, path: string): boolean {
  const parents = path.split('.').slice(0, -1);
  if (parents.length === 1 && ['body', 'params', 'query'].includes(parents[0] as string)) return true;
  let at: unknown = input;
  for (const key of parents) {
    if (!at || typeof at !== 'object' || Array.isArray(at)) return false;
    at = (at as Record<string, unknown>)[key];
  }
  return !!at && typeof at === 'object' && !Array.isArray(at);
}

/** The card for a typed setting: the change in Whombat's words, a form for what the person types, and Not now. */
export function typedCard(args: {
  op: string;
  input: Record<string, unknown>;
  typed: Readonly<Record<string, TypedPart>>;
  agent: string;
  locale?: string | null;
  /** The card's lines in Whombat's words (a connection's name and address), instead of the input's. */
  lines?: readonly string[];
  /** The connection the change goes to, and where it was now (`GuideSettingAsk.bound`). */
  bound?: Readonly<Record<string, string>>;
}): GuideCard {
  const e = assistantSetting(args.op);
  const where = pageWords((e.page ?? 'you.profile') as SettingsPageId, args.agent, args.locale).where;
  const fields = Object.entries(args.typed).map(([path, part], i) => ({
    id: `f${i + 1}`,
    path,
    optional: part.optional === true,
  }));
  const settingAsk: GuideSettingAsk = {
    op: args.op,
    input: args.input,
    fields,
    ...(args.bound && Object.keys(args.bound).length ? { bound: { ...args.bound } } : {}),
  };
  const lines = args.lines ?? preview(args.input, true).lines.slice(0, PREVIEW_LINES);
  const body = [
    tServer(args.locale, 'settings.typed.body', { name: args.agent }),
    [where, ...lines].join('\n'),
  ].join('\n\n');
  return GuideCard.parse({
    kind: 'guide',
    guide: 'settings',
    node: 'typed',
    title: (e.words ?? args.op).slice(0, 120),
    body,
    blocks: [
      {
        type: 'form',
        id: TYPED_FORM,
        fields: Object.entries(args.typed).map(([, part], i) => ({
          id: `f${i + 1}`,
          label: tServer(args.locale, FIELD_LABEL[part.field]),
          kind: TYPED_FIELDS[part.field],
          placeholder: part.optional ? tServer(args.locale, 'settings.typed.optional') : null,
          optional: part.optional === true,
        })),
        submitLabel: tServer(args.locale, 'settings.typed.submit'),
      },
      {
        type: 'actions',
        actions: [
          {
            id: TYPED_DECLINE,
            label: tServer(args.locale, 'settings.typed.decline'),
            style: 'quiet',
            href: null,
          },
        ],
      },
    ],
    state: 'open',
    settingAsk,
  });
}

/** The card's input is small enough to keep on the card. */
export function inputFits(input: Record<string, unknown>): boolean {
  return JSON.stringify(input).length <= INPUT_MAX;
}

/**
 * `ask_typed_setting`: the assistant asks the person to finish a typed setting, through the commit pipeline so the
 * `settings.change` key decides: Just watch refuses it (the assistant offers the page); Ask me first and Go ahead post the
 * card, which is itself the ask. Posted as the assistant in the turn's thread, waking nobody.
 */
export const askTypedSetting = defineCommand({
  name: 'ask_typed_setting',
  schema: z.object({
    op: z.string().min(3).max(80),
    conversationId: z.string().min(1).max(64),
    threadRootId: z.string().min(1).max(64).nullable(),
    card: GuideCard,
  }),
  async requiredKey(input, { db, actor }): Promise<KeyRequirement> {
    const held = (await loadGrants(db, actor.id)).find((g) => g.keyId === SETTINGS_KEY)?.tier ?? null;
    const words = assistantSetting(input.op).words ?? input.op;
    const lower = words.charAt(0).toLowerCase() + words.slice(1);
    return {
      keyId: SETTINGS_KEY,
      // The card is the ask: Just watch refuses it, any other choice posts it.
      grants: [
        { agentId: actor.id, keyId: SETTINGS_KEY, tier: !held || held === 'cannot' ? 'cannot' : 'can' },
      ],
      attempt: `change a setting (${lower})`,
    };
  },
  async apply(tx, ctx, input) {
    if (ctx.actor.kind !== 'agent') throw forbidden('Only the assistant asks this way.');
    const conversation = await loadConversationRow(tx, input.conversationId);
    if (!conversation || conversation.burrowId !== ctx.burrow.id) throw notFound('Conversation');
    const posted = await postMessage(ctx, {
      conversation,
      threadRootId: input.threadRootId,
      text: '',
      card: input.card,
      dispatch: false,
    });
    return { messageId: posted.id };
  },
});

/** How the person's press on a typed setting's card ended, for the locked card and the assistant. Never what was typed. */
export interface SavedSetting {
  outcome: 'done' | 'started' | 'failed' | 'declined';
  refusal?: string | undefined;
  label: string;
}

/** Every value typed on the card taken out of a message, in case a refusal repeats one. */
function scrub(message: string, typed: readonly string[]): string {
  let out = message;
  for (const v of typed) if (v.length >= 4) out = out.split(v).join('…');
  return out.slice(0, 300);
}

/**
 * What an answer says beyond “it ran”: a check it made that didn't pass (a model or a search key Whombat couldn't use),
 * a network change still going (`started`, finished later), one that failed, and a wrong password among them.
 */
export function howItWent(output: unknown): 'done' | 'started' | 'failed' | 'wrong' {
  const o = (output ?? {}) as Record<string, { check?: { state?: unknown } } & Record<string, unknown>>;
  const checks = [o.check, o.localModel?.check, o.webSearch?.check] as ({ state?: unknown } | undefined)[];
  const check = checks.find((c) => c && typeof c.state === 'string');
  // A key the service turned away (Brave's `invalid_key`, a model's 401 or 403 `refused`) is typed again.
  if (check && check.state !== 'ok')
    return check.state === 'invalid_key' || check.state === 'refused' ? 'wrong' : 'failed';
  const change = o.change as { phase?: unknown; failure?: unknown } | undefined;
  if (change && typeof change.phase === 'string') {
    if (change.failure === 'wrong_password') return 'wrong';
    if (change.phase === 'failed' || change.phase === 'reverting' || change.phase === 'reverted')
      return 'failed';
    if (change.phase !== 'committed') return 'started';
  }
  // A server's install answers as it starts connecting; how it ends comes later.
  if ((o as { state?: unknown }).state === 'connecting') return 'started';
  return 'done';
}

/** The kinds of typed part a refusal's code says were wrong: a screen's code, an easy PIN, a token or code turned away. */
export function refusedKinds(details: unknown): string[] {
  const d = (details ?? {}) as { code?: unknown; status?: unknown; reason?: unknown };
  if (d.code === 'wrong_code') return ['screenCode'];
  if (d.code === 'easy_pin') return ['pin'];
  if (d.code === 'sign_in_refused') return d.reason === 'code' ? ['oneTimeCode'] : ['token'];
  if (d.code === 'check_failed' && (d.status === 401 || d.status === 403)) return ['token'];
  return [];
}

/** Parts kept exactly as typed: a password may start or end with a space. */
const AS_TYPED: ReadonlySet<string> = new Set(['wifiPassword', 'password', 'backupPassword']);

/**
 * The op's input with what the person typed put in, and those values (to keep them out of what the card says after).
 * Codes and keys are read off a screen or pasted, so spaces around them are never part of them; a password's are.
 */
export function typedInput(
  ask: GuideSettingAsk,
  typedParts: Readonly<Record<string, TypedPart>>,
  values: Readonly<Record<string, string>>,
): { input: Record<string, unknown>; typed: string[] } {
  let input = ask.input;
  const typed: string[] = [];
  for (const f of ask.fields) {
    const value = values[f.id];
    if (value === undefined || !value.trim()) continue;
    const field = typedParts[f.path]?.field;
    const exact = field !== undefined && AS_TYPED.has(field) ? value : value.trim();
    input = withValueAt(input, f.path, exact);
    typed.push(exact);
  }
  return { input, typed };
}

async function accountOf(db: Db, accountId: string) {
  const [row] = await db.select().from(accounts).where(eq(accounts.id, accountId));
  return row ?? null;
}

/**
 * The person's press on a typed setting's card: Not now, or what they typed put into the input and the op run once, as
 * them. A missing part, or one the op says is wrong, keeps the card open with the field marked, so they can type it
 * again; any other refusal ends the card with the op's own words.
 */
export async function answerTypedSetting(
  services: Services,
  place: PersonalPlace,
  ask: GuideSettingAsk,
  actionId: string,
  values: Readonly<Record<string, string>>,
  locale: string | null,
): Promise<SavedSetting> {
  if (actionId === TYPED_DECLINE)
    return { outcome: 'declined', label: tServer(locale, 'settings.typed.declined') };
  // Only a typed setting, into the parts the map says the person types: a card can't run anything else.
  const typedParts = assistantSetting(ask.op).typed ?? {};
  if (!ask.fields.length || ask.fields.some((f) => !Object.hasOwn(typedParts, f.path)))
    return {
      outcome: 'failed',
      refusal: tServer(locale, 'settings.typed.unavailable'),
      label: tServer(locale, 'settings.typed.failed'),
    };
  const missing = ask.fields.filter((f) => !f.optional && !(values[f.id] ?? '').trim());
  if (missing.length) {
    const text = tServer(locale, 'settings.typed.missing');
    throw guideError(
      'invalid_values',
      text,
      Object.fromEntries(missing.map((f) => [`values.${f.id}`, [text]])),
    );
  }
  // The connection it goes to moved, or got another sign-in, since the card was made: nothing is sent.
  const moved = ask.bound ? await changedSince(services, ask.bound) : null;
  if (moved)
    return {
      outcome: 'failed',
      refusal: tServer(locale, 'settings.typed.moved', { name: moved }),
      label: tServer(locale, 'settings.typed.failed'),
    };
  const { input, typed } = typedInput(ask, typedParts, values);
  const dispatcher = sessionDispatcherOf(services);
  const account = await accountOf(services.db, place.accountId);
  if (!dispatcher || !account)
    return {
      outcome: 'failed',
      refusal: tServer(locale, 'settings.typed.unavailable'),
      label: tServer(locale, 'settings.typed.failed'),
    };
  const run = () =>
    dispatcher.runForAssistant(account, place.agent.id, ask.op, input, { typedByPerson: true });
  const movedMeanwhile = async (): Promise<SavedSetting> => ({
    outcome: 'failed',
    refusal: tServer(locale, 'settings.typed.moved', {
      name: (await changedSince(services, ask.bound ?? {})) ?? '',
    }),
    label: tServer(locale, 'settings.typed.failed'),
  });
  let answer: Awaited<ReturnType<typeof run>>;
  try {
    // Bound to where the card said: a connection that moves while it runs refuses to take what was typed.
    answer = ask.bound ? (await signingOnlyAs(ask.bound, run)).value : await run();
  } catch (err) {
    if (!(err instanceof ConnectionChangedError)) throw err;
    return movedMeanwhile();
  }
  // The op said no because the connection moved while it ran (it answers as a conflict): say that, as before it ran.
  if (answer.type === 'error' && ask.bound && (await changedSince(services, ask.bound)))
    return movedMeanwhile();
  if (answer.type !== 'error') {
    const went = howItWent(answer.type === 'result' ? answer.output : null);
    if (went === 'wrong')
      throw guideError(
        'invalid_values',
        tServer(locale, 'settings.typed.wrong'),
        Object.fromEntries(
          ask.fields.map((f) => [`values.${f.id}`, [tServer(locale, 'settings.typed.wrong')]]),
        ),
      );
    if (went === 'failed')
      return {
        outcome: 'failed',
        refusal: tServer(locale, 'settings.typed.checkFailed'),
        label: tServer(locale, 'settings.typed.failed'),
      };
    return {
      outcome: went === 'started' ? 'started' : 'done',
      label: tServer(locale, went === 'started' ? 'settings.typed.started' : 'settings.typed.done'),
    };
  }
  // A typed part the op refused (a Wi-Fi password too short, a code that doesn't fit, a token the service turned away):
  // the person types it again. An op names the field by its whole path or only its last part (`apiKey` for
  // `body.apiKey`), or says by its code which kind of part was wrong; a bare “not valid” on a card of one part is that
  // part.
  const kinds = refusedKinds(answer.details);
  const lone = answer.code === 'validation_failed' && !answer.fields && ask.fields.length === 1;
  const wrong = ask.fields.filter(
    (f) =>
      lone ||
      kinds.includes(typedParts[f.path]?.field ?? '') ||
      Object.keys(answer.fields ?? {}).some(
        (k) => k === f.path || k.endsWith(`.${f.path}`) || f.path.endsWith(`.${k}`),
      ),
  );
  const refusal = scrub(answer.message, typed);
  if (wrong.length)
    throw guideError(
      'invalid_values',
      refusal,
      Object.fromEntries(wrong.map((f) => [`values.${f.id}`, [tServer(locale, 'settings.typed.wrong')]])),
    );
  return { outcome: 'failed', refusal, label: tServer(locale, 'settings.typed.failed') };
}

export const TYPED_SETTING_COMMANDS = [askTypedSetting];
