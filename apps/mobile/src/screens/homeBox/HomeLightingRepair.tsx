/**
 * Lighting routines on the phone (Home API 2.32, `rules.lighting`; docs/contracts/home-lighting.md): on an automation's
 * page, what Home reads in a light on movement or a button scene, each thing that doesn't work now with what it means,
 * the equipment that would work instead, and a repair that is checked, reviewed step by step and saved only when the
 * person presses Save; another routine to compare it with. On the switch-over page, what Bring in did with Home
 * Assistant's lights on movement. Owners and admins only; nothing here sends anything to a device.
 *
 * The Home box does the work through `useHomeLightingRepair`, `useHomeLightingCompare` and `useHomeLightingImports`,
 * shared with the web; this file only draws it in the automation pages' cards, notes, radio cards and buttons.
 */
import type { HomeViewOptions } from '@whombat/client/home-box';
import {
  fillWords,
  type HomeAppApi,
  type HomeLightingNames,
  type HomeOperationNames,
  homeLightingFailureText,
  homeLightingFields,
  homeLightingGapsView,
  homeLightingImportsView,
  homeLightingNames,
  homeLightingNoticeText,
  homeLightingRepairView,
  homeLightingRoutineView,
  homeLightingSavedText,
  homeLightingShown,
  homeLightingUnnamed,
  homeLightingWords,
  homeOperationWords,
  NO_OPERATION_NAMES,
} from '@whombat/client/home-box-app';
import {
  type HomeLightingRepair,
  useHomeLedgerOriginal,
  useHomeLightingCompare,
  useHomeLightingImports,
  useHomeLightingRepair,
  useHomeRules,
  useHomeScenes,
} from '@whombat/client/home-box-app/react';
import type { LucideIcon } from 'lucide-react-native';
import { type RefObject, useEffect, useMemo, useRef, useState } from 'react';
import { Platform, type ScrollView, View } from 'react-native';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { ArrowLeftRight, ArrowRight, Check, Info, Lightbulb, RefreshCw, TriangleAlert } from '../../ui/icons';
import { PickerRow } from '../../ui/pickerRow';
import { Button } from '../../ui/primitives';
import { RadioCards } from '../../ui/radioCards';
import { OperationReviewBody, useOperationNames } from './operationReview';
import { HomeCard, HomeCardHead, HomeSmallButton } from './parts';
import { announce } from './roomPilotParts';
import type { HomeRulesHere, useHomeRulesKit } from './rulesHere';

type LW = ReturnType<typeof homeLightingWords>;
type O = HomeViewOptions;
type Kit = ReturnType<typeof useHomeRulesKit>;

/* On an automation's page ---------------------------------------------------------------------------------------- */

/**
 * The automation page's lighting check, from what the page reads anyway. Mount it keyed by the Home box, the person
 * and the automation, so another home or session never shows what this one read.
 */
export function HomeRuleLighting({
  rules,
  kit,
  rule,
  kind,
  scroll,
  onOpenRule,
}: {
  rules: HomeRulesHere;
  kit: Kit;
  rule: string;
  kind: 'steps' | 'program';
  scroll?: RefObject<ScrollView | null>;
  onOpenRule: (rule: string) => void;
}) {
  const shown = homeLightingShown({ role: rules.role, minor: rules.minor, kind });
  const scenes = useHomeScenes(rules.app, undefined, shown);
  const list = useHomeRules(rules.app, { enabled: shown });
  const operationNames = useOperationNames(rules);
  const all = list.data?.rules;
  const names = useMemo(
    () =>
      homeLightingNames(
        kit.names,
        (scenes.data ?? []).map((s) => ({ scene: s.scene, name: s.name })),
        (all ?? []).map((it) => ({ rule: it.rule, name: it.name })),
      ),
    [kit.names, scenes.data, all],
  );
  const others = useMemo(
    () =>
      (all ?? [])
        .filter((it) => it.rule !== rule && it.kind === 'steps')
        .map((it) => ({ rule: it.rule, name: it.name })),
    [all, rule],
  );
  if (!shown) return null;
  return (
    <HomeLightingCheck
      app={rules.app}
      rule={rule}
      o={kit.options.o}
      names={names}
      operationNames={operationNames}
      others={others}
      {...(scroll ? { scroll } : {})}
      onOpenRule={onOpenRule}
    />
  );
}

/** The lighting check of one automation, with its repair and its comparison. */
export function HomeLightingCheck({
  app,
  rule,
  o,
  names,
  operationNames = NO_OPERATION_NAMES,
  others = [],
  scroll,
  onOpenRule,
}: {
  app: HomeAppApi;
  rule: string;
  o: O;
  names: HomeLightingNames;
  operationNames?: HomeOperationNames;
  others?: readonly { rule: string; name: string }[];
  scroll?: RefObject<ScrollView | null>;
  onOpenRule?: (rule: string) => void;
}) {
  const theme = useTheme();
  const flow = useHomeLightingRepair(app, rule);
  const w = homeLightingWords(o.locale);
  const busy = flow.phase === 'reading' || flow.phase === 'checking' || flow.phase === 'saving';
  const top = useRef<number | null>(null);
  const drafting = flow.phase === 'draft';
  // A long routine can leave the phone scrolled past the start of the repair.
  useEffect(() => {
    if (drafting && top.current !== null)
      scroll?.current?.scrollTo({ y: Math.max(0, top.current - 12), animated: false });
  }, [drafting, scroll]);

  // Live regions reach TalkBack. Say the same outcome to VoiceOver once, never every tick.
  const status = flow.failure
    ? homeLightingFailureText(flow.failure, o)
    : flow.notice
      ? homeLightingNoticeText(flow.notice, names, { ...o, operationNames })
      : flow.saved
        ? homeLightingSavedText(flow.saved, o)
        : drafting
          ? w.repair.title
          : null;
  useEffect(() => {
    if (Platform.OS === 'ios') announce(status);
  }, [status]);

  const warn = (flow.routine?.problems.length ?? 0) > 0;
  return (
    <View
      onLayout={(e) => {
        top.current = e.nativeEvent.layout.y;
      }}
      testID={`home-lighting-${flow.phase}`}
    >
      <HomeCard>
        <HomeCardHead
          icon={Lightbulb}
          warn={warn}
          title={drafting || flow.phase === 'saving' ? w.repair.title : w.card.title}
          sub={w.card.sub}
          right={<HomeSmallButton ghost label={w.card.again} disabled={busy} onPress={flow.read} />}
        />
        <View style={{ paddingHorizontal: 16, paddingBottom: 16, gap: 14 }}>
          {flow.saved ? (
            <Line
              icon={Check}
              tone="ok"
              text={homeLightingSavedText(flow.saved, o)}
              live
              testID="home-lighting-saved"
            />
          ) : null}
          {flow.notice ? (
            <Line
              icon={TriangleAlert}
              tone="warn"
              text={homeLightingNoticeText(flow.notice, names, { ...o, operationNames })}
              live
              testID={`home-lighting-notice-${flow.notice.code}`}
            />
          ) : null}
          {flow.phase === 'failed' && flow.failure ? (
            <Line
              icon={TriangleAlert}
              tone="bad"
              text={homeLightingFailureText(flow.failure, o)}
              live
              testID={`home-lighting-failure-${flow.failure}`}
            />
          ) : null}
          {flow.phase === 'reading' && !flow.routine ? (
            <Text size={13.5} color={theme.colors.mut} accessibilityLiveRegion="polite">
              {w.card.reading}
            </Text>
          ) : null}
          {flow.phase === 'not_lighting' && flow.gaps ? <Gaps flow={flow} o={o} /> : null}
          {flow.routine && flow.phase !== 'not_lighting' && flow.phase !== 'failed' ? (
            drafting || flow.phase === 'saving' ? (
              <Repair flow={flow} w={w} names={names} operationNames={operationNames} o={o} />
            ) : (
              <Routine flow={flow} w={w} names={names} o={o} />
            )
          ) : null}
          {flow.routine && (flow.phase === 'routine' || flow.phase === 'reading') ? (
            <Compare
              app={app}
              rule={rule}
              others={others}
              names={names}
              w={w}
              o={o}
              {...(onOpenRule ? { onOpenRule } : {})}
            />
          ) : null}
        </View>
      </HomeCard>
    </View>
  );
}

/** One line with its icon, in the tone of what it says. */
function Line({
  icon: Icon,
  text,
  tone,
  live = false,
  testID,
}: {
  icon: LucideIcon;
  text: string;
  tone: 'ok' | 'warn' | 'bad' | 'plain';
  live?: boolean;
  testID?: string;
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

/** The routine as Home reads it, its problems with what each means, and the choices a repair asks for. */
function Routine({ flow, w, names, o }: { flow: HomeLightingRepair; w: LW; names: HomeLightingNames; o: O }) {
  const theme = useTheme();
  const routine = flow.routine;
  if (!routine) return null;
  const view = homeLightingRoutineView(routine, names, o);
  const checking = flow.phase === 'checking';
  return (
    <>
      <Text weight={600}>{view.kind}</Text>
      <View style={{ gap: 8 }} testID="home-lighting-facts">
        {view.facts.map((f) => (
          <View
            key={f.key}
            accessible
            accessibilityLabel={`${f.label}: ${f.lines.join(', ')}`}
            style={{ gap: 2 }}
          >
            <Text size={13} color={theme.colors.mut}>
              {f.label}
            </Text>
            <Text size={14.5} lh={1.45}>
              {f.lines.join('\n')}
            </Text>
          </View>
        ))}
      </View>
      {view.ok ? (
        <Line icon={Check} tone="ok" text={view.ok} testID="home-lighting-ok" />
      ) : (
        <View style={{ gap: 12 }}>
          <Text weight={600} accessibilityRole="header">
            {view.count}
          </Text>
          {view.problems.map((p) => (
            <View key={p.key} style={{ gap: 6 }} testID={`home-lighting-problem-${p.why}`}>
              <Line icon={p.route ? Info : TriangleAlert} tone={p.route ? 'plain' : 'warn'} text={p.place} />
              <Text weight={600} size={14.5}>
                {p.title}
              </Text>
              <Text size={14} lh={1.45} color={theme.colors.ink2}>
                {p.reason}
              </Text>
              <Text size={13.5} lh={1.45} color={theme.colors.mut}>
                {p.effect}
              </Text>
              {p.later ? (
                <Text size={13.5} lh={1.45} color={theme.colors.mut}>
                  {p.later}
                </Text>
              ) : null}
              {p.none ? (
                <Text size={13.5} lh={1.45} color={theme.colors.mut}>
                  {p.none}
                </Text>
              ) : null}
              {p.shared ? (
                <Text size={13} color={theme.colors.mut}>
                  {w.fix.sameAbove}
                </Text>
              ) : null}
              {p.replace ? (
                <View style={{ gap: 6 }} testID={`home-lighting-choose-${p.replace.value}`}>
                  <Text size={14} color={theme.colors.ink2}>
                    {w.fix.choose}
                  </Text>
                  <RadioCards
                    label={`${w.fix.choose} · ${p.title}`}
                    disabled={checking}
                    value={flow.picks.get(p.replace.value) ?? ''}
                    options={[
                      { value: '', title: w.fix.keep },
                      ...p.replace.choices.map((c) => ({ value: c.value, title: c.name })),
                    ]}
                    onChange={(to) => {
                      if (p.replace) flow.pick(p.replace.value, to === '' ? null : to);
                    }}
                  />
                  {p.replace.more ? (
                    <Text size={13} color={theme.colors.mut}>
                      {w.fix.noneMore(p.replace.more)}
                    </Text>
                  ) : null}
                </View>
              ) : null}
            </View>
          ))}
          {view.more ? (
            <Text size={13} color={theme.colors.mut}>
              {view.more}
            </Text>
          ) : null}
          {view.problems.some((p) => p.replace) ? (
            <View style={{ gap: 6 }}>
              <Button
                wrap
                label={checking ? w.fix.checking : w.fix.check}
                busy={checking}
                disabled={!flow.canCheck}
                onPress={flow.check}
              />
              <Text size={13} lh={1.45} color={theme.colors.mut}>
                {w.fix.note}
              </Text>
            </View>
          ) : null}
        </View>
      )}
      <Text size={13} color={theme.colors.mut}>
        {w.card.nothingSent}
      </Text>
    </>
  );
}

/** A checked repair: what it replaces, what stays, its switch, every step it would send, and Save. */
function Repair({
  flow,
  w,
  names,
  operationNames,
  o,
}: {
  flow: HomeLightingRepair;
  w: LW;
  names: HomeLightingNames;
  operationNames: HomeOperationNames;
  o: O;
}) {
  const theme = useTheme();
  const ow = homeOperationWords(o.locale);
  const repair = flow.repair;
  if (!repair) return null;
  const choices = new Map<string, string>();
  for (const p of flow.routine?.problems ?? []) for (const c of p.candidates) choices.set(c.value, c.name);
  const view = homeLightingRepairView(repair, choices, names, o);
  const saving = flow.phase === 'saving';
  return (
    <View style={{ gap: 12 }} testID="home-lighting-repair">
      <View style={{ gap: 6 }}>
        <Text size={13} color={theme.colors.mut} accessibilityRole="header">
          {w.repair.replaced}
        </Text>
        {view.replaced.map((r) => (
          <View
            key={r.key}
            accessible
            accessibilityLabel={r.text}
            style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}
          >
            <Text size={14.5}>{r.from}</Text>
            <ArrowRight size={15} color={theme.colors.mut} strokeWidth={1.9} />
            <Text size={14.5} weight={600}>
              {r.to}
            </Text>
          </View>
        ))}
      </View>
      <Text size={14} lh={1.45} color={theme.colors.ink2}>
        {view.same}
      </Text>
      {view.differs ? <Line icon={Info} tone="warn" text={view.differs} /> : null}
      <Line
        icon={view.afterTone === 'ok' ? Check : Info}
        tone={view.afterTone === 'ok' ? 'ok' : 'plain'}
        text={view.after}
      />
      <Text weight={600} size={14} testID={`home-lighting-switch-${repair.draft.willBe}`}>
        {view.switch}
      </Text>
      <View style={{ marginHorizontal: -16 }}>
        <OperationReviewBody
          state={flow.review}
          names={operationNames}
          purpose="save"
          w={ow}
          locale={o.locale ?? null}
          onAgain={flow.reviewAgain}
          goneText={w.error.expired}
        />
      </View>
      {!flow.canSave ? (
        <Text size={13} color={theme.colors.mut}>
          {w.repair.waitReview}
        </Text>
      ) : null}
      <Text size={13} color={theme.colors.mut}>
        {view.expires}
      </Text>
      <View style={{ gap: 8 }}>
        <Button
          wrap
          label={saving ? w.repair.saving : w.repair.save}
          busy={saving}
          disabled={!flow.canSave}
          onPress={flow.save}
        />
        <Button wrap variant="secondary" label={w.repair.back} disabled={saving} onPress={flow.back} />
      </View>
    </View>
  );
}

/** Why Home doesn't read the automation as a routine, each reason with its place and what it needs. */
function Gaps({ flow, o }: { flow: HomeLightingRepair; o: O }) {
  const theme = useTheme();
  if (!flow.gaps) return null;
  const view = homeLightingGapsView(flow.gaps, o);
  return (
    <View style={{ gap: 10 }} testID="home-lighting-gaps">
      <Text weight={600}>{view.title}</Text>
      <Text size={14} lh={1.45} color={theme.colors.ink2}>
        {view.lead}
      </Text>
      {view.rows.map((g) => (
        <View key={g.key} style={{ gap: 4 }}>
          <Line icon={Info} tone="plain" text={g.place} />
          <Text size={14.5} weight={600}>
            {g.text}
          </Text>
          <Text size={13.5} lh={1.45} color={theme.colors.mut}>
            {g.needs}
          </Text>
        </View>
      ))}
      {view.more ? (
        <Text size={13} color={theme.colors.mut}>
          {view.more}
        </Text>
      ) : null}
    </View>
  );
}

/** Another routine to compare this one with, and what differs. */
function Compare({
  app,
  rule,
  others,
  names,
  w,
  o,
  onOpenRule,
}: {
  app: HomeAppApi;
  rule: string;
  others: readonly { rule: string; name: string }[];
  names: HomeLightingNames;
  w: LW;
  o: O;
  onOpenRule?: (rule: string) => void;
}) {
  const theme = useTheme();
  const { compare, state } = useHomeLightingCompare(app, rule);
  const [other, setOther] = useState('');
  const going = state.state === 'comparing';
  const otherName = (r: string) =>
    others.find((it) => it.rule === r)?.name ?? names.rule(r) ?? w.unknown.rule;
  let result: string | null = null;
  if (state.state === 'same') result = w.compare.same;
  else if (state.state === 'differs')
    result = fillWords(w.compare.differs, { fields: homeLightingFields(state.differences, o) });
  else if (state.state === 'not_lighting')
    result = fillWords(w.compare.notLighting, { name: otherName(state.rule) });
  else if (state.state === 'gone') result = w.compare.gone;
  else if (state.state === 'failed') result = homeLightingFailureText(state.failure, o);
  const chosen = other ? otherName(other) : w.compare.choose;
  return (
    <View style={{ gap: 8 }} testID={`home-lighting-compare-${state.state}`}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
        <ArrowLeftRight size={15} color={theme.colors.mut} strokeWidth={1.9} />
        <Text weight={600} accessibilityRole="header">
          {w.compare.title}
        </Text>
      </View>
      {others.length ? (
        <>
          <View style={{ marginHorizontal: -16 }}>
            <PickerRow
              label={w.compare.pick}
              value={chosen}
              spoken={`${w.compare.pick}, ${chosen}`}
              enabled={!going}
              menu={{
                title: w.compare.choose,
                reactions: null,
                more: null,
                sections: [others.map((it) => ({ id: it.rule, title: it.name, checked: it.rule === other }))],
              }}
              onPick={setOther}
            />
          </View>
          <Button
            wrap
            variant="secondary"
            label={going ? w.compare.going : w.compare.go}
            busy={going}
            disabled={!other}
            onPress={() => compare(other)}
          />
        </>
      ) : (
        <Text size={13} color={theme.colors.mut}>
          {w.compare.none}
        </Text>
      )}
      {result ? (
        <View style={{ gap: 6 }} accessibilityLiveRegion="polite" testID="home-lighting-compare-result">
          <Text size={14} lh={1.45}>
            {result}
          </Text>
          {onOpenRule && state.state !== 'idle' && state.state !== 'gone' && state.state !== 'comparing' ? (
            <HomeSmallButton
              label={otherName(state.other)}
              accessibilityLabel={fillWords(w.imports.openNamed, { name: otherName(state.other) })}
              onPress={() => onOpenRule(state.other)}
            />
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

/* On the switch-over page ---------------------------------------------------------------------------------------- */

/** What Bring in did with Home Assistant's lights on movement, for an owner or admin of a Home box at 2.32. */
export function HomeLightingImportsCard({
  rules,
  o,
  onOpenRule,
}: {
  rules: HomeRulesHere;
  o: O;
  onOpenRule: (rule: string) => void;
}) {
  const theme = useTheme();
  const shown = homeLightingShown({ role: rules.role, minor: rules.minor });
  const { imports, restarted, more, again } = useHomeLightingImports(rules.app, shown);
  const list = useHomeRules(rules.app, { enabled: shown });
  const w = homeLightingWords(o.locale);
  if (!shown || imports.state === 'idle') return null;
  const page =
    imports.state === 'ready' || imports.state === 'reading' || imports.state === 'failed'
      ? imports.imports
      : null;
  const view = page ? homeLightingImportsView(page, o) : null;
  const ruleName = (id: string) => list.data?.rules.find((it) => it.rule === id)?.name ?? null;
  return (
    <View testID={`home-lighting-imports-${imports.state}`}>
      <HomeCard>
        <HomeCardHead icon={Lightbulb} title={w.imports.title} sub={view ? view.kept : w.imports.sub} />
        <View style={{ paddingHorizontal: 16, paddingBottom: 16, gap: 12 }}>
          {restarted ? <Line icon={RefreshCw} tone="plain" text={w.error.changed} live /> : null}
          {imports.state === 'none' ? <Line icon={Info} tone="plain" text={w.imports.none} /> : null}
          {imports.state === 'reading' && !page ? (
            <Text size={13.5} color={theme.colors.mut} accessibilityLiveRegion="polite">
              {w.imports.reading}
            </Text>
          ) : null}
          {imports.state === 'failed' ? (
            <View style={{ gap: 8 }}>
              <Line
                icon={TriangleAlert}
                tone="warn"
                text={
                  imports.failure === 'failed'
                    ? w.error.importsFailed
                    : homeLightingFailureText(imports.failure, o)
                }
                live
                testID={`home-lighting-imports-failure-${imports.failure}`}
              />
              <Button wrap variant="secondary" icon={RefreshCw} label={w.card.again} onPress={again} />
            </View>
          ) : null}
          {view ? (
            <>
              <Text weight={600}>{view.total}</Text>
              <Text size={13.5} lh={1.45} color={theme.colors.mut}>
                {view.counts.map((n) => n.text).join(' · ')}
              </Text>
              {view.rows.map((row, i) => (
                <ImportRow
                  key={row.key}
                  app={rules.app}
                  row={row}
                  n={i + 1}
                  w={w}
                  o={o}
                  ruleName={ruleName}
                  onOpenRule={onOpenRule}
                />
              ))}
              {view.more ? (
                <Button
                  wrap
                  variant="secondary"
                  label={w.imports.more}
                  busy={imports.state === 'reading'}
                  onPress={more}
                />
              ) : null}
            </>
          ) : null}
        </View>
      </HomeCard>
    </View>
  );
}

function ImportRow({
  app,
  row,
  n,
  w,
  o,
  ruleName,
  onOpenRule,
}: {
  app: HomeAppApi;
  row: ReturnType<typeof homeLightingImportsView>['rows'][number];
  n: number;
  w: LW;
  o: O;
  ruleName: (rule: string) => string | null;
  onOpenRule: (rule: string) => void;
}) {
  const theme = useTheme();
  // The ledger's own name for the light; Home Assistant's id never crosses.
  const original = useHomeLedgerOriginal(app, row.original);
  const name =
    original.data?.original.name ?? (row.rule ? ruleName(row.rule) : null) ?? homeLightingUnnamed(n, o);
  const rule = row.rule;
  return (
    <View style={{ gap: 4 }} testID={`home-lighting-import-${row.outcome}`}>
      <Line
        icon={row.outcome === 'joined' ? Check : row.outcome === 'routed' ? Info : TriangleAlert}
        tone={row.outcome === 'joined' ? 'ok' : row.outcome === 'routed' ? 'plain' : 'warn'}
        text={row.label}
      />
      <Text size={14.5} weight={600}>
        {name}
      </Text>
      <Text size={13.5} lh={1.45} color={theme.colors.mut}>
        {row.line}
      </Text>
      {rule ? (
        <HomeSmallButton
          label={w.imports.open}
          accessibilityLabel={fillWords(w.imports.openNamed, { name })}
          onPress={() => onOpenRule(rule)}
        />
      ) : null}
    </View>
  );
}
