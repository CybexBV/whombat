/**
 * The demo household's scenes' player steps (Home API 2.40): kept beside each scene, checked as the Home box checks a
 * draft, said to each person with the steps that ask them and whether the scene's grant covers them, and run once per
 * press in order, each through `media.act`'s checks under the scene's grant. A player answers at once here, so no step
 * waits for a readback; nothing is queued, retried or sent later.
 */
import { sha256Hex } from '@whombat/core/audit';
import {
  type HomeRole,
  type MediaActOutput,
  type MediaRefusal,
  type SceneMediaOutcome,
  type SceneMediaStep,
  type SceneMediaView,
  sceneMediaStepPlayers,
} from '@whombat/home-api/v2';
import type { createPlayers } from './players';
import type { createReviews } from './reviews';

type Players = ReturnType<typeof createPlayers>;
type Reviews = ReturnType<typeof createReviews>;

/** Who presses: a person in an app at 2.40 or later, with their role now, or a rule that applies the scene. */
export type FakeSceneApplier = { by: 'person'; person: string; role: HomeRole } | { by: 'rule' };

/** A scene as its player steps need it: its room, how many values it sets, and the steps in order. */
export interface FakeSceneKept {
  room: string | null;
  sets: number;
  steps: readonly SceneMediaStep[];
}

/** A draft's step the Home box wouldn't keep: the player isn't there, isn't where the step expects it, or lacks it. */
const DRAFT_PROBLEMS: ReadonlySet<MediaRefusal> = new Set([
  'unknown_player',
  'wrong_room',
  'room_changed',
  'not_supported',
  'unknown_source',
  'unknown_preset',
  'out_of_range',
]);

export function createSceneMedia(
  players: Players,
  reviews: Reviews,
  kept: Map<string, FakeSceneKept>,
  pause: () => 'paused' | 'restoring' | null,
) {
  /** Over the scene, its room, its steps in order and each named player's room and identity. */
  function digest(scene: string): string | null {
    const k = kept.get(scene);
    if (!k) return null;
    const named = [...new Set(k.steps.flatMap(sceneMediaStepPlayers))].map((p) => {
      const row = players.get(p);
      return [p, row?.room ?? null, row?.device ?? null];
    });
    return sha256Hex(JSON.stringify([scene, k.room, k.steps, named])).slice(0, 32);
  }

  /** The grant's own reason a step can't act now, or null when it covers the step. */
  function grantWhy(scene: string, step: SceneMediaStep): MediaRefusal | null {
    const grant = reviews.grantOf({ scene });
    if (!grant) return 'no_grant';
    if (grant.state === 'expired') return 'grant_expired';
    if (grant.state === 'revoked') return 'grant_revoked';
    if (grant.state !== 'active' || !grant.operations.includes(step.act.kind)) return 'no_grant';
    for (const player of sceneMediaStepPlayers(step)) {
      const row = players.get(player);
      const pin = grant.players.find((g) => g.player === player);
      if (!row || !pin) return 'no_grant';
      if (pin.room !== row.room) return 'room_changed';
      if ('percent' in step.act && step.act.percent > pin.maxVolume) return 'no_grant';
      if (step.act.kind === 'group_join' && step.act.crossRoom && !pin.crossRoom) return 'no_grant';
    }
    return null;
  }

  const outcome = (index: number, player: string, out: MediaActOutput): SceneMediaOutcome => {
    switch (out.status) {
      case 'confirmed':
      case 'sent':
        return { index, player, status: out.status, why: null, uncertain: false };
      case 'refused':
        return { index, player, status: 'refused', why: out.why, uncertain: false };
      case 'failed':
        return { index, player, status: 'failed', why: out.why, uncertain: out.uncertain };
    }
  };

  return {
    /** Keeps a scene's steps as it is seeded or saved; null forgets them (a scene without steps, or deleted). */
    keep(scene: string, room: string | null, sets: number, steps: readonly SceneMediaStep[] | null) {
      if (steps?.length) kept.set(scene, { room, sets, steps: [...steps] });
      else kept.delete(scene);
    },
    steps: (scene: string) => kept.get(scene),

    /** Where a draft's steps don't fit, as `invalid_input` paths (`media.<n>`); empty when they do. */
    check(steps: readonly SceneMediaStep[]): string[] {
      const paths: string[] = [];
      steps.forEach((step, i) => {
        const { problem } = players.inspect(step, 'owner', true);
        if (problem && DRAFT_PROBLEMS.has(problem)) paths.push(`media.${i}`);
      });
      return paths;
    },

    /** A scene row's `media` as this person reads it; undefined for a scene without player steps. */
    view(scene: string): SceneMediaView | undefined {
      const k = kept.get(scene);
      const d = digest(scene);
      if (!k || !d) return undefined;
      const asks = k.steps.flatMap((step, i) =>
        sceneMediaStepPlayers(step).some((p) => players.get(p)?.may?.permission === 'ask') ? [i] : [],
      );
      const grant = reviews.review({ scene }, 'owner');
      const granted = grant.status === 'review' && grant.grant?.state === 'active' && grant.grant.covers;
      return { steps: [...k.steps], digest: d, asks, granted };
    },

    /**
     * Runs a press's steps in order, each once: a person's within the grant and what they may do now (their yes counts
     * only as the digest now), a rule's within the grant with no yes. A step on a player whose earlier step didn't go
     * is cancelled. Undefined for a scene without player steps.
     */
    run(
      scene: string,
      input: { request: string; confirm?: string | undefined },
      applier: FakeSceneApplier,
    ): SceneMediaOutcome[] | undefined {
      const k = kept.get(scene);
      if (!k) return undefined;
      const paused = pause();
      const yes = applier.by === 'person' && input.confirm !== undefined && input.confirm === digest(scene);
      const person = applier.by === 'person' ? applier.person : `scene:${scene}`;
      const role: HomeRole = applier.by === 'person' ? applier.role : 'owner';
      const didnt = new Set<string>();
      return k.steps.map((step, index) => {
        const refused = (why: MediaRefusal): SceneMediaOutcome => {
          didnt.add(step.player);
          return { index, player: step.player, status: 'refused', why, uncertain: false };
        };
        if (paused) return refused(paused);
        if (didnt.has(step.player)) return refused('cancelled');
        const notGranted = grantWhy(scene, step);
        if (notGranted) return refused(notGranted);
        const out = players.act(
          {
            player: step.player,
            act: step.act,
            room: step.room,
            request: `${input.request.slice(0, 56)}-m${index}`,
            confirmed: yes,
          },
          person,
          role,
          null,
          'scene',
        );
        const said = outcome(index, step.player, out);
        if (said.status === 'refused' || said.status === 'failed') didnt.add(step.player);
        return said;
      });
    },

    /** Control is paused or a backup is being restored: a press of player steps only is refused whole. */
    paused: () => pause(),

    /** A deleted scene's steps and grant go with it. */
    drop(scene: string) {
      kept.delete(scene);
      reviews.forget({ scene });
    },
  };
}

export type FakeSceneMedia = ReturnType<typeof createSceneMedia>;
