/**
 * A group's commands on the phone, inside the group's detail on the Automations tab (Home API 2.29, `groups.actions`):
 * the owner chooses one of the group's actions and its exact value, previews what goes to each member and what is left
 * out and why, sends it once and reads how each member went. When the answer doesn't come, Try again sends the same run
 * while its preview holds, and after that Check how it went reads it back; nothing is sent twice. The same command
 * becomes ordinary steps for a new automation in the automation editor, and an automation's steps are compared with the
 * group now. Comparing changes nothing.
 *
 * Shown to the owner alone, in their own session on the home network or the box's own Link, on a Home box at 2.29 or
 * later; sent only while the session is open and the groups were read within two minutes. `groupActions.ts` turns the
 * answers into words; this file draws them.
 */
import type { HomeViewOptions } from '@whombat/client/home-box';
import {
  fillWords,
  type GroupsOutput,
  type HomeAppApi,
  type HomeGroupActionDraft,
  type HomeGroupActionSkipView,
  type HomeGroupActionsAccess,
  type HomeGroupActionsWords,
  type HomeGroupActionTone,
  type HomeGroupDriftRule,
  homeGroupActionChoices,
  homeGroupActionDraft,
  homeGroupActionPreviewView,
  homeGroupActionRanView,
  homeGroupActionRefusalText,
  homeGroupActionSetOf,
  homeGroupActionSetText,
  homeGroupActionsWords,
  homeGroupDriftCandidates,
  homeGroupDriftView,
  homeGroupExpansionView,
  homeGroupMemberDevices,
  homeGroupRuleSetSteps,
  homeGroupsWords,
} from '@whombat/client/home-box-app';
import {
  type HomeGroupActionAsk,
  homeGroupActionPlace,
  type useHomeGroupAction,
  useHomeGroupDrift,
  type useHomeGroupExpansion,
  useHomeRule,
} from '@whombat/client/home-box-app/react';
import { type ReactNode, useMemo, useState } from 'react';
import { View } from 'react-native';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { FormField } from '../../ui/formField';
import { PickerRow } from '../../ui/pickerRow';
import { Button, Chip } from '../../ui/primitives';
import { useSpoken } from './HomeWorkshopParts';
import { HomeSmallButton } from './parts';
import { HomeRuleNote } from './rules';

type Detail = Extract<GroupsOutput, { status: 'group' }>;

/** What the groups card shares with a group's commands. */
export interface GroupActionsHere {
  app: HomeAppApi;
  o: HomeViewOptions;
  rooms: ReadonlyMap<string, string>;
  access: Extract<HomeGroupActionsAccess, { view: 'shown' }>;
  /** Connected, and the groups read within two minutes: the owner may send now. */
  choose: boolean;
  command: ReturnType<typeof useHomeGroupAction>;
  steps: ReturnType<typeof useHomeGroupExpansion>;
  /** Every automation, for the ones a comparison offers. */
  rules: readonly HomeGroupDriftRule[];
  /** Names of the values the editors pick from, for steps outside the group. */
  names: ReadonlyMap<string, string>;
  /** Opens a new automation that takes the steps handed to it; absent where the phone can't open one here. */
  onStartRule?: () => void;
  onOpenRule?: (rule: string) => void;
}

function useToneColor() {
  const theme = useTheme();
  return (tone: HomeGroupActionTone) =>
    tone === 'ok' ? theme.colors.okText : tone === 'warn' ? theme.colors.warnText : theme.colors.mut;
}

function Heading({ children }: { children: string }) {
  const theme = useTheme();
  return (
    <Text size={12} weight={500} mono tracking={0.05} color={theme.colors.mut} accessibilityRole="header">
      {children.toUpperCase()}
    </Text>
  );
}

/**
 * The group's commands and the comparison with an automation, for the group's detail; nothing below 2.29, for anyone
 * but the owner, or on a route the call may not come by.
 */
export function GroupActions({
  here,
  detail,
  revision,
  blocked,
}: {
  here: GroupActionsHere;
  detail: Detail;
  revision: number;
  /** Another flow is open on this group (a change's preview): nothing starts here meanwhile. */
  blocked: boolean;
}) {
  const theme = useTheme();
  const { o, access, command, steps } = here;
  const aw = useMemo(() => homeGroupActionsWords(o.locale), [o.locale]);
  const choices = useMemo(() => homeGroupActionChoices(detail, o), [detail, o]);
  const [draft, setDraft] = useState<HomeGroupActionDraft | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const group = detail.group;
  const first = choices[0];
  const current =
    draft && choices.some((ch) => ch.action === draft.action)
      ? draft
      : first
        ? homeGroupActionDraft(first.action)
        : null;
  const choice = choices.find((ch) => ch.action === current?.action) ?? null;
  const commandHere = homeGroupActionPlace(command.state) === group.group;
  const stepsHere = steps.state.status !== 'idle' && steps.state.ask.group === group.group;
  const canSend = access.run && here.choose && !blocked;
  const busy = command.busy || steps.busy;
  const start = (what: 'preview' | 'steps') => {
    if (!current || !canSend || busy) return;
    const made = homeGroupActionSetOf(current, o);
    if (!made.ok) {
      setProblem(made.problem);
      return;
    }
    setProblem(null);
    const ask: HomeGroupActionAsk = {
      group: group.group,
      version: group.version,
      name: group.name,
      set: made.set,
    };
    if (what === 'preview') {
      steps.reset();
      void command.preview(ask, revision);
    } else {
      command.reset();
      void steps.expand(ask, revision);
    }
  };
  const cannot = !access.run ? aw.control.offline : !here.choose ? aw.control.readOnly : null;
  return (
    <>
      <View style={{ gap: 8 }} testID={`home-group-actions-${group.group}`}>
        <Heading>{aw.control.title}</Heading>
        {choices.length === 0 || !current || !choice ? (
          <Text size={13.5} lh={1.45} color={theme.colors.ink2}>
            {aw.control.none}
          </Text>
        ) : commandHere ? (
          <CommandPanel here={here} aw={aw} detail={detail} revision={revision} />
        ) : stepsHere ? (
          <StepsPanel here={here} aw={aw} revision={revision} />
        ) : (
          <>
            <Text size={13.5} lh={1.45} color={theme.colors.ink2}>
              {aw.control.lead}
            </Text>
            {choices.length > 1 ? (
              <View
                style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}
                accessibilityRole="tablist"
                accessibilityLabel={aw.control.action}
              >
                {choices.map((ch) => (
                  <Chip
                    key={ch.action}
                    label={ch.label}
                    active={ch.action === current.action}
                    onPress={() => {
                      setProblem(null);
                      setDraft(homeGroupActionDraft(ch.action, current));
                    }}
                  />
                ))}
              </View>
            ) : (
              <Text size={14} weight={600}>
                {choice.label}
              </Text>
            )}
            {choice.input === 'power' ? (
              <View
                style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}
                accessibilityRole="tablist"
                accessibilityLabel={aw.control.value}
              >
                <Chip
                  label={aw.control.on}
                  active={current.on}
                  onPress={() => setDraft({ ...current, on: true })}
                />
                <Chip
                  label={aw.control.off}
                  active={!current.on}
                  onPress={() => setDraft({ ...current, on: false })}
                />
              </View>
            ) : choice.range ? (
              <FormField
                label={choice.amountLabel ?? aw.control.value}
                value={current.amount}
                keyboardType="decimal-pad"
                editable={!busy}
                hint={choice.rangeText}
                error={problem}
                onChangeText={(amount) => {
                  setProblem(null);
                  setDraft({ ...current, amount });
                }}
                testID="home-group-action-amount"
              />
            ) : null}
            {cannot ? (
              <Text size={13} lh={1.45} color={theme.colors.mut}>
                {cannot}
              </Text>
            ) : null}
            <Button
              wrap
              label={aw.control.preview}
              disabled={!canSend || busy}
              onPress={() => start('preview')}
            />
            <Button
              wrap
              variant="secondary"
              label={aw.control.steps}
              disabled={!canSend || busy}
              onPress={() => start('steps')}
            />
          </>
        )}
      </View>
      <Drift here={here} aw={aw} detail={detail} />
    </>
  );
}

/** A flow's frame: a title with Close, as the groups card's preview. */
function Flow({
  title,
  busy,
  closeLabel,
  onClose,
  testID,
  children,
}: {
  title: string;
  busy: boolean;
  closeLabel: string;
  onClose: () => void;
  testID: string;
  children: ReactNode;
}) {
  const theme = useTheme();
  return (
    <View
      style={{
        gap: 12,
        padding: 14,
        borderRadius: 12,
        borderWidth: 1,
        borderColor: theme.colors.line2,
        backgroundColor: theme.colors.bg,
      }}
      testID={testID}
    >
      <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 8 }}>
        <Text size={15} weight={600} accessibilityRole="header" style={{ flex: 1 }}>
          {title}
        </Text>
        <HomeSmallButton ghost label={closeLabel} disabled={busy} onPress={onClose} />
      </View>
      {children}
    </View>
  );
}

function Row({
  name,
  lines,
  right,
  rightColor,
  testID,
}: {
  name: string;
  lines: (string | null)[];
  right?: string | null;
  rightColor?: string;
  testID?: string;
}) {
  const theme = useTheme();
  return (
    <View style={{ gap: 1, paddingVertical: 4 }} testID={testID}>
      <Text size={14} weight={600}>
        {name}
      </Text>
      {lines
        .filter((l): l is string => !!l)
        .map((l) => (
          <Text key={l} size={12.5} lh={1.4} color={theme.colors.mut}>
            {l}
          </Text>
        ))}
      {right ? (
        <Text size={12.5} weight={600} color={rightColor ?? theme.colors.ink}>
          {right}
        </Text>
      ) : null}
    </View>
  );
}

function Skipped({
  aw,
  skipped,
  more,
}: {
  aw: HomeGroupActionsWords;
  skipped: HomeGroupActionSkipView[];
  more: string | null;
}) {
  const theme = useTheme();
  if (skipped.length === 0 && !more) return null;
  return (
    <View style={{ gap: 6 }}>
      <Heading>{aw.preview.skipped}</Heading>
      {skipped.map((m) => (
        <Row
          key={m.key}
          name={m.name}
          lines={[]}
          right={m.whyText}
          rightColor={
            m.why === 'pending' || m.why === 'contradicts' ? theme.colors.warnText : theme.colors.mut
          }
          testID={`home-group-action-skip-${m.member ?? m.name}`}
        />
      ))}
      {more ? (
        <Text size={13} color={theme.colors.mut}>
          {more}
        </Text>
      ) : null}
    </View>
  );
}

const closeOf = (o: HomeViewOptions) => homeGroupsWords(o.locale).close;
const titleOf = (text: string, name: string, set: HomeGroupActionAsk['set'], o: HomeViewOptions) =>
  fillWords(text, { name, what: homeGroupActionSetText(set, o) });

/* Preview, run, and how it went ---------------------------------------------------------------------------------- */

function CommandPanel({
  here,
  aw,
  detail,
  revision,
}: {
  here: GroupActionsHere;
  aw: HomeGroupActionsWords;
  detail: Detail;
  revision: number;
}) {
  const theme = useTheme();
  const tone = useToneColor();
  const { o, rooms, command } = here;
  const st = command.state;
  const group = detail.group;
  const canSend = here.access.run && here.choose;
  const spoken =
    st.status === 'lost'
      ? st.expired
        ? aw.lostExpired
        : aw.lost
      : st.status === 'refused'
        ? st.late
          ? aw.forgotten
          : homeGroupActionRefusalText(st.why, o)
        : st.status === 'failed'
          ? aw.failed
          : null;
  useSpoken(spoken);
  const again = (ask: HomeGroupActionAsk) =>
    void command.preview({ ...ask, version: group.version, name: group.name }, revision);
  const close = () => command.reset();
  const frame = (title: string, children: ReactNode) => (
    <Flow
      title={title}
      busy={command.busy}
      closeLabel={closeOf(o)}
      onClose={close}
      testID={`home-group-command-${st.status}`}
    >
      {children}
    </Flow>
  );
  if (st.status === 'idle') return null;
  if (st.status === 'previewing')
    return frame(
      titleOf(aw.preview.title, st.ask.name, st.ask.set, o),
      <Text accessibilityLiveRegion="polite" color={theme.colors.ink2}>
        {aw.preview.working}
      </Text>,
    );
  if (st.status === 'preview' || st.status === 'running') {
    const held = st.held;
    const v = homeGroupActionPreviewView(held.preview, held.ask.name, held.ask, { ...o, rooms });
    const expired = st.status === 'preview' && st.expired;
    return frame(
      v.title,
      <>
        <Text size={13.5} lh={1.5} color={theme.colors.ink2}>
          {v.lead}
        </Text>
        <View style={{ gap: 6 }}>
          <Heading>{v.writesLine}</Heading>
          {v.writes.map((w) => (
            <Row
              key={w.value}
              name={w.name}
              lines={[w.where, w.inverted, w.now]}
              right={w.sends}
              testID={`home-group-action-write-${w.member}`}
            />
          ))}
        </View>
        <Skipped aw={aw} skipped={v.skipped} more={v.skippedMore} />
        {!v.holdsUp ? <HomeRuleNote text={aw.preview.notHolding} /> : null}
        <Text size={13} lh={1.45} color={expired ? theme.colors.warnText : theme.colors.mut}>
          {expired ? aw.preview.expired : v.holds}
        </Text>
        {expired ? (
          <Button
            wrap
            label={aw.preview.again}
            disabled={command.busy || !canSend}
            onPress={() => again(held.ask)}
          />
        ) : (
          <Button
            wrap
            label={st.status === 'running' ? aw.preview.running : v.run}
            busy={st.status === 'running'}
            disabled={st.status !== 'preview' || !v.holdsUp || !canSend || command.busy}
            onPress={() => void command.run()}
          />
        )}
        <Button wrap variant="secondary" label={aw.preview.back} disabled={command.busy} onPress={close} />
      </>,
    );
  }
  if (st.status === 'ran' || st.status === 'checking') {
    const held = st.held;
    const names = new Map(held.preview.writes.map((w) => [w.member, w.name]));
    const v = st.ran ? homeGroupActionRanView(st.ran, held.ask.name, names, o) : null;
    return frame(
      v?.title ?? titleOf(aw.ran.title, held.ask.name, held.ask.set, o),
      <>
        {v ? (
          <>
            <Text size={14} weight={600} lh={1.5} accessibilityLiveRegion="polite">
              {v.counts}
            </Text>
            {v.again ? (
              <Text size={13.5} lh={1.45} color={theme.colors.ink2}>
                {v.again}
              </Text>
            ) : null}
            {v.outcomes.map((m) => (
              <Row
                key={m.value}
                name={m.name}
                lines={[m.reading, m.failure]}
                right={m.resultText}
                rightColor={tone(m.tone)}
                testID={`home-group-action-outcome-${m.member}`}
              />
            ))}
            {v.skipped ? (
              <Text size={13} color={theme.colors.mut}>
                {v.skipped}
              </Text>
            ) : null}
            <Text size={13} color={theme.colors.mut}>
              {v.checked}
            </Text>
          </>
        ) : (
          <Text accessibilityLiveRegion="polite" color={theme.colors.ink2}>
            {aw.ran.checking}
          </Text>
        )}
        <Button wrap label={aw.ran.done} disabled={command.busy} onPress={close} />
        <Button
          wrap
          variant="secondary"
          label={st.status === 'checking' ? aw.ran.checking : aw.ran.checkAgain}
          busy={st.status === 'checking'}
          disabled={command.busy || !here.access.run}
          onPress={() => void command.check()}
        />
      </>,
    );
  }
  if (st.status === 'lost') {
    const held = st.held;
    return frame(
      titleOf(aw.preview.title, held.ask.name, held.ask.set, o),
      <>
        <HomeRuleNote text={st.expired ? aw.lostExpired : aw.lost} />
        {st.expired ? (
          <Button
            wrap
            label={aw.checkLost}
            disabled={command.busy || !here.access.run}
            onPress={() => void command.check()}
          />
        ) : (
          <Button
            wrap
            label={aw.retry}
            disabled={command.busy || !here.access.run}
            onPress={() => void command.retry()}
          />
        )}
      </>,
    );
  }
  return frame(
    titleOf(aw.preview.title, st.ask.name, st.ask.set, o),
    <>
      <HomeRuleNote text={spoken ?? aw.failed} />
      <Button
        wrap
        label={aw.preview.again}
        disabled={command.busy || !canSend}
        onPress={() => again(st.ask)}
      />
      <Button wrap variant="secondary" label={aw.preview.back} onPress={close} />
    </>,
  );
}

/* A group as ordinary steps -------------------------------------------------------------------------------------- */

function StepsPanel({
  here,
  aw,
  revision,
}: {
  here: GroupActionsHere;
  aw: HomeGroupActionsWords;
  revision: number;
}) {
  const theme = useTheme();
  const { o, rooms, steps } = here;
  const st = steps.state;
  const close = () => steps.reset();
  const refusedText =
    st.status === 'refused'
      ? homeGroupActionRefusalText(st.why, o)
      : st.status === 'failed'
        ? aw.failed
        : null;
  useSpoken(refusedText);
  const frame = (title: string, children: ReactNode) => (
    <Flow
      title={title}
      busy={steps.busy}
      closeLabel={closeOf(o)}
      onClose={close}
      testID={`home-group-steps-${st.status}`}
    >
      {children}
    </Flow>
  );
  const expandTitle = (set: HomeGroupActionAsk['set']) =>
    fillWords(aw.expand.title, { what: homeGroupActionSetText(set, o) });
  if (st.status === 'idle') return null;
  if (st.status === 'expanding')
    return frame(
      expandTitle(st.ask.set),
      <Text accessibilityLiveRegion="polite" color={theme.colors.ink2}>
        {aw.expand.working}
      </Text>,
    );
  if (st.status === 'expansion') {
    const v = homeGroupExpansionView(st.expansion, { ...st.ask, slots: st.slots }, { ...o, rooms });
    return frame(
      v.title,
      <>
        <Text size={13.5} lh={1.5} color={theme.colors.ink2}>
          {v.lead}
        </Text>
        <View style={{ gap: 6 }}>
          <Heading>{aw.expand.steps}</Heading>
          {v.steps.map((m) => (
            <Row
              key={m.key}
              name={m.name}
              lines={[m.where]}
              right={m.sets}
              testID={`home-group-step-${m.key}`}
            />
          ))}
        </View>
        <Skipped aw={aw} skipped={v.skipped} more={v.skippedMore} />
        {!v.holdsUp ? <HomeRuleNote text={aw.expand.notHolding} /> : null}
        {here.onStartRule ? (
          <Button
            wrap
            label={aw.expand.start}
            disabled={!v.holdsUp}
            onPress={() => {
              if (steps.give()) here.onStartRule?.();
            }}
          />
        ) : null}
        <Button wrap variant="secondary" label={aw.expand.back} onPress={close} />
      </>,
    );
  }
  return frame(
    expandTitle(st.ask.set),
    <>
      <HomeRuleNote text={refusedText ?? aw.failed} />
      <Button
        wrap
        label={aw.preview.again}
        disabled={steps.busy || !(here.access.run && here.choose)}
        onPress={() => void steps.expand(st.ask, revision)}
      />
      <Button wrap variant="secondary" label={aw.expand.back} onPress={close} />
    </>,
  );
}

/* Comparing an automation with the group now --------------------------------------------------------------------- */

function Drift({ here, aw, detail }: { here: GroupActionsHere; aw: HomeGroupActionsWords; detail: Detail }) {
  const theme = useTheme();
  const [chosen, setChosen] = useState<string | null>(null);
  const candidates = useMemo(
    () => homeGroupDriftCandidates(here.rules, homeGroupMemberDevices(detail.members)),
    [here.rules, detail.members],
  );
  const names = useMemo(
    () =>
      new Map([
        ...here.names,
        ...detail.members.flatMap((m): [string, string][] => (m.value ? [[m.value, m.name]] : [])),
      ]),
    [here.names, detail.members],
  );
  const pick = chosen && candidates.some((r) => r.rule === chosen) ? chosen : null;
  const pickedName = candidates.find((r) => r.rule === pick)?.name ?? aw.drift.chooseNone;
  return (
    <View style={{ gap: 8 }} testID={`home-group-drift-${detail.group.group}`}>
      <Heading>{aw.drift.title}</Heading>
      {candidates.length === 0 ? (
        <Text size={13.5} lh={1.45} color={theme.colors.ink2}>
          {aw.drift.none}
        </Text>
      ) : (
        <>
          <Text size={13.5} lh={1.45} color={theme.colors.ink2}>
            {aw.drift.lead}
          </Text>
          <View
            style={{ borderRadius: 12, borderWidth: 1, borderColor: theme.colors.line2, overflow: 'hidden' }}
          >
            <PickerRow
              label={aw.drift.choose}
              value={pickedName}
              spoken={`${aw.drift.choose}, ${pickedName}`}
              enabled={here.access.run}
              last
              menu={{
                title: aw.drift.choose,
                reactions: null,
                more: null,
                sections: [candidates.map((r) => ({ id: r.rule, title: r.name, checked: r.rule === pick }))],
              }}
              onPick={(id) => setChosen(id || null)}
            />
          </View>
          {pick ? (
            <DriftResult here={here} aw={aw} group={detail.group.group} rule={pick} names={names} />
          ) : null}
          {pick && here.onOpenRule ? (
            <HomeSmallButton label={aw.drift.open} onPress={() => here.onOpenRule?.(pick)} />
          ) : null}
        </>
      )}
    </View>
  );
}

function DriftResult({
  here,
  aw,
  group,
  rule,
  names,
}: {
  here: GroupActionsHere;
  aw: HomeGroupActionsWords;
  group: string;
  rule: string;
  names: ReadonlyMap<string, string>;
}) {
  const theme = useTheme();
  const tone = useToneColor();
  const r = useHomeRule(here.app, rule);
  const stepsOf = useMemo(() => (r.data ? homeGroupRuleSetSteps(r.data) : null), [r.data]);
  const drift = useHomeGroupDrift(here.app, group, stepsOf && stepsOf.length > 0 ? stepsOf : null);
  if (r.isError || drift.isError) return <HomeRuleNote text={aw.drift.error} />;
  if (stepsOf && stepsOf.length === 0)
    return (
      <Text size={13.5} lh={1.45} color={theme.colors.ink2}>
        {aw.drift.noSteps}
      </Text>
    );
  if (!drift.data)
    return (
      <Text accessibilityLiveRegion="polite" color={theme.colors.ink2}>
        {aw.drift.working}
      </Text>
    );
  const v = homeGroupDriftView(drift.data, names, here.o);
  return (
    <View style={{ gap: 6 }} testID={`home-group-drift-result-${v.matches ? 'matches' : 'differs'}`}>
      <Text
        size={14}
        weight={600}
        lh={1.5}
        color={v.matches ? theme.colors.okText : theme.colors.ink}
        accessibilityLiveRegion="polite"
      >
        {v.line}
      </Text>
      {v.steps.map((m) => (
        <Row
          key={m.key}
          name={m.name}
          lines={[]}
          right={m.stateText}
          rightColor={tone(m.tone)}
          testID={`home-group-drift-step-${m.value}`}
        />
      ))}
      {v.uncovered ? (
        <Text size={14} lh={1.5}>
          {v.uncovered}
        </Text>
      ) : null}
      {v.follow ? (
        <Text size={13} lh={1.45} color={theme.colors.mut}>
          {v.follow}
        </Text>
      ) : null}
    </View>
  );
}
