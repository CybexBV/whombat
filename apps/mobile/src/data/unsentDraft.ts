/**
 * A message the composer let go of that didn't go (MX-02): the box empties as Send is pressed, so a send the Whombat
 * refused or that failed outright would lose what was typed. Its words come back into the box, as the web keeps its
 * draft until a send is taken. Whether it is lost is `@whombat/client`'s `sendWasLost`, the rule the web follows too.
 */
import { type SendEnd, sendWasLost } from '@whombat/client';

export { type SendEnd, sendWasLost };

/**
 * What the box holds once a lost message's words come back: the message alone in an empty box, or the message above
 * what has been typed since (nothing typed is overwritten). Null: the message went, or may have.
 */
export function draftAfterSend(end: SendEnd, sent: string, typedSince: string): string | null {
  if (!sendWasLost(end) || !sent.trim()) return null;
  return typedSince.trim() ? `${sent}\n\n${typedSince}` : sent;
}
