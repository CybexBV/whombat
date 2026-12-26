/** Check the managed fake's answer at the negotiated minor before it leaves the box. */
import {
  answerForMinor,
  errorForMinor,
  HOME_API,
  HOME_MOVE_IN_MINOR,
  type HomeCallName,
  type HomeError,
  homeAnswerOutput,
} from '@whombat/home-api/v2';
import { isInsightsCall } from '../homeBox/fakeInsights';

export type CallResult = { ok: true; output: unknown } | { ok: false; error: HomeError };

export function fakeWorldAnswer(
  call: HomeCallName,
  result: CallResult,
  minor: number,
  from?: { kind?: string; combineLive?: boolean },
): CallResult {
  if (!result.ok) return { ok: false, error: errorForMinor(result.error, minor, HOME_API) };
  // From 2.22 the preview says what it read, and what the folder added that the connection doesn't show.
  if (call === 'import.preview' && minor >= HOME_MOVE_IN_MINOR) {
    const files = from?.kind === 'zip';
    const live = !files || from?.combineLive === true;
    result.output = {
      ...(result.output as object),
      sources: { live, files, fromFiles: files ? { yamlEntities: 3, starts: true } : null },
    };
  }
  // Every answer in Home API 2's own shape, as the app reads it.
  try {
    return {
      ok: true,
      output: answerForMinor(call, homeAnswerOutput(call, result.output), minor),
    };
  } catch (error) {
    if (!isInsightsCall(call) && call !== 'presence.location' && call !== 'presence.live')
      console.error(`The fake Home box's answer to ${call} doesn't fit Home API 2`, error);
    return { ok: false, error: { code: 'unknown_call', call } };
  }
}
