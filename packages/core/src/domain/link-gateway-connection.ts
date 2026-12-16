/**
 * The Link Gateway connection (docs/decisions/link-gateway.md): the Pixel that runs Link Gateway, plugged into this
 * Whombat by USB and paired with the code it shows. The wire shapes are `link-gateway.ts`'s; this file holds what the
 * connection adds on top: its fixed tools, their arguments as the assistant gives them, and how each becomes one of the
 * daemon's fixed actions or the backup's settings. Pure data and helpers, for the server and the apps.
 */
import { z } from 'zod';
import {
  LINK_GATEWAY_ACTION_RULES,
  type LinkGatewayAction,
  type LinkGatewayActionKind,
  type LinkGatewayFailoverSettings,
} from './link-gateway.js';

/** The catalog entry's id. */
export const LINK_GATEWAY_CATALOG_ID = 'link_gateway';

/**
 * Where the connection's base points: nowhere. The server talks only to the box's own control socket, at its fixed
 * path; nothing is ever sent to an address, and the person never gives one.
 */
export const LINK_GATEWAY_BASE_URL = 'link-gateway:';

/** The connection's tools by what they do. Every one is fixed: there is no request tool and no free command. */
export const LINK_GATEWAY_TOOLS = {
  status: 'link_gateway_status',
  restart: 'link_gateway_restart',
  reboot: 'link_gateway_reboot',
  updateCheck: 'link_gateway_update_check',
  chargeLimit: 'link_gateway_charge_limit',
  switches: 'link_gateway_switches',
  mobileReconnect: 'link_gateway_mobile_reconnect',
  tetherRepair: 'link_gateway_tether_repair',
  backup: 'link_gateway_backup',
} as const;

export type LinkGatewayToolName = (typeof LINK_GATEWAY_TOOLS)[keyof typeof LINK_GATEWAY_TOOLS];

/** The tool that starts each of the Pixel's fixed actions (docs/link-gateway-protocol.md 2.8). */
export const LINK_GATEWAY_ACTION_TOOLS = {
  gateway_restart: LINK_GATEWAY_TOOLS.restart,
  phone_reboot: LINK_GATEWAY_TOOLS.reboot,
  update_check: LINK_GATEWAY_TOOLS.updateCheck,
  charge_limit: LINK_GATEWAY_TOOLS.chargeLimit,
  switches: LINK_GATEWAY_TOOLS.switches,
  mobile_reconnect: LINK_GATEWAY_TOOLS.mobileReconnect,
  tether_repair: LINK_GATEWAY_TOOLS.tetherRepair,
} as const satisfies Record<LinkGatewayActionKind, LinkGatewayToolName>;

const ACTION_OF_TOOL = new Map<string, LinkGatewayActionKind>(
  Object.entries(LINK_GATEWAY_ACTION_TOOLS).map(([action, tool]) => [tool, action as LinkGatewayActionKind]),
);

/** The action a tool starts, or null (the look and the backup's settings start none). */
export function linkGatewayActionOfTool(tool: string): LinkGatewayActionKind | null {
  return ACTION_OF_TOOL.get(tool) ?? null;
}

/**
 * The actions that could cut a call short or the box's backup internet for a moment, which always ask a person: the
 * Pixel's own rules refuse the ones that cut mobile data while the box goes out through it, and every action waits for
 * an idle line, but a person still says yes first. Restarting the Gateway's call side stops calls for a moment too.
 */
export function linkGatewayActionAlwaysAsks(action: LinkGatewayActionKind): boolean {
  return LINK_GATEWAY_ACTION_RULES[action].cutsMobileData || action === 'gateway_restart';
}

/** A tool without arguments. */
export const LinkGatewayNoArgs = z.strictObject({});

/** Battery care: on with a limit of 60 to 95 in steps of 5, or off (`charge_limit`). */
export const LinkGatewayChargeLimitArgs = z
  .strictObject({
    care: z.boolean().describe('true keeps the battery at limit_percent; false lets it charge to full'),
    limit_percent: z
      .number()
      .int()
      .min(60)
      .max(95)
      .multipleOf(5)
      .optional()
      .describe('With care true only: 60 to 95, in steps of 5'),
  })
  .refine((a) => a.care === (a.limit_percent !== undefined), {
    message: 'Give limit_percent with care true, and only then.',
    path: ['limit_percent'],
  });
export type LinkGatewayChargeLimitArgs = z.infer<typeof LinkGatewayChargeLimitArgs>;

/** Link's three device switches (`switches`): at least one. */
export const LinkGatewaySwitchesArgs = z
  .strictObject({
    silent: z.boolean().optional().describe('Silent mode: no ringing or sounds on the Pixel itself'),
    reduce_wakes: z.boolean().optional().describe('Fewer wake-ups from other apps'),
    mute_media: z.boolean().optional().describe('Media sound muted'),
  })
  .refine((a) => a.silent !== undefined || a.reduce_wakes !== undefined || a.mute_media !== undefined, {
    message: 'Give at least one of silent, reduce_wakes and mute_media.',
  });
export type LinkGatewaySwitchesArgs = z.infer<typeof LinkGatewaySwitchesArgs>;

/** The most a monthly budget may be, in MiB (the daemon's own limit). */
export const LINK_GATEWAY_BUDGET_MAX_MB = 1_000_000;

/** The backup internet's settings (the daemon's `settings`): on or off, and a monthly budget in MiB or none. */
export const LinkGatewayBackupArgs = z.strictObject({
  enabled: z.boolean().describe('Use the Pixel’s mobile data when this Whombat’s own internet is down'),
  budget_mb: z
    .number()
    .int()
    .min(1)
    .max(LINK_GATEWAY_BUDGET_MAX_MB)
    .nullable()
    .describe('The most mobile data the backup may use in a calendar month, in MB; null for no limit'),
});
export type LinkGatewayBackupArgs = z.infer<typeof LinkGatewayBackupArgs>;

/** The backup's settings as the daemon takes them. */
export function linkGatewayBackupSettings(args: LinkGatewayBackupArgs): LinkGatewayFailoverSettings {
  return { enabled: args.enabled, budget_mb: args.budget_mb };
}

/** Why a tool's arguments can't be used, in one sentence for the assistant. */
export class LinkGatewayArgsError extends Error {
  override name = 'LinkGatewayArgsError';
}

function parsed<T>(schema: z.ZodType<T>, args: unknown): T {
  const r = schema.safeParse(args ?? {});
  if (r.success) return r.data;
  const first = r.error.issues[0];
  const where = first?.path.length ? `${first.path.join('.')}: ` : '';
  throw new LinkGatewayArgsError(`${where}${first?.message ?? 'not usable'}`.slice(0, 200));
}

/**
 * The one fixed action a tool's call starts, from its arguments, or a `LinkGatewayArgsError`. Only the seven actions
 * of the contract exist; nothing else can be sent.
 */
export function linkGatewayActionFor(tool: string, args: unknown): LinkGatewayAction {
  const action = linkGatewayActionOfTool(tool);
  if (!action) throw new LinkGatewayArgsError(`${tool} isn’t one of the Pixel’s actions.`);
  if (action === 'charge_limit') {
    const a = parsed(LinkGatewayChargeLimitArgs, args);
    return a.care
      ? { action, care: true, limit_percent: a.limit_percent as number }
      : { action, care: false };
  }
  if (action === 'switches') {
    const a = parsed(LinkGatewaySwitchesArgs, args);
    return {
      action,
      ...(a.silent !== undefined ? { silent: a.silent } : {}),
      ...(a.reduce_wakes !== undefined ? { reduce_wakes: a.reduce_wakes } : {}),
      ...(a.mute_media !== undefined ? { mute_media: a.mute_media } : {}),
    };
  }
  parsed(LinkGatewayNoArgs, args);
  return { action };
}

/** The backup's settings from a call of the backup tool, or a `LinkGatewayArgsError`. */
export function linkGatewayBackupFor(args: unknown): LinkGatewayFailoverSettings {
  return linkGatewayBackupSettings(parsed(LinkGatewayBackupArgs, args));
}
