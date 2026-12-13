/**
 * Home → Routines on the phone, for a Home box at Home API 2.13 (docs/design-handoff/home-everywhere/, `?view=routines`
 * at 390 px): the person's own preference (Private) before the household's goals, then the Home box's routines and the
 * advanced rules (what Home plans now, the last decision, and the automations themselves). Choose temperature opens a
 * picker and then a preview that says so: Home API 2.13 has no call that saves a household preference, so the preview
 * ends with Done and never with Save, and nothing is sent. Where the app was handed optional help for one light (only
 * the demo world, `HouseholdAssistance.tsx`), its two cards come first: Your choices and Do it yourself. Words and rows
 * come from the shared view.
 */
import { homeRulesWords } from '@whombat/client/home-box';
import {
  homeHouseholdWords,
  householdPreferencePreview,
  householdPreferenceStep,
  householdRoutineRow,
  householdRoutinesView,
  houseTargetList,
} from '@whombat/client/home-box-app';
import { useHomeRules } from '@whombat/client/home-box-app/react';
import { useEffect, useState } from 'react';
import { View } from 'react-native';
import { Text } from '../../theme/Text';
import { CircleAlert, Eye, SlidersHorizontal, Thermometer } from '../../ui/icons';
import { AssistanceEntry } from './HouseholdAssistance';
import { type HouseholdBase, useHousehold } from './householdHere';
import {
  HouseholdButton,
  HouseholdCard,
  HouseholdMore,
  HouseholdNoticeView,
  HouseholdQuiet,
  HouseholdRows,
  HouseholdRowView,
  HouseholdSheet,
  HouseholdStepper,
  HouseholdTag,
  HouseholdText,
  HouseholdTop,
  useShownSheet,
} from './householdParts';
import type { HomeRulesHere } from './rulesHere';

type RoutinesSheet = 'pick' | 'preview';

/** Where a preference preview starts: the reference's 22 °C, inside the usual comfort goal. */
const PREFERENCE_START = 22;

export function RoutinesTab({ base, rules }: { base: HouseholdBase; rules: HomeRulesHere | null }) {
  const w = homeHouseholdWords(base.o.locale);
  const { state, input } = useHousehold(base);
  const all = useHomeRules(rules?.app ?? null, { enabled: rules !== null });
  const [sheet, setSheet] = useState<RoutinesSheet | null>(null);
  const shown = useShownSheet(sheet);
  const [draft, setDraft] = useState(PREFERENCE_START);
  useEffect(() => {
    if (state.cached) setSheet(null);
  }, [state.cached]);
  const view = input ? householdRoutinesView(input) : null;
  const routines = (all.data?.rules ?? []).map((r) =>
    householdRoutineRow({ id: r.rule, name: r.name, enabled: r.on }, base.o.locale),
  );
  const targets = houseTargetList(input?.house ?? null);
  const goals = input?.plans?.goals ?? [];
  // The preference is for the room whose temperature Home reads, else the room the comfort goal is for.
  const room =
    targets.find((t) => t.kind === 'climate')?.room ??
    goals.find((g) => g.wanted.kind === 'comfort')?.room ??
    null;
  const roomName = room ? (base.rooms.get(room) ?? null) : null;
  // The picker says the room's comfort goal beside it (“Living room · 20–22 °C”): its own, else the whole home's.
  const comfort = [...goals]
    .filter((g) => g.wanted.kind === 'comfort')
    .sort((a, b) => a.priority - b.priority);
  const goal = comfort.find((g) => g.room === room) ?? comfort.find((g) => g.room === null);
  const goalRow = goal ? view?.goals.find((g) => g.id === `goal:${goal.goal}`) : undefined;
  const empty =
    view && !view.goals.length && !view.plans.length && !routines.length ? w.empty.routines : null;
  const preview = input && shown === 'preview' ? householdPreferencePreview(input, room, draft) : null;
  const close = () => setSheet(null);
  const automations = rules ? homeRulesWords(base.o.locale).tab.label : null;

  return (
    <View style={{ gap: 14 }}>
      <HouseholdTop base={base} state={state} w={w} stamp={null} empty={empty} />
      <AssistanceEntry base={base} />
      {view && !empty ? (
        <>
          <HouseholdCard
            title={w.routines.preferences}
            right={<HouseholdTag text={w.routines.private} tone="sage" />}
          >
            <HouseholdRowView
              row={{
                glyph: 'thermometer',
                tone: 'amber',
                title: roomName ?? w.routines.preferences,
                detail: view.preference,
                to: null,
              }}
              first
            />
            {state.cached ? null : (
              <HouseholdMore
                label={w.act.choose}
                onPress={() => {
                  setDraft(PREFERENCE_START);
                  setSheet('pick');
                }}
              />
            )}
          </HouseholdCard>
          <HouseholdCard title={w.routines.goals}>
            {view.goals.length ? (
              <HouseholdRows rows={view.goals} onOpen={base.go} />
            ) : (
              <HouseholdQuiet text={w.routines.noGoals} />
            )}
          </HouseholdCard>
          {rules ? (
            <HouseholdCard title={w.routines.routines}>
              {routines.length ? (
                <HouseholdRows rows={routines} onOpen={base.go} />
              ) : (
                <HouseholdQuiet text={all.data ? w.routines.noRoutines : w.state.loading} />
              )}
            </HouseholdCard>
          ) : null}
          <HouseholdCard title={w.act.advanced}>
            <HouseholdText text={w.routines.advancedDetail} />
            <Text size={16} weight={600} lh={1.3} accessibilityRole="header" style={{ marginTop: 14 }}>
              {w.routines.plans}
            </Text>
            {view.plans.length ? (
              <HouseholdRows rows={view.plans} />
            ) : (
              <HouseholdQuiet text={w.routines.noPlans} />
            )}
            <HouseholdRowView
              row={{
                glyph: 'history',
                tone: null,
                title: w.routines.lastDecision,
                detail: w.routines.lastDecisionDetail,
                to: { kind: 'place', place: 'activity' },
              }}
              onOpen={base.go}
            />
            {automations ? (
              <HouseholdMore label={automations} onPress={() => base.go({ kind: 'advanced' })} />
            ) : null}
          </HouseholdCard>
        </>
      ) : null}
      <HouseholdSheet
        visible={sheet === 'pick'}
        icon={SlidersHorizontal}
        title={w.routines.pickTitle}
        sub={goalRow?.title ?? roomName}
        close={w.act.close}
        onClose={close}
        actions={
          <>
            <HouseholdButton label={w.act.cancel} grow onPress={close} />
            <HouseholdButton
              label={w.act.preview}
              icon={Eye}
              kind="primary"
              grow
              onPress={() => setSheet('preview')}
            />
          </>
        }
      >
        <HouseholdStepper
          label={w.routines.pickTitle}
          value={`${draft} °C`}
          lower={w.act.lower}
          higher={w.act.higher}
          onStep={(by) => setDraft((d) => householdPreferenceStep(d, by))}
        />
        <HouseholdText text={w.routines.pickNote} />
      </HouseholdSheet>
      <HouseholdSheet
        visible={sheet === 'preview'}
        icon={Thermometer}
        title={preview?.title ?? w.routines.previewTitle}
        close={w.act.close}
        onClose={close}
        actions={<HouseholdButton label={w.act.done} kind="primary" grow onPress={close} />}
      >
        {preview ? (
          <>
            <HouseholdText text={preview.unsaved} strong top={14} />
            <HouseholdRowView row={preview.row} first />
            {preview.conflict ? (
              <HouseholdNoticeView icon={CircleAlert} text={preview.conflict} tone="warn" />
            ) : null}
            <HouseholdText text={preview.note} top={14} />
          </>
        ) : null}
      </HouseholdSheet>
    </View>
  );
}
