/**
 * What Home adds to Whombat, by name, and nothing more: one session request, one realtime event, one topic kind for
 * that event, one desk widget ref kind and the Home place's path. Whombat keeps no table, backup kind or reserved name
 * for Home, so unpairing takes all of it away. None of these names is one Whombat House used.
 */
export const HOME_IN_WHOMBAT = {
  /** The one session request: input `HomeCall`, output `HomeAnswer`, on the app channel. */
  op: 'homeBox.call',
  /** The one live message: a realtime event `{type, api, message}` (`HomeBoxMessageEvent`). */
  event: 'homeBox.message',
  /** The topic for what changes often, `homebox:<burrowId>`; pairing and the link go on `burrow:<burrowId>` (and invited members' `me:<principalId>`). */
  topicKind: 'homebox',
  /** Home's widgets on Screens: `homebox:<view>[:<id>]`. */
  widgetRefKind: 'homebox',
  /** The Home place in the web app. */
  placePath: '/home',
} as const;
