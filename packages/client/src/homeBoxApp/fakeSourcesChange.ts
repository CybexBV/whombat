/** Preview, confirm once and undo, as `connections.setup`, `weather.setup` and `events.setup` (2.60) share them. */
import { SETUP_CONFIRM_SECONDS } from '@whombat/home-api/v2';
import { randomBase32, randomBytes } from './fakeBoxIds';

export const fakeRef = (prefix: string) => `${prefix}_${randomBase32(16)}`;
const UNDO_MS = 30 * 60_000;

export function createFakeChanges<Change, Body extends object>(
  now: () => Date,
  /** Makes the change and says what the answer holds, with how to put it back. */
  apply: (change: Change) => { body: Body; back: () => void },
) {
  let revision = 1;
  let pending: { person: string; confirm: string; until: number; change: Change } | null = null;
  const done = new Map<string, { confirm: string; body: Body; undo: string; undoUntil: string }>();
  const undos = new Map<string, { person: string; until: number; at: number; back: () => void }>();
  const refuse = <W extends string>(why: W) => ({ status: 'refused' as const, why, revision });
  return {
    revision: () => revision,
    refuse,
    preview<Shown extends object>(person: string, at: number, change: Change, shown: Shown) {
      if (at !== revision) return refuse('stale');
      const confirm = Array.from(randomBytes(32), (b) => b.toString(16).padStart(2, '0')).join('');
      const until = now().getTime() + SETUP_CONFIRM_SECONDS * 1000;
      pending = { person, confirm, until, change };
      return {
        status: 'preview' as const,
        revision,
        confirm,
        expires: new Date(until).toISOString(),
        ...shown,
      };
    },
    /** `again` says the body with nothing that shows only once. */
    confirm(
      person: string,
      input: { confirm: string; request: string },
      again: (body: Body) => Body = (b) => b,
    ) {
      const key = `${person}:${input.request}`;
      const before = done.get(key);
      const said = (d: { undo: string; undoUntil: string }) => ({
        undo: d.undo,
        undoUntil: d.undoUntil,
        revision,
        request: input.request,
      });
      if (before)
        return before.confirm === input.confirm
          ? { status: 'saved' as const, again: true, ...said(before), ...again(before.body) }
          : refuse('request_reused');
      if (!pending || pending.person !== person || pending.confirm !== input.confirm)
        return refuse('unknown_confirm');
      const { change, until } = pending;
      pending = null;
      if (until <= now().getTime()) return refuse('expired');
      revision++;
      const { body, back } = apply(change);
      const undo = fakeRef('undo');
      const undoAt = now().getTime() + UNDO_MS;
      undos.set(undo, { person, until: undoAt, at: revision, back });
      const saved = { confirm: input.confirm, body, undo, undoUntil: new Date(undoAt).toISOString() };
      done.set(key, saved);
      return { status: 'saved' as const, again: false, ...said(saved), ...body };
    },
    undo(person: string, undo: string) {
      const u = undos.get(undo);
      if (!u || u.person !== person) return refuse('unknown_ref');
      if (u.until <= now().getTime()) return refuse('expired');
      // It holds only while nothing else changed since, as on a real box.
      if (u.at !== revision) return refuse('stale');
      undos.delete(undo);
      u.back();
      revision++;
      return { status: 'undone' as const, revision };
    },
  };
}
