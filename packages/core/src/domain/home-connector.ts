import { z } from 'zod';

/** Navigation or a draft for the person's review. No setup step, command, credential or equipment id. */
export const HomeConnectorIntent = z.enum(['compatibility', 'find', 'start', 'resume', 'place']);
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
  })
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
  if (!request.allowed) return false;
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
