/** The direct demo and the sealed demo use the same private setup calls, after negotiation and role checks. */
import {
  answerForMinor,
  channelSetupRouteAllowed,
  DeviceChannelsInput,
  GroupActionsInput,
  GroupsInput,
  groupActionsRouteAllowed,
  groupsRouteAllowed,
  HOME_API,
  type HomeCallName,
  type HomeError,
  type HomeLiveMessage,
  type HomeRoute,
  PushSetupInput,
  RulesWorkshopInput,
  ruleEditRefusal,
  rulesHelpersRouteAllowed,
  templateHoldEditRefusal,
  workshopRouteAllowed,
} from '@whombat/home-api/v2';
import type { FakeHomeBox } from '../homeBox/fake';
import { createDemoChannelSetup } from './fakeChannelSetup';
import { createDemoGroupActions } from './fakeGroupActions';
import { createDemoGroups } from './fakeGroups';
import type { FakeWorkshop } from './workshopFake';

const routes = {
  'devices.channels': channelSetupRouteAllowed,
  'push.setup': channelSetupRouteAllowed,
  groups: groupsRouteAllowed,
  'groups.actions': groupActionsRouteAllowed,
  'rules.helpers': rulesHelpersRouteAllowed,
  'rules.workshop': workshopRouteAllowed,
};
type SetupCall = keyof typeof routes;
export function isDemoSetupCall(call: HomeCallName): call is SetupCall {
  return Object.hasOwn(routes, call);
}
type Result = { ok: true; output: unknown } | { ok: false; error: HomeError };

export function createDemoSetup(
  now: () => string,
  home: FakeHomeBox,
  paused: () => boolean,
  emit: (message: HomeLiveMessage, allowed: (route: HomeRoute) => boolean) => void,
  options: { many?: boolean | undefined; seeded?: boolean } = {},
) {
  const setup = createDemoChannelSetup(
    now,
    (message) => emit(message, channelSetupRouteAllowed),
    options.many,
  );
  const groups = createDemoGroups(
    now,
    (message) => emit(message, groupsRouteAllowed),
    setup.channels,
    options.seeded,
  );
  const actions = createDemoGroupActions(
    now,
    (message) => emit(message, groupActionsRouteAllowed),
    groups,
    home,
    paused,
  );
  return async (
    call: SetupCall,
    input: unknown,
    person: { person: string; name: string },
    route: HomeRoute,
    workshop: FakeWorkshop,
    minor = HOME_API.minor,
  ): Promise<Result> => {
    if (!routes[call](route))
      return {
        ok: false,
        error: {
          code: 'not_allowed',
          need: call === 'rules.helpers' || call === 'rules.workshop' ? 'admin' : 'owner',
        },
      };
    switch (call) {
      case 'groups.actions':
        return { ok: true, output: await actions(GroupActionsInput.parse(input), person) };
      case 'groups':
        return { ok: true, output: groups.answer(GroupsInput.parse(input), person) };
      case 'rules.helpers':
        return { ok: true, output: workshop.helpers(input, person.person) };
      case 'rules.workshop': {
        const requested = RulesWorkshopInput.parse(input);
        if (requested.action === 'template.save' && requested.template) {
          const stored = workshop.templates.get(requested.template);
          const refusal =
            stored &&
            (ruleEditRefusal(stored.body, minor, HOME_API) ??
              templateHoldEditRefusal(stored, minor, HOME_API));
          if (refusal) return { ok: false, error: refusal };
        }
        return {
          ok: true,
          output: answerForMinor(call, workshop.answer(requested, person.person, minor), minor),
        };
      }
      case 'devices.channels':
        return { ok: true, output: setup.channels(DeviceChannelsInput.parse(input), person) };
      case 'push.setup':
        return { ok: true, output: setup.push(PushSetupInput.parse(input), person) };
    }
  };
}
