import { tCore } from '../i18n/catalog.js';

/** The message people see when their text doesn't fit (`messageTextFits`), in a locale. */
export function messageTooLong(locale?: string | null): string {
  return tCore(locale, 'message.tooLong');
}

/** What a deleted thread root shows instead of its text, in a locale. */
export function messageDeletedText(locale?: string | null): string {
  return tCore(locale, 'message.deleted');
}

/** Beside the time of an edited message, in a locale. */
export function messageEditedLabel(locale?: string | null): string {
  return tCore(locale, 'message.edited');
}
