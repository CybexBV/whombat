/**
 * A code project's own settings (docs/decisions/projects-place.md): the own-threads switch and its models, council and
 * finish line over Settings → Software development.
 *
 * STUB: the settings' owner fills these in; the signatures are what the routes call.
 */
import type { CodeProjectSettingsResponse, SaveCodeProjectSettingsBody } from '@whombat/core';
import type { Services } from '../services';

export async function projectSettingsOf(
  _services: Services,
  _burrowId: string,
  _codeProjectId: string,
): Promise<CodeProjectSettingsResponse> {
  throw new Error('Not built yet.');
}

export async function saveProjectSettings(
  _services: Services,
  _ctx: { burrowId: string; personId: string },
  _codeProjectId: string,
  _body: SaveCodeProjectSettingsBody,
): Promise<CodeProjectSettingsResponse> {
  throw new Error('Not built yet.');
}
