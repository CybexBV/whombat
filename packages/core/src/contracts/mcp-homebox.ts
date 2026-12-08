/**
 * Whombat Home tools for the assistant (docs/decisions/home.md HOM-59, HOM-98, HOM-108). Spread into `MCP_TOOLS`
 * (`./mcp`); `personal: true`, and served only in the owner's own turns when this Whombat has a linked Home box with
 * the `agents` job (never in an automation step, a member's ask, a capped, outsiders', Looks ahead, update-note,
 * Finance or search-answer turn).
 *
 * The assistant can ONLY read (`homebox_read`) and draft (`homebox_draft_rule`, `homebox_draft_scene`). Drafting
 * validates on the Home box and posts a server-made `homebox_draft` card showing the Home box's own plain sentence
 * (`says`). Only the person can save a draft in their own sealed Home box session (`rules.save`, `scenes.save`), where
 * a new rule always starts off, or switch a rule on (`rules.switch`).
 */
import { z } from 'zod';
import { JsonObject, Timestamp } from '../domain/common.js';
import {
  HOMEBOX_DRAFT_MESSAGE_MAX,
  HomeBoxDeviceId,
  HomeBoxDraftId,
  HomeBoxHaCounterpartId,
  HomeBoxPeerId,
  HomeBoxRoomId,
  HomeBoxRuleId,
  HomeBoxSceneId,
  HomeBoxValueWord,
} from '../domain/homebox-draft.js';
import { MessageId } from '../ids.js';
import { commitOutcome } from './errors.js';
import type { McpTool } from './mcp.js';

/** Linked Home box summary returned by `homebox_read`. */
export const AgentHomeBoxInfo = z.object({
  box: HomeBoxPeerId,
  name: z.string().min(1).max(80),
  role: z.enum(['owner', 'admin', 'member']),
  connected: z.boolean(),
  rulesSupported: z.boolean(),
});
export type AgentHomeBoxInfo = z.infer<typeof AgentHomeBoxInfo>;

/** Device kinds `homebox_read` with `what: "devices"` can filter by (matches `@whombat/home-api`). */
export const HomeBoxDeviceKind = z.enum([
  'light',
  'blind',
  'climate',
  'valve',
  'sensor',
  'presence',
  'contact',
  'charger',
  'energy',
  'ventilation',
  'other',
]);

export const HomeBoxReadWhat = z.enum([
  'overview',
  'room',
  'devices',
  'device',
  'rules',
  'rule',
  'rule_runs',
  'scenes',
]);
export type HomeBoxReadWhat = z.infer<typeof HomeBoxReadWhat>;

export const HomeBoxReadInput = z.object({
  box: HomeBoxPeerId.optional().describe(
    'Which linked Home box to read (peer id). Optional when only one Home box has the Assistant job.',
  ),
  what: HomeBoxReadWhat.default('rules').describe(
    'What to read: rules (list rules + authoring guide), rule (one rule in full, needs rule), rule_runs (a rule’s recent runs, needs rule), scenes (list scenes + guide), overview (rooms and summary), room (one room’s devices, needs room), devices (list devices), device (one device’s values and writable ranges, needs device).',
  ),
  room: HomeBoxRoomId.optional().describe(
    'Room id: required for what:"room"; optional filter for devices, rules and scenes.',
  ),
  device: HomeBoxDeviceId.optional().describe('Device id: required for what:"device".'),
  rule: HomeBoxRuleId.optional().describe('Rule id (hr_…): required for what:"rule" and what:"rule_runs".'),
  kind: HomeBoxDeviceKind.optional().describe('Optional device kind filter for what:"devices".'),
  after: z
    .string()
    .regex(/^[A-Za-z0-9_-]{1,64}$/)
    .optional()
    .describe('Pagination cursor (`next` from the previous page).'),
  limit: z.number().int().min(1).max(100).optional().describe('Page size, at most 100.'),
});
export type HomeBoxReadInput = z.infer<typeof HomeBoxReadInput>;

export const HomeBoxReadOutput = z.object({
  boxes: z.array(AgentHomeBoxInfo).max(8),
  box: HomeBoxPeerId,
  boxName: z.string(),
  what: HomeBoxReadWhat,
  data: JsonObject,
  guide: z.string().optional(),
});
export type HomeBoxReadOutput = z.infer<typeof HomeBoxReadOutput>;

export const HomeBoxDraftRuleInput = z.object({
  box: HomeBoxPeerId.optional().describe(
    'Which linked Home box to draft on. Optional when only one Home box has the Assistant job.',
  ),
  rule: HomeBoxRuleId.optional().describe(
    'Existing rule id (hr_…) to change. Leave out to draft a new rule.',
  ),
  name: z.string().trim().min(1).max(80).describe('A short name the person recognises.'),
  body: JsonObject.describe(
    'Strict RuleBody: {kind:"steps", when:[…], onlyIf:[…], do:[…], until:{when,do}|null} or {kind:"program", program:"energy_manager"|"floor_heating_demand", settings:[…]}. Read homebox_read first for device ids, control words, ranges and the authoring guide.',
  ),
  takesOver: z
    .array(HomeBoxHaCounterpartId)
    .max(8)
    .default([])
    .describe(
      'Home Assistant automation or energy manager switch entity ids (automation.*, switch.energie_manager_*) this rule takes over.',
    ),
  message: z
    .string()
    .trim()
    .max(HOMEBOX_DRAFT_MESSAGE_MAX)
    .optional()
    .describe('Optional short sentence above the card, in your voice.'),
});
export type HomeBoxDraftRuleInput = z.infer<typeof HomeBoxDraftRuleInput>;

export const HomeBoxDraftSceneSet = z.object({
  device: HomeBoxDeviceId,
  control: HomeBoxValueWord,
  value: z.union([z.boolean(), z.number(), z.string().min(1).max(64)]),
});

export const HomeBoxDraftSceneInput = z.object({
  box: HomeBoxPeerId.optional().describe(
    'Which linked Home box to draft on. Optional when only one Home box has the Assistant job.',
  ),
  scene: HomeBoxSceneId.optional().describe(
    'Existing scene id (hs_…) to change. Leave out to draft a new scene.',
  ),
  name: z.string().trim().min(1).max(80).describe('A short name the person recognises.'),
  room: HomeBoxRoomId.nullable().describe('Room id where the scene button sits, or null for the whole home.'),
  sets: z
    .array(HomeBoxDraftSceneSet)
    .min(1)
    .max(32)
    .describe('Values the scene sets (1–32 unique device+control pairs within each value’s writable range).'),
  message: z
    .string()
    .trim()
    .max(HOMEBOX_DRAFT_MESSAGE_MAX)
    .optional()
    .describe('Optional short sentence above the card, in your voice.'),
});
export type HomeBoxDraftSceneInput = z.infer<typeof HomeBoxDraftSceneInput>;

type Personal<I extends z.ZodObject, O extends z.ZodType> = McpTool<I, O> & { personal: true };

const read = <I extends z.ZodObject, O extends z.ZodType>(t: {
  name: string;
  title: string;
  description: string;
  input: I;
  output: O;
}) =>
  ({ ...t, requiredKey: null, readOnly: true as const, personal: true as const }) satisfies Personal<I, O>;

const write = <I extends z.ZodObject, O extends z.ZodType>(t: {
  name: string;
  title: string;
  description: string;
  input: I;
  output: O;
}) =>
  ({ ...t, requiredKey: null, readOnly: false as const, personal: true as const }) satisfies Personal<I, O>;

export const HOMEBOX_MCP_TOOLS = {
  homebox_read: read({
    name: 'homebox_read',
    title: 'Read linked home box',
    description:
      'Read your linked home box: its rules (automations), one rule in full, a rule’s recent runs, its scenes, rooms, devices and writable value ranges, plus the authoring guide for homebox_draft_rule and homebox_draft_scene. Read-only; never changes or switches anything on the box.',
    input: HomeBoxReadInput,
    output: HomeBoxReadOutput,
  }),
  homebox_draft_rule: write({
    name: 'homebox_draft_rule',
    title: 'Draft a home automation',
    description:
      'Draft a new home automation (rule) or a change to an existing one (rule: hr_…) from plain words. The linked home box checks every device, value, range and scene and writes the plain sentence (says); Whombat posts it in this thread as a card waiting for the person’s Save. Only the person can save it on the home box (new rules always start off) and switch it on — you can never save or switch a rule on yourself. Problems come back without a card, so fix them and call again.',
    input: HomeBoxDraftRuleInput,
    output: commitOutcome({
      draftId: HomeBoxDraftId.nullable(),
      ruleId: HomeBoxRuleId.nullable(),
      messageId: MessageId.nullable(),
      says: z.string().nullable(),
      willBe: z.enum(['off', 'on']).nullable(),
      until: Timestamp.nullable(),
      problems: z.array(z.string()),
    }),
  }),
  homebox_draft_scene: write({
    name: 'homebox_draft_scene',
    title: 'Draft a home scene',
    description:
      'Draft a new home scene or a change to an existing one (scene: hs_…). The linked home box checks every device, control and value range and writes the plain sentence (says); Whombat posts it in this thread as a card waiting for the person’s Save. Only the person can save or apply a scene on the home box — saving sets nothing until someone presses it. Problems come back without a card, so fix them and call again.',
    input: HomeBoxDraftSceneInput,
    output: commitOutcome({
      draftId: HomeBoxDraftId.nullable(),
      sceneId: HomeBoxSceneId.nullable(),
      messageId: MessageId.nullable(),
      says: z.string().nullable(),
      until: Timestamp.nullable(),
      problems: z.array(z.string()),
    }),
  }),
} as const;

export type HomeBoxToolName = keyof typeof HOMEBOX_MCP_TOOLS;
/** Every Whombat Home assistant tool: served only in the owner's own turns while a linked Home box has `agents`. */
export const HOMEBOX_TOOL_NAMES = Object.keys(HOMEBOX_MCP_TOOLS) as HomeBoxToolName[];
