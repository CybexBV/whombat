/** Look and fix can finish a pairing the owner approved on the connected Pixel.
 * It can also turn on automatic recovery at the owner’s request. Never take credentials, addresses or actions. */
import {
  ConnectionAccessLevel,
  CreateConnectionBody,
  LINK_GATEWAY_CATALOG_ID,
  LINK_GATEWAY_REPORT,
  thingId,
} from '@whombat/core';
import { z } from 'zod';
import { callTarget } from '../connections/call-target';
import { createConnection } from '../connections/connect';
import { burrows } from '../db/schema/index';
import { thePerson } from '../domain/the-person';
import { ApiError, conflict, forbidden } from '../lib/errors';
import type { Services } from '../services';
import { runThingAction } from '../things/actions';
import { linkGatewayLink } from './adapter';
import { linkGatewayFor, linkGatewaySecretOf } from './service';

async function owner(services: Services) {
  const [place, other] = await services.db.select({ id: burrows.id }).from(burrows).limit(2);
  if (!place || other) throw new ApiError('bad_request', 'Use Connections on this box.');
  const principal = await thePerson(services.db, place.id);
  if (!principal?.accountId) throw new ApiError('not_found', 'No owner.');
  return { accountId: principal.accountId, burrowId: place.id, principal };
}

/** Use the two signed dashboard buttons. Never enable debugging or open a session here. */
export async function enableGatewayRecovery(services: Services, body: unknown) {
  if (!z.strictObject({ enabled: z.literal(true) }).safeParse(body).success)
    throw new ApiError('bad_request', 'Only automatic recovery can be turned on here.');
  const viewer = await owner(services);
  const [row, other] = await linkGatewayFor(services).rows();
  if (!row || other || row.burrowId !== viewer.burrowId || row.access !== 'manage' || row.status !== 'active')
    throw forbidden('One managed Link Gateway is required.');
  const pixelPairing = callTarget(row);
  const link = linkGatewayLink(services, row, pixelPairing);
  const press = (action: 'adb_check' | 'adb_recovery_on') =>
    runThingAction(services, viewer, thingId('connection', row.id), { action, pixelPairing });
  const read = async () => {
    const s = await link.control('status', {});
    if (!s.adb?.enabled || !s.adb.recovery || s.lease.state !== 'active')
      throw conflict('Enable USB checks on the Pixel first.');
    if (
      s.adb.session !== 'closed' ||
      s.phone.state !== 'ready' ||
      (s.phone.age_s ?? Infinity) > LINK_GATEWAY_REPORT.freshS ||
      s.phone.report?.link.line !== 'idle' ||
      s.failover.state === 'active' ||
      s.phone.report.guard.held
    )
      throw conflict('Wait for a ready Pixel, an idle line and no backup or remote session.');
    return s.adb;
  };
  let adb = await read();
  if (adb.recovery?.enabled) return { status: 200, body: { recovery: adb.recovery } };
  if (adb.state !== 'ready') {
    await press('adb_check');
    adb = await read();
  }
  if (adb.state !== 'ready') throw conflict('The Pixel did not confirm USB access.');
  const { changeId } = await press('adb_recovery_on');
  const { recovery } = await read();
  if (!recovery?.enabled) throw conflict('Automatic recovery could not be confirmed.');
  services.log.info({ connectionId: row.id, changeId }, 'root socket: enabled Link Gateway recovery');
  return { status: 200, body: { recovery, changeId } };
}

export async function gatewayRootAnswer(services: Services, method: string, body: unknown) {
  if (method === 'POST') {
    const choice = z.strictObject({ access: ConnectionAccessLevel }).safeParse(body);
    if (!choice.success) throw new ApiError('bad_request', 'Give the owner’s choice of access.');
    const { row } = await createConnection(
      services,
      await owner(services),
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
      recovery: state?.adb?.recovery,
      line: report?.link.line,
      backupState: state?.failover.state,
    },
  };
}
