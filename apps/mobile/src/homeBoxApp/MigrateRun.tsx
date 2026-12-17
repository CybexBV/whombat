/**
 * The move from Home Assistant on the phone once the home is in (docs/decisions/home.md): Shadow as it goes on an older
 * Home box, with the day's score, the week and what differed; and Take over's three steps, each with Hand back, a room
 * opened to show what goes over and the rules a hold keeps back, and Hand back everything in a sheet that asks once. The
 * words are the shared views', as on the web.
 */
import { homeDifferenceView } from '@whombat/client/home-box';
import { useHomeCompare, useHomeCompareMarkRight, useHomeShadowWeek } from '@whombat/client/home-box/react';
import {
  fillWords,
  type HomeMigrateGroupView,
  type HomeMigratePairView,
  type HomeMigrateStageView,
  type HomeMigrateWords,
  homeMigrateGroupPairs,
  homeMigrateHandBackRows,
  homeMigrateProblemText,
  homeMigrateShadowView,
  homeMigrateTakeOverView,
  homeMoveAiOffer,
  type Migration,
} from '@whombat/client/home-box-app';
import {
  useHomeAssistantConnection,
  useHomeMigrationSet,
  useHomeMoveAi,
  useHomeMoveAiHolding,
  useHomeMoveAiProposals,
  useHomeRules,
} from '@whombat/client/home-box-app/react';
import { type ReactNode, useState } from 'react';
import { ActivityIndicator, View } from 'react-native';
import { toasts } from '../data/toast';
import { useAppNavigation } from '../navigation/hooks';
import { HomeCard, HomeCardHead, HomeSmallButton } from '../screens/homeBox/parts';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { tint } from '../ui/glanceColors';
import {
  ArrowDown,
  ArrowLeftRight,
  Check,
  CircleMinus,
  Clock,
  GitCompareArrows,
  Info,
  RefreshCw,
  ShieldCheck,
  Sparkle,
  TriangleAlert,
  Undo2,
} from '../ui/icons';
import { Button } from '../ui/primitives';
import { Sheet, SheetScrollView } from '../ui/sheet';
import { Touchable } from '../ui/Touchable';
import { Kicker, type MoveCtx, MoveFrame, MoveTitle } from './migrateFrame';
import { HaMark, MoveChip } from './migrateParts';

/* Shadow -------------------------------------------------------------------------------------------------------- */

export function ShadowScreen({
  ctx,
  m: mig,
  onTakeOver,
  onSort,
}: {
  ctx: MoveCtx;
  m: Migration;
  onTakeOver: () => void;
  /** Opens Sort it out, which the move's steps no longer lead to once Home listens. */
  onSort: () => void;
}) {
  const { here, o, w } = ctx;
  const theme = useTheme();
  const ai = useHomeMoveAi(here.app, !!ctx.sort);
  const proposals = useHomeMoveAiProposals(here.app, !!ctx.sort && ai.data?.state === 'ready');
  const offer = ctx.sort ? homeMoveAiOffer(ai.data, proposals.data, o) : null;
  const navigation = useAppNavigation();
  const week = useHomeShadowWeek(here.api);
  const ha = useHomeAssistantConnection(here.app);
  const compare = useHomeCompare(here.api);
  const right = useHomeCompareMarkRight(here.api);
  const set = useHomeMigrationSet(here.app);
  const view = homeMigrateShadowView(mig, week.data ?? null, ha.data ?? null, o);
  const fail = (e: unknown) => toasts.show(homeMigrateProblemText(e, o));
  // Compare, on the Home box's own pages: a day's report is read there.
  const toCompare = () => navigation.navigate('HomeBox', { box: here.box, tab: 'compare' });
  if (!view)
    return (
      <MoveFrame ctx={ctx} onBack={ctx.leave}>
        {null}
      </MoveFrame>
    );
  const open = (compare.data?.differences ?? [])
    .filter((d) => d.until === null && !d.homeWasRight)
    .slice(0, 3);
  return (
    <MoveFrame ctx={ctx} onBack={ctx.leave} testID="home-migrate-shadow">
      <View style={{ gap: 12 }}>
        <Kicker w={w} />
        <MoveTitle title={w.shadow.h1} lead={view.sub} />
        {view.takeNow ? (
          <Button
            label={w.shadow.takeNow}
            variant="secondary"
            icon={ArrowLeftRight}
            onPress={onTakeOver}
            style={{ marginTop: 4 }}
          />
        ) : null}
      </View>
      {offer ? (
        <View
          testID={`home-move-ai-note-${offer.key}`}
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
            {offer.text}
          </Text>
          <HomeSmallButton label={offer.open} onPress={onSort} />
        </View>
      ) : null}
      {view.ready ? (
        <View
          accessibilityRole="alert"
          testID="home-migrate-ready"
          style={{
            padding: 16,
            gap: 12,
            borderRadius: 16,
            borderWidth: 1,
            borderColor: tint(theme.colors.ok, 0.35),
            backgroundColor: tint(theme.colors.ok, 0.1),
          }}
        >
          <View style={{ flexDirection: 'row', gap: 12 }}>
            <OkTile />
            <View style={{ flex: 1, gap: 3 }}>
              <Text size={15.5} weight={600}>
                {view.ready.title}
              </Text>
              <Text size={13.5} lh={1.5} color={theme.colors.ink2}>
                {view.ready.line}
              </Text>
            </View>
          </View>
          <Button label={w.takeOver.take} onPress={onTakeOver} />
          <Button
            label={w.shadow.keep}
            variant="quiet"
            busy={set.isPending}
            onPress={() => set.mutate({ do: 'keep_listening' }, { onError: fail })}
          />
        </View>
      ) : null}
      <HomeCard>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap' }}>
          {view.tiles.map((t, i) => (
            <View
              key={t.key}
              testID={`home-migrate-tile-${t.key}`}
              accessible
              accessibilityLabel={[t.label, t.value, t.sub, t.link].filter(Boolean).join(', ')}
              style={{
                width: '50%',
                padding: 14,
                gap: 4,
                borderLeftWidth: i % 2 === 1 ? 1 : 0,
                borderTopWidth: i >= 2 ? 1 : 0,
                borderColor: theme.colors.line,
              }}
            >
              <Text size={10.5} weight={500} mono uppercase tracking={0.08} color={theme.colors.mut}>
                {t.label}
              </Text>
              <Text
                size={t.word ? 20 : 21}
                weight={t.word ? 700 : 500}
                mono={!t.word}
                tracking={-0.01}
                color={t.tone === 'ok' ? theme.colors.okText : theme.colors.ink}
              >
                {t.value}
              </Text>
              <Text size={12.5} lh={1.4} color={theme.colors.mut}>
                {t.sub}
                {t.link ? (
                  <Text size={12.5} lh={1.4} weight={600} color={theme.colors.warnText} onPress={toCompare}>
                    {`${t.sub ? ' · ' : ''}${t.link}`}
                  </Text>
                ) : null}
              </Text>
            </View>
          ))}
        </View>
      </HomeCard>
      {view.days.length ? (
        <HomeCard>
          <HomeCardHead icon={GitCompareArrows} title={w.shadow.week} sub={w.shadow.weekSub} />
          <View style={{ paddingHorizontal: 16, gap: 6 }} testID="home-migrate-week">
            {view.days.map((d) => (
              <Touchable
                key={d.day}
                onPress={toCompare}
                feedback="wash"
                ringRadius={10}
                accessibilityRole="button"
                accessibilityLabel={`${d.label}: ${d.score}, ${d.text}${d.small ? `, ${d.small}` : ''}`}
                style={{
                  minHeight: 44,
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: 10,
                  paddingHorizontal: 12,
                  paddingVertical: 8,
                  borderRadius: 10,
                  borderWidth: d.state === 'today' ? 1 : 0,
                  borderColor: theme.colors.line2,
                  backgroundColor: d.state === 'today' ? theme.colors.sf : theme.colors.sf2,
                }}
              >
                <Text size={13} color={theme.colors.ink2} style={{ width: 52 }}>
                  {d.label}
                </Text>
                <View style={{ flex: 1, height: 4, borderRadius: 2, backgroundColor: theme.colors.line }}>
                  <View
                    style={{
                      width: `${d.bar}%`,
                      height: 4,
                      borderRadius: 2,
                      backgroundColor:
                        d.state === 'today'
                          ? theme.colors.ink
                          : d.state === 'warn'
                            ? theme.colors.warn
                            : theme.colors.ok,
                    }}
                  />
                </View>
                <Text size={14} mono style={{ width: 62, textAlign: 'right' }}>
                  {d.score}
                </Text>
                <View style={{ width: 82, gap: 1 }}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                    {d.state === 'good' ? (
                      <Check size={13} color={theme.colors.okText} strokeWidth={2} />
                    ) : null}
                    {d.state === 'warn' ? (
                      <TriangleAlert size={13} color={theme.colors.warnText} strokeWidth={2} />
                    ) : null}
                    <Text
                      size={d.state === 'today' ? 11.5 : 13}
                      weight={d.state === 'today' ? 400 : 600}
                      color={
                        d.state === 'good'
                          ? theme.colors.okText
                          : d.state === 'warn'
                            ? theme.colors.warnText
                            : theme.colors.mut
                      }
                    >
                      {d.text}
                    </Text>
                  </View>
                  {d.small ? (
                    <Text size={11.5} color={theme.colors.mut}>
                      {d.small}
                    </Text>
                  ) : null}
                </View>
              </Touchable>
            ))}
          </View>
          <Text size={13} lh={1.5} color={theme.colors.mut} style={{ padding: 16 }}>
            {w.shadow.weekFoot}
          </Text>
        </HomeCard>
      ) : null}
      {open.length && !view.ready ? (
        <HomeCard>
          <HomeCardHead icon={TriangleAlert} warn title={w.shadow.explain} sub={w.shadow.explainSub} />
          {open.map((d) => {
            const dv = homeDifferenceView(d, o);
            return (
              <View key={d.id} style={{ paddingHorizontal: 16, paddingVertical: 12, gap: 10 }}>
                <View style={{ gap: 2 }}>
                  <Text size={14.5} weight={600}>
                    {d.place ? fillWords(w.shadow.difName, { name: d.name, place: d.place }) : d.name}
                  </Text>
                  <Text size={13} lh={1.45} color={theme.colors.mut}>
                    {fillWords(w.shadow.difWhat, {
                      home: dv.home,
                      ha: dv.homeAssistant,
                      time: clockOf(d.since, o),
                    })}
                  </Text>
                </View>
                <View style={{ flexDirection: 'row', gap: 10 }}>
                  <View style={{ flex: 1 }}>
                    <HomeSmallButton
                      label={w.shadow.homeRight}
                      disabled={right.isPending}
                      onPress={() => right.mutate(d.id, { onError: fail })}
                    />
                  </View>
                  <View style={{ flex: 1 }}>
                    <HomeSmallButton label={w.open} ghost onPress={toCompare} />
                  </View>
                </View>
              </View>
            );
          })}
        </HomeCard>
      ) : null}
      <HomeCard>
        <View style={{ flexDirection: 'row', gap: 12, padding: 16 }} testID="home-migrate-sent">
          <OkTile icon="shield" />
          <View style={{ flex: 1, gap: 3 }}>
            <Text size={15} weight={600}>
              {w.shadow.nothingSent}
            </Text>
            <Text size={14} lh={1.5} color={theme.colors.ink2}>
              {view.nothingSent}
            </Text>
          </View>
        </View>
      </HomeCard>
      <HomeCard>
        <View style={{ flexDirection: 'row', gap: 12, padding: 16 }}>
          <View style={{ width: 36, height: 36, alignItems: 'center', justifyContent: 'center' }}>
            <HaMark size={24} />
          </View>
          <View style={{ flex: 1, gap: 3 }}>
            <Text size={15} weight={600}>
              {w.shadow.ha}
            </Text>
            <Text size={14} lh={1.5} color={theme.colors.ink2}>
              {w.shadow.haLine}
            </Text>
            {view.haState ? (
              <View style={{ marginTop: 6 }}>
                <MoveChip tone={view.haState.tone} text={view.haState.text} />
              </View>
            ) : null}
          </View>
        </View>
      </HomeCard>
      {view.foot ? (
        <View style={{ flexDirection: 'row', gap: 8 }}>
          <Info size={16} color={theme.colors.mut} strokeWidth={1.75} style={{ marginTop: 2 }} />
          <Text size={13.5} lh={1.5} color={theme.colors.mut} style={{ flex: 1 }}>
            {view.foot}
          </Text>
        </View>
      ) : null}
    </MoveFrame>
  );
}

/** `11:50`, in the home's time. */
function clockOf(iso: string, o: MoveCtx['o']): string {
  return new Intl.DateTimeFormat(o.locale?.toLowerCase().startsWith('nl') ? 'nl-NL' : 'en-GB', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    ...(o.timeZone ? { timeZone: o.timeZone } : {}),
  }).format(new Date(iso));
}

/** A green tile: a check, or the shield of Nothing was sent. */
function OkTile({ icon = 'check' }: { icon?: 'check' | 'shield' }) {
  const theme = useTheme();
  const Icon = icon === 'shield' ? ShieldCheck : Check;
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{
        width: 36,
        height: 36,
        borderRadius: 10,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: tint(theme.colors.ok, 0.13),
      }}
    >
      <Icon size={18} color={theme.colors.okText} strokeWidth={1.9} />
    </View>
  );
}

/* Take over ----------------------------------------------------------------------------------------------------- */

type TakeWhat = { stage: 'control' } | { stage: 'room'; group: string } | { stage: 'energy' };

export function TakeOverScreen({
  ctx,
  m: mig,
  onHandedBack,
  extra,
}: {
  ctx: MoveCtx;
  m: Migration;
  onHandedBack: () => void;
  /** Home API 2.22: the links to the start screens and to what still needs Home Assistant. */
  extra?: ReactNode;
}) {
  const { here, home, o, w } = ctx;
  const theme = useTheme();
  const navigation = useAppNavigation();
  const set = useHomeMigrationSet(here.app);
  const [asking, setAsking] = useState(false);
  const [handingRooms, setHandingRooms] = useState(false);
  // A room opens to show its pairs; the first room ready to take over is open to begin with, as the design shows.
  const [opened, setOpened] = useState<string | null | undefined>(undefined);
  const rules = useHomeRules(here.app);
  // What the AI move holds back: a Home box without checks keeps those rules off when it takes their room over.
  const holding = useHomeMoveAiHolding(here.app, !!ctx.sort);
  const view = homeMigrateTakeOverView(mig, home, {
    ...o,
    role: here.role,
    rules: rules.data?.rules ?? null,
    holding,
  });
  if (!view)
    return (
      <MoveFrame ctx={ctx} onBack={ctx.leave}>
        {null}
      </MoveFrame>
    );
  const fail = (e: unknown) => toasts.show(homeMigrateProblemText(e, o));
  const busyWhat = set.isPending && set.variables && 'what' in set.variables ? set.variables.what : null;
  const take = (what: TakeWhat) => set.mutate({ do: 'take_over', what }, { onError: fail });
  const handBack = (what: { stage: 'room'; group: string } | { stage: 'energy' }) =>
    set.mutate({ do: 'hand_back', what }, { onError: fail });
  const rows = homeMigrateHandBackRows(mig, o);
  // Every room back to Home Assistant, one after another: the step's own Hand back once all are Home's.
  const handBackRooms = async () => {
    setHandingRooms(true);
    try {
      for (const g of mig.takeOver?.rooms.groups ?? [])
        if (g.state === 'taken')
          await set.mutateAsync({ do: 'hand_back', what: { stage: 'room', group: g.group } });
    } catch (e) {
      fail(e);
    } finally {
      setHandingRooms(false);
    }
  };
  const all = rules.data?.rules ?? [];
  const groups = mig.takeOver?.rooms.groups ?? [];
  const pairsOf = (group: string) => {
    const g = groups.find((x) => x.group === group);
    return g ? homeMigrateGroupPairs(g, all) : [];
  };
  const firstReady =
    view.rooms.state === 'now'
      ? (view.rooms.groups.find((g) => g.actions.includes('take'))?.group ?? null)
      : null;
  const open = opened === undefined ? firstReady : opened;
  const everything = () =>
    set.mutate(
      { do: 'hand_back', what: { stage: 'everything' } },
      {
        onSuccess: () => {
          setAsking(false);
          onHandedBack();
        },
        onError: fail,
      },
    );
  return (
    <MoveFrame ctx={ctx} onBack={ctx.leave} testID="home-migrate-take-over">
      <View style={{ gap: 12 }}>
        <Kicker w={w} />
        <MoveTitle title={w.takeOver.h1} lead={view.sub} />
      </View>
      {extra ?? null}
      {view.done ? (
        <View
          accessibilityRole="alert"
          testID="home-migrate-done"
          style={{
            flexDirection: 'row',
            gap: 12,
            padding: 16,
            borderRadius: 16,
            borderWidth: 1,
            borderColor: tint(theme.colors.ok, 0.35),
            backgroundColor: tint(theme.colors.ok, 0.1),
          }}
        >
          <OkTile />
          <View style={{ flex: 1, gap: 3 }}>
            <Text size={15.5} weight={600}>
              {view.done.title}
            </Text>
            <Text size={13.5} lh={1.5} color={theme.colors.ink2}>
              {view.done.line}
            </Text>
          </View>
        </View>
      ) : null}
      <Stage
        s={view.control}
        w={w}
        stage="control"
        onTake={() => take({ stage: 'control' })}
        onHandBack={() => setAsking(true)}
        busy={set.isPending && busyWhat?.stage === 'control'}
      />
      <Stage s={view.rooms} w={w} stage="rooms" onHandBack={() => void handBackRooms()} busy={handingRooms}>
        {view.rooms.progress ? (
          <View
            accessible
            accessibilityRole="progressbar"
            accessibilityLabel={view.rooms.progress.label}
            style={{ flexDirection: 'row', gap: 3, height: 6, marginTop: 4 }}
          >
            {(
              [
                ['taken', theme.colors.ok],
                ['look', theme.colors.warn],
                ['busy', theme.colors.ink],
                ['ready', theme.colors.line2],
              ] as const
            ).map(([k, color]) =>
              view.rooms.progress?.[k] ? (
                <View
                  key={k}
                  style={{ flex: view.rooms.progress[k], height: 6, borderRadius: 3, backgroundColor: color }}
                />
              ) : null,
            )}
          </View>
        ) : null}
        {view.rooms.groups.length ? (
          <View
            style={{
              marginTop: 8,
              borderWidth: 1,
              borderColor: theme.colors.line,
              borderRadius: 12,
              overflow: 'hidden',
            }}
          >
            {view.rooms.groups.map((g, i) => (
              <GroupRow
                key={g.group}
                g={g}
                first={i === 0}
                w={w}
                disabled={view.rooms.state === 'wait' || set.isPending}
                pending={set.isPending && busyWhat?.stage === 'room' && busyWhat.group === g.group}
                onTake={() => take({ stage: 'room', group: g.group })}
                onHandBack={() => handBack({ stage: 'room', group: g.group })}
                pairs={pairsOf(g.group)}
                open={open === g.group}
                onToggle={() => setOpened(open === g.group ? null : g.group)}
              />
            ))}
            {view.rooms.foot ? (
              <Text
                size={13}
                lh={1.5}
                color={theme.colors.mut}
                style={{ padding: 12, borderTopWidth: 1, borderTopColor: theme.colors.line }}
              >
                {view.rooms.foot}
              </Text>
            ) : null}
          </View>
        ) : null}
        {view.rooms.allTaken ? (
          <View style={{ marginTop: 8, gap: 8 }}>
            <View style={{ flexDirection: 'row', gap: 6 }}>
              <Check size={14} color={theme.colors.okText} strokeWidth={2} style={{ marginTop: 3 }} />
              <Text size={13.5} lh={1.5} color={theme.colors.okText} style={{ flex: 1 }}>
                {view.rooms.allTaken}
              </Text>
            </View>
            <HomeSmallButton
              label={w.takeOver.rooms.openSwitch}
              ghost
              onPress={() =>
                navigation.navigate('HomeSwitchOver', { back: w.takeOver.h1, homeBox: here.box })
              }
            />
          </View>
        ) : null}
      </Stage>
      <Stage
        s={view.energy}
        w={w}
        stage="energy"
        onTake={() => take({ stage: 'energy' })}
        onHandBack={() => handBack({ stage: 'energy' })}
        busy={set.isPending && busyWhat?.stage === 'energy'}
      />
      {view.everything ? (
        <HomeCard>
          <View style={{ padding: 16, gap: 12 }}>
            <Text size={14} lh={1.5} color={theme.colors.ink2}>
              {w.takeOver.everythingLine}
            </Text>
            <Button
              label={w.takeOver.everything}
              variant="secondary"
              icon={Undo2}
              onPress={() => setAsking(true)}
            />
          </View>
        </HomeCard>
      ) : null}
      <Sheet visible={asking} onClose={() => setAsking(false)} label={w.handBack.title} surface="sf">
        <SheetScrollView>
          <View
            style={{ paddingHorizontal: 16, paddingBottom: 12, gap: 14 }}
            testID="home-migrate-hand-back-sheet"
          >
            <Text size={21} weight={700} lh={1.3} tracking={-0.01} accessibilityRole="header">
              {w.handBack.title}
            </Text>
            <Text size={14.5} lh={1.55} color={theme.colors.ink2}>
              {w.handBack.text}
            </Text>
            <View
              style={{ borderWidth: 1, borderColor: theme.colors.line, borderRadius: 12, overflow: 'hidden' }}
            >
              {rows.map((r, i) => (
                <View
                  key={r.key}
                  accessible
                  accessibilityLabel={`${r.name}: ${r.what}`}
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: 10,
                    minHeight: 44,
                    paddingHorizontal: 14,
                    borderTopWidth: i === 0 ? 0 : 1,
                    borderTopColor: theme.colors.line,
                  }}
                >
                  <Text size={14.5} weight={600} style={{ flex: 1 }}>
                    {r.name}
                  </Text>
                  <Text size={13} color={theme.colors.mut}>
                    {r.what}
                  </Text>
                </View>
              ))}
            </View>
            <Button
              label={set.isPending ? w.handBack.busy : w.takeOver.everything}
              size="lg"
              busy={set.isPending}
              accessibilityLabel={`${w.takeOver.everything}: ${w.handBack.title}`}
              onPress={everything}
            />
            <Button label={w.cancel} variant="secondary" size="lg" onPress={() => setAsking(false)} />
          </View>
        </SheetScrollView>
      </Sheet>
    </MoveFrame>
  );
}

/** One of Take over's three steps: its number (a check once done), title, state, its own button, and what it does. */
function Stage({
  s,
  w,
  stage,
  onTake,
  onHandBack,
  busy = false,
  children,
}: {
  s: HomeMigrateStageView;
  w: HomeMigrateWords;
  stage: 'control' | 'rooms' | 'energy';
  onTake?: () => void;
  onHandBack?: () => void;
  busy?: boolean;
  children?: ReactNode;
}) {
  const theme = useTheme();
  const done = s.state === 'done';
  const now = s.state === 'now';
  const button =
    s.action === 'take' ? (
      <View testID={`home-migrate-take-${stage}`}>
        {now && !s.ownerOnly ? (
          <Button
            label={w.takeOver.take}
            busy={busy}
            disabled={s.busy}
            accessibilityLabel={`${w.takeOver.take}: ${s.title}`}
            onPress={() => onTake?.()}
            style={{ paddingHorizontal: 16 }}
          />
        ) : (
          <HomeSmallButton
            label={w.takeOver.take}
            accessibilityLabel={`${w.takeOver.take}: ${s.title}`}
            disabled={s.ownerOnly || s.state === 'wait' || s.busy || busy}
            onPress={onTake}
          />
        )}
      </View>
    ) : s.action === 'hand_back' ? (
      <View testID={`home-migrate-hand-back-${stage}`}>
        <Button
          label={w.takeOver.handBack}
          variant="secondary"
          icon={Undo2}
          busy={busy}
          disabled={s.busy}
          accessibilityLabel={`${w.takeOver.handBack}: ${s.title}`}
          onPress={() => onHandBack?.()}
          style={{ paddingHorizontal: 14 }}
        />
      </View>
    ) : null;
  return (
    <View
      testID={`home-migrate-stage-${stage}-${s.state}`}
      style={{
        flexDirection: 'row',
        gap: 12,
        padding: 16,
        borderRadius: 16,
        borderWidth: 1,
        borderColor: theme.colors.line,
        backgroundColor: theme.colors.sf,
      }}
    >
      <View
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        style={{
          width: 26,
          height: 26,
          borderRadius: 13,
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: done ? theme.colors.ok : now ? theme.colors.ink : 'transparent',
          borderWidth: done || now ? 0 : 1,
          borderColor: theme.colors.line2,
        }}
      >
        {done ? (
          <Check size={15} color={theme.colors.btnfg} strokeWidth={2.4} />
        ) : (
          <Text size={12} weight={600} mono color={now ? theme.colors.btnfg : theme.colors.mut}>
            {String(s.n)}
          </Text>
        )}
      </View>
      <View style={{ flex: 1, gap: 6 }}>
        <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 10 }}>
          <View style={{ flex: 1, gap: 4 }}>
            <Text size={11} weight={500} mono uppercase tracking={0.08} color={theme.colors.mut}>
              {fillWords(w.takeOver.step, { n: String(s.n) })}
            </Text>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <Text
                size={17}
                weight={700}
                lh={1.3}
                color={s.state === 'wait' ? theme.colors.ink2 : theme.colors.ink}
                accessibilityRole="header"
              >
                {s.title}
              </Text>
              {s.chip ? <MoveChip tone={s.chip.tone} text={s.chip.text} busy={s.chip.busy} /> : null}
            </View>
          </View>
          {stage === 'rooms' ? null : button}
        </View>
        {stage === 'rooms' && button ? <View style={{ alignSelf: 'flex-start' }}>{button}</View> : null}
        <Text size={14} lh={1.55} color={theme.colors.ink2}>
          {s.text}
        </Text>
        {children}
      </View>
    </View>
  );
}

/** A room (or the whole home) in Take over: its state, its buttons, and when open what goes over in it. */
function GroupRow({
  g,
  first,
  w,
  disabled,
  pending,
  onTake,
  onHandBack,
  pairs,
  open,
  onToggle,
}: {
  g: HomeMigrateGroupView;
  first: boolean;
  w: HomeMigrateWords;
  disabled: boolean;
  pending: boolean;
  onTake: () => void;
  onHandBack: () => void;
  pairs: readonly HomeMigratePairView[];
  open: boolean;
  onToggle: () => void;
}) {
  const theme = useTheme();
  const shown = open && pairs.length > 0;
  const color =
    g.tone === 'ok' ? theme.colors.okText : g.tone === 'warn' ? theme.colors.warnText : theme.colors.mut;
  const LineIcon =
    g.tone === 'ok'
      ? Check
      : g.tone === 'warn'
        ? TriangleAlert
        : g.actions.length === 0 && g.state === 'ready'
          ? CircleMinus
          : Clock;
  return (
    <View
      testID={`home-migrate-group-${g.group}-${g.state}`}
      style={{
        padding: 12,
        gap: 10,
        borderTopWidth: first ? 0 : 1,
        borderTopColor: theme.colors.line,
        backgroundColor: shown ? theme.colors.sf2 : 'transparent',
      }}
    >
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
        <Touchable
          onPress={pairs.length ? onToggle : undefined}
          disabled={!pairs.length}
          feedback="fade"
          ringRadius={8}
          accessibilityRole={pairs.length ? 'button' : 'text'}
          accessibilityState={pairs.length ? { expanded: shown } : undefined}
          accessibilityLabel={`${g.name}, ${g.line}`}
          accessibilityHint={pairs.length ? fillWords(w.takeOver.rooms.pairs, { group: g.name }) : undefined}
          style={{ flex: 1, gap: 3, minHeight: 44, justifyContent: 'center' }}
        >
          <Text size={14.5} weight={600}>
            {g.name}
          </Text>
          <View style={{ flexDirection: 'row', gap: 5 }}>
            {g.busy ? (
              <ActivityIndicator
                size="small"
                color={color}
                style={{ transform: [{ scale: 0.6 }], marginTop: -2 }}
              />
            ) : (
              <LineIcon size={13} color={color} strokeWidth={2} style={{ marginTop: 2 }} />
            )}
            <Text size={12.5} lh={1.45} color={color} style={{ flex: 1 }}>
              {g.line}
            </Text>
          </View>
        </Touchable>
        {g.busy ? (
          <HomeSmallButton label={g.busy === 'take' ? w.takeOver.take : w.takeOver.handBack} disabled />
        ) : null}
        {g.actions.includes('take') && !g.actions.includes('try_again') ? (
          <View testID={`home-migrate-take-group-${g.group}`}>
            {shown ? (
              <Button
                label={w.takeOver.take}
                busy={pending}
                disabled={disabled}
                accessibilityLabel={`${w.takeOver.take}: ${g.name}`}
                onPress={onTake}
                style={{ paddingHorizontal: 14 }}
              />
            ) : (
              <HomeSmallButton
                label={w.takeOver.take}
                accessibilityLabel={`${w.takeOver.take}: ${g.name}`}
                disabled={disabled}
                onPress={onTake}
              />
            )}
          </View>
        ) : null}
        {g.actions.includes('hand_back') && g.state !== 'needs_look' ? (
          <View testID={`home-migrate-hand-back-group-${g.group}`}>
            <Button
              label={w.takeOver.handBack}
              variant="secondary"
              icon={Undo2}
              disabled={disabled}
              accessibilityLabel={`${w.takeOver.handBack}: ${g.name}`}
              onPress={onHandBack}
              style={{ paddingHorizontal: 12 }}
            />
          </View>
        ) : null}
      </View>
      {g.actions.includes('try_again') ? (
        <View style={{ flexDirection: 'row', gap: 10 }}>
          <View style={{ flex: 1 }}>
            <Button
              label={w.takeOver.tryAgain}
              variant="secondary"
              icon={RefreshCw}
              disabled={disabled}
              accessibilityLabel={`${w.takeOver.tryAgain}: ${g.name}`}
              onPress={onTake}
            />
          </View>
          {g.actions.includes('hand_back') ? (
            <View style={{ flex: 1 }}>
              <HomeSmallButton
                label={w.takeOver.handBack}
                ghost
                accessibilityLabel={`${w.takeOver.handBack}: ${g.name}`}
                disabled={disabled}
                onPress={onHandBack}
              />
            </View>
          ) : null}
        </View>
      ) : null}
      {shown ? (
        <View style={{ gap: 8 }} testID={`home-migrate-pairs-${g.group}`}>
          {pairs.map((p) => (
            <View
              key={p.key}
              style={{
                padding: 12,
                gap: 3,
                borderRadius: 10,
                borderWidth: 1,
                borderColor: theme.colors.line,
                backgroundColor: theme.colors.sf,
              }}
            >
              <Text size={13.5} weight={600}>
                {p.ha}
              </Text>
              <Text size={11.5} mono color={theme.colors.mut}>
                {p.entity}
              </Text>
              <Text size={12} color={theme.colors.mut}>
                {w.takeOver.rooms.goesOff}
              </Text>
              <ArrowDown size={14} color={theme.colors.mut} strokeWidth={1.9} style={{ marginVertical: 3 }} />
              <Text size={13.5} weight={600}>
                {p.name}
              </Text>
              <Text size={13} lh={1.5} color={theme.colors.ink2}>
                {p.says}
              </Text>
            </View>
          ))}
        </View>
      ) : null}
    </View>
  );
}
