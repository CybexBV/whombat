/**
 * After an update, the note about it (docs/decisions/update-notes.md). Once a minute, on a box with a release id that
 * isn't held (drained or quarantined):
 *
 * 1. What the box runs is kept with its release (`runtime_releases.runs`): Whombat's version, the system's and the
 *    kernel's at once, the Hermes Agent's once a runner said it.
 * 2. When the manager's last update is to this release from another and no note is about it yet, the note starts:
 *    what the earlier release ran against what this one runs, and the changelog's days in between. It waits up to
 *    `ASSISTANT_WAIT_MS` for the runner to say its Hermes, so a new assistant is told too. When the earlier note is
 *    still unread and about the release this update came from, the new note covers both (`several`).
 * 3. Notes whose turn ended without one, or took too long, are told plainly, and notes go a month after their update
 *    (`update_note.tidy`).
 */
import type { UpdateFacts } from '@whombat/control-contracts/local';
import { and, desc, eq, inArray, lt, or } from 'drizzle-orm';
import { burrows, needsYouSnoozes, runtimeReleases, updateNotes } from '../db/schema/index';
import { dbWrite } from '../db/writes';
import { thePerson } from '../domain/the-person';
import { agentRuntimeOf, loadAgentRow, type PrincipalRow } from '../read/principals';
import { providerReadiness } from '../runtime/readiness';
import type { Services } from '../services';
import { checkStartsOn } from '../things/quiet/defaults';
import { buildInfo } from '../version';
import { changelogBetween, changelogDays } from './changelog';
import { startUpdateNote, tidyUpdateNotes, UPDATE_NOTE_KEPT_MS } from './commands';
import {
  boxChanges,
  mergedRuns,
  readBoxRuns,
  runsDiggerAlone,
  sameRuns,
  UPDATE_NOTE_CHECK,
  UPDATE_NOTE_SHOWS_MS,
} from './facts';

/** How often the pass runs. */
export const UPDATE_NOTE_WATCH_MS = 60_000;
/** How long a note waits for the runner to say which Hermes Agent the assistant runs on now. */
export const ASSISTANT_WAIT_MS = 10 * 60_000;

export interface UpdateNoteOptions {
  /** The manager's update facts as last pushed. */
  update: () => UpdateFacts | null | undefined;
  /** Tests: whether a turn of the person's could run now (else the provider's readiness). */
  ready?: (agent: PrincipalRow, person: PrincipalRow) => Promise<boolean>;
  /** Tests: what the box runs now (else read from the host and the runners). */
  runs?: () => ReturnType<typeof readBoxRuns>;
  /** When the watcher began, for `ASSISTANT_WAIT_MS` (default: its creation). */
  since?: Date;
}

/** The Hermes Agent's version a ready runner reported, or null. */
function assistantVersion(services: Services): string | null {
  const hermes = services.runtime.setupStatus().hermes;
  return hermes?.ready ? (hermes.version?.trim() ?? null) : null;
}

/** Keeps what this release runs, and returns it. */
async function keepRuns(services: Services, releaseId: string, now: ReturnType<typeof readBoxRuns>) {
  const [row] = await services.db
    .select({ runs: runtimeReleases.runs, version: runtimeReleases.version })
    .from(runtimeReleases)
    .where(eq(runtimeReleases.releaseId, releaseId));
  if (!row) return now;
  const merged = mergedRuns(row.runs, now);
  if (!sameRuns(row.runs, merged))
    await dbWrite(services.db, (w) =>
      w.update(runtimeReleases).set({ runs: merged }).where(eq(runtimeReleases.releaseId, releaseId)),
    );
  return merged;
}

/** What an earlier release ran, as far as it was kept (its Whombat version always). */
async function runsOf(services: Services, releaseId: string) {
  const [row] = await services.db
    .select({ runs: runtimeReleases.runs, version: runtimeReleases.version })
    .from(runtimeReleases)
    .where(eq(runtimeReleases.releaseId, releaseId));
  return row ? { whombat: row.version, ...(row.runs ?? {}) } : null;
}

/** Whether the person settled the note about `releaseId` (Settle, or Remind me tomorrow). */
async function settled(services: Services, personId: string, releaseId: string): Promise<boolean> {
  const [row] = await services.db
    .select({ state: needsYouSnoozes.state })
    .from(needsYouSnoozes)
    .where(
      and(
        eq(needsYouSnoozes.personId, personId),
        eq(needsYouSnoozes.refKind, 'update_note'),
        eq(needsYouSnoozes.refId, releaseId),
        inArray(needsYouSnoozes.state, ['ignored', 'acknowledged', 'snoozed']),
      ),
    );
  return !!row;
}

/** One pass for one Whombat; returns the note it started, if any. */
export async function updateNotePass(
  services: Services,
  burrowId: string,
  options: UpdateNoteOptions & { runsNow: ReturnType<typeof readBoxRuns>; releaseId: string; since: Date },
): Promise<'writing' | 'plain' | null> {
  const agent = await loadAgentRow(services.db, burrowId);
  const person = await thePerson(services.db, burrowId);
  if (!agent || !person?.accountId) return null;
  const as = { burrowId, actorId: agent.id };
  const now = services.clock();
  // Tidy only when there is something to tidy: a note still being written, or one older than a month, whatever its
  // state (a box whose notes are all written or plain still lets old ones go).
  const [due] = await services.db
    .select({ id: updateNotes.releaseId })
    .from(updateNotes)
    .where(
      and(
        eq(updateNotes.burrowId, burrowId),
        or(
          eq(updateNotes.state, 'writing'),
          lt(updateNotes.installedAt, new Date(now.getTime() - UPDATE_NOTE_KEPT_MS)),
        ),
      ),
    )
    .limit(1);
  if (due) await services.pipeline.commit(tidyUpdateNotes, {}, as);
  if (!checkStartsOn(UPDATE_NOTE_CHECK)) return null;
  const last = options.update()?.lastUpdate;
  if (!last?.from || last.release !== options.releaseId || last.from === last.release) return null;
  // An update from longer ago than a note shows gets none: it would never be read, and a note a month old is let go
  // above, which must not start it again on the next pass.
  if (now.getTime() - Date.parse(last.at) >= UPDATE_NOTE_SHOWS_MS) return null;
  const [done] = await services.db
    .select({ id: updateNotes.releaseId })
    .from(updateNotes)
    .where(and(eq(updateNotes.burrowId, burrowId), eq(updateNotes.releaseId, last.release)));
  if (done) return null;
  // Wait for a separate engine version only when a runner might still report one.
  if (
    !options.runsNow.assistant &&
    now.getTime() - options.since.getTime() < ASSISTANT_WAIT_MS &&
    !runsDiggerAlone(services.runtime.setupStatus())
  )
    return null;
  // The earlier note, when it is about the release this update came from and the person hasn't read it: one note
  // covers both.
  const [earlier] = await services.db
    .select()
    .from(updateNotes)
    .where(eq(updateNotes.burrowId, burrowId))
    .orderBy(desc(updateNotes.installedAt))
    .limit(1);
  const joins =
    !!earlier &&
    earlier.releaseId === last.from &&
    now.getTime() - earlier.installedAt.getTime() < UPDATE_NOTE_SHOWS_MS &&
    !(await settled(services, person.id, earlier.releaseId));
  const from = joins && earlier ? earlier.fromRelease : last.from;
  const before = await runsOf(services, from);
  const facts = {
    at: new Date(last.at).toISOString(),
    changes: boxChanges(before, options.runsNow),
    changelog: changelogBetween(changelogDays(), from, last.release),
    ...(joins ? { several: true as const } : {}),
  };
  const write = options.ready
    ? await options.ready(agent, person)
    : (await providerReadiness(services, agent, agentRuntimeOf(agent.runtime).provider, person)).ok;
  const out = await services.pipeline.commit(
    startUpdateNote,
    {
      releaseId: last.release,
      fromRelease: from,
      installedAt: facts.at,
      facts,
      personId: person.id,
      write,
    },
    as,
  );
  return out.status === 'ok' && out.result ? out.result.state : null;
}

/** The job: every Whombat with a person, after keeping what this release runs. */
export class UpdateNoteWatcher {
  readonly #since: Date;

  constructor(
    private readonly services: Services,
    private readonly options: UpdateNoteOptions,
  ) {
    this.#since = options.since ?? services.clock();
  }

  async pass(): Promise<void> {
    const services = this.services;
    const releaseId = services.config.WHOMBAT_RELEASE_ID?.trim();
    if (!releaseId || services.schemaAccess !== 'read-write' || services.maintenance.held) return;
    const read = this.options.runs ?? (() => readBoxRuns(buildInfo().version, assistantVersion(services)));
    const runsNow = await keepRuns(services, releaseId, read());
    const rows = await services.db.select({ id: burrows.id }).from(burrows);
    for (const { id } of rows)
      await updateNotePass(services, id, { ...this.options, runsNow, releaseId, since: this.#since }).catch(
        (err) =>
          services.log.warn({ err: String(err).slice(0, 200), burrowId: id }, 'update note: the pass failed'),
      );
  }
}

/** Starts the job on the housekeeping tick; returns the way to stop it. */
export function startUpdateNotes(services: Services, update: UpdateNoteOptions['update']): () => void {
  const watcher = new UpdateNoteWatcher(services, { update });
  return services.housekeeping.add(
    'managed.update-notes',
    UPDATE_NOTE_WATCH_MS,
    () =>
      watcher
        .pass()
        .catch((err) =>
          services.log.warn({ err: String(err).slice(0, 200) }, 'update note: the pass failed'),
        ),
    { first: 'tick' },
  );
}
