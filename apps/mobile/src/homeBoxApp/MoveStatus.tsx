/**
 * What still needs Home Assistant on the phone, one page: what it still runs and what only it reaches, each with why;
 * Home's AI where it is set up on the Home box, its suggestions in place; Bring in again; and, for the owner, Start
 * over (a preview in a sheet, clearing what was brought in, then Connect). Where the Home box offers them to this
 * person, tabs beside that view show Home Assistant's automations one by one, its entries by what each needs, and its
 * maintenance jobs.
 */
import { useQueryClient } from '@tanstack/react-query';
import { homeWhereFrom } from '@whombat/client/home-box';
import { useHomeDevices } from '@whombat/client/home-box/react';
import {
  type HomeMoveSuggestion,
  homeChannelSetupOffered,
  homeDiscoverySpoken,
  homeEntitiesWords,
  homeLedgerWords,
  homeMaintenanceReviewWords,
  homeMoveAiShown,
  homeMoveAiView,
  homeMoveFill,
  homeMoveGuessedHead,
  homeMoveGuessView,
  homeMoveStartOverView,
  homeMoveStillRows,
  homeMoveStillView,
  homeMoveSuggestion,
  migrationDependencies,
  migrationReadinessWords,
  type Proposal,
} from '@whombat/client/home-box-app';
import {
  useHomeImportReview,
  useHomeMoveAi,
  useHomeMoveAiCancel,
  useHomeMoveAiDecide,
  useHomeMoveAiProposals,
  useHomeMoveAiStart,
  useHomeMoveBroughtIn,
  useHomeMoveReach,
  useHomeMoveStartOver,
} from '@whombat/client/home-box-app/react';
import { type ReactNode, useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, View } from 'react-native';
import { toasts } from '../data/toast';
import { useAppNavigation } from '../navigation/appNavigation';
import { HomeCard } from '../screens/homeBox/parts';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { tint } from '../ui/glanceColors';
import {
  Check,
  ChevronDown,
  Cloud,
  Download,
  Lightbulb,
  type LucideIcon,
  Plus,
  Radio,
  RefreshCw,
  RotateCcw,
  Sparkles,
  TriangleAlert,
  Undo2,
  Zap,
} from '../ui/icons';
import { Button } from '../ui/primitives';
import { Sheet, SheetScrollView } from '../ui/sheet';
import { Touchable } from '../ui/Touchable';
import { Pill } from './HomeChoices';
import { EntitiesBody, entitiesOffered } from './MigrateEntities';
import { type LedgerActs, LedgerBody, ledgerOffered } from './MigrateLedger';
import { MaintenanceBody, maintenanceOffered } from './MigrateMaintenance';
import { useMoveStatusShowing } from './moveAiDone';
import { MoveFrame } from './moveFrame';
import { MoveCard, MoveChip, type MoveCtx, MoveHead, MoveLink, MoveNote } from './moveParts';

/** How often the page reads Home's AI again while it looks. */
const AI_POLL_MS = 5_000;

const isMoveAi = (key: readonly unknown[]) =>
  key.some(
    (k) =>
      !!k &&
      typeof k === 'object' &&
      ((k as { call?: unknown }).call === 'move.ai' ||
        (k as { call?: unknown }).call === 'move.ai.proposals'),
  );

/** The views of the page: what still needs Home Assistant, then each automation, each entry and the maintenance jobs. */
export type MoveStatusView = 'things' | 'automations' | 'entries' | 'maintenance';

/** The views this person may open on this Home box, in order; the first is always there. */
export function moveStatusViews(ctx: MoveCtx): MoveStatusView[] {
  return [
    'things',
    ...(ledgerOffered(ctx) ? (['automations'] as const) : []),
    ...(entitiesOffered(ctx) ? (['entries'] as const) : []),
    ...(maintenanceOffered(ctx) ? (['maintenance'] as const) : []),
  ];
}

export function StatusScreen({ ctx }: { ctx: MoveCtx }) {
  const { here, o, w, m: mig } = ctx;
  const qc = useQueryClient();
  const navigation = useAppNavigation();
  useMoveStatusShowing(here.box);
  const reachRead = useHomeMoveReach(here.app);
  const reach = reachRead.isError ? null : (reachRead.data ?? null);
  const guide = migrationReadinessWords(o.locale);
  const dependencies = useMemo(() => migrationDependencies(mig, reach, o), [mig, reach, o]);
  const [shownItems, setShownItems] = useState(3);
  const moreItems = dependencies.items.length - shownItems;
  const broughtIn = useHomeMoveBroughtIn(here.app).data ?? null;
  const ai = useHomeMoveAi(here.app).data ?? null;
  const ready = ai?.state === 'ready';
  const proposals = useHomeMoveAiProposals(here.app, ready);
  const running = ai?.state === 'running';
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(
      () => void qc.invalidateQueries({ predicate: (q) => isMoveAi(q.queryKey) }),
      AI_POLL_MS,
    );
    return () => clearInterval(timer);
  }, [running, qc]);
  const items = ready ? (proposals.data?.items ?? []) : [];
  const shown = homeMoveAiShown(mig, items);
  const view = homeMoveStillView(mig, reach, broughtIn, ready ? items : null, ctx.role, ctx.owner, o);
  // Until the suggestions are read nothing is said of them; a failed read says so, with Try again.
  const aiView = homeMoveAiView(
    ai,
    !ready ? null : proposals.data ? shown.all : proposals.isError ? 'failed' : 'reading',
    ctx.owner,
    o,
  );
  const answers = shown.answers;
  const [all, setAll] = useState(false);
  const [startOver, setStartOver] = useState(false);
  const openConnectors = () =>
    navigation.navigate('HomeBoxSettings', {
      box: here.box,
      section: 'connectors',
      back: view.title,
    });
  const canDiscover = here.powers.setUp && here.state.phase === 'open' && homeDiscoverySpoken(here.state.api);
  // A row with a suggestion is never folded away: Accept all takes only what the page shows.
  const rows = homeMoveStillRows(view.ha.rows, all);
  const more = view.ha.rows.length - rows.length;
  // The chosen view belongs to the Home box it was chosen on, and one the box doesn't offer this person (an older box,
  // a member, another Home) falls back to the first.
  const views = moveStatusViews(ctx);
  const [chosen, setChosen] = useState<{ box: string; view: MoveStatusView }>({
    box: here.box,
    view: 'things',
  });
  const tab = chosen.box === here.box && views.includes(chosen.view) ? chosen.view : 'things';
  const show = (v: MoveStatusView) => setChosen({ box: here.box, view: v });
  // A ledger row's next step opens a page that exists: Bring in, Brought in's guesses, the routines, a device Home
  // found, or the AI's suggestions on the first view. Where one isn't at hand here the row doesn't offer it.
  const acts: LedgerActs = {
    bringIn: () => ctx.go({ step: 'bring_in' }),
    guesses: () => ctx.go({ step: 'brought_in' }),
    ...(here.state.phase === 'open' && homeChannelSetupOffered(here.state.api, here.role)
      ? { channels: () => navigation.navigate('HomeBoxChannels', { box: here.box, back: view.title }) }
      : {}),
    routines: () => navigation.navigate('HomeBox', { box: here.box, tab: 'automations' }),
    ...(canDiscover ? { addDevice: openConnectors } : {}),
    ...(aiView ? { suggestions: () => show('things') } : {}),
  };

  return (
    <MoveFrame w={w} bar={{ back: w.back, onBack: () => ctx.go({}), later: null }} testID="home-move-status">
      <MoveHead kick={w.kick} title={view.title} sub={view.sub} lead={view.lead} />
      {views.length > 1 ? <Views ctx={ctx} views={views} shown={tab} onShow={show} /> : null}
      {tab === 'automations' ? (
        <LedgerBody ctx={ctx} acts={acts} />
      ) : tab === 'entries' ? (
        <EntitiesBody key={here.box} ctx={ctx} />
      ) : tab === 'maintenance' ? (
        <MaintenanceBody key={here.box} ctx={ctx} />
      ) : (
        <>
          <MoveCard icon={Radio} title={guide.things} sub={dependencies.lines[0]} testID="home-move-reach">
            {reachRead.isPending ? (
              <View style={{ paddingHorizontal: 16, paddingBottom: 14 }}>
                <ActivityIndicator size="small" />
              </View>
            ) : null}
            {!reach && reachRead.isError ? (
              <StillRow icon={TriangleAlert} first text={w.still.reachUnread} testID="home-move-reach-unread">
                <Button
                  label={w.tryAgain}
                  variant="secondary"
                  icon={RefreshCw}
                  busy={reachRead.isFetching}
                  onPress={() => void reachRead.refetch()}
                  style={{ alignSelf: 'flex-start', paddingHorizontal: 14 }}
                />
              </StillRow>
            ) : null}
            {dependencies.lines.length > 1 ? (
              <StillRow icon={Radio} first text={dependencies.lines.slice(1).join(' ')} />
            ) : null}
            {views.includes('automations') ? (
              <View style={{ paddingHorizontal: 16, paddingBottom: 10 }}>
                <Button label={guide.open} variant="secondary" onPress={() => show('automations')} />
              </View>
            ) : null}
            {dependencies.items.slice(0, shownItems).map((r) => (
              <StillRow
                key={r.key}
                icon={r.cloud ? Cloud : Radio}
                first={false}
                title={r.name}
                text={r.line}
                testID={r.cloud ? 'home-move-reach-cloud' : 'home-move-reach-devices'}
              >
                {r.review ? (
                  <Button
                    label={homeLedgerWords(o.locale).next.review_guess}
                    variant="secondary"
                    onPress={() => ctx.go({ step: 'brought_in' })}
                  />
                ) : r.connector && canDiscover ? (
                  <Button
                    label={w.still.connector}
                    variant="secondary"
                    icon={Plus}
                    onPress={openConnectors}
                    style={{ alignSelf: 'flex-start', paddingHorizontal: 14 }}
                  />
                ) : null}
              </StillRow>
            ))}
            {moreItems > 0 ? (
              <View style={{ paddingHorizontal: 16, paddingBottom: 6 }}>
                <MoveLink
                  label={view.more(Math.min(moreItems, 20))}
                  icon={ChevronDown}
                  before
                  onPress={() => setShownItems((n) => n + 20)}
                />
              </View>
            ) : null}
          </MoveCard>
          {aiView ? (
            <Ai
              ctx={ctx}
              view={aiView}
              run={ai?.run?.id ?? null}
              reread={() => void proposals.refetch()}
              rereading={proposals.isFetching}
            />
          ) : null}
          <MoveCard icon="ha" title={view.ha.title} sub={view.ha.sub || null} testID="home-move-still-runs">
            {dependencies.staysNote ? <StillRow icon={Radio} first text={dependencies.staysNote} /> : null}
            {rows.map((r, i) => (
              <StillRow
                key={r.key}
                icon={r.kind === 'scene' ? Sparkles : Zap}
                first={i === 0}
                title={r.name}
                where={r.where}
                ai={r.stays}
                testID={`home-move-still-${r.entity}`}
              >
                {r.suggestions.length ? (
                  <View style={{ gap: 8 }}>
                    {r.suggestions.map((s) => (
                      <Suggestion key={s.id} ctx={ctx} s={s} />
                    ))}
                  </View>
                ) : null}
              </StillRow>
            ))}
            {more > 0 ? (
              <View style={{ paddingHorizontal: 16, paddingBottom: 6 }}>
                <MoveLink label={view.more(more)} icon={ChevronDown} before onPress={() => setAll(true)} />
              </View>
            ) : null}
          </MoveCard>
          {answers.length ? <Guessed ctx={ctx} answers={answers} /> : null}
        </>
      )}
      <HomeCard>
        <EndRow line={view.again.line}>
          <Button
            label={view.again.label}
            variant="secondary"
            icon={Download}
            onPress={() => ctx.go({ step: 'bring_in' })}
          />
        </EndRow>
        {ctx.role === 'owner' ? (
          <EndRow line={view.startOver.line} divided>
            <Button
              label={view.startOver.label}
              variant="secondary"
              icon={RotateCcw}
              onPress={() => setStartOver(true)}
            />
          </EndRow>
        ) : null}
      </HomeCard>
      {startOver ? <StartOver ctx={ctx} onClose={() => setStartOver(false)} /> : null}
    </MoveFrame>
  );
}

/**
 * The page's views as tabs: what still needs Home Assistant, then the automations, the entries and the maintenance jobs
 * this person may open on this Home box.
 */
function Views({
  ctx,
  views,
  shown,
  onShow,
}: {
  ctx: MoveCtx;
  views: readonly MoveStatusView[];
  shown: MoveStatusView;
  onShow: (v: MoveStatusView) => void;
}) {
  const { o } = ctx;
  const lw = homeLedgerWords(o.locale);
  const labels: Record<MoveStatusView, string> = {
    things: lw.views.things,
    automations: lw.views.automations,
    entries: homeEntitiesWords(o.locale).view,
    maintenance: homeMaintenanceReviewWords(o.locale).view,
  };
  return (
    <View
      accessibilityRole="tablist"
      accessibilityLabel={lw.views.label}
      style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: 8 }}
      testID="home-move-status-views"
    >
      {views.map((v) => (
        <Pill
          key={v}
          label={labels[v]}
          role="tab"
          chosen={shown === v}
          onPress={() => onShow(v)}
          testID={`home-move-status-view-${v}`}
        />
      ))}
    </View>
  );
}

/** A line at the page's foot with its one button under it: Bring in again, Start over. */
function EndRow({
  line,
  divided = false,
  children,
}: {
  line: string;
  divided?: boolean;
  children: ReactNode;
}) {
  const theme = useTheme();
  return (
    <View
      style={{
        padding: 16,
        gap: 12,
        borderTopWidth: divided ? 1 : 0,
        borderTopColor: theme.colors.line,
      }}
    >
      <Text size={14} lh={1.5} color={theme.colors.ink2}>
        {line}
      </Text>
      {children}
    </View>
  );
}

/** A row of what still needs Home Assistant: its glyph, name, where and why, and what stands under it. */
function StillRow({
  icon: Icon,
  first,
  title,
  where,
  text,
  ai,
  children,
  testID,
}: {
  icon: LucideIcon;
  first: boolean;
  title?: string;
  where?: string;
  text?: string;
  ai?: string | null;
  children?: ReactNode;
  testID?: string;
}) {
  const theme = useTheme();
  return (
    <View
      testID={testID}
      style={{
        flexDirection: 'row',
        gap: 12,
        paddingHorizontal: 16,
        paddingVertical: 12,
        borderTopWidth: first ? 0 : 1,
        borderTopColor: theme.colors.line,
      }}
    >
      <View
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        style={{
          width: 28,
          height: 28,
          borderRadius: 8,
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: theme.colors.sf2,
        }}
      >
        <Icon size={15} color={theme.colors.ink2} strokeWidth={1.75} />
      </View>
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        {title ? (
          <Text size={14.5} weight={600}>
            {title}
          </Text>
        ) : null}
        {where ? (
          <Text size={13} color={theme.colors.mut}>
            {where}
          </Text>
        ) : null}
        {text ? (
          <Text size={13.5} lh={1.45} color={theme.colors.ink2}>
            {text}
          </Text>
        ) : null}
        {ai ? (
          <View style={{ flexDirection: 'row', gap: 6, marginTop: 2 }}>
            <Sparkles size={14} color={theme.colors.ink2} strokeWidth={1.75} style={{ marginTop: 2 }} />
            <Text size={13.5} lh={1.45} color={theme.colors.ink2} style={{ flex: 1 }}>
              {ai}
            </Text>
          </View>
        ) : null}
        {children ? <View style={{ marginTop: 8 }}>{children}</View> : null}
      </View>
    </View>
  );
}

/**
 * Home's AI on the page: the offer, the run going, how it ended, its suggestions' head with Accept all safe ones, or
 * that they couldn't be read, with Try again (`reread`).
 */
function Ai({
  ctx,
  view,
  run,
  reread,
  rereading,
}: {
  ctx: MoveCtx;
  view: NonNullable<ReturnType<typeof homeMoveAiView>>;
  run: string | null;
  reread: () => void;
  rereading: boolean;
}) {
  const { here, w } = ctx;
  const theme = useTheme();
  const start = useHomeMoveAiStart(here.app);
  const cancel = useHomeMoveAiCancel(here.app);
  const decide = useHomeMoveAiDecide(here.app);
  const go = () => start.mutate({ parts: ['answers', 'automations'] }, { onError: ctx.fail });
  const offer = (busy: boolean, title: string, lines: ReactNode, button: ReactNode) => (
    <HomeCard>
      <View style={{ padding: 16, gap: 14 }} testID={`home-move-ai-${view.kind}`}>
        <View style={{ flexDirection: 'row', gap: 12 }}>
          <View
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
            style={{
              width: 36,
              height: 36,
              borderRadius: 10,
              alignItems: 'center',
              justifyContent: 'center',
              backgroundColor: tint(theme.colors.brand, 0.1),
            }}
          >
            {busy ? (
              <ActivityIndicator size="small" color={theme.colors.ink2} />
            ) : (
              <Sparkles size={18} color={theme.colors.ink2} strokeWidth={1.75} />
            )}
          </View>
          <View style={{ flex: 1, gap: 4 }}>
            <Text size={15} weight={700}>
              {title}
            </Text>
            {lines}
          </View>
        </View>
        {button}
      </View>
    </HomeCard>
  );
  switch (view.kind) {
    case 'offer':
      return offer(
        false,
        view.title,
        <>
          <Text size={14} lh={1.5} color={theme.colors.ink2}>
            {view.line}
          </Text>
          <Text size={12.5} lh={1.45} color={theme.colors.mut}>
            {view.who}
          </Text>
        </>,
        <Button label={view.start} variant="secondary" busy={start.isPending} onPress={go} />,
      );
    case 'working':
      return offer(
        true,
        view.title,
        <Text size={14} lh={1.5} color={theme.colors.ink2}>
          {view.line}
        </Text>,
        view.stop && run ? (
          <Button
            label={view.stop}
            variant="quiet"
            disabled={cancel.isPending}
            onPress={() => cancel.mutate(run, { onError: ctx.fail })}
          />
        ) : null,
      );
    case 'failed':
      return (
        <View style={{ gap: 10 }} testID="home-move-ai-failed">
          <MoveNote warn icon={TriangleAlert} text={view.line} />
          {view.start ? (
            <Button
              label={w.tryAgain}
              variant="secondary"
              icon={RefreshCw}
              disabled={start.isPending}
              onPress={go}
            />
          ) : null}
        </View>
      );
    case 'none':
      return (
        <View testID="home-move-ai-none">
          <MoveNote icon={Sparkles} text={view.line} />
        </View>
      );
    case 'unread':
      return (
        <View style={{ gap: 10 }} testID="home-move-ai-unread">
          <MoveNote warn icon={TriangleAlert} text={view.line} />
          <Button label={view.again} variant="secondary" icon={RefreshCw} busy={rereading} onPress={reread} />
        </View>
      );
    case 'head':
      return offer(
        false,
        view.title,
        <Text size={14} lh={1.5} color={theme.colors.ink2}>
          {view.line}
        </Text>,
        view.acceptAll ? (
          <Button
            label={view.acceptAll}
            icon={Check}
            busy={decide.isPending}
            // The safe ones the page shows, by id: never one it doesn't.
            onPress={() => decide.mutate({ accept: view.safe, decline: [] }, { onError: ctx.fail })}
          />
        ) : null,
      );
  }
}

/** One of the AI's suggestions, in place: Accept and Decline, or how it was decided. */
function Suggestion({ ctx, s }: { ctx: MoveCtx; s: HomeMoveSuggestion }) {
  const { here, w } = ctx;
  const theme = useTheme();
  const decide = useHomeMoveAiDecide(here.app);
  const act = (accept: boolean) =>
    decide.mutate(accept ? { accept: [s.id], decline: [] } : { accept: [], decline: [s.id] }, {
      onError: ctx.fail,
    });
  return (
    <View
      testID={`home-move-suggestion-${s.id}`}
      style={{
        gap: 8,
        padding: 12,
        borderRadius: 12,
        backgroundColor: theme.colors.sf2,
        opacity: s.state === 'proposed' ? 1 : 0.85,
      }}
    >
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
        <Sparkles size={14} color={theme.colors.ink2} strokeWidth={1.75} />
        <Text size={12.5} weight={600} color={theme.colors.ink2}>
          {w.ai.suggests}
        </Text>
        <MoveChip tone={s.chip.tone} text={s.chip.label} />
      </View>
      <Text size={13.5} lh={1.5}>
        {s.says}
      </Text>
      {s.state !== 'proposed' ? (
        s.state === 'accepted' ? (
          <View style={{ gap: 8 }}>
            <View style={{ flexDirection: 'row', gap: 6 }}>
              <Check size={14} color={theme.colors.okText} strokeWidth={2.25} style={{ marginTop: 2 }} />
              <Text size={13} weight={600} lh={1.45} color={theme.colors.okText} style={{ flex: 1 }}>
                {s.done}
              </Text>
            </View>
            {s.takeOver ? (
              <Button
                label={s.takeOver}
                variant="secondary"
                onPress={() => ctx.go({})}
                style={{ alignSelf: 'flex-start', paddingHorizontal: 14 }}
              />
            ) : null}
            {s.onlyOwner ? (
              <Text size={12.5} color={theme.colors.mut} testID="home-move-suggestion-owner">
                {s.onlyOwner}
              </Text>
            ) : null}
          </View>
        ) : (
          <Text size={13} color={theme.colors.mut}>
            {s.done}
          </Text>
        )
      ) : (
        <>
          <View style={{ flexDirection: 'row', gap: 8 }}>
            {s.declineOnly ? null : (
              <Button
                label={w.ai.accept}
                variant="secondary"
                icon={Check}
                disabled={decide.isPending}
                onPress={() => act(true)}
                style={{ paddingHorizontal: 14 }}
              />
            )}
            <Button
              label={w.ai.decline}
              variant="quiet"
              disabled={decide.isPending}
              onPress={() => act(false)}
              style={{ paddingHorizontal: 14, borderColor: 'transparent' }}
            />
          </View>
          {s.note ? (
            <Text size={12.5} lh={1.45} color={s.note.warn ? theme.colors.warnText : theme.colors.mut}>
              {s.note.text}
            </Text>
          ) : null}
        </>
      )}
    </View>
  );
}

/** Where Home guessed and the AI would answer otherwise: each guess, with the AI's answer under it. */
function Guessed({ ctx, answers }: { ctx: MoveCtx; answers: Proposal[] }) {
  const { here, o } = ctx;
  const review = useHomeImportReview(here.app);
  const devices = useHomeDevices(here.api, { limit: 200 });
  const rows = useMemo(() => new Map((devices.data?.rows ?? []).map((d) => [d.id, d])), [devices.data]);
  const items = useMemo(() => new Map((review.data?.items ?? []).map((i) => [i.item, i])), [review.data]);
  const head = homeMoveGuessedHead(answers.length, o);
  return (
    <MoveCard icon="help" title={head.title} sub={head.sub} testID="home-move-guessed">
      {answers.map((p, i) => {
        const item = p.kind === 'answer' ? items.get(p.payload.item) : undefined;
        const g = item
          ? homeMoveGuessView(item, {
              ...o,
              where: (id) => {
                const d = rows.get(id);
                return d ? homeWhereFrom(d, o.locale) : null;
              },
            })
          : null;
        return (
          <StillRow
            key={p.id}
            icon={Lightbulb}
            first={i === 0}
            title={g?.title ?? p.says}
            {...(g?.src ? { where: g.src } : {})}
            {...(g ? { text: g.says } : {})}
          >
            <Suggestion ctx={ctx} s={homeMoveSuggestion(p, ctx.role, ctx.owner, o)} />
          </StillRow>
        );
      })}
    </MoveCard>
  );
}

/**
 * Start over, the owner's, in a sheet: what it removes, read as the sheet opens; Home hands everything back first where
 * it runs the home. Once done, the move starts again at Connect.
 */
function StartOver({ ctx, onClose }: { ctx: MoveCtx; onClose: () => void }) {
  const { here, home, o, w } = ctx;
  const theme = useTheme();
  const s = useHomeMoveStartOver(here.app, () => {
    toasts.show(w.startOver.done);
    ctx.go({});
  });
  const { sure, setSure } = s;
  const r = s.result;
  const view = r ? homeMoveStartOverView(r, o) : null;
  const problem = s.stale
    ? w.startOver.stale
    : r?.state === 'busy'
      ? w.startOver.busy
      : r?.state === 'in_use'
        ? w.startOver.inUse
        : r?.state === 'empty'
          ? w.startOver.empty
          : s.error
            ? w.failed
            : null;
  return (
    <Sheet visible onClose={s.clearing ? () => {} : onClose} label={w.startOver.title} surface="sf">
      <SheetScrollView>
        <View
          style={{ paddingHorizontal: 16, paddingBottom: 12, gap: 14 }}
          testID="home-move-start-over-sheet"
        >
          <Text size={21} weight={700} lh={1.3} tracking={-0.01} accessibilityRole="header">
            {w.startOver.title}
          </Text>
          <Text size={14.5} lh={1.55} color={theme.colors.ink2}>
            {w.startOver.text}
          </Text>
          {r?.state === 'hand_back' ? (
            <MoveNote warn icon={Undo2} text={homeMoveFill(w.startOver.handFirst, { home })} />
          ) : null}
          {problem ? <MoveNote warn={r?.state !== 'empty'} icon={TriangleAlert} text={problem} /> : null}
          {s.looking && !r ? (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
              <ActivityIndicator size="small" color={theme.colors.mut} />
              <Text size={14} color={theme.colors.mut}>
                {w.startOver.checking}
              </Text>
            </View>
          ) : null}
          {view && s.canClear ? (
            <>
              <Text size={13} weight={600} color={theme.colors.mut}>
                {view.removes}
              </Text>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                {view.counts.map((c) => (
                  <View
                    key={c.key}
                    accessible
                    accessibilityLabel={`${c.n} ${c.noun}`}
                    style={{
                      paddingHorizontal: 12,
                      paddingVertical: 8,
                      borderRadius: 10,
                      backgroundColor: theme.colors.sf2,
                      alignItems: 'center',
                    }}
                  >
                    <Text size={17} weight={600} mono>
                      {c.n}
                    </Text>
                    <Text size={12.5} color={theme.colors.mut}>
                      {c.noun}
                    </Text>
                  </View>
                ))}
              </View>
              <Text size={13.5} lh={1.5} color={theme.colors.ink2}>
                {view.more}
              </Text>
              <Touchable
                onPress={() => setSure((x) => !x)}
                feedback="wash"
                ringRadius={10}
                accessibilityRole="checkbox"
                accessibilityState={{ checked: sure }}
                accessibilityLabel={view.understand}
                testID="home-move-start-over-sure"
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: 12,
                  minHeight: 44,
                  borderRadius: 10,
                }}
              >
                <View
                  style={{
                    width: 22,
                    height: 22,
                    borderRadius: 6,
                    borderWidth: sure ? 0 : 1.5,
                    borderColor: theme.colors.line2,
                    backgroundColor: sure ? theme.colors.btn : 'transparent',
                    alignItems: 'center',
                    justifyContent: 'center',
                  }}
                >
                  {sure ? <Check size={15} color={theme.colors.btnfg} strokeWidth={2.5} /> : null}
                </View>
                <Text size={14} lh={1.45} style={{ flex: 1 }}>
                  {view.understand}
                </Text>
              </Touchable>
            </>
          ) : null}
          {s.canClear ? (
            <Button
              label={w.startOver.submit}
              size="lg"
              busy={s.clearing}
              disabled={!sure}
              accessibilityLabel={`${w.startOver.submit}: ${w.startOver.title}`}
              onPress={s.clear}
            />
          ) : s.canRetry ? (
            <Button label={w.tryAgain} size="lg" icon={RefreshCw} disabled={s.looking} onPress={s.again} />
          ) : null}
          <Button label={w.cancel} variant="secondary" size="lg" disabled={s.clearing} onPress={onClose} />
        </View>
      </SheetScrollView>
    </Sheet>
  );
}
