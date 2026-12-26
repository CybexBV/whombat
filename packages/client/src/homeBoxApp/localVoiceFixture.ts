import {
  ChargerOutput,
  type HomeCallInput,
  type HomeCallName,
  type HomeRole,
  type LogicalTarget,
  TargetChoiceResult,
  type TargetRequest,
  TargetReview,
  type TargetsPage,
} from '@whombat/home-api/v2';
import { CHARGER_CALL_EXAMPLES, TARGET_CALL_EXAMPLES } from '@whombat/home-api/v2/examples';
import { type HomeAppApi, homeAppApi } from './api';
import { createFakeHomeApp } from './fake';
import { createLocalVoice } from './localVoice';

export const at = Date.parse(TARGET_CALL_EXAMPLES.targets.output.at);
export const iso = (ms: number) => new Date(ms).toISOString();
export const freshness = { state: 'fresh', at: iso(at - 1000), validUntil: iso(at + 300000) } as const;
const percent = { kind: 'number', min: 0, max: 100, step: 1, unit: '%' } as const;

export function lamp(id: string, name: string, room: string, device: string): LogicalTarget {
  const power = `${device}.on`;
  return {
    target: `ht_${id.repeat(16)}`,
    revision: 5,
    device,
    room,
    name,
    kind: 'light',
    channels: { power },
    capabilities: [{ action: 'power', value: power, permission: 'allowed', range: { kind: 'on' } }],
    state: { basis: 'measured', freshness, source: power, reading: { kind: 'on', on: true } },
    unavailable: null,
    dependencies: [],
    handover: { state: 'active', writer: 'home' },
    hold: null,
    decision: null,
  };
}

export function setup(locale = 'en', role: HomeRole = 'owner', minor = 63) {
  let ms = at;
  const clock = () => ms;
  const now = () => new Date(ms);
  const fake = createFakeHomeApp({
    as: role,
    now,
    room: 'ordinary',
    clock: 'trusted',
    route: 'home_network',
  });
  const me = homeAppApi(() => fake.session, now);
  const first = lamp('a', 'Ceiling', 'kitchen', 'kitchen-ceiling');
  first.channels.brightness = 'kitchen-ceiling.level';
  first.capabilities.push({
    action: 'brightness',
    value: first.channels.brightness,
    permission: 'allowed',
    range: percent,
  });
  const reading = lamp('b', 'Reading lamp', 'living-room', 'living-reading-lamp');
  const blind: LogicalTarget = {
    ...lamp('c', 'Garden blind', 'kitchen', 'kitchen-blind'),
    kind: 'blind',
    channels: { position: 'kitchen-blind.position', stop: 'kitchen-blind.move' },
    capabilities: [
      { action: 'position', value: 'kitchen-blind.position', permission: 'allowed', range: percent },
      {
        action: 'stop',
        value: 'kitchen-blind.move',
        permission: 'allowed',
        range: { kind: 'state', states: ['stop'] },
      },
    ],
    state: {
      basis: 'measured',
      source: 'kitchen-blind.position',
      freshness,
      reading: { kind: 'number', unit: '%', value: 25 },
    },
  };
  const climate: LogicalTarget = {
    ...lamp('d', 'Thermostat', 'kitchen', 'kitchen-thermostat'),
    kind: 'climate',
    channels: { setpoint: 'kitchen-thermostat.set-to' },
    capabilities: [
      {
        action: 'setpoint',
        value: 'kitchen-thermostat.set-to',
        permission: 'allowed',
        range: { kind: 'number', min: 10, max: 26, step: 0.5, unit: '°C' },
      },
    ],
    state: {
      basis: 'measured',
      source: 'kitchen-thermostat.set-to',
      freshness,
      reading: { kind: 'number', unit: '°C', value: 21.5 },
    },
  };
  const page: TargetsPage = {
    ...TARGET_CALL_EXAMPLES.targets.output,
    permissions: { ...TARGET_CALL_EXAMPLES.targets.output.permissions, configure: role !== 'member' },
    targets: [first, reading, blind, climate],
  };
  const charger = ChargerOutput.parse(CHARGER_CALL_EXAMPLES.charger.output);
  const calls: HomeCallName[] = [];
  const asked: TargetRequest[] = [];
  const sent: HomeCallInput<'targets.choose'>[] = [];
  const drafts: HomeCallInput<'rules.draft'>[] = [];
  const writes = () =>
    calls.filter((name) =>
      ['targets.choose', 'rules.draft', 'rules.save', 'rules.switch', 'rules.prevent'].includes(name),
    );
  const options: {
    after?: (name: HomeCallName, output: unknown, input: unknown) => unknown;
    open: boolean;
    original: boolean;
  } = { open: true, original: false };
  const api: HomeAppApi = {
    reviewSession() {
      const still = me.reviewSession?.();
      return still && options.open ? () => still() && options.open : null;
    },
    call: (async (name: HomeCallName, input: never) => {
      calls.push(name);
      const read = async () => {
        if (options.original) return me.call(name, input);
        if (name === 'targets') return page;
        if (name === 'charger') return charger;
        if (name === 'targets.review') {
          const request: TargetRequest = input;
          asked.push(request);
          const target = page.targets.find((t) => t.target === request.target);
          const choice = request.choice;
          const current = target?.hold?.end ?? null;
          const start = choice.kind === 'extend' && current?.kind === 'timer' ? Date.parse(current.at) : ms;
          const proposed =
            choice.kind === 'resume'
              ? null
              : {
                  kind: target?.kind === 'climate' ? 'schedule' : 'timer',
                  at: iso(start + (choice.seconds ?? 1800) * 1000),
                };
          return TargetReview.parse({
            status: 'review',
            review: `review-${asked.length}`,
            request,
            current,
            proposed,
            expires: iso(ms + 20000),
            confirm: false,
          });
        }
        if (name === 'targets.choose') {
          const pick: HomeCallInput<'targets.choose'> = input;
          sent.push(pick);
          const r = asked.find((t) => t.request === pick.request);
          if (!r) throw Error();
          const t = page.targets.find((t) => t.target === r.target);
          const choice = r.choice;
          return TargetChoiceResult.parse({
            status: 'accepted',
            target: r.target,
            request: r.request,
            revision: r.revision + 1,
            hold: choice.kind === 'extend' ? t?.hold : null,
            decision:
              choice.kind === 'set'
                ? {
                    request: r.request,
                    requested: choice.intent,
                    reason: 'manual',
                    at: iso(ms),
                    result: {
                      kind: 'chosen',
                      chosen: choice.intent,
                      channel: t?.channels[choice.intent.action],
                      feedback: { status: 'pending' },
                    },
                  }
                : null,
          });
        }
        if (name === 'rules.draft') drafts.push(input);
        return me.call(name, input);
      };
      const result = await read();
      return options.after ? options.after(name, result, input) : result;
    }) as HomeAppApi['call'],
  };
  return {
    dialogue: createLocalVoice(api, minor, locale, clock),
    first,
    reading,
    blind,
    climate,
    page,
    charger,
    calls,
    asked,
    sent,
    drafts,
    writes,
    options,
    clock,
    api,
    advance: (n: number) => {
      ms += n;
    },
    fake,
  };
}
