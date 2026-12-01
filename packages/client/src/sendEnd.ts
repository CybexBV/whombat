/**
 * Whether a message a composer let go of is gone for sure, the one rule the web and the phone both follow (MX-02). A
 * send the Whombat refused, or that failed without reaching it, is lost: its words go back into the box. One that waits
 * for a person's approval goes once approved, and one that may have arrived keeps its bubble (“Not confirmed yet”):
 * neither comes back, so a second copy never follows it.
 */
import { OutcomeUnknownError, wentThrough } from './session/types';

/** How a send ended: the result the Whombat gave, or the error the request threw. */
export type SendEnd = { result: { status: string } } | { error: unknown };

/** Whether the message is gone from the conversation: refused, or failed without reaching the Whombat. */
export function sendWasLost(end: SendEnd): boolean {
  if ('result' in end) return end.result.status !== 'ok' && end.result.status !== 'pending_approval';
  return !(end.error instanceof OutcomeUnknownError) && !wentThrough(end.error);
}
