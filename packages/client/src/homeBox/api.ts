/**
 * Whombat Home's one request (`homeBox.call`) as a typed call over a Whombat's session, and its refusals as one error.
 * Only the call: the page's words, views and rules stay in `./index.ts`, so code that only makes the call (the app's
 * services, made before the first screen) doesn't load them.
 */
import {
  HOME_API,
  type HomeCallInput,
  type HomeCallName,
  type HomeCallOutput,
  type HomeError,
  homeAnswerOutput,
} from '@whombat/home-api';
import { sessionOps } from '../session/managed-ops';
import type { ApplianceSession, ChunkSource, UploadStreamOptions } from '../session/types';
import { sendHomeImportZip } from './importUpload';

/** The Home API's calls through this Whombat's session: the output checked against the call's own schema. */
export interface HomeBoxApi {
  /** A Home API 2 review belongs to the sealed session that sent the first control. */
  reviewSession?(): (() => boolean) | null;
  call<N extends HomeCallName>(call: N, input: HomeCallInput<N>): Promise<HomeCallOutput<N>>;
  /**
   * Bring in from a zip: sends the zip of Home Assistant's configuration to this Whombat and answers with the upload's
   * id for `import.preview`. Missing where nothing can take one.
   */
  uploadImport?(
    input: { burrow: string; file: ChunkSource },
    options?: UploadStreamOptions,
  ): Promise<{ upload: string }>;
}

/** A refusal of a Home call (`not_paired`, `wrong_letters`, …): an answer, said in plain words by `homeBoxErrorText`. */
export class HomeBoxError extends Error {
  readonly error: HomeError;
  constructor(error: HomeError) {
    super(`Home box: ${error.code}`);
    this.name = 'HomeBoxError';
    this.error = error;
  }
  get code(): HomeError['code'] {
    return this.error.code;
  }
}

/** The refusal's code, or null for anything else (the session dropped, a box that doesn't have the request). */
export function homeBoxErrorCode(error: unknown): HomeError['code'] | null {
  return error instanceof HomeBoxError ? error.code : null;
}

/** The language a Home box answers in: Dutch for Dutch, English otherwise. */
export function homeLang(locale: string | null | undefined): 'en' | 'nl' {
  return typeof locale === 'string' && locale.toLowerCase().startsWith('nl') ? 'nl' : 'en';
}

/** The Home calls over a box's session, in the language `lang` gives when each is asked. */
export function homeBoxApi(session: ApplianceSession, lang: () => string | null | undefined): HomeBoxApi {
  return {
    async call(call, input) {
      const answer = await sessionOps.homeBoxCall(session, {
        api: HOME_API,
        lang: homeLang(lang()),
        call,
        input: input ?? {},
      });
      return homeBoxOutput(call, answer);
    },
    uploadImport: (input, options) => sendHomeImportZip(session, input, options),
  };
}

/** A Home answer's output, checked against the call's own schema; its refusal thrown as a `HomeBoxError`. */
export function homeBoxOutput<N extends HomeCallName>(
  call: N,
  answer: { ok: true; output: unknown } | { ok: false; error: unknown },
): HomeCallOutput<N> {
  if (!answer.ok) throw new HomeBoxError(answer.error as HomeError);
  return homeAnswerOutput(call, answer.output);
}

export {
  HOME_TABS,
  type HomeTab,
  homeBoxSpoken,
  homePlaceName,
  homePlaceShown,
  MAKERS,
  type Maker,
} from './tabs';
