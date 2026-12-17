/**
 * Step 3 of the move from Home Assistant on the phone: “Let Home sort it out” (Home API 2.14, `move.ai`; the iPhone
 * pictures in docs/design-handoff/home-dashboards/, `move-app` and `move-ready-app`). Before it starts: what it may do,
 * what goes to the AI and what never does, and Start (or why it can't). While it works: its fixed steps and Cancel.
 * Then What Home decided: four tiles, Accept all safe ones, and each suggestion with its reason, evidence and
 * confidence; a safety one is the owner's, one by one. Try again shows what goes to the AI once more. The words are the
 * shared `@whombat/client/home-box-app`'s, as on the web.
 */
import {
  type HomeMoveAiEntry,
  type HomeMoveAiGroupView,
  type HomeProposalDoes,
  type HomeProposalTone,
  type HomeProposalView,
  homeMoveAiDecidedNote,
  homeMoveAiDecideProblem,
  homeMoveAiEndNote,
  homeMoveAiParts,
  homeMoveAiProblemText,
  homeMoveAiReadyView,
  homeMoveAiRunningView,
  homeMoveAiScreen,
  homeMoveAiStartView,
  type Migration,
  type MoveAi,
  type MoveAiPart,
  type ProposalKind,
} from '@whombat/client/home-box-app';
import {
  type HomeMoveAiAll,
  useHomeDashboardStart,
  useHomeDashboards,
  useHomeMoveAi,
  useHomeMoveAiCancel,
  useHomeMoveAiDecide,
  useHomeMoveAiFacts,
  useHomeMoveAiNames,
  useHomeMoveAiOutcomes,
  useHomeMoveAiProposals,
  useHomeMoveAiStart,
} from '@whombat/client/home-box-app/react';
import { type ReactNode, useState } from 'react';
import { ActivityIndicator, View } from 'react-native';
import { toasts } from '../data/toast';
import { ErrorLine } from '../managed/ui';
import { useAppNavigation } from '../navigation/hooks';
import { HomeCard, HomeCardHead, HomeSmallButton } from '../screens/homeBox/parts';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { tint } from '../ui/glanceColors';
import {
  Check,
  ChevronDown,
  Cloud,
  House,
  Info,
  Layers,
  LayoutGrid,
  type LucideIcon,
  RotateCcw,
  Shield,
  Sparkle,
  Star,
  TriangleAlert,
  X,
  Zap,
} from '../ui/icons';
import { Button } from '../ui/primitives';
import { Touchable } from '../ui/Touchable';
import { type MoveCtx, MoveFrame, StepHead } from './migrateFrame';
import { useMoveAiSortShowing } from './moveAiDone';

/**
 * The AI move's step. `onBack`: back to Bring in's place (the page it came from); `onNext`: on to Rooms and devices
 * (Skip, or Continue once it decided).
 */
export function SortStep({
  ctx,
  m: mig,
  parts,
  onBack,
  onNext,
}: {
  ctx: MoveCtx;
  m: Migration;
  /** What is ticked to begin with: Improve it with AI asks about dashboards only (Home API 2.22). */
  parts?: readonly MoveAiPart[];
  onBack: () => void;
  onNext: () => void;
}) {
  const app = ctx.here.app;
  useMoveAiSortShowing(ctx.here.box);
  const ai = useHomeMoveAi(app);
  const proposals = useHomeMoveAiProposals(app, !!ai.data?.run);
  const [again, setAgain] = useState(false);
  const data = ai.data;
  if (!data)
    return (
      <Frame ctx={ctx} onBack={onBack}>
        <StepHead ctx={ctx} step="sort" title={ctx.w.ai.title} lead={ctx.w.ai.lead} />
        {ai.isError ? <ErrorLine text={homeMoveAiProblemText(ai.error, ctx.o)} /> : null}
      </Frame>
    );
  const screen = homeMoveAiScreen(data, proposals.data?.items.length ?? 0, again);
  if (screen === 'running') return <Running ctx={ctx} ai={data} onBack={onBack} />;
  if (screen === 'ready' && proposals.data)
    return (
      <Ready
        ctx={ctx}
        ai={data}
        all={proposals.data}
        onAgain={() => setAgain(true)}
        onBack={onBack}
        onNext={onNext}
      />
    );
  return (
    <Start
      ctx={ctx}
      m={mig}
      {...(parts && { parts })}
      ai={data}
      again={again}
      onStarted={() => setAgain(false)}
      onBack={onBack}
      onNext={onNext}
    />
  );
}

function Frame({
  ctx,
  onBack,
  foot,
  children,
}: {
  ctx: MoveCtx;
  onBack: () => void;
  foot?: ReactNode;
  children: ReactNode;
}) {
  return (
    <MoveFrame
      ctx={ctx}
      backLabel={ctx.stepBackLabel ?? ctx.after ?? ctx.w.steps.bring_in}
      onBack={onBack}
      later
      foot={foot}
      testID="home-migrate-step-sort"
    >
      {children}
    </MoveFrame>
  );
}

/* Small parts ---------------------------------------------------------------------------------------------------- */

function FootNote({ text }: { text: string }) {
  const theme = useTheme();
  return (
    <Text size={13} lh={1.45} color={theme.colors.mut} style={{ textAlign: 'center' }}>
      {text}
    </Text>
  );
}

/** A state chip as the reference draws it: a dot of its tone, or an icon; plain has neither. */
function Chip({ tone, icon: Icon, text }: { tone: HomeProposalTone; icon?: LucideIcon; text: string }) {
  const theme = useTheme();
  const color =
    tone === 'ok' ? theme.colors.okText : tone === 'warn' ? theme.colors.warnText : theme.colors.ink2;
  const ground =
    tone === 'ok'
      ? tint(theme.colors.ok, 0.1)
      : tone === 'warn'
        ? tint(theme.colors.warn, 0.11)
        : theme.colors.sf2;
  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
        minHeight: 24,
        paddingHorizontal: tone === 'plain' ? 10 : 9,
        borderRadius: 999,
        backgroundColor: ground,
      }}
    >
      {Icon ? (
        <Icon size={13} color={color} strokeWidth={2} />
      ) : tone === 'plain' ? null : (
        <View
          style={{
            width: 8,
            height: 8,
            borderRadius: 4,
            backgroundColor: tone === 'ok' ? theme.colors.ok : theme.colors.warn,
          }}
        />
      )}
      <Text size={12.5} weight={tone === 'plain' ? 500 : 600} color={color}>
        {text}
      </Text>
    </View>
  );
}

/** A note over the cards: why it can't start, or how the last run ended. */
function Note({ tone, title, text }: { tone: 'warn' | 'plain'; title: string; text: string | null }) {
  const theme = useTheme();
  const Icon = tone === 'warn' ? TriangleAlert : Info;
  return (
    <View
      accessible
      accessibilityRole="text"
      style={{
        flexDirection: 'row',
        gap: 8,
        padding: 12,
        borderRadius: 12,
        backgroundColor: tone === 'warn' ? tint(theme.colors.warn, 0.11) : theme.colors.sf2,
      }}
    >
      <Icon size={16} color={tone === 'warn' ? theme.colors.warnText : theme.colors.mut} strokeWidth={1.75} />
      <View style={{ flex: 1, gap: 2 }}>
        <Text size={13.5} weight={600} lh={1.45}>
          {title}
        </Text>
        {text ? (
          <Text size={13} lh={1.45} color={theme.colors.ink2}>
            {text}
          </Text>
        ) : null}
      </View>
    </View>
  );
}

function EndNote({ ctx, ai }: { ctx: MoveCtx; ai: MoveAi }) {
  const note = homeMoveAiEndNote(ai, ctx.o);
  return note ? <Note tone={note.tone} title={note.title} text={note.text} /> : null;
}

function Label({ text }: { text: string }) {
  const theme = useTheme();
  return (
    <Text size={10.5} weight={500} mono uppercase tracking={0.06} color={theme.colors.mut}>
      {text}
    </Text>
  );
}

/* Before it starts ----------------------------------------------------------------------------------------------- */

function Start({
  ctx,
  m: mig,
  ai,
  again,
  parts: first,
  onStarted,
  onBack,
  onNext,
}: {
  ctx: MoveCtx;
  m: Migration;
  parts?: readonly MoveAiPart[];
  ai: MoveAi;
  again: boolean;
  onStarted: () => void;
  onBack: () => void;
  onNext: () => void;
}) {
  const theme = useTheme();
  const navigation = useAppNavigation();
  const facts = useHomeMoveAiFacts(ctx.here.app, mig);
  const start = useHomeMoveAiStart(ctx.here.app);
  const [ticked, setTicked] = useState<ReadonlySet<MoveAiPart>>(
    () =>
      new Set(
        again && ai.run ? ai.run.parts : (first ?? (['answers', 'dashboards', 'automations'] as const)),
      ),
  );
  const v = homeMoveAiStartView(ai, { ...facts, after: !!ctx.after }, ctx.o);
  const parts = homeMoveAiParts(ticked);
  const toggle = (part: MoveAiPart) =>
    setTicked((t) => {
      const next = new Set(t);
      if (next.has(part)) next.delete(part);
      else next.add(part);
      return next;
    });
  const go = () =>
    start.mutate(
      { parts },
      { onSuccess: onStarted, onError: (e) => toasts.show(homeMoveAiProblemText(e, ctx.o)) },
    );
  return (
    <Frame
      ctx={ctx}
      onBack={onBack}
      foot={
        <>
          <FootNote text={v.time} />
          <Button label={v.skip} variant="secondary" size="lg" onPress={onNext} />
          {v.off?.settings ? (
            <Button
              label={v.offGo}
              variant="secondary"
              size="lg"
              onPress={() =>
                navigation.navigate('HomeBoxSettings', { box: ctx.here.box, back: ctx.w.steps.sort })
              }
            />
          ) : null}
          <Button
            label={start.isPending ? ctx.w.ai.starting : v.start}
            size="lg"
            icon={Sparkle}
            disabled={!!v.off || parts.length === 0}
            busy={start.isPending}
            onPress={go}
          />
        </>
      }
    >
      <StepHead ctx={ctx} step="sort" title={v.title} lead={v.lead} />
      {v.off ? <Note tone="warn" title={v.off.title} text={v.off.text} /> : <EndNote ctx={ctx} ai={ai} />}
      <HomeCard>
        <HomeCardHead title={v.what} sub={v.whatSub} />
        {v.parts.map((p) => {
          const on = ticked.has(p.part);
          return (
            <Touchable
              key={p.part}
              accessibilityRole="checkbox"
              accessibilityState={{ checked: on }}
              accessibilityLabel={`${p.label}, ${p.sub}`}
              feedback="wash"
              onPress={() => toggle(p.part)}
              testID={`home-move-ai-part-${p.part}`}
              style={{
                flexDirection: 'row',
                alignItems: 'flex-start',
                gap: 14,
                minHeight: 44,
                paddingHorizontal: 16,
                paddingVertical: 15,
                borderTopWidth: 1,
                borderTopColor: theme.colors.line,
                backgroundColor: on ? theme.colors.sel : 'transparent',
              }}
            >
              <View
                style={{
                  width: 20,
                  height: 20,
                  marginTop: 1,
                  borderRadius: 6,
                  alignItems: 'center',
                  justifyContent: 'center',
                  borderWidth: on ? 0 : 1.75,
                  borderColor: theme.colors.line2,
                  backgroundColor: on ? theme.colors.btn : 'transparent',
                }}
              >
                {on ? <Check size={13} color={theme.colors.btnfg} strokeWidth={2.5} /> : null}
              </View>
              <View style={{ flex: 1, gap: 2 }}>
                <Text size={15} weight={600} lh={1.35}>
                  {p.label}
                </Text>
                <Text size={13} lh={1.4} color={theme.colors.mut}>
                  {p.sub}
                </Text>
              </View>
            </Touchable>
          );
        })}
      </HomeCard>
      <HomeCard>
        <HomeCardHead icon={Shield} title={v.sent} sub={v.sentSub} />
        <View style={{ paddingHorizontal: 16, paddingTop: 4, paddingBottom: 14, gap: 8 }}>
          <Label text={v.yesLabel} />
          {v.yes.map((line) => (
            <View key={line} style={{ flexDirection: 'row', gap: 9 }}>
              <Check size={16} color={theme.colors.okText} strokeWidth={1.75} />
              <Text size={14} lh={1.4} color={theme.colors.ink2} style={{ flex: 1 }}>
                {line}
              </Text>
            </View>
          ))}
        </View>
        <View
          style={{
            paddingHorizontal: 16,
            paddingTop: 12,
            paddingBottom: 14,
            gap: 8,
            borderTopWidth: 1,
            borderTopColor: theme.colors.line,
          }}
        >
          <Label text={v.noLabel} />
          {v.no.map((line) => (
            <View key={line} style={{ flexDirection: 'row', gap: 9 }}>
              <X size={16} color={theme.colors.mut} strokeWidth={1.75} />
              <Text size={14} lh={1.4} color={theme.colors.ink2} style={{ flex: 1 }}>
                {line}
              </Text>
            </View>
          ))}
        </View>
        {v.who ? (
          <View
            style={{
              flexDirection: 'row',
              gap: 10,
              paddingHorizontal: 16,
              paddingVertical: 12,
              borderTopWidth: 1,
              borderTopColor: theme.colors.line,
            }}
          >
            <Sparkle size={16} color={theme.colors.mut} strokeWidth={1.75} />
            <Text size={13.5} lh={1.45} color={theme.colors.ink2} style={{ flex: 1 }}>
              {v.who}
            </Text>
          </View>
        ) : null}
      </HomeCard>
    </Frame>
  );
}

/* While it works ------------------------------------------------------------------------------------------------- */

function Running({ ctx, ai, onBack }: { ctx: MoveCtx; ai: MoveAi; onBack: () => void }) {
  const theme = useTheme();
  const cancel = useHomeMoveAiCancel(ctx.here.app);
  const run = ai.run;
  if (!run) return null;
  const v = homeMoveAiRunningView(run, ctx.o);
  return (
    <Frame
      ctx={ctx}
      onBack={onBack}
      foot={
        <>
          <FootNote text={v.time} />
          {ai.canCancel ? (
            <Button
              label={cancel.isPending ? ctx.w.ai.cancelling : v.cancel}
              variant="secondary"
              size="lg"
              busy={cancel.isPending}
              onPress={() =>
                cancel.mutate(run.id, { onError: (e) => toasts.show(homeMoveAiProblemText(e, ctx.o)) })
              }
            />
          ) : null}
        </>
      }
    >
      <StepHead ctx={ctx} step="sort" title={v.title} lead={v.lead} />
      <HomeCard>
        <View style={{ paddingVertical: 6 }} accessibilityLiveRegion="polite">
          {v.steps.map((step) => {
            const done = step.state === 'done';
            const quiet = step.state === 'wait' || step.state === 'skipped';
            return (
              <View
                key={step.step}
                accessible
                accessibilityLabel={[step.label, step.sub].filter(Boolean).join(', ')}
                testID={`home-move-ai-step-${step.step}`}
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: 14,
                  minHeight: 56,
                  paddingHorizontal: 16,
                }}
              >
                <View
                  style={{
                    width: 26,
                    height: 26,
                    borderRadius: 13,
                    alignItems: 'center',
                    justifyContent: 'center',
                    borderWidth: done || step.state === 'now' ? 0 : 1.5,
                    borderColor: theme.colors.line2,
                    backgroundColor: done ? theme.colors.ok : 'transparent',
                  }}
                >
                  {done ? <Check size={14} color={theme.colors.btnfg} strokeWidth={2.5} /> : null}
                  {step.state === 'now' ? <ActivityIndicator size="small" color={theme.colors.ink} /> : null}
                </View>
                <View style={{ flex: 1, gap: 1 }}>
                  <Text
                    size={15}
                    weight={quiet ? 500 : 600}
                    color={quiet ? theme.colors.mut : theme.colors.ink}
                  >
                    {step.label}
                  </Text>
                  {step.sub ? (
                    <Text size={13} color={theme.colors.mut}>
                      {step.sub}
                    </Text>
                  ) : null}
                </View>
              </View>
            );
          })}
        </View>
      </HomeCard>
    </Frame>
  );
}

/* What Home decided ---------------------------------------------------------------------------------------------- */

const GROUP_ICONS: Record<ProposalKind, LucideIcon> = {
  answer: House,
  dashboard: LayoutGrid,
  rule: Zap,
  stays: Cloud,
};

type Decide = (input: { accept?: string[]; decline?: string[]; acceptAllSafe?: boolean }) => void;
/** A suggestion's two buttons' words, and Make it my start and Open it for an accepted dashboard. */
type Acts = {
  accept: string;
  decline: string;
  makeStart: (id: string) => void;
  starting: boolean;
  openIt: (id: string) => void;
};

function Ready({
  ctx,
  ai,
  all,
  onAgain,
  onBack,
  onNext,
}: {
  ctx: MoveCtx;
  ai: MoveAi;
  all: HomeMoveAiAll;
  onAgain: () => void;
  onBack: () => void;
  onNext: () => void;
}) {
  const theme = useTheme();
  const decide = useHomeMoveAiDecide(ctx.here.app);
  const names = useHomeMoveAiNames(ctx.here.app);
  const dashboards = useHomeDashboards(ctx.here.app);
  const start = useHomeDashboardStart(ctx.here.app);
  const outcomes = useHomeMoveAiOutcomes();
  const navigation = useAppNavigation();
  const [open, setOpen] = useState<ReadonlySet<ProposalKind>>(new Set());
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  const v = homeMoveAiReadyView(ai, all, ctx.here.role, {
    ...ctx.o,
    open,
    names,
    dashboards: dashboards.data ?? null,
    outcomes,
    after: !!ctx.after,
  });
  const acts: Acts = {
    accept: v.accept,
    decline: v.decline,
    makeStart: (id) => start.mutate(id, { onError: () => toasts.show(ctx.w.ai.decideFailed) }),
    starting: start.isPending,
    openIt: (id) => navigation.navigate('HomeBoxDashboard', { box: ctx.here.box, dashboard: id }),
  };
  const send: Decide = ({ accept = [], decline = [], acceptAllSafe }) => {
    const ids = [...accept, ...decline];
    setBusy((b) => new Set([...b, ...ids]));
    decide.mutate(
      { accept, decline, ...(acceptAllSafe ? { acceptAllSafe: true } : {}) },
      {
        // Suggestions that became safety items waited: say so once, in plain words.
        onSuccess: (out) => {
          const note = homeMoveAiDecidedNote(out, ctx.here.role, ctx.o);
          if (note) toasts.show(note);
        },
        onError: (e) => toasts.show(homeMoveAiDecideProblem(e, { accept, acceptAllSafe }, all.items, ctx.o)),
        onSettled: () =>
          setBusy((b) => {
            const next = new Set(b);
            for (const id of ids) next.delete(id);
            return next;
          }),
      },
    );
  };
  return (
    <Frame
      ctx={ctx}
      onBack={onBack}
      foot={
        <>
          <FootNote text={v.footNote} />
          <Button label={v.next} size="lg" onPress={onNext} />
        </>
      }
    >
      <StepHead ctx={ctx} step="sort" title={v.title} lead={v.sub} />
      <EndNote ctx={ctx} ai={ai} />
      <HomeCard>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap' }}>
          {v.tiles.map((t, i) => (
            <View
              key={t.key}
              accessible
              accessibilityLabel={`${t.label}: ${t.value}, ${t.sub}`}
              testID={`home-move-ai-tile-${t.key}`}
              style={{
                width: '50%',
                paddingHorizontal: 16,
                paddingVertical: 14,
                borderLeftWidth: i % 2 === 1 ? 1 : 0,
                borderTopWidth: i >= 2 ? 1 : 0,
                borderColor: theme.colors.line,
                gap: 4,
              }}
            >
              <Label text={t.label} />
              <Text size={24} weight={500} mono>
                {t.value}
              </Text>
              <Text size={12.5} lh={1.35} color={theme.colors.mut}>
                {t.sub}
              </Text>
            </View>
          ))}
        </View>
      </HomeCard>
      <View style={{ gap: 8 }}>
        <Button
          label={v.acceptAll.label}
          icon={Check}
          disabled={v.acceptAll.count === 0 || decide.isPending}
          busy={decide.isPending && busy.size === 0}
          onPress={() => send({ acceptAllSafe: true })}
        />
        <Button
          label={v.declineRest.label}
          variant="secondary"
          disabled={v.declineRest.ids.length === 0 || decide.isPending}
          onPress={() => send({ decline: v.declineRest.ids })}
        />
        <AgainButton label={v.again} onPress={onAgain} />
      </View>
      {v.none ? (
        <HomeCard>
          <View style={{ padding: 16 }}>
            <Text size={14.5} lh={1.5} color={theme.colors.ink2}>
              {v.none}
            </Text>
          </View>
        </HomeCard>
      ) : null}
      {v.groups.map((g) => (
        <Group
          key={g.kind}
          g={g}
          acts={acts}
          busy={busy}
          send={send}
          onMore={() => setOpen((o) => new Set([...o, g.kind]))}
        />
      ))}
      {v.cut ? (
        <HomeCard>
          <View style={{ padding: 16 }}>
            <Text size={14.5} lh={1.5} color={theme.colors.ink2}>
              {v.cut}
            </Text>
          </View>
        </HomeCard>
      ) : null}
    </Frame>
  );
}

function Group({
  g,
  acts,
  busy,
  send,
  onMore,
}: {
  g: HomeMoveAiGroupView;
  acts: Acts;
  busy: ReadonlySet<string>;
  send: Decide;
  onMore: () => void;
}) {
  const theme = useTheme();
  return (
    <HomeCard>
      <View testID={`home-move-ai-group-${g.kind}`}>
        <HomeCardHead icon={GROUP_ICONS[g.kind]} title={g.title} sub={g.sub} />
        {g.entries.map((e) => (
          <Entry key={e.type === 'one' ? e.item.id : e.key} e={e} acts={acts} busy={busy} send={send} />
        ))}
        {g.moreLabel ? (
          <Touchable
            accessibilityRole="button"
            accessibilityLabel={g.moreLabel}
            feedback="wash"
            onPress={onMore}
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              gap: 6,
              minHeight: 44,
              paddingHorizontal: 16,
              borderTopWidth: 1,
              borderTopColor: theme.colors.line,
            }}
          >
            <ChevronDown size={16} color={theme.colors.brand} strokeWidth={2} />
            <Text size={14} weight={600} color={theme.colors.brand}>
              {g.moreLabel}
            </Text>
          </Touchable>
        ) : null}
      </View>
    </HomeCard>
  );
}

function Entry({
  e,
  acts,
  busy,
  send,
}: {
  e: HomeMoveAiEntry;
  acts: Acts;
  busy: ReadonlySet<string>;
  send: Decide;
}) {
  const theme = useTheme();
  if (e.type === 'one') return <Suggestion p={e.item} acts={acts} busy={busy} send={send} />;
  const accept = e.accept;
  return (
    <View
      testID={`home-move-ai-together-${e.key}`}
      style={{
        marginHorizontal: 12,
        marginVertical: 10,
        borderWidth: 1,
        borderColor: theme.colors.line2,
        borderRadius: 14,
        overflow: 'hidden',
      }}
    >
      <View
        style={{
          flexDirection: 'row',
          flexWrap: 'wrap',
          alignItems: 'center',
          gap: 10,
          paddingHorizontal: 14,
          paddingVertical: 10,
          backgroundColor: theme.colors.sf2,
        }}
      >
        <Layers size={16} color={theme.colors.ink2} strokeWidth={1.75} />
        <Text size={13.5} lh={1.4} color={theme.colors.ink2} style={{ flex: 1, minWidth: 160 }}>
          <Text size={13.5} weight={600}>
            {e.name}
          </Text>
          {e.after}
        </Text>
        {accept ? (
          <HomeSmallButton
            label={accept.label}
            disabled={accept.ids.some((id) => busy.has(id))}
            onPress={() => send({ accept: accept.ids })}
          />
        ) : e.note ? (
          <Text size={12.5} weight={500} color={theme.colors.warnText}>
            {e.note}
          </Text>
        ) : null}
      </View>
      {e.items.map((p, i) => (
        <Suggestion key={p.id} p={p} acts={acts} busy={busy} send={send} inGroup first={i === 0} />
      ))}
    </View>
  );
}

function Suggestion({
  p,
  acts,
  busy,
  send,
  inGroup = false,
  first = false,
}: {
  p: HomeProposalView;
  acts: Acts;
  busy: ReadonlySet<string>;
  send: Decide;
  inGroup?: boolean;
  first?: boolean;
}) {
  const theme = useTheme();
  const side = inGroup ? 14 : 16;
  const line = { borderTopWidth: first && inGroup ? 0 : 1, borderTopColor: theme.colors.line };
  if (p.stays)
    return (
      <View
        accessible
        testID={`home-move-ai-proposal-${p.id}`}
        style={{ paddingHorizontal: side, paddingVertical: 10, gap: 2, ...line }}
      >
        <Text size={14.5} weight={600}>
          {p.stays.automation}
        </Text>
        <Text size={13} lh={1.4} color={theme.colors.mut}>
          {p.stays.reason}
        </Text>
      </View>
    );
  const pending = busy.has(p.id);
  const decided = p.chip !== null;
  return (
    <View
      testID={`home-move-ai-proposal-${p.id}`}
      style={{
        paddingHorizontal: side,
        paddingVertical: 14,
        gap: 9,
        backgroundColor: p.safety && p.state === 'proposed' ? tint(theme.colors.warn, 0.09) : 'transparent',
        ...line,
      }}
    >
      <View style={{ gap: 3 }}>
        <Text size={15} weight={600} lh={1.4} color={decided ? theme.colors.mut : theme.colors.ink}>
          {p.says}
        </Text>
        <Text size={13.5} lh={1.45} color={decided ? theme.colors.mut : theme.colors.ink2}>
          {p.why}
        </Text>
      </View>
      {p.does ? <Does does={p.does} decided={decided} /> : null}
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
        {p.evidence.map((ev) => (
          <View
            key={`${ev.kind}${ev.ref}`}
            accessible
            accessibilityLabel={`${ev.kind} ${ev.ref}`}
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              gap: 5,
              maxWidth: '100%',
              minHeight: 24,
              paddingHorizontal: 8,
              borderRadius: 7,
              backgroundColor: theme.colors.sf2,
            }}
          >
            <Text size={10} weight={500} mono uppercase tracking={0.05} color={theme.colors.mut}>
              {ev.kind}
            </Text>
            <Text size={11.5} mono color={theme.colors.ink2} numberOfLines={1} style={{ flexShrink: 1 }}>
              {ev.ref}
            </Text>
          </View>
        ))}
      </View>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
        <Chip tone={p.confidence.tone} text={p.confidence.label} />
        {p.safety ? <Chip tone="warn" icon={Shield} text={p.safety} /> : null}
        {p.chip ? (
          <Chip tone={p.chip.tone} icon={p.chip.tone === 'ok' ? Check : undefined} text={p.chip.label} />
        ) : null}
      </View>
      {p.lowNote ? (
        <Text size={12.5} lh={1.4} color={theme.colors.mut}>
          {p.lowNote}
        </Text>
      ) : null}
      {p.safetyNow ? (
        <View style={{ flexDirection: 'row', gap: 8, alignItems: 'flex-start' }}>
          <Shield size={15} color={theme.colors.warnText} strokeWidth={1.75} />
          <Text size={13} lh={1.45} color={theme.colors.warnText} style={{ flex: 1 }}>
            {p.safetyNow}
          </Text>
        </View>
      ) : null}
      {p.note ? (
        <Text size={12.5} lh={1.4} color={theme.colors.mut}>
          {p.note}
        </Text>
      ) : null}
      {p.start ? (
        p.start.now ? (
          <View style={{ flexDirection: 'row' }}>
            <Chip tone="ok" icon={Star} text={p.start.label} />
          </View>
        ) : (
          <Button
            label={p.start.label}
            variant="secondary"
            disabled={acts.starting}
            onPress={() => p.start && acts.makeStart(p.start.id)}
          />
        )
      ) : null}
      {p.open ? (
        <Button label={p.open.label} variant="secondary" onPress={() => p.open && acts.openIt(p.open.id)} />
      ) : null}
      {p.act === 'decide' ? (
        <View style={{ flexDirection: 'row', gap: 8 }}>
          <Button
            label={acts.decline}
            variant="secondary"
            disabled={pending}
            style={{ flex: 1 }}
            accessibilityLabel={`${acts.decline}: ${p.says}`}
            onPress={() => send({ decline: [p.id] })}
          />
          <Button
            label={acts.accept}
            variant={p.primary ? 'primary' : 'secondary'}
            disabled={pending}
            busy={pending}
            style={{ flex: 1 }}
            accessibilityLabel={`${acts.accept}: ${p.says}`}
            onPress={() => send({ accept: [p.id] })}
          />
        </View>
      ) : null}
    </View>
  );
}

/** What a suggestion does as Home would apply it: its name and labelled lines, in Home's words. */
function Does({ does, decided }: { does: HomeProposalDoes; decided: boolean }) {
  const theme = useTheme();
  return (
    <View
      accessible
      accessibilityLabel={[does.label, does.title, ...does.rows.map((r) => `${r.label}: ${r.text}`)]
        // A line that ends a sentence of its own gets no second full stop.
        .map((line) => line.replace(/[.!?…]$/, ''))
        .join('. ')}
      style={{
        gap: 4,
        padding: 11,
        borderRadius: 10,
        borderWidth: 1,
        borderColor: theme.colors.line,
        backgroundColor: theme.colors.sf,
        opacity: decided ? 0.75 : 1,
      }}
    >
      <Label text={does.label} />
      <Text size={14} weight={600} lh={1.4}>
        {does.title}
      </Text>
      {does.rows.map((r) => (
        <View key={r.key} style={{ flexDirection: 'row', gap: 10 }}>
          <Text size={13} lh={1.45} color={theme.colors.mut} style={{ width: 92 }}>
            {r.label}
          </Text>
          <Text size={13} lh={1.45} color={theme.colors.ink2} style={{ flex: 1 }}>
            {r.text}
          </Text>
        </View>
      ))}
    </View>
  );
}

/** Try again: a quiet button in the brand colour, as the mock draws it, under the two that decide. */
function AgainButton({ label, onPress }: { label: string; onPress: () => void }) {
  const theme = useTheme();
  return (
    <Touchable
      accessibilityRole="button"
      accessibilityLabel={label}
      feedback="wash"
      ringRadius={12}
      onPress={onPress}
      testID="home-move-ai-again"
      style={{
        minHeight: 44,
        borderRadius: 12,
        alignItems: 'center',
        justifyContent: 'center',
        paddingHorizontal: 12,
      }}
    >
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <RotateCcw size={17} color={theme.colors.brand} strokeWidth={1.9} />
        <Text size={15} weight={600} color={theme.colors.brand}>
          {label}
        </Text>
      </View>
    </Touchable>
  );
}
