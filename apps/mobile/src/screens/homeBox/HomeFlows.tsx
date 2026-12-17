/**
 * Flows and reusable scripts on Automations on the phone (Home API 2.36, `rules.flows`): the Flows card, with New flow,
 * each flow's Try now and Edit, and the Scripts card, with New script, Edit and Remove. Only owners and admins on a Home
 * box at 2.36 or later see them, by any route of their own session; while it isn't connected they read but change
 * nothing. A flow is saved switched off and switched on from its row in Automations, after its own review. The shared
 * `useHomeFlow*` hooks do the work; this file draws what they give, in their words.
 */
import type { HomeEditorChoices, HomeRuleNames, HomeViewOptions } from '@whombat/client/home-box';
import {
  type FlowStep,
  fillWords,
  type HomeFlowsContext,
  homeFlowDryRunView,
  homeFlowRowView,
  homeFlowsShown,
  homeFlowsWords,
  homeScriptRowView,
  type ScriptRow,
} from '@whombat/client/home-box-app';
import {
  useHomeFlow,
  useHomeFlowEditor,
  useHomeFlowScripts,
  useHomeFlowScriptsRead,
  useHomeFlows,
  useHomeFlowTry,
  useHomeScriptEditor,
  useHomeScriptRemove,
} from '@whombat/client/home-box-app/react';
import Puzzle from 'lucide-react-native/icons/puzzle';
import { type Ref, useEffect, useMemo, useState } from 'react';
import { Alert, View } from 'react-native';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { FormMessage } from '../../ui/formField';
import { Undo2, Workflow } from '../../ui/icons';
import { Button } from '../../ui/primitives';
import { DryRunCard, FlowEditorCards } from './HomeFlowsEditor';
import { ScriptEditorCards } from './HomeFlowsScript';
import { useSpoken } from './HomeWorkshopParts';
import { HomeCard, HomeCardHead, HomeSmallButton } from './parts';
import { HomeRuleNote } from './rules';
import { type HomeRulesHere, useHomeEditorChoices } from './rulesHere';

export interface FlowsHere {
  rules: HomeRulesHere;
  /** The Home box and who is in the session, to key the cards by. */
  key: string;
  /** Whether this person may make and change flows now: only while the session is connected. */
  change: boolean;
  context: HomeFlowsContext;
}

/** Flows for this page, or null: owners and admins of a Home box at 2.36 or later, by any route of their own session. */
export function homeFlowsHere(
  rules: HomeRulesHere | null,
  o: HomeViewOptions,
  names: HomeRuleNames,
): FlowsHere | null {
  if (!rules) return null;
  const state = rules.scope.state;
  const open = state.phase === 'open' ? state : null;
  const shown = homeFlowsShown({ minor: rules.minor, role: rules.role, connected: state.phase === 'open' });
  if (shown.view !== 'shown') return null;
  return {
    rules,
    key: JSON.stringify([rules.scope.box, rules.role, open?.you?.person, open?.route, !!open]),
    change: shown.change,
    context: { ...o, names, minor: rules.minor },
  };
}

/** The Flows and Scripts cards, after Templates and helpers on Automations. */
export function HomeFlowsArea({ at, heading }: { at: FlowsHere; heading?: Ref<View> }) {
  const { rules, context } = at;
  const flows = useHomeFlows(rules.app);
  const scripts = useHomeFlowScripts(rules.app);
  const choices = useHomeEditorChoices(rules);
  const ctx = useMemo<HomeFlowsContext>(
    () => ({
      ...context,
      choices,
      scriptName: (id) => scripts.data?.find((row) => row.script === id)?.name ?? null,
      rule: (id) => flows.data?.find((row) => row.rule === id)?.name ?? null,
    }),
    [context, choices, scripts.data, flows.data],
  );
  return (
    <View style={{ gap: 14 }} testID="home-flows">
      <FlowsCard
        heading={heading}
        at={at}
        context={ctx}
        flows={flows}
        scripts={scripts.data ?? []}
        choices={choices}
      />
      <ScriptsCard at={at} context={ctx} scripts={scripts} choices={choices} />
    </View>
  );
}

function rowStyle(theme: ReturnType<typeof useTheme>, first: boolean) {
  return {
    paddingVertical: 12,
    paddingHorizontal: 16,
    borderTopWidth: first ? 0 : 1,
    borderTopColor: theme.colors.line,
    gap: 8,
  } as const;
}

function Quiet({ text }: { text: string }) {
  const theme = useTheme();
  return (
    <Text size={14} color={theme.colors.mut} style={{ paddingHorizontal: 16, paddingBottom: 14 }}>
      {text}
    </Text>
  );
}

/* Flows ---------------------------------------------------------------------------------------------------------- */

function callsOf(steps: readonly FlowStep[], ids: string[] = []): string[] {
  for (const st of steps) {
    if (st.do === 'call') ids.push(st.script);
    if (st.do === 'choose') {
      for (const b of st.branches) callsOf(b.steps, ids);
      callsOf(st.otherwise, ids);
    }
    if (st.do === 'repeat') callsOf(st.steps, ids);
    if (st.do === 'parallel') for (const b of st.branches) callsOf(b.steps, ids);
  }
  return ids;
}

/** A saved flow tried now: what it would do, step by step. Nothing is sent. */
function FlowTry({
  rules,
  rule,
  name,
  context,
  onClose,
}: {
  rules: HomeRulesHere;
  rule: string;
  name: string;
  context: HomeFlowsContext;
  onClose: () => void;
}) {
  const w = homeFlowsWords(context.locale);
  const flow = useHomeFlow(rules.app, rule);
  const calls = useMemo(() => (flow.data ? callsOf(flow.data.body.do) : []), [flow.data]);
  const read = useHomeFlowScriptsRead(rules.app, calls);
  const ctx = { ...context, scripts: read.lookup };
  const tryOut = useHomeFlowTry(rules.app, ctx);
  // biome-ignore lint/correctness/useExhaustiveDependencies: one try each time the card opens.
  useEffect(() => {
    void tryOut.tryNow({ of: 'rule', rule });
  }, [rule]);
  const st = tryOut.state;
  return (
    <View style={{ gap: 10 }} testID={`home-flow-try-${st.state}`}>
      {st.state === 'ready' ? (
        <DryRunCard view={homeFlowDryRunView(st.dryRun, flow.data?.body ?? null, ctx)} w={w} />
      ) : (
        <HomeCard>
          <HomeCardHead title={fillWords(w.card.tryLabel, { name })} />
          <View style={{ paddingHorizontal: 16, paddingBottom: 14 }}>
            {st.state === 'failed' ? (
              <FormMessage text={st.error} />
            ) : (
              <Text accessibilityLiveRegion="polite">{w.dry.trying}</Text>
            )}
          </View>
        </HomeCard>
      )}
      <Button wrap variant="secondary" label={w.common.close} onPress={onClose} />
    </View>
  );
}

function FlowsCard({
  heading,
  at,
  context,
  flows,
  scripts,
  choices,
}: {
  heading: Ref<View> | undefined;
  at: FlowsHere;
  context: HomeFlowsContext;
  flows: ReturnType<typeof useHomeFlows>;
  scripts: readonly ScriptRow[];
  choices: HomeEditorChoices | null;
}) {
  const theme = useTheme();
  const { rules, change } = at;
  const editor = useHomeFlowEditor(rules.app, context);
  const [open, setOpen] = useState<{ kind: 'edit' | 'try'; rule: string; name: string } | 'new' | null>(null);
  const w = editor.words;
  const rows = flows.data ?? [];
  const close = () => {
    editor.close();
    setOpen(null);
  };
  const editing = open === 'new' || open?.kind === 'edit';
  return (
    <View style={{ gap: 10 }}>
      <HomeCard>
        <View
          ref={heading}
          accessible
          accessibilityRole="header"
          accessibilityLabel={[w.card.title, w.card.sub].join('. ')}
        >
          <View importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
            <HomeCardHead icon={Workflow} title={w.card.title} sub={w.card.sub} />
          </View>
        </View>
        <View testID="home-flows-card">
          {!change ? <Quiet text={w.card.readOnly} /> : null}
          {flows.isError ? (
            <View style={{ paddingHorizontal: 16, paddingBottom: 14, gap: 8 }}>
              <HomeRuleNote text={w.card.loadError} />
              <HomeSmallButton label={w.common.retry} onPress={() => void flows.refetch()} />
            </View>
          ) : flows.isPending ? (
            <Quiet text={w.common.loading} />
          ) : rows.length === 0 ? (
            <Quiet text={w.card.none} />
          ) : (
            rows.map((row, i) => {
              const v = homeFlowRowView(row, context);
              return (
                <View key={row.rule} testID={`home-flow-${row.rule}`} style={rowStyle(theme, i === 0)}>
                  <View accessible style={{ gap: 3 }}>
                    <Text size={15} weight={600}>
                      {v.name}
                    </Text>
                    <Text size={13.5} lh={1.45} color={theme.colors.ink2}>
                      {v.calls}
                    </Text>
                    <Text size={12.5} lh={1.4} color={theme.colors.mut}>
                      {[v.onText, v.runs].join(' · ')}
                    </Text>
                    {v.behind ? (
                      <Text size={12.5} lh={1.4} color={theme.colors.warnText}>
                        {`${v.behind} · ${w.card.behindNote}`}
                      </Text>
                    ) : null}
                  </View>
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                    <HomeSmallButton
                      label={w.card.tryNow}
                      accessibilityLabel={fillWords(w.card.tryLabel, { name: row.name })}
                      onPress={() => {
                        editor.close();
                        setOpen({ kind: 'try', rule: row.rule, name: row.name });
                      }}
                    />
                    {change ? (
                      <HomeSmallButton
                        label={w.card.edit}
                        accessibilityLabel={fillWords(w.card.editLabel, { name: row.name })}
                        onPress={() => {
                          setOpen({ kind: 'edit', rule: row.rule, name: row.name });
                          void editor.openEdit(row.rule);
                        }}
                      />
                    ) : null}
                  </View>
                </View>
              );
            })
          )}
          {change && !editing ? (
            <View style={{ paddingHorizontal: 16, paddingBottom: 14 }}>
              <HomeSmallButton
                label={w.card.new}
                onPress={() => {
                  setOpen('new');
                  editor.openNew();
                }}
              />
            </View>
          ) : null}
        </View>
      </HomeCard>
      {editing ? (
        choices ? (
          <FlowEditorCards
            key={open === 'new' ? 'new' : `edit:${open?.rule}`}
            rules={rules}
            editor={editor}
            scripts={scripts}
            choices={choices}
            onClose={close}
          />
        ) : (
          <Quiet text={w.editor.loading} />
        )
      ) : open?.kind === 'try' ? (
        <FlowTry
          key={`try:${open.rule}`}
          rules={rules}
          rule={open.rule}
          name={open.name}
          context={context}
          onClose={() => setOpen(null)}
        />
      ) : null}
    </View>
  );
}

/* Scripts -------------------------------------------------------------------------------------------------------- */

function ScriptsCard({
  at,
  context,
  scripts,
  choices,
}: {
  at: FlowsHere;
  context: HomeFlowsContext;
  scripts: ReturnType<typeof useHomeFlowScripts>;
  choices: HomeEditorChoices | null;
}) {
  const theme = useTheme();
  const { rules, change } = at;
  const editor = useHomeScriptEditor(rules.app, context);
  const remove = useHomeScriptRemove(rules.app, context);
  const [open, setOpen] = useState<string | 'new' | null>(null);
  const w = editor.words;
  const rows = scripts.data ?? [];
  useSpoken(remove.error ?? remove.line);
  const close = () => {
    editor.close();
    setOpen(null);
  };
  const ask = (row: ScriptRow) =>
    Alert.alert(fillWords(w.scripts.removeAsk, { name: row.name }), w.scripts.removeNote, [
      { text: w.common.cancel, style: 'cancel' },
      {
        text: w.scripts.removeYes,
        style: 'destructive',
        onPress: () => {
          if (open === row.script) close();
          void remove.remove(row);
        },
      },
    ]);
  return (
    <View style={{ gap: 10 }}>
      <HomeCard>
        <HomeCardHead icon={Puzzle} title={w.scripts.title} sub={w.scripts.sub} />
        <View testID="home-flow-scripts-card">
          {scripts.isError ? (
            <View style={{ paddingHorizontal: 16, paddingBottom: 14, gap: 8 }}>
              <HomeRuleNote text={w.scripts.loadError} />
              <HomeSmallButton label={w.common.retry} onPress={() => void scripts.refetch()} />
            </View>
          ) : scripts.isPending ? (
            <Quiet text={w.common.loading} />
          ) : rows.length === 0 ? (
            <Quiet text={w.scripts.none} />
          ) : (
            rows.map((row, i) => {
              const v = homeScriptRowView(row, context);
              return (
                <View
                  key={row.script}
                  testID={`home-flow-script-${row.script}`}
                  style={rowStyle(theme, i === 0)}
                >
                  <View accessible style={{ gap: 3 }}>
                    <Text size={15} weight={600}>
                      {v.name}
                    </Text>
                    <Text size={13.5} lh={1.45} color={theme.colors.ink2}>
                      {v.inputs}
                    </Text>
                    <Text size={12.5} lh={1.4} color={theme.colors.mut}>
                      {[v.used, v.runs].join(' · ')}
                    </Text>
                  </View>
                  {change ? (
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                      <HomeSmallButton
                        label={w.scripts.edit}
                        accessibilityLabel={fillWords(w.scripts.editLabel, { name: row.name })}
                        onPress={() => {
                          setOpen(row.script);
                          void editor.openEdit(row.script);
                        }}
                      />
                      <HomeSmallButton
                        ghost
                        label={w.scripts.remove}
                        accessibilityLabel={fillWords(w.scripts.removeLabel, { name: row.name })}
                        disabled={remove.phase === 'busy'}
                        onPress={() => ask(row)}
                      />
                    </View>
                  ) : null}
                </View>
              );
            })
          )}
          {remove.line || remove.error ? (
            <View
              accessibilityLiveRegion="polite"
              testID={`home-flow-script-removed-${remove.phase}`}
              style={{
                paddingVertical: 12,
                paddingHorizontal: 16,
                gap: 8,
                borderTopWidth: 1,
                borderTopColor: theme.colors.line,
                backgroundColor: theme.colors.sf2,
              }}
            >
              {remove.error ? (
                <FormMessage text={remove.error} />
              ) : (
                <Text size={14} weight={600}>
                  {remove.line}
                </Text>
              )}
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                {remove.phase === 'removed' ? (
                  <Button
                    variant="secondary"
                    icon={Undo2}
                    label={w.saved.undo}
                    onPress={() => void remove.undo()}
                  />
                ) : null}
                <HomeSmallButton ghost label={w.common.close} onPress={remove.clear} />
              </View>
            </View>
          ) : null}
          {change && open !== 'new' ? (
            <View style={{ paddingHorizontal: 16, paddingBottom: 14 }}>
              <HomeSmallButton
                label={w.scripts.new}
                onPress={() => {
                  setOpen('new');
                  editor.openNew();
                }}
              />
            </View>
          ) : null}
        </View>
      </HomeCard>
      {open ? (
        choices ? (
          <ScriptEditorCards
            key={open}
            app={rules.app}
            editor={editor}
            scripts={rows}
            choices={choices}
            context={context}
            onClose={close}
          />
        ) : (
          <Quiet text={w.editor.loading} />
        )
      ) : null}
    </View>
  );
}
