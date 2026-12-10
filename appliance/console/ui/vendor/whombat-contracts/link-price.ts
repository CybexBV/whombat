/**
 * From packages/protocol/src/link.ts (`@whombat/protocol`): only the price and offer constants, verbatim.
 */

/**
 * The price as people see it when control sends no offer of its own (`LinkOffer`): one place, so the installer, the
 * pages and the account site agree. VAT included, per account (Whombat link-per-account.md): the month's or the year's
 * price covers `LINK_BOXES_INCLUDED` boxes (Whombats and Home boxes alike), and each box beyond them adds
 * `LINK_EXTRA_BOX_CENTS` a month or `LINK_EXTRA_BOX_YEAR_CENTS` a year. Paid by the month or by the year, chosen at
 * checkout and switched in Stripe's portal.
 */
export const LINK_PRICE_TEXT = '€4 a month';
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
 * The one offer sentence (“First month free, then €4 a month for up to 3 Whombats”): the installer, the box's Settings,
 * the account site and control's e-mails all show this, never their own wording. Not on the iPhone (no price there).
 */
export const LINK_OFFER_TEXT = `${LINK_TRIAL_TEXT}, then ${LINK_PRICE_TEXT} for up to ${LINK_BOXES_INCLUDED} Whombats`;
