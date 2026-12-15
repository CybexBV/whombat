/**
 * Whombat's answer to `homeBox.call` (docs/decisions/home.md): the move from Home Assistant's own two calls, for the
 * Whombat's owner. `ha.candidates` lists the Home Assistants this Whombat's connections reach, each tested live, and
 * `ha.handOver` makes the Home box a token of its own in one of them, which the person's app gives the Home box. The
 * Whombat links no Home box and never reaches one: the dispatcher refuses every other `homeBox.call` before it gets
 * here.
 */
import {
  type HaCandidates,
  type HaHandOverInput,
  HOME_API,
  HOME_CALLS,
  HOME_HA_FILES_MINOR,
  type HomeAnswer,
  type HomeError,
  homeApiAgreement,
  readCall,
} from '@whombat/home-api/v2';
import type { HomeBoxCallInput, HomeBoxHaFilesInput } from '@whombat/protocol/session';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import { catalogConnections, principals } from '../db/schema/index';
import { ApiError } from '../lib/errors';
import type { SessionOpContext } from '../managed/dispatcher';
import { isMemberSession, type SessionPrincipal } from '../managed/trust';
import type { Services } from '../services';
import { HA_FOLDER_READ_MS, HaFolderProblem, readHaFolder } from './ha-folder';
import {
  type HaHandoverOptions,
  haHintOf,
  handOverHomeAssistant,
  listHaCandidates,
  publicHaUrl,
} from './ha-handover';

/** The two calls a Whombat still answers in `homeBox.call`. */
export const HA_HANDOVER_CALLS: ReadonlySet<string> = new Set(['ha.candidates', 'ha.handOver']);

const answerOk = (output: unknown): HomeAnswer => ({ ok: true, api: HOME_API, output });
const answerErr = (error: HomeError): HomeAnswer => ({ ok: false, api: HOME_API, error });

/** The Whombat's owner: a person signed in with the account, not a member and not the assistant. */
function isOwner(principal: SessionPrincipal): boolean {
  return !isMemberSession(principal) && !principal.assistant && Boolean(principal.account);
}

/** The burrows this account owns on this Whombat (non-member, active person principals). */
async function ownerBurrowIds(services: Services, accountId: string): Promise<string[]> {
  const rows = await services.db
    .select({ burrowId: principals.burrowId })
    .from(principals)
    .where(
      and(
        eq(principals.accountId, accountId),
        eq(principals.kind, 'person'),
        isNull(principals.memberAccess),
        isNull(principals.memberRemovedAt),
      ),
    );
  return [...new Set(rows.map((r) => r.burrowId))];
}

/** Answers one `homeBox.call` for the move from Home Assistant. */
export async function answerHaHandOver(
  services: Services,
  principal: SessionPrincipal,
  call: HomeBoxCallInput,
  options: HaHandoverOptions = {},
): Promise<HomeAnswer> {
  const agreed = homeApiAgreement(call.api, HOME_API);
  if (!agreed.ok)
    return answerErr({ code: 'unsupported_version', homeBox: HOME_API, whoMustUpdate: agreed.whoMustUpdate });
  const parsed = readCall('whombat', call.call, call.input, call.api.minor, HOME_API.minor);
  if (!parsed.ok) return answerErr(parsed.error);
  if (!HA_HANDOVER_CALLS.has(parsed.call)) return answerErr({ code: 'unknown_call', call: parsed.call });
  if (HOME_CALLS[parsed.call].whombatOwner && !isOwner(principal))
    return answerErr({ code: 'not_allowed', need: 'owner' });

  const scoped: HaHandoverOptions =
    options.burrowIds !== undefined || !principal.account
      ? options
      : { ...options, burrowIds: await ownerBurrowIds(services, principal.account.id) };

  if (parsed.call === 'ha.candidates') {
    // From 2.19 each Home Assistant says whether this Whombat reads its folder too; an older asker hears none of it.
    const withFiles = call.api.minor >= HOME_HA_FILES_MINOR && principal.account;
    const listed = await listHaCandidates(
      services,
      withFiles ? { ...scoped, account: options.account ?? principal.account?.id } : scoped,
    );
    return answerOk(withFiles ? listed : withoutFiles(listed));
  }
  const input = parsed.input as HaHandOverInput;
  const res = await handOverHomeAssistant(services, input.connection, input.box, input.home ?? '', scoped);
  return res.ok ? answerOk(res.output) : answerErr(res.error);
}

/** The candidates as an asker below 2.19 hears them: without `files`. */
function withoutFiles(listed: HaCandidates): HaCandidates {
  return { candidates: listed.candidates.map(({ files: _files, ...rest }) => rest) };
}

/** The refusal of a folder read, in the words the apps read (`details.code: ha_files`, `details.problem`). */
function folderRefusal(problem: HaFolderProblem['problem']): ApiError {
  const words: Record<HaFolderProblem['problem'], string> = {
    no_server: 'This Whombat has no SSH server for that Home Assistant.',
    unreachable: 'The Home Assistant server didn’t answer over SSH.',
    refused: 'The Home Assistant server refused the SSH key.',
    host_key: 'The Home Assistant server showed another host key than the trusted one.',
    no_folder: 'Home Assistant’s folder isn’t on that server.',
    slow: 'Reading Home Assistant’s folder over SSH took too long.',
  };
  const code =
    problem === 'no_server'
      ? 'not_found'
      : problem === 'unreachable' || problem === 'slow'
        ? 'unavailable'
        : 'conflict';
  return new ApiError(code, words[problem], { details: { code: 'ha_files', problem } });
}

/**
 * `homeBox.haFiles` (session minor 138; docs/decisions/home.md HOM-275): Home Assistant's folder, read over one of the
 * owner's SSH servers at that connection's address, as a zip of only what Home's Bring in opens. The Whombat's owner
 * only; nothing of it is kept or logged but how many files and bytes.
 */
export async function haFolderExport(
  services: Services,
  principal: SessionPrincipal,
  input: HomeBoxHaFilesInput,
  options: HaHandoverOptions & { signal?: AbortSignal } = {},
): Promise<{ zip: Uint8Array; name: string }> {
  if (!isOwner(principal) || !principal.account)
    throw new ApiError('not_allowed', 'Only the Whombat’s owner reads Home Assistant’s folder.');
  const account = principal.account.id;
  const burrowIds = options.burrowIds ?? (await ownerBurrowIds(services, account));
  if (burrowIds.length === 0) throw folderRefusal('no_server');
  const [row] = await services.db
    .select()
    .from(catalogConnections)
    .where(
      and(
        eq(catalogConnections.id, input.connection),
        eq(catalogConnections.catalogId, 'homeassistant'),
        inArray(catalogConnections.burrowId, [...burrowIds]),
      ),
    );
  const url = row ? publicHaUrl(row.baseUrl) : null;
  if (!row || !url) throw new ApiError('not_found', 'There is no such Home Assistant connection.');
  // One time for all of it, asking Home Assistant included.
  const until = Date.now() + (options.folder?.readMs ?? HA_FOLDER_READ_MS);
  const hint = await haHintOf(services, row, options, until);
  try {
    const read = await readHaFolder(services, { account, burrowIds }, url, hint, {
      ...options.folder,
      until,
      ...(options.signal ? { signal: options.signal } : {}),
    });
    services.log.info(
      { files: read.files, bytes: read.bytes, leftOut: read.leftOut, zip: read.zip.byteLength },
      'home: read Home Assistant’s folder over SSH for Bring in',
    );
    return { zip: read.zip, name: 'home-assistant.zip' };
  } catch (err) {
    if (err instanceof HaFolderProblem) throw folderRefusal(err.problem);
    throw err;
  }
}

export const HA_HANDOVER_SESSION_HANDLERS = {
  'homeBox.call': (c: SessionOpContext, input: HomeBoxCallInput) =>
    answerHaHandOver(c.services, c.principal, input),
} as const;
