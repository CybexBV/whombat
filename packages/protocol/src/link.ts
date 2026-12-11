/**
 * Whombat Link (contracts 4.4; Whombat docs/decisions/whombat-link.md, one-environment.md): the one paid service, remote
 * access without port forwarding (the box's own address through the door), push to the phone apps and the apps away
 * from home. These are the shapes every side shares: the Link state, the one-time code the box shows at the start, a
 * phone's push token and the price people see. Cross-language where the device API and the manager socket use them;
 * the price and the offer sentence are TypeScript only.
 */
import { coreTranslator } from '@whombat/core/i18n';
import { z } from 'zod';
import { CLAIM_CODE_ALPHABET, foldTypedCode } from './claim/alphabet.js';

/**
 * Where a box stands with Link. Control is the authority (billing); the manager learns it from every ticket answer.
 * - `off`: never turned on, or the owner turned it off;
 * - `starting`: the box asked (`link.begin`) and waits for the person to confirm its code at `app.whombat.com/link`,
 *   or for an address when the day's new labels ran out;
 * - `on`: linked and paid for (the free month, a subscription, or a comp);
 * - `grace`: the subscription ended or the free month ran out without a card; everything still works until
 *   `graceEndsAt` (7 days), and the box asks for Tailscale and the paper copy of the backup details;
 * - `ended`: after grace. The address, phone push, remote help and shared links stop; the label stays the box's.
 */
export const LINK_STATES = ['off', 'starting', 'on', 'grace', 'ended'] as const;
export const LinkState = z.enum(LINK_STATES);
export type LinkState = z.infer<typeof LinkState>;

/** How long Link keeps working after it ended (Whombat whombat-link.md). */
export const LINK_GRACE_S = 7 * 86_400;
/** The free month: 30 days, once per account, at most three boxes during it (Whombat link-per-account.md). */
export const LINK_TRIAL_DAYS = 30;
export const LINK_TRIAL_BOXES_MAX = 3;

/**
 * The price as people see it when control sends no offer of its own (`LinkOffer`): one place, so the installer, the
 * pages and the account site agree. VAT included, per account (Whombat link-per-account.md): the month's or the year's
 * price covers `LINK_BOXES_INCLUDED` boxes (Whombats and Home boxes alike), and each box beyond them adds
 * `LINK_EXTRA_BOX_CENTS` a month or `LINK_EXTRA_BOX_YEAR_CENTS` a year. Paid by the month or by the year, chosen at
 * checkout and switched in Stripe's portal.
 */
export const LINK_PRICE_CENTS = 400;
export const LINK_PRICE_CURRENCY = 'EUR';
export const LINK_PRICE_TEXT = '€4 a month';
export const LINK_PRICE_YEAR_CENTS = 4_000;
export const LINK_PRICE_YEAR_TEXT = '€40 a year';
export const LINK_BOXES_INCLUDED = 3;
export const LINK_EXTRA_BOX_CENTS = 150;
export const LINK_EXTRA_BOX_YEAR_CENTS = 1_500;
export const LINK_TRIAL_TEXT = 'First month free';

/**
 * Link Backup (Whombat link-per-account.md): the space an account gets at Whombat Link for copies of its boxes'
 * backups, in decimal GB. `LINK_BACKUP_INCLUDED_GB` with up to `LINK_BOXES_INCLUDED` billed boxes, plus
 * `LINK_BACKUP_EXTRA_BOX_GB` for each billed box beyond them; `LINK_BACKUP_TRIAL_GB` during a free month without a card.
 * The copies stay readable `LINK_BACKUP_KEEP_AFTER_END_DAYS` after Link Backup or Link ends, then they are deleted; a
 * deleted copy waits `LINK_BACKUP_TRASH_DAYS` in the trash before it is gone.
 */
export const LINK_BACKUP_INCLUDED_GB = 50;
export const LINK_BACKUP_EXTRA_BOX_GB = 10;
export const LINK_BACKUP_TRIAL_GB = 10;
export const LINK_BACKUP_KEEP_AFTER_END_DAYS = 30;
export const LINK_BACKUP_TRASH_DAYS = 30;

/**
 * The one offer sentence (“First month free, then €4 a month for up to 3 boxes”; a box is a Whombat or a Whombat Home):
 * the installer, the box's Settings, the account site and control's e-mails all show this, never their own wording. Not
 * on the iPhone (no price there).
 */
export const LINK_OFFER_TEXT = `${LINK_TRIAL_TEXT}, then ${LINK_PRICE_TEXT} for up to ${LINK_BOXES_INCLUDED} boxes`;

/** The offer sentence in the person's language: “Eerste maand gratis, daarna €4 per maand voor maximaal 3 boxen”. */
export function linkOfferText(locale?: string | null): string {
  const tr = coreTranslator(locale);
  return tr.t('link.offer', {
    trial: tr.t('link.trial'),
    price: tr.t('link.price'),
    boxes: LINK_BOXES_INCLUDED,
  });
}

/**
 * The one-time code the box shows when Link starts (`XXXX-XXXX`, the claim alphabet in upper case): the person types
 * it at `app.whombat.com/link` to confirm the box into their account. It lives `LINK_CODE_TTL_S` and links one box.
 * The other direction, a code from the account typed at the box, is `AccountLinkCode` (4.3).
 */
export const LINK_CODE_RE = /^[ABCDEFGHJKMNPQRTVWXY]{4}-[ABCDEFGHJKMNPQRTVWXY]{4}$/;
export const LinkCode = z.string().regex(LINK_CODE_RE);
export type LinkCode = z.infer<typeof LinkCode>;
export const LINK_CODE_TTL_S = 900;
/** The page on the account site where the code is typed. */
export const LINK_PAGE_PATH = '/link';

/**
 * A code as a person typed it, in the form `LinkCode` wants (upper case, `XXXX-XXXX`), or null when it can't be one:
 * spaces and hyphens anywhere are dropped and only a–z is upper-cased, as for a claim code (so `ﬀ` never becomes `FF`),
 * then exactly eight letters of the claim alphabet must remain.
 */
export function normalizeLinkCode(input: string): string | null {
  const letters = foldTypedCode(input);
  if (letters.length !== 8) return null;
  for (const c of letters) if (!CLAIM_CODE_ALPHABET.includes(c)) return null;
  return `${letters.slice(0, 4)}-${letters.slice(4)}`;
}

/** A page on the account site the box shows: `https://…`, printable ASCII. */
export const LinkPageUrl = z
  .string()
  .min(12)
  .max(256)
  .regex(/^https:[/][/][\x21-\x7e]+$/);

/**
 * A browser's Web Push keys (RFC 8291, Push API `PushSubscription.toJSON()`), carried inside `NativePushToken.webPush`
 * when `platform === 'webpush'` so a box can register browser notifications through Link without a cloud session.
 */
export const WebPushKeys = z.strictObject({
  p256dh: z.string().regex(/^[A-Za-z0-9_-]{87}$/),
  auth: z.string().regex(/^[A-Za-z0-9_-]{22}$/),
  expirationTime: z.number().int().min(0).max(4_102_444_800_000).nullable(),
});
export type WebPushKeys = z.infer<typeof WebPushKeys>;

/**
 * A device's push token handed to its box (`push.token.set`): APNs, FCM, or a browser's Web Push endpoint + keys
 * (`platform: 'webpush'`, `token` the HTTPS push endpoint, `appId: 'webpush'`, `webPush` its keys). Kept as one flat
 * shape so the manager's Go passes it straight through to control (`push.register`).
 */
export const NativePushToken = z.strictObject({
  platform: z.enum(['apns', 'fcm', 'webpush']),
  token: z
    .string()
    .min(16)
    .max(4_096)
    .regex(/^[\x21-\x7e]+$/),
  appId: z
    .string()
    .min(1)
    .max(200)
    .regex(/^[A-Za-z0-9._:-]+$/),
  webPush: WebPushKeys.optional(),
});
export type NativePushToken = z.infer<typeof NativePushToken>;

const WEB_PUSH_ENDPOINT_RE = /^https:[/][/][\x21-\x7e]+$/;

/** Whether `token` carries the fields its platform requires (`webPush` and an HTTPS endpoint iff `webpush`). */
export function nativePushTokenComplete(token: NativePushToken): boolean {
  if (token.platform === 'webpush') {
    return (
      token.webPush !== undefined && token.token.length <= 2_048 && WEB_PUSH_ENDPOINT_RE.test(token.token)
    );
  }
  return token.webPush === undefined;
}
