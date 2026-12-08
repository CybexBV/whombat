/**
 * Small error and refusal helpers shared by the desk service: the desk socket's HTTP refusals (`DeskRefused`), the
 * session errors of `desk.*`, and PIN/voice checks.
 */
import { DESK_WORDS } from '@whombat/core';
import { DESK_ERROR_STATUS, type DeskErrorCode } from '@whombat/protocol/session';
import { ApiError } from '../lib/errors';
import { SessionOpError } from '../managed/session-error';
import type { DictationError } from '../voice/service';
import { newPinRefusal } from './pin';
import type { DeskRow } from './store';

/** A `desk.*` refusal: the generic code of `DESK_ERROR_STATUS`, the desk's own in `details.code`. */
export function deskError(
  code: DeskErrorCode,
  message: string,
  extra: { triesLeft?: number } = {},
): SessionOpError {
  return new SessionOpError(DESK_ERROR_STATUS[code], message, { code, ...extra });
}

/** A request the screen made that the runtime refuses: the desk socket answers with `status` and `code`. */
export class DeskRefused extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'DeskRefused';
  }
}

export const notPaired = () => new DeskRefused(409, 'not_paired', 'Nobody paired this screen.');

/** The same pairing with the same PIN: a PIN checked against `a` may act on `b`. */
export const samePin = (a: DeskRow, b: DeskRow) =>
  a.personId === b.personId && a.pairedAt.getTime() === b.pairedAt.getTime() && a.pinHash === b.pinHash;

export const locked = () => new DeskRefused(409, 'locked', 'Unlock the screen first.');
export const voiceUnavailable = () => new DeskRefused(503, 'voice_unavailable', DESK_WORDS.voiceUnavailable);

/** Why voice typing refused a recording from Talk's mic, as the desk socket says it. */
export function hearRefusal(err: DictationError): DeskRefused {
  const w = DESK_WORDS.dictation;
  switch (err.code) {
    case 'busy':
      return new DeskRefused(409, 'busy', w.busy);
    case 'bad_audio':
      return new DeskRefused(400, 'bad_audio', w.badAudio);
    case 'too_long':
      return new DeskRefused(413, 'too_large', w.tooLong);
    case 'failed':
      return new DeskRefused(503, 'unavailable', w.failed);
    default:
      // No model can hear it now (still downloading, gone), or voice typing's own switch: Talk's voice isn't possible.
      return voiceUnavailable();
  }
}

/** The hosts service didn't answer: the page keeps what it showed and says it can't reach them. */
export const serversUnavailable = () =>
  new DeskRefused(503, 'unavailable', 'I can’t reach your servers right now.');
export const noSuchServer = () => new DeskRefused(404, 'not_found', 'There is no such server.');
/** A voice the box doesn't have now, or a sample it can't make. */
export const noVoice = () => deskError('no_voice', DESK_WORDS.errors.no_voice);
export const noOwnAssistant = () =>
  new ApiError('conflict', 'You need your assistant on this Whombat first.');

/** A new PIN: 4 to 6 digits and not too easy to guess, checked before it is hashed or anything used up. */
export function checkNewPin(pin: string): void {
  const refusal = newPinRefusal(pin);
  if (refusal === 'easy_pin') throw deskError('easy_pin', DESK_WORDS.errors.easy_pin);
  if (refusal === 'shape') throw new ApiError('validation_failed', DESK_WORDS.settings.choosePin);
}

/** `DeskScreen.voices`, a member only when the box names voices it speaks with. */
export function voicesMember(voices: readonly string[] | null): { voices?: string[] } {
  return voices ? { voices: [...voices] } : {};
}

/** The camera's checks on real timers (they don't keep the process up). */
export function realAfter(ms: number, fn: () => void): () => void {
  const timer = setTimeout(fn, ms);
  timer.unref?.();
  return () => clearTimeout(timer);
}
