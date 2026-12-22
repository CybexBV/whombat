/**
 * Choosing in the setup of climate and watering on the phone (Home API 2.57, 2.58): what Home found that could be this
 * valve or sensor, with its room, what it reads now and what moves it, or an item of the draft by its name. Nobody has to
 * type an id; somebody who knows the exact name of a value still can, under “Nothing here fits”.
 */
import type { HomeViewOptions } from '@whombat/client/home-box';
import {
  fillWords,
  type HomeAppApi,
  type HomeWorkflowField,
  type HomeWorkflowPick,
  type HomeWorkflowReadyWords,
  type HomeWorkflowSetupItem,
  homeWorkflowCandidateRows,
  homeWorkflowDraftChoices,
  homeWorkflowIdLabel,
  homeWorkflowListToggle,
  homeWorkflowMonthDayMove,
  homeWorkflowMonthDayText,
  homeWorkflowTokens,
  type WorkflowCandidate,
  type WorkflowKind,
} from '@whombat/client/home-box-app';
import { useHomeWorkflowCandidates } from '@whombat/client/home-box-app/react';
import { createContext, useContext, useState } from 'react';
import { View } from 'react-native';
import { FormField } from '../../ui/formField';
import { RefreshCw } from '../../ui/icons';
import { Fold } from './HomeWorkflowChecks';
import { ChoiceRow, Group, NoteLine } from './HomeWorkflowsParts';
import {
  HouseholdActions,
  HouseholdButton,
  HouseholdMore,
  HouseholdQuiet,
  HouseholdStepper,
  HouseholdText,
} from './householdParts';

/** What every choice in one item's form needs to know; null in the forms of older Home boxes. */
export interface PickPlace {
  app: HomeAppApi | null;
  kind: WorkflowKind;
  items: Readonly<Record<string, readonly HomeWorkflowSetupItem[]>>;
  /** The device whose room comes first. */
  near: string | null;
  r: HomeWorkflowReadyWords;
  /** A found value was chosen at a path of the form: it fills what follows from it too. */
  onFound: (path: readonly (string | number)[], candidate: WorkflowCandidate) => void;
}
export const PickContext = createContext<PickPlace | null>(null);

type PickField = Extract<HomeWorkflowField, { kind: 'text' | 'list' }>;
interface PickProps {
  field: PickField;
  label: string;
  value: string;
  problem: string | null;
  onSet: (value: string) => void;
  o: HomeViewOptions;
}

export function PickView({
  pick,
  path,
  ...rest
}: PickProps & { pick: HomeWorkflowPick; path: readonly (string | number)[] }) {
  const place = useContext(PickContext);
  if (!place) return null;
  return pick.from === 'draft' ? (
    <DraftPick {...rest} pick={pick} place={place} />
  ) : (
    <FoundPick {...rest} pick={pick} place={place} path={path} />
  );
}

/** The draft's own items: few, so all of them show. */
function DraftPick({
  field,
  label,
  value,
  problem,
  onSet,
  place,
  pick,
}: PickProps & { place: PickPlace; pick: Extract<HomeWorkflowPick, { from: 'draft' }> }) {
  const many = field.kind === 'list';
  const choices = homeWorkflowDraftChoices(pick, place.items, homeWorkflowIdLabel);
  const chosen = homeWorkflowTokens(value);
  const none = field.kind === 'text' && field.optional;
  return (
    <Group label={label}>
      {none ? (
        <ChoiceRow
          kind="radio"
          label={place.r.pick.none}
          checked={!chosen.length}
          first
          onPress={() => onSet('')}
        />
      ) : null}
      {choices.map((c, i) => (
        <ChoiceRow
          key={c.value}
          kind={many ? 'checkbox' : 'radio'}
          label={c.label}
          checked={chosen.includes(c.value)}
          first={i === 0 && !none}
          onPress={() => onSet(many ? homeWorkflowListToggle(value, c.value) : c.value)}
          testID={`pick-${field.key}-${c.value}`}
        />
      ))}
      {choices.length ? null : <NoteLine text={place.r.pick.emptyDraft} />}
      {problem ? <NoteLine text={problem} warn /> : null}
    </Group>
  );
}

function FoundPick({
  field,
  label,
  value,
  problem,
  onSet,
  place,
  pick,
  path,
  o,
}: PickProps & {
  place: PickPlace;
  pick: Extract<HomeWorkflowPick, { from: 'home' }>;
  path: readonly (string | number)[];
}) {
  const p = place.r.pick;
  const many = field.kind === 'list';
  const [open, setOpen] = useState(false);
  const [hand, setHand] = useState(false);
  const [byHand, setByHand] = useState('');
  const chosen = homeWorkflowTokens(value);
  const found = useHomeWorkflowCandidates(place.app, place.kind, pick.use, {
    near: place.near,
    enabled: open || chosen.length > 0,
  });
  const rows = homeWorkflowCandidateRows(found.candidates ?? [], o);
  const optional = field.kind === 'text' && field.optional;
  const first = chosen[0];
  const reading = !many && first ? rows.find((x) => x.value === first)?.candidate.reading : null;
  const choose = (c: WorkflowCandidate) => {
    if (many) onSet(homeWorkflowListToggle(value, c.valueId));
    else {
      place.onFound(path, c);
      setOpen(false);
    }
  };
  const button = open ? p.close : chosen.length ? p.change : p.choose;
  return (
    <Group label={label}>
      <View testID={`pick-${field.key}`} style={{ gap: 4 }}>
        {chosen.length ? (
          chosen.map((v) => {
            const row = rows.find((x) => x.value === v);
            return (
              <View key={v}>
                <HouseholdText text={row?.title ?? homeWorkflowIdLabel(v.split('.')[0] ?? v)} strong />
                {row ? <NoteLine text={row.detail} /> : null}
              </View>
            );
          })
        ) : (
          <NoteLine text={optional ? p.none : p.nothing} />
        )}
        {reading?.kind === 'state' && !open ? (
          <NoteLine text={fillWords(p.readsNow, { reading: reading.state })} />
        ) : null}
        {problem ? <NoteLine text={problem} warn /> : null}
        <HouseholdActions top={4}>
          <HouseholdButton label={button} spoken={`${button} · ${label}`} onPress={() => setOpen(!open)} />
          {optional && chosen.length && !open ? (
            <HouseholdButton label={p.none} spoken={`${p.none} · ${label}`} onPress={() => onSet('')} />
          ) : null}
        </HouseholdActions>
        {open ? (
          <View>
            {found.loading ? (
              <HouseholdQuiet text={p.reading} />
            ) : found.failed ? (
              <>
                <NoteLine text={p.failed} warn />
                <HouseholdActions top={4}>
                  <HouseholdButton label={p.choose} icon={RefreshCw} onPress={found.readAgain} />
                </HouseholdActions>
              </>
            ) : !rows.length ? (
              <HouseholdQuiet text={p.empty} />
            ) : null}
            {rows.map((x, i) =>
              x.fits ? (
                <ChoiceRow
                  key={x.value}
                  kind={many ? 'checkbox' : 'radio'}
                  label={x.title}
                  detail={[x.detail, x.note].filter(Boolean).join('\n')}
                  checked={chosen.includes(x.value)}
                  first={i === 0}
                  onPress={() => choose(x.candidate)}
                  testID={`found-${x.value}`}
                />
              ) : (
                <View key={x.value} accessible style={{ paddingVertical: 12 }}>
                  <NoteLine text={`${x.title} · ${x.detail}`} />
                  <NoteLine text={x.note ?? ''} warn />
                </View>
              ),
            )}
            {found.hasMore ? <HouseholdMore label={p.more} onPress={found.more} /> : null}
            <Fold title={p.byHand} open={hand} onToggle={() => setHand(!hand)} />
            {hand ? (
              <View style={{ gap: 8 }}>
                <NoteLine text={p.byHandLine} />
                <FormField
                  label={p.byHandLabel}
                  value={byHand}
                  onChangeText={setByHand}
                  autoCapitalize="none"
                  autoCorrect={false}
                />
                <HouseholdActions top={0}>
                  <HouseholdButton
                    label={p.use}
                    disabled={!byHand.trim()}
                    onPress={() => {
                      const v = byHand.trim();
                      onSet(many ? homeWorkflowListToggle(value, v) : v);
                      setByHand('');
                      if (!many) setOpen(false);
                    }}
                  />
                </HouseholdActions>
              </View>
            ) : null}
          </View>
        ) : null}
      </View>
    </Group>
  );
}

/** A day of the year, moved by months and by days. */
export function MonthDayView({
  label,
  value,
  problem,
  onSet,
  r,
  o,
}: {
  label: string;
  value: string;
  problem: string | null;
  onSet: (value: string) => void;
  r: HomeWorkflowReadyWords;
  o: HomeViewOptions;
}) {
  const text = homeWorkflowMonthDayText(value, o);
  return (
    <Group label={`${label} · ${text}`}>
      <NoteLine text={r.setup.month} />
      <HouseholdStepper
        label={`${label} · ${r.setup.month}`}
        value={text}
        lower={r.setup.monthEarlier}
        higher={r.setup.monthLater}
        onStep={(by) => onSet(homeWorkflowMonthDayMove(value, { month: by }))}
      />
      <NoteLine text={r.setup.day} />
      <HouseholdStepper
        label={`${label} · ${r.setup.day}`}
        value={text}
        lower={r.setup.dayEarlier}
        higher={r.setup.dayLater}
        onStep={(by) => onSet(homeWorkflowMonthDayMove(value, { day: by }))}
      />
      {problem ? <NoteLine text={problem} warn /> : null}
    </Group>
  );
}
