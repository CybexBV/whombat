/**
 * The Link Gateway connection's tools (docs/decisions/link-gateway.md): one look (`status`, which changes
 * nothing), the Pixel's seven fixed actions, and the backup internet's settings. Each goes to the box's control socket
 * as the connection the call was checked on; there is no other command. Answers are the contract's fixed values and
 * plain words, never the secret or the daemon's own text.
 */
import {
  LINK_GATEWAY_ACTION_TOOLS,
  LINK_GATEWAY_TOOLS,
  type LinkGatewayAction,
  LinkGatewayArgsError,
  type LinkGatewayControlReply,
  LinkGatewayNoArgs,
  type LinkGatewayStatus,
  linkGatewayActionFor,
  linkGatewayBackupFor,
} from '@whombat/core';
import type { Adapter, AdapterContext, AdapterTool } from '../connections/adapters/types';
import { ConnectionChangedError, keepTarget } from '../connections/call-target';
import { currentRow } from '../connections/http';
import {
  type CallOutput,
  ConnectionArgumentError,
  ConnectionOutcomeUnknownError,
} from '../connections/request';
import type { CatalogConnectionRow } from '../connections/types';
import { ConnectionAuthError } from '../connections/types';
import type { Services } from '../services';
import { type LinkGatewayControlBody, LinkGatewayControlFailure } from './control';
import { linkGatewayFor, linkGatewaySecretOf } from './service';
import { backupText, outcomeText, phoneText, refusalText } from './words';

/** The ops a connection's tools may send: a look, an action, the backup's settings. Never the lease's own. */
export type LinkGatewayToolOp = 'status' | 'action' | 'settings';

/** The control socket as one connection's calls reach it. */
export interface LinkGatewayLink {
  control<Op extends LinkGatewayToolOp>(
    op: Op,
    body: LinkGatewayControlBody<Op>,
  ): Promise<LinkGatewayControlReply<Op>>;
}

/**
 * The socket as `row`: every call checks first that the stored connection is still the one the call was checked on
 * (`target`, its code included), and sends that connection's code.
 */
export function linkGatewayLink(
  services: Services,
  row: CatalogConnectionRow,
  target: string,
): LinkGatewayLink {
  return {
    async control(op, body) {
      const current = await currentRow(services, row.id);
      keepTarget(current, target, row.id);
      // The pairing stays the same when the owner switches to Look only during a read.
      if (op !== 'status' && (current?.access !== 'manage' || current.status === 'needs_reauth'))
        throw new ConnectionChangedError(row.id);
      const secret = linkGatewaySecretOf(services, row);
      if (!secret) throw new ConnectionAuthError('This connection has no pairing code yet.');
      return linkGatewayFor(services).control(op, secret, body);
    },
  };
}

function linkOf(ctx: AdapterContext): LinkGatewayLink {
  if (!ctx.linkGateway) throw new ConnectionArgumentError('The phone can’t be reached from here.');
  return ctx.linkGateway;
}

function output(value: unknown, isError = false): CallOutput {
  const content = JSON.stringify(value);
  return { content, isError, truncated: false, bytes: Buffer.byteLength(content) };
}

/** A refusal or a missing answer: words for the assistant, or an unknown outcome when a change may have happened. */
function failureOutput(err: unknown, changes: boolean): CallOutput {
  if (!(err instanceof LinkGatewayControlFailure)) throw err;
  if (changes && err.mayHaveActed)
    throw new ConnectionOutcomeUnknownError(
      'The Pixel didn’t answer in time, so Whombat can’t tell whether it happened. Look at the phone before trying again.',
    );
  return output({ error: err.code, says: refusalText(err.code, err.retryAfterS) }, true);
}

/** The look as the assistant reads it: the daemon's fixed values, and a sentence when the Pixel isn't ready. */
export function statusForAgent(s: LinkGatewayStatus): Record<string, unknown> {
  const ready = s.phone.state === 'ready';
  return {
    paired: s.lease.state === 'active',
    usb: s.usb.state,
    phone: s.phone.state,
    ...(s.phone.age_s !== undefined ? { read_s_ago: s.phone.age_s } : {}),
    ...(s.phone.report ? { report: s.phone.report } : {}),
    backup: s.failover,
    ...(ready ? {} : { says: phoneText(s.phone.state) }),
  };
}

function noArgs(args: Readonly<Record<string, unknown>>): void {
  if (!LinkGatewayNoArgs.safeParse(args ?? {}).success)
    throw new ConnectionArgumentError('This tool takes no arguments.');
}

const status: AdapterTool = async (ctx, args) => {
  noArgs(args);
  try {
    return output(statusForAgent(await linkOf(ctx).control('status', {})));
  } catch (err) {
    return failureOutput(err, false);
  }
};

function actionTool(tool: string): AdapterTool {
  return async (ctx, args) => {
    let action: LinkGatewayAction;
    try {
      action = linkGatewayActionFor(tool, args);
    } catch (err) {
      if (err instanceof LinkGatewayArgsError) throw new ConnectionArgumentError(err.message);
      throw err;
    }
    try {
      const { result } = await linkOf(ctx).control('action', { action });
      const said = outcomeText(action.action, result);
      return output(
        { outcome: result.outcome, ...(result.id ? { id: result.id } : {}), says: said.text },
        !said.started,
      );
    } catch (err) {
      return failureOutput(err, true);
    }
  };
}

const backup: AdapterTool = async (ctx, args) => {
  let failover: ReturnType<typeof linkGatewayBackupFor>;
  try {
    failover = linkGatewayBackupFor(args);
  } catch (err) {
    if (err instanceof LinkGatewayArgsError) throw new ConnectionArgumentError(err.message);
    throw err;
  }
  try {
    const reply = await linkOf(ctx).control('settings', { failover });
    return output({
      backup: reply.failover,
      says: backupText(reply.failover.enabled, reply.failover.budget_mb),
    });
  } catch (err) {
    return failureOutput(err, true);
  }
};

export const LINK_GATEWAY_ADAPTER: Adapter = {
  [LINK_GATEWAY_TOOLS.status]: status,
  ...Object.fromEntries(Object.values(LINK_GATEWAY_ACTION_TOOLS).map((tool) => [tool, actionTool(tool)])),
  [LINK_GATEWAY_TOOLS.backup]: backup,
};
