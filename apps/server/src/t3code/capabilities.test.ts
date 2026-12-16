import { expect, it } from 'vitest';
import { STUB_PROVIDERS } from '../connections/testing/t3code-stub';
import { includeModels } from './capabilities';
import { providersOf } from './providers';

const sol = { provider: 'codex', model: 'gpt-6.1-sol' };
const opus = { provider: 'claudeAgent', model: 'claude-opus-5-5' };
const cursor = { provider: 'cursor', model: 'cursor-fast' };

it('searches once for a saved model the first page left out, in that model’s own account', async () => {
  const body = { providers: STUB_PROVIDERS };
  const short = {
    providers: STUB_PROVIDERS.map((p) =>
      p.providerInstanceId === sol.provider ? { ...p, omittedModels: 1, models: [] } : p,
    ),
  };
  const names: string[] = [];
  const full = await includeModels(short, [sol, opus, sol, cursor], async (name) => {
    names.push(name);
    return body;
  });
  expect(names).toEqual([sol.model]);
  expect(providersOf(short).some((p) => p.instanceId === sol.provider)).toBe(false);
  expect(
    providersOf(full)
      .find((p) => p.instanceId === sol.provider)
      ?.models.map((m) => m.id),
  ).toContain(sol.model);
});
