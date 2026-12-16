/**
 * A press of one of the Link Gateway Pixel's fixed actions, and the assistant's approval card for it. Each press is one
 * `action` call to the box's USB phone service as this connection, checked against the contract first; nothing reaches
 * the phone any other way. A refusal of the Pixel (a call on the line, the backup in use) changes nothing and records
 * nothing.
 */
import {
  LINK_GATEWAY_ACTION_RULES,
  LINK_GATEWAY_ACTION_TOOLS,
  LinkGatewayAction,
  type LinkGatewayActionKind,
  type LinkGatewayControlReply,
  type LinkGatewayStatus,
} from '@whombat/core';
import { boundTarget } from '../../../connections/bound-targets';
import { callTarget } from '../../../connections/call-target';
import { burrowLocale } from '../../../i18n/locale';
import { localizePhrase } from '../../../i18n/phrases';
import { ApiError, badRequest, conflict } from '../../../lib/errors';
import { type LinkGatewayLink, linkGatewayLink } from '../../../link-gateway/adapter';
import { LinkGatewayControlFailure } from '../../../link-gateway/control';
import { ACTION_WORDS, LINK_GATEWAY_CALL_WORDS, outcomeText, refusalText } from '../../../link-gateway/words';
import { cap, clip } from '../../words';
import type {
  KindAction,
  KindActionCtx,
  KindActionInput,
  KindActionResult,
  KindActionWords,
} from '../registry';
import { NOT_NOW } from './link-gateway-buttons';
import type { Report } from './link-gateway-read';

/** Link's three device switches, by their names in the contract. */
export const SWITCH_LABELS = {
  silent: 'Silent mode',
  reduce_wakes: 'Fewer wakes',
  mute_media: 'Mute media',
} as const;
export type SwitchKey = keyof typeof SWITCH_LABELS;
export const SWITCH_KEYS = Object.keys(SWITCH_LABELS) as SwitchKey[];

/** The socket as this connection, only where (and with the code) the press was checked on. */
export function linkOf(ctx: KindActionCtx): LinkGatewayLink {
  return linkGatewayLink(ctx.services, ctx.row, boundTarget(ctx.row.id) ?? callTarget(ctx.row));
}

/** A control failure as the page's error: the words, never the code. */
export function controlError(err: unknown): Error {
  if (err instanceof LinkGatewayControlFailure)
    return new ApiError('unavailable', refusalText(err.code, err.retryAfterS));
  return err instanceof Error ? err : new ApiError('unavailable', NOT_NOW);
}

export async function statusNow(link: LinkGatewayLink): Promise<LinkGatewayStatus> {
  try {
    return await link.control('status', {});
  } catch (err) {
    throw controlError(err);
  }
}

/**
 * The action a press means, from its target and value, checked against the contract: battery care's switch (`care`)
 * keeps the limit the Pixel has, its stepper (`limit`) takes 60 to 95 in steps of 5, a switch names itself.
 */
export function actionOfPress(
  kind: LinkGatewayActionKind,
  input: KindActionInput,
  report: Pick<Report, 'battery'> | null,
): LinkGatewayAction {
  let candidate: unknown;
  if (kind === 'charge_limit') {
    if (input.target === 'care') {
      if (typeof input.value !== 'boolean') throw badRequest('Battery care is on or off.');
      candidate = input.value
        ? { action: kind, care: true, limit_percent: report?.battery.care_limit_percent ?? 80 }
        : { action: kind, care: false };
    } else if (input.target === 'limit') {
      candidate = { action: kind, care: true, limit_percent: input.value };
    } else throw badRequest('Battery care has no such setting here.');
  } else if (kind === 'switches') {
    const key = input.target as SwitchKey | undefined;
    if (!key || !SWITCH_KEYS.includes(key)) throw badRequest('The Pixel has no such switch.');
    if (typeof input.value !== 'boolean') throw badRequest(`${SWITCH_LABELS[key]} is on or off.`);
    candidate = { action: kind, [key]: input.value };
  } else {
    if (input.target !== undefined || input.value !== undefined) throw badRequest('This takes nothing else.');
    candidate = { action: kind };
  }
  const parsed = LinkGatewayAction.safeParse(candidate);
  if (!parsed.success)
    throw badRequest(
      kind === 'charge_limit'
        ? 'Battery care stops between 60 and 95 %, in steps of 5.'
        : 'The Pixel can’t do that.',
    );
  return parsed.data;
}

/** The words of an action: “Restart Link Gateway”, “Keep the Pixel’s battery at 80 %”. */
function actionPhrase(action: LinkGatewayAction): string {
  const { action: kind, ...args } = action;
  return LINK_GATEWAY_CALL_WORDS.ask(LINK_GATEWAY_ACTION_TOOLS[kind], args) ?? ACTION_WORDS[kind];
}

function pressAction(kind: LinkGatewayActionKind): KindAction {
  return async (ctx, input): Promise<KindActionResult> => {
    const link = linkOf(ctx);
    // Battery care's switch keeps the Pixel's own limit: read it first. Everything else needs nothing read.
    const report =
      kind === 'charge_limit' && input.target === 'care' && input.value === true
        ? ((await statusNow(link)).phone.report ?? null)
        : null;
    const action = actionOfPress(kind, input, report);
    const phrase = actionPhrase(action);
    let result: LinkGatewayControlReply<'action'>['result'];
    try {
      ({ result } = await link.control('action', { action }));
    } catch (err) {
      if (err instanceof LinkGatewayControlFailure && err.mayHaveActed)
        return {
          message:
            'The Pixel didn’t answer in time, so Whombat can’t tell whether it started. Look again in a moment.',
          title: `Asked the Pixel to ${phrase} (not checked)`,
          uncertain: true,
        };
      throw controlError(err);
    }
    const said = outcomeText(kind, result);
    // Refused by the Pixel (a call on the line, the backup in use): nothing changed, nothing to record.
    if (!said.started) throw conflict(said.text);
    return { message: clip(said.text, 200), title: clip(`Asked the Pixel to ${phrase}`, 200) };
  };
}

/** Translate the reply at the button. The title goes into the signed record in English. */
export function gatewayFeedback(run: KindAction): KindAction {
  return async (ctx, input) => {
    const locale = await burrowLocale(ctx.services);
    try {
      const done = await run(ctx, input);
      return { ...done, message: localizePhrase(done.message, locale) };
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
      throw new ApiError(error.code, localizePhrase(error.message, locale), error.extra);
    }
  };
}

export const LINK_GATEWAY_PRESS_ACTIONS: Record<string, KindAction> = Object.fromEntries(
  (Object.keys(LINK_GATEWAY_ACTION_RULES) as LinkGatewayActionKind[]).map((kind) => [
    kind,
    gatewayFeedback(pressAction(kind)),
  ]),
);

/** The assistant's approval card for a page action. */
export async function describeAction(
  _ctx: KindActionCtx,
  action: string,
  input: KindActionInput,
): Promise<KindActionWords | null> {
  if (!Object.hasOwn(LINK_GATEWAY_ACTION_RULES, action)) return null;
  const kind = action as LinkGatewayActionKind;
  try {
    const parsed = actionOfPress(kind, input, null);
    const note = LINK_GATEWAY_CALL_WORDS.note?.(LINK_GATEWAY_ACTION_TOOLS[kind], {});
    return { title: clip(cap(actionPhrase(parsed)), 80), lines: note ? [note] : [] };
  } catch (err) {
    return {
      title: clip(cap(ACTION_WORDS[kind]), 80),
      lines: [],
      refused: err instanceof Error ? err.message : NOT_NOW,
    };
  }
}
