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

const encoder = new TextEncoder();

/** The size of a value as UTF-8 JSON, the way it goes over the link and the session. */
export function homeJsonBytes(value: unknown): number {
  return encoder.encode(JSON.stringify(value)).length;
}
