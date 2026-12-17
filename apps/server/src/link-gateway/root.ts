/** Look and fix can finish a pairing the owner approved on the connected Pixel.
 * Accept only the owner’s choice of access. Never take credentials, addresses or actions. */
import { ConnectionAccessLevel, CreateConnectionBody, LINK_GATEWAY_CATALOG_ID } from '@whombat/core';
import { z } from 'zod';
import { createConnection } from '../connections/connect';
import { burrows } from '../db/schema/index';
import { thePerson } from '../domain/the-person';
import { ApiError } from '../lib/errors';
import type { Services } from '../services';
import { linkGatewayFor, linkGatewaySecretOf } from './service';

export async function gatewayRootAnswer(services: Services, method: string, body: unknown) {
  if (method === 'POST') {
    const choice = z.strictObject({ access: ConnectionAccessLevel }).safeParse(body);
    if (!choice.success) throw new ApiError('bad_request', 'Give the owner’s choice of access.');
    const [place, other] = await services.db.select({ id: burrows.id }).from(burrows).limit(2);
    if (!place || other) throw new ApiError('bad_request', 'Pair from Connections on this box.');
    const principal = await thePerson(services.db, place.id);
    if (!principal?.accountId) throw new ApiError('not_found', 'No owner.');
    const { row } = await createConnection(
      services,
      { accountId: principal.accountId, burrowId: place.id, principal },
      CreateConnectionBody.parse({
        catalogId: LINK_GATEWAY_CATALOG_ID,
        signIn: 'none',
        access: choice.data.access,
      }),
    );
    services.log.info({ connectionId: row.id }, 'root socket: paired Link Gateway over USB');
    return { status: 200, body: { paired: true, status: row.status } };
  }
  if (method !== 'GET')
    return { status: 405, body: { error: { code: 'method_not_allowed', message: 'GET or POST.' } } };
  const gateway = linkGatewayFor(services);
  const [row] = await gateway.rows();
  if (!row) return { status: 200, body: { paired: false } };
  const secret = linkGatewaySecretOf(services, row);
  const state = secret ? await gateway.control('status', secret, {}).catch(() => null) : null;
  const report = state?.phone.report;
  return {
    status: 200,
    body: {
      paired: true,
      status: row.status,
      access: row.access,
      phone: state?.phone.state,
      version: report?.gateway.version,
      calls: report?.link.calls,
      sms: report?.link.sms,
      backup: state?.failover.enabled,
      checks: state?.adb?.enabled,
    },
  };
}
