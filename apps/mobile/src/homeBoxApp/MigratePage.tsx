/**
 * The move from Home Assistant on a Home box, on the phone (docs/decisions/home.md; the iPhone app's pictures in
 * `docs/design-handoff/home-migrate/`): which Home Assistant, Bring in, rooms and devices, then Shadow or Take over; Bring
 * in is in MigrateBringIn.tsx, Shadow as it goes and Take over in MigrateRun.tsx. A pushed page of the Home box: the app's bar says Back by the previous
 * step's name and Later at the right, and the step's one button stays at the bottom, full width. Where it stands lives
 * on the Home box, so any owner or admin leaves it with Later and finds it there again. A member reads why it isn't
 * theirs. What each screen says is the shared `@whombat/client/home-box-app`'s, as on the web.
 *
 * From Home API 2.22 (the familiar move-in, `docs/contracts/home-move-in.md`) Bring in reads the Home box's connection,
 * Home Assistant's folder through a Whombat of the person's, or both in one go, and says what it read; right after it,
 * the start screens come in (`MigrateFamiliar.tsx`) so the person can use Home before the longer check of rooms and
 * devices; Shadow only pauses control; and every later screen links to the start screens and to what still needs Home
 * Assistant (`MigrateStatus.tsx`). Older Home boxes keep the flow as it was.
 */
import {
  useHomeCompareMap,
  useHomeDevices,
  useHomeMapping,
  useHomeOverview,
} from '@whombat/client/home-box/react';
import {
  fillWords,
  type HomeMigratePickRow,
  type HomeMigratePickView,
  type HomeMigrateWords,
  type HomeMoveInAction,
  homeClearImportMayRun,
  homeClearImportSpoken,
  homeMigrateCanPreviewTakeOver,
  homeMigrateGuessesView,
  homeMigrateHaAutomations,
  homeMigrateMatchView,
  homeMigrateMayChangeHa,
  homeMigrateMayRun,
  homeMigratePickView,
  homeMigrateProblemText,
  homeMigrateRoomsView,
  homeMigrateScoreless,
  homeMigrateScreen,
  homeMigrateTokenLine,
  homeMigrateWords,
  homeMigrationSpoken,
  homeMoveAiShown,
  homeMoveAiWaiting,
  homeMoveInSpoken,
  homeMoveInWords,
  type Migration,
  type MoveAiPart,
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
  useHomeMoveRestart,
  useHomeReviewCheck,
} from '@whombat/client/home-box-app/react';
import { type ReactNode, useMemo, useState } from 'react';
import { View } from 'react-native';
import { toasts } from '../data/toast';
import { useI18n, useMobileT } from '../i18n';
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
  Check,
  CircleHelp,
  Ear,
  GitCompareArrows,
  GitMerge,
  House,
  Info,
  KeyRound,
  Layers,
  Lightbulb,
  type LucideIcon,
  RefreshCw,
  Sparkle,
  Thermometer,
  TriangleAlert,
} from '../ui/icons';
import { Button } from '../ui/primitives';
import { Touchable } from '../ui/Touchable';
import { HomeConnectionLine } from './ConnectionLine';
import type { HomeBoxHere } from './here';
import { useHomeBoxScope } from './here';
import { BringInSourcesStep, BringInStep } from './MigrateBringIn';
import { ClearImport } from './MigrateClear';
import { MoveInLinks, MoveInShadowScreen, StartsScreen } from './MigrateFamiliar';
import { ShadowScreen, TakeOverScreen } from './MigrateRun';
import { SortStep } from './MigrateSort';
import { StatusScreen } from './MigrateStatus';
import {
  FootNote,
  Kicker,
  type MoveCtx,
  MoveFrame,
  MoveTitle,
  RowGlyph,
  StepFrame,
  StepHead,
} from './migrateFrame';
import { MoveChip, SplitText, useMayMigrate, useMigrateWhombats } from './migrateParts';
import { Choices, Face, SelectField } from './parts';

/** A page of the familiar move-in over where the move stands (Home API 2.22): the start screens, or what still needs Home Assistant. */
export type MoveInShow = 'starts' | 'status' | 'restart' | 'clear';

export function HomeBoxMigratePage({
  back,
  take = false,
  pick = false,
  sort = false,
  show = null,
  onPicked,
  onSort = () => {},
  onShow = () => {},
}: {
  back?: string;
  take?: boolean;
  pick?: boolean;
  /** Sort it out shows (Home API 2.14, owners and admins). */
  sort?: boolean;
  /** A page of the familiar move-in shows over where the move stands (Home API 2.22). */
  show?: MoveInShow | null;
  /** Another Home Assistant was picked from Settings: the page goes on to where the move stands. */
  onPicked: () => void;
  /** Opens Sort it out (true) or leaves it for where the move stands (false). */
  onSort?: (open: boolean) => void;
  /** Opens a page of the familiar move-in, or leaves it (null). */
  onShow?: (show: MoveInShow | null) => void;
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
      show={show}
      onPicked={onPicked}
      onSort={onSort}
      onShow={onShow}
    />
  );
}

function Migrate({
  here,
  back,
  take,
  pick,
  sort: sortOpen,
  show,
  onPicked,
  onSort,
  onShow,
}: {
  here: HomeBoxHere;
  back: string;
  take: boolean;
  pick: boolean;
  sort: boolean;
  show: MoveInShow | null;
  onPicked: () => void;
  onSort: (open: boolean) => void;
  onShow: (show: MoveInShow | null) => void;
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
  const [checkStep, setCheckStep] = useState<'bring_in' | 'review' | null>(null);
  const leave = () =>
    navigation.canGoBack() ? navigation.goBack() : navigation.navigate('HomeBox', { box: here.box });
  // Sort it out, Home's AI answering the move's questions, is step 3 of 5 for owners and admins from Home API 2.14.
  const sort = can && here.state.phase === 'open' && homeMoveAiShown(here.state.api, here.role);
  const ctx: MoveCtx = { here, home: here.name, o, w, back, leave, sort };
  const set = useHomeMigrationSet(here.app);
  // The familiar move-in (Home API 2.22): its pages and Shadow without a score. Older Home boxes keep the flow as it was.
  const moveIn = can && here.state.phase === 'open' && homeMoveInSpoken(here.state.api);
  // Improve it with AI opens Sort it out with only dashboards ticked to begin with; the person may tick more.
  const [sortParts, setSortParts] = useState<readonly MoveAiPart[] | null>(null);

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
  if (
    show === 'clear' &&
    here.state.phase === 'open' &&
    homeClearImportSpoken(here.state.api) &&
    homeClearImportMayRun(here.role)
  )
    return (
      <ClearImport
        key={here.box}
        ctx={ctx}
        done={() => {
          toasts.show(homeMoveInWords(rawLocale).clear.done);
          onShow(null);
        }}
      />
    );
  const data = migration.data;
  if (!data)
    return (
      <MoveFrame ctx={ctx} onBack={leave}>
        <Kicker w={w} />
        {migration.isError ? <ErrorLine text={homeMigrateProblemText(migration.error, o)} /> : null}
      </MoveFrame>
    );
  if (moveIn && show === 'restart' && data.state !== 'not_started')
    return <Restart key={here.box} ctx={ctx} migration={data} done={() => onShow(null)} />;
  const screen = homeMigrateScreen(data);
  const showTakeOver =
    screen === 'take_over' || (takeOver && homeMigrateCanPreviewTakeOver(screen, data.takeOver, moveIn));
  // Change in Settings: another Home Assistant, then back to where the move stands; never while Home runs part of the
  // home, since Hand back must reach the Home Assistant it took over from.
  if (pick && screen !== 'home_assistant' && homeMigrateMayChangeHa(data))
    return <PickStep ctx={ctx} m={data} onPicked={onPicked} />;
  const fail = (e: unknown) => toasts.show(homeMigrateProblemText(e, o));
  // Where the move stands, by name: Back from the familiar move-in's pages goes there.
  const stands =
    screen === 'shadow'
      ? w.shadow.h1
      : showTakeOver
        ? w.takeOver.h1
        : screen === 'home_assistant'
          ? back
          : w.steps[screen];
  const links = moveIn ? (
    <MoveInLinks onStarts={() => onShow('starts')} onStatus={() => onShow('status')} />
  ) : null;
  if (moveIn && show === 'starts' && screen !== 'home_assistant')
    return (
      <StartsScreen
        ctx={ctx}
        backLabel={stands}
        onBack={() => onShow(null)}
        onReview={() => onShow(null)}
        onImprove={() => {
          onShow(null);
          if (!sort) return;
          setSortParts(['dashboards']);
          onSort(true);
        }}
      />
    );
  if (moveIn && show === 'status' && screen !== 'home_assistant') {
    // These are return visits. Opening or leaving a check must never restart an active move.
    if (checkStep) {
      const revisit = {
        ...ctx,
        after: homeMoveInWords(rawLocale).status.title,
        returnToStatus: () => setCheckStep(null),
      };
      if (checkStep === 'bring_in')
        return <BringInSourcesStep ctx={revisit} m={data} onBroughtIn={revisit.returnToStatus} />;
      return (
        <RoomsStep
          ctx={revisit}
          onSort={() => {
            setCheckStep(null);
            onShow(null);
            onSort(true);
          }}
        />
      );
    }
    const statusAction = (a: HomeMoveInAction) => {
      if (a.kind === 'bring_in' || a.kind === 'review') return setCheckStep(a.kind);
      onShow(null);
      if (a.kind === 'take_over') setTakeOver(data.takeOver !== null);
      else if (a.kind === 'check') navigation.navigate('HomeBox', { box: here.box, tab: 'automations' });
    };
    return (
      <StatusScreen
        ctx={ctx}
        backLabel={stands}
        onBack={() => onShow(null)}
        onAction={statusAction}
        onSort={() => {
          onShow(null);
          onSort(true);
        }}
      />
    );
  }
  if (showTakeOver && !(sort && sortOpen && moveIn))
    return (
      <TakeOverScreen
        ctx={ctx}
        m={data}
        onHandedBack={() => setTakeOver(false)}
        {...(links && { extra: links })}
      />
    );
  // Sort it out opens from Bring in's Continue, Rooms' Back, its notice or a link; the Home box's own step stays Rooms
  // and devices meanwhile, so leaving it there changes nothing.
  if (sort && sortOpen && screen !== 'home_assistant') {
    const closeSort = () => {
      setSortParts(null);
      onSort(false);
    };
    // Past Rooms and devices (Shadow's line, or a link), Back and Next go back to where the move stands, unchanged.
    const after =
      moveIn && showTakeOver
        ? w.takeOver.h1
        : screen === 'shadow'
          ? w.shadow.h1
          : screen === 'choose'
            ? w.steps.choose
            : undefined;
    return (
      <SortStep
        ctx={after ? { ...ctx, after } : ctx}
        m={data}
        {...(sortParts && { parts: sortParts })}
        onBack={() =>
          screen === 'bring_in' || after
            ? closeSort()
            : set.mutate({ do: 'step', step: 'bring_in' }, { onSuccess: closeSort, onError: fail })
        }
        onNext={() =>
          screen === 'bring_in'
            ? set.mutate({ do: 'step', step: 'rooms' }, { onSuccess: closeSort, onError: fail })
            : closeSort()
        }
      />
    );
  }
  // From 2.22, and wherever Shadow needs no good days, it only pauses control: no score, no week, no wait.
  if (screen === 'shadow')
    return moveIn || homeMigrateScoreless(data.shadow) ? (
      <MoveInShadowScreen
        shadow={data.shadow}
        ctx={ctx}
        onTakeOver={() => setTakeOver(true)}
        onSort={() => onSort(true)}
        {...(moveIn && { onStarts: () => onShow('starts'), onStatus: () => onShow('status') })}
      />
    ) : (
      <ShadowScreen ctx={ctx} m={data} onTakeOver={() => setTakeOver(true)} onSort={() => onSort(true)} />
    );
  switch (screen) {
    case 'home_assistant':
      return <PickStep ctx={ctx} m={data} />;
    case 'bring_in':
      return moveIn ? (
        <BringInSourcesStep ctx={ctx} m={data} onBroughtIn={() => onShow('starts')} />
      ) : (
        <BringInStep ctx={ctx} onSort={() => onSort(true)} />
      );
    case 'rooms':
      return <RoomsStep ctx={ctx} onSort={() => onSort(true)} links={links} />;
    default:
      return (
        <ChooseStep ctx={ctx} m={data} onTakeOver={() => setTakeOver(true)} moveIn={moveIn} links={links} />
      );
  }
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

/* Step 3: rooms and devices ------------------------------------------------------------------------------------- */

const GUESS_ICONS: Record<'room' | 'floor' | 'merge' | 'sensor' | 'note', LucideIcon> = {
  room: Lightbulb,
  floor: Layers,
  merge: GitMerge,
  sensor: Thermometer,
  note: Info,
};

function RoomsStep({
  ctx,
  onSort,
  links,
  onDone,
}: {
  ctx: MoveCtx;
  onSort: () => void;
  links?: ReactNode;
  onDone?: () => void;
}) {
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
            onPress={
              onDone ??
              ctx.returnToStatus ??
              (() => set.mutate({ do: 'step', step: 'choose' }, { onError: fail }))
            }
          />
        </>
      }
    >
      <StepHead ctx={ctx} step="rooms" title={w.rooms.h1} lead={w.rooms.lead} />
      {/* From 2.22 the start screens are in already: Home can be used while this check waits. */}
      {links ?? null}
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
          <HomeCardHead
            icon={GitCompareArrows}
            title={w.rooms.match}
            sub={here.state.phase === 'open' && homeMoveInSpoken(here.state.api) ? null : w.rooms.matchSub}
          />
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

function ChooseStep({
  ctx,
  m: mig,
  onTakeOver,
  moveIn = false,
  links,
}: {
  ctx: MoveCtx;
  m: Migration;
  onTakeOver: () => void;
  /** Home API 2.22: Shadow only pauses control, with no score and nothing to wait for. */
  moveIn?: boolean;
  links?: ReactNode;
}) {
  const { here, o, w } = ctx;
  const theme = useTheme();
  const { t } = useMobileT();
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
          {moveIn ? t('homeMoveIn.choose.shadowText') : w.choose.shadowText}
        </Text>
        <View style={{ gap: 8 }}>
          {tick(w.choose.s1)}
          {tick(w.choose.s2(automations ?? 0))}
          {tick(moveIn ? t('homeMoveIn.choose.s3') : w.choose.s3)}
          {tick(moveIn ? t('homeMoveIn.choose.s4') : w.choose.s4)}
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
            {moveIn ? t('homeMoveIn.choose.takeWarn') : w.choose.takeWarn}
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
      {links ?? null}
    </StepFrame>
  );
}

function Restart({ ctx, migration, done }: { ctx: MoveCtx; migration: Migration; done: () => void }) {
  const theme = useTheme();
  const flow = useHomeMoveRestart(ctx.here.app, migration, done, (e) =>
    toasts.show(homeMigrateProblemText(e, ctx.o)),
  );
  const mw = homeMoveInWords(ctx.o.locale);
  const words = mw.restart;
  const sort = (improve = false) => (ctx.sort ? flow.sort(improve) : flow.rooms());
  switch (flow.page) {
    case 'confirm':
      return (
        <MoveFrame
          ctx={ctx}
          onBack={ctx.leave}
          testID="home-migrate-restart-confirm"
          foot={
            <>
              <Button label={words.confirm} size="lg" busy={flow.pending} onPress={flow.begin} />
              <Button
                label={words.cancel}
                size="lg"
                variant="secondary"
                disabled={flow.pending}
                onPress={ctx.leave}
              />
            </>
          }
        >
          <Kicker w={ctx.w} />
          <MoveTitle title={words.title} lead={words.body} />
          <HomeCard>
            <View style={{ padding: 16, gap: 8 }}>
              <Text size={15} weight={600} lh={1.4}>
                {flow.canPick ? words.pick : words.locked}
              </Text>
              <Text size={14} color={theme.colors.ink2} lh={1.5}>
                {words.note}
              </Text>
            </View>
          </HomeCard>
        </MoveFrame>
      );
    case 'pick':
      return <PickStep ctx={ctx} m={migration} onPicked={flow.picked} />;
    case 'bring':
      return (
        <BringInSourcesStep
          ctx={{ ...ctx, stepBackLabel: flow.canPick ? ctx.w.steps.home_assistant : words.title }}
          m={migration}
          restart={{ back: flow.back }}
          onBroughtIn={flow.brought}
        />
      );
    case 'starts':
      return (
        <StartsScreen
          ctx={ctx}
          restart
          backLabel={ctx.w.steps.bring_in}
          onBack={flow.bring}
          onReview={() => sort()}
          onImprove={() => sort(true)}
        />
      );
    case 'sort':
      return (
        <SortStep
          ctx={{ ...ctx, stepBackLabel: mw.starts.title }}
          m={migration}
          onBack={flow.starts}
          onNext={flow.rooms}
          {...(flow.improve && { parts: ['dashboards'] as const })}
        />
      );
    case 'rooms':
      return <RoomsStep ctx={ctx} onSort={() => flow.sort()} onDone={flow.finish} />;
  }
}
