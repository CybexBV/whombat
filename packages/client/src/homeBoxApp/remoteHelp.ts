/**
 * Remote help on a Whombat Home (Whombat docs/decisions/home.md, “Remote help on a Whombat Home”): the owner lets Whombat
 * support into the Home box for a while, as on a Whombat. The Home box answers Home API 2.7's `remoteHelp.*` in the
 * person's sealed session in Whombat's own shapes, so the web's and the phone's remote help card work unchanged over
 * `homeRemoteHelpApi`: the state (with whether the box's own Link is on), the passkey's begin under this device's RP
 * ID, turning it on and off, the visits, and a visit's command line read in slices.
 *
 * The passkey's challenge names the Home box's PeerId (`endpoint`): `turnOnRemoteHelp` computes it again with that
 * endpoint and signs nothing else.
 */
import {
  HOME_REMOTE_HELP_MINOR,
  HOME_REMOTE_HELP_VISITS_MAX,
  type HomeApiVersion,
  type HomeCallOutput,
  type PasskeyAssertion,
} from '@whombat/home-api/v2';
import { type RemoteHelpGrant, remoteHelpTranscriptName } from '@whombat/protocol/session';
import { HomeBoxV2Error } from '../homeBox/v2/whombat';
import {
  cleanTranscript,
  type RemoteHelpApi,
  type RemoteHelpState,
  type RemoteHelpTranscript,
} from '../managed/remote-help';
import { OperationError, type RemoteHelpConfirmBegin } from '../session/managed-ops';
import type { HomeAppApi } from './api';

/** Whether a Home box has remote help: Home API 2 from the minor that brought it. */
export function homeRemoteHelpSpoken(
  api: Pick<HomeApiVersion, 'major' | 'minor'> | null | undefined,
): boolean {
  return !!api && api.major === 2 && api.minor >= HOME_REMOTE_HELP_MINOR;
}

/** Remote help over a Home box's session, and the endpoint its passkey's challenge names. */
export interface HomeRemoteHelpApi extends RemoteHelpApi {
  /** The Home box's PeerId: what `turnOnRemoteHelp` checks the challenge against. */
  readonly endpoint: string;
}

/** A command line is read in slices; past this many the record is longer than any the Home box keeps. */
const TRANSCRIPT_SLICES_MAX = 4_096;

/** The state as the card reads it: who granted it is a person of the Home box, never an account the card reads. */
function stateOf(state: HomeCallOutput<'remoteHelp'>): RemoteHelpState {
  const { grant, ...rest } = state;
  return {
    ...rest,
    grant: grant && {
      ...grant,
      grantedBy: {
        accountId: grant.grantedBy.person,
        name: grant.grantedBy.name,
      } as RemoteHelpGrant['grantedBy'],
    },
  };
}

/**
 * The Home box's refusal as Whombat's session would say it (`details.code`, `remoteHelpErrorText` words it), with
 * `details.box` so a Home box's own words are used; any other failure as it came.
 */
function refusal(op: string, error: unknown): unknown {
  if (!(error instanceof HomeBoxV2Error)) return error;
  const e = error.error;
  if (e.code === 'remote_help')
    return new OperationError(op, 409, e.problem, `Home box: ${e.problem}`, { code: e.problem, box: 'home' });
  if (e.code === 'not_found') return new OperationError(op, 404, 'not_found', 'Home box: not found');
  return error;
}

/**
 * `RemoteHelpApi` over the person's session with a Home box at 2.7. `boxPeerId`: the Home box's PeerId, the endpoint
 * the challenge names. `rpId`: the RP this device holds its passkey under (the hosted app's on the phone, the page's on
 * the web; the hosted app's when not given, as `personalPasskey.begin`), which the Home box looks for the person's
 * passkey under.
 */
export function homeRemoteHelpApi(
  app: HomeAppApi,
  where: { boxPeerId: string; rpId?: string },
): HomeRemoteHelpApi {
  const rpId = where.rpId === 'whombat.app' ? 'whombat.app' : 'app.whombat.com';
  const ask = async <T>(op: string, run: () => Promise<T>): Promise<T> => {
    try {
      return await run();
    } catch (error) {
      throw refusal(op, error);
    }
  };
  return {
    endpoint: where.boxPeerId,
    get: () => ask('remoteHelp', async () => stateOf(await app.call('remoteHelp', {}))),
    confirmBegin: (choice) =>
      ask(
        'remoteHelp.confirmBegin',
        async () =>
          (await app.call('remoteHelp.confirmBegin', {
            level: choice.level,
            duration: choice.duration,
            rpId,
          })) as RemoteHelpConfirmBegin,
      ),
    start: ({ level, duration, passkey }) =>
      ask('remoteHelp.start', async () =>
        stateOf(
          await app.call('remoteHelp.start', {
            level,
            duration,
            ...(passkey && { passkey: passkey as PasskeyAssertion }),
          }),
        ),
      ),
    stop: () => ask('remoteHelp.stop', async () => stateOf(await app.call('remoteHelp.stop', {}))),
    visits: (input) =>
      ask('remoteHelp.visits', async () => {
        // An answer fits one frame, so a Home box gives fewer at a time than a Whombat.
        const limit = Math.min(input?.limit ?? HOME_REMOTE_HELP_VISITS_MAX, HOME_REMOTE_HELP_VISITS_MAX);
        const out = await app.call('remoteHelp.visits', {
          ...(input?.before && { before: input.before }),
          limit,
        });
        return out.visits;
      }),
    transcript: (visitId, options) =>
      ask('remoteHelp.transcript', async () => {
        let text = '';
        let from = 0;
        for (let i = 0; i < TRANSCRIPT_SLICES_MAX; i++) {
          if (options?.signal?.aborted) throw options.signal.reason ?? new Error('Stopped');
          const slice = await app.call('remoteHelp.transcript', { visitId, ...(from > 0 && { from }) });
          text += slice.text;
          // A slice that doesn't move on ends it: the Home box has nothing past it.
          if (slice.next === null || slice.next <= from) break;
          from = slice.next;
        }
        return transcriptOf(visitId, text);
      }),
    async hasPasskey() {
      try {
        // Only a passkey of Whombat's under this device's RP ID signs here, not one made for the Home box alone.
        const me = await app.call('me', {});
        return me.ways.some((w) => w.kind === 'passkey' && w.rpId === rpId);
      } catch {
        return null;
      }
    },
  };
}

/** The command line as the modal shows it and the file a download saves. */
function transcriptOf(visitId: string, text: string): RemoteHelpTranscript {
  return {
    name: remoteHelpTranscriptName(visitId),
    text: cleanTranscript(text),
    bytes: new TextEncoder().encode(text),
  };
}
