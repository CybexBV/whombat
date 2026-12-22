/**
 * Climate, water and charging on the web (Home API 2.33, `docs/contracts/home-workflows.md`): each family's state, what
 * needs attention with the repair the person makes (or who makes it), its parts row by row, the controls the person may
 * use, and for the owner on the home network or the box's own Link the typed setup with its dry run, the controls given
 * to members and charging's payment requests. Everything runs on simulated equipment: the page says so at the top and
 * on every record, and no control or setup reaches real equipment or moves money. Everything words and decides comes
 * from `@whombat/client/home-box-app` (`workflows.ts`).
 *
 * From 2.57 climate and from 2.58 water start with what a household looks for (`HomeWorkflowsReady.tsx`: the rooms and
 * the floor, or stopping the water, the next watering and the garden), then the checks on the equipment and what stands
 * before real use (`HomeWorkflowChecks.tsx`), with everything technical in the details. Below them the page is as it was.
 */
import { useQuery } from '@tanstack/react-query';
import { Link, useSearch } from '@tanstack/react-router';
import type { HomeViewOptions } from '@whombat/client/home-box';
import {
  fillWords,
  HOME_WORKFLOW_NO_NAMES,
  type HomeApiVersion,
  type HomeAppApi,
  type HomeRole,
  type HomeRoute,
  type HomeWorkflowControlView,
  type HomeWorkflowGapView,
  type HomeWorkflowGlyph,
  type HomeWorkflowHeld,
  type HomeWorkflowNames,
  type HomeWorkflowRowView,
  type HomeWorkflowSetupItem,
  type HomeWorkflowsAccess,
  type HomeWorkflowsWords,
  type HomeWorkflowTone,
  homeAppErrorText,
  homeClimateChangeoverInput,
  homeClimateCircuits,
  homeClimateCompare,
  homeClimateOwners,
  homeClimateRooms,
  homeWaterGarden,
  homeWaterPlan,
  homeWorkflowCardLine,
  homeWorkflowControlInput,
  homeWorkflowControlView,
  homeWorkflowFamilyControls,
  homeWorkflowFormMinor,
  homeWorkflowGapView,
  homeWorkflowHeld,
  homeWorkflowHeldLine,
  homeWorkflowItemKey,
  homeWorkflowItemsOf,
  homeWorkflowNamesOf,
  homeWorkflowPartRows,
  homeWorkflowReady,
  homeWorkflowReadyWords,
  homeWorkflowRequest,
  homeWorkflowRowControls,
  homeWorkflowStateText,
  homeWorkflowSummaryView,
  homeWorkflowsWords,
  WORKFLOW_KINDS,
  type WorkflowItemRef,
  type WorkflowKind,
  type WorkflowReadyKind,
  type WorkflowsOutput,
  type WorkflowsSummary,
} from '@whombat/client/home-box-app';
import {
  type HomeWorkflowControlState,
  homeAppQueryKey,
  useHomeWorkflowCardPages,
  useHomeWorkflowControl,
  useHomeWorkflowSetup,
  useHomeWorkflowsOverview,
  useHomeWorkflowsPart,
  useHomeWorkflowsSummary,
} from '@whombat/client/home-box-app/react';
import {
  ChevronLeft,
  CircleAlert,
  CircleCheck,
  CircleDot,
  CirclePause,
  Cloud,
  Droplet,
  Droplets,
  Euro,
  Fan,
  Flame,
  Gauge,
  Hand,
  History,
  type LucideIcon,
  Plug,
  PlugZap,
  RefreshCw,
  Send,
  ShieldCheck,
  Thermometer,
  WifiOff,
  Zap,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchUpdate } from '../../app/routing/navigation';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { useHomeBoxHere } from '../homeBoxApp/context';
import { WorkflowChecks, WorkflowLive } from './HomeWorkflowChecks';
import f from './HomeWorkflows.module.css';
import { HomeWorkflowGrants, HomeWorkflowPayments } from './HomeWorkflowsOwner';
import {
  ClimateCircuits,
  ClimateCompare,
  ClimateOwners,
  ClimateRooms,
  WaterGarden,
  WaterPlan,
  WaterStop,
} from './HomeWorkflowsReady';
import { HomeWorkflowsSetup } from './HomeWorkflowsSetup';
import s from './Household.module.css';
import {
  Announcer,
  Button,
  Card,
  MoreButton,
  Notice,
  Row,
  Sheet,
  Tag,
  toneClass,
  useAnnouncer,
  useHouseholdOptions,
} from './householdParts';

/** Who asks, how and in which session: what the workflows page needs of the open Home box. */
export interface HomeWorkflowsPlace {
  app: HomeAppApi | null;
  box: string;
  version: Pick<HomeApiVersion, 'major' | 'minor'> | null;
  role: HomeRole | null;
  route: HomeRoute | null;
  connected: boolean;
  /** The open session's person, role and route; null while none is open. */
  session: string | null;
  /** The Home box's pages' address. */
  base: string;
}

/** The open Home box as the workflows page reads it; null on a Whombat's own Home. */
export function useHomeWorkflowsPlace(): HomeWorkflowsPlace | null {
  const here = useHomeBoxHere();
  const state = here?.state;
  const open = state?.phase === 'open' ? state : null;
  const session = open ? `${open.you.person}|${open.you.role}|${open.route}` : null;
  return useMemo(
    () =>
      here
        ? {
            app: here.app,
            box: here.box,
            version: open?.api ?? here.version,
            role: here.role,
            route: open?.route ?? null,
            connected: open !== null,
            session,
            base: here.base,
          }
        : null,
    [here, open, session],
  );
}

/* Pictures and tones ----------------------------------------------------------------------------------------- */

export const WORKFLOW_GLYPHS: Record<HomeWorkflowGlyph, LucideIcon> = {
  gauge: Gauge,
  shield: ShieldCheck,
  pause: CirclePause,
  hand: Hand,
  send: Send,
  thermometer: Thermometer,
  valve: CircleDot,
  flame: Flame,
  pump: Droplet,
  fan: Fan,
  droplets: Droplets,
  alert: CircleAlert,
  history: History,
  plug: Plug,
  zap: Zap,
  cloud: Cloud,
  euro: Euro,
};

export const FAMILY_GLYPHS: Record<WorkflowKind, LucideIcon> = {
  climate: Thermometer,
  water: Droplets,
  charging: PlugZap,
};

/** The household's tones: calm has none, good is sage, anything needing a look is amber. */
export function workflowTone(tone: HomeWorkflowTone): 'amber' | 'sage' | undefined {
  return tone === 'good' ? 'sage' : tone === 'warn' || tone === 'alert' ? 'amber' : undefined;
}

const PARTS: Readonly<Record<WorkflowKind, readonly Exclude<WorkflowsOutput['part'], 'summary'>[]>> = {
  climate: ['zones', 'equipment', 'inputs', 'interlocks', 'holds', 'rehearsal'],
  water: ['queue', 'runs', 'faults', 'inputs', 'interlocks', 'holds', 'history', 'rehearsal'],
  charging: ['chargers', 'supplies', 'inputs', 'interlocks', 'holds', 'rehearsal'],
};
const OPEN_FIRST: Readonly<Record<WorkflowKind, readonly string[]>> = {
  climate: ['zones', 'equipment'],
  water: ['queue', 'runs', 'faults'],
  charging: ['chargers', 'supplies'],
};

function isKind(kind: unknown): kind is WorkflowKind {
  return typeof kind === 'string' && (WORKFLOW_KINDS as readonly string[]).includes(kind);
}

/* The page ------------------------------------------------------------------------------------------------------- */

/** The page at `/homebox/<key>/workflows`, one family at a time (`?kind=`). */
export function HomeWorkflowsPage() {
  const place = useHomeWorkflowsPlace();
  const o = useHouseholdOptions();
  const search = useSearch({ strict: false }) as { kind?: unknown };
  const update = useSearchUpdate();
  if (!place) return null;
  const kind = isKind(search.kind) ? search.kind : 'climate';
  return (
    <div className={f.scroll}>
      <HomeWorkflows
        key={place.box}
        place={place}
        o={o}
        kind={kind}
        onKind={(next) => void update((prev) => ({ ...prev, kind: next }), { replace: true })}
      />
    </div>
  );
}

/**
 * Names the person can read: people by their names, the saved names the summary lists for everyone, and the owner's own
 * names while their draft is open.
 */
function useNames(
  place: HomeWorkflowsPlace,
  items: Readonly<Record<string, readonly HomeWorkflowSetupItem[]>>,
  held: HomeWorkflowHeld | null,
  pages: readonly WorkflowsOutput[],
) {
  const people = useQuery({
    queryKey: homeAppQueryKey('people'),
    queryFn: () => (place.app as HomeAppApi).call('people', {}),
    enabled: place.app !== null && place.connected,
    retry: false,
    staleTime: 5 * 60_000,
  });
  return useMemo(
    () => ({
      names: homeWorkflowNamesOf({
        setup: Object.values(items).flat(),
        people: people.data ?? null,
        held,
        pages,
      }),
      people: people.data ?? null,
    }),
    [items, people.data, held, pages],
  );
}

export function HomeWorkflows({
  place,
  o,
  kind,
  onKind,
}: {
  place: HomeWorkflowsPlace;
  o: HomeViewOptions;
  kind: WorkflowKind;
  onKind: (kind: WorkflowKind) => void;
}) {
  const w = useMemo(() => homeWorkflowsWords(o.locale), [o.locale]);
  const opts = { version: place.version, role: place.role, route: place.route, connected: place.connected };
  const overview = useHomeWorkflowsOverview(place.app, opts);
  const sum = useHomeWorkflowsSummary(place.app, kind, opts);
  const access = sum.access;
  const setup = useHomeWorkflowSetup(place.app, {
    box: place.box,
    kind,
    enabled: access.view === 'shown' && access.setup,
    minor: homeWorkflowFormMinor(place.version),
  });
  // The family's configured items and what the person holds of each now; a member's item controls come only from it.
  const held = useMemo(
    () => (sum.summary?.kind === kind ? homeWorkflowHeld(sum.summary, sum.now) : null),
    [sum.summary, sum.now, kind],
  );
  const minor = homeWorkflowFormMinor(place.version);
  const ready: WorkflowReadyKind | null =
    access.view === 'shown' && kind !== 'charging' && homeWorkflowReady(kind, { minor }) ? kind : null;
  // What the page starts with from 2.57 and 2.58; its rows also carry the names everyone may read.
  const comfort = useHomeWorkflowsPart(place.app, 'climate', 'comfort', {
    ...opts,
    enabled: ready === 'climate',
  });
  const circuits = useHomeWorkflowsPart(place.app, 'climate', 'circuits', {
    ...opts,
    enabled: ready === 'climate',
  });
  const owners = useHomeWorkflowsPart(place.app, 'climate', 'owners', {
    ...opts,
    enabled: ready === 'climate',
  });
  const garden = useHomeWorkflowsPart(place.app, 'water', 'garden', { ...opts, enabled: ready === 'water' });
  const plan = useHomeWorkflowsPart(place.app, 'water', 'plan', { ...opts, enabled: ready === 'water' });
  const named = useMemo(
    () =>
      [comfort.pages, circuits.pages, owners.pages, garden.pages, plan.pages]
        .flatMap((p) => p ?? [])
        .filter((p) => p.kind === kind),
    [comfort.pages, circuits.pages, owners.pages, garden.pages, plan.pages, kind],
  );
  const { names, people } = useNames(place, setup.items, held, named);
  const control = useHomeWorkflowControl(place.app, {
    box: place.box,
    session: place.session,
    revision: sum.summary?.revision ?? null,
  });
  // Stopping the water never waits for another control that is still under way.
  const stopControl = useHomeWorkflowControl(place.app, { box: place.box, session: place.session });
  const { said, say } = useAnnouncer();
  const titleRef = useRef<HTMLHeadingElement>(null);
  const setupRef = useRef<HTMLHeadingElement>(null);
  const [openParts, setOpenParts] = useState<ReadonlySet<string>>(() => new Set(OPEN_FIRST[kind]));
  const [setupOpen, setSetupOpen] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [pages, setPages] = useState<Readonly<Record<string, readonly WorkflowsOutput[]>>>({});
  const [asking, setAsking] = useState<{ view: HomeWorkflowControlView; revision: number } | null>(null);
  const partRefs = useRef<Record<string, HTMLHeadingElement | null>>({});

  // Another family: its own parts open and no sheet of the last one's. Pages stay: each says its family, and only
  // the shown family's count (a family visited before hands its pages back from the cache as it mounts).
  const kindRef = useRef(kind);
  useEffect(() => {
    if (kindRef.current === kind) return;
    kindRef.current = kind;
    setOpenParts(new Set(OPEN_FIRST[kind]));
    setAsking(null);
  }, [kind]);

  // Water lists its zones in no part of its own: the inputs part names them, so it is read while water shows. From 2.57
  // it also says what each sensor of climate is, for the checks.
  const kindInputs = useHomeWorkflowsPart(place.app, kind === 'climate' ? 'climate' : 'water', 'inputs', {
    ...opts,
    enabled: access.view === 'shown' && (kind === 'water' || ready === 'climate'),
  });
  const summary = sum.summary;
  const items = useMemo(() => {
    const all: WorkflowsOutput[] = [...Object.values(pages).flat(), ...(kindInputs.pages ?? [])];
    if (summary) all.push(summary);
    const found = homeWorkflowItemsOf(all.filter((p) => p.kind === kind));
    for (const it of held?.items ?? []) found.set(homeWorkflowItemKey(it.ref), it.ref);
    for (const list of Object.values(setup.items))
      for (const it of list) {
        const id = (it.item as { id?: unknown }).id;
        const section = it.section;
        const item =
          section === 'zone' || section === 'supply' || section === 'charger' || section === 'equipment'
            ? section
            : null;
        if (item && typeof id === 'string') found.set(`${item}:${id}`, { item, id } as WorkflowItemRef);
      }
    return found;
  }, [pages, kindInputs.pages, summary, setup.items, kind, held]);
  const onPages = useCallback((part: string, got: readonly WorkflowsOutput[] | null) => {
    setPages((prev) => (got && prev[part] !== got ? { ...prev, [part]: got } : prev));
  }, []);

  const view = useMemo(
    () => (summary ? homeWorkflowSummaryView(summary, access, names, sum.now, o) : null),
    [summary, access, names, sum.now, o],
  );
  const state = summary?.setup ?? null;
  const family = useMemo(
    () =>
      homeWorkflowFamilyControls(access, state, items, names, o, {
        held,
        pages: Object.values(pages)
          .flat()
          .filter((p) => p.kind === kind),
      }),
    [access, state, items, names, o, held, pages, kind],
  );

  const openPart = (part: string) => {
    setDetailsOpen(true);
    setOpenParts((prev) => new Set(prev).add(part));
    requestAnimationFrame(() => partRefs.current[part]?.focus());
  };
  const openSetup = () => {
    setSetupOpen(true);
    requestAnimationFrame(() => setupRef.current?.focus());
  };
  const onGap = (gap: HomeWorkflowGapView) => {
    const a = gap.action;
    if (!a) return;
    if (a.kind === 'setup') openSetup();
    else if (a.kind === 'review') {
      openSetup();
      void setup.review(summary?.digest ?? null);
    } else if (a.kind === 'part') openPart(a.part);
    else {
      // Handing a charger back is a control like any other: offered only where the person may use it.
      const resume = homeWorkflowControlView(
        { action: 'charging.resume', charger: a.charger },
        access,
        state,
        names,
        o,
      );
      if (resume) ask(resume, summary?.revision ?? 0);
    }
  };
  const ask = (view: HomeWorkflowControlView, revision: number) => {
    if (view.stop) {
      // Stopping all watering is safe from anywhere and takes no review: it goes at once.
      void send(view, revision, null);
      return;
    }
    setAsking({ view, revision });
  };
  const labels = useRef(new Map<string, string>());
  const send = async (view: HomeWorkflowControlView, revision: number, length: number | null) => {
    const input = homeWorkflowControlInput(view.offer, { length }, revision, homeWorkflowRequest());
    if (!input) return;
    labels.current.set(view.key, view.label);
    const next = await control.send(view.key, input);
    setAsking(null);
    say(controlText(next, w, labels.current, o) ?? '');
  };

  const sendNow = async (label: string, input: Parameters<typeof control.send>[1]): Promise<boolean> => {
    const key = `${input.action}|${label}`;
    labels.current.set(key, label);
    const next = await control.send(key, input);
    say(controlText(next, w, labels.current, o) ?? '');
    // A lost answer says so on the page, where it can be asked again.
    return next.status === 'done' || next.status === 'lost';
  };
  const stopAll = async () => {
    const input = homeWorkflowControlInput({ action: 'water.stop_all' }, {}, 0, homeWorkflowRequest());
    if (!input) return;
    labels.current.set('stop', w.control.action.stopAll);
    say(controlText(await stopControl.send('stop', input), w, labels.current, o) ?? '');
  };

  const shown = access.view === 'shown';
  const r = useMemo(() => homeWorkflowReadyWords(o.locale), [o.locale]);
  const simulated = summary?.live.effects !== 'real';
  const running = state === 'on';
  const roles = useMemo(() => {
    const out = new Map<string, string>();
    for (const p of [...Object.values(pages).flat(), ...(kindInputs.pages ?? [])])
      if (p.part === 'inputs' && p.kind === kind)
        for (const i of p.inputs) if (i.valueId) out.set(i.valueId, i.role);
    return out;
  }, [pages, kindInputs.pages, kind]);
  const gapsCard = view ? (
    <GapsCard
      w={w}
      place={place}
      kind={kind}
      access={access}
      names={names}
      // From 2.57 and 2.58 what the release waits for has a card of its own, and is nobody's to do here.
      gaps={ready ? view.gaps.filter((g) => g.gap !== 'live_blocked') : view.gaps}
      more={view.gapsMore}
      onGap={onGap}
      onAll={() => openPart('gaps')}
    />
  ) : null;
  const parts = (list: readonly Exclude<WorkflowsOutput['part'], 'summary'>[]) =>
    list.map((part) => (
      <PartCard
        key={`${kind}:${part}`}
        w={w}
        place={place}
        kind={kind}
        part={part}
        opts={opts}
        access={access}
        state={state}
        names={names}
        o={o}
        // What it does in the rehearsal reads like the real thing here, so the card says it isn't.
        stamp={
          ready && simulated && (part === 'zones' || part === 'equipment') ? w.rehearsal.simulated : null
        }
        open={openParts.has(part)}
        titleRef={(el) => {
          partRefs.current[part] = el;
        }}
        onToggle={() => setOpenParts((prev) => toggle(prev, part))}
        onPages={onPages}
        held={held}
        control={control}
        onAsk={ask}
        onGap={onGap}
      />
    ));
  const shared = { w, r, place, access, names, say, o };
  return (
    <div className={cx(s.root, f.page)} data-workflows={kind}>
      <div className={f.breadcrumb}>
        <Link to={place.base as never} className={cx(s.bare, f.back)} data-workflows-back="">
          <Icon icon={ChevronLeft} size={16} />
          {w.back}
        </Link>
        <span className={cx(s.stamp, f.rehearsalStamp)} data-workflows-rehearsal="">
          <Icon icon={ShieldCheck} size={16} />
          {simulated ? w.rehearsal.tag : r.banner.realTag}
        </span>
      </div>
      <header className={s.head}>
        <h1 ref={titleRef} tabIndex={-1} className={s.title}>
          {w.title}
        </h1>
      </header>
      <p className={f.lead}>{w.lead}</p>
      <Notice icon={ShieldCheck} data="rehearsal">
        <strong className={s.strong}>
          {!ready ? w.rehearsal.banner : simulated ? r.banner[ready] : r.banner.real[ready]}
        </strong>
        {view && !ready ? <span className={s.small}>{view.live}</span> : null}
      </Notice>
      {access.view === 'older' ? (
        <Notice icon={CircleAlert} data="older">
          {w.older}
        </Notice>
      ) : null}
      {shown ? (
        <>
          <fieldset className={f.families} aria-label={w.familyPicker}>
            {WORKFLOW_KINDS.map((k) => {
              const fam = overview.families.find((x) => x.kind === k);
              return (
                <button
                  key={k}
                  type="button"
                  className={f.family}
                  aria-pressed={k === kind}
                  onClick={() => onKind(k)}
                  data-workflows-family={k}
                >
                  <Icon icon={FAMILY_GLYPHS[k]} size={20} />
                  <span className={f.familyWords}>
                    <span>{w.families[k]}</span>
                    <span className={f.familyState}>
                      {fam?.summary ? homeWorkflowStateText(fam.summary, o) : fam?.loading ? w.loading : '—'}
                    </span>
                  </span>
                </button>
              );
            })}
          </fieldset>
          {!place.connected ? (
            <Notice icon={WifiOff} data="offline">
              {w.offline}
            </Notice>
          ) : access.view === 'shown' && !access.local && access.role !== 'member' ? (
            <Notice icon={CircleAlert} data="route">
              {w.route}
            </Notice>
          ) : null}
          {ready === 'water' ? (
            <WaterStop
              w={w}
              r={r}
              connected={place.connected}
              sending={stopControl.sending}
              onStop={() => void stopAll()}
            >
              <ControlOutcome w={w} control={stopControl} labels={labels.current} o={o} />
            </WaterStop>
          ) : null}
          {ready && view ? null : <SummaryCard w={w} kind={kind} view={view} read={sum} o={o} />}
          {view && ready ? (
            <>
              <ControlOutcome w={w} control={control} labels={labels.current} o={o} />
              {running ? null : gapsCard}
              {ready === 'climate' ? (
                <>
                  <ClimateRooms
                    w={w}
                    r={r}
                    read={comfort}
                    rooms={homeClimateRooms(comfort.pages, access, names, simulated, comfort.now, o)}
                    simulated={simulated}
                    on={running}
                    base={place.base}
                    sending={control.sending}
                    onSend={sendNow}
                    o={o}
                  />
                  <ClimateCircuits
                    w={w}
                    r={r}
                    read={circuits}
                    circuits={homeClimateCircuits(circuits.pages, access, names, circuits.now, o)}
                    on={running}
                    sending={control.sending}
                    onChoose={async (circuit, want, label) => {
                      const input = homeClimateChangeoverInput(
                        circuit.key,
                        want,
                        circuits.pages?.[0]?.revision ?? 0,
                        homeWorkflowRequest(),
                      );
                      return input ? sendNow(label, input) : false;
                    }}
                    o={o}
                  />
                </>
              ) : (
                <>
                  <WaterPlan
                    w={w}
                    r={r}
                    read={plan}
                    plan={homeWaterPlan(plan.pages, simulated, plan.now, o)}
                    o={o}
                  />
                  <WaterGarden
                    w={w}
                    r={r}
                    read={garden}
                    garden={homeWaterGarden(garden.pages, garden.now, o)}
                    simulated={simulated}
                    controls={
                      new Map(
                        family.zones.map((z) => [
                          z.ref.id ?? '',
                          { views: z.controls, held: homeWorkflowHeldLine(held, z.ref, o) },
                        ]),
                      )
                    }
                    drawControls={(views) => (
                      <ControlButtons
                        w={w}
                        views={views}
                        control={control}
                        revision={summary?.revision ?? 0}
                        onAsk={ask}
                      />
                    )}
                    o={o}
                  />
                </>
              )}
              {running ? gapsCard : null}
              <WorkflowChecks key={`checks:${ready}`} {...shared} kind={ready} roles={roles} />
              <WorkflowLive key={`live:${ready}`} {...shared} kind={ready} />
              <section className={f.cardGap} data-workflows-details="">
                <div className={cx(s.cardHead, s.cardHeadExtra)}>
                  <h2 className={s.cardTitle}>{r.details}</h2>
                  <MoreButton onClick={() => setDetailsOpen(!detailsOpen)}>
                    {detailsOpen ? w.hide : r.detailsOpen}
                  </MoreButton>
                </div>
                <p className={f.note}>{r.detailsLead}</p>
              </section>
              {detailsOpen ? (
                <>
                  <SummaryCard w={w} kind={kind} view={view} read={sum} o={o} />
                  <ControlsCard
                    w={w}
                    kind={kind}
                    access={access}
                    state={state}
                    // Stopping the water and each place's own controls are at the top of the page.
                    family={{ family: family.family.filter((v) => !v.stop), zones: [] }}
                    revision={summary?.revision ?? 0}
                    control={control}
                    labels={labels.current}
                    onAsk={ask}
                    onSay={say}
                    outcome={false}
                    simulated={simulated}
                    o={o}
                  />
                  {ready === 'climate' ? (
                    <>
                      <ClimateOwners
                        w={w}
                        r={r}
                        read={owners}
                        owners={homeClimateOwners(owners.pages, simulated, o)}
                        rules={
                          access.view === 'shown' && access.role === 'owner' ? `${place.base}/rules` : null
                        }
                        o={o}
                      />
                      <ComparePart w={w} r={r} place={place} opts={opts} names={names} pages={pages} o={o} />
                    </>
                  ) : null}
                  {openParts.has('gaps') ? parts(['gaps']) : null}
                  {parts(PARTS[kind])}
                </>
              ) : null}
            </>
          ) : null}
          {view && !ready ? (
            <>
              {gapsCard}
              <ControlsCard
                w={w}
                kind={kind}
                access={access}
                state={state}
                family={family}
                revision={summary?.revision ?? 0}
                control={control}
                labels={labels.current}
                onAsk={ask}
                onSay={say}
                o={o}
              />
              {openParts.has('gaps') ? parts(['gaps']) : null}
              {parts(PARTS[kind])}
            </>
          ) : null}
          {view ? (
            access.view === 'shown' && access.role === 'owner' ? (
              <>
                <HomeWorkflowsSetup
                  w={w}
                  place={place}
                  kind={kind}
                  access={access}
                  summary={summary}
                  setup={setup}
                  names={names}
                  o={o}
                  open={setupOpen}
                  onOpen={setSetupOpen}
                  titleRef={setupRef}
                  say={say}
                />
                <HomeWorkflowGrants
                  w={w}
                  place={place}
                  kind={kind}
                  access={access}
                  names={names}
                  people={people}
                  items={items}
                  o={o}
                  say={say}
                />
                {kind === 'charging' ? (
                  <HomeWorkflowPayments w={w} place={place} access={access} names={names} o={o} say={say} />
                ) : null}
              </>
            ) : null
          ) : null}
        </>
      ) : null}
      <ControlSheet
        w={w}
        simulated={simulated}
        asking={asking}
        sending={control.state.status === 'sending'}
        onCancel={() => setAsking(null)}
        onSend={(length) => (asking ? void send(asking.view, asking.revision, length) : undefined)}
      />
      <Announcer said={said} />
    </div>
  );
}

function toggle(set: ReadonlySet<string>, key: string): ReadonlySet<string> {
  const next = new Set(set);
  if (next.has(key)) next.delete(key);
  else next.add(key);
  return next;
}

/* The summary ----------------------------------------------------------------------------------------------- */

function SummaryCard({
  w,
  kind,
  view,
  read,
  o,
}: {
  w: HomeWorkflowsWords;
  kind: WorkflowKind;
  view: ReturnType<typeof homeWorkflowSummaryView> | null;
  read: ReturnType<typeof useHomeWorkflowsSummary>;
  o: HomeViewOptions;
}) {
  return (
    <Card
      title={w.families[kind]}
      extra={view ? <Tag tone={workflowTone(view.tone)}>{view.stateLabel}</Tag> : null}
      className={f.cardGap}
      data="workflows-summary"
    >
      <p>{w.familyLead[kind]}</p>
      {read.unreadable ? (
        <Notice
          icon={CircleAlert}
          role="alert"
          data="unreadable"
          action={<Button onClick={read.readAgain}>{w.readAgain}</Button>}
        >
          {w.unreadable}
        </Notice>
      ) : read.error ? (
        <Notice
          icon={WifiOff}
          role="alert"
          data="error"
          action={<Button onClick={read.readAgain}>{w.readAgain}</Button>}
        >
          {homeAppErrorText(read.error, o)}
        </Notice>
      ) : read.loading ? (
        <Notice icon={RefreshCw} role="status" data="loading">
          {w.loading}
        </Notice>
      ) : null}
      {view ? (
        <>
          <p className={f.line}>
            <strong className={s.strong}>{view.stateLine}</strong>
            <span className={s.small}>{view.step}</span>
          </p>
          {view.counts.length ? (
            <ul className={f.facts}>
              {view.counts.map((c) => (
                <li key={c}>
                  <Tag>{c}</Tag>
                </li>
              ))}
            </ul>
          ) : null}
          {view.feeds.map((feed) => (
            <Row
              key={feed.feed}
              icon={Cloud}
              tone={workflowTone(feed.tone)}
              title={feed.title}
              detail={feed.detail}
              data={`feed:${feed.feed}`}
            />
          ))}
        </>
      ) : null}
    </Card>
  );
}

/* Gaps ----------------------------------------------------------------------------------------------------------- */

function GapRow({
  w,
  gap,
  onGap,
}: {
  w: HomeWorkflowsWords;
  gap: HomeWorkflowGapView;
  onGap: (gap: HomeWorkflowGapView) => void;
}) {
  const detail = [gap.repair, gap.by, gap.away, gap.path].filter(Boolean).join(' · ');
  return (
    <div className={f.item} data-workflows-gap={gap.gap}>
      <Row
        icon={gap.gap === 'live_blocked' ? ShieldCheck : CircleAlert}
        tone={workflowTone(gap.tone)}
        title={gap.title}
        detail={detail}
      />
      {gap.action ? (
        <div className={f.controls}>
          <Button onClick={() => onGap(gap)} label={`${gap.action.label} · ${gap.title}`}>
            {gap.action.label}
          </Button>
        </div>
      ) : null}
      {gap.gap === 'live_blocked' ? <span className={s.sr}>{w.rehearsal.tag}</span> : null}
    </div>
  );
}

function GapsCard({
  w,
  gaps,
  more,
  onGap,
  onAll,
}: {
  w: HomeWorkflowsWords;
  place: HomeWorkflowsPlace;
  kind: WorkflowKind;
  access: HomeWorkflowsAccess;
  names: HomeWorkflowNames;
  gaps: readonly HomeWorkflowGapView[];
  more: number;
  onGap: (gap: HomeWorkflowGapView) => void;
  onAll: () => void;
}) {
  return (
    <Card
      title={w.gaps.title}
      extra={more > 0 ? <MoreButton onClick={onAll}>{w.gaps.all}</MoreButton> : null}
      className={f.cardGap}
      data="workflows-gaps"
    >
      {gaps.length ? (
        gaps.map((g) => <GapRow key={g.key} w={w} gap={g} onGap={onGap} />)
      ) : (
        <p className={s.quiet}>{w.gaps.none}</p>
      )}
    </Card>
  );
}

/* Controls ---------------------------------------------------------------------------------------------------- */

/** What the last control came to, in words; null while nothing was sent. */
function controlText(
  state: HomeWorkflowControlState,
  w: HomeWorkflowsWords,
  labels: ReadonlyMap<string, string>,
  o: HomeViewOptions,
): string | null {
  switch (state.status) {
    case 'done':
      return state.again
        ? w.control.again
        : fillWords(w.control.done, { action: labels.get(state.key) ?? w.control.title });
    case 'refused':
      return w.control.refused[state.why];
    case 'lost':
      return w.control.lost;
    case 'failed':
      return homeAppErrorText(state.error, o);
    default:
      return null;
  }
}

/** What the last control came to, until it is put away; a lost one can be asked again, by the person only. */
function ControlOutcome({
  w,
  control,
  labels,
  o,
}: {
  w: HomeWorkflowsWords;
  control: ReturnType<typeof useHomeWorkflowControl>;
  labels: ReadonlyMap<string, string>;
  o: HomeViewOptions;
}) {
  const outcome = controlText(control.state, w, labels, o);
  if (!outcome) return null;
  return (
    <Notice
      icon={control.state.status === 'done' ? CircleCheck : CircleAlert}
      role={control.state.status === 'done' ? 'status' : 'alert'}
      data={`control-${control.state.status}`}
      action={
        control.state.status === 'lost' ? (
          <span className={s.actions}>
            <Button onClick={() => void control.askAgain()} disabled={control.sending}>
              {w.control.askAgain}
            </Button>
            <Button onClick={control.check}>{w.control.check}</Button>
          </span>
        ) : (
          // A control that was carried out can't be called off: its notice is only put away.
          <Button onClick={control.dismiss}>
            {control.state.status === 'done' ? w.hide : w.control.cancel}
          </Button>
        )
      }
    >
      {outcome}
    </Notice>
  );
}

/** How the rehearsal compares with what happened, read only while the details show. */
function ComparePart({
  w,
  r,
  place,
  opts,
  names,
  pages,
  o,
}: {
  w: HomeWorkflowsWords;
  r: ReturnType<typeof homeWorkflowReadyWords>;
  place: HomeWorkflowsPlace;
  opts: Parameters<typeof useHomeWorkflowsPart>[3];
  names: HomeWorkflowNames;
  /** The parts read so far: the equipment's says which is on or off rather than open or closed. */
  pages: Readonly<Record<string, readonly WorkflowsOutput[]>>;
  o: HomeViewOptions;
}) {
  const read = useHomeWorkflowsPart(place.app, 'climate', 'compare', opts);
  const switches = new Set(
    (pages.equipment ?? []).flatMap((p) =>
      p.part === 'equipment' ? p.equipment.filter((e) => e.role !== 'valve').map((e) => e.equipment) : [],
    ),
  );
  return (
    <ClimateCompare
      w={w}
      r={r}
      read={read}
      compare={homeClimateCompare(read.pages, names, read.now, o, switches)}
      o={o}
    />
  );
}

function ControlButtons({
  w,
  views,
  control,
  revision,
  onAsk,
  flush = false,
}: {
  w: HomeWorkflowsWords;
  views: readonly HomeWorkflowControlView[];
  control: ReturnType<typeof useHomeWorkflowControl>;
  revision: number;
  onAsk: (view: HomeWorkflowControlView, revision: number) => void;
  /** The family's own controls, under the card's text rather than under a row's picture. */
  flush?: boolean;
}) {
  if (!views.length) return null;
  return (
    <div className={cx(f.controls, flush && f.flush)}>
      {views.map((v) => {
        const refused = control.noGrant.has(v.key);
        return (
          <Button
            key={v.key}
            primary={v.stop}
            label={refused ? `${v.spoken} · ${w.control.refused.no_grant}` : v.spoken}
            disabled={control.sending || refused}
            onClick={() => onAsk(v, revision)}
          >
            {v.label}
          </Button>
        );
      })}
    </div>
  );
}

function ControlsCard({
  w,
  access,
  state,
  family,
  revision,
  control,
  labels,
  onAsk,
  outcome = true,
  simulated = true,
  o,
}: {
  w: HomeWorkflowsWords;
  kind: WorkflowKind;
  access: HomeWorkflowsAccess;
  state: WorkflowsSummary['setup'] | null;
  family: ReturnType<typeof homeWorkflowFamilyControls>;
  revision: number;
  control: ReturnType<typeof useHomeWorkflowControl>;
  labels: ReadonlyMap<string, string>;
  onAsk: (view: HomeWorkflowControlView, revision: number) => void;
  onSay: (text: string) => void;
  /** Whether what the last control came to shows here, or elsewhere on the page. */
  outcome?: boolean;
  simulated?: boolean;
  o: HomeViewOptions;
}) {
  if (access.view !== 'shown') return null;
  const any = family.family.length > 0 || family.zones.some((z) => z.controls.length > 0);
  const granted = family.zones.some((z) => z.controls.some((c) => c.by === 'grant'));
  return (
    <Card title={w.control.title} className={f.cardGap} data="workflows-controls">
      {simulated ? <p>{w.control.lead}</p> : null}
      {state !== 'on' && state !== 'none' ? <p className={f.note}>{w.control.notOn}</p> : null}
      {outcome ? <ControlOutcome w={w} control={control} labels={labels} o={o} /> : null}
      {family.family.some((c) => c.stop) ? <p className={f.note}>{w.control.stopAllLine}</p> : null}
      <ControlButtons w={w} views={family.family} control={control} revision={revision} onAsk={onAsk} flush />
      {family.zones.length ? <h3 className={f.subhead}>{w.control.zones}</h3> : null}
      {granted ? <p className={f.note}>{w.control.grantedLine}</p> : null}
      {family.zones.map((z) => (
        <div key={homeWorkflowItemKey(z.ref)} className={f.item} data-workflows-zone={z.ref.id ?? ''}>
          <Row icon={Droplets} title={z.label} detail={z.detail || undefined} />
          <ControlButtons w={w} views={z.controls} control={control} revision={revision} onAsk={onAsk} />
        </div>
      ))}
      {!any && state === 'on' ? <p className={s.quiet}>{w.control.none}</p> : null}
      {!any && (state === 'none' || state === null) ? <p className={s.quiet}>{w.control.notOn}</p> : null}
    </Card>
  );
}

function ControlSheet({
  w,
  simulated,
  asking,
  sending,
  onCancel,
  onSend,
}: {
  w: HomeWorkflowsWords;
  simulated: boolean;
  asking: { view: HomeWorkflowControlView; revision: number } | null;
  sending: boolean;
  onCancel: () => void;
  onSend: (length: number | null) => void;
}) {
  const view = asking?.view ?? null;
  const [length, setLength] = useState<number | null>(null);
  useEffect(() => {
    setLength(view?.lengths[0]?.value ?? null);
  }, [view]);
  return (
    <Sheet
      open={view !== null}
      onClose={onCancel}
      title={view?.spoken ?? ''}
      data="workflows-control"
      actions={
        <>
          <Button onClick={onCancel}>{w.control.cancel}</Button>
          <Button
            primary
            disabled={sending || (!!view?.lengths.length && length === null)}
            onClick={() => onSend(length)}
          >
            {sending ? w.control.sending : w.control.send}
          </Button>
        </>
      }
    >
      {view ? (
        <>
          {simulated ? (
            <p>
              <Tag>{w.rehearsal.tag}</Tag>
            </p>
          ) : null}
          {simulated || view.confirm !== w.control.confirm.plain ? (
            <p className={f.line}>{view.confirm}</p>
          ) : null}
          {view.by === 'grant' ? <p className={f.note}>{w.control.grantedLine}</p> : null}
          {view.lengths.length ? (
            <fieldset className={f.fields}>
              <legend className={f.legend}>{w.control.howLong}</legend>
              {view.lengths.map((l) => (
                <label key={l.value} className={f.option}>
                  <input
                    type="radio"
                    name="workflow-length"
                    checked={length === l.value}
                    onChange={() => setLength(l.value)}
                  />
                  <span>{l.label}</span>
                </label>
              ))}
            </fieldset>
          ) : null}
        </>
      ) : null}
    </Sheet>
  );
}

/* Parts ---------------------------------------------------------------------------------------------------------- */

function sourceRows(page: WorkflowsOutput): readonly unknown[] {
  switch (page.part) {
    case 'summary':
      return [];
    case 'rehearsal':
      return page.records;
    default:
      return (page as unknown as Record<string, readonly unknown[]>)[page.part] ?? [];
  }
}

function PartCard({
  w,
  place,
  kind,
  part,
  opts,
  access,
  state,
  names,
  o,
  stamp,
  open,
  titleRef,
  onToggle,
  onPages,
  held,
  control,
  onAsk,
  onGap,
}: {
  w: HomeWorkflowsWords;
  place: HomeWorkflowsPlace;
  kind: WorkflowKind;
  part: Exclude<WorkflowsOutput['part'], 'summary'>;
  opts: Parameters<typeof useHomeWorkflowsPart>[3];
  access: HomeWorkflowsAccess;
  state: WorkflowsSummary['setup'] | null;
  names: HomeWorkflowNames;
  o: HomeViewOptions;
  stamp: string | null;
  open: boolean;
  titleRef: (el: HTMLHeadingElement | null) => void;
  onToggle: () => void;
  onPages: (part: string, pages: readonly WorkflowsOutput[] | null) => void;
  /** What the person holds of the family's items now: a member's row controls come only from it. */
  held: HomeWorkflowHeld | null;
  control: ReturnType<typeof useHomeWorkflowControl>;
  onAsk: (view: HomeWorkflowControlView, revision: number) => void;
  onGap: (gap: HomeWorkflowGapView) => void;
}) {
  const read = useHomeWorkflowsPart(place.app, kind, part, { ...opts, enabled: open });
  useEffect(() => {
    onPages(part, read.pages);
  }, [part, read.pages, onPages]);
  const rows = useMemo(() => {
    const out: { row: HomeWorkflowRowView; source: unknown; revision: number }[] = [];
    for (const page of read.pages ?? []) {
      const views = homeWorkflowPartRows(page, names, read.now, o);
      const sources = sourceRows(page);
      views.forEach((row, i) => {
        out.push({ row, source: sources[i], revision: page.revision });
      });
    }
    return out;
  }, [read.pages, names, read.now, o]);
  const gaps = useMemo(
    () =>
      part === 'gaps'
        ? (read.pages ?? []).flatMap((p) =>
            p.part === 'gaps' ? p.gaps.map((g) => homeWorkflowGapView(g, kind, access, names, o)) : [],
          )
        : [],
    [part, read.pages, kind, access, names, o],
  );
  const title = part === 'gaps' ? w.gaps.title : w.parts[part];
  const empty = part === 'gaps' ? w.gaps.none : w.partEmpty[part];
  const count = part === 'gaps' ? gaps.length : rows.length;
  return (
    <section className={cx(s.card, f.cardGap)} data-household-card={`workflows-${part}`}>
      <div className={cx(s.cardHead, s.cardHeadExtra)}>
        <h2 ref={titleRef} tabIndex={-1} className={s.cardTitle}>
          {title}
          {stamp ? (
            <>
              {' '}
              <Tag>{stamp}</Tag>
            </>
          ) : null}
        </h2>
        <MoreButton onClick={onToggle}>{open ? w.hide : w.show}</MoreButton>
      </div>
      {open ? (
        <>
          {read.unreadable ? (
            <Notice
              icon={CircleAlert}
              role="alert"
              data="unreadable"
              action={<Button onClick={read.readAgain}>{w.readAgain}</Button>}
            >
              {w.unreadable}
            </Notice>
          ) : read.error ? (
            <Notice
              icon={WifiOff}
              role="alert"
              data="error"
              action={<Button onClick={read.readAgain}>{w.readAgain}</Button>}
            >
              {homeAppErrorText(read.error, o)}
            </Notice>
          ) : read.loading ? (
            <p className={s.quiet} role="status">
              {w.loading}
            </p>
          ) : read.pages && count === 0 ? (
            <p className={s.quiet}>{empty}</p>
          ) : null}
          {part === 'gaps'
            ? gaps.map((g) => <GapRow key={g.key} w={w} gap={g} onGap={onGap} />)
            : rows.map(({ row, source, revision }) => {
                const views = homeWorkflowRowControls(row, part, source, access, state, names, o, held);
                // What the person holds of an item shows where the item does, once.
                const mine =
                  part === 'equipment' || part === 'chargers'
                    ? homeWorkflowHeldLine(held, row.item, o)
                    : null;
                return (
                  <div key={row.key} className={f.item} data-workflows-row={row.key}>
                    <Row
                      icon={WORKFLOW_GLYPHS[row.glyph]}
                      tone={workflowTone(row.tone)}
                      title={row.title}
                      detail={
                        <>
                          {mine ? `${row.detail} · ${mine}` : row.detail}
                          {row.tags.length ? (
                            <span className={f.tags}>
                              {row.tags.map((t) => (
                                <Tag key={t.text} tone={workflowTone(t.tone)}>
                                  {t.text}
                                </Tag>
                              ))}
                            </span>
                          ) : null}
                        </>
                      }
                    />
                    <ControlButtons w={w} views={views} control={control} revision={revision} onAsk={onAsk} />
                  </div>
                );
              })}
          {read.hasMore ? (
            <MoreButton onClick={read.more} disabled={read.readingMore}>
              {w.more}
            </MoreButton>
          ) : null}
        </>
      ) : null}
    </section>
  );
}

/* Home's card ------------------------------------------------------------------------------------------------- */

/** Climate, water and charging on the open Home box's Home page, from 2.33. */
export function HomeWorkflowsCardHere({ o }: { o: HomeViewOptions }) {
  const place = useHomeWorkflowsPlace();
  return place ? <HomeWorkflowsCard place={place} o={o} /> : null;
}

export function HomeWorkflowsCard({ place, o }: { place: HomeWorkflowsPlace; o: HomeViewOptions }) {
  const w = useMemo(() => homeWorkflowsWords(o.locale), [o.locale]);
  const overview = useHomeWorkflowsOverview(place.app, {
    version: place.version,
    role: place.role,
    route: place.route,
    connected: place.connected,
  });
  const minor = homeWorkflowFormMinor(place.version);
  const lines = useHomeWorkflowCardPages(
    place.connected ? place.app : null,
    (['climate', 'water'] as const).filter(
      (k) =>
        homeWorkflowReady(k, { minor }) &&
        overview.families.some((fam) => fam.kind === k && fam.summary?.setup === 'on'),
    ),
  );
  if (!overview.shown) return null;
  const real = overview.families.some((fam) => fam.summary?.live.effects === 'real');
  return (
    <Card title={w.title} data="workflows">
      {real ? null : (
        <p>
          <Tag>{w.rehearsal.tag}</Tag>
        </p>
      )}
      {overview.families.map((fam) => {
        const view = fam.summary
          ? homeWorkflowSummaryView(fam.summary, fam.access, HOME_WORKFLOW_NO_NAMES, overview.now, o)
          : null;
        const line = homeWorkflowCardLine(
          lines[fam.kind],
          fam.summary?.live.effects !== 'real',
          overview.now,
          o,
        );
        const detail = view
          ? [
              line ?? view.stateLabel,
              view.needs > 0 ? w.counts.gaps(view.needs, { count: String(view.needs) }) : w.card.calm,
            ].join(' · ')
          : fam.error
            ? w.failed
            : w.loading;
        return (
          <Link
            key={fam.kind}
            to={`${place.base}/workflows` as never}
            search={{ kind: fam.kind } as never}
            className={cx(s.row, s.link)}
            data-household-row={`workflows:${fam.kind}`}
            aria-label={`${fillWords(w.card.open, { family: w.families[fam.kind] })} · ${detail}`}
          >
            <span
              className={cx(
                s.mark,
                view ? toneClass(workflowTone(view.needs > 0 ? 'warn' : view.tone)) : undefined,
              )}
              aria-hidden="true"
            >
              <Icon icon={FAMILY_GLYPHS[fam.kind]} size={20} />
            </span>
            <span className={s.flex}>
              <strong className={s.strong}>{w.families[fam.kind]}</strong>
              <small className={s.small}>{detail}</small>
            </span>
          </Link>
        );
      })}
    </Card>
  );
}
