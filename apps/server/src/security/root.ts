/**
 * The root socket's paths about known security problems (docs/decisions/remote-help.md RH-19): what the Security page
 * shows and how far each finding is, one CVE as `security_check` looks it up, and a comparison now instead of at the
 * hour, for support to try a change without the owner.
 */
import { CveId } from '@whombat/core';
import { asc } from 'drizzle-orm';
import { burrows } from '../db/schema/index';
import type { Services } from '../services';
import { lookUp } from './agent';
import { firmwareKey } from './firmware';
import { liveFindings } from './reads';
import { looseVersion } from './versions';
import { securityView } from './view';
import { securityFor } from './watch';

type Answer = { status: number; body: unknown };
const problem = (status: number, code: string, detail: string): Answer => ({
  status,
  body: { code, detail },
});

export async function securityRootAnswer(
  services: Services,
  method: string,
  parts: readonly string[],
  body: unknown,
): Promise<Answer> {
  const [burrow] = await services.db
    .select({ id: burrows.id })
    .from(burrows)
    .orderBy(asc(burrows.createdAt), asc(burrows.id))
    .limit(1);
  if (!burrow) return problem(404, 'not_found', 'This Whombat isn’t set up yet.');
  if (parts[0] === 'cve' && parts.length === 2) {
    if (method !== 'GET') return problem(405, 'method_not_allowed', 'GET.');
    const id = CveId.safeParse(parts[1]);
    if (!id.success) return problem(400, 'bad_request', 'A CVE’s id, like CVE-2026-1234.');
    return { status: 200, body: { cve: await lookUp(services, burrow.id, id.data) } };
  }
  if (parts.length) return problem(404, 'not_found', 'Nothing here.');
  if (method === 'POST') {
    if ((body as { compare?: unknown } | null)?.compare !== true)
      return problem(400, 'bad_request', 'Send {"compare": true}.');
    await securityFor(services).compareNow();
  } else if (method !== 'GET') return problem(405, 'method_not_allowed', 'GET or POST.');
  const [view, rows] = await Promise.all([
    securityView(services, burrow.id),
    liveFindings(services.db, burrow.id),
  ]);
  // Report models separately from device identities, so missing firmware and unknown hardware can be told apart.
  const inventory = securityFor(services).inventories.get(burrow.id);
  const firmware = new Map<string, { model: string; known: boolean; devices: number; versions: number }>();
  for (const service of inventory?.services ?? []) {
    for (const device of service.devices ?? []) {
      const model =
        /^[a-z0-9+ .()-]{1,48}$/i.test(device.model) && !/[a-f0-9]{12}/i.test(device.model)
          ? device.model
          : '';
      const group = firmware.get(model) ?? { model, known: !!firmwareKey(model), devices: 0, versions: 0 };
      group.devices++;
      if (looseVersion(device.version)) group.versions++;
      firmware.set(model, group);
    }
  }
  return {
    status: 200,
    body: {
      view,
      firmware: [...firmware.values()],
      history: securityFor(services).store.state.history ?? null,
      findings: rows.map((f) => ({
        id: f.id,
        key: f.key,
        state: f.state,
        verdict: f.verdict,
        urgent: f.urgent,
        tries: f.tries,
        toldAt: f.toldAt,
        ignoredAt: f.ignoredAt,
        targets: f.targets,
        advisories: f.advisories.length,
      })),
    },
  };
}
