/**
 * A code project's own settings (docs/decisions/projects-place.md): the own-threads switch and its models, council and
 * finish line over Settings → Software development, read with Settings, what T3 Code can run now and who its own
 * council sits, and kept through the commit pipeline. Which setup a piece of work then runs on is
 * `settings-overrides.ts`.
 */
import {
  type CodeProjectRef,
  type CodeProjectSettingsResponse,
  ProjectSoftwareOverrides,
  type SaveCodeProjectSettingsBody,
  type SoftwareSetup,
} from '@whombat/core';
import { seatSetupOf, t3CouncilSeats } from '../council/members';
import { lastT3Council } from '../council/setups';
import { notFound } from '../lib/errors';
import { ok } from '../routes/define';
import type { Services } from '../services';
import { loadSoftware, missingModels, modelsOf } from '../software/setup';
import { t3Providers } from '../t3code/capabilities';
import { buildFacts, isOwnRepository } from '../t3code/finish';
import { providerOptions } from '../t3code/providers';
import { alsoInOf } from './inventory';
import { effectiveQueue, emptyManagement } from './management';
import { saveCodeProjectSettings } from './settings-commands';
import { overridesOfRow } from './settings-overrides';
import { type CodeProjectRow, codeProjectRow, codeProjectRows } from './store';

/** No choices of its own, as the page reads them. */
const NONE: ProjectSoftwareOverrides = { kinds: {}, council: null, finishLine: null };

/** A setup or a project's own choices as a whole setup, so Settings' readers place its models the same way. */
function asSetup(
  from: Pick<SoftwareSetup, 'kinds'> & { council: SoftwareSetup['council'] | null },
): SoftwareSetup {
  return {
    kinds: from.kinds,
    council: from.council ?? { seats: [], rounds: null, target: null },
    rules: { pullFirst: true, fullAccess: true, finishLines: [] },
  };
}

/** Every model a setup or a project's own choices name, as T3 Code's capabilities look for them. */
function wantedOf(from: Pick<SoftwareSetup, 'kinds'> & { council: SoftwareSetup['council'] | null }) {
  return modelsOf(asSetup(from)).map((m) => ({ provider: m.model.provider, model: m.model.model }));
}

/** The project as the settings page names it. */
async function refOf(services: Services, row: CodeProjectRow): Promise<CodeProjectRef> {
  const all = await codeProjectRows(services.db, row.burrowId);
  return {
    id: row.id as CodeProjectRef['id'],
    t3ProjectId: row.t3ProjectId,
    name: row.name.slice(0, 120) || 'Project',
    repo: row.repo,
    beta: isOwnRepository(row.repo) && (await buildFacts(services).channel()) !== 'production',
    url: null,
    alsoIn: alsoInOf(row, all).map((name) => name.slice(0, 120)),
    favorite: row.favoriteAt !== null,
  };
}

export async function projectSettingsOf(
  services: Services,
  burrowId: string,
  codeProjectId: string,
): Promise<CodeProjectSettingsResponse> {
  const row = await codeProjectRow(services.db, burrowId, codeProjectId);
  if (!row) throw notFound('Project');
  const software = await loadSoftware(services.db, burrowId);
  if (!software) throw notFound('Whombat');
  const { revision, queue } = row.management ?? emptyManagement();
  const overrides = overridesOfRow(row) ?? NONE;
  // A saved model T3 Code leaves off its first page is looked for by name, so the page reads it as it is.
  const wanted = [...wantedOf(software.setup), ...wantedOf(overrides)];
  const [t3, project, sat] = await Promise.all([
    t3Providers(services, burrowId, wanted),
    refOf(services, row),
    lastT3Council(services.db, burrowId),
  ]);
  const options = t3.providers ? providerOptions(t3.providers) : null;
  // Who T3 Code's own council sits now, as Settings → Software development names it.
  const auto = t3.providers ? t3CouncilSeats(t3.providers, sat) : null;
  return {
    project,
    ownThreads: row.ownThreads,
    schedule: { revision, queue: effectiveQueue(queue, services.clock()) },
    overrides,
    setup: software.setup,
    options,
    t3: t3.t3,
    missing: missingModels(asSetup(overrides), options),
    council: auto?.ok ? auto.seats.map(seatSetupOf) : [],
  };
}

export async function saveProjectSettings(
  services: Services,
  ctx: { burrowId: string; personId: string },
  codeProjectId: string,
  body: SaveCodeProjectSettingsBody,
): Promise<CodeProjectSettingsResponse> {
  // The models' names as T3 Code gives them now; a model it leaves off its first page is looked for by name.
  const asked = ProjectSoftwareOverrides.safeParse(body.overrides);
  const { providers } =
    body.overrides && asked.success
      ? await t3Providers(services, ctx.burrowId, wantedOf(asked.data))
      : { providers: null };
  ok(
    await services.pipeline.commit(
      saveCodeProjectSettings,
      { ...body, codeProjectId, options: providers ? providerOptions(providers) : null },
      { burrowId: ctx.burrowId, actorId: ctx.personId },
    ),
  );
  return projectSettingsOf(services, ctx.burrowId, codeProjectId);
}
