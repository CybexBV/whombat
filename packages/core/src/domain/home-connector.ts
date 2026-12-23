import { z } from 'zod';

/**
 * Navigation or a draft for the person's review. No setup step, command, credential or equipment id. `help` (session minor
 * 145) is a question asked on a connector's own page in Home: the answer is words, shown there, and never a card.
 */
export const HomeConnectorIntent = z.enum(['compatibility', 'find', 'start', 'resume', 'place', 'help']);
export type HomeConnectorIntent = z.infer<typeof HomeConnectorIntent>;

/** Short public catalogue terms and proposed display names. Keep pasted addresses, codes and files out. */
export const HomeConnectorLabel = z
  .string()
  .trim()
  .min(1)
  .max(60)
  .regex(/^[\p{L}\p{M}\p{N} ’'(),–-]+$/u)
  .refine((value) => {
    const text = value.normalize('NFKC');
    return (
      /\p{L}/u.test(text) &&
      !/\b(?:password|passphrase|passcode|secret|token|key|pin|code|ssid|serial|wachtwoord|sleutel|geheim|pincode|koppelcode|serienummer)\b/iu.test(
        text,
      ) &&
      !/(?:\p{N}[\s\p{Pd}]*){4}|[\da-f]{12}|[a-z\d-]{24}/iu.test(text)
    );
  });

export const HOME_CONNECTOR_ITEMS_MAX = 32;
const count = z.number().int().min(0).max(HOME_CONNECTOR_ITEMS_MAX);
const position = count.min(1);

/** Where on the connector's page the person is. */
export const HOME_CONNECTOR_STEPS = ['page', 'find', 'sign_in', 'choose', 'check', 'done', 'repair'] as const;
export const HomeConnectorStep = z.enum(HOME_CONNECTOR_STEPS);
export type HomeConnectorStep = z.infer<typeof HomeConnectorStep>;
export const HOME_CONNECTOR_GUIDE_MAX = 24;
/**
 * What the assistant knows when someone asks for help there: the step, what Home's own page says at it, what Home found and
 * why the last try failed, each in Home's fixed words. The page's words are the same in every home. No address, network,
 * name of the person's equipment, login or picture is ever among them.
 */
export const HomeConnectorHelp = z.strictObject({
  step: HomeConnectorStep,
  /** Lines of the page as the person reads them, in their language. */
  guide: z
    .array(
      z
        .string()
        .trim()
        .min(1)
        .max(300)
        .regex(/^[^\p{Cc}\p{Zl}\p{Zp}]*$/u, 'one line'),
    )
    .max(HOME_CONNECTOR_GUIDE_MAX),
  /** `none`; `maker`: something of the same maker that may have it; `some`; `whombat`: the person's Whombat has it; null: not looked. */
  found: z.enum(['none', 'maker', 'some', 'whombat']).nullable(),
  problem: z
    .string()
    .regex(/^[a-z][a-z_]{1,39}$/)
    .nullable(),
});
export type HomeConnectorHelp = z.infer<typeof HomeConnectorHelp>;

/** Only facts in the approved preview. "family" is a general question, "unverified" a particular untested model. */
export const HomeConnectorRequest = z
  .strictObject({
    intent: HomeConnectorIntent,
    family: HomeConnectorLabel,
    evidence: z.enum(['verified', 'family', 'unverified', 'unsupported', 'unknown']),
    requires: z.array(z.enum(['bridge', 'interface', 'button', 'local', 'account', 'code'])).max(6),
    allowed: z.boolean(),
    matches: z.number().int().min(0).max(999).optional(),
    devices: count.optional(),
    rooms: count.optional(),
    help: HomeConnectorHelp.optional(),
  })
  .refine((r) => (r.intent === 'help') === (r.help !== undefined), 'help says where the person is')
  .refine((r) =>
    r.intent === 'place'
      ? r.devices !== undefined && r.rooms !== undefined
      : r.devices === undefined && r.rooms === undefined,
  );
export type HomeConnectorRequest = z.infer<typeof HomeConnectorRequest>;

/** Positions start at one in the list the person shared. Only their app has the corresponding ids. */
const placement = z
  .strictObject({ device: position, name: HomeConnectorLabel.optional(), room: position.optional() })
  .refine((item) => item.name !== undefined || item.room !== undefined);

/** A request from ordinary Chat can carry a search term only. Home questions already have a scope. */
export const HomeConnectorChatIntent = z.strictObject({
  intent: HomeConnectorIntent,
  query: HomeConnectorLabel.optional(),
});
export const HomeConnectorProposal = HomeConnectorChatIntent.extend({
  suggestions: z.array(placement).min(1).max(HOME_CONNECTOR_ITEMS_MAX).optional(),
}).refine(
  ({ intent, query, suggestions }) =>
    !suggestions ||
    (intent === 'place' &&
      query === undefined &&
      new Set(suggestions.map((item) => item.device)).size === suggestions.length),
);
export type HomeConnectorProposal = z.infer<typeof HomeConnectorProposal>;

export function homeConnectorCanOffer(request: HomeConnectorRequest): boolean {
  // Help is answered in words, on the page it was asked on: there is nowhere to go.
  if (!request.allowed || request.intent === 'help') return false;
  if (request.intent === 'compatibility' || request.intent === 'find') return true;
  return (
    (request.evidence === 'verified' || request.evidence === 'family') &&
    (request.intent !== 'place' || (!!request.devices && (request.matches ?? 1) <= 1))
  );
}

/** A server check and an app check. Neither the question nor its reply authorises a Home operation. */
export function homeConnectorFits(
  request: HomeConnectorRequest | null,
  proposal: HomeConnectorProposal,
): boolean {
  if (!request) return !proposal.suggestions;
  if (!homeConnectorCanOffer(request) || request.intent !== proposal.intent || proposal.query !== undefined)
    return false;
  if (request.intent !== 'place') return true;
  return !!proposal.suggestions?.every(
    (item) =>
      item.device <= (request.devices ?? 0) && (item.room === undefined || item.room <= (request.rooms ?? 0)),
  );
}
