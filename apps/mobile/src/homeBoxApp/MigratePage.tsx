/**
 * The move from Home Assistant on a Home box, on the phone (docs/decisions/home.md; the iPhone app's pictures in
 * `docs/design-handoff/home-migrate/`): which Home Assistant, Bring in, rooms and devices, then Shadow or Take over; Shadow
 * as it goes and Take over are in MigrateRun.tsx. A pushed page of the Home box: the app's bar says Back by the previous
 * step's name and Later at the right, and the step's one button stays at the bottom, full width. Where it stands lives
 * on the Home box, so any owner or admin leaves it with Later and finds it there again. A member reads why it isn't
 * theirs. What each screen says is the shared `@whombat/client/home-box-app`'s, as on the web.
 */
import {
  useHomeBringIn,
  useHomeCompareMap,
  useHomeDevices,
  useHomeMapping,
  useHomeOverview,
} from '@whombat/client/home-box/react';
import {
  fillWords,
  type HomeMigrateIcon,
  type HomeMigratePickRow,
  type HomeMigratePickView,
  type HomeMigrateWords,
  homeMigrateBringInView,
  homeMigrateGuessesView,
  homeMigrateHaAutomations,
  homeMigrateMatchView,
  homeMigrateMayChangeHa,
  homeMigrateMayRun,
  homeMigratePickView,
  homeMigratePrevStep,
  homeMigrateProblemText,
  homeMigrateRoomsView,
  homeMigrateScreen,
  homeMigrateTokenLine,
  homeMigrateWords,
  homeMigrationSpoken,
  homeMoveAiShown,
  homeMoveAiWaiting,
  type Migration,
  type MigrationStep,
} from '@whombat/client/home-box-app';
import {
  HomeAssistantConnectError,
  HomeHandOverError,
  type HomeMigrateWhombat,
  useHomeAssistantConnect,
  useHomeDevicePlace,
  useHomeHaCandidates,
  useHomeHandOver,
  useHomeImportReview,
  useHomeMigration,
  useHomeMigrationSet,
  useHomeMoveAi,
  useHomeMoveAiProposals,
  useHomeReviewCheck,
} from '@whombat/client/home-box-app/react';
import { type ReactNode, useEffect, useMemo, useState } from 'react';
import { View } from 'react-native';
import { toasts } from '../data/toast';
import { useI18n } from '../i18n';
import { ErrorLine, Field } from '../managed/ui';
import { useAppNavigation } from '../navigation/hooks';
import {
  HomeCard,
  HomeCardHead,
  HomeIconTile,
  HomeSmallButton,
  useHomeOptions,
} from '../screens/homeBox/parts';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { tint } from '../ui/glanceColors';
import {
  ArrowLeftRight,
  BatteryFull,
  Cable,
  Check,
  CircleHelp,
  Droplet,
  Ear,
  GitCompareArrows,
  GitMerge,
  House,
  Info,
  KeyRound,
  Layers,
  Lightbulb,
  type LucideIcon,
  Plug,
  RefreshCw,
  Sparkle,
  Sparkles,
  Thermometer,
  TriangleAlert,
  Zap,
} from '../ui/icons';
import { Button } from '../ui/primitives';
import { Touchable } from '../ui/Touchable';
import { HomeConnectionLine } from './ConnectionLine';
import type { HomeBoxHere } from './here';
import { useHomeBoxScope } from './here';
import { ShadowScreen, TakeOverScreen } from './MigrateRun';
import { SortStep } from './MigrateSort';
import { Kicker, type MoveCtx, MoveFrame, StepHead } from './migrateFrame';
import { MoveChip, SplitText, useMayMigrate, useMigrateWhombats } from './migrateParts';
import { Choices, Face, SelectField } from './parts';

const ICONS: Record<HomeMigrateIcon, LucideIcon> = {
  cable: Cable,
  plug: Plug,
  battery: BatteryFull,
  zap: Zap,
  drop: Droplet,
  help: CircleHelp,
  alert: TriangleAlert,
  sparkles: Sparkles,
  swap: ArrowLeftRight,
  ear: Ear,
  check: Check,
};

export function HomeBoxMigratePage({
  back,
  take = false,
  pick = false,
  sort = false,
  onPicked,
  onSort = () => {},
}: {
  back?: string;
  take?: boolean;
  pick?: boolean;
  /** Sort it out shows (Home API 2.14, owners and admins). */
  sort?: boolean;
  /** Another Home Assistant was picked from Settings: the page goes on to where the move stands. */
  onPicked: () => void;
  /** Opens Sort it out (true) or leaves it for where the move stands (false). */
  onSort?: (open: boolean) => void;
}) {
  const here = useHomeBoxScope();
  if (!here) return null;
  return (
    <Migrate
      here={here}
      back={back ?? here.name}
      take={take}
      pick={pick}
      sort={sort}
      onPicked={onPicked}
      onSort={onSort}
    />
  );
}

function Migrate({
  here,
  back,
  take,
  pick,
  sort: sortOpen,
  onPicked,
  onSort,
}: {
  here: HomeBoxHere;
  back: string;
  take: boolean;
  pick: boolean;
  sort: boolean;
  onPicked: () => void;
  onSort: (open: boolean) => void;
}) {
  const { rawLocale } = useI18n();
  const navigation = useAppNavigation();
  const theme = useTheme();
  const o = useHomeOptions();
  const w = useMemo(() => homeMigrateWords(rawLocale), [rawLocale]);
  const can = useMayMigrate(here);
  const migration = useHomeMigration(here.app, can);
  // Take over chosen on step 4, now in Shadow, or on Home's card: its steps show before control is Home's.
  const [takeOver, setTakeOver] = useState(take);
  const leave = () =>
    navigation.canGoBack() ? navigation.goBack() : navigation.navigate('HomeBox', { box: here.box });
  // Sort it out, Home's AI answering the move's questions, is step 3 of 5 for owners and admins from Home API 2.14.
  const sort = can && here.state.phase === 'open' && homeMoveAiShown(here.state.api, here.role);
  const ctx: MoveCtx = { here, home: here.name, o, w, back, leave, sort };
  const set = useHomeMigrationSet(here.app);

  if (!can) {
    const state = here.state;
    const open = state.phase === 'open';
    const older = state.phase === 'open' && homeMigrateMayRun(here.role) && !homeMigrationSpoken(state.api);
    return (
      <MoveFrame ctx={ctx} onBack={leave}>
        <Kicker w={w} />
        {/* Not open yet: how the phone reaches the Home box, and Try again when that helps. */}
        {open ? null : <HomeConnectionLine here={here} />}
        {open ? (
          <HomeCard>
            <View style={{ padding: 16 }} testID="home-migrate-not-yours">
              <Text size={14.5} lh={1.5} color={theme.colors.ink2}>
                {fillWords(older ? w.older : w.member, { home: here.name })}
              </Text>
            </View>
          </HomeCard>
        ) : null}
      </MoveFrame>
    );
  }
  const data = migration.data;
  if (!data)
    return (
      <MoveFrame ctx={ctx} onBack={leave}>
        <Kicker w={w} />
        {migration.isError ? <ErrorLine text={homeMigrateProblemText(migration.error, o)} /> : null}
      </MoveFrame>
    );
  const screen = homeMigrateScreen(data);
  const showTakeOver =
    screen === 'take_over' ||
    (takeOver && (screen === 'shadow' || screen === 'choose') && data.takeOver !== null);
  // Change in Settings: another Home Assistant, then back to where the move stands; never while Home runs part of the
  // home, since Hand back must reach the Home Assistant it took over from.
  if (pick && screen !== 'home_assistant' && homeMigrateMayChangeHa(data))
    return <PickStep ctx={ctx} m={data} onPicked={onPicked} />;
  if (showTakeOver) return <TakeOverScreen ctx={ctx} m={data} onHandedBack={() => setTakeOver(false)} />;
  // Sort it out opens from Bring in's Continue, Rooms' Back, its notice or a link; the Home box's own step stays Rooms
  // and devices meanwhile, so leaving it there changes nothing.
  if (sort && sortOpen && screen !== 'home_assistant') {
    const fail = (e: unknown) => toasts.show(homeMigrateProblemText(e, o));
    // Past Rooms and devices (Shadow's line, or a link), Back and Next go back to where the move stands, unchanged.
    const after = screen === 'shadow' ? w.shadow.h1 : screen === 'choose' ? w.steps.choose : undefined;
    return (
      <SortStep
        ctx={after ? { ...ctx, after } : ctx}
        m={data}
        onBack={() =>
          screen === 'bring_in' || after
            ? onSort(false)
            : set.mutate({ do: 'step', step: 'bring_in' }, { onSuccess: () => onSort(false), onError: fail })
        }
        onNext={() =>
          screen === 'bring_in'
            ? set.mutate({ do: 'step', step: 'rooms' }, { onSuccess: () => onSort(false), onError: fail })
            : onSort(false)
        }
      />
    );
  }
  if (screen === 'shadow')
    return (
      <ShadowScreen ctx={ctx} m={data} onTakeOver={() => setTakeOver(true)} onSort={() => onSort(true)} />
    );
  switch (screen) {
    case 'home_assistant':
      return <PickStep ctx={ctx} m={data} />;
    case 'bring_in':
      return <BringInStep ctx={ctx} onSort={() => onSort(true)} />;
    case 'rooms':
      return <RoomsStep ctx={ctx} onSort={() => onSort(true)} />;
    default:
      return <ChooseStep ctx={ctx} m={data} onTakeOver={() => setTakeOver(true)} />;
  }
}

/** The foot's quiet line over the step's button. */
function FootNote({ text }: { text: string }) {
  const theme = useTheme();
  return (
    <Text size={13} lh={1.45} color={theme.colors.mut} style={{ textAlign: 'center' }}>
      {text}
    </Text>
  );
}

/** A step's frame: Back to the step before (on the first, out of the page), Later, and the foot. */
function StepFrame({
  ctx,
  step,
  foot,
  onBack,
  children,
}: {
  ctx: MoveCtx;
  step: MigrationStep;
  foot: ReactNode;
  /** Back goes elsewhere than the Home box's step before: Rooms and devices back to Sort it out. */
  onBack?: () => void;
  children: ReactNode;
}) {
  const set = useHomeMigrationSet(ctx.here.app);
  const prev = homeMigratePrevStep(step);
  const back = () => {
    if (onBack) return onBack();
    if (!prev) return ctx.leave();
    if (set.isPending) return;
    set.mutate({ do: 'step', step: prev }, { onError: (e) => toasts.show(homeMigrateProblemText(e, ctx.o)) });
  };
  return (
    <MoveFrame
      ctx={ctx}
      backLabel={onBack ? ctx.w.steps.sort : prev ? ctx.w.steps[prev] : ctx.back}
      onBack={back}
      later
      foot={foot}
      testID={`home-migrate-step-${step}`}
    >
      {children}
    </MoveFrame>
  );
}

/* Step 1: which Home Assistant --------------------------------------------------------------------------------- */

/**
 * Step 1: the Home Assistants the person's own Whombats reach, each tested live, and the Whombat that reaches the one
 * picked makes the Home box a token of its own. Without a Whombat that reaches one, or when the person would rather,
 * they give the Home box an address and a token themselves.
 */
export function PickStep({ ctx, m: mig, onPicked }: { ctx: MoveCtx; m: Migration; onPicked?: () => void }) {
  const { home, o } = ctx;
  const whombats = useMigrateWhombats();
  const { answers, again, testing } = useHomeHaCandidates(whombats);
  const view = homeMigratePickView(answers, home, o);
  const [own, setOwn] = useState(false);
  if ((view.rows.length > 0 || testing) && !own)
    return (
      <PickFromWhombats
        ctx={ctx}
        m={mig}
        whombats={whombats}
        view={view}
        testing={testing}
        again={again}
        onOwn={() => setOwn(true)}
        {...(onPicked && { onPicked })}
      />
    );
  return (
    <PickDirect
      ctx={ctx}
      m={mig}
      none={whombats.length > 0 && !testing && view.rows.length === 0 ? view.none : null}
      onWhombats={view.rows.length > 0 ? () => setOwn(false) : null}
      {...(onPicked && { onPicked })}
    />
  );
}

function PickFromWhombats({
  ctx,
  m: mig,
  whombats,
  view,
  testing,
  again,
  onOwn,
  onPicked,
}: {
  ctx: MoveCtx;
  m: Migration;
  whombats: readonly HomeMigrateWhombat[];
  view: HomeMigratePickView;
  testing: boolean;
  again: () => void;
  onOwn: () => void;
  onPicked?: () => void;
}) {
  const { here, home, o, w } = ctx;
  const theme = useTheme();
  const [picked, setPicked] = useState<string | null>(null);
  const chosen =
    view.rows.find((r) => r.key === picked && r.state === 'works') ??
    view.rows.find((r) => r.key === view.first);
  const handOver = useHomeHandOver(here.app, here.box, home, whombats);
  const set = useHomeMigrationSet(here.app);
  const [problem, setProblem] = useState<string | null>(null);

  const go = () => {
    if (!chosen) return;
    setProblem(null);
    // The Home box already reads this Home Assistant with a token of its own: no second token.
    if (mig.homeAssistant && (mig.homeAssistant.ha ?? mig.homeAssistant.url) === (chosen.ha ?? chosen.url)) {
      if (onPicked) return onPicked();
      set.mutate(
        { do: 'step', step: 'bring_in' },
        { onError: (e) => toasts.show(homeMigrateProblemText(e, o)) },
      );
      return;
    }
    const via = chosen.via.find((v) => v.works) ?? chosen.via[0];
    if (!via) return;
    handOver.mutate(
      { via, ha: chosen.ha },
      {
        onSuccess: () => onPicked?.(),
        onError: (e) =>
          setProblem(
            e instanceof HomeHandOverError && e.step === 'set'
              ? w.pick.setFailed
              : fillWords(w.pick.handOverFailed, { whombat: via.whombat }),
          ),
      },
    );
  };

  const busy = handOver.isPending || set.isPending;
  return (
    <StepFrame
      ctx={ctx}
      step="home_assistant"
      foot={
        <Button
          label={handOver.isPending ? w.pick.handingOver : w.continue}
          size="lg"
          busy={busy}
          disabled={!chosen}
          onPress={go}
        />
      }
    >
      <StepHead ctx={ctx} step="home_assistant" title={view.title} lead={view.lead} />
      <HomeCard>
        <HomeCardHead title={view.list} sub={view.tested ?? (testing ? w.pick.testing : undefined)} />
        <View accessibilityRole="radiogroup" accessibilityLabel={view.list}>
          {view.rows.map((r) => (
            <PickRow
              key={r.key}
              r={r}
              checked={chosen?.key === r.key}
              onPick={() => r.state === 'works' && setPicked(r.key)}
              w={w}
            />
          ))}
          {view.rows.length === 0 && testing ? (
            <View style={{ padding: 16, borderTopWidth: 1, borderTopColor: theme.colors.line }}>
              <MoveChip tone="plain" text={w.pick.testing} busy />
            </View>
          ) : null}
        </View>
        <View style={{ padding: 16, gap: 12, borderTopWidth: 1, borderTopColor: theme.colors.line }}>
          <Text size={13.5} lh={1.45} color={theme.colors.mut}>
            {view.notHere}
          </Text>
          <Button
            label={view.testAgain}
            variant="secondary"
            icon={RefreshCw}
            disabled={testing}
            onPress={again}
          />
        </View>
      </HomeCard>
      {chosen ? (
        <HomeCard>
          <View style={{ flexDirection: 'row', gap: 12, padding: 16 }}>
            <HomeIconTile icon={KeyRound} />
            <View style={{ flex: 1, gap: 4 }}>
              <Text size={15} weight={600}>
                {w.pick.tokenTitle}
              </Text>
              <Text size={14} lh={1.55} color={theme.colors.ink2}>
                {homeMigrateTokenLine(chosen, home, o)}
              </Text>
            </View>
          </View>
        </HomeCard>
      ) : null}
      <Button label={w.pick.directOwn} variant="quiet" onPress={onOwn} />
      <ErrorLine text={problem} />
    </StepFrame>
  );
}

/** One Home Assistant: a radio, its name and address, the Whombat that reaches it, and its test. */
function PickRow({
  r,
  checked,
  onPick,
  w,
}: {
  r: HomeMigratePickRow;
  checked: boolean;
  onPick: () => void;
  w: HomeMigrateWords;
}) {
  const theme = useTheme();
  const usable = r.state === 'works';
  const lead = r.via[0];
  const fade = usable ? 1 : 0.55;
  return (
    <Touchable
      onPress={onPick}
      disabled={!usable}
      feedback="wash"
      accessibilityRole="radio"
      accessibilityState={{ checked, disabled: !usable }}
      accessibilityLabel={[r.name, `${r.at.before}${r.at.hole}${r.at.after}`, r.through, r.chip, r.line].join(
        ', ',
      )}
      testID={`home-migrate-ha-${r.key}`}
      style={{
        flexDirection: 'row',
        gap: 14,
        paddingHorizontal: 16,
        paddingVertical: 16,
        borderTopWidth: 1,
        borderTopColor: theme.colors.line,
        backgroundColor: checked ? theme.colors.sf2 : 'transparent',
      }}
    >
      <View
        style={{
          width: 20,
          height: 20,
          marginTop: 2,
          borderRadius: 10,
          borderWidth: checked ? 6 : 1.5,
          borderColor: checked ? theme.colors.ink : theme.colors.line2,
          backgroundColor: checked ? theme.colors.sf : 'transparent',
          opacity: fade,
        }}
      />
      <View style={{ flex: 1, gap: 4 }}>
        <View style={{ opacity: fade, gap: 3 }}>
          <Text size={16} weight={600}>
            {r.name}
          </Text>
          <SplitText s={r.at} size={13.5} />
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 3 }}>
            {lead ? <Face name={lead.whombat} size={20} /> : null}
            <Text size={13.5} color={theme.colors.ink2}>
              {r.through}
            </Text>
          </View>
        </View>
        <View style={{ gap: 6, marginTop: 6 }}>
          {r.state === 'testing' ? (
            <MoveChip tone="plain" text={w.pick.testing} busy />
          ) : (
            <>
              <MoveChip tone={usable ? 'ok' : 'warn'} text={r.chip} />
              <Text size={13} lh={1.45} color={usable ? theme.colors.mut : theme.colors.warnText}>
                {r.line}
              </Text>
            </>
          )}
        </View>
      </View>
    </Touchable>
  );
}

/** The Home box connects to Home Assistant with an address and an administrator's token the person gives it. */
function PickDirect({
  ctx,
  m: mig,
  none,
  onWhombats,
  onPicked,
}: {
  ctx: MoveCtx;
  m: Migration;
  /** Why the list isn't there: none of the person's Whombats reaches a Home Assistant; null when none was asked. */
  none: string | null;
  /** Back to the Home Assistants the person's Whombats reach; null when they reach none. */
  onWhombats: (() => void) | null;
  onPicked?: () => void;
}) {
  const { here, home, o, w } = ctx;
  const theme = useTheme();
  const [url, setUrl] = useState(mig.homeAssistant?.url ?? '');
  const [token, setToken] = useState('');
  const connect = useHomeAssistantConnect(here.app, home);
  const set = useHomeMigrationSet(here.app);
  const [problem, setProblem] = useState<string | null>(null);

  const trimmedUrl = url.trim();
  const trimmedToken = token.trim();
  const keepingExisting = Boolean(
    mig.homeAssistant && trimmedUrl === mig.homeAssistant.url && trimmedToken === '',
  );

  const go = () => {
    setProblem(null);
    if (keepingExisting) {
      if (onPicked) return onPicked();
      set.mutate(
        { do: 'step', step: 'bring_in' },
        { onError: (e) => toasts.show(homeMigrateProblemText(e, o)) },
      );
      return;
    }
    if (!/^https?:\/\/\S+$/i.test(trimmedUrl)) {
      setProblem(w.pick.directInvalidUrl);
      return;
    }
    if (trimmedToken.length < 16) {
      setProblem(w.pick.directShortToken);
      return;
    }
    connect.mutate(
      { url: trimmedUrl, token: trimmedToken },
      {
        onSuccess: () => onPicked?.(),
        onError: (e) => {
          if (e instanceof HomeAssistantConnectError) {
            if (e.problem === 'unreachable') return setProblem(w.pick.directUnreachable);
            if (e.problem === 'refused') return setProblem(w.pick.directRefused);
            if (e.problem === 'not_admin') return setProblem(w.pick.directNotAdmin);
          }
          setProblem(w.pick.setFailed);
        },
      },
    );
  };

  const busy = connect.isPending || set.isPending;
  return (
    <StepFrame
      ctx={ctx}
      step="home_assistant"
      foot={
        <Button
          label={connect.isPending ? w.pick.directChecking : w.continue}
          size="lg"
          busy={busy}
          disabled={!keepingExisting && (!trimmedUrl || !trimmedToken)}
          onPress={go}
        />
      }
    >
      <StepHead
        ctx={ctx}
        step="home_assistant"
        title={fillWords(w.pick.h1, { home })}
        lead={w.pick.directLead}
      />
      <HomeCard>
        <View style={{ padding: 16, gap: 14 }}>
          {none ? (
            <Text size={13.5} lh={1.45} color={theme.colors.ink2} testID="home-migrate-none">
              {none}
            </Text>
          ) : null}
          {mig.homeAssistant ? (
            <Text size={13.5} lh={1.45} color={theme.colors.ink2} testID="home-migrate-current-ha">
              {fillWords(w.pick.directCurrent, { address: mig.homeAssistant.url })}
            </Text>
          ) : null}
          <Field
            label={w.pick.directUrl}
            placeholder={w.pick.directUrlPlaceholder}
            value={url}
            onChangeText={(v) => {
              setUrl(v);
              if (problem) setProblem(null);
            }}
            autoCapitalize="none"
            autoCorrect={false}
          />
          <Field
            label={w.pick.directToken}
            hint={w.pick.directTokenHint}
            value={token}
            onChangeText={(v) => {
              setToken(v);
              if (problem) setProblem(null);
            }}
            autoCapitalize="none"
            autoCorrect={false}
            secureTextEntry
          />
        </View>
      </HomeCard>
      {onWhombats ? <Button label={w.pick.fromWhombats} variant="quiet" onPress={onWhombats} /> : null}
      <ErrorLine text={problem} />
    </StepFrame>
  );
}

/* Step 2: Bring in ---------------------------------------------------------------------------------------------- */

function BringInStep({ ctx, onSort }: { ctx: MoveCtx; onSort: () => void }) {
  const { here, o, w } = ctx;
  const theme = useTheme();
  const { preview, commit } = useHomeBringIn(here.api, null);
  const set = useHomeMigrationSet(here.app);
  const read = preview.mutate;
  // Opening the step reads Home Assistant at once: reading changes nothing there.
  useEffect(() => {
    read({ kind: 'home_assistant' });
  }, [read]);
  const view = preview.data ? homeMigrateBringInView(preview.data, o) : null;
  const fail = (e: unknown) => toasts.show(homeMigrateProblemText(e, o));
  // The Home box's next step is Rooms and devices; where Sort it out is a step, it shows first.
  const next = () =>
    set.mutate({ do: 'step', step: 'rooms' }, { onSuccess: ctx.sort ? onSort : undefined, onError: fail });
  const bring = () => {
    if (!preview.data) return;
    if (!view?.submit) return next();
    commit.mutate(preview.data.preview, { onSuccess: next, onError: fail });
  };
  return (
    <StepFrame
      ctx={ctx}
      step="bring_in"
      foot={
        view ? (
          <>
            <FootNote text={view.submit ? view.until : view.nothingNew} />
            <Button
              label={commit.isPending ? w.bringIn.bringing : (view.submit ?? w.continue)}
              size="lg"
              busy={commit.isPending || set.isPending}
              onPress={bring}
            />
          </>
        ) : null
      }
    >
      <StepHead ctx={ctx} step="bring_in" title={w.bringIn.h1} lead={w.bringIn.lead} />
      <HomeCard>
        {view ? (
          <>
            <View style={{ padding: 16, gap: 10 }}>
              <Text size={21} weight={700} lh={1.25} tracking={-0.01} accessibilityRole="header">
                {view.title}
              </Text>
              <Text size={13} lh={1.45} color={theme.colors.mut}>
                {view.read}
              </Text>
              <View style={{ alignSelf: 'flex-end' }}>
                <HomeSmallButton
                  label={w.bringIn.readAgain}
                  disabled={preview.isPending || commit.isPending}
                  onPress={() => read({ kind: 'home_assistant' })}
                />
              </View>
            </View>
            {view.groups.map((g) => (
              <View key={g.key} testID={`home-migrate-group-${g.key}`}>
                <View
                  style={{
                    paddingHorizontal: 16,
                    paddingTop: 12,
                    paddingBottom: 4,
                    borderTopWidth: 1,
                    borderTopColor: theme.colors.line,
                  }}
                >
                  <Text size={11} weight={500} mono uppercase tracking={0.08} color={theme.colors.mut}>
                    {g.label}
                  </Text>
                </View>
                {g.rows.map((r, i) => (
                  <View
                    key={r.key}
                    accessible
                    accessibilityLabel={[
                      r.title,
                      ...r.lines,
                      r.mono ? `${r.mono.before}${r.mono.hole}${r.mono.after}` : null,
                      r.count,
                    ]
                      .filter(Boolean)
                      .join(', ')}
                    style={{
                      flexDirection: 'row',
                      alignItems: 'flex-start',
                      gap: 12,
                      paddingHorizontal: 16,
                      paddingVertical: 12,
                      borderTopWidth: i === 0 ? 0 : 1,
                      borderTopColor: theme.colors.line,
                    }}
                  >
                    {r.icon ? <RowGlyph icon={ICONS[r.icon]} tone={r.tone} /> : null}
                    <View style={{ flex: 1, gap: 2 }}>
                      <Text size={14.5} weight={g.quiet ? 500 : 600} lh={1.4}>
                        {r.title}
                      </Text>
                      {r.lines.map((l) => (
                        <Text key={l} size={13} lh={1.45} color={theme.colors.mut}>
                          {l}
                        </Text>
                      ))}
                      {r.mono ? <SplitText s={r.mono} /> : null}
                    </View>
                    {r.count ? (
                      <Text size={13.5} mono color={theme.colors.ink} style={{ alignSelf: 'center' }}>
                        {r.count}
                      </Text>
                    ) : null}
                  </View>
                ))}
              </View>
            ))}
          </>
        ) : (
          <View style={{ padding: 16, gap: 12 }}>
            {preview.isError ? (
              <>
                <Text size={14} lh={1.5} color={theme.colors.warnText}>
                  {w.bringIn.readFailed}
                </Text>
                <Button
                  label={w.bringIn.readAgain}
                  variant="secondary"
                  icon={RefreshCw}
                  onPress={() => read({ kind: 'home_assistant' })}
                />
              </>
            ) : (
              <MoveChip tone="plain" text={w.bringIn.reading} busy />
            )}
          </View>
        )}
      </HomeCard>
    </StepFrame>
  );
}

/** A row's glyph: its icon on a small tile, amber for what needs a look and green for what went well. */
export function RowGlyph({ icon: Icon, tone }: { icon: LucideIcon; tone: 'ok' | 'warn' | null }) {
  const theme = useTheme();
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{
        width: 30,
        height: 30,
        borderRadius: 8,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor:
          tone === 'warn'
            ? tint(theme.colors.warn, 0.13)
            : tone === 'ok'
              ? tint(theme.colors.ok, 0.13)
              : theme.colors.sf2,
      }}
    >
      <Icon
        size={16}
        color={
          tone === 'warn' ? theme.colors.warnText : tone === 'ok' ? theme.colors.okText : theme.colors.ink2
        }
        strokeWidth={1.75}
      />
    </View>
  );
}

/* Step 3: rooms and devices ------------------------------------------------------------------------------------- */

const GUESS_ICONS: Record<'room' | 'floor' | 'merge' | 'sensor' | 'note', LucideIcon> = {
  room: Lightbulb,
  floor: Layers,
  merge: GitMerge,
  sensor: Thermometer,
  note: Info,
};

function RoomsStep({ ctx, onSort }: { ctx: MoveCtx; onSort: () => void }) {
  const { here, o, w } = ctx;
  const theme = useTheme();
  const ai = useHomeMoveAi(here.app, !!ctx.sort);
  const proposals = useHomeMoveAiProposals(here.app, !!ctx.sort && ai.data?.state === 'ready');
  const aiNote =
    ai.data?.state === 'running'
      ? { text: w.ai.workTitle, open: w.ai.workOpen, key: 'running' }
      : homeMoveAiWaiting(ai.data, proposals.data)
        ? { text: w.ai.done, open: w.ai.doneOpen, key: 'ready' }
        : null;
  const navigation = useAppNavigation();
  const overview = useHomeOverview(here.api);
  const review = useHomeImportReview(here.app);
  const devices = useHomeDevices(here.api, { limit: 200 });
  const mapping = useHomeMapping(here.api, { unmapped: true });
  const check = useHomeReviewCheck(here.app);
  const place = useHomeDevicePlace(here.app);
  const map = useHomeCompareMap(here.api);
  const set = useHomeMigrationSet(here.app);
  const [changing, setChanging] = useState<string | null>(null);
  const you = here.state.phase === 'open' ? (here.state.you?.name ?? null) : null;
  const rows = useMemo(() => new Map((devices.data?.rows ?? []).map((d) => [d.id, d])), [devices.data]);
  const roomsView = overview.data ? homeMigrateRoomsView(overview.data, review.data ?? null, o) : null;
  const roomDevices = useMemo(() => {
    const out = new Map<string, number>();
    for (const f of overview.data?.floors ?? []) for (const r of f.rooms) out.set(r.id, r.devices);
    return out;
  }, [overview.data]);
  const guesses = review.data
    ? homeMigrateGuessesView(review.data, {
        ...o,
        you,
        where: (id) => {
          const d = rows.get(id);
          if (!d) return null;
          return { where: homeWhere(d.maker, d.where), noRoom: d.room === null };
        },
        devicesIn: (room) => roomDevices.get(room) ?? null,
      })
    : null;
  const page = mapping.data?.pages[0] ?? null;
  const match = page ? homeMigrateMatchView(page, page, o) : null;
  const fail = (e: unknown) => toasts.show(homeMigrateProblemText(e, o));
  const allRooms = (overview.data?.floors ?? []).flatMap((f) =>
    f.rooms.map((r) => ({ value: r.id, label: `${r.name} · ${f.name}` })),
  );

  return (
    <StepFrame
      ctx={ctx}
      step="rooms"
      onBack={ctx.sort ? onSort : undefined}
      foot={
        <>
          <FootNote text={w.rooms.footNote} />
          <Button
            label={w.continue}
            size="lg"
            busy={set.isPending}
            onPress={() => set.mutate({ do: 'step', step: 'choose' }, { onError: fail })}
          />
        </>
      }
    >
      <StepHead ctx={ctx} step="rooms" title={w.rooms.h1} lead={w.rooms.lead} />
      {aiNote ? (
        <View
          testID={`home-move-ai-note-${aiNote.key}`}
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            gap: 10,
            padding: 12,
            borderRadius: 12,
            backgroundColor: theme.colors.sf2,
          }}
        >
          <Sparkle size={16} color={theme.colors.mut} strokeWidth={1.75} />
          <Text size={13.5} lh={1.45} color={theme.colors.ink2} style={{ flex: 1 }}>
            {aiNote.text}
          </Text>
          <HomeSmallButton label={aiNote.open} onPress={onSort} />
        </View>
      ) : null}
      <HomeCard>
        <HomeCardHead icon={House} title={w.rooms.rooms} sub={roomsView?.sub} />
        {roomsView?.floors.map((f) => (
          <View key={f.key}>
            <View
              style={{
                flexDirection: 'row',
                alignItems: 'baseline',
                gap: 8,
                paddingHorizontal: 16,
                paddingVertical: 10,
                borderTopWidth: 1,
                borderTopColor: theme.colors.line,
              }}
            >
              <Text size={14} weight={700} style={{ flex: 1 }}>
                {f.name}
              </Text>
              <Text size={12.5} color={theme.colors.mut}>
                {f.line}
              </Text>
            </View>
            {f.rooms.map((r) => (
              <View
                key={r.room}
                accessible
                accessibilityLabel={[r.name, r.guessed, r.devices].filter(Boolean).join(', ')}
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: 8,
                  minHeight: 44,
                  paddingHorizontal: 16,
                  borderTopWidth: 1,
                  borderTopColor: theme.colors.line,
                }}
              >
                <Text size={14.5}>{r.name}</Text>
                {r.guessed ? <GuessedChip text={r.guessed} /> : null}
                <Text size={13.5} mono color={theme.colors.mut} style={{ marginLeft: 'auto' }}>
                  {r.devices}
                </Text>
              </View>
            ))}
          </View>
        ))}
      </HomeCard>
      <HomeCard>
        <HomeCardHead icon={CircleHelp} warn title={w.rooms.guesses} sub={guesses?.sub} />
        {guesses?.empty ? (
          <View style={{ padding: 16, borderTopWidth: 1, borderTopColor: theme.colors.line }}>
            <Text size={13.5} lh={1.45} color={theme.colors.mut}>
              {guesses.empty}
            </Text>
          </View>
        ) : null}
        {guesses?.rows.map((g) => (
          <View
            key={g.item}
            testID={`home-migrate-guess-${g.item}`}
            style={{
              flexDirection: 'row',
              gap: 12,
              paddingHorizontal: 16,
              paddingVertical: 14,
              borderTopWidth: 1,
              borderTopColor: theme.colors.line,
            }}
          >
            <RowGlyph icon={GUESS_ICONS[g.icon]} tone={g.checked ? 'ok' : null} />
            <View style={{ flex: 1, gap: 3 }}>
              <Text size={15} weight={600}>
                {g.title}
              </Text>
              {g.what ? <SplitText s={g.what} size={12.5} /> : null}
              <Text size={14} lh={1.5} color={theme.colors.ink2}>
                {g.says}
              </Text>
              <View
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: 10,
                  marginTop: 8,
                  flexWrap: 'wrap',
                }}
              >
                {g.checked ? (
                  <View
                    style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flex: 1, minHeight: 44 }}
                  >
                    <Check size={15} color={theme.colors.okText} strokeWidth={2} />
                    <Text size={13.5} weight={600} color={theme.colors.okText} style={{ flexShrink: 1 }}>
                      {g.checked.text}
                      {g.checked.small ? (
                        <Text size={12.5} weight={400} color={theme.colors.mut}>
                          {` ${g.checked.small}`}
                        </Text>
                      ) : null}
                    </Text>
                  </View>
                ) : g.actions === 'merge' ? (
                  <>
                    <View style={{ flex: 1 }}>
                      <HomeSmallButton
                        label={w.rooms.keepOne}
                        disabled={check.isPending}
                        onPress={() => check.mutate({ item: g.item, answer: 'right' }, { onError: fail })}
                      />
                    </View>
                    <View style={{ flex: 1 }}>
                      <HomeSmallButton
                        label={w.rooms.keepApart}
                        ghost
                        disabled={check.isPending}
                        onPress={() =>
                          check.mutate({ item: g.item, answer: 'keep_apart' }, { onError: fail })
                        }
                      />
                    </View>
                  </>
                ) : (
                  <View style={{ flex: 1 }}>
                    <Button
                      label={w.rooms.right}
                      variant="secondary"
                      icon={Check}
                      disabled={check.isPending}
                      accessibilityLabel={`${w.rooms.right}: ${g.title}`}
                      onPress={() => check.mutate({ item: g.item, answer: 'right' }, { onError: fail })}
                    />
                  </View>
                )}
                {g.device ? (
                  <View style={{ flex: g.checked ? 0 : 1 }}>
                    <HomeSmallButton
                      label={w.change}
                      ghost
                      accessibilityLabel={`${w.change}: ${g.title}`}
                      onPress={() => setChanging(changing === g.item ? null : g.item)}
                    />
                  </View>
                ) : null}
              </View>
              {changing === g.item && g.device ? (
                <View style={{ gap: 8, marginTop: 8 }}>
                  <Text size={13} weight={500} color={theme.colors.ink2}>
                    {w.rooms.pickRoom}
                  </Text>
                  <SelectField
                    label={w.rooms.pickRoom}
                    value={allRooms.find((r) => r.value === g.room)?.label ?? w.rooms.noRoom}
                    open
                    onPress={() => setChanging(null)}
                  />
                  <Choices
                    label={w.rooms.pickRoom}
                    value={g.room ?? ''}
                    options={[{ value: '', label: w.rooms.noRoom }, ...allRooms]}
                    onChange={(room) =>
                      place.mutate(
                        { device: g.device as string, room: room || null, item: g.item },
                        { onSuccess: () => setChanging(null), onError: fail },
                      )
                    }
                  />
                </View>
              ) : null}
            </View>
          </View>
        ))}
      </HomeCard>
      {match ? (
        <HomeCard>
          <HomeCardHead icon={GitCompareArrows} title={w.rooms.match} sub={w.rooms.matchSub} />
          <View
            style={{
              flexDirection: 'row',
              marginHorizontal: 16,
              marginBottom: 14,
              borderWidth: 1,
              borderColor: theme.colors.line,
              borderRadius: 12,
              overflow: 'hidden',
            }}
          >
            {[
              { key: 'bringIn', value: match.bringIn, label: w.rooms.mBringIn, warn: false },
              { key: 'guess', value: match.guess, label: w.rooms.mGuess, warn: true },
              { key: 'none', value: match.none, label: w.rooms.mNone, warn: false },
            ].map((s, i) => (
              <View
                key={s.key}
                accessible
                accessibilityLabel={`${s.value} ${s.label}`}
                style={{
                  flex: 1,
                  padding: 11,
                  gap: 3,
                  borderLeftWidth: i === 0 ? 0 : 1,
                  borderLeftColor: theme.colors.line,
                }}
              >
                <Text size={20} mono color={s.warn ? theme.colors.warnText : theme.colors.ink}>
                  {s.value}
                </Text>
                <Text size={12} lh={1.35} color={theme.colors.mut}>
                  {s.label}
                </Text>
              </View>
            ))}
          </View>
          {match.suggestions.slice(0, 2).map((sg) => (
            <View
              key={sg.value}
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                gap: 12,
                paddingHorizontal: 16,
                paddingVertical: 12,
                borderTopWidth: 1,
                borderTopColor: theme.colors.line,
              }}
            >
              <View style={{ flex: 1, gap: 2 }}>
                <Text size={14.5} weight={600}>
                  {sg.name}
                </Text>
                <SplitText s={splitEntity(`${sg.device} · ${w.rooms.suggested}`, sg.entity)} size={12.5} />
              </View>
              <HomeSmallButton
                label={w.rooms.useIt}
                accessibilityLabel={`${w.rooms.useIt}: ${sg.name}`}
                disabled={map.isPending}
                onPress={() => map.mutate([{ value: sg.value, entity: sg.entity }], { onError: fail })}
              />
            </View>
          ))}
          {match.suggestions.length ? (
            <View style={{ padding: 16, gap: 8, borderTopWidth: 1, borderTopColor: theme.colors.line }}>
              <HomeSmallButton
                label={w.rooms.oneByOne}
                ghost
                onPress={() => navigation.navigate('HomeMapping', { back: w.steps.rooms, homeBox: here.box })}
              />
              {match.allLabel ? (
                <Button
                  label={match.allLabel}
                  variant="secondary"
                  disabled={map.isPending}
                  onPress={() =>
                    map.mutate(
                      match.suggestions.map((sg) => ({ value: sg.value, entity: sg.entity })),
                      { onError: fail },
                    )
                  }
                />
              ) : null}
            </View>
          ) : null}
        </HomeCard>
      ) : null}
    </StepFrame>
  );
}

/** “1 guessed” on a room holding a guess nobody checked yet. */
function GuessedChip({ text }: { text: string }) {
  const theme = useTheme();
  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 4,
        paddingVertical: 2,
        paddingHorizontal: 8,
        borderRadius: 999,
        backgroundColor: tint(theme.colors.warn, 0.13),
      }}
    >
      <CircleHelp size={13} color={theme.colors.warnText} strokeWidth={2} />
      <Text size={12} weight={500} color={theme.colors.warnText}>
        {text}
      </Text>
    </View>
  );
}

/** `KNX 1/3/2`, `Shelly Plug S · 10.100.20.64`: where a device is, as Devices says it. */
function homeWhere(maker: string, where: string): string {
  const name = maker === 'knx' ? 'KNX' : maker.charAt(0).toUpperCase() + maker.slice(1);
  if (where.toLowerCase().startsWith(name.toLowerCase())) return where;
  return `${name} ${where}`;
}

function splitEntity(text: string, entity: string) {
  const at = text.indexOf('{entity}');
  if (at < 0) return { before: text, hole: '', after: '' };
  return { before: text.slice(0, at), hole: entity, after: text.slice(at + 8) };
}

/* Step 4: Shadow or Take over ----------------------------------------------------------------------------------- */

function ChooseStep({ ctx, m: mig, onTakeOver }: { ctx: MoveCtx; m: Migration; onTakeOver: () => void }) {
  const { here, o, w } = ctx;
  const theme = useTheme();
  const set = useHomeMigrationSet(here.app);
  const automations = homeMigrateHaAutomations(mig);
  const tick = (text: string) => (
    <View key={text} style={{ flexDirection: 'row', gap: 10 }}>
      <Check size={16} color={theme.colors.okText} strokeWidth={2} style={{ marginTop: 2 }} />
      <Text size={14} lh={1.5} color={theme.colors.ink2} style={{ flex: 1 }}>
        {text}
      </Text>
    </View>
  );
  return (
    <StepFrame ctx={ctx} step="choose" foot={<FootNote text={w.choose.foot} />}>
      <StepHead ctx={ctx} step="choose" title={w.choose.h1} lead={w.choose.lead} />
      <View
        testID="home-migrate-option-shadow"
        style={{
          borderWidth: 2,
          borderColor: theme.colors.ink,
          borderRadius: 16,
          backgroundColor: theme.colors.sf,
          padding: 16,
          gap: 12,
        }}
      >
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
          <HomeIconTile icon={Ear} />
          <Text size={20} weight={700} accessibilityRole="header" style={{ flex: 1 }}>
            {w.choose.shadow}
          </Text>
          <MoveChip tone="plain" text={w.choose.startHere} />
        </View>
        <Text size={14.5} lh={1.55} color={theme.colors.ink2}>
          {w.choose.shadowText}
        </Text>
        <View style={{ gap: 8 }}>
          {tick(w.choose.s1)}
          {tick(w.choose.s2(automations ?? 0))}
          {tick(w.choose.s3)}
          {tick(w.choose.s4)}
        </View>
        <Button
          label={w.choose.startShadow}
          size="lg"
          busy={set.isPending}
          onPress={() =>
            set.mutate({ do: 'shadow' }, { onError: (e) => toasts.show(homeMigrateProblemText(e, o)) })
          }
          style={{ marginTop: 4 }}
        />
      </View>
      <View
        testID="home-migrate-option-take_over"
        style={{
          borderWidth: 1,
          borderColor: theme.colors.line,
          borderRadius: 16,
          backgroundColor: theme.colors.sf,
          padding: 16,
          gap: 12,
        }}
      >
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
          <HomeIconTile icon={ArrowLeftRight} />
          <Text size={20} weight={700} accessibilityRole="header" style={{ flex: 1 }}>
            {w.choose.take}
          </Text>
        </View>
        <Text size={14.5} lh={1.55} color={theme.colors.ink2}>
          {w.choose.takeText}
        </Text>
        <View style={{ gap: 8 }}>
          {[w.choose.t1, w.choose.t2, w.choose.t3].map((t, i) => (
            <View key={t} style={{ flexDirection: 'row', gap: 10 }}>
              <View
                style={{
                  width: 20,
                  height: 20,
                  borderRadius: 10,
                  borderWidth: 1,
                  borderColor: theme.colors.line2,
                  alignItems: 'center',
                  justifyContent: 'center',
                  marginTop: 1,
                }}
              >
                <Text size={11} weight={600} mono color={theme.colors.ink2}>
                  {String(i + 1)}
                </Text>
              </View>
              <Text size={14} lh={1.5} color={theme.colors.ink2} style={{ flex: 1 }}>
                {t}
              </Text>
            </View>
          ))}
        </View>
        <View
          style={{
            flexDirection: 'row',
            gap: 10,
            padding: 12,
            borderRadius: 10,
            backgroundColor: tint(theme.colors.warn, 0.11),
          }}
        >
          <TriangleAlert size={15} color={theme.colors.warnText} strokeWidth={2} style={{ marginTop: 3 }} />
          <Text size={14} lh={1.5} color={theme.colors.ink2} style={{ flex: 1 }}>
            {w.choose.takeWarn}
          </Text>
        </View>
        <Button
          label={w.choose.take}
          variant="secondary"
          size="lg"
          disabled={!mig.takeOver}
          onPress={onTakeOver}
          style={{ marginTop: 4 }}
        />
      </View>
    </StepFrame>
  );
}
