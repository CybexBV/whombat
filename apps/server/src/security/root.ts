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
import { liveFindings } from './reads';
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
  return {
    status: 200,
    body: {
      view,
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
