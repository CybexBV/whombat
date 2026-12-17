/** Called only after Home API validation, version negotiation and the current session's role check. */
import {
  type HomeCallName,
  type HomeRole,
  type HomeRoute,
  MAINTENANCE_CALL_NAMES,
  type MaintenanceCallName,
  MaintenanceConfirmInput,
  MaintenanceInput,
  MEDIA_CALL_NAMES,
  MediaActInput,
  type MediaCallName,
  MediaGrantInput,
  MediaInput,
  MediaReviewInput,
  mediaRouteAllowed,
  ONLINE_CALL_NAMES,
  type OnlineCallName,
  OnlineSetInput,
  type RuleBody,
} from '@whombat/home-api/v2';
import { createPlayers } from './players';
import { createAccounts, createMaintenance } from './records';
import { createReviews } from './reviews';
import { createSceneMedia, type FakeSceneKept } from './scenes';

export type { FakeSceneApplier, FakeSceneMedia } from './scenes';

type Call = MediaCallName | OnlineCallName | MaintenanceCallName;
const calls = new Set<HomeCallName>([...MEDIA_CALL_NAMES, ...ONLINE_CALL_NAMES, ...MAINTENANCE_CALL_NAMES]);
export function isMediaCall(call: HomeCallName): call is Call {
  return calls.has(call);
}

export function createDemoMedia(box: {
  seedMediaScenes?: boolean;
  now(): string;
  role(id: string): HomeRole | undefined;
  rule(id: string): RuleBody | undefined;
  scene(id: string): boolean;
  imported(): boolean;
  backupsOn(): boolean;
  pause(): 'paused' | 'restoring' | null;
  changed(what: 'devices' | 'rules' | 'migration'): void;
}) {
  const players = createPlayers(box.now, box.seedMediaScenes);
  // A scene's player steps (2.40), kept as the scenes save them, reviewed and granted as a rule's.
  const keptScenes = new Map<string, FakeSceneKept>();
  const reviews = createReviews(players, { ...box, sceneSteps: (id) => keptScenes.get(id) });
  const scenes = createSceneMedia(players, reviews, keptScenes, () => box.pause());
  const accounts = createAccounts(box.now);
  const maintenance = createMaintenance(box.now, box.imported, box.backupsOn);
  const list = (input: unknown) => players.list(MediaInput.parse(input));
  function answer(call: Call, input: unknown, person: string, role: HomeRole, route: HomeRoute) {
    switch (call) {
      case 'media':
        return list(input);
      case 'media.act': {
        const output = players.act(MediaActInput.parse(input), person, role, box.pause());
        if (!output.again) box.changed('devices');
        return output;
      }
      case 'media.review':
        return reviews.review(MediaReviewInput.parse(input).subject, role);
      case 'media.grant': {
        if (!mediaRouteAllowed(call, route)) return { status: 'refused', why: 'route' } as const;
        const output = reviews.grant(MediaGrantInput.parse(input), person, role);
        if (output.status === 'granted') box.changed('rules');
        return output;
      }
      case 'media.revoke': {
        const output = reviews.revoke(MediaReviewInput.parse(input).subject);
        if (output.status === 'revoked') box.changed('rules');
        return output;
      }
      case 'online':
        return accounts.read(route);
      case 'online.set':
        return accounts.set(OnlineSetInput.parse(input), route);
      case 'migration.maintenance':
        return maintenance.read(MaintenanceInput.parse(input).after);
      case 'migration.maintenance.confirm': {
        const output = maintenance.confirm(MaintenanceConfirmInput.parse(input), route);
        if (output.status === 'done') box.changed('migration');
        return output;
      }
    }
  }
  return {
    answer,
    list,
    refresh: reviews.refresh,
    resetImport: maintenance.reset,
    room: (player: string) => players.get(player)?.room,
    /** The scenes' player steps (2.40), for the scenes of `createFakeHomeRules` (`sceneMedia`). */
    scenes,
  };
}
