import { sha256Hex } from '@whombat/core/audit';
import {
  type HomeRole,
  MEDIA_FAN_OUT_MAX,
  type MediaGrantInput,
  type MediaGrantOutput,
  type MediaGrantView,
  type MediaReviewOutput,
  type MediaReviewStep,
  type MediaRevokeOutput,
  type MediaSubject,
  type RuleBody,
  type RuleDo,
  type SceneMediaStep,
} from '@whombat/home-api/v2';
import type { createPlayers } from './players';

type Grant = Exclude<MediaGrantView, { state: 'unreadable' }>;
type Lookup = {
  now(): string;
  rule(id: string): RuleBody | undefined;
  scene(id: string): boolean;
  /** From 2.40: a scene's room, how many values it sets and its player steps, as the scenes keep them. */
  sceneSteps?(
    id: string,
  ): { room: string | null; sets: number; steps: readonly SceneMediaStep[] } | undefined;
  role(id: string): HomeRole | undefined;
};
const family = 1;
const key = (subject: MediaSubject) => ('rule' in subject ? subject.rule : subject.scene);
const unknown = { status: 'refused', why: 'unknown_subject' } as const;
const digest = (text: string) => sha256Hex(text).slice(0, 32);

export function createReviews(players: ReturnType<typeof createPlayers>, lookup: Lookup) {
  const grants = new Map<string, { grant: Grant; person: string }>();
  function refresh() {
    // A later promotion must not revive approvals lost on demotion or removal.
    for (const { grant, person } of grants.values()) {
      if (lookup.role(person) !== grant.by) grant.state = 'revoked';
    }
  }
  function pins(steps: MediaReviewStep[]) {
    return [...new Set(steps.flatMap((s) => s.reaches))].map((player) => {
      const row = players.get(player);
      if (!row?.may) throw Error('unapproved player in media review');
      return {
        player,
        room: row.room,
        maxVolume: row.may.maxVolume,
        crossRoom: steps.some((s) => s.crossRoom && s.reaches.includes(player)),
      };
    });
  }
  function held(subject: MediaSubject, steps: MediaReviewStep[], blocks: boolean): Grant | null {
    const record = grants.get(key(subject));
    if (!record) return null;
    const { grant } = record;
    if (grant.state === 'active' && grant.until && Date.parse(lookup.now()) >= Date.parse(grant.until))
      grant.state = 'expired';
    const covers =
      grant.state === 'active' &&
      !blocks &&
      steps.length > 0 &&
      steps.every((s) => grant.operations.includes(s.act.kind)) &&
      pins(steps).every((p) =>
        grant.players.some(
          (g) =>
            g.player === p.player &&
            g.room === p.room &&
            g.maxVolume === p.maxVolume &&
            (!p.crossRoom || g.crossRoom),
        ),
      );
    return { ...grant, covers };
  }
  function review(subject: MediaSubject, role: HomeRole): MediaReviewOutput {
    const body = 'rule' in subject ? lookup.rule(subject.rule) : undefined;
    if ('rule' in subject ? !body : !lookup.scene(subject.scene)) return unknown;
    const steps: MediaReviewStep[] = [];
    const collect = (list: RuleDo[], path: string) =>
      list.forEach((s, i) => {
        if (s.do === 'media') steps.push(players.review(s, role, steps.length, `${path}[${i}]`));
      });
    if (body?.kind === 'steps') {
      collect(body.do, 'actions');
      if (body.until) collect(body.until.do, `actions[${body.do.length}].actions`);
    }
    const scene = 'scene' in subject ? lookup.sceneSteps?.(subject.scene) : undefined;
    scene?.steps.forEach((s, i) => {
      const step = players.review(s, role, steps.length, `scene[${scene.sets + i}]`);
      // Ask me is no problem of a scene's review: a press may bring the person's yes.
      if (step.problem === 'needs_confirm') {
        const again = players.inspect(s, role, true);
        step.problem = again.problem;
        step.crossRoom = again.crossRoom;
        step.reaches = again.problem ? [] : again.targets.map((p) => p.player);
      }
      // A room's scene acts in its own room: a step that would reach another room's player can't be granted.
      if (
        !step.problem &&
        scene.room !== null &&
        step.reaches.some((p) => players.get(p)?.room !== scene.room)
      )
        step.problem = 'wrong_room';
      if (step.problem) step.reaches = [];
      steps.push(step);
    });
    const targets = pins(steps);
    const fanOut = targets.length;
    const blocks = fanOut > MEDIA_FAN_OUT_MAX || steps.some((s) => s.problem !== null);
    const identities = targets.map((t) => players.get(t.player)?.device);
    const review = digest(JSON.stringify([family, subject, body, scene, steps, targets, identities]));
    return {
      status: 'review',
      subject,
      steps,
      family,
      review,
      fanOut,
      blocks,
      grant: held(subject, steps, blocks),
    };
  }
  function grant(input: MediaGrantInput, person: string, role: HomeRole): MediaGrantOutput {
    const current = review(input.subject, role);
    if (current.status === 'refused') return current;
    if (input.reviewed !== current.review) return { status: 'refused', why: 'stale' };
    if (current.blocks) return { status: 'refused', why: 'blocked' };
    if (!current.steps.length) return { status: 'refused', why: 'no_media' };
    if (role === 'member') throw Error('media grant requires admin');
    const from = lookup.now();
    const grant: Grant = {
      state: 'active',
      by: role,
      from,
      until: input.days ? new Date(Date.parse(from) + input.days * 86400000).toISOString() : null,
      operations: [...new Set(current.steps.map((s) => s.act.kind))],
      players: pins(current.steps),
      covers: true,
    };
    grants.set(key(input.subject), { grant, person });
    return { status: 'granted', review: current.review, grant };
  }
  function revoke(subject: MediaSubject): MediaRevokeOutput {
    if ('rule' in subject ? !lookup.rule(subject.rule) : !lookup.scene(subject.scene)) return unknown;
    const record = grants.get(key(subject));
    if (!record) return { status: 'refused', why: 'no_grant' };
    record.grant.state = 'revoked';
    return { status: 'revoked' };
  }
  /** A deleted scene's or rule's grant goes with it. */
  function forget(subject: MediaSubject) {
    grants.delete(key(subject));
  }
  /** The grant as it holds now for these steps, for a scene's press (`covers` per step is the scenes' own check). */
  function grantOf(subject: MediaSubject): Grant | null {
    const record = grants.get(key(subject));
    if (!record) return null;
    const { grant } = record;
    if (grant.state === 'active' && grant.until && Date.parse(lookup.now()) >= Date.parse(grant.until))
      grant.state = 'expired';
    return grant;
  }
  return { review, grant, revoke, refresh, forget, grantOf };
}
