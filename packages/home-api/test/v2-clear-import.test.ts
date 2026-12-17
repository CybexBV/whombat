import { expect, it } from 'vitest';
import { CALL_EXAMPLES } from '../src/v2/examples.js';
import {
  askerRefusal,
  ClearImportResult,
  HOME_CALLS,
  HOME_CLEAR_IMPORT_MINOR,
  readCall,
} from '../src/v2/index.js';

it('requires a Home API 2.23 owner session even for the import removal preview', () => {
  const name = 'migration.clearImport';
  expect(HOME_CLEAR_IMPORT_MINOR).toBe(23);
  expect(HOME_CALLS[name].changes).toBe('home_records');
  for (const role of ['member', 'admin'] as const)
    expect(askerRefusal(name, { who: 'person', role })).toMatchObject({ code: 'not_allowed', need: 'owner' });
  expect(askerRefusal(name, { who: 'agent', role: 'owner', jobs: ['agents'] })).toMatchObject({
    code: 'not_allowed',
  });
  expect(readCall('home_box', name, {}, 22, 23).ok).toBe(false);
  expect(readCall('home_box', name, {}, 23, 22).ok).toBe(false);
  const preview = CALL_EXAMPLES[name].output;
  expect(ClearImportResult.safeParse(preview).success).toBe(true);
  expect(ClearImportResult.safeParse({ ...preview, state: 'cleared' }).success).toBe(false);
  for (const input of [{}, { confirm: preview.confirm }])
    expect(readCall('home_box', name, input, 23, 23).ok).toBe(true);
  for (const input of [{ confirm: true }, { confirm: '' }, { confirm: preview.confirm, force: true }])
    expect(readCall('home_box', name, input, 23, 23).ok).toBe(false);
});
