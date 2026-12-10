/**
 * How big a frame, an answer and a live message may be. Every link frame is one message of Whombat's secure channel,
 * and every answer and live message also travels to the apps inside one message of Whombat's session, so each has a
 * hard ceiling. The Home box keeps under it: a list answer stops early and says where to go on (`next`), live values go
 * as several messages (`splitLiveValues`), bytes go as chunks. What still doesn't fit is answered `too_big`, never sent.
 */

/** The largest link frame, as UTF-8 JSON: the secure channel's largest message (65 535 − 16 − 5). */
export const HOME_LINK_FRAME_MAX_BYTES = 65_514;

/**
 * The largest answer (`HomeAnswer`) and live event (`HomeBoxMessageEvent`), as UTF-8 JSON. It leaves room for the link
 * frame around it (`answer`, `live`) and for Whombat's session envelope, whose result is at most 64 KiB.
 */
export const HOME_MESSAGE_MAX_BYTES = 60_000;

/**
 * The UTF-8 length of a string, counted by hand: the phone app's JavaScript engine may lack `TextEncoder`. A lone
 * surrogate counts as U+FFFD (3 bytes), as `TextEncoder` writes it.
 */
export function utf8Length(text: string): number {
  let n = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < text.length) {
      const d = text.charCodeAt(i + 1);
      if (d >= 0xdc00 && d <= 0xdfff) {
        n += 4;
        i++;
      } else n += 3;
    } else n += 3;
  }
  return n;
}

/** The size of a value as UTF-8 JSON, the way it goes over the link and the session. */
export function homeJsonBytes(value: unknown): number {
  return utf8Length(JSON.stringify(value));
}
