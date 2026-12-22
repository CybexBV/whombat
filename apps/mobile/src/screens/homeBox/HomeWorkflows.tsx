/**
 * Climate, water and charging on the phone (Home API 2.33, `docs/contracts/home-workflows.md`): one family at a time,
 * its state, what needs attention with the repair the person makes (or who makes it), its parts, the controls the person
 * may use, and for the owner on the home network or the box's own Link the typed setup, the controls given to members
 * and charging's payment requests (`HomeWorkflowsOwner.tsx`). Everything runs on simulated equipment: the page says so
 * at the top and on every record. Everything words and decides comes from `@whombat/client/home-box-app`.
 *
 * From 2.57 climate and from 2.58 water start with what a household looks for (`HomeWorkflowsReady.tsx`), then the
 * checks on the equipment and what stands before real use (`HomeWorkflowChecks.tsx`), with everything technical in the
 * details. Below them the page is as it was.
 */
import { useQuery } from '@tanstack/react-query';
import type { HomeViewOptions } from '@whombat/client/home-box';
import {
  fillWords,
  HOME_WORKFLOW_NO_NAMES,
  type HomeAppApi,
  type HomeWorkflowControlView,
  type HomeWorkflowGapView,
  type HomeWorkflowHeld,
  type HomeWorkflowNames,
  type HomeWorkflowRowView,
  type HomeWorkflowSetupItem,
  type HomeWorkflowsAccess,
  type HomeWorkflowsWords,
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
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ScrollView, View } from 'react-native';
import { useHomeBoxScope } from '../../homeBoxApp/here';
import { type HomeWorkflowsPlace, useHomeWorkflowsPlace } from '../../homeBoxApp/workflowsHere';
import { useI18n } from '../../i18n';
import { useAppNavigation } from '../../navigation/appNavigation';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { BackBar, Screen } from '../../ui/headers';
import { CircleAlert, CircleCheck, Droplets, RefreshCw, ShieldCheck, WifiOff } from '../../ui/icons';
import { useBottomRoom } from '../../ui/screenBottom';
import { Touchable } from '../../ui/Touchable';
import { Fold, WorkflowChecks, WorkflowLive } from './HomeWorkflowChecks';
import { HomeWorkflowGrants, HomeWorkflowPayments } from './HomeWorkflowsOwner';
import {
  ChoiceRow,
  FAMILY_ICONS,
  NoteLine,
  PartHeading,
  RehearsalLine,
  WORKFLOW_ICONS,
  workflowTone,
} from './HomeWorkflowsParts';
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
import {
  announce,
  HouseholdActions,
  HouseholdButton,
  HouseholdCard,
  HouseholdMark,
  HouseholdMore,
  HouseholdNoticeView,
  HouseholdQuiet,
  HouseholdRowView,
  HouseholdSheet,
  HouseholdTag,
  HouseholdText,
  useShownSheet,
} from './householdParts';
import { HOME_SIDE, HomeTitle } from './parts';
import { PILOT_TARGET } from './roomPilotParts';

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

/* The page ------------------------------------------------------------------------------------------------------- */

/** The page of one Home box's climate, water and charging, opened from Home's card. */
export function HomeWorkflowsPage({ box, kind, back }: { box: string; kind?: WorkflowKind; back?: string }) {
  const here = useHomeBoxScope();
  const place = useHomeWorkflowsPlace(here);
  const { rawLocale } = useI18n();
  const o = useMemo<HomeViewOptions>(() => ({ locale: rawLocale }), [rawLocale]);
  const navigation = useAppNavigation();
  const w = useMemo(() => homeWorkflowsWords(rawLocale), [rawLocale]);
  const [chosen, setChosen] = useState<WorkflowKind>(kind ?? 'climate');
  const goBack = () =>
    navigation.canGoBack() ? navigation.goBack() : navigation.navigate('HomeBox', { box });
  return (
    <Screen>
      <BackBar label={back ?? w.back} onPress={goBack} />
      {place ? <HomeWorkflows key={place.box} place={place} o={o} kind={chosen} onKind={setChosen} /> : null}
    </Screen>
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
  const bottomRoom = useBottomRoom();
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
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [openParts, setOpenParts] = useState<ReadonlySet<string>>(() => new Set(OPEN_FIRST[kind]));
  const [setupOpen, setSetupOpen] = useState(false);
  const [pages, setPages] = useState<Readonly<Record<string, readonly WorkflowsOutput[]>>>({});
  const [asking, setAsking] = useState<{ view: HomeWorkflowControlView; revision: number } | null>(null);
  const [labels] = useState(() => new Map<string, string>());

  // Another family: its own parts open and no sheet of the last one's. Pages stay: each says its family, and only
  // the shown family's count (a family visited before hands its pages back from the cache as it mounts).
  useEffect(() => {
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

  const send = async (v: HomeWorkflowControlView, revision: number, length: number | null) => {
    const input = homeWorkflowControlInput(v.offer, { length }, revision, homeWorkflowRequest());
    if (!input) return;
    labels.set(v.key, v.label);
    const next = await control.send(v.key, input);
    setAsking(null);
    announce(controlText(next, w, labels, o));
  };
  const ask = (v: HomeWorkflowControlView, revision: number) => {
    // Stopping all watering is safe from anywhere and takes no review: it goes at once.
    if (v.stop) void send(v, revision, null);
    else setAsking({ view: v, revision });
  };
  const openPart = (part: string) => {
    setDetailsOpen(true);
    setOpenParts((prev) => new Set(prev).add(part));
  };
  const sendNow = async (label: string, input: Parameters<typeof control.send>[1]): Promise<boolean> => {
    const key = `${input.action}|${label}`;
    labels.set(key, label);
    const next = await control.send(key, input);
    announce(controlText(next, w, labels, o));
    // A lost answer says so on the page, where it can be asked again.
    return next.status === 'done' || next.status === 'lost';
  };
  const stopAll = async () => {
    const input = homeWorkflowControlInput({ action: 'water.stop_all' }, {}, 0, homeWorkflowRequest());
    if (!input) return;
    labels.set('stop', w.control.action.stopAll);
    announce(controlText(await stopControl.send('stop', input), w, labels, o));
  };
  const onGap = (gap: HomeWorkflowGapView) => {
    const a = gap.action;
    if (!a) return;
    if (a.kind === 'setup') setSetupOpen(true);
    else if (a.kind === 'review') {
      setSetupOpen(true);
      void setup.review(summary?.digest ?? null);
    } else if (a.kind === 'part') openPart(a.part);
    else {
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
  const toggle = (part: string) =>
    setOpenParts((prev) => {
      const next = new Set(prev);
      if (next.has(part)) next.delete(part);
      else next.add(part);
      return next;
    });

  const r = useMemo(() => homeWorkflowReadyWords(o.locale), [o.locale]);
  const simulated = summary?.live.effects !== 'real';
  const running = state === 'on';
  const roles = useMemo(() => {
    const out = new Map<string, string>();
    for (const p of kindInputs.pages ?? [])
      if (p.part === 'inputs' && p.kind === kind)
        for (const i of p.inputs) if (i.valueId) out.set(i.valueId, i.role);
    return out;
  }, [kindInputs.pages, kind]);
  // From 2.57 and 2.58 what the release waits for has a card of its own, and is nobody's to do here.
  const gaps = view ? (ready ? view.gaps.filter((g) => g.gap !== 'live_blocked') : view.gaps) : [];
  const gapsCard = view ? (
    <HouseholdCard title={w.gaps.title}>
      {gaps.length ? (
        gaps.map((g, i) => <GapRow key={g.key} gap={g} first={i === 0} onGap={onGap} />)
      ) : (
        <HouseholdQuiet text={w.gaps.none} />
      )}
      {view.gapsMore > 0 ? <HouseholdMore label={w.gaps.all} onPress={() => openPart('gaps')} /> : null}
    </HouseholdCard>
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
        onToggle={() => toggle(part)}
        onPages={onPages}
        held={held}
        control={control}
        onAsk={ask}
        onGap={onGap}
      />
    ));
  const shared = { w, r, place, access, names, o };
  return (
    <>
      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={{
          paddingHorizontal: HOME_SIDE,
          paddingTop: 2,
          paddingBottom: 28 + bottomRoom,
          gap: 14,
        }}
      >
        <RehearsalLine text={simulated ? w.rehearsal.tag : r.banner.realTag} />
        <HomeTitle title={w.title} />
        <HouseholdText text={w.lead} />
        <HouseholdNoticeView
          icon={ShieldCheck}
          text={!ready ? w.rehearsal.banner : simulated ? r.banner[ready] : r.banner.real[ready]}
          detail={ready ? null : (view?.live ?? null)}
        />
        {access.view === 'older' ? <HouseholdNoticeView icon={CircleAlert} text={w.older} /> : null}
        {access.view === 'shown' ? (
          <>
            <FamilyPicker w={w} kind={kind} overview={overview} onKind={onKind} o={o} />
            {!place.connected ? (
              <HouseholdNoticeView icon={WifiOff} text={w.offline} />
            ) : !access.local && access.role !== 'member' ? (
              <HouseholdNoticeView icon={CircleAlert} text={w.route} />
            ) : null}
            {ready === 'water' ? (
              <WaterStop
                w={w}
                r={r}
                connected={place.connected}
                sending={stopControl.sending}
                onStop={() => void stopAll()}
              >
                <ControlOutcome w={w} control={stopControl} labels={labels} o={o} />
              </WaterStop>
            ) : null}
            {ready && view ? null : <SummaryCard w={w} kind={kind} view={view} read={sum} o={o} />}
            {view && ready ? (
              <>
                <ControlOutcome w={w} control={control} labels={labels} o={o} />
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
                      box={place.box}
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
                <View>
                  <Fold
                    title={r.details}
                    open={detailsOpen}
                    first
                    onToggle={() => setDetailsOpen(!detailsOpen)}
                    testID="workflows-details"
                  />
                  <NoteLine text={r.detailsLead} />
                </View>
                {detailsOpen ? (
                  <>
                    <SummaryCard w={w} kind={kind} view={view} read={sum} o={o} />
                    <ControlsCard
                      w={w}
                      state={state}
                      // Stopping the water and each place's own controls are at the top of the page.
                      family={{ family: family.family.filter((v) => !v.stop), zones: [] }}
                      revision={summary?.revision ?? 0}
                      control={control}
                      labels={labels}
                      onAsk={ask}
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
                          o={o}
                        />
                        <ComparePart
                          w={w}
                          r={r}
                          place={place}
                          opts={opts}
                          names={names}
                          pages={pages}
                          o={o}
                        />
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
                  state={state}
                  family={family}
                  revision={summary?.revision ?? 0}
                  control={control}
                  labels={labels}
                  onAsk={ask}
                  o={o}
                />
                {openParts.has('gaps') ? parts(['gaps']) : null}
                {parts(PARTS[kind])}
              </>
            ) : null}
            {view && access.role === 'owner' ? (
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
                />
                {kind === 'charging' ? (
                  <HomeWorkflowPayments w={w} place={place} access={access} names={names} o={o} />
                ) : null}
              </>
            ) : null}
          </>
        ) : null}
      </ScrollView>
      <ControlSheet
        w={w}
        simulated={simulated}
        asking={asking}
        sending={control.sending}
        onCancel={() => setAsking(null)}
        onSend={(length) => (asking ? void send(asking.view, asking.revision, length) : undefined)}
      />
    </>
  );
}

function FamilyPicker({
  w,
  kind,
  overview,
  onKind,
  o,
}: {
  w: HomeWorkflowsWords;
  kind: WorkflowKind;
  overview: ReturnType<typeof useHomeWorkflowsOverview>;
  onKind: (kind: WorkflowKind) => void;
  o: HomeViewOptions;
}) {
  const theme = useTheme();
  return (
    <View accessibilityLabel={w.familyPicker} style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
      {WORKFLOW_KINDS.map((k) => {
        const Icon = FAMILY_ICONS[k];
        const selected = k === kind;
        const color = selected ? theme.colors.btnfg : theme.colors.ink;
        const fam = overview.families.find((x) => x.kind === k);
        const state = fam?.summary ? homeWorkflowStateText(fam.summary, o) : null;
        return (
          <Touchable
            key={k}
            accessibilityRole="button"
            accessibilityLabel={state ? `${w.families[k]}, ${state}` : w.families[k]}
            accessibilityState={{ selected }}
            feedback={selected ? 'none' : 'wash'}
            ringRadius={theme.radii.panel}
            onPress={() => onKind(k)}
            testID={`workflows-family-${k}`}
            style={{
              flexGrow: 1,
              flexBasis: 96,
              minWidth: 0,
              minHeight: PILOT_TARGET,
              alignItems: 'center',
              gap: 4,
              paddingVertical: 10,
              paddingHorizontal: 6,
              borderRadius: theme.radii.panel,
              borderWidth: 1,
              borderColor: selected ? theme.colors.btn : theme.colors.line2,
              backgroundColor: selected ? theme.colors.btn : theme.colors.sf,
            }}
          >
            <Icon size={18} color={color} strokeWidth={1.75} />
            <Text size={14.5} weight={600} lh={1.25} color={color} style={{ textAlign: 'center' }}>
              {w.families[k]}
            </Text>
            {state ? (
              <Text
                size={12.5}
                lh={1.3}
                color={selected ? color : theme.colors.mut}
                style={{ textAlign: 'center' }}
              >
                {state}
              </Text>
            ) : null}
          </Touchable>
        );
      })}
    </View>
  );
}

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
    <HouseholdCard
      title={w.families[kind]}
      right={view ? <HouseholdTag text={view.stateLabel} tone={workflowTone(view.tone)} /> : null}
    >
      <HouseholdText text={w.familyLead[kind]} />
      {read.unreadable ? (
        <HouseholdNoticeView
          icon={CircleAlert}
          tone="warn"
          text={w.unreadable}
          action={{ label: w.readAgain, icon: RefreshCw, onPress: read.readAgain }}
        />
      ) : read.error ? (
        <HouseholdNoticeView
          icon={WifiOff}
          tone="warn"
          text={homeAppErrorText(read.error, o)}
          action={{ label: w.readAgain, icon: RefreshCw, onPress: read.readAgain }}
        />
      ) : read.loading ? (
        <HouseholdQuiet text={w.loading} />
      ) : null}
      {view ? (
        <View style={{ gap: 6, marginTop: 8, marginBottom: 6 }}>
          <HouseholdText text={view.stateLine} strong />
          <NoteLine text={view.step} />
          {view.counts.length ? (
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 4 }}>
              {view.counts.map((c) => (
                <HouseholdTag key={c} text={c} />
              ))}
            </View>
          ) : null}
          {view.feeds.map((feed, i) => (
            <HouseholdRowView
              key={feed.feed}
              first={i === 0}
              row={{
                glyph: 'gauge',
                tone: workflowTone(feed.tone),
                title: feed.title,
                detail: feed.detail,
                to: null,
              }}
              icon={WORKFLOW_ICONS.cloud}
            />
          ))}
        </View>
      ) : null}
    </HouseholdCard>
  );
}

function GapRow({
  gap,
  first,
  onGap,
}: {
  gap: HomeWorkflowGapView;
  first: boolean;
  onGap: (g: HomeWorkflowGapView) => void;
}) {
  const detail = [gap.repair, gap.by, gap.away, gap.path].filter(Boolean).join(' · ');
  return (
    <View testID={`workflows-gap-${gap.gap}`}>
      <HouseholdRowView
        first={first}
        row={{ glyph: 'alert', tone: workflowTone(gap.tone), title: gap.title, detail, to: null }}
        icon={gap.gap === 'live_blocked' ? WORKFLOW_ICONS.shield : WORKFLOW_ICONS.alert}
      />
      {gap.action ? (
        <HouseholdActions top={0}>
          <HouseholdButton
            label={gap.action.label}
            spoken={`${gap.action.label} · ${gap.title}`}
            onPress={() => onGap(gap)}
          />
        </HouseholdActions>
      ) : null}
    </View>
  );
}

/* Controls ---------------------------------------------------------------------------------------------------- */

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
    <View style={{ marginTop: 10 }}>
      <HouseholdNoticeView
        icon={control.state.status === 'done' ? CircleCheck : CircleAlert}
        tone={control.state.status === 'done' ? 'plain' : 'warn'}
        text={outcome}
        action={
          control.state.status === 'lost'
            ? { label: w.control.askAgain, onPress: () => void control.askAgain() }
            : // A control that was carried out can't be called off: its notice is only put away.
              {
                label: control.state.status === 'done' ? w.hide : w.control.cancel,
                onPress: control.dismiss,
              }
        }
      />
      {control.state.status === 'lost' ? (
        <HouseholdActions top={8}>
          <HouseholdButton label={w.control.check} icon={RefreshCw} onPress={control.check} />
        </HouseholdActions>
      ) : null}
    </View>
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
}: {
  w: HomeWorkflowsWords;
  views: readonly HomeWorkflowControlView[];
  control: ReturnType<typeof useHomeWorkflowControl>;
  revision: number;
  onAsk: (v: HomeWorkflowControlView, revision: number) => void;
}) {
  if (!views.length) return null;
  return (
    <HouseholdActions top={4}>
      {views.map((v) => {
        const refused = control.noGrant.has(v.key);
        return (
          <HouseholdButton
            key={v.key}
            label={v.label}
            spoken={refused ? `${v.spoken} · ${w.control.refused.no_grant}` : v.spoken}
            kind={v.stop ? 'primary' : 'plain'}
            disabled={control.sending || refused}
            onPress={() => onAsk(v, revision)}
          />
        );
      })}
    </HouseholdActions>
  );
}

function ControlsCard({
  w,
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
  state: WorkflowsSummary['setup'] | null;
  family: ReturnType<typeof homeWorkflowFamilyControls>;
  revision: number;
  control: ReturnType<typeof useHomeWorkflowControl>;
  labels: ReadonlyMap<string, string>;
  onAsk: (v: HomeWorkflowControlView, revision: number) => void;
  /** Whether what the last control came to shows here, or elsewhere on the page. */
  outcome?: boolean;
  simulated?: boolean;
  o: HomeViewOptions;
}) {
  const granted = family.zones.some((z) => z.controls.some((c) => c.by === 'grant'));
  const any = family.family.length > 0 || family.zones.some((z) => z.controls.length > 0);
  return (
    <HouseholdCard title={w.control.title}>
      {simulated ? <HouseholdText text={w.control.lead} /> : null}
      {state !== 'on' && state !== 'none' ? <NoteLine text={w.control.notOn} /> : null}
      {outcome ? <ControlOutcome w={w} control={control} labels={labels} o={o} /> : null}
      {family.family.some((c) => c.stop) ? <NoteLine text={w.control.stopAllLine} /> : null}
      <ControlButtons w={w} views={family.family} control={control} revision={revision} onAsk={onAsk} />
      {family.zones.length ? <PartHeading text={w.control.zones} /> : null}
      {granted ? <NoteLine text={w.control.grantedLine} /> : null}
      {family.zones.map((z, i) => (
        <View
          key={homeWorkflowItemKey(z.ref)}
          testID={`workflows-zone-${z.ref.id ?? ''}`}
          style={{ paddingBottom: z.controls.length ? 10 : 0 }}
        >
          <HouseholdRowView
            first={i === 0}
            row={{ glyph: 'gauge', tone: null, title: z.label, detail: z.detail, to: null }}
            icon={Droplets}
          />
          <ControlButtons w={w} views={z.controls} control={control} revision={revision} onAsk={onAsk} />
        </View>
      ))}
      {!any && state === 'on' ? <HouseholdQuiet text={w.control.none} /> : null}
      {!any && (state === 'none' || state === null) ? <HouseholdQuiet text={w.control.notOn} /> : null}
    </HouseholdCard>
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
  const shown = useShownSheet(asking);
  const v = shown?.view ?? null;
  const [length, setLength] = useState<number | null>(null);
  useEffect(() => {
    if (asking) setLength(asking.view.lengths[0]?.value ?? null);
  }, [asking]);
  return (
    <HouseholdSheet
      visible={asking !== null}
      icon={ShieldCheck}
      title={v?.spoken ?? ''}
      sub={simulated ? w.rehearsal.tag : null}
      close={w.control.cancel}
      onClose={onCancel}
      actions={
        <>
          <HouseholdButton label={w.control.cancel} onPress={onCancel} grow />
          <HouseholdButton
            label={sending ? w.control.sending : w.control.send}
            kind="primary"
            busy={sending}
            disabled={!!v?.lengths.length && length === null}
            onPress={() => onSend(length)}
            grow
          />
        </>
      }
    >
      {v ? (
        <View style={{ gap: 6 }}>
          {simulated || v.confirm !== w.control.confirm.plain ? <HouseholdText text={v.confirm} /> : null}
          {v.by === 'grant' ? <NoteLine text={w.control.grantedLine} /> : null}
          {v.lengths.length ? (
            <>
              <PartHeading text={w.control.howLong} />
              {v.lengths.map((l, i) => (
                <ChoiceRow
                  key={l.value}
                  kind="radio"
                  label={l.label}
                  checked={length === l.value}
                  first={i === 0}
                  onPress={() => setLength(l.value)}
                />
              ))}
            </>
          ) : null}
        </View>
      ) : null}
    </HouseholdSheet>
  );
}

/* Parts ---------------------------------------------------------------------------------------------------------- */

function sourceRows(page: WorkflowsOutput): readonly unknown[] {
  if (page.part === 'summary') return [];
  if (page.part === 'rehearsal') return page.records;
  return (page as unknown as Record<string, readonly unknown[]>)[page.part] ?? [];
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
  onToggle: () => void;
  onPages: (part: string, pages: readonly WorkflowsOutput[] | null) => void;
  /** What the person holds of the family's items now: a member's row controls come only from it. */
  held: HomeWorkflowHeld | null;
  control: ReturnType<typeof useHomeWorkflowControl>;
  onAsk: (v: HomeWorkflowControlView, revision: number) => void;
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
  const count = part === 'gaps' ? gaps.length : rows.length;
  return (
    <HouseholdCard
      title={title}
      right={
        <HouseholdButton
          label={open ? w.hide : w.show}
          spoken={`${open ? w.hide : w.show} · ${title}`}
          kind="bare"
          onPress={onToggle}
        />
      }
    >
      {open ? (
        <View testID={`workflows-part-${part}`}>
          {stamp ? (
            <View style={{ flexDirection: 'row' }}>
              <HouseholdTag text={stamp} />
            </View>
          ) : null}
          {read.unreadable ? (
            <HouseholdNoticeView
              icon={CircleAlert}
              tone="warn"
              text={w.unreadable}
              action={{ label: w.readAgain, icon: RefreshCw, onPress: read.readAgain }}
            />
          ) : read.error ? (
            <HouseholdNoticeView
              icon={WifiOff}
              tone="warn"
              text={homeAppErrorText(read.error, o)}
              action={{ label: w.readAgain, icon: RefreshCw, onPress: read.readAgain }}
            />
          ) : read.loading ? (
            <HouseholdQuiet text={w.loading} />
          ) : read.pages && count === 0 ? (
            <HouseholdQuiet text={part === 'gaps' ? w.gaps.none : w.partEmpty[part]} />
          ) : null}
          {part === 'gaps'
            ? gaps.map((g, i) => <GapRow key={g.key} gap={g} first={i === 0} onGap={onGap} />)
            : rows.map(({ row, source, revision }, i) => {
                const views = homeWorkflowRowControls(row, part, source, access, state, names, o, held);
                // What the person holds of an item shows where the item does, once.
                const mine =
                  part === 'equipment' || part === 'chargers'
                    ? homeWorkflowHeldLine(held, row.item, o)
                    : null;
                return (
                  <View
                    key={row.key}
                    testID={`workflows-row-${row.key}`}
                    style={{ paddingBottom: views.length ? 10 : 0 }}
                  >
                    <HouseholdRowView
                      first={i === 0}
                      row={{
                        glyph: 'gauge',
                        tone: workflowTone(row.tone),
                        title: row.title,
                        detail: mine ? `${row.detail} · ${mine}` : row.detail,
                        to: null,
                      }}
                      icon={WORKFLOW_ICONS[row.glyph]}
                    />
                    {row.tags.length ? (
                      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 6 }}>
                        {row.tags.map((t) => (
                          <HouseholdTag key={t.text} text={t.text} tone={workflowTone(t.tone)} />
                        ))}
                      </View>
                    ) : null}
                    <ControlButtons w={w} views={views} control={control} revision={revision} onAsk={onAsk} />
                  </View>
                );
              })}
          {read.hasMore ? <HouseholdMore label={w.more} onPress={read.more} /> : null}
        </View>
      ) : null}
    </HouseholdCard>
  );
}

/* Home's card ------------------------------------------------------------------------------------------------- */

/** Climate, water and charging on the open Home box's Home tab, from 2.33. */
export function HomeWorkflowsCardHere({ o }: { o: HomeViewOptions }) {
  const here = useHomeBoxScope();
  const place = useHomeWorkflowsPlace(here);
  const navigation = useAppNavigation();
  if (!place) return null;
  return (
    <HomeWorkflowsCard
      place={place}
      o={o}
      onOpen={(kind) => navigation.navigate('HomeBoxWorkflows', { box: place.box, kind })}
    />
  );
}

export function HomeWorkflowsCard({
  place,
  o,
  onOpen,
}: {
  place: HomeWorkflowsPlace;
  o: HomeViewOptions;
  onOpen: (kind: WorkflowKind) => void;
}) {
  const theme = useTheme();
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
    <HouseholdCard title={w.title} right={real ? null : <HouseholdTag text={w.rehearsal.tag} />}>
      {overview.families.map((fam, i) => {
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
          <Touchable
            key={fam.kind}
            accessibilityRole="button"
            accessibilityLabel={`${fillWords(w.card.open, { family: w.families[fam.kind] })}, ${detail}`}
            feedback="wash"
            ringRadius={theme.radii.button}
            onPress={() => onOpen(fam.kind)}
            testID={`workflows-card-${fam.kind}`}
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              gap: 10,
              minHeight: 64,
              paddingVertical: 14,
              borderTopWidth: i === 0 ? 0 : 1,
              borderTopColor: theme.colors.line,
            }}
          >
            <HouseholdMark
              glyph="gauge"
              icon={FAMILY_ICONS[fam.kind]}
              tone={view ? workflowTone(view.needs > 0 ? 'warn' : view.tone) : null}
            />
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text size={15.5} weight={600} lh={1.4}>
                {w.families[fam.kind]}
              </Text>
              <Text size={14.5} lh={1.4} color={theme.colors.mut} style={{ marginTop: 3 }}>
                {detail}
              </Text>
            </View>
          </Touchable>
        );
      })}
    </HouseholdCard>
  );
}
