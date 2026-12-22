/**
 * What Home does with the home's energy and the page that sets it up, in React for the web and the phone (Home API
 * 2.56): its reads, saving a part at a time, looking whether a reading is right and letting a device show it listens.
 * The screens only draw what comes out.
 */
import { keepPreviousData, skipToken, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  type EnergyChoice,
  energyTestRouteAllowed,
  type HomeApiVersion,
  type HomeCallInput,
  type HomeRole,
  type HomeRoute,
} from '@whombat/home-api/v2';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { HomeBoxV2Error } from '../homeBox/v2/whombat';
import type { HomeViewOptions } from '../homeBox/when';
import { QUERY_ROOT } from '../query/keys';
import { type HomeAppApi, homeAppError, homeAppErrorText } from './api';
import {
  ENERGY_PARTS,
  type EnergyNow,
  type EnergyPart,
  type EnergySetup,
  type EnergyUnit,
  energyBalanceText,
  energyCardShown,
  energyChargerOffer,
  energyCheckRows,
  energyNext,
  energyNowView,
  energyOnlyAdvice,
  energySetupView,
  energyTestView,
  energyUnitTries,
  energyUnitUsed,
  type HomeEnergySetupWords,
  homeEnergySetupSpoken,
  homeEnergySetupWords,
} from './energySetup';
import {
  type EnergyForm,
  energyLimitFields,
  energyLimitsForm,
  energyLimitsFromForm,
  energyRefusedField,
  energyUnitFields,
  energyUnitForm,
  energyUnitFromForm,
} from './energySetupForm';
import { homeAppQueryKey } from './reactBase';
import { fillWords } from './words';

/** The Home box the setup is read from, as each app's own Home context knows it. */
export interface HomeEnergySetupPlace {
  app: HomeAppApi | null;
  version: Pick<HomeApiVersion, 'major' | 'minor'> | null | undefined;
  role: HomeRole | null;
  route: HomeRoute | null;
  connected: boolean;
  o: HomeViewOptions;
  /** The page is on the screen of the app someone is looking at. */
  inSight: boolean;
}

const NOW_MS = 15_000;
const CONFIRM_MS = 4_000;
const CHECK_MS = 3_000;
const TEST_MS = 1_500;

const SETUP_KEY = homeAppQueryKey('energy.setup');
const readsOf = (call: string) => ({ queryKey: [QUERY_ROOT, 'homeBox', { call }] });
const retryReadOnce = (failures: number, error: unknown) =>
  !(error instanceof HomeBoxV2Error) && failures < 1;

/** Home's messages bring a change of the setup; how the power moves is only seen by asking. */
export function energyNowReadEvery(now: EnergyNow | undefined): number {
  return now?.doing.some((d) => d.why === 'confirming') ? CONFIRM_MS : NOW_MS;
}

function useSetupRead(place: HomeEnergySetupPlace, enabled = true) {
  const { app, version, role, connected } = place;
  return useQuery({
    queryKey: SETUP_KEY,
    queryFn: () => (app as HomeAppApi).call('energy.setup', {}),
    enabled:
      enabled &&
      app !== null &&
      connected &&
      homeEnergySetupSpoken(version) &&
      (role === 'owner' || role === 'admin'),
    retry: retryReadOnce,
  });
}

/** The Energy tab's card: what Home does now, and for who may set it up the one thing that is missing. */
export function useHomeEnergyNow(place: HomeEnergySetupPlace) {
  const { app, version, role, connected, inSight, o } = place;
  const read = useQuery({
    queryKey: homeAppQueryKey('energy.now'),
    queryFn: () => (app as HomeAppApi).call('energy.now', {}),
    enabled: app !== null && connected && role !== null && homeEnergySetupSpoken(version),
    retry: retryReadOnce,
    staleTime: 0,
    refetchInterval: (query) => (inSight ? energyNowReadEvery(query.state.data) : false),
  });
  const manages = role === 'owner' || role === 'admin';
  const setup = useSetupRead(place, manages && read.data !== undefined).data ?? null;
  const now = read.data ?? null;
  const shown = energyCardShown(now, role);
  // Until the setup is read nothing is promised: advice unless something says that Home really steers.
  const advice = setup ? energyOnlyAdvice(setup) : undefined;
  return {
    now: shown ? now : null,
    view: useMemo(() => (shown && now ? energyNowView(now, o, advice) : null), [shown, now, o, advice]),
    advice: advice ?? true,
    manages,
    owner: role === 'owner',
    /** Nobody set anything up yet. */
    fresh: setup === null || setup.revision === 0,
    next: setup && role ? energyNext(setup, role, o.locale) : null,
    failed: read.isError && !now ? homeAppErrorText(read.error, { locale: o.locale }) : null,
    again: () => void read.refetch(),
  };
}

/**
 * The owner switched a device off that Home couldn't see stop. It says nothing about the rest of the setup, so when
 * somebody saved meanwhile it goes out again with their revision. A device that itself says it is on is refused.
 */
export function useEnergySwitchedOff(place: HomeEnergySetupPlace) {
  const { app, connected, role, o } = place;
  const qc = useQueryClient();
  const change = useMutation({
    mutationFn: async ({ device }: { device: string; name: string }) => {
      if (!app) throw new HomeBoxV2Error({ code: 'unreachable', since: new Date().toISOString() });
      const send = async (revision: number) => app.call('energy.setup.save', { revision, stopped: [device] });
      const known = qc.getQueryData<EnergySetup>(SETUP_KEY) ?? (await app.call('energy.setup', {}));
      try {
        return await send(known.revision);
      } catch (error) {
        if (homeAppError(error)?.code !== 'expired') throw error;
        return send((await app.call('energy.setup', {})).revision);
      }
    },
    onSuccess: (answer) => qc.setQueryData(SETUP_KEY, answer),
    onSettled: () => {
      for (const call of ['energy.now', 'charger']) void qc.invalidateQueries(readsOf(call));
    },
  });
  const { error, variables } = change;
  const refused = error ? homeAppError(error) : null;
  const still = refused?.code === 'invalid_input' && refused.paths.includes('stopped.0');
  const w = homeEnergySetupWords(o.locale);
  return {
    may: role === 'owner' && connected,
    busy: change.isPending ? (variables?.device ?? null) : null,
    say: (stop: { device: string; name: string }) => {
      if (!change.isPending) change.mutate(stop);
    },
    /** Why Home didn't take it, at the device it was about. */
    problem:
      error && variables
        ? {
            device: variables.device,
            text: still
              ? fillWords(w.now.switchedOff.stillOn, { name: variables.name })
              : homeAppErrorText(error, { locale: o.locale }),
          }
        : null,
  };
}

type SaveInput = Omit<HomeCallInput<'energy.setup.save'>, 'revision'>;
interface SaveVars {
  input: SaveInput;
  /** Which switch or form sent it: the wait and the message stand there. */
  at: string;
}

/** Why Home can't turn off or let go yet: the device it has to see off first, else that it is still putting back. */
function busyText(
  { input }: SaveVars,
  problems: EnergyNow['problems'] | undefined,
  setup: EnergySetup | null,
  w: HomeEnergySetupWords,
): string {
  const about = input.units?.flatMap((c) => setup?.units.find((u) => u.id === c.id)?.device ?? []);
  const stop = problems?.find(
    (p) => p.problem === 'does_not_stop' && p.name && (!about || (p.device && about.includes(p.device))),
  );
  return stop?.name ? fillWords(w.now.switchedOff.first, { name: stop.name }) : w.puttingBack;
}

export interface EnergySaveProblem {
  at: string;
  text: string;
  /** The field the box refused. */
  field: string | null;
}

/**
 * The setup page. A save carries the revision that was read; when somebody else saved meanwhile the setup is read
 * again and what someone typed stays, to save once more.
 */
export function useHomeEnergySetup(place: HomeEnergySetupPlace) {
  const { app, role, o } = place;
  const qc = useQueryClient();
  const read = useSetupRead(place);
  const setup = read.data ?? null;
  const w = homeEnergySetupWords(o.locale);

  // A home nobody set up yet is taken through the parts one by one, until the last one is done.
  const [guided, setGuided] = useState<EnergyPart | null | undefined>(undefined);
  if (setup && guided === undefined) setGuided(setup.revision === 0 && role === 'owner' ? 'equipment' : null);

  const change = useMutation({
    mutationFn: ({ input }: SaveVars) => {
      const known = qc.getQueryData<EnergySetup>(SETUP_KEY);
      if (!app || !known) throw new HomeBoxV2Error({ code: 'unreachable', since: new Date().toISOString() });
      return app.call('energy.setup.save', { revision: known.revision, ...input });
    },
    // A read that left before the save would put the old answers back for a moment.
    onMutate: () => qc.cancelQueries(readsOf('energy.setup')),
    onSuccess: (answer) => {
      qc.setQueryData(SETUP_KEY, answer);
      for (const call of ['energy.now', 'charger', 'energy.setup.check'])
        void qc.invalidateQueries(readsOf(call));
      // One unit's other values were read apart from the whole, which the answer just brought.
      void qc.invalidateQueries({
        ...readsOf('energy.setup'),
        predicate: (q) => Object.keys(q.queryKey[3] ?? {}).length > 0,
      });
    },
    // Busy usually means a device: what it says about itself is read again too.
    onError: () => {
      for (const call of ['energy.setup', 'energy.now']) void qc.invalidateQueries(readsOf(call));
    },
  });
  const { mutate, isPending, variables, error, isSuccess } = change;

  // What Home didn't see stop yet, as the card and the page read it.
  const stops = useQuery<EnergyNow>({
    queryKey: homeAppQueryKey('energy.now'),
    queryFn: skipToken,
  }).data?.problems;
  const problem = useMemo((): EnergySaveProblem | null => {
    if (!error || !variables) return null;
    const refused = homeAppError(error);
    const field = refused?.code === 'invalid_input' ? energyRefusedField(refused.paths) : null;
    const text =
      refused?.code === 'expired'
        ? w.changedElsewhere
        : refused?.code === 'invalid_input'
          ? w.refused
          : refused?.code === 'busy'
            ? busyText(variables, stops, setup, w)
            : refused
              ? homeAppErrorText(error, { locale: o.locale })
              : w.failed;
    return { at: variables.at, text, field };
  }, [error, variables, stops, setup, w, o.locale]);

  const save = useCallback(
    (at: string, input: SaveInput, done?: () => void) => {
      if (isPending) return;
      mutate({ at, input }, { onSuccess: () => done?.() });
    },
    [mutate, isPending],
  );
  const step = guided ? ENERGY_PARTS.indexOf(guided) : -1;
  return {
    read,
    setup,
    view: useMemo(() => (setup && role ? energySetupView(setup, role, o) : null), [setup, role, o]),
    owner: role === 'owner',
    /** The part of a first setup on the screen; null shows all of them. */
    guided: guided ?? null,
    step: step + 1,
    next: () => setGuided(ENERGY_PARTS[step + 1] ?? null),
    back: step > 0 ? () => setGuided(ENERGY_PARTS[step - 1] ?? 'equipment') : null,
    show: (part: EnergyPart) => setGuided((g) => (g ? part : g)),
    busy: isPending,
    /** The switch or form that waits for the box. */
    saving: isPending ? (variables?.at ?? null) : null,
    saved: isSuccess ? (variables?.at ?? null) : null,
    problem,
    forget: change.reset,
    save,
    use: (unit: EnergyUnit, use: boolean, done?: () => void) =>
      save(`use:${unit.id}`, { units: [{ id: unit.id, use }] }, done),
    choose: (choice: EnergyChoice, on: boolean) =>
      save(`function:${choice}`, { functions: { [choice]: on } }),
    turn: (on: boolean, done?: () => void) => save('on', { on }, done),
    failed: read.isError && !setup ? homeAppErrorText(read.error, { locale: o.locale }) : null,
  };
}
export type HomeEnergySetupState = ReturnType<typeof useHomeEnergySetup>;

/** What someone typed over the box's answers, until it is saved or dropped. */
function useDraft(base: EnergyForm) {
  const [draft, setDraft] = useState<EnergyForm>({});
  const form = useMemo(() => ({ ...base, ...draft }), [base, draft]);
  return {
    form,
    changed: Object.entries(draft).some(([key, value]) => value !== (base[key] ?? '')),
    set: (key: string, value: string) => setDraft((d) => ({ ...d, [key]: value })),
    drop: () => setDraft({}),
  };
}

function useForm(state: HomeEnergySetupState, at: string, base: EnergyForm) {
  const draft = useDraft(base);
  const [wrong, setWrong] = useState<{ field: string; text: string } | null>(null);
  const refused = state.problem?.at === at ? state.problem : null;
  return {
    ...draft,
    set: (key: string, value: string) => {
      setWrong(null);
      if (refused) state.forget();
      draft.set(key, value);
    },
    setWrong,
    saving: state.saving === at,
    busy: state.busy,
    saved: state.saved === at && !draft.changed,
    /** The field to put right, and what about it. */
    wrong: wrong ?? (refused?.field ? { field: refused.field, text: refused.text } : null),
    /** Said about the whole form. */
    error: refused && !refused.field ? refused.text : null,
  };
}

/** The questions of one unit and which of its values Home reads. */
export function useEnergyUnitForm(state: HomeEnergySetupState, unit: EnergyUnit, o: HomeViewOptions) {
  const at = `unit:${unit.id}`;
  const base = useMemo(() => energyUnitForm(unit, o.locale), [unit, o.locale]);
  const form = useForm(state, at, base);
  const { setup } = state;
  return {
    ...form,
    fields: setup ? energyUnitFields(setup, unit, form.form, o.locale) : [],
    save: () => {
      if (!setup) return;
      const read = energyUnitFromForm(setup, unit, form.form, o.locale);
      if (!read.ok) return form.setWrong(read);
      state.save(at, { units: [{ id: unit.id, settings: read.value }] }, form.drop);
    },
  };
}

export function useEnergyLimitsForm(state: HomeEnergySetupState, setup: EnergySetup, o: HomeViewOptions) {
  const battery = setup.units.some((u) => u.role === 'battery' && energyUnitUsed(u));
  const base = useMemo(() => energyLimitsForm(setup.limits, o.locale), [setup.limits, o.locale]);
  const form = useForm(state, 'limits', base);
  return {
    ...form,
    fields: energyLimitFields(battery, form.form, o.locale, energyOnlyAdvice(setup)),
    save: (done?: () => void) => {
      const read = energyLimitsFromForm(setup.limits, battery, form.form, o.locale);
      if (!read.ok) return form.setWrong(read);
      state.save('limits', { limits: read.value }, () => {
        form.drop();
        done?.();
      });
    },
  };
}

/** One unit with the other values its readings could come from; only read while someone chooses. */
export function useEnergyUnitOptions(place: HomeEnergySetupPlace, unit: string, open: boolean) {
  const { app, connected } = place;
  const input = { unit };
  const read = useQuery({
    queryKey: homeAppQueryKey('energy.setup', input),
    queryFn: () => (app as HomeAppApi).call('energy.setup', input),
    enabled: app !== null && connected && open,
    retry: retryReadOnce,
  });
  return {
    unit: read.data?.units.find((u) => u.id === unit) ?? null,
    failed: read.isError ? homeAppErrorText(read.error, { locale: place.o.locale }) : null,
  };
}

/**
 * One unit's readings as they are now, asked every few seconds while its row is open and on the screen, and the
 * owner's word on one Home isn't sure about.
 */
export function useEnergyCheck(
  place: HomeEnergySetupPlace,
  state: HomeEnergySetupState,
  unit: EnergyUnit,
  open: boolean,
) {
  const { app, connected, inSight, o, role } = place;
  const qc = useQueryClient();
  const owner = role === 'owner';
  const input = { unit: unit.id };
  const key = homeAppQueryKey('energy.setup.check', input);
  const read = useQuery({
    queryKey: key,
    queryFn: () => (app as HomeAppApi).call('energy.setup.check', input),
    enabled: app !== null && connected && open && inSight,
    retry: retryReadOnce,
    staleTime: 0,
    refetchInterval: CHECK_MS,
    placeholderData: keepPreviousData,
  });
  const say = useMutation({
    mutationFn: ({
      need,
      is,
    }: {
      need: EnergyUnit['readings'][number]['need'];
      is: 'right' | 'other_way';
    }) => {
      const known = qc.getQueryData<EnergySetup>(SETUP_KEY);
      if (!app || !known) throw new HomeBoxV2Error({ code: 'unreachable', since: new Date().toISOString() });
      return app.call('energy.setup.check', { ...input, says: { revision: known.revision, need, is } });
    },
    onMutate: () => qc.cancelQueries({ queryKey: key }),
    onSuccess: (answer) => qc.setQueryData(key, answer),
    onSettled: () => void qc.invalidateQueries(readsOf('energy.setup')),
  });
  // A reading Home found right by itself changes what is missing elsewhere on the page.
  const answered = read.data;
  const settled = answered?.readings.map((r) => r.check).join();
  const listed = unit.readings.map((r) => r.check).join();
  useEffect(() => {
    if (settled !== undefined && settled !== listed) void qc.invalidateQueries(readsOf('energy.setup'));
  }, [settled, listed, qc]);
  const w = homeEnergySetupWords(o.locale);
  const refused = say.error ? homeAppError(say.error) : null;
  return {
    rows: energyCheckRows(answered?.readings ?? unit.readings, owner && !state.busy, o.locale),
    balance: open && answered ? energyBalanceText(answered.balance, o.locale) : null,
    saying: say.isPending ? (say.variables?.need ?? null) : null,
    say: (need: EnergyUnit['readings'][number]['need'], is: 'right' | 'other_way') => {
      if (!say.isPending) say.mutate({ need, is });
    },
    error: say.error
      ? refused?.code === 'expired'
        ? w.changedElsewhere
        : homeAppErrorText(say.error, { locale: o.locale })
      : read.error && !answered
        ? homeAppErrorText(read.error, { locale: o.locale })
        : null,
  };
}

/**
 * Letting one device show that it listens: for the owner, at home, and only a device Home may really steer. Looking
 * never starts anything; `start` does.
 */
export function useEnergyTest(place: HomeEnergySetupPlace, unit: EnergyUnit, open: boolean) {
  const { app, connected, inSight, o, role, route } = place;
  const qc = useQueryClient();
  const tries = energyUnitTries(unit) && role === 'owner';
  const home = route !== null && energyTestRouteAllowed(route);
  const input = { unit: unit.id };
  const key = homeAppQueryKey('energy.setup.test', input);
  const read = useQuery({
    queryKey: key,
    queryFn: () => (app as HomeAppApi).call('energy.setup.test', input),
    enabled: app !== null && connected && open && inSight && tries && home,
    retry: false,
    staleTime: 0,
    refetchInterval: (q) => (q.state.data?.state === 'running' ? TEST_MS : false),
  });
  const start = useMutation({
    mutationFn: () => {
      if (!app) throw new HomeBoxV2Error({ code: 'unreachable', since: new Date().toISOString() });
      return app.call('energy.setup.test', { ...input, start: true });
    },
    onMutate: () => qc.cancelQueries({ queryKey: key }),
    onSuccess: (answer) => qc.setQueryData(key, answer),
  });
  const test = read.data ?? null;
  const over = test?.state === 'works' || test?.state === 'failed';
  useEffect(() => {
    if (over) void qc.invalidateQueries(readsOf('energy.setup'));
  }, [over, qc]);
  const w = homeEnergySetupWords(o.locale).check;
  const view = energyTestView(unit, test, o.locale);
  return {
    /** Nothing to try: it is only read, or Home only gives advice about it. */
    shown: tries,
    ...view,
    /** Why it can't be tried from here. */
    away: tries && !home ? w.testWhy.not_at_home : null,
    may: tries && home && connected && !start.isPending && test?.state !== 'running',
    start: () => start.mutate(),
    error: start.error ? homeAppErrorText(start.error, { locale: o.locale }) : null,
  };
}

/** Under “Home doesn't steer this charger”: the owner's way to let it, or that this is only advice for now. */
export function useEnergyChargerOffer(
  place: HomeEnergySetupPlace,
  charger: { device: string; blocked: string | null } | null,
) {
  const asks =
    charger !== null && ['no_manager', 'manager_off', 'not_linked'].includes(charger.blocked ?? '');
  const setup = useSetupRead(place, asks && place.role === 'owner').data ?? null;
  return charger && place.role === 'owner' ? energyChargerOffer(setup, charger) : null;
}
