/** Pin the selection before the first await. Reconnecting and adding a second bridge are different requests. */
import {
  ConnectorsGuideInput,
  type ConnectorsGuideOutput,
  type GuideTarget,
  HUE_FAMILY,
} from '@whombat/home-api/v2';
import type { HomeAppSession } from '../homeBox/v2/session';
import type { HomeAppApi } from './api';
import type { HueGuidePending, HueGuideSelection } from './hueGuide';

export type Guide = Exclude<ConnectorsGuideOutput, { state: 'refused' }>;
export type HueRequest = {
  input: ConnectorsGuideInput;
  matches: (reply: Guide) => boolean;
};

export function beginHue(selection: HueGuideSelection): HueRequest | null {
  const start = { action: 'start', family: HUE_FAMILY } as const;
  if ('discovery' in selection) {
    const { id, address, hardwareId, maker, state } = selection.discovery;
    if (maker !== 'hue' || (state !== 'new' && state !== 'needs_step')) return null;
    // A discovery without a full id is identified by Home's probe before showing the review.
    const expected = hardwareId && /^[a-f0-9]{16}$/i.test(hardwareId) ? hardwareId.toLowerCase() : null;
    return {
      input: { ...start, target: { discovery: id } },
      matches: ({ target }) => address === target.address && (!expected || expected === target.bridgeId),
    };
  }
  if ('connection' in selection) {
    const { id, family, address, bridgeId } = selection.connection;
    if (family !== HUE_FAMILY || !address || !bridgeId || id !== `hue:${bridgeId}`) return null;
    return {
      input: { ...start, target: { connection: id } },
      matches: ({ target }) => address === target.address && bridgeId === target.bridgeId,
    };
  }
  const address = selection.address.trim();
  return { input: { ...start, target: { address } }, matches: ({ target }) => target.address === address };
}

export function resumeHue(row: HueGuidePending): HueRequest {
  const { setup, family, name, address, expires } = row;
  return {
    input: { action: 'resume', setup },
    matches: (reply) =>
      reply.family === family &&
      reply.setup === setup &&
      reply.expires === expires &&
      reply.target.address === address &&
      reply.target.name === name,
  };
}

function sameTarget(a: GuideTarget, b: GuideTarget) {
  return a.address === b.address && a.bridgeId === b.bridgeId && a.name === b.name;
}

export function followHue(previous: Guide, input: ConnectorsGuideInput): HueRequest {
  return {
    input,
    matches(next) {
      if (
        previous.setup !== next.setup ||
        previous.expires !== next.expires ||
        !sameTarget(previous.target, next.target) ||
        next.revision < previous.revision
      )
        return false;
      if (input.action === 'resume') {
        // A saved bridge never goes back to a button prompt, even if a finish reply was lost.
        if (
          previous.state === 'connected' &&
          next.state !== 'connected' &&
          next.state !== 'done' &&
          next.state !== 'failed'
        )
          return false;
        if (next.revision > previous.revision) return true;
        if (next.state !== previous.state) return false;
        if (next.state === 'step' && previous.state === 'step') return next.until === previous.until;
        if (next.state === 'connected' && previous.state === 'connected')
          return (
            next.devices.length === previous.devices.length &&
            next.devices.every((id, i) => previous.devices[i] === id)
          );
        return true;
      }
      // An unsuccessful check leaves the approval and its deadline unchanged.
      if (input.action === 'check' && next.state === 'step')
        return (
          previous.state === 'step' && next.revision === previous.revision && next.until === previous.until
        );
      if (next.revision <= previous.revision) return false;
      if (next.state === 'failed') return true;
      if (input.action === 'finish') return next.state === 'done';
      if (input.action === 'cancel') return next.state === 'cancelled';
      if (next.state === 'connected') return true;
      return (
        next.state === 'step' &&
        next.revision === previous.revision + 1 &&
        ((input.action === 'approve' && next.step.kind === 'press_button') ||
          (input.action === 'retry' && next.step.kind === 'confirm'))
      );
    },
  };
}

/** Unknown steps can't be answered as a Hue confirmation. */
export function validHueReply(request: HueRequest, reply: Guide) {
  if (!request.matches(reply) || reply.family !== HUE_FAMILY) return false;
  if (reply.state === 'step') {
    if (reply.step.kind === 'confirm') return reply.until === null && reply.index === 1;
    return (
      reply.until !== null &&
      Date.parse(reply.until) <= Date.parse(reply.expires) &&
      ((reply.index === 2 && reply.step.kind === 'press_button') ||
        (reply.index === 3 && reply.step.kind === 'wait'))
    );
  }
  if (reply.state === 'connected' || reply.state === 'done') {
    return (
      reply.connection === `hue:${reply.target.bridgeId}` &&
      new Set(reply.devices).size === reply.devices.length
    );
  }
  return true;
}

// The same session can have more than one view. Don't send another attempt while one is in flight.
const sending = new WeakSet<HomeAppSession>();
export async function sendHue(
  api: HomeAppApi,
  session: HomeAppSession,
  input: ConnectorsGuideInput,
): Promise<ConnectorsGuideOutput> {
  const parsed = ConnectorsGuideInput.parse(input);
  if (sending.has(session))
    return { state: 'refused', problem: 'busy', recovery: parsed.action === 'start' ? 'start' : 'resume' };
  sending.add(session);
  try {
    return await api.call('connectors.guide', parsed);
  } finally {
    sending.delete(session);
  }
}
