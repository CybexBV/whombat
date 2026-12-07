/**
 * What Home adds to Whombat, by name, in Home API 2: still one session request, one realtime event, one topic kind,
 * one desk widget ref kind and the Home place's path, and now the box kind the apps show a Home box as. Whombat keeps
 * no table, backup kind or reserved name for Home: a link is a file of its own, and leaving takes it away.
 */
import { TunnelId } from './tunnel.js';

export const HOME_IN_WHOMBAT = {
  /** The one session request: input `HomeCall`, output `HomeAnswer`, for a Whombat's own calls. */
  op: 'homeBox.call',
  /** The one realtime event: `{type, api, message}` (`HomeBoxMessageEvent`). */
  event: 'homeBox.message',
  /** A tunnel's topic, `homebox:<tunnel>`; a Whombat's links go on its person's `me:<principalId>`. */
  topicKind: 'homebox',
  /** Home's widgets on Screens: `homebox:<view>[:<id>]`. */
  widgetRefKind: 'homebox',
  /** The Home place in the web app. */
  placePath: '/home',
  /** What the apps call a Home box in code, next to a Whombat (`appliance`): in the name menu and All Whombats. */
  boxKind: 'homebox',
} as const;

/** The topic a tunnel's sealed pieces go on. */
export function homeTunnelTopic(tunnel: string): string {
  return `${HOME_IN_WHOMBAT.topicKind}:${TunnelId.parse(tunnel)}`;
}
