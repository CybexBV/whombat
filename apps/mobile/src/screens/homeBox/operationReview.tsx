/**
 * What an automation or scene sends, on the phone (Home API 2.28, `rules.operations`;
 * docs/contracts/home-operation-reviews.md): every step in the order it runs, nested under the choices, branches and
 * scripts it depends on, with what Home checks for each and why one can't run as written; the approval it holds and the
 * one a save or switch gives. Switching an automation on opens a sheet with it first (and every automation that
 * switches on with it), the editors show their draft's above Save, an automation's page shows what it sends now, and
 * Bring in says what it left with Home Assistant. Owners and admins only; nothing here sends anything, nor shows a
 * value an operation would set. Words and views are `@whombat/client/home-box-app`'s, shared with the web.
 */
import {
  fillWords,
  type HomeError,
  type HomeOperationNames,
  type HomeOperationPurpose,
  type HomeOperationReviewView,
  type HomeOperationRowView,
  type HomeOperationWords,
  homeAppError,
  homeAppErrorText,
  homeImportGapsView,
  homeImportOperationLines,
  homeOperationLookAgain,
  homeOperationRefusalText,
  homeOperationReviewView,
  homeOperationWords,
  type ImportOperationCounts,
} from '@whombat/client/home-box-app';
import {
  type HomeImportGapsState,
  type HomeOperationReviewState,
  homeOwnershipReviewNote,
  useHomeImportGaps,
  useHomeOperationReview,
  useHomeRules,
  useHomeScenes,
  useHomeSwitchReview,
} from '@whombat/client/home-box-app/react';
import type { LucideIcon } from 'lucide-react-native';
import { useEffect, useMemo, useState } from 'react';
import { View } from 'react-native';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import {
  ChevronDown,
  ChevronUp,
  CircleAlert,
  CircleDot,
  CircleMinus,
  Clock,
  Info,
  Layers,
  RefreshCw,
  ShieldCheck,
  SlidersHorizontal,
  TriangleAlert,
} from '../../ui/icons';
import { Sheet, SheetScrollView } from '../../ui/sheet';
import { Touchable } from '../../ui/Touchable';
import { warnWash } from './controls';
import { HomeCard, HomeCardHead } from './parts';
import { announce, PilotButton } from './roomPilotParts';
import { HomeEditorButton } from './rules';
import {
  type HomeRulesHere,
  homeOperationReviewsHere,
  useHomeDeviceNames,
  type useHomeRulesKit,
} from './rulesHere';

type OW = HomeOperationWords;
type Kit = ReturnType<typeof useHomeRulesKit>;

const KIND_ICONS: Record<HomeOperationRowView['kind'], LucideIcon> = {
  write: SlidersHorizontal,
  scene: Layers,
  quiet: CircleMinus,
  wait: Clock,
  other: CircleDot,
};

/** The deepest a step is drawn in; deeper ones say where they are in their place line. */
const DEPTH_MAX = 4;

/** The names the rows use: each device, scene and automation of this Home box by its own name. */
export function useOperationNames(rules: HomeRulesHere | null): HomeOperationNames {
  const on = homeOperationReviewsHere(rules);
  const devices = useHomeDeviceNames(rules).names;
  const scenes = useHomeScenes(rules?.app ?? null, undefined, on);
  const list = useHomeRules(rules?.app ?? null, { enabled: on });
  const all = list.data?.rules;
  return useMemo(() => {
    const scene = new Map((scenes.data ?? []).map((s) => [s.scene, s.name] as const));
    const rule = new Map((all ?? []).map((x) => [x.rule, x.name] as const));
    return {
      device: (id) => devices.get(id) ?? null,
      scene: (id) => scene.get(id) ?? null,
      rule: (id) => rule.get(id) ?? null,
    };
  }, [devices, scenes.data, all]);
}

/* The parts ------------------------------------------------------------------------------------------------------ */

/** Each step, in order, nested under what it depends on; a step that can't run as written says why under it. */
export function OperationRows({ view }: { view: HomeOperationReviewView }) {
  const theme = useTheme();
  const wash = warnWash(theme);
  return (
    <View style={{ borderTopWidth: 1, borderTopColor: theme.colors.line }} testID="home-operation-rows">
      {view.rows.map((row) => {
        const Icon = KIND_ICONS[row.kind];
        const spoken = [
          `${row.n}.`,
          ...row.guards,
          row.title,
          row.detail ?? '',
          row.place,
          row.issue ? `${row.issue.label}: ${row.issue.text}` : '',
        ]
          .filter(Boolean)
          .join(', ');
        return (
          <View
            key={row.key}
            accessible
            accessibilityLabel={spoken}
            testID={`home-operation-${row.kind}`}
            style={{
              flexDirection: 'row',
              gap: 10,
              paddingVertical: 10,
              paddingRight: 16,
              paddingLeft: 16 + Math.min(row.depth, DEPTH_MAX) * 14,
              borderBottomWidth: 1,
              borderBottomColor: theme.colors.line,
            }}
          >
            <Text
              size={12}
              mono
              color={theme.colors.mut}
              style={{ width: 22, marginTop: 7, textAlign: 'right' }}
            >
              {row.n}
            </Text>
            <View
              style={{
                width: 28,
                height: 28,
                borderRadius: 8,
                alignItems: 'center',
                justifyContent: 'center',
                backgroundColor: theme.colors.sf2,
              }}
            >
              <Icon size={15} color={theme.colors.ink2} strokeWidth={1.8} />
            </View>
            <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
              {row.guards.length ? (
                <Text size={12} lh={1.35} color={theme.colors.mut}>
                  {row.guards.join(' › ')}
                </Text>
              ) : null}
              <Text size={14.5} weight={600} lh={1.35}>
                {row.title}
              </Text>
              {row.detail ? (
                <Text size={13} lh={1.4} color={theme.colors.ink2}>
                  {row.detail}
                </Text>
              ) : null}
              <Text size={11.5} mono color={theme.colors.mut}>
                {row.place}
              </Text>
              {row.issue ? (
                <View
                  testID={row.issue.blocks ? 'home-operation-issue-blocks' : 'home-operation-issue-passes'}
                  style={{
                    flexDirection: 'row',
                    alignItems: 'flex-start',
                    gap: 7,
                    marginTop: 4,
                    paddingVertical: 7,
                    paddingHorizontal: 9,
                    borderRadius: 9,
                    backgroundColor: row.issue.blocks ? theme.colors.sf2 : wash.bg,
                    borderWidth: row.issue.blocks ? 1 : 0,
                    borderColor: theme.colors.bad,
                  }}
                >
                  <View style={{ marginTop: 1 }}>
                    {row.issue.blocks ? (
                      <CircleAlert size={14} color={theme.colors.bad} strokeWidth={1.9} />
                    ) : (
                      <Info size={14} color={theme.colors.warnText} strokeWidth={1.9} />
                    )}
                  </View>
                  <Text size={13} lh={1.4} color={theme.colors.ink2} style={{ flex: 1 }}>
                    <Text
                      size={13}
                      weight={600}
                      color={row.issue.blocks ? theme.colors.bad : theme.colors.warnText}
                    >
                      {row.issue.label}
                    </Text>
                    {` · ${row.issue.text}`}
                  </Text>
                </View>
              ) : null}
            </View>
          </View>
        );
      })}
    </View>
  );
}

/** A line with its mark: what Home would accept, a refusal, a note. */
function Line({
  icon: Icon,
  text,
  tone,
  testID,
  live = false,
}: {
  icon: LucideIcon;
  text: string;
  tone: 'ok' | 'warn' | 'bad' | 'plain';
  testID?: string;
  live?: boolean;
}) {
  const theme = useTheme();
  const color =
    tone === 'ok'
      ? theme.colors.okText
      : tone === 'warn'
        ? theme.colors.warnText
        : tone === 'bad'
          ? theme.colors.bad
          : theme.colors.mut;
  return (
    <View
      accessible
      accessibilityLabel={text}
      {...(live && { accessibilityLiveRegion: 'polite' as const })}
      {...(testID && { testID })}
      style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 8 }}
    >
      <View style={{ marginTop: 2 }}>
        <Icon size={15} color={color} strokeWidth={1.9} />
      </View>
      <Text
        size={13.5}
        lh={1.45}
        color={tone === 'plain' ? theme.colors.mut : theme.colors.ink2}
        style={{ flex: 1 }}
      >
        {text}
      </Text>
    </View>
  );
}

/** The counts, whether Home would accept it and why not, its approval, and the scenes it can't run whole. */
export function OperationSummary({ view, w }: { view: HomeOperationReviewView; w: OW }) {
  const theme = useTheme();
  const wash = warnWash(theme);
  return (
    <View style={{ gap: 10 }} testID={`home-operation-summary-${view.tone}`}>
      <Text size={13} lh={1.4} color={theme.colors.mut}>
        {view.counts}
      </Text>
      {view.verdict.length ? (
        <Line
          icon={view.tone === 'ok' ? ShieldCheck : view.tone === 'warn' ? Info : TriangleAlert}
          tone={view.tone}
          text={view.verdict.join(' ')}
        />
      ) : null}
      {view.grant.held || view.grant.changed || view.grant.will ? (
        <View
          testID="home-operation-grant"
          style={{
            gap: 4,
            paddingVertical: 9,
            paddingHorizontal: 11,
            borderRadius: 10,
            backgroundColor: theme.colors.sf2,
          }}
        >
          <Text size={11} weight={500} mono tracking={0.05} color={theme.colors.mut}>
            {w.grant.title.toUpperCase()}
          </Text>
          {view.grant.held ? (
            <Text size={13.5} lh={1.45} color={theme.colors.ink2}>
              {view.grant.held}
            </Text>
          ) : null}
          {view.grant.changed ? (
            <Text size={13.5} lh={1.45} color={theme.colors.warnText} testID="home-operation-changed">
              {view.grant.changed}
            </Text>
          ) : null}
          {view.grant.will ? (
            <Text size={13.5} lh={1.45} color={theme.colors.ink2}>
              {view.grant.will}
            </Text>
          ) : null}
        </View>
      ) : null}
      {view.partial ? (
        <View
          testID="home-operation-partial"
          style={{
            gap: 4,
            paddingVertical: 9,
            paddingHorizontal: 11,
            borderRadius: 10,
            backgroundColor: wash.bg,
          }}
        >
          <Text size={13.5} weight={600}>
            {view.partial.title}
          </Text>
          {view.partial.lines.map((line) => (
            <Text key={line} size={13} lh={1.45} color={theme.colors.ink2}>
              {`• ${line}`}
            </Text>
          ))}
          <Text size={12.5} lh={1.4} color={theme.colors.mut}>
            {view.partial.fix}
          </Text>
        </View>
      ) : null}
    </View>
  );
}

/** A review's state, or what it shows: reading as it goes, gone, changing, offline, or another failure. */
export function OperationReviewBody({
  state,
  names,
  purpose,
  w,
  locale,
  onAgain,
  rows = true,
  burstEffect = null,
  goneText,
  doubt = false,
}: {
  state: HomeOperationReviewState;
  names: HomeOperationNames;
  purpose: HomeOperationPurpose;
  w: OW;
  locale: string | null;
  onAgain: () => void;
  rows?: boolean;
  burstEffect?: string | null;
  goneText?: string;
  /** Home Assistant may still run what this takes over: the summary gives no all-clear. */
  doubt?: boolean;
}) {
  const theme = useTheme();
  if (state.state === 'idle') return null;
  if (state.state === 'gone' || state.state === 'changing' || state.state === 'failed') {
    const text =
      state.state === 'gone'
        ? (goneText ?? w.sheet.gone)
        : state.state === 'changing'
          ? w.sheet.changed
          : state.error?.code === 'unreachable'
            ? w.sheet.offline
            : state.error?.code === 'not_allowed'
              ? w.sheet.notAllowed
              : w.sheet.failed;
    return (
      <View
        style={{ gap: 8, paddingHorizontal: 16, paddingVertical: 12 }}
        testID={`home-operation-${state.state}`}
      >
        <Line icon={TriangleAlert} tone="warn" text={text} live />
        {state.state !== 'gone' ? (
          <HomeEditorButton label={w.sheet.readAgain} icon={RefreshCw} onPress={onAgain} />
        ) : null}
      </View>
    );
  }
  const review = state.review;
  if (!review)
    return (
      <View style={{ paddingHorizontal: 16, paddingVertical: 12 }} testID="home-operation-reading">
        <Text size={13.5} color={theme.colors.mut}>
          {w.sheet.reading}
        </Text>
      </View>
    );
  const view = homeOperationReviewView(review, {
    names,
    purpose,
    locale,
    burstEffect,
    ownershipInDoubt: doubt,
  });
  return (
    <View testID={`home-operation-${state.state}`}>
      <View style={{ paddingHorizontal: 16, paddingTop: 4, paddingBottom: 12, gap: 10 }}>
        {state.restarted ? <Line icon={RefreshCw} tone="plain" text={w.sheet.changed} live /> : null}
        <OperationSummary view={view} w={w} />
      </View>
      {rows ? <OperationRows view={view} /> : null}
      {view.progress ? (
        <View style={{ paddingHorizontal: 16, paddingVertical: 10 }} accessibilityLiveRegion="polite">
          <Text size={13} color={theme.colors.mut}>
            {view.progress}
          </Text>
        </View>
      ) : null}
    </View>
  );
}

/* Switching on --------------------------------------------------------------------------------------------------- */

/**
 * The sheet a switch on opens from 2.28 (from a row, an automation's page, the switch-over or Take over anyway): what
 * the automation sends and what every automation that switches on with it sends, each read whole, then Switch on,
 * which names what the person saw. A refusal stays in the sheet with why, and a changed review is read again. Each
 * screen with the automations' switch keeps one.
 */
export function HomeSwitchReviewSheet({ rules, kit }: { rules: HomeRulesHere | null; kit: Kit }) {
  const w = homeOperationWords(kit.options.o.locale ?? null);
  const ask = kit.switching.review;
  const [busy, setBusy] = useState(false);
  return (
    <Sheet
      visible={ask !== null}
      onClose={kit.switching.cancelReview}
      label={ask?.approve ? w.sheet.approve : w.sheet.switchOn}
      dismissible={!busy}
      maxHeight="92%"
    >
      {ask && rules ? (
        <SwitchReview key={`${ask.rule}:${ask.approve}`} rules={rules} kit={kit} w={w} onBusy={setBusy} />
      ) : null}
    </Sheet>
  );
}

function SwitchReview({
  rules,
  kit,
  w,
  onBusy,
}: {
  rules: HomeRulesHere;
  kit: Kit;
  w: OW;
  onBusy: (busy: boolean) => void;
}) {
  const theme = useTheme();
  const names = useOperationNames(rules);
  const ask = kit.switching.review;
  const review = useHomeSwitchReview(rules.app, ask?.rule ?? null, kit.options.o.locale);
  const [refused, setRefused] = useState<HomeError | null>(null);
  const [busy, setBusy] = useState(false);
  const [openPeers, setOpenPeers] = useState<ReadonlySet<string>>(new Set());
  const locale = kit.options.o.locale ?? null;
  const refusal = refused
    ? (homeOperationRefusalText(refused, { names, purpose: 'switch', locale }) ??
      homeAppErrorText(refused, { locale }))
    : null;
  useEffect(() => announce(refusal), [refusal]);
  if (!ask) return null;
  const name = names.rule?.(ask.rule) ?? '';
  const peers = review.main.state === 'ready' ? review.main.review.together : [];
  const blockedPeer = review.peers.find(
    (p) => review.burstEffects.has(p.rule) || (p.review.state === 'ready' && !p.review.review.accepts),
  );
  const go = async () => {
    if (!review.reviewed || busy) return;
    setBusy(true);
    onBusy(true);
    setRefused(null);
    const err = await kit.switching.confirm(review.reviewed);
    setBusy(false);
    onBusy(false);
    if (!err) return;
    setRefused(err);
    if (homeOperationLookAgain(err)) review.again();
  };
  const label = peers.length
    ? w.sheet.switchOnAll(peers.length + 1)
    : ask.approve
      ? w.sheet.approve
      : w.sheet.switchOn;
  const hint = refusal
    ? null
    : blockedPeer
      ? fillWords(w.sheet.peerCant, { name: names.rule?.(blockedPeer.rule) ?? '' })
      : review.reading && review.total > 1
        ? fillWords(w.sheet.peers, { read: String(review.read), total: String(review.total) })
        : review.reading
          ? w.sheet.readAll
          : null;
  return (
    <SheetScrollView
      contentContainerStyle={{ paddingBottom: 12 }}
      testID={`home-operation-sheet-${ask.rule}`}
    >
      <View style={{ paddingHorizontal: 20, paddingTop: 4, paddingBottom: 12, gap: 6 }}>
        <Text size={21} weight={700} lh={1.2} tracking={-0.02} accessibilityRole="header">
          {fillWords(ask.approve ? w.sheet.approveTitle : w.sheet.switchOnTitle, { name })}
        </Text>
        <Text size={14} lh={1.45} color={theme.colors.mut}>
          {w.sheet.lead}
        </Text>
        {peers.length ? (
          <Text size={14} lh={1.45} color={theme.colors.mut}>
            {w.sheet.group(peers.length)}
          </Text>
        ) : null}
        {ask.ownership ? (
          <OwnershipDoubt text={homeOwnershipReviewNote(ask.ownership, kit.options.o)} />
        ) : null}
      </View>
      <View style={{ paddingHorizontal: 12, gap: 10 }}>
        <HomeCard>
          {peers.length ? <HomeCardHead title={w.sheet.itself} /> : null}
          <OperationReviewBody
            state={review.main}
            burstEffect={review.burstEffects.get(ask.rule)}
            names={names}
            purpose="switch"
            w={w}
            locale={locale}
            onAgain={review.again}
            doubt={!!ask.ownership}
          />
        </HomeCard>
        {review.peers.map((p) => {
          const peerName = names.rule?.(p.rule) ?? w.sheet.also;
          const blocks =
            review.burstEffects.has(p.rule) || (p.review.state === 'ready' && !p.review.review.accepts);
          const open = blocks || openPeers.has(p.rule);
          return (
            <HomeCard key={p.rule}>
              <Touchable
                accessibilityRole="button"
                accessibilityLabel={`${peerName}, ${w.sheet.also}`}
                accessibilityState={{ expanded: open }}
                feedback="wash"
                ringRadius={16}
                testID={`home-operation-peer-${p.rule}`}
                onPress={() =>
                  setOpenPeers((s) => {
                    const next = new Set(s);
                    if (next.has(p.rule)) next.delete(p.rule);
                    else next.add(p.rule);
                    return next;
                  })
                }
                style={{
                  minHeight: 52,
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: 10,
                  paddingHorizontal: 16,
                  paddingVertical: 10,
                }}
              >
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text size={15} weight={600}>
                    {peerName}
                  </Text>
                  <Text size={12.5} color={theme.colors.mut}>
                    {w.sheet.also}
                  </Text>
                </View>
                {blocks ? <TriangleAlert size={16} color={theme.colors.bad} strokeWidth={1.9} /> : null}
                {open ? (
                  <ChevronUp size={18} color={theme.colors.mut} strokeWidth={1.9} />
                ) : (
                  <ChevronDown size={18} color={theme.colors.mut} strokeWidth={1.9} />
                )}
              </Touchable>
              {open ? (
                <View style={{ borderTopWidth: 1, borderTopColor: theme.colors.line, paddingTop: 10 }}>
                  <OperationReviewBody
                    state={p.review}
                    burstEffect={review.burstEffects.get(p.rule)}
                    names={names}
                    purpose="switch"
                    w={w}
                    locale={locale}
                    onAgain={review.again}
                    doubt={!!ask.ownership}
                  />
                </View>
              ) : null}
            </HomeCard>
          );
        })}
      </View>
      <View style={{ paddingHorizontal: 20, paddingTop: 14, gap: 12 }}>
        {refusal ? (
          <Line icon={TriangleAlert} tone="bad" text={refusal} testID="home-operation-refused" live />
        ) : null}
        {hint ? (
          <Line
            icon={blockedPeer ? TriangleAlert : Clock}
            tone={blockedPeer ? 'bad' : 'plain'}
            text={hint}
            live
          />
        ) : null}
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          <PilotButton label={w.sheet.cancel} grow disabled={busy} onPress={kit.switching.cancelReview} />
          <PilotButton
            label={busy ? w.sheet.switching : label}
            kind="primary"
            grow
            busy={busy}
            disabled={!review.reviewed}
            onPress={() => void go()}
          />
        </View>
      </View>
    </SheetScrollView>
  );
}

/** The review's warning, drawn as the rule's own note: Home Assistant may still run what this takes over. */
function OwnershipDoubt({ text }: { text: string }) {
  const theme = useTheme();
  return (
    <View
      accessible
      accessibilityLabel={text}
      testID="home-operation-ownership"
      style={{
        flexDirection: 'row',
        alignItems: 'flex-start',
        gap: 8,
        marginTop: 4,
        paddingVertical: 8,
        paddingHorizontal: 11,
        borderRadius: 10,
        backgroundColor: warnWash(theme).bg,
      }}
    >
      <View style={{ marginTop: 1 }}>
        <TriangleAlert size={15} color={theme.colors.warnText} strokeWidth={1.75} />
      </View>
      <Text size={13.5} lh={1.45} color={theme.colors.ink} style={{ flex: 1 }}>
        {text}
      </Text>
    </View>
  );
}

/* An automation's page ------------------------------------------------------------------------------------------- */

/**
 * What a saved automation sends now and the approval it holds, folded until opened; Approve again when its approval
 * no longer covers what it sends (terms changed since, or unreadable). Owners and admins of a Home box at 2.28.
 */
export function HomeRuleOperationsCard({
  rules,
  kit,
  rule,
  on,
  burstEffect,
}: {
  rules: HomeRulesHere;
  kit: Kit;
  rule: string;
  on: boolean;
  burstEffect: string | null;
}) {
  const theme = useTheme();
  const locale = kit.options.o.locale ?? null;
  const w = homeOperationWords(locale);
  const names = useOperationNames(rules);
  const [open, setOpen] = useState(false);
  const of = useMemo(() => ({ of: 'rule' as const, rule }), [rule]);
  // The approval shows from the first page; every step once opened.
  const glance = useHomeOperationReview(rules.app, of, { firstPageOnly: true, limit: 1, enabled: !open });
  const whole = useHomeOperationReview(rules.app, of, { enabled: open });
  const state = open ? whole.review : glance.review;
  const review = state.state === 'reading' || state.state === 'ready' ? state.review : null;
  const held = review?.held ?? null;
  const again =
    on &&
    !burstEffect &&
    review !== null &&
    (held === null || held.state === 'unreadable' || held.changed.length > 0);
  return (
    <HomeCard>
      <HomeCardHead icon={ShieldCheck} warn={again} title={w.card.title} sub={w.card.sub} />
      <OperationReviewBody
        state={state}
        names={names}
        purpose="look"
        w={w}
        locale={locale}
        onAgain={open ? whole.again : glance.again}
        rows={open}
        burstEffect={burstEffect}
      />
      <View
        style={{
          flexDirection: 'row',
          flexWrap: 'wrap',
          gap: 4,
          paddingHorizontal: 8,
          paddingVertical: 4,
          borderTopWidth: 1,
          borderTopColor: theme.colors.line,
        }}
      >
        <HomeEditorButton
          label={open ? w.card.hide : w.card.show}
          icon={open ? ChevronUp : ChevronDown}
          onPress={() => setOpen((v) => !v)}
        />
        {again ? (
          <HomeEditorButton
            label={w.card.approveAgain}
            icon={ShieldCheck}
            onPress={() => kit.switching.approve(rule)}
          />
        ) : null}
      </View>
    </HomeCard>
  );
}

/* The editors ---------------------------------------------------------------------------------------------------- */

/**
 * What a draft on the screen would send, before Save: read whole each time the Home box answers a new draft.
 * `reviewed` is the digest Save names once every step was read and Home would accept it; `blocked` says Save waits.
 * A Home box below 2.28 reviews nothing: `spoken` false, and Save works as before.
 */
export function useDraftOperationReview(rules: HomeRulesHere | null, draft: string | null) {
  const spoken = homeOperationReviewsHere(rules);
  const of = useMemo(() => (draft ? { of: 'draft' as const, draft } : null), [draft]);
  const { review, again } = useHomeOperationReview(rules?.app ?? null, spoken ? of : null);
  const reviewed =
    review.state === 'ready' &&
    review.review.accepts &&
    review.review.effects.length === review.review.counts.effects
      ? review.review.digest
      : null;
  return { spoken, review, again, reviewed, blocked: spoken && draft !== null && reviewed === null };
}

/** Why a save was refused, from the refusal beside the error; null for an error older Home boxes also said. */
export function saveRefusalText(
  names: HomeOperationNames,
  locale: string | null,
  err: unknown,
): string | null {
  return homeOperationRefusalText(homeAppError(err), { names, purpose: 'save', locale });
}

/** The editor's card: what the draft would send, read again with each new draft. */
export function HomeDraftOperationsCard({
  rules,
  state,
  again,
  scene = false,
  held,
  locale,
}: {
  rules: HomeRulesHere;
  state: HomeOperationReviewState;
  again: () => void;
  scene?: boolean;
  /** A saved scene's own review, for the approval it holds now (its first page is enough). */
  held?: HomeOperationReviewState;
  locale: string | null;
}) {
  const theme = useTheme();
  const w = homeOperationWords(locale);
  const names = useOperationNames(rules);
  const heldView =
    held && (held.state === 'reading' || held.state === 'ready') && held.review
      ? homeOperationReviewView(held.review, { names, purpose: 'look', locale })
      : null;
  return (
    <HomeCard>
      <HomeCardHead
        icon={ShieldCheck}
        title={scene ? w.card.sceneTitle : w.card.draftTitle}
        sub={w.card.draftSub}
      />
      <View accessibilityLiveRegion="polite" testID={`home-draft-operations-${state.state}`}>
        {heldView?.grant.held ? (
          <View style={{ paddingHorizontal: 16, paddingBottom: 10, gap: 4 }} testID="home-operation-held">
            <Text size={13.5} lh={1.45} color={theme.colors.ink2}>
              {heldView.grant.held}
            </Text>
            {heldView.grant.changed ? (
              <Text size={13.5} lh={1.45} color={theme.colors.warnText}>
                {heldView.grant.changed}
              </Text>
            ) : null}
          </View>
        ) : null}
        {state.state === 'idle' ? (
          <View style={{ paddingHorizontal: 16, paddingBottom: 14 }}>
            <Text size={13.5} color={theme.colors.mut}>
              {w.card.waiting}
            </Text>
          </View>
        ) : (
          <OperationReviewBody
            state={state}
            names={names}
            purpose="save"
            w={w}
            locale={locale}
            onAgain={again}
            goneText={w.card.draftGone}
          />
        )}
      </View>
    </HomeCard>
  );
}

/* Bring in ------------------------------------------------------------------------------------------------------- */

/** What Bring in counted of operations, under its preview or after it brought the home in (2.28); nothing below. */
export function HomeImportOperationsNote({
  answer,
  locale,
  inset = false,
}: {
  /** The preview or commit as the Home box answered it: only a Home box at 2.28 or later says its `operations`. */
  answer: unknown;
  locale: string | null;
  /** Inside a card: kept off its edges. */
  inset?: boolean;
}) {
  const theme = useTheme();
  const w = homeOperationWords(locale);
  const counts = (answer as { operations?: ImportOperationCounts } | null | undefined)?.operations;
  const lines = homeImportOperationLines(counts, { locale });
  if (!lines) return null;
  const note = (
    <View
      testID="home-import-operations"
      style={{
        gap: 8,
        paddingVertical: 12,
        paddingHorizontal: 14,
        borderRadius: 12,
        backgroundColor: theme.colors.sf2,
      }}
    >
      <Text size={14} weight={600}>
        {w.bringIn.title}
      </Text>
      {lines.lines.map((l) => (
        <Line
          key={l.key}
          icon={l.warn ? TriangleAlert : ShieldCheck}
          tone={l.warn ? 'warn' : 'ok'}
          text={l.text}
        />
      ))}
    </View>
  );
  return inset ? (
    <View style={{ paddingHorizontal: 12, paddingTop: 4, paddingBottom: 12 }}>{note}</View>
  ) : (
    note
  );
}

/**
 * The calls the last Bring in left with Home Assistant, a page at a time: counted by why and by kind, then each by its
 * place in the automation or script. Owners and admins of a Home box at 2.28.
 */
export function HomeImportGapsCard({ rules, locale }: { rules: HomeRulesHere; locale: string | null }) {
  const w = homeOperationWords(locale);
  const on = homeOperationReviewsHere(rules);
  const { gaps, restarted, more, again } = useHomeImportGaps(rules.app, on);
  if (!on || gaps.state === 'idle') return null;
  return (
    <HomeCard>
      <HomeCardHead icon={Layers} title={w.gaps.title} sub={w.gaps.lead} />
      <GapsBody state={gaps} restarted={restarted} more={more} again={again} w={w} locale={locale} />
    </HomeCard>
  );
}

function GapsBody({
  state,
  restarted,
  more,
  again,
  w,
  locale,
}: {
  state: HomeImportGapsState;
  restarted: boolean;
  more: () => void;
  again: () => void;
  w: OW;
  locale: string | null;
}) {
  const theme = useTheme();
  const pad = { paddingHorizontal: 16, paddingBottom: 14 };
  if (state.state === 'idle') return null;
  if (state.state === 'none')
    return (
      <View style={pad} testID="home-import-gaps-none">
        <Line icon={ShieldCheck} tone="plain" text={w.gaps.noList} />
      </View>
    );
  const gaps =
    state.state === 'ready' || state.state === 'reading' || state.state === 'failed' ? state.gaps : null;
  if (!gaps) {
    if (state.state === 'failed')
      return (
        <View style={[pad, { gap: 8 }]} testID="home-import-gaps-failed">
          <Line
            icon={TriangleAlert}
            tone="warn"
            text={state.error?.code === 'unreachable' ? w.gaps.offline : w.gaps.failed}
            live
          />
          <HomeEditorButton label={w.gaps.readAgain} icon={RefreshCw} onPress={again} />
        </View>
      );
    return (
      <View style={pad}>
        <Text size={13.5} color={theme.colors.mut}>
          {w.sheet.reading}
        </Text>
      </View>
    );
  }
  const view = homeImportGapsView(gaps, { locale });
  if (gaps.total === 0 && !gaps.skipped)
    return (
      <View style={pad} testID="home-import-gaps-empty">
        <Line icon={ShieldCheck} tone="ok" text={w.gaps.none} />
      </View>
    );
  return (
    <View testID={`home-import-gaps-${state.state}`}>
      <View style={[pad, { gap: 8 }]}>
        {restarted ? <Line icon={RefreshCw} tone="plain" text={w.gaps.changed} live /> : null}
        <Text size={13} color={theme.colors.mut}>{`${view.total} · ${view.kept}`}</Text>
        {view.skipped ? <Line icon={TriangleAlert} tone="warn" text={view.skipped} /> : null}
        {[
          { title: w.gaps.byReason, items: view.reasons },
          { title: w.gaps.byFamily, items: view.families },
        ].map((group) => (
          <View key={group.title} style={{ gap: 2 }}>
            <Text size={11} weight={500} mono tracking={0.05} color={theme.colors.mut}>
              {group.title.toUpperCase()}
            </Text>
            {group.items.map((x) => (
              <View
                key={x.key}
                accessible
                accessibilityLabel={`${x.label}, ${x.count}`}
                style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 10, paddingVertical: 2 }}
              >
                <Text size={13.5} color={theme.colors.ink2} style={{ flex: 1 }}>
                  {x.label}
                </Text>
                <Text size={13.5} weight={600}>
                  {String(x.count)}
                </Text>
              </View>
            ))}
          </View>
        ))}
      </View>
      <View style={{ borderTopWidth: 1, borderTopColor: theme.colors.line }} testID="home-import-gap-rows">
        {view.rows.map((g) => (
          <View
            key={g.key}
            accessible
            accessibilityLabel={`${g.title}, ${g.source}, ${g.place}, ${g.reason}`}
            style={{
              gap: 2,
              paddingVertical: 10,
              paddingHorizontal: 16,
              borderBottomWidth: 1,
              borderBottomColor: theme.colors.line,
            }}
          >
            <Text size={14} weight={600}>
              {g.title}
            </Text>
            <Text size={12.5} color={theme.colors.mut}>
              {`${g.source} · `}
              <Text size={12} mono color={theme.colors.mut}>
                {g.place}
              </Text>
            </Text>
            <Text size={13} lh={1.4} color={theme.colors.ink2}>
              {g.reason}
            </Text>
          </View>
        ))}
      </View>
      {state.state === 'failed' ? (
        <View style={{ paddingHorizontal: 16, paddingTop: 10 }}>
          <Line
            icon={TriangleAlert}
            tone="bad"
            text={state.error?.code === 'unreachable' ? w.gaps.offline : w.gaps.failed}
            live
          />
        </View>
      ) : null}
      {view.more ? (
        <View style={{ paddingHorizontal: 8, paddingVertical: 4 }}>
          <PilotButton
            label={w.gaps.more}
            icon={ChevronDown}
            kind="bare"
            busy={state.state === 'reading'}
            onPress={more}
          />
        </View>
      ) : null}
    </View>
  );
}
