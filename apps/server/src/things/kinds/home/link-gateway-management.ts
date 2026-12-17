/** The owner's additional USB controls. The assistant never gets a browser ticket or a recovery switch. */
import { LINK_GATEWAY_MANAGEMENT_ACTIONS, type LinkGatewayManagementAction } from '@whombat/core';
import { boundTarget } from '../../../connections/bound-targets';
import { keepStoredTarget } from '../../../connections/http';
import { ownerOnlyError } from '../../../domain/people-on-whombat';
import { badRequest, conflict } from '../../../lib/errors';
import { armLinkGatewayBrowser } from '../../../link-gateway/browser';
import { LinkGatewayControlFailure } from '../../../link-gateway/control';
import { linkGatewayFor, linkGatewaySecretOf } from '../../../link-gateway/service';
import type { KindAction } from '../registry';
import { controlError, gatewayFeedback } from './link-gateway-actions';
import { adbOwner, OWNER_ONLY } from './link-gateway-adb';

const DECLINED = 'ADB can’t do that right now. Check the Pixel and the backup connection.';
const UNCERTAIN = 'Whombat couldn’t confirm what happened. Check the Pixel before trying again.';
const HISTORY: Record<LinkGatewayManagementAction, string> = {
  browser: 'Requested remote control of the Pixel',
  recovery_on: 'Asked to start Link Gateway automatically if it stops',
  recovery_off: 'Asked to stop automatic recovery of Link Gateway',
};

function ownerAction(action: LinkGatewayManagementAction): KindAction {
  return gatewayFeedback(async (ctx, input) => {
    const { services, row, pressedBy } = ctx;
    if (!(await adbOwner(services, pressedBy))) throw ownerOnlyError(OWNER_ONLY);
    if (
      input.value !== undefined ||
      input.expect !== undefined ||
      (action !== 'browser' && input.target !== undefined)
    )
      throw badRequest('This takes nothing else.');
    const title = HISTORY[action];
    const gateway = linkGatewayFor(services);
    try {
      if (action === 'browser') {
        if (!pressedBy?.sessionId || !input.pixelPairing) throw conflict(DECLINED);
        let recorded = false;
        await armLinkGatewayBrowser({ ...ctx, recorded: () => recorded }, input.target, async (secret) => {
          const { adb } = await gateway.control('adb', secret, { action });
          if (adb.result === 'blocked' || adb.session !== 'waiting') throw conflict(DECLINED);
          return adb;
        });
        return {
          title,
          message: 'Connect this browser to the Pixel within 30 seconds.',
          onRecorded: () => {
            recorded = true;
          },
        };
      }
      const target = boundTarget(row.id);
      if (!target) throw conflict(DECLINED);
      await keepStoredTarget(services, row.id, target);
      const secret = linkGatewaySecretOf(services, row);
      if (!secret) throw conflict(DECLINED);
      const { adb } = await gateway.control('adb', secret, { action });
      if (adb.result === 'blocked') throw conflict(DECLINED);
      if (adb.result === 'unconfirmed' || adb.recovery?.enabled !== (action === 'recovery_on'))
        return { title, message: UNCERTAIN, uncertain: true };
      return {
        title,
        message: adb.recovery.enabled
          ? 'Whombat will try to start Link Gateway if it stops.'
          : 'Automatic recovery is off.',
      };
    } catch (error) {
      if (error instanceof LinkGatewayControlFailure && error.mayHaveActed)
        return { title, message: UNCERTAIN, uncertain: true };
      throw controlError(error);
    }
  });
}

export const MANAGEMENT_ACTIONS: Record<string, KindAction> = Object.fromEntries(
  LINK_GATEWAY_MANAGEMENT_ACTIONS.map((a) => [`adb_${a}`, ownerAction(a)]),
);
