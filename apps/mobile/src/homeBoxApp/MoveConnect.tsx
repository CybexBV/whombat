/**
 * Step 1 of Migrate from Home Assistant on the phone: Connect. It opens on the address and token, which work with the
 * Home box alone, also without the internet. Home asks the person's Whombats nothing until the person picks one their
 * Whombats reach (docs/decisions/product-apps.md). Then, where the app holds sessions with their Whombats, it lists the
 * Home Assistants they reach, each tested; when exactly one works Home chooses it by itself, else the person picks. One
 * that can't be used stays in sight, faded, with why and what to do. Continue has that Whombat make the Home box a
 * token of its own. Whombat Home holds no such session: picking one opens the website at this move, in one browser
 * tab, after saying what happens there, and back in Home the move opens where it now stands.
 */
import {
  type HomeMoveConnectRow,
  type HomeMoveConnectView,
  homeMoveConnectView,
  homeMoveFill,
  homeMoveHead,
  homeMoveManualProblem,
  homeMoveScreen,
  homeMoveToBringIn,
  homeMoveTokenLine,
  homeMoveUrlOk,
  type Migration,
} from '@whombat/client/home-box-app';
import {
  HomeAssistantConnectError,
  HomeHandOverError,
  type HomeMigrateWhombat,
  useHomeAssistantConnect,
  useHomeHaCandidates,
  useHomeHandOver,
  useHomeMigrationSet,
  useHomeMoveLook,
} from '@whombat/client/home-box-app/react';
import { useState } from 'react';
import { View } from 'react-native';
import { Field } from '../managed/ui';
import { HomeCard } from '../screens/homeBox/parts';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { ChevronLeft, ChevronRight, Folder, Info, KeyRound, RefreshCw, TriangleAlert } from '../ui/icons';
import { Button } from '../ui/primitives';
import { Touchable } from '../ui/Touchable';
import { HomeWebHandoffSheet } from './HomeQuestionHandoff';
import { MoveFrame } from './moveFrame';
import {
  HaMark,
  MoveChip,
  type MoveCtx,
  MoveHead,
  MoveLink,
  MoveNote,
  SplitText,
  useMoveWhombats,
} from './moveParts';
import { Face } from './parts';
import { useHomeWebHandoff } from './questionHost';

/** Where Continue goes once the Home box reads this Home Assistant: Bring in, as the move now stands. */
function toBringIn(ctx: MoveCtx, next: Migration) {
  ctx.go(homeMoveScreen(next) === 'bring_in' ? {} : { step: 'bring_in' });
}

/** None of the person's Whombats, the same list every time, while the move may not ask them. */
const NO_WHOMBATS: readonly HomeMigrateWhombat[] = [];

export function ConnectScreen({ ctx, manual }: { ctx: MoveCtx; manual: boolean }) {
  const { here, home } = ctx;
  const look = useHomeMoveLook(here.box);
  const { whombats, looking } = useMoveWhombats();
  // The app holds sessions with the person's Whombats (or one is still opening): the list is asked here, else on the web.
  const held = whombats.length > 0 || looking;
  const asked = look.asked && held;
  const { answers, again, testing } = useHomeHaCandidates(asked ? whombats : NO_WHOMBATS, asked);
  const view = homeMoveConnectView(answers, ctx.home, ctx.o);
  const asking = asked && (testing || (looking && view.rows.length === 0));
  // Back from the website, the move opens where the Home box says it stands now.
  const web = useHomeWebHandoff({ box: here.box, home, page: { kind: 'move' }, onBack: () => ctx.go({}) });
  const pick = held
    ? () => {
        look.ask();
        ctx.go({ step: 'connect' });
      }
    : web.handoff
      ? web.start
      : null;
  if (manual || !asked)
    return (
      <>
        <Manual ctx={ctx} fromList={pick} back={asked} />
        {held ? null : <HomeWebHandoffSheet web={web} />}
      </>
    );
  return <FromWhombats ctx={ctx} view={view} asking={asking} again={again} whombats={whombats} />;
}

/** The step's bar: Back to where the move was opened from, and Later. */
const connectBar = (ctx: MoveCtx) => ({ back: ctx.from, onBack: ctx.later, later: ctx.later });

function FromWhombats({
  ctx,
  view,
  asking,
  again,
  whombats,
}: {
  ctx: MoveCtx;
  view: HomeMoveConnectView;
  asking: boolean;
  again: () => void;
  whombats: readonly HomeMigrateWhombat[];
}) {
  const { here, home, o, w, m: mig } = ctx;
  const theme = useTheme();
  const [picked, setPicked] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const handOver = useHomeHandOver(here.app, here.box, home, whombats);
  const set = useHomeMigrationSet(here.app);
  const works = view.rows.filter((r) => r.state === 'works');
  const chosen = works.find((r) => r.key === picked) ?? works.find((r) => r.key === view.first) ?? null;
  // Exactly one works: it is chosen, with no radio; a row that can't be used beside it still says why.
  const solo = view.chosen !== null;
  const none = view.none && !asking;
  // Home Assistants reached, but none can be used: each says why; nothing to pick, nothing to continue with.
  const cant = view.cant && !asking;
  const plain = solo || cant;
  const token = homeMoveTokenLine(home, o);
  const busy = handOver.isPending || set.isPending;

  const go = () => {
    if (!chosen) return;
    setProblem(null);
    const ha = mig.homeAssistant;
    // The Home box already reads this Home Assistant with a token of its own: no second token.
    if (ha && (ha.ha ?? ha.url) === (chosen.ha ?? chosen.url)) {
      if (homeMoveToBringIn(mig))
        return set.mutate(
          { do: 'step', step: 'bring_in' },
          { onSuccess: (next) => toBringIn(ctx, next), onError: ctx.fail },
        );
      return toBringIn(ctx, mig);
    }
    const via = chosen.via.find((v) => v.works) ?? chosen.via[0];
    if (!via) return;
    handOver.mutate(
      { via, ha: chosen.ha },
      {
        onSuccess: (next) => toBringIn(ctx, next),
        onError: (e) =>
          setProblem(
            e instanceof HomeHandOverError && e.step === 'set'
              ? w.failed
              : homeMoveFill(w.connect.makeFailed, { whombat: via.whombat }),
          ),
      },
    );
  };

  return (
    <MoveFrame
      w={w}
      bar={connectBar(ctx)}
      testID="home-move-connect"
      foot={
        none || cant ? null : (
          <Button
            label={handOver.isPending ? w.connect.making : w.continue}
            size="lg"
            busy={busy}
            disabled={!chosen || asking}
            onPress={go}
          />
        )
      }
    >
      <MoveHead head={homeMoveHead(1, o)} kick={w.kick} title={view.title} lead={view.lead} />
      {none ? (
        <>
          <Button
            label={view.manual}
            variant="secondary"
            icon={KeyRound}
            onPress={() => ctx.go({ step: 'connect', manual: true })}
          />
          <HomeCard>
            <NotHere view={view} again={again} asking={asking} />
          </HomeCard>
        </>
      ) : (
        <>
          <HomeCard>
            <View style={{ paddingTop: 14, paddingHorizontal: 16, paddingBottom: 10, gap: 2 }}>
              <Text size={16} weight={700} tracking={-0.01} accessibilityRole="header">
                {view.list}
              </Text>
              {view.tested ? (
                <Text size={13} color={theme.colors.mut}>
                  {view.tested}
                </Text>
              ) : null}
            </View>
            {view.rows.length === 0 ? (
              <View style={{ paddingHorizontal: 16, paddingBottom: 16 }}>
                <MoveChip tone="plain" text={view.testingLabel} busy />
              </View>
            ) : (
              <View
                accessibilityRole={plain ? undefined : 'radiogroup'}
                accessibilityLabel={plain ? undefined : view.list}
              >
                {view.rows.map((r, i) => (
                  <Candidate
                    key={r.key}
                    row={r}
                    first={i === 0}
                    solo={plain}
                    checked={chosen?.key === r.key}
                    testing={asking}
                    testingLabel={view.testingLabel}
                    onPick={() => setPicked(r.key)}
                  />
                ))}
              </View>
            )}
            {chosen?.folder ? (
              <View
                testID="home-move-folder"
                style={{
                  flexDirection: 'row',
                  gap: 10,
                  paddingHorizontal: 16,
                  paddingVertical: 14,
                  borderTopWidth: 1,
                  borderTopColor: theme.colors.line,
                }}
              >
                <Folder size={17} color={theme.colors.mut} strokeWidth={1.75} style={{ marginTop: 1 }} />
                <Text size={14} lh={1.5} color={theme.colors.ink2} style={{ flex: 1 }}>
                  {chosen.folder}
                </Text>
              </View>
            ) : null}
            {view.rows.length > 1 || cant ? <NotHere view={view} again={again} asking={asking} /> : null}
          </HomeCard>
          <MoveLink
            label={view.manual}
            icon={ChevronRight}
            onPress={() => ctx.go({ step: 'connect', manual: true })}
            testID="home-move-manual"
          />
          {cant ? null : <WhatContinue label={token.label} line={token.line} />}
        </>
      )}
      {problem ? <MoveNote warn icon={TriangleAlert} text={problem} /> : null}
    </MoveFrame>
  );
}

/** What Continue does, in one line under the list. */
function WhatContinue({ label, line }: { label: string; line: string }) {
  const theme = useTheme();
  return (
    <View style={{ flexDirection: 'row', gap: 10 }}>
      <KeyRound size={17} color={theme.colors.mut} strokeWidth={1.75} style={{ marginTop: 2 }} />
      <Text size={14} lh={1.55} color={theme.colors.ink2} style={{ flex: 1 }}>
        <Text size={14} lh={1.55} weight={600} color={theme.colors.ink}>
          {label}
        </Text>{' '}
        {line}
      </Text>
    </View>
  );
}

/** Not in the list? With Test again: under several, and when there is none. */
function NotHere({ view, again, asking }: { view: HomeMoveConnectView; again: () => void; asking: boolean }) {
  const theme = useTheme();
  return (
    <View
      testID="home-move-not-here"
      style={{ padding: 16, gap: 12, borderTopWidth: 1, borderTopColor: theme.colors.line }}
    >
      <View style={{ flexDirection: 'row', gap: 10 }}>
        <Info size={17} color={theme.colors.mut} strokeWidth={1.75} style={{ marginTop: 1 }} />
        <Text size={13.5} lh={1.5} color={theme.colors.ink2} style={{ flex: 1 }}>
          {view.notHere}
        </Text>
      </View>
      <Button
        label={asking ? view.testingLabel : view.testAgain}
        variant="secondary"
        icon={RefreshCw}
        busy={asking}
        onPress={again}
      />
    </View>
  );
}

/**
 * One Home Assistant as a Whombat reaches it, tested. A radio when two or more work, to pick one; a plain row when one
 * works, or when none can be used.
 */
function Candidate({
  row,
  first = true,
  solo,
  checked,
  testing,
  testingLabel,
  onPick,
}: {
  row: HomeMoveConnectRow;
  first?: boolean;
  solo: boolean;
  checked: boolean;
  testing: boolean;
  testingLabel: string;
  onPick: () => void;
}) {
  const theme = useTheme();
  const ok = row.state === 'works';
  const fade = ok ? 1 : 0.6;
  const words = (
    <View style={{ flex: 1, minWidth: 0, gap: 2, opacity: fade }}>
      <Text size={16} weight={700} tracking={-0.005}>
        {row.name}
      </Text>
      <SplitText s={row.at} size={13} />
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 7, marginTop: 6 }}>
        <Face name={row.whombat} size={20} />
        <Text size={13.5} color={theme.colors.ink2} style={{ flexShrink: 1 }}>
          {row.through}
        </Text>
      </View>
    </View>
  );
  const test = testing ? (
    <MoveChip tone="plain" text={testingLabel} busy />
  ) : (
    <View style={{ gap: 6 }}>
      <MoveChip tone={ok ? 'ok' : 'warn'} text={row.chip} />
      <Text size={13} lh={1.45} color={ok ? theme.colors.mut : theme.colors.warnText}>
        {row.line}
      </Text>
    </View>
  );
  if (solo)
    return (
      <View
        testID={`home-move-ha-${row.state}`}
        accessible
        accessibilityLabel={[
          row.name,
          `${row.at.before}${row.at.hole}${row.at.after}`,
          row.through,
          row.chip,
          ok ? null : row.line,
        ]
          .filter(Boolean)
          .join(', ')}
        style={{
          paddingHorizontal: 16,
          paddingVertical: 14,
          gap: 12,
          borderTopWidth: first ? 0 : 1,
          borderTopColor: theme.colors.line,
        }}
      >
        <View style={{ flexDirection: 'row', gap: 14 }}>
          <View
            style={{
              width: 44,
              height: 44,
              borderRadius: 12,
              backgroundColor: theme.colors.sf2,
              alignItems: 'center',
              justifyContent: 'center',
              opacity: fade,
            }}
          >
            <HaMark size={24} />
          </View>
          {words}
        </View>
        {test}
      </View>
    );
  return (
    <Touchable
      onPress={ok ? onPick : undefined}
      disabled={!ok}
      feedback="wash"
      accessibilityRole="radio"
      accessibilityState={{ checked, disabled: !ok }}
      accessibilityLabel={[
        row.name,
        `${row.at.before}${row.at.hole}${row.at.after}`,
        row.through,
        row.chip,
        row.line,
      ]
        .filter(Boolean)
        .join(', ')}
      testID={`home-move-ha-${row.state}`}
      style={{
        flexDirection: 'row',
        gap: 12,
        padding: 16,
        minHeight: 44,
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
          backgroundColor: ok ? theme.colors.sf : theme.colors.sf2,
        }}
      />
      <View style={{ flex: 1, minWidth: 0, gap: 10 }}>
        {words}
        {test}
      </View>
    </Touchable>
  );
}

/**
 * The address and a long-lived access token, given to the Home box by hand. `fromList` picks one the person's Whombats
 * reach instead: back to the list where it showed (`back`), else forward to it, or to the website.
 */
function Manual({ ctx, fromList, back }: { ctx: MoveCtx; fromList: (() => void) | null; back: boolean }) {
  const { here, home, o, w, m: mig } = ctx;
  const theme = useTheme();
  const [url, setUrl] = useState(mig.homeAssistant?.url ?? '');
  const [token, setToken] = useState('');
  const [problem, setProblem] = useState<ReturnType<typeof homeMoveManualProblem> | null>(null);
  const connect = useHomeAssistantConnect(here.app, home);
  const set = useHomeMigrationSet(here.app);
  const u = url.trim();
  const t = token.trim();
  const keeping = !!mig.homeAssistant && u === mig.homeAssistant.url && t === '';
  const busy = connect.isPending || set.isPending;

  const go = () => {
    setProblem(null);
    if (keeping) {
      if (homeMoveToBringIn(mig))
        return set.mutate(
          { do: 'step', step: 'bring_in' },
          { onSuccess: (next) => toBringIn(ctx, next), onError: ctx.fail },
        );
      return toBringIn(ctx, mig);
    }
    if (!homeMoveUrlOk(u)) return setProblem(homeMoveManualProblem('bad_url', o));
    connect.mutate(
      { url: u, token: t },
      {
        onSuccess: (next) => toBringIn(ctx, next),
        onError: (e) =>
          setProblem(homeMoveManualProblem(e instanceof HomeAssistantConnectError ? e.problem : 'failed', o)),
      },
    );
  };
  const err = (field: 'url' | 'token' | 'form') =>
    problem?.field === field ? <MoveNote warn icon={TriangleAlert} text={problem.text} /> : null;

  return (
    <MoveFrame
      w={w}
      bar={connectBar(ctx)}
      testID="home-move-connect-manual"
      foot={
        <Button
          label={busy ? w.manual.checking : w.continue}
          size="lg"
          busy={busy}
          disabled={!keeping && (u === '' || t === '')}
          onPress={go}
        />
      }
    >
      <MoveHead
        head={homeMoveHead(1, o)}
        kick={w.kick}
        title={homeMoveFill(w.connect.title, { home })}
        lead={w.manual.lead}
      />
      <HomeCard>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, padding: 16, paddingBottom: 4 }}>
          <View
            style={{
              width: 36,
              height: 36,
              borderRadius: 10,
              backgroundColor: theme.colors.sf2,
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <HaMark size={20} />
          </View>
          <Text size={16} weight={700} accessibilityRole="header">
            {w.manual.title}
          </Text>
        </View>
        <View style={{ padding: 16, gap: 14 }}>
          <Field
            label={w.manual.url}
            placeholder="http://homeassistant.local:8123"
            value={url}
            onChangeText={(v) => {
              setUrl(v);
              if (problem) setProblem(null);
            }}
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="url"
            testID="home-move-ha-url"
          />
          {err('url')}
          <Field
            label={w.manual.token}
            hint={problem?.field === 'token' ? undefined : w.manual.tokenHint}
            value={token}
            onChangeText={(v) => {
              setToken(v);
              if (problem) setProblem(null);
            }}
            autoCapitalize="none"
            autoCorrect={false}
            secureTextEntry
            mono
            testID="home-move-ha-token"
          />
          {err('token')}
        </View>
      </HomeCard>
      {fromList ? (
        <MoveLink
          label={w.manual.pick}
          icon={back ? ChevronLeft : ChevronRight}
          before={back}
          onPress={fromList}
          testID="home-move-from-whombats"
        />
      ) : null}
      <WhatContinue label={w.connect.what} line={w.manual.whatLine} />
      {err('form')}
    </MoveFrame>
  );
}
