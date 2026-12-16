/**
 * What the Link Gateway connection says, in plain words (docs/decisions/concise-replies.md): why pairing didn't work,
 * how the paired Pixel is, what an action's answer means, and what the approval card says Whombat wants to do. Never
 * the daemon's own text, a code or the secret. The server's phrasebook says these in Dutch (`i18n/messages/link-gateway`).
 */
import {
  LINK_GATEWAY_TOOLS,
  type LinkGatewayActionKind,
  type LinkGatewayActionResult,
  type LinkGatewayPhoneState,
  linkGatewayActionOfTool,
} from '@whombat/core';
import type { CallWords } from '../connections/adapters/index';
import type { LinkGatewayFailureCode } from './control';

/** The daemon itself: why no answer came from it. */
const SERVICE_WORDS: Partial<Record<LinkGatewayFailureCode, string>> = {
  no_socket: 'This Whombat can’t reach a phone over USB.',
  unreachable: 'Whombat’s USB phone service isn’t answering just now. It tries again in a moment.',
  timeout: 'The Pixel didn’t answer in time. Whombat tries again in a moment.',
  bad_reply:
    'Whombat’s USB phone service gave an answer Whombat can’t read. Check for updates of this Whombat.',
  unavailable: 'Whombat’s USB phone service couldn’t do that just now. Try again in a moment.',
};

/** Why a code that was just typed didn't pair, by what the Pixel (or the service) said. */
const PAIRING_WORDS: Partial<Record<LinkGatewayPhoneState | LinkGatewayFailureCode, string>> = {
  wrong_key: 'That code doesn’t match the one on the Pixel. Check it and try again.',
  not_enabled:
    'Whombat over USB is off on the Pixel. In Link Gateway, open Recovery → Whombat over USB, turn it on and tap Show code.',
  absent: 'Whombat doesn’t see a phone on USB. Plug the Pixel into this Whombat and try again.',
  unreachable: 'The Pixel is on USB but doesn’t answer. Check that Whombat over USB is on, then try again.',
  slow_down: 'The Pixel asked Whombat to wait. Try again in a minute.',
};

/** How the paired Pixel is, when it isn't ready. */
const PHONE_WORDS: Record<Exclude<LinkGatewayPhoneState, 'ready'>, string> = {
  no_lease: 'Whombat isn’t talking to the Pixel just now. It tries again in a moment.',
  absent: 'Whombat doesn’t see the Pixel on USB. Check that it’s plugged in.',
  unreachable: 'The Pixel is on USB but doesn’t answer. Check that Whombat over USB is on in Link Gateway.',
  not_enabled:
    'Whombat over USB is off on the Pixel. Turn it on under Recovery in Link Gateway, tap Show code and give Whombat the new code.',
  wrong_key:
    'The Pixel doesn’t know this code any more. Tap Show code under Recovery → Whombat over USB and give Whombat that code.',
  slow_down: 'The Pixel asked Whombat to wait a moment.',
};

const GENERIC = 'Whombat couldn’t reach the Pixel just now. Try again in a moment.';

/** A second Link Gateway connection: one phone per Whombat. */
export const LINK_GATEWAY_EXISTS_TEXT =
  'This Whombat already has its Link Gateway phone. Remove that connection first to pair another.';

/** A removed connection whose Pixel didn't answer: the pairing is still on the Pixel. */
export const LINK_GATEWAY_UNPAIR_BY_HAND_TEXT =
  'Whombat stopped using the Pixel but couldn’t reach it to end the pairing there. Turn off Whombat over USB in Link Gateway.';

/** A code that isn't one: what the form says under the field. */
export const LINK_GATEWAY_CODE_TEXT = 'Type the code the Pixel shows: 32 letters and numbers.';

/** Why a new code didn't pair. */
export function pairingText(
  state: LinkGatewayPhoneState | null,
  failure: LinkGatewayFailureCode | null,
): string {
  if (failure) return SERVICE_WORDS[failure] ?? PAIRING_WORDS[failure] ?? GENERIC;
  return (state && PAIRING_WORDS[state]) ?? GENERIC;
}

/** How the paired Pixel is, when it isn't ready, or why the service gave no answer. */
export function phoneText(
  state: LinkGatewayPhoneState | null,
  failure: LinkGatewayFailureCode | null = null,
): string {
  if (failure) return SERVICE_WORDS[failure] ?? GENERIC;
  if (!state || state === 'ready') return GENERIC;
  return PHONE_WORDS[state];
}

/** Why the page has no reading of the Pixel: the service's or the Pixel's answer, or a connection without a code. */
export function unreadText(code: LinkGatewayFailureCode | 'no_code'): string {
  switch (code) {
    case 'no_code':
      return 'This connection has no pairing code. Tap Show code under Recovery → Whombat over USB and give Whombat that code.';
    case 'no_lease':
    case 'not_enabled':
    case 'wrong_key':
    case 'slow_down':
      return PHONE_WORDS[code];
    case 'phone_unreachable':
      return PHONE_WORDS.unreachable;
    default:
      return SERVICE_WORDS[code] ?? GENERIC;
  }
}

/** A control refusal of an action or a setting, in words the assistant and the page can pass on. */
export function refusalText(code: LinkGatewayFailureCode, retryAfterS: number | null = null): string {
  switch (code) {
    case 'no_lease':
      return 'Whombat isn’t paired with the Pixel just now, so it can’t change anything there. Look at the phone first.';
    case 'not_enabled':
      return PHONE_WORDS.not_enabled;
    case 'wrong_key':
      return PHONE_WORDS.wrong_key;
    case 'slow_down':
      return retryAfterS
        ? `The Pixel asked Whombat to wait ${retryAfterS < 120 ? `${retryAfterS} seconds` : `${Math.ceil(retryAfterS / 60)} minutes`}.`
        : PHONE_WORDS.slow_down;
    case 'phone_unreachable':
      return 'The Pixel didn’t answer over USB. Check that it’s plugged in and Whombat over USB is on.';
    default:
      return SERVICE_WORDS[code] ?? GENERIC;
  }
}

/** What an action is, in a few words: “restart Link Gateway”. */
export const ACTION_WORDS: Readonly<Record<LinkGatewayActionKind, string>> = {
  gateway_restart: 'restart Link Gateway',
  phone_reboot: 'restart the Pixel',
  update_check: 'check the Pixel for updates',
  charge_limit: 'change the Pixel’s battery care',
  switches: 'change the Pixel’s switches',
  mobile_reconnect: 'reconnect the Pixel to the mobile network',
  tether_repair: 'repair the Pixel’s USB connection',
};

/** Why the Pixel takes no action now, as its answer says it and as a button that waits for it says it. */
export const BUSY_CALL_TEXT = 'The line is busy with a call or a text. Try again when it’s idle.';
export const BUSY_GUARD_TEXT =
  'This Whombat is using the Pixel’s mobile data now, so that waits until its own internet is back.';
export const BUSY_ACTION_TEXT = 'The Pixel is still doing something else. Try again in a moment.';
/** Restarting the Pixel, airplane mode and USB tethering need Link Gateway's root helper (Use root). */
export const NO_HELPER_TEXT =
  'Link Gateway’s helper isn’t running on the Pixel. Turn on Use root in Link Gateway.';

/** The Pixel's immediate answer to an action, and whether it started. */
export function outcomeText(
  action: LinkGatewayActionKind,
  result: LinkGatewayActionResult,
): { started: boolean; text: string } {
  switch (result.outcome) {
    case 'accepted':
      return {
        started: true,
        text:
          action === 'phone_reboot'
            ? 'The Pixel is restarting. Calls, texts and the USB connection are back in about a minute.'
            : 'The Pixel started it. Look at the phone again in a moment to see how it went.',
      };
    case 'busy_call':
      return { started: false, text: BUSY_CALL_TEXT };
    case 'busy_guard':
      return { started: false, text: BUSY_GUARD_TEXT };
    case 'busy_action':
      return { started: false, text: BUSY_ACTION_TEXT };
    // The button said which action: the answer only says why.
    case 'unsupported':
      return { started: false, text: 'This Pixel or its Link Gateway can’t do that.' };
    case 'no_root':
      return { started: false, text: NO_HELPER_TEXT };
    default:
      return { started: false, text: 'The Pixel couldn’t do that just now. Try again in a moment.' };
  }
}

/** A budget in MB the way people say it: “2 GB”, “500 MB”. */
export function budgetText(mb: number): string {
  if (mb >= 1024 && mb % 1024 === 0) return `${mb / 1024} GB`;
  if (mb >= 1024) return `${(mb / 1024).toFixed(1).replace(/\.0$/, '')} GB`;
  return `${mb} MB`;
}

/** The backup's settings in a sentence: “Backup internet on, up to 2 GB a month.” */
export function backupText(enabled: boolean, budgetMb: number | null): string {
  if (!enabled) return 'Backup internet off.';
  return budgetMb === null
    ? 'Backup internet on, with no monthly limit.'
    : `Backup internet on, up to ${budgetText(budgetMb)} a month.`;
}

const bool = (args: Readonly<Record<string, unknown>>, key: string) =>
  typeof args[key] === 'boolean' ? (args[key] as boolean) : undefined;

const SWITCH_ACTIONS = {
  silent: { on: 'turn on silent mode', off: 'turn off silent mode' },
  reduce_wakes: { on: 'reduce wake-ups', off: 'stop limiting wake-ups' },
  mute_media: { on: 'mute media', off: 'unmute media' },
} as const;

/** The approval card's words for each tool (what Whombat wants to do, and what a person should know first). */
export const LINK_GATEWAY_CALL_WORDS: CallWords = {
  ask(tool, args) {
    if (tool === LINK_GATEWAY_TOOLS.backup) {
      const enabled = bool(args, 'enabled');
      if (enabled === false) return 'turn off the backup internet through the Pixel';
      const budget = typeof args.budget_mb === 'number' ? args.budget_mb : null;
      return budget === null
        ? 'turn on the backup internet through the Pixel, with no monthly limit'
        : `turn on the backup internet through the Pixel, up to ${budgetText(budget)} a month`;
    }
    const action = linkGatewayActionOfTool(tool);
    if (!action) return null;
    if (action === 'charge_limit') {
      const care = bool(args, 'care');
      if (care === false) return 'turn off battery care on the Pixel';
      return typeof args.limit_percent === 'number'
        ? `keep the Pixel’s battery at ${args.limit_percent} %`
        : ACTION_WORDS.charge_limit;
    }
    if (action === 'switches') {
      const changes = (Object.keys(SWITCH_ACTIONS) as (keyof typeof SWITCH_ACTIONS)[])
        .filter((k) => bool(args, k) !== undefined)
        .map((k) => SWITCH_ACTIONS[k][bool(args, k) ? 'on' : 'off']);
      return changes.length ? `${changes.join(', ')} on the Pixel` : ACTION_WORDS.switches;
    }
    return ACTION_WORDS[action];
  },
  note(tool, args) {
    switch (tool) {
      case LINK_GATEWAY_TOOLS.restart:
        return 'Calls and texts stop for a moment. It starts only while the line is idle.';
      case LINK_GATEWAY_TOOLS.reboot:
        return 'Calls, texts and the backup internet stop for about a minute. It starts only while the line is idle.';
      case LINK_GATEWAY_TOOLS.mobileReconnect:
        return 'The Pixel is off the mobile network for a few seconds. It starts only while the line is idle.';
      case LINK_GATEWAY_TOOLS.tetherRepair:
        return 'The USB connection drops for a few seconds. It starts only while the line is idle.';
      case LINK_GATEWAY_TOOLS.backup:
        return bool(args, 'enabled') === false
          ? 'If this Whombat’s own internet is down now, it goes offline until it’s back.'
          : 'Only this Whombat uses the Pixel’s mobile data, and only while its own internet is down.';
      default:
        return null;
    }
  },
};
