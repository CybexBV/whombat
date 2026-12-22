/**
 * The checks on the real equipment and the steps to real use on the phone (Home API 2.57 climate, 2.58 water), which is
 * what the person holds while they stand at the valve. A check is walked through one step at a time while Home only
 * watches: the person moves the equipment, and no button here does. What stands between the rehearsal and real use is
 * listed by who can clear it; while Whombat hasn't released it the page says that nobody in a home can, and draws no
 * switch. Everything words and decides comes from `workflowsChecks.ts`.
 */
import type { HomeViewOptions } from '@whombat/client/home-box';
import {
  type HomeWorkflowCheckRowView,
  type HomeWorkflowNames,
  type HomeWorkflowReadyWords,
  type HomeWorkflowSensorRoles,
  type HomeWorkflowsAccess,
  type HomeWorkflowsWords,
  homeAppErrorText,
  homeWorkflowCheckBegin,
  homeWorkflowCheckFinishInput,
  homeWorkflowCheckSheet,
  homeWorkflowCheckStepInput,
  homeWorkflowChecksView,
  homeWorkflowGoLiveInput,
  homeWorkflowLiveView,
  homeWorkflowRehearseInput,
  homeWorkflowRequest,
  type WorkflowReadyKind,
} from '@whombat/client/home-box-app';
import {
  useHomeWorkflowCheck,
  useHomeWorkflowChecks,
  useHomeWorkflowLive,
  useHomeWorkflowReport,
} from '@whombat/client/home-box-app/react';
import { useEffect, useMemo, useState } from 'react';
import { Share, View } from 'react-native';
import type { HomeWorkflowsPlace } from '../../homeBoxApp/workflowsHere';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { FormField } from '../../ui/formField';
import {
  Check,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  CircleCheck,
  Eye,
  RefreshCw,
  ShieldCheck,
  Wrench,
} from '../../ui/icons';
import { Touchable } from '../../ui/Touchable';
import { ChoiceRow, NoteLine, PartHeading, workflowTone } from './HomeWorkflowsParts';
import {
  announce,
  HouseholdActions,
  HouseholdButton,
  HouseholdCard,
  HouseholdNoticeView,
  HouseholdQuiet,
  HouseholdRowView,
  HouseholdSheet,
  HouseholdTag,
  HouseholdText,
  useShownSheet,
} from './householdParts';
import { PILOT_TARGET } from './roomPilotParts';

interface Shared {
  w: HomeWorkflowsWords;
  r: HomeWorkflowReadyWords;
  kind: WorkflowReadyKind;
  place: HomeWorkflowsPlace;
  access: HomeWorkflowsAccess;
  names: HomeWorkflowNames;
  o: HomeViewOptions;
}

/** A heading that opens and closes what is under it, the whole row the target. */
export function Fold({
  title,
  tag,
  tone = null,
  open,
  onToggle,
  first = false,
  testID,
}: {
  title: string;
  tag?: string | null;
  tone?: 'sage' | 'amber' | null;
  open: boolean;
  onToggle: () => void;
  first?: boolean;
  testID?: string;
}) {
  const theme = useTheme();
  const Icon = open ? ChevronDown : ChevronRight;
  return (
    <Touchable
      accessibilityRole="button"
      accessibilityLabel={tag ? `${title}, ${tag}` : title}
      accessibilityState={{ expanded: open }}
      feedback="wash"
      ringRadius={theme.radii.button}
      onPress={onToggle}
      {...(testID !== undefined && { testID })}
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 9,
        minHeight: PILOT_TARGET,
        paddingVertical: 10,
        borderTopWidth: first ? 0 : 1,
        borderTopColor: theme.colors.line,
      }}
    >
      <Icon size={16} color={theme.colors.mut} strokeWidth={1.9} />
      <Text size={15.5} weight={600} lh={1.4} style={{ flex: 1, minWidth: 0 }}>
        {title}
      </Text>
      {tag ? <HouseholdTag text={tag} tone={tone} /> : null}
    </Touchable>
  );
}

/* The checks ------------------------------------------------------------------------------------------------------ */

export function WorkflowChecks({
  w,
  r,
  kind,
  place,
  access,
  names,
  roles,
  o,
}: Shared & { roles: HomeWorkflowSensorRoles }) {
  const c = r.checks;
  const shown = access.view === 'shown';
  const list = useHomeWorkflowChecks(place.app, kind, shown && place.connected);
  const check = useHomeWorkflowCheck(place.app, kind, {
    box: place.box,
    session: place.session,
    enabled: shown && place.connected,
  });
  const report = useHomeWorkflowReport(place.app, kind);
  const [folds, setFolds] = useState<ReadonlySet<string>>(() => new Set());
  const toggle = (key: string) =>
    setFolds((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  const view = useMemo(
    () => homeWorkflowChecksView(list.pages, kind, access, names, roles, list.now, o),
    [list.pages, kind, access, names, roles, list.now, o],
  );
  const note = check.note;
  const outcome =
    note.status === 'saved'
      ? c.saved[note.verdict]
      : note.status === 'lost'
        ? c.lost
        : note.status === 'refused'
          ? c.refused[note.why]
          : note.status === 'failed'
            ? homeAppErrorText(note.error, o)
            : null;
  useEffect(() => {
    if (outcome) announce(outcome);
  }, [outcome]);
  const start = (row: HomeWorkflowCheckRowView) => {
    if (row.state === 'open' && view?.open) {
      void check.resume(view.open);
      return;
    }
    const input = homeWorkflowCheckBegin(kind, row.row, view?.revision ?? 0, homeWorkflowRequest());
    if (input) void check.send(input);
  };
  const admin = shown && access.role !== 'member' && access.local && access.connected;
  return (
    <HouseholdCard title={c.title} right={view?.progress ? <HouseholdTag text={view.progress} /> : null}>
      <View testID="workflows-checks" style={{ gap: 4 }}>
        <HouseholdText text={c.lead} />
        {!check.walk && outcome ? (
          <HouseholdNoticeView
            icon={note.status === 'saved' ? CircleCheck : CircleAlert}
            tone={note.status === 'saved' ? 'plain' : 'warn'}
            text={outcome}
            action={{ label: w.hide, onPress: check.dismiss }}
          />
        ) : null}
        {list.error ? (
          <HouseholdNoticeView
            icon={CircleAlert}
            tone="warn"
            text={w.failed}
            action={{ label: w.readAgain, icon: RefreshCw, onPress: list.readAgain }}
          />
        ) : list.loading ? (
          <HouseholdQuiet text={w.loading} />
        ) : view && !view.groups.length ? (
          <HouseholdQuiet text={c.none} />
        ) : null}
        {view?.why && view.groups.length ? <NoteLine text={view.why} /> : null}
        {view?.first ? <NoteLine text={view.first} /> : null}
        {view?.groups.map((g) => {
          const left = g.rows.filter((x) => x.state !== 'passed').length;
          const open = folds.has(g.key) || g.rows.some((x) => x.state === 'open');
          return (
            <View key={g.key}>
              <Fold
                title={g.title}
                tag={left ? `${g.rows.length - left} / ${g.rows.length}` : c.state.passed}
                tone={left ? null : 'sage'}
                open={open}
                onToggle={() => toggle(g.key)}
                testID={`check-item-${g.key}`}
              />
              {open
                ? g.rows.map((x, i) => (
                    <HouseholdRowView
                      key={x.key}
                      first={i === 0}
                      row={{
                        glyph: 'gauge',
                        tone: workflowTone(x.tone),
                        title: x.title,
                        detail: x.detail,
                        to: null,
                      }}
                      icon={x.state === 'passed' ? CircleCheck : x.state === 'missing' ? Wrench : CircleAlert}
                      end={
                        x.action ? (
                          <HouseholdButton
                            label={x.action.label}
                            spoken={x.action.spoken}
                            disabled={check.busy}
                            onPress={() => start(x)}
                          />
                        ) : undefined
                      }
                    />
                  ))
                : null}
            </View>
          );
        })}
        {view?.bench.length ? (
          <View>
            <Fold
              title={c.bench}
              open={folds.has('bench')}
              onToggle={() => toggle('bench')}
              testID="checks-bench"
            />
            {folds.has('bench') ? (
              <>
                <NoteLine text={c.benchLine} />
                {view.bench.map((name) => (
                  <NoteLine key={name} text={`• ${name}`} />
                ))}
              </>
            ) : null}
          </View>
        ) : null}
        {admin && view?.groups.length ? (
          <HouseholdActions top={8}>
            <HouseholdButton
              label={report.state.status === 'gathering' ? c.exporting : c.export}
              busy={report.state.status === 'gathering'}
              onPress={async () => {
                const made = await report.gather();
                if (made.status === 'ready') await Share.share({ title: made.name, message: made.text });
                else if (made.status === 'failed') announce(c.exportFailed);
              }}
            />
          </HouseholdActions>
        ) : null}
        {report.state.status === 'failed' ? <NoteLine text={c.exportFailed} warn /> : null}
      </View>
      <CheckSheet r={r} names={names} check={check} outcome={outcome} o={o} />
    </HouseholdCard>
  );
}

function CheckSheet({
  r,
  names,
  check,
  outcome,
  o,
}: {
  r: HomeWorkflowReadyWords;
  names: HomeWorkflowNames;
  check: ReturnType<typeof useHomeWorkflowCheck>;
  outcome: string | null;
  o: HomeViewOptions;
}) {
  const theme = useTheme();
  const c = r.checks;
  const walk = check.walk;
  const shown = useShownSheet(walk);
  const view = shown ? homeWorkflowCheckSheet(shown, names, check.now, o) : null;
  const [typed, setTyped] = useState('');
  const [wrong, setWrong] = useState(false);
  const [witness, setWitness] = useState('');
  const [note, setNote] = useState('');
  const step = view?.now ?? null;
  const stepName = step?.step ?? null;
  const session = shown?.session ?? null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: every step and every check starts empty
  useEffect(() => {
    setTyped('');
    setWrong(false);
  }, [stepName, session]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: another check has its own note
  useEffect(() => {
    setWitness('');
    setNote('');
  }, [session]);
  // The step that is now is read out as it changes: the person looks at the valve, not at the phone.
  const stepText = walk && step ? `${step.place}. ${step.text}` : null;
  useEffect(() => {
    if (stepText) announce(stepText);
  }, [stepText]);
  const said = (what: Parameters<typeof homeWorkflowCheckStepInput>[1]) => {
    const input = walk ? homeWorkflowCheckStepInput(walk, what, homeWorkflowRequest()) : null;
    if (input) void check.send(input);
    else if (what.as === 'measured') setWrong(true);
  };
  const finish = (verdict: 'passed' | 'failed') => {
    const input = walk
      ? homeWorkflowCheckFinishInput(walk, verdict, { witness, note }, homeWorkflowRequest())
      : null;
    if (input) void check.send(input);
  };
  const leave = () => void check.leave();
  const busy = check.busy;
  return (
    <HouseholdSheet
      visible={walk !== null}
      icon={Wrench}
      title={view ? view.title : ''}
      sub={view?.item ?? null}
      close={c.leave}
      onClose={leave}
      actions={
        view?.expired ? (
          <HouseholdButton label={r.pick.close} onPress={leave} grow />
        ) : view && !step ? (
          <>
            {view.mayPass ? (
              <HouseholdButton
                label={c.finish.passed}
                kind="primary"
                busy={busy}
                onPress={() => finish('passed')}
                grow
              />
            ) : null}
            <HouseholdButton label={c.finish.failed} disabled={busy} onPress={() => finish('failed')} grow />
            <HouseholdButton label={c.leave} onPress={leave} grow />
          </>
        ) : (
          <>
            {step?.kind === 'answer' ? (
              <>
                <HouseholdButton
                  label={c.no}
                  disabled={busy}
                  onPress={() => said({ as: 'answer', yes: false })}
                  grow
                />
                <HouseholdButton
                  label={c.yes}
                  kind="primary"
                  disabled={busy}
                  onPress={() => said({ as: 'answer', yes: true })}
                  grow
                />
              </>
            ) : step?.kind === 'do' || step?.kind === 'measure' ? (
              <HouseholdButton
                label={c.next}
                kind="primary"
                disabled={busy}
                onPress={() => said(step.kind === 'do' ? { as: 'done' } : { as: 'measured', typed })}
                grow
              />
            ) : null}
            <HouseholdButton label={c.leave} onPress={leave} grow />
          </>
        )
      }
    >
      {view ? (
        <View style={{ gap: 10 }} testID="workflows-check">
          {outcome ? <NoteLine text={outcome} warn /> : null}
          {view.moved ? <HouseholdNoticeView icon={CircleAlert} tone="warn" text={view.moved} /> : null}
          {view.expired ? <HouseholdText text={c.expired} /> : null}
          {view.expired ? null : (
            <View
              testID={`check-step-${step?.step ?? 'finish'}`}
              style={{
                gap: 8,
                padding: 16,
                borderWidth: 1,
                borderColor: theme.colors.line2,
                borderRadius: theme.radii.panel,
              }}
            >
              {step ? (
                <Text size={14} lh={1.4} color={theme.colors.mut}>
                  {step.place}
                </Text>
              ) : null}
              <Text size={19} weight={700} lh={1.35} accessibilityRole="header">
                {step ? step.text : c.result}
              </Text>
              {step ? null : <HouseholdText text={view.mayPass ? c.finish.ready : c.finish.notReady} />}
              {step?.kind === 'watch' ? (
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                  <Eye size={18} color={theme.colors.ink2} strokeWidth={1.75} />
                  <Text size={15} lh={1.4} style={{ flex: 1 }}>
                    {c.waiting}
                  </Text>
                </View>
              ) : null}
              {step && view.reads ? <HouseholdText text={view.reads} /> : null}
              {step?.kind === 'measure' ? (
                <FormField
                  label={`${c.value} (${step.unit})`}
                  value={typed}
                  onChangeText={(text) => {
                    setTyped(text);
                    setWrong(false);
                  }}
                  error={wrong ? c.valueWrong : null}
                  keyboardType="numbers-and-punctuation"
                  autoCorrect={false}
                  testID="check-value"
                />
              ) : null}
            </View>
          )}
          {view.made.map((m) => {
            const Icon = m.tone === 'warn' ? CircleAlert : Check;
            return (
              <View
                key={m.key}
                accessible
                accessibilityLabel={`${m.text}, ${m.detail}`}
                style={{ flexDirection: 'row', gap: 9 }}
              >
                <View style={{ paddingTop: 3 }}>
                  <Icon
                    size={16}
                    color={m.tone === 'warn' ? theme.colors.warnText : theme.colors.okText}
                    strokeWidth={1.9}
                  />
                </View>
                <View style={{ flex: 1 }}>
                  <Text size={14.5} lh={1.4}>
                    {m.text}
                  </Text>
                  <Text size={14} lh={1.4} color={theme.colors.mut}>
                    {m.detail}
                  </Text>
                </View>
              </View>
            );
          })}
          {view.facts.length ? (
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
              {view.facts.map((x) => (
                <HouseholdTag key={x.key} text={x.text} tone={workflowTone(x.tone)} />
              ))}
            </View>
          ) : null}
          {!step && !view.expired ? (
            <>
              <FormField label={c.witness} value={witness} onChangeText={setWitness} maxLength={60} />
              <FormField label={c.note} value={note} onChangeText={setNote} maxLength={200} />
            </>
          ) : null}
          <NoteLine text={c.leaveLine} />
        </View>
      ) : null}
    </HouseholdSheet>
  );
}

/* Real equipment -------------------------------------------------------------------------------------------------- */

export function WorkflowLive({ w, r, kind, place, access, names, o }: Shared) {
  const l = r.live;
  const live = useHomeWorkflowLive(place.app, kind, {
    box: place.box,
    enabled: access.view === 'shown' && place.connected,
  });
  const view = useMemo(
    () => homeWorkflowLiveView(live.pages, access, names, live.now, o),
    [live.pages, access, names, live.now, o],
  );
  const [asking, setAsking] = useState<'go' | 'back' | null>(null);
  const shown = useShownSheet(asking);
  const [accepted, setAccepted] = useState<ReadonlySet<string>>(new Set());
  const [folds, setFolds] = useState<ReadonlySet<string>>(() => new Set());
  const digest = view?.digest ?? null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: another setup is accepted anew
  useEffect(() => setAccepted(new Set()), [digest]);
  const note = live.note;
  const outcome =
    note.status === 'done'
      ? note.again
        ? l.again
        : l.done[note.now]
      : note.status === 'refused'
        ? l.refused[note.why]
        : note.status === 'lost'
          ? l.lost
          : note.status === 'failed'
            ? homeAppErrorText(note.error, o)
            : null;
  useEffect(() => {
    if (outcome) announce(outcome);
  }, [outcome]);
  const flip = (set: ReadonlySet<string>, key: string) => {
    const next = new Set(set);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    return next;
  };
  const send = async () => {
    if (!view) return;
    const input =
      asking === 'go'
        ? homeWorkflowGoLiveInput(kind, view, accepted, homeWorkflowRequest())
        : homeWorkflowRehearseInput(kind, view.revision, homeWorkflowRequest());
    setAsking(null);
    if (input) await live.send(input);
  };
  return (
    <HouseholdCard
      title={l.title}
      right={view ? <HouseholdTag text={view.now} tone={workflowTone(view.tone)} /> : null}
    >
      <View testID="workflows-live" style={{ gap: 6 }}>
        {outcome ? (
          <HouseholdNoticeView
            icon={note.status === 'done' ? CircleCheck : CircleAlert}
            tone={note.status === 'done' ? 'plain' : 'warn'}
            text={outcome}
            action={{ label: w.hide, onPress: live.dismiss }}
          />
        ) : null}
        {live.error ? (
          <HouseholdNoticeView
            icon={CircleAlert}
            tone="warn"
            text={w.failed}
            action={{ label: w.readAgain, icon: RefreshCw, onPress: live.readAgain }}
          />
        ) : live.loading ? (
          <HouseholdQuiet text={w.loading} />
        ) : null}
        {view?.release ? (
          <>
            <HouseholdNoticeView icon={ShieldCheck} text={view.release} />
            <NoteLine text={l.meanwhile} />
          </>
        ) : view && !view.live && !view.groups.length ? (
          <HouseholdText text={l.ready} />
        ) : null}
        {view?.title ? <PartHeading text={view.title} /> : null}
        {view?.groups.map((g, i) => {
          // A short list shows; a long one opens with a tap.
          const open = folds.has(g.by) !== g.rows.length <= 3;
          return (
            <View key={g.by} testID={`live-by-${g.by}`}>
              <Fold
                title={g.title}
                tag={String(g.rows.length)}
                open={open}
                first={i === 0}
                onToggle={() => setFolds((prev) => flip(prev, g.by))}
              />
              {open ? g.rows.map((b) => <NoteLine key={b.key} text={`• ${b.text}`} />) : null}
            </View>
          );
        })}
        {view?.more ? <NoteLine text={view.more} /> : null}
        {view?.who ? <NoteLine text={view.who} /> : null}
        {view?.accept.length ? (
          <>
            <PartHeading text={l.acceptTitle} />
            {view.accept.map((a, i) => (
              <ChoiceRow
                key={a.key}
                kind="checkbox"
                label={a.label}
                checked={accepted.has(a.key)}
                first={i === 0}
                onPress={() => setAccepted((prev) => flip(prev, a.key))}
              />
            ))}
          </>
        ) : null}
        {view?.canGoLive ? (
          <HouseholdActions top={8}>
            <HouseholdButton
              label={live.busy ? l.going : l.go}
              spoken={l.goOf[kind]}
              kind="primary"
              busy={live.busy}
              disabled={!view.accept.every((a) => accepted.has(a.key))}
              onPress={() => setAsking('go')}
            />
          </HouseholdActions>
        ) : view?.canGoBack ? (
          <HouseholdActions top={8}>
            <HouseholdButton
              label={live.busy ? l.going : l.back}
              busy={live.busy}
              onPress={() => setAsking('back')}
            />
          </HouseholdActions>
        ) : null}
      </View>
      <HouseholdSheet
        visible={asking !== null}
        icon={ShieldCheck}
        title={shown === 'go' ? l.goOf[kind] : l.back}
        close={w.control.cancel}
        onClose={() => setAsking(null)}
        actions={
          <>
            <HouseholdButton label={w.control.cancel} onPress={() => setAsking(null)} grow />
            <HouseholdButton
              label={shown === 'go' ? l.go : l.back}
              kind="primary"
              onPress={() => void send()}
              grow
            />
          </>
        }
      >
        <HouseholdText text={shown === 'go' ? l.goConfirm[kind] : l.backLine} />
      </HouseholdSheet>
    </HouseholdCard>
  );
}
