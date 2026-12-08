/**
 * Whombat Home rule and scene drafts made by talking to the assistant (docs/decisions/home.md HOM-98, HOM-108):
 * the assistant reads rooms, devices, rules and scenes over the link's `agents` job and drafts a new or changed rule
 * or scene (`rules.draft`, `scenes.draft`). Whombat posts the Home box's own plain sentence (`says`) in the turn's
 * thread as a server-made `homebox_draft` card. Only the person saves it on the Home box in their own sealed session
 * (`rules.save`, `scenes.save`), where a new rule always starts off, and then records the card's settled state in Chat.
 * The assistant can never save, switch on, delete or apply a rule or scene.
 */
import { z } from 'zod';
import { tCore } from '../i18n/catalog.js';
import { PrincipalId } from '../ids.js';
import { Timestamp } from './common.js';

/** Maximum length of the assistant's optional sentence above a Home draft card. */
export const HOMEBOX_DRAFT_MESSAGE_MAX = 300;

/** Home box Ed25519 peer id (`12D3KooW…`), matching `@whombat/home-api/v2` `PeerIdString`. */
export const HomeBoxPeerId = z.string().regex(/^12D3KooW[1-9A-HJ-NP-Za-km-z]{40,60}$/);
export type HomeBoxPeerId = z.infer<typeof HomeBoxPeerId>;

/** A Home box draft id (`hd_…`), waiting 24 hours on the Home box for a person to save it. */
export const HomeBoxDraftId = z.string().regex(/^hd_[a-z2-7]{16}$/);
export type HomeBoxDraftId = z.infer<typeof HomeBoxDraftId>;

/** A Home box rule id (`hr_…`). */
export const HomeBoxRuleId = z.string().regex(/^hr_[a-z2-7]{16}$/);
export type HomeBoxRuleId = z.infer<typeof HomeBoxRuleId>;

/** A Home box scene id (`hs_…`). */
export const HomeBoxSceneId = z.string().regex(/^hs_[a-z2-7]{16}$/);
export type HomeBoxSceneId = z.infer<typeof HomeBoxSceneId>;

/** Either a Home box rule id (`hr_…`) or scene id (`hs_…`). */
export const HomeBoxTargetId = z.string().regex(/^(?:hr|hs)_[a-z2-7]{16}$/);
export type HomeBoxTargetId = z.infer<typeof HomeBoxTargetId>;

/** A Home box room or floor id (`kitchen`, `living-room`). */
export const HomeBoxRoomId = z.string().regex(/^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/);
export type HomeBoxRoomId = z.infer<typeof HomeBoxRoomId>;

/** A Home box device id (`living-blind`, `kitchen-ceiling`). */
export const HomeBoxDeviceId = z.string().regex(/^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/);
export type HomeBoxDeviceId = z.infer<typeof HomeBoxDeviceId>;

/** A Home box value or control word (`on`, `level`, `position`). */
export const HomeBoxValueWord = z.string().regex(/^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/);
export type HomeBoxValueWord = z.infer<typeof HomeBoxValueWord>;

/** A Home box value id (`<device>.<word>`, or `sun.elevation` / `sun.azimuth`). */
export const HomeBoxValueId = z
  .string()
  .regex(/^([a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?)\.([a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?)$/);
export type HomeBoxValueId = z.infer<typeof HomeBoxValueId>;

/** Home Assistant automations and energy manager switches a rule may take over. */
export const HomeBoxHaCounterpartId = z
  .string()
  .regex(/^(?:automation\.[a-z0-9_]{1,120}|switch\.energie_manager_[a-z0-9_]{1,100})$/);
export type HomeBoxHaCounterpartId = z.infer<typeof HomeBoxHaCounterpartId>;

/**
 * `waiting`: waiting for the person to save or decline · `saved`: saved on the Home box by the person's own session ·
 * `declined`: person chose Not now · `replaced`: a newer draft for the same rule or scene came after it.
 */
export const HOMEBOX_DRAFT_STATES = ['waiting', 'saved', 'declined', 'replaced'] as const;
export const HomeBoxDraftState = z.enum(HOMEBOX_DRAFT_STATES);
export type HomeBoxDraftState = z.infer<typeof HomeBoxDraftState>;

/** A Home Assistant counterpart shown on the draft card's details and switch-over note. */
export const HomeBoxDraftCounterpart = z.object({
  entity: HomeBoxHaCounterpartId,
  name: z.string().trim().min(1).max(80),
});
export type HomeBoxDraftCounterpart = z.infer<typeof HomeBoxDraftCounterpart>;

/** The existing rule's or scene's name and sentence shown under “Before” when drafting a change. */
export const HomeBoxDraftBefore = z.object({
  name: z.string().trim().min(1).max(80),
  says: z.string().trim().min(1).max(600),
});
export type HomeBoxDraftBefore = z.infer<typeof HomeBoxDraftBefore>;

/**
 * A server-made card posted in the owner's Chat thread when the assistant drafts a Whombat Home rule or scene.
 * Stored inline on the message row (no Home tables in Whombat's database). The apps call `rules.save` / `scenes.save`
 * in the person's own sealed Home box session using `box` and `draftId`, then record the outcome with
 * `messages.decideHomeBoxDraft`.
 */
export const HomeBoxDraftCard = z.object({
  kind: z.literal('homebox_draft'),
  draftKind: z.enum(['rule', 'scene']),
  box: HomeBoxPeerId,
  boxName: z.string().trim().min(1).max(80),
  draftId: HomeBoxDraftId,
  /** Existing rule (`hr_…`) or scene (`hs_…`) when changing one; null for a new rule or scene. */
  targetId: HomeBoxTargetId.nullable(),
  name: z.string().trim().min(1).max(80),
  /** Plain sentence written by the Home box itself from the draft's parts. */
  says: z.string().trim().min(1).max(600),
  /** Previous version's name and sentence when changing an existing rule or scene; null for a new one. */
  before: HomeBoxDraftBefore.nullable(),
  /** For a rule: `'off'` for a new rule (always starts off), or the existing rule's switch; null for a scene. */
  willBe: z.enum(['off', 'on']).nullable(),
  /** Rooms a rule acts in (empty for whole home), or `[room]` for a room scene. */
  rooms: z.array(HomeBoxRoomId).max(16),
  /** Every value id (`device.control`) it would set. */
  sets: z.array(HomeBoxValueId).max(1024),
  /** Home Assistant counterparts a rule would take over (empty for scenes). */
  takesOver: z.array(HomeBoxDraftCounterpart).max(8),
  /** When the draft expires on the Home box (24 hours from drafting). */
  until: Timestamp,
  state: HomeBoxDraftState,
  /** The rule or scene id returned by the Home box once saved; null before saved. */
  savedId: HomeBoxTargetId.nullable().default(null),
  /** Whether the saved rule is on (false for a new rule; null for scenes or before saved). */
  savedOn: z.boolean().nullable().default(null),
  decidedById: PrincipalId.nullable().default(null),
  decidedAt: Timestamp.nullable().default(null),
});
export type HomeBoxDraftCard = z.infer<typeof HomeBoxDraftCard>;

/** Refusal when a non-owner turn, automation step or outsiders' turn tries to read or draft Whombat Home rules. */
export const HOMEBOX_DRAFT_NOT_HERE =
  'Whombat Home automations and scenes are read and drafted only when the owner asks in their own conversation.';

/** Default sentence above a Home draft card when the assistant gives no custom `message`. */
export function homeBoxDraftMessageText(
  draftKind: 'rule' | 'scene',
  change: boolean,
  locale?: string | null,
): string {
  const key =
    draftKind === 'rule'
      ? change
        ? 'homeboxDraft.message.ruleChange'
        : 'homeboxDraft.message.ruleNew'
      : change
        ? 'homeboxDraft.message.sceneChange'
        : 'homeboxDraft.message.sceneNew';
  return tCore(locale, key);
}

/** Audit log text when a Home draft card is posted. */
export function homeBoxDraftCardText(name: string, draftKind: 'rule' | 'scene', change: boolean): string {
  const what = draftKind === 'rule' ? 'home automation' : 'home scene';
  return change ? `Drafted changes to the ${what} “${name}”` : `Drafted the ${what} “${name}”`;
}

/** Why a Home draft card can no longer be settled. */
export const HOMEBOX_DRAFT_DECIDED_TEXT: Record<Exclude<HomeBoxDraftState, 'waiting'>, string> = {
  saved: 'This draft was already saved on the Home box.',
  declined: 'You already chose Not now for this draft.',
  replaced: 'A newer draft replaced this one: use that one.',
};

/**
 * How the assistant writes Whombat Home rules and scenes (`homebox_draft_rule`, `homebox_draft_scene`), handed back
 * by `homebox_read` so the served MCP tool schemas stay small while every field stays strictly checked.
 */
export const HOMEBOX_RULES_AUTHORING_GUIDE = `How to draft Whombat Home automations (rules) and scenes for homebox_draft_rule and homebox_draft_scene.

Always read the home first with homebox_read (what:"overview", "room", "devices", "device", "rules", "rule", "scenes") so every device id, control word, value id and writable range matches the real devices on the Home box. Never invent ids or guess ranges.

Rule body (body in homebox_draft_rule) is one of two strict shapes:
1. Steps rule:
   { kind: "steps", when: [1–8], onlyIf: [0–8], do: [1–16], until: { when, do } | null }
   - when (any trigger starts it):
     - { on: "value", value: "<device>.<word>" | "sun.elevation" | "sun.azimuth", test, for?: seconds (0..86400) }
     - { on: "time", at: "HH:MM", days?: ["mon","tue","wed","thu","fri","sat","sun"] }
     - { on: "sun", event: "sunrise" | "sunset", offset: -240..240 (minutes, negative = before), days?: [...] }
     - { on: "every", minutes: 1..1440 }
     - { on: "start" }
   - test (ValueTest):
     - { is: "above", than: number } | { is: "below", than: number }
     - { is: "on", on: boolean } | { is: "open", open: boolean } | { is: "present", present: boolean }
     - { is: "state", states: ["word", ...] }
   - onlyIf (all must hold when it runs):
     - { if: "value", value, test }
     - { if: "time", from: "HH:MM", to: "HH:MM", days?: [...] }
     - { if: "sun", is: "up" | "down" }
     - { if: "any", of: [2–8 single conditions] }
   - do (and until.do, 1–16 steps):
     - { do: "set", device: "<device-id>", control: "<control-word>", value: boolean | number | string }
     - { do: "scene", scene: "hs_..." }
     - { do: "wait", seconds: 1..3600 }
   - until: { when: RuleWhen, do: RuleDo[] } to undo later (e.g. turn a light off after 5 quiet minutes, or open a blind once the sun moves past 290°), or null.
2. Program rule:
   { kind: "program", program: "energy_manager" | "floor_heating_demand", settings: [{ word, value }, ...] }
   Read the existing program rule with homebox_read (what:"rule") first to see its exact setting words and allowed ranges.

takesOver (optional, up to 8): Home Assistant entity ids ("automation.<name>" or "switch.energie_manager_<name>") that switching this rule on will turn off in Home Assistant.

Scenes (homebox_draft_scene):
- { name, room: "<room-id>" | null, sets: [{ device, control, value }, ...] } (1–32 unique device+control pairs; room: null for the whole home).

Important:
- You can only read and draft. Drafting checks everything on the Home box and posts a card with the Home box's own plain sentence.
- Only the person can save a draft on the Home box (new automations always start off) and switch it on. Never claim a rule is saved or switched on.`;
