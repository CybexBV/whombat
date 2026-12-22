/**
 * The steps before the alarm can be live, on the phone, for the owner at home or over the box's own Link (Home API
 * 2.59): one step at a time with where they are, what still waits, and first of all that until the last one the alarm
 * only rehearses. Nobody hands in a review or opens the release here: those two steps say how it is and have no button.
 * Going live takes all four agreements and the owner's passkey. Every word comes from `alarmLive.ts`.
 */
import type { HomeViewOptions } from '@whombat/client/home-box';
import {
  type AlarmSetup,
  fillWords,
  HOME_ALARM_STEP_IDS,
  type HomeAlarmAccess,
  type HomeAlarmFindingPart,
  type HomeAlarmFindingView,
  type HomeAlarmStepId,
  type HomeAlarmStepsView,
  homeAlarmLiveWords,
  homeAlarmStepRefusal,
  homeAlarmStepsView,
  homeAlarmTerms,
  homeAlarmWords,
  homeAppErrorText,
} from '@whombat/client/home-box-app';
import { homeAlarmTouch, useHomeAlarmChecks } from '@whombat/client/home-box-app/react';
import { HOSTED_APP_RP_ID } from '@whombat/protocol/session';
import { useMemo, useState } from 'react';
import { View } from 'react-native';
import { HouseholdRowView } from '../screens/homeBox/householdParts';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { Check, CircleAlert, CircleCheck, CircleHelp, LockKeyhole, type LucideIcon } from '../ui/icons';
import { Button } from '../ui/primitives';
import { Touchable } from '../ui/Touchable';
import type { HomeAlarmPlace } from './alarmHere';
import { useHomeDevice } from './device';
import { FormFrame, Legend, Line, Note, Radios } from './HomeAlarmSetupPartForms';
import { Pill, Tick } from './HomeChoices';
import { MoveChip } from './moveParts';

type W = ReturnType<typeof homeAlarmLiveWords>;
type Checks = ReturnType<typeof useHomeAlarmChecks>;

const STATE_ICON: Record<HomeAlarmStepsView['steps'][number]['state'], LucideIcon> = {
  done: CircleCheck,
  todo: CircleHelp,
  failed: CircleAlert,
  blocked: LockKeyhole,
};

export function HomeAlarmStepsPart({
  place,
  access,
  setup,
  people,
  onFix,
  onClose,
  o,
}: {
  place: HomeAlarmPlace;
  access: HomeAlarmAccess;
  setup: AlarmSetup | null;
  people: ReadonlyMap<string, string>;
  /** Opens the part of the setup a finding is about. */
  onFix: (part: HomeAlarmFindingPart) => void;
  onClose: () => void;
  o: HomeViewOptions;
}) {
  const theme = useTheme();
  const w = homeAlarmLiveWords(o.locale);
  const checks = useHomeAlarmChecks(place.app, access, o);
  const [at, setAt] = useState<HomeAlarmStepId | null>(null);
  const names = useMemo(() => {
    const items = setup
      ? [...setup.partitions, ...setup.zones, ...setup.sirens, ...setup.access, ...(setup.sounders ?? [])]
      : [];
    const byId = new Map(items.map((x) => [x.id, x.name]));
    return { item: (_kind: string, id: string) => byId.get(id), person: (id: string) => people.get(id) };
  }, [setup, people]);
  const view = checks.checks ? homeAlarmStepsView(checks.checks, names, o) : null;
  const go = (to: HomeAlarmStepId | null) => {
    checks.dismiss();
    setAt(to);
  };
  const step = at && view ? view.steps.find((s) => s.id === at) : null;
  const next = step ? HOME_ALARM_STEP_IDS[step.n] : undefined;
  return (
    <FormFrame
      key={at ?? 'all'}
      title={step ? step.title : view?.released ? w.steps.title : w.steps.open}
      testID="alarm-steps"
    >
      {step && view ? (
        <Line testID="alarm-step-of">
          {`${fillWords(w.steps.of, { n: String(step.n), total: String(view.steps.length) })} · ${step.stateText}`}
        </Line>
      ) : null}
      {view?.live ? (
        <Note warn={false} testID="alarm-steps-live">
          {view.live}
        </Note>
      ) : (
        // Never mistaken for protection: this stands on every step.
        <Note warn testID="alarm-steps-rehearses">
          {w.steps.rehearses}
        </Note>
      )}
      {view?.drifted ? (
        <Note warn testID="alarm-steps-drifted">
          {view.drifted}
        </Note>
      ) : null}
      {checks.state.status === 'problem' ? (
        <View accessibilityRole="alert" testID="alarm-steps-problem">
          <Note warn>{checks.state.text}</Note>
        </View>
      ) : null}
      {checks.error || checks.refused ? (
        <>
          <Note warn>
            {checks.refused ? homeAlarmStepRefusal(checks.refused, o) : homeAppErrorText(checks.error, o)}
          </Note>
          <Button label={homeAlarmWords(o.locale).readAgain} variant="secondary" onPress={checks.readAgain} />
          <Button label={w.steps.close} variant="secondary" onPress={onClose} />
        </>
      ) : !view ? (
        <MoveChip tone="plain" text={w.steps.loading} busy />
      ) : step ? (
        <>
          <StepBody id={step.id} view={view} checks={checks} place={place} w={w} onFix={onFix} o={o} />
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 8 }}>
            <Button label={w.steps.all} variant="secondary" onPress={() => go(null)} />
            {next ? <Button label={w.steps.next} variant="secondary" onPress={() => go(next)} /> : null}
          </View>
        </>
      ) : (
        <>
          {view.live || view.released ? null : (
            <Note warn={false} testID="alarm-steps-shut">
              {view.notYet ?? ''}
            </Note>
          )}
          {view.left ? <Line>{view.left}</Line> : null}
          <View testID="alarm-steps-list">
            {view.steps.map((s, i) => {
              const Glyph = STATE_ICON[s.state];
              return (
                <Touchable
                  key={s.id}
                  accessibilityRole="button"
                  accessibilityLabel={`${s.n}. ${s.title}, ${s.stateText}`}
                  onPress={() => go(s.id)}
                  feedback="wash"
                  ringRadius={8}
                  testID={`alarm-step-${s.id}`}
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: 12,
                    minHeight: 52,
                    borderTopWidth: i === 0 ? 0 : 1,
                    borderTopColor: theme.colors.line,
                  }}
                >
                  <Glyph
                    size={20}
                    strokeWidth={1.75}
                    color={
                      s.state === 'done'
                        ? theme.colors.okText
                        : s.state === 'failed'
                          ? theme.colors.bad
                          : theme.colors.mut
                    }
                  />
                  <Text size={15} weight={600} lh={1.35} style={{ flex: 1 }}>
                    {`${s.n}. ${s.title}`}
                  </Text>
                  <Text size={13} color={theme.colors.ink2}>
                    {s.stateText}
                  </Text>
                </Touchable>
              );
            })}
          </View>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 8 }}>
            <Button label={w.steps.next} onPress={() => go(view.at)} />
            <Button label={w.steps.close} variant="secondary" onPress={onClose} />
          </View>
        </>
      )}
    </FormFrame>
  );
}

function Findings({
  title,
  all,
  testID,
  w,
  onFix,
}: {
  title: string;
  all: readonly HomeAlarmFindingView[];
  testID: string;
  w: W;
  onFix: (part: HomeAlarmFindingPart) => void;
}) {
  if (!all.length) return null;
  return (
    <View style={{ gap: 8 }} testID={testID}>
      <Legend>{title}</Legend>
      {all.map((f) => (
        <View key={f.key} style={{ gap: 6 }}>
          <Note warn>{f.text}</Note>
          {f.part ? (
            <View style={{ flexDirection: 'row' }}>
              <Button
                label={w.steps.fix}
                accessibilityLabel={`${w.steps.fix} · ${f.text}`}
                variant="secondary"
                onPress={() => onFix(f.part)}
              />
            </View>
          ) : null}
        </View>
      ))}
    </View>
  );
}

/** A row that ticks itself as Home sees it happen. */
function Ticked({ name, line, state }: { name?: string; line: string; state: 'done' | 'todo' | 'bad' }) {
  const theme = useTheme();
  const Glyph = state === 'done' ? Check : state === 'bad' ? CircleAlert : CircleHelp;
  const color =
    state === 'done' ? theme.colors.okText : state === 'bad' ? theme.colors.bad : theme.colors.mut;
  return (
    <View accessible style={{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 44 }}>
      <Glyph size={20} color={color} strokeWidth={2} />
      <View style={{ flex: 1 }}>
        {name ? (
          <Text size={15} weight={600}>
            {name}
          </Text>
        ) : null}
        <Text size={13.5} lh={1.4} color={theme.colors.ink2}>
          {line}
        </Text>
      </View>
    </View>
  );
}

function StepBody({
  id,
  view,
  checks,
  place,
  w,
  onFix,
  o,
}: {
  id: HomeAlarmStepId;
  view: HomeAlarmStepsView;
  checks: Checks;
  place: HomeAlarmPlace;
  w: W;
  onFix: (part: HomeAlarmFindingPart) => void;
  o: HomeViewOptions;
}) {
  const sending = checks.state.status === 'sending';
  const busy = sending || !place.connected;
  const act = (label: string, onPress: () => void, off = false) => (
    <View style={{ flexDirection: 'row' }}>
      <Button label={label} busy={sending} disabled={busy || off} onPress={onPress} />
    </View>
  );
  switch (id) {
    case 'setup':
      return view.stops.length || view.warns.length ? (
        <>
          <Findings title={w.steps.stops} all={view.stops} testID="alarm-stops" w={w} onFix={onFix} />
          <Findings title={w.steps.warns} all={view.warns} testID="alarm-warns" w={w} onFix={onFix} />
        </>
      ) : (
        <Line>{w.steps.clean}</Line>
      );
    case 'walk':
      return (
        <>
          <Line>{w.walk.line}</Line>
          <View accessibilityLiveRegion="polite">
            <Text size={14.5} weight={600} lh={1.4}>
              {[view.walk.done ? w.walk.done : view.walk.count, view.walk.running]
                .filter(Boolean)
                .join(' · ')}
            </Text>
          </View>
          <View testID="alarm-walk">
            {view.walk.zones.map((z) => (
              <Ticked key={z.id} name={z.name} line={z.line} state={z.seen === 'seen' ? 'done' : 'todo'} />
            ))}
          </View>
          {view.walk.running ? <Line>{w.walk.stuck}</Line> : null}
          {act(
            view.walk.running ? w.walk.stop : view.walk.done ? w.walk.again : w.walk.start,
            () => void checks.evidence({ do: 'walk', on: !view.walk.running }),
          )}
        </>
      );
    case 'alerts':
      return (
        <>
          <Line>{w.alerts.line}</Line>
          {view.alerts.sent ? <Line>{view.alerts.sent}</Line> : null}
          {view.alerts.people.length ? (
            view.alerts.people.map((p) => (
              <Ticked
                key={p.person}
                line={p.line}
                state={p.state === 'opened' ? 'done' : p.state === 'waiting' ? 'todo' : 'bad'}
              />
            ))
          ) : (
            <Line>{w.alerts.nobody}</Line>
          )}
          {act(
            view.alerts.sent ? w.alerts.again : w.alerts.send,
            () => void checks.evidence({ do: 'alerts' }),
            !view.alerts.people.length,
          )}
        </>
      );
    case 'handback':
      return <Handback view={view} checks={checks} busy={busy} w={w} />;
    case 'sirens':
      return <Sirens view={view} checks={checks} busy={busy} w={w} />;
    case 'review':
      return <Line>{view.review}</Line>;
    case 'release':
      return <Line>{view.release}</Line>;
    case 'enable':
      return <Enable view={view} checks={checks} place={place} busy={busy} w={w} o={o} />;
  }
}

function Handback({
  view,
  checks,
  busy,
  w,
}: {
  view: HomeAlarmStepsView;
  checks: Checks;
  busy: boolean;
  w: W;
}) {
  const [before, setBefore] = useState<'panel' | 'home_assistant' | 'none' | null>(null);
  const h = view.handback;
  if (h.stage === 'away')
    return (
      <>
        <Note warn testID="alarm-handback-off">
          {w.handback.off}
        </Note>
        <Text size={15.5} weight={700} lh={1.4}>
          {h.before === 'none' ? w.handback.askNone : w.handback.ask}
        </Text>
        {h.from ? <Line>{h.from}</Line> : null}
        <View style={{ flexDirection: 'row', gap: 8 }}>
          <Button
            label={w.handback.yes}
            disabled={busy || h.from !== null}
            onPress={() => void checks.evidence({ do: 'handback_done', passed: true })}
          />
          <Button
            label={w.handback.no}
            variant="secondary"
            disabled={busy || h.from !== null}
            onPress={() => void checks.evidence({ do: 'handback_done', passed: false })}
          />
        </View>
      </>
    );
  return (
    <>
      <Line>{w.handback.line}</Line>
      {h.line ? <Line>{h.line}</Line> : null}
      {h.failed ? <Note warn>{w.handback.failed}</Note> : null}
      <Legend>{w.handback.before}</Legend>
      <Radios label={w.handback.before}>
        {(['panel', 'home_assistant', 'none'] as const).map((x) => (
          <Pill
            key={x}
            label={w.handback[x]}
            role="radio"
            chosen={before === x}
            onPress={() => setBefore(x)}
          />
        ))}
      </Radios>
      <View style={{ flexDirection: 'row' }}>
        <Button
          label={h.stage === 'done' ? w.handback.again : w.handback.start}
          disabled={busy || before === null}
          onPress={() => before && void checks.evidence({ do: 'handback', before })}
        />
      </View>
    </>
  );
}

function Sirens({
  view,
  checks,
  busy,
  w,
}: {
  view: HomeAlarmStepsView;
  checks: Checks;
  busy: boolean;
  w: W;
}) {
  const [warned, setWarned] = useState(false);
  const [asked, setAsked] = useState<string | null>(null);
  const shut = view.steps.find((s) => s.id === 'sirens')?.state === 'blocked';
  if (!view.sirens.length) return <Line>{w.siren.none}</Line>;
  return (
    <>
      {shut ? (
        <Note warn={false} testID="alarm-sirens-shut">
          {view.released ? w.steps.first : view.release}
        </Note>
      ) : (
        <Tick label={w.siren.warn} checked={warned} onChange={setWarned} />
      )}
      {view.sirens.map((s, i) => (
        <View key={s.id} style={{ gap: 6 }}>
          <HouseholdRowView
            row={{ glyph: 'alert', tone: s.heard ? 'sage' : null, title: s.name, detail: s.line, to: null }}
            icon={s.heard ? CircleCheck : CircleHelp}
            first={i === 0}
            {...(!shut && {
              end: (
                <Button
                  label={w.siren.go}
                  variant="secondary"
                  disabled={busy || !warned}
                  onPress={async () => {
                    if (await checks.evidence({ do: 'siren', siren: s.id })) setAsked(s.id);
                  }}
                />
              ),
            })}
          />
          {asked === s.id ? (
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
              <Text size={15} weight={600}>
                {w.siren.heard}
              </Text>
              {([true, false] as const).map((heard) => (
                <Button
                  key={String(heard)}
                  label={heard ? w.handback.yes : w.handback.no}
                  variant="secondary"
                  disabled={busy}
                  onPress={async () => {
                    if (await checks.evidence({ do: 'siren_heard', siren: s.id, heard })) setAsked(null);
                  }}
                />
              ))}
            </View>
          ) : null}
        </View>
      ))}
    </>
  );
}

function Enable({
  view,
  checks,
  place,
  busy,
  w,
  o,
}: {
  view: HomeAlarmStepsView;
  checks: Checks;
  place: HomeAlarmPlace;
  busy: boolean;
  w: W;
  o: HomeViewOptions;
}) {
  const platform = useHomeDevice()?.passkeys?.platform ?? null;
  const [agreed, setAgreed] = useState<readonly string[]>([]);
  const terms = homeAlarmTerms(o);
  if (view.live) return <Line>{view.live}</Line>;
  if (view.notYet)
    return (
      <Note warn={false} testID="alarm-enable-shut">
        {view.notYet}
      </Note>
    );
  return (
    <>
      {terms.map((t) => (
        <Tick
          key={t.id}
          label={t.text}
          checked={agreed.includes(t.id)}
          onChange={(on) => setAgreed((all) => (on ? [...all, t.id] : all.filter((x) => x !== t.id)))}
        />
      ))}
      <View style={{ flexDirection: 'row' }}>
        <Button
          label={w.go}
          disabled={busy || agreed.length < terms.length}
          onPress={() =>
            void checks.enable(agreed, (what) =>
              place.app && platform
                ? homeAlarmTouch(place.app, platform, what, HOSTED_APP_RP_ID)
                : Promise.resolve({ status: 'none' as const }),
            )
          }
        />
      </View>
    </>
  );
}
