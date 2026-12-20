/** Removal previews for devices added in this demo. Only structured references count. */
import { type DeviceImpact, homeAnswerOutput } from '@whombat/home-api/v2';
import type { FakeDeviceSpec, FakeHomeState } from '../homeBox/fakeHome';
import type { FakeHomeQuickAccess } from '../homeBox/fakeQuickAccess';
import type { FakeHomeRules } from '../homeBox/fakeRules';
import type { ConnectorActor } from './fakeConnectorBox';

export interface FakeConnectorReferences {
  rules: FakeHomeRules;
  quick: FakeHomeQuickAccess;
}

export async function fakeConnectorImpact(
  home: FakeHomeState,
  target: FakeDeviceSpec,
  actor: ConnectorActor,
  { rules, quick }: FakeConnectorReferences,
) {
  const list = await rules.answer('scenes', {}, actor);
  const mine = await quick.answer('favourites', {}, actor);
  if (!list?.ok || !mine?.ok) throw new Error('Missing device references');
  const channels = target.values.map((v) => v.id);
  const scenes = homeAnswerOutput('scenes', list.output)
    .scenes.filter((s) => s.sets.some((step) => step.device === target.id))
    .map((s) => s.scene);
  function uses(node: unknown): boolean {
    if (!node || typeof node !== 'object') return false;
    return Object.entries(node).some(([key, value]) => {
      if (typeof value !== 'string') return uses(value);
      if (key === 'device') return value === target.id;
      if (key === 'scene') return scenes.includes(value);
      return key === 'value' && channels.includes(value);
    });
  }
  const favourites: DeviceImpact['favourites'] = [];
  for (const item of homeAnswerOutput('favourites', mine.output).items) {
    if (item.kind === 'value' && channels.includes(item.value))
      favourites.push({ kind: 'value', value: item.value });
    if (item.kind === 'scene' && scenes.includes(item.scene))
      favourites.push({ kind: 'scene', scene: item.scene });
  }
  const source = target.source;
  const sharedWith = home.devices.filter((d) => {
    if (d.id === target.id) return false;
    if (source.via === 'hue') return d.source.via === 'hue' && d.source.bridgeId === source.bridgeId;
    if (source.via === 'knx') return d.source.via === 'knx' && d.source.interface === source.interface;
    return false;
  });
  return {
    device: target.id,
    channels,
    sharedWith: sharedWith.map((d) => d.id),
    scenes,
    rules: rules
      .rows()
      .filter(({ rule }) => uses(rules.workshop.get(rule)?.body))
      .map((r) => r.rule),
    favourites,
    history: [],
  } satisfies DeviceImpact;
}
