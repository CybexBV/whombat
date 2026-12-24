/**
 * The root socket's path about Find My (docs/decisions/remote-help.md RH-19): how the last read of each Mac went, for
 * support to see on a real Mac whether a change works. Counts and times only: never a person, a place or a street, so
 * there is nothing in it that says where anyone is.
 */
import type { Services } from '../services';
import { findMyFor } from './findmy';
import { findMyBackgroundFor } from './findmy-background';
import { findMyConnections, macOf } from './findmy-connection';

type Answer = { status: number; body: unknown };

export async function findMyRootAnswer(
  services: Services,
  method: string,
  parts: readonly string[],
): Promise<Answer> {
  if (parts.length) return { status: 404, body: { code: 'not_found', detail: 'Nothing here.' } };
  if (method !== 'GET') return { status: 405, body: { code: 'method_not_allowed', detail: 'GET.' } };
  const connections = (await findMyConnections(services.db)).map((c) => {
    const server = macOf(c);
    return {
      server,
      everyMinutes: server ? (findMyBackgroundFor(services).about(server)?.everyMinutes ?? null) : null,
    };
  });
  return { status: 200, body: { connections, macs: findMyFor(services).facts() } };
}
