import { useQueryClient } from '@tanstack/react-query';
import { formatLocaleOf } from '@whombat/core/i18n';
import type { RoutineReuseReview, RuleDetail, RuleReuseOutput } from '@whombat/home-api/v2';
import { useEffect, useRef, useState } from 'react';
import { clientTree } from '../i18n/catalog';
import { HOME_RULE_REUSE_WORDS } from '../i18n/messages/homeRuleReuse';
import { type HomeAppApi, homeAppError } from './api';
import { homeAppQueryKey } from './reactBase';
import { dropHomeRule } from './rulesCache';
import { fillWords } from './words';

type Targets = Extract<RuleReuseOutput, { status: 'targets' }>;
type Slot = Targets['slots'][number] & { selected: string };
type Phase = 'closed' | 'loading' | 'select' | 'review' | 'saved' | 'undone' | 'unavailable';

/**
 * What the Home box says the saved copy is, read back after the save: still reading, exactly what was reviewed (in the
 * new room, switched off, setting only the controls chosen there), something else, or not readable now.
 */
export type RuleReuseCopyCheck = 'checking' | 'confirmed' | 'differs' | 'unknown';

/** What the person reviewed and saved: the copy, its room and original room, and each control's original and match. */
export interface RuleReuseSaved {
  created: string;
  room: string;
  origin: string;
  controls: readonly { from: string; to: string }[];
}

/**
 * Whether the saved copy the Home box reads back is the one reviewed: the new rule, switched off, acting in the chosen
 * room and not the original's, and setting exactly the matches chosen for the original's controls (never an original
 * control, never anything else). Sensors it only reads aren't in a rule's row, so only the controls are compared.
 */
export function ruleReuseCopyCheck(
  copy: Pick<RuleDetail, 'rule' | 'on' | 'rooms' | 'sets'>,
  saved: RuleReuseSaved,
): Exclude<RuleReuseCopyCheck, 'checking' | 'unknown'> {
  const want = new Set(saved.controls.map((c) => c.to));
  const sets = new Set(copy.sets);
  const same =
    copy.rule === saved.created &&
    !copy.on &&
    copy.rooms.includes(saved.room) &&
    !copy.rooms.includes(saved.origin) &&
    sets.size === want.size &&
    [...want].every((value) => sets.has(value)) &&
    !saved.controls.some((c) => c.from !== c.to && sets.has(c.from));
  return same ? 'confirmed' : 'differs';
}

interface State {
  phase: Phase;
  busy: boolean;
  error: string | null;
  source?: Targets['source'];
  rooms: Targets['destination'][];
  room: string;
  name: string;
  custom: boolean;
  slots: Slot[];
  preview?: RoutineReuseReview;
  ticket?: string;
  expires?: number;
  receipt?: Extract<RuleReuseOutput, { status: 'saved' }>;
  /** The saved copy as the Home box reads it back. */
  check?: RuleReuseCopyCheck;
}

const empty: State = {
  phase: 'closed',
  busy: false,
  error: null,
  rooms: [],
  room: '',
  name: '',
  custom: false,
  slots: [],
};

function matches(s: State, preview: RoutineReuseReview) {
  const { source, destination, mapping } = preview;
  return (
    source.rule === s.source?.rule &&
    source.origin.room === s.source.origin.room &&
    source.name === s.source.name &&
    source.origin.name === s.source.origin.name &&
    destination.room === s.room &&
    destination.name === s.rooms.find((r) => r.room === s.room)?.name &&
    mapping.length === s.slots.length &&
    mapping.every((m, i) => {
      const slot = s.slots[i];
      return (
        slot &&
        slot.from.value === m.from.value &&
        slot.from.name === m.from.name &&
        slot.read === m.read &&
        slot.write === m.write &&
        slot.selected === m.to.value &&
        slot.candidates.some((c) => c.value === m.to.value && c.name === m.to.name && !c.conflict)
      );
    })
  );
}

// Two matching lights can have the same display name, especially after an import.
// Keep the box's original labels for the review check and disambiguate only for display.
function named<T extends { name: string }>(items: T[], id: (item: T) => string) {
  const counts = new Map<string, number>();
  for (const item of items) counts.set(item.name, 1 + (counts.get(item.name) ?? 0));
  return items.map((item) =>
    counts.get(item.name) === 1 ? item : { ...item, name: `${item.name} (${id(item)})` },
  );
}

/** Names joined as the language joins them in a sentence (“A, B and C”). */
function listOf(locale: string, names: readonly string[]): string {
  try {
    return new Intl.ListFormat(formatLocaleOf(locale), { type: 'conjunction' }).format(names);
  } catch {
    return names.join(', ');
  }
}

/** Keep all choices and one-use tickets inside this mounted editor, bound to the exact open session. */
export function useHomeRuleReuse(app: HomeAppApi, rule: string, locale: string) {
  const words = clientTree(locale, HOME_RULE_REUSE_WORDS);
  const qc = useQueryClient();
  const [s, set] = useState<State>(empty);
  const live = useRef(s);
  const session = useRef<(() => boolean) | null>(null);
  const turn = useRef(0);
  const [now, tick] = useState(Date.now);
  function put(next: State) {
    live.current = next;
    set(next);
  }
  function cancel(review: string | undefined, valid = session.current) {
    if (review && valid?.()) void app.call('rules.reuse', { action: 'cancel', review }).catch(() => {});
  }
  function end() {
    turn.current++;
    cancel(live.current.ticket);
    session.current = null;
    live.current = empty;
  }
  // biome-ignore lint/correctness/useExhaustiveDependencies: the session, rule and language define the lifetime of a review.
  useEffect(() => {
    set(empty);
    return end;
  }, [app, rule, locale]);

  function unavailable(error: string | null) {
    end();
    put({ ...empty, phase: 'unavailable', error });
  }
  function current(id: number) {
    if (id !== turn.current) return false;
    if (session.current?.()) return true;
    unavailable(words.disconnected);
    return false;
  }
  useEffect(() => {
    if (s.phase === 'closed' || s.phase === 'unavailable' || s.phase === 'undone') return;
    const clock = setInterval(() => {
      if (!session.current?.()) {
        turn.current++;
        session.current = null;
        live.current = { ...empty, phase: 'unavailable', error: words.disconnected };
        set(live.current);
        return;
      }
      if (live.current.phase === 'review') tick(Date.now());
    }, 500);
    return () => clearInterval(clock);
  }, [s.phase, words.disconnected]);

  function fail(id: number, e: unknown) {
    if (!current(id)) return;
    const code = homeAppError(e)?.code;
    unavailable(
      code === 'too_big'
        ? words.tooBig
        : code === 'expired' || code === 'invalid_input'
          ? words.changed
          : words.busy,
    );
  }

  async function open() {
    if (live.current.busy) return;
    end();
    session.current = app.reviewSession?.() ?? null;
    const id = turn.current;
    if (!current(id)) return;
    put({ ...empty, phase: 'loading' });
    try {
      let after: string | undefined;
      // The automation list holds at most 400 rules. Each source page holds 32.
      for (let page = 0; page < 13; page++) {
        const out: RuleReuseOutput = await app.call('rules.reuse', {
          action: 'list',
          ...(after ? { after } : {}),
        });
        if (!current(id)) return;
        if (out.status !== 'list') return unavailable(words.changed);
        const source = out.sources.find((item) => item.rule === rule);
        if (source)
          return put({
            ...empty,
            phase: 'select',
            source,
            rooms: out.rooms.filter((r) => r.room !== source.origin.room),
          });
        if (!out.next) return unavailable(null);
        after = out.next;
      }
      unavailable(words.tooBig);
    } catch (e) {
      fail(id, e);
    }
  }
  async function chooseRoom(room: string) {
    const old = live.current;
    if (old.phase !== 'select' || !old.source || !current(turn.current)) return;
    const destination = old.rooms.find((r) => r.room === room);
    if (room && !destination) return;
    const id = ++turn.current;
    const name = old.custom
      ? old.name
      : destination
        ? fillWords(words.defaultName, { name: old.source.name, room: destination.name })
            .slice(0, 80)
            .replace(/[\uD800-\uDBFF]$/, '')
        : '';
    put({ ...old, room, name, slots: [], busy: !!room, error: null });
    if (!room) return;
    try {
      const out = await app.call('rules.reuse', { action: 'targets', rule, room });
      if (!current(id)) return;
      if (
        out.status !== 'targets' ||
        out.source.rule !== rule ||
        out.destination.room !== room ||
        out.source.origin.room !== old.source.origin.room ||
        out.destination.name !== destination?.name ||
        out.source.name !== old.source.name
      )
        return unavailable(words.changed);
      put({
        ...live.current,
        busy: false,
        source: out.source,
        slots: out.slots.map((slot) => ({ ...slot, selected: '' })),
      });
    } catch (e) {
      fail(id, e);
    }
  }
  function setName(name: string) {
    if (s.phase === 'select' && s === live.current && !s.busy) put({ ...s, name, custom: true, error: null });
  }
  function choose(from: string, to: string) {
    if (s.phase !== 'select' || s !== live.current || s.busy) return;
    const slots = s.slots.map((slot) =>
      slot.from.value === from && (!to || slot.candidates.some((c) => !c.conflict && c.value === to))
        ? { ...slot, selected: to }
        : slot,
    );
    put({ ...s, slots, error: null });
  }
  const picked = s.slots.map((slot) => slot.selected).filter(Boolean);
  const duplicate = new Set(picked).size !== picked.length;
  const canReview =
    s.phase === 'select' &&
    !s.busy &&
    !!s.room &&
    !!s.name.trim() &&
    s.name.trim().length <= 80 &&
    picked.length > 0 &&
    picked.length === s.slots.length &&
    !duplicate;
  async function review() {
    if (!canReview || s !== live.current || !current(turn.current)) return;
    const id = ++turn.current;
    const valid = session.current;
    const mapping = s.slots.map((slot) => ({ from: slot.from.value, to: slot.selected }));
    const edit = { kind: 'reuse' as const, rule, room: s.room, name: s.name.trim(), mapping };
    put({ ...s, busy: true, error: null });
    try {
      const out = await app.call('rules.reuse', { action: 'preview', edit });
      if (out.status !== 'preview') {
        if (current(id)) unavailable(words.changed);
        return;
      }
      if (!current(id)) {
        cancel(out.review ?? undefined, valid);
        return;
      }
      if (
        !out.review ||
        out.conflicts.length ||
        out.effect !== 'routine_off' ||
        out.edit.rule !== rule ||
        out.edit.room !== s.room ||
        out.edit.name !== edit.name ||
        out.edit.mapping.length !== mapping.length ||
        !out.edit.mapping.every((m, i) => m.from === mapping[i]?.from && m.to === mapping[i]?.to) ||
        !matches(s, out.reuse)
      ) {
        cancel(out.review ?? undefined);
        return unavailable(out.conflicts.length ? words.used : words.changed);
      }
      const time = Date.now();
      tick(time);
      put({
        ...s,
        phase: 'review',
        name: edit.name,
        error: null,
        source: out.reuse.source,
        preview: out.reuse,
        ticket: out.review,
        expires: Math.min(time + 30000, Date.parse(out.expires)),
      });
    } catch (e) {
      fail(id, e);
    }
  }
  function back() {
    if (s.phase !== 'review' || s !== live.current || s.busy) return;
    turn.current++;
    cancel(s.ticket);
    put({ ...s, phase: 'select', ticket: undefined, preview: undefined, expires: undefined, error: null });
  }
  const seconds = Math.max(0, Math.ceil(((s.expires ?? 0) - now) / 1000));
  const canSave = s.phase === 'review' && !!s.ticket && !s.busy && seconds > 0;
  async function save() {
    if (!canSave || s !== live.current || !s.ticket || !current(turn.current)) return;
    if (Date.now() >= (s.expires ?? 0)) return tick(Date.now());
    const id = ++turn.current;
    put({ ...s, busy: true, ticket: undefined });
    try {
      const out = await app.call('rules.reuse', { action: 'save', review: s.ticket });
      if (!current(id)) return;
      if (out.status !== 'saved' || out.created === rule) return unavailable(words.uncertain);
      put({ ...s, phase: 'saved', ticket: undefined, receipt: out, check: 'checking' });
      void readBack(id, {
        created: out.created,
        room: s.room,
        origin: s.source?.origin.room ?? '',
        controls: s.slots
          .filter((slot) => slot.write)
          .map((slot) => ({ from: slot.from.value, to: slot.selected })),
      });
    } catch (e) {
      if (current(id)) unavailable(homeAppError(e)?.code === 'expired' ? words.changed : words.uncertain);
    } finally {
      void qc.invalidateQueries({ queryKey: homeAppQueryKey('rules') });
    }
  }
  /** Reads the saved copy back, so the person sees what the Home box holds rather than what was sent. */
  async function readBack(id: number, saved: RuleReuseSaved) {
    // Undo, Close or a new copy since then (a newer turn) leave the answer unused.
    const still = () =>
      id === turn.current &&
      live.current.phase === 'saved' &&
      live.current.receipt?.created === saved.created;
    let check: RuleReuseCopyCheck;
    try {
      check = ruleReuseCopyCheck(await app.call('rule', { rule: saved.created }), saved);
    } catch {
      check = 'unknown';
    }
    if (still()) put({ ...live.current, check });
  }
  async function undo() {
    if (s.phase !== 'saved' || s !== live.current || !s.receipt || s.busy || !current(turn.current)) return;
    const id = ++turn.current;
    put({ ...s, busy: true });
    try {
      const out = await app.call('rules.reuse', { action: 'undo', undo: s.receipt.undo });
      if (!current(id)) return;
      if (out.status !== 'undone') return unavailable(words.undoFailed);
      dropHomeRule(qc, s.receipt.created);
      put({ ...empty, phase: 'undone' });
    } catch {
      if (current(id)) unavailable(words.undoFailed);
    } finally {
      void qc.invalidateQueries({ queryKey: homeAppQueryKey('rules') });
    }
  }
  function confirmedWords() {
    const room = s.rooms.find((r) => r.room === s.room)?.name ?? s.room;
    const targets = s.slots
      .filter((slot) => slot.write)
      .map((slot) => slot.candidates.find((c) => c.value === slot.selected)?.name ?? slot.selected);
    // A copy that only reads sensors controls nothing: its room is what the Home box confirms.
    return targets.length
      ? fillWords(words.confirmedTargets, { room, targets: listOf(locale, targets) })
      : fillWords(words.confirmedRoom, { room });
  }
  const last = s.source?.lastSuccess;
  const p = s.preview;
  const originals = named(
    s.slots.map((slot) => slot.from),
    (value) => value.value,
  );
  return {
    words,
    phase: s.phase,
    busy: s.busy,
    source: s.source?.name ?? '',
    origin: s.source?.origin.name ?? '',
    evidence: last
      ? fillWords(words.confirmed, { date: new Date(last).toLocaleString(formatLocaleOf(locale)) })
      : words.unconfirmed,
    error:
      s.error ??
      (duplicate ? words.duplicate : s.phase === 'review' && !s.busy && !seconds ? words.expired : null),
    rooms: named(s.rooms, (r) => r.room),
    room: s.room,
    name: s.name,
    slots: s.slots.map((slot, i) => ({
      ...slot,
      from: originals[i] ?? slot.from,
      candidates: named(slot.candidates, (c) => c.value),
      role: slot.write ? (slot.read ? words.both : words.write) : words.read,
    })),
    lines: p?.lines ?? [],
    timing: p
      ? [
          p.backoffSeconds === 0
            ? words.noHold
            : fillWords(p.backoffScope === 'rule' ? words.holdRule : words.holdDevice, {
                seconds: String(p.backoffSeconds),
              }),
          p.cooldownSeconds === 0
            ? words.noCooldown
            : fillWords(words.cooldown, { seconds: String(p.cooldownSeconds) }),
        ].join(' ')
      : '',
    seconds,
    created: s.receipt?.created ?? null,
    check: s.check ?? null,
    /** What the saved copy controls in its room, as the Home box read it back; empty until confirmed. */
    confirmed: s.check === 'confirmed' ? confirmedWords() : '',
    canReview,
    canSave,
    open,
    chooseRoom,
    setName,
    choose,
    review,
    back,
    save,
    undo,
    close() {
      end();
      set(empty);
    },
  };
}
