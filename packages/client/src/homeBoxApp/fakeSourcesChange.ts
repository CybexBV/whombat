/** Preview, confirm once and undo, as `connections.setup`, `weather.setup` and `events.setup` (2.60) share them. */
import { CONNECTION_UNDO_MINUTES, SETUP_CONFIRM_SECONDS, setupConfirmCheck } from '@whombat/home-api/v2';
import { randomBase32, randomBytes } from './fakeBoxIds';

export const fakeRef = (prefix: string) => `${prefix}_${randomBase32(16)}`;
const UNDO_MS = CONNECTION_UNDO_MINUTES * 60_000;

export function createFakeChanges<Change, Body extends object, Why extends string = never>(
  now: () => Date,
  /** Makes the change and says what the answer holds, with how to put it back. */
  apply: (change: Change) => { body: Body; back: () => void },
  /** Looked at once more right before that: why it can't be made any more, or null. */
  still?: (change: Change) => Why | null,
) {
  let revision = 1;
  /** One open preview for each person: their next one, on whichever device, takes its place. */
  const pending = new Map<
    string,
    { person: string; confirm: string; revision: number; expires: number; change: Change }
  >();
  const done = new Map<
    string,
    { person: string; confirm: string; body: Body; undo: string; undoUntil: string }
  >();
  const undos = new Map<string, { person: string; until: number; at: number; back: () => void }>();
  const refuse = <W extends string>(why: W) => ({ status: 'refused' as const, why, revision });
  return {
    revision: () => revision,
    refuse,
    preview<Shown extends object>(person: string, at: number, change: Change, shown: Shown) {
      if (at !== revision) return refuse('stale');
      const confirm = Array.from(randomBytes(32), (b) => b.toString(16).padStart(2, '0')).join('');
      const until = now().getTime() + SETUP_CONFIRM_SECONDS * 1000;
      pending.set(person, { person, confirm, revision, expires: until, change });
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
      const before = done.get(input.request);
      const said = (d: { undo: string; undoUntil: string }) => ({
        undo: d.undo,
        undoUntil: d.undoUntil,
        revision,
        request: input.request,
      });
      const open = pending.get(person) ?? null;
      const check = setupConfirmCheck(input, {
        now: now().getTime(),
        revision,
        person,
        pending: open,
        earlier: !before ? null : before.person === person ? before.confirm : `not ${before.confirm}`,
      });
      if (check.do === 'refuse') return refuse(check.why);
      if (check.do === 'again' && before)
        return { status: 'saved' as const, again: true, ...said(before), ...again(before.body) };
      if (!open) return refuse('unknown_confirm');
      pending.delete(person);
      const { change } = open;
      const why = still?.(change);
      if (why) return refuse(why);
      revision++;
      const { body, back } = apply(change);
      const undo = fakeRef('undo');
      const undoAt = now().getTime() + UNDO_MS;
      undos.set(undo, { person, until: undoAt, at: revision, back });
      const saved = { person, confirm: input.confirm, body, undo, undoUntil: new Date(undoAt).toISOString() };
      done.set(input.request, saved);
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
