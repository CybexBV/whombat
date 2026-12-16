import type { RuleDetail, RuleReuseInput, RuleReuseOutput } from '@whombat/home-api/v2';
import type { FakeRulesAnswer } from './fakeRules';

/** One example for the phone demo and the web fixtures, with no live devices. */
export function fakeRoomCopy(
  wake: RuleDetail | undefined,
  rules: Map<string, RuleDetail>,
  now: () => Date,
  id: (prefix: string) => string,
  changed: (rule: string, removed: boolean) => void,
) {
  const kitchen = { room: 'kitchen', name: 'Kitchen' };
  const from = { value: 'bedroom-lamp.on', name: 'Bedside lamp' };
  const to = { value: 'kitchen-dining-table.on', name: 'Dining table light' };
  let copyReview: { id: string; name: string; expires: number; person: string } | undefined;
  let undoCopy: { id: string; copy: RuleDetail; person: string } | undefined;

  return (ask: RuleReuseInput, person: string): FakeRulesAnswer => {
    const expired = () => ({ ok: false, error: { code: 'expired' } }) as const;
    const reply = (output: RuleReuseOutput): FakeRulesAnswer => ({ ok: true, output });
    if (ask.action === 'undo') {
      if (
        !undoCopy ||
        ask.undo !== undoCopy.id ||
        undoCopy.person !== person ||
        rules.get(undoCopy.copy.rule) !== undoCopy.copy
      )
        return expired();
      rules.delete(undoCopy.copy.rule);
      changed(undoCopy.copy.rule, true);
      undoCopy = undefined;

      return reply({ status: 'undone' });
    }
    const source =
      wake && rules.get(wake.rule) === wake
        ? {
            rule: wake.rule,
            name: wake.name,
            origin: { room: 'bedroom', name: 'Bedroom' },
            lastSuccess: null,
          }
        : null;
    if (ask.action === 'list')
      return reply({ status: 'list', sources: source ? [source] : [], rooms: [kitchen], next: null });
    if (!source || !wake || wake.body.kind !== 'steps') return expired();
    const slot = { from, read: false, write: true };
    const conflict = [...rules.values()].some((r) => r.sets.includes(to.value));
    if (ask.action === 'targets') {
      if (ask.rule !== source.rule || ask.room !== kitchen.room) return expired();
      return reply({
        status: 'targets',
        source,
        destination: kitchen,
        slots: [
          {
            ...slot,
            candidates: [
              { value: 'kitchen-ceiling.on', name: 'Ceiling light', conflict: true },
              { ...to, conflict },
            ],
          },
        ],
      });
    }
    const says = 'At 06:45 on weekdays, the dining table light goes on.';
    if (ask.action === 'preview') {
      const { edit } = ask;
      if (
        conflict ||
        edit.rule !== source.rule ||
        edit.room !== kitchen.room ||
        edit.mapping.length !== 1 ||
        edit.mapping[0]?.from !== from.value ||
        edit.mapping[0]?.to !== to.value
      )
        return expired();
      const expires = now().getTime() + 30000;
      const review = id('review');
      copyReview = { id: review, name: edit.name, expires, person: person };
      return reply({
        status: 'preview',
        edit,
        review,
        expires: new Date(expires).toISOString(),
        effect: 'routine_off',
        conflicts: [],
        reuse: {
          source,
          destination: kitchen,
          mapping: [{ ...slot, to }],
          lines: [says],
          backoffScope: 'device',
          backoffSeconds: 300,
          cooldownSeconds: 0,
        },
      });
    }
    const review = copyReview;
    if (!review || ask.review !== review.id || review.person !== person) return expired();
    copyReview = undefined;
    if (ask.action === 'cancel') return reply({ status: 'cancelled' });
    if (conflict || review.expires <= now().getTime()) return expired();
    const created = id('hr');
    const stamp = { by: person, at: now().toISOString() };
    const copy: RuleDetail = {
      rule: created,
      name: review.name,
      kind: 'steps',
      says,
      body: { ...wake.body, do: [{ do: 'set', device: 'kitchen-dining-table', control: 'on', value: true }] },
      sets: [to.value],
      rooms: [kitchen.room],
      editable: false,
      on: false,
      problem: null,
      lastRun: null,
      runs: [],
      takesOver: [],
      made: stamp,
      changed: stamp,
      settings: [],
    };
    rules.set(created, copy);
    changed(created, false);
    undoCopy = { id: id('undo'), copy, person: person };

    return reply({ status: 'saved', created, undo: undoCopy.id });
  };
}
