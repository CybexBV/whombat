/**
 * Putting a gate, garage door or lock together on the phone: what it is, what moves it, how Home knows where it is, and
 * the rest under More. Nothing is chosen for the owner except what Home guessed in a suggestion. What a contact says now
 * stands under it, live, so a wrong one shows before the test does.
 */
import type { DeviceRow } from '@whombat/client/home-box';
import { useHomeOverview } from '@whombat/client/home-box/react';
import { homeV2Lang } from '@whombat/client/home-box/v2';
import {
  ACCESS_AUTO_CLOSE_TIMES,
  ACCESS_NEW_DRAFT,
  ACCESS_PULSES,
  ACCESS_RELEASES,
  ACCESS_TELL_MINUTES,
  type AccessChoice,
  type AccessDraft,
  type AccessKind,
  type AccessMissing,
  type AccessSenseAt,
  type AccessSetupIssue,
  type AccessSuggestion,
  type AccessUser,
  accessAutoCloseNeeds,
  accessDraftFrom,
  accessDraftOf,
  accessDraftWith,
  accessDrivesFor,
  accessIssueAt,
  accessKindDriven,
  accessMissing,
  accessOutputChoices,
  accessSenseChoices,
  accessSensePicked,
  accessSensesFor,
  accessSetupOf,
  accessTimes,
  fillWords,
  homeAccessWords,
  homeAppErrorText,
  homeWorkflowDuration,
} from '@whombat/client/home-box-app';
import {
  type AccessSetupState,
  type HomeAccessPlace,
  useHomeAlarmDevices,
  useHomePeople,
} from '@whombat/client/home-box-app/react';
import { useMemo, useState } from 'react';
import { View } from 'react-native';
import { Tick } from '../../../homeBoxApp/HomeChoices';
import { useHomeBoxScope } from '../../../homeBoxApp/here';
import { useAppNavigation } from '../../../navigation/appNavigation';
import { Text } from '../../../theme/Text';
import { useTheme } from '../../../theme/theme';
import { FormField } from '../../../ui/formField';
import { ChevronDown, ChevronUp } from '../../../ui/icons';
import { Touchable } from '../../../ui/Touchable';
import { HomeSmallButton } from '../parts';
import { PilotActions, PilotButton } from '../roomPilotParts';
import { AccessPick, AccessPills, AccessSelect } from './accessFields';
import { AccessNote, AccessProblem, AccessQuiet } from './accessLines';

const KINDS: readonly AccessKind[] = ['gate', 'garage', 'lock'];
type Set = (change: Partial<AccessDraft>) => void;
type IssueAt = (at: AccessSetupIssue['at']) => string | null;

function Head({ children }: { children: string }) {
  return (
    <Text size={17} weight={700} accessibilityRole="header" style={{ marginTop: 8 }}>
      {children}
    </Text>
  );
}

export function AccessForm({
  place,
  state,
  device,
  suggestion,
  onClose,
  onSaved,
}: {
  place: HomeAccessPlace;
  state: AccessSetupState;
  /** The one to change; null for a new one. */
  device: string | null;
  suggestion: AccessSuggestion | null;
  onClose: () => void;
  onSaved: (device: string, ready: boolean) => void;
}) {
  const theme = useTheme();
  const { o } = place;
  const w = homeAccessWords(o.locale);
  const ws = w.setup;
  const scope = useHomeBoxScope();
  const row = state.answer?.points.find((p) => p.device === device) ?? null;
  const [draft, setDraft] = useState<AccessDraft>(() =>
    row ? accessDraftOf(row.setup) : suggestion ? accessDraftFrom(suggestion) : ACCESS_NEW_DRAFT,
  );
  const [tried, setTried] = useState(false);
  const [found, setFound] = useState<{ issues: AccessSetupIssue[]; usedBy: AccessUser[] } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [more, setMore] = useState(false);
  const devices = useHomeAlarmDevices(place.app, true);
  const overview = useHomeOverview(scope?.api ?? null, scope !== null);
  const people = useHomePeople(place.app);
  const rows = devices.rows;
  const set: Set = (change) => {
    setDraft((d) => accessDraftWith(d, change));
    setFound(null);
    setProblem(null);
  };
  const missing = accessMissing(draft);
  const lacking = (m: AccessMissing) => (tried && missing.includes(m) ? ws.choose[m] : null);
  const own = accessSetupOf(draft, homeV2Lang(o.locale));
  const issues = found?.issues ?? (tried ? (own?.issues ?? []) : []);
  const issueAt: IssueAt = (at) => accessIssueAt(issues, at, o);
  const driven = state.answer ? accessKindDriven(state.answer.drives, draft.kind) : true;

  const save = async () => {
    setTried(true);
    if (!own?.setup) {
      if (own?.issues.some((i) => i.at === 'autoCloseSeconds' || i.at === 'tell')) setMore(true);
      return;
    }
    const said = await state.save(device, own.setup, { suggestion: draft.suggestion });
    if (said.status === 'saved') onSaved(said.device, said.ready);
    else if (said.status === 'checked') setFound(said);
    else setProblem(said.text);
  };

  const outputs = useMemo(
    () => (rows ? accessOutputChoices(rows, draft.by, device, o) : []),
    [rows, draft.by, device, o],
  );
  const rooms = (overview.data?.floors ?? []).flatMap((f) =>
    f.rooms.map((r) => ({ value: r.id, label: r.name })),
  );
  const Fold = more ? ChevronUp : ChevronDown;
  return (
    <View style={{ gap: 12, marginTop: 8 }} testID="access-form">
      {!driven && draft.kind ? (
        <AccessNote testID="access-not-driven">
          {draft.kind === 'lock' ? ws.notDriven.locks : ws.notDriven.gates}
        </AccessNote>
      ) : null}
      <AccessPills
        label={ws.kind}
        value={draft.kind}
        options={KINDS.map((k) => ({ value: k, label: w.kinds[k] }))}
        onChange={(kind) => set({ kind })}
      />
      <AccessProblem text={lacking('kind')} />
      <FormField
        label={ws.name}
        value={draft.name}
        maxLength={80}
        onChangeText={(name) => set({ name })}
        testID="access-form-name"
      />
      <AccessProblem text={lacking('name') ?? issueAt('name')} />
      <AccessSelect<string | null>
        label={ws.room}
        value={draft.room}
        options={[{ value: null, label: ws.noRoom }, ...rooms]}
        onChange={(room) => set({ room })}
      />
      <AccessProblem text={issueAt('room')} />

      {draft.kind ? (
        <View accessibilityRole="radiogroup" accessibilityLabel={ws.drive} style={{ gap: 2 }}>
          <Head>{ws.drive}</Head>
          {accessDrivesFor(draft.kind).map((by) => (
            <AccessPick
              key={by}
              label={ws.drives[by]}
              under={ws.drives[`${by}Line`]}
              chosen={draft.by === by}
              onPress={() => set({ by })}
              testID={`access-form-drive-${by}`}
            />
          ))}
          <AccessProblem text={lacking('drive')} />
        </View>
      ) : null}
      {draft.by ? (
        <>
          {devices.error ? (
            <AccessProblem text={homeAppErrorText(devices.error, o)} />
          ) : !rows ? (
            <AccessQuiet>{ws.loading}</AccessQuiet>
          ) : null}
          <ValueSelect
            label={draft.by === 'buttons' ? ws.openButton : ws.output}
            choices={outputs}
            value={draft.output}
            onChange={(output) => set({ output })}
            place={place}
            testID="access-form-output"
          />
          {draft.by === 'buttons' ? (
            <>
              <ValueSelect
                label={ws.closeButton}
                none={ws.noButton}
                choices={outputs}
                value={draft.close}
                onChange={(close) => set({ close })}
                place={place}
              />
              <ValueSelect
                label={ws.stopButton}
                none={ws.noButton}
                choices={outputs}
                value={draft.stop}
                onChange={(stop) => set({ stop })}
                place={place}
              />
            </>
          ) : null}
          {rows && outputs.length === 0 ? <AccessQuiet>{ws.nothingFits}</AccessQuiet> : null}
          <AccessProblem text={lacking('output') ?? issueAt('drive')} />
          {found?.usedBy.length ? <UsedBy users={found.usedBy} text={ws.usedBy} onLeave={onClose} /> : null}
          {draft.by === 'switch' ? (
            <AccessPills
              label={ws.openWhen}
              value={draft.openWhen}
              options={[
                { value: true, label: ws.on },
                { value: false, label: ws.off },
              ]}
              onChange={(openWhen) => set({ openWhen })}
            />
          ) : null}
          {draft.by === 'release' ? (
            <AccessSelect<number>
              label={ws.release}
              value={draft.seconds}
              options={accessTimes(ACCESS_RELEASES, draft.seconds).map((n) => ({
                value: n,
                label: homeWorkflowDuration(n, o),
              }))}
              onChange={(seconds) => set({ seconds })}
            />
          ) : null}
          <Head>{ws.senses}</Head>
          {accessSensesFor(draft.kind).map((at) => (
            <SenseField
              key={at}
              at={at}
              draft={draft}
              rows={rows}
              device={device}
              place={place}
              issue={issueAt(at)}
              onChange={(sense) => set({ [at]: sense })}
            />
          ))}
          {devices.hasMore ? (
            <HomeSmallButton label={ws.moreDevices} disabled={devices.readingMore} onPress={devices.more} />
          ) : null}
          <Touchable
            accessibilityLabel={ws.more}
            accessibilityState={{ expanded: more }}
            feedback="wash"
            onPress={() => setMore((x) => !x)}
            testID="access-form-more"
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              justifyContent: 'space-between',
              minHeight: 48,
              borderTopWidth: 1,
              borderTopColor: theme.colors.line,
            }}
          >
            <Text size={17} weight={700}>
              {ws.more}
            </Text>
            <Fold size={18} color={theme.colors.mut} strokeWidth={2} />
          </Touchable>
          {more ? (
            <MoreFields
              draft={draft}
              set={set}
              place={place}
              issueAt={issueAt}
              people={people.data?.people ?? []}
            />
          ) : null}
        </>
      ) : null}
      <AccessProblem text={problem} />
      <PilotActions top={12}>
        <PilotButton label={ws.cancel} grow onPress={onClose} />
        <PilotButton
          label={row?.ready ? ws.save : ws.saveAndTest}
          kind="primary"
          grow
          busy={state.busy}
          onPress={() => void save()}
        />
      </PilotActions>
    </View>
  );
}

function MoreFields({
  draft,
  set,
  place,
  issueAt,
  people,
}: {
  draft: AccessDraft;
  set: Set;
  place: HomeAccessPlace;
  issueAt: IssueAt;
  people: readonly { person: string; name: string }[];
}) {
  const { o } = place;
  const w = homeAccessWords(o.locale);
  const ws = w.setup;
  const needs = accessAutoCloseNeeds(draft, w);
  const { tell } = draft;
  const chosen = tell && 'people' in tell.to ? tell.to.people : null;
  const seconds = (ms: number) => `${new Intl.NumberFormat(o.locale ?? 'en').format(ms / 1000)} s`;
  return (
    <View style={{ gap: 14 }} testID="access-form-more-fields">
      {draft.by === 'toggle' || draft.by === 'buttons' ? (
        <AccessSelect<number>
          label={ws.pulse}
          value={draft.pulse}
          options={accessTimes(ACCESS_PULSES, draft.pulse).map((ms) => ({ value: ms, label: seconds(ms) }))}
          onChange={(pulse) => set({ pulse })}
        />
      ) : null}
      <AccessSelect
        label={ws.confirm}
        value={draft.confirm}
        options={[
          { value: 'always', label: ws.confirmAlways },
          { value: 'away', label: ws.confirmAway },
        ]}
        onChange={(confirm) => set({ confirm })}
      />
      <AccessSelect
        label={ws.closing}
        value={draft.closing}
        options={[
          { value: 'everyone', label: ws.closingEveryone },
          { value: 'who_may_open', label: ws.closingRight },
        ]}
        onChange={(closing) => set({ closing })}
      />
      <Tick
        label={ws.automations}
        checked={draft.automationsMayClose}
        onChange={(on) => set({ automationsMayClose: on })}
      />
      {draft.kind !== 'lock' ? (
        <View style={{ gap: 6 }}>
          <AccessSelect<number | null>
            label={ws.autoClose}
            value={draft.autoCloseSeconds}
            disabled={needs !== null && draft.autoCloseSeconds === null}
            options={[
              { value: null, label: ws.never },
              ...accessTimes(ACCESS_AUTO_CLOSE_TIMES, draft.autoCloseSeconds).map((n) => ({
                value: n,
                label: fillWords(ws.autoCloseAfter, { time: homeWorkflowDuration(n, o) }),
              })),
            ]}
            onChange={(autoCloseSeconds) => set({ autoCloseSeconds })}
          />
          {needs ? <AccessQuiet>{needs}</AccessQuiet> : null}
          <AccessProblem text={issueAt('autoCloseSeconds')} />
        </View>
      ) : null}
      <AccessSelect<number | null>
        label={ws.tell}
        value={tell?.afterMinutes ?? null}
        options={[
          { value: null, label: ws.never },
          ...accessTimes(ACCESS_TELL_MINUTES, tell?.afterMinutes ?? null).map((n) => ({
            value: n,
            label: fillWords(ws.tellAfter, { time: homeWorkflowDuration(n * 60, o) }),
          })),
        ]}
        onChange={(n) => set({ tell: n ? { afterMinutes: n, to: tell?.to ?? { everyone: true } } : null })}
      />
      <AccessProblem text={issueAt('tell')} />
      {tell ? (
        <View accessibilityLabel={ws.tellWho}>
          <Text size={14} weight={600}>
            {ws.tellWho}
          </Text>
          <Tick
            label={ws.everyone}
            checked={chosen === null}
            onChange={(on) => {
              const first = people[0]?.person;
              set({ tell: { ...tell, to: on || !first ? { everyone: true } : { people: [first] } } });
            }}
          />
          {chosen !== null
            ? people.map((p) => (
                <Tick
                  key={p.person}
                  label={p.name}
                  checked={chosen.includes(p.person)}
                  onChange={(on) => {
                    const next = on ? [...chosen, p.person] : chosen.filter((x) => x !== p.person);
                    set({ tell: { ...tell, to: next.length ? { people: next } : { everyone: true } } });
                  }}
                />
              ))
            : null}
        </View>
      ) : null}
    </View>
  );
}

/** What still switches the output: each leads to where it is turned off or changed. */
function UsedBy({
  users,
  text,
  onLeave,
}: {
  users: readonly AccessUser[];
  text: string;
  onLeave: () => void;
}) {
  const navigation = useAppNavigation();
  const scope = useHomeBoxScope();
  return (
    <View style={{ gap: 8 }} testID="access-used-by">
      <AccessQuiet>{text}</AccessQuiet>
      {users.map((u) =>
        u.kind === 'rule' && scope ? (
          <HomeSmallButton
            key={u.rule}
            label={u.name}
            onPress={() => {
              onLeave();
              navigation.navigate('HomeRule', { rule: u.rule, homeBox: scope.box });
            }}
          />
        ) : (
          <AccessQuiet key={u.kind === 'rule' ? u.rule : u.scene}>{u.name}</AccessQuiet>
        ),
      )}
    </View>
  );
}

function SenseField({
  at,
  draft,
  rows,
  device,
  place,
  issue,
  onChange,
}: {
  at: AccessSenseAt;
  draft: AccessDraft;
  rows: readonly DeviceRow[] | null;
  device: string | null;
  place: HomeAccessPlace;
  issue: string | null;
  onChange: (sense: AccessDraft['closed']) => void;
}) {
  const { o } = place;
  const ws = homeAccessWords(o.locale).setup;
  const choices = rows ? accessSenseChoices(rows, at, device, o) : [];
  const sense = draft[at];
  const picked = choices.find((c) => c.value === sense?.value) ?? null;
  const label =
    at === 'closed' && draft.kind === 'lock' ? ws.closedLock : at === 'door' ? ws.doorContact : ws[at];
  // A motor that measures and a lock that reports tell it themselves.
  const unsure = at === 'closed' && !sense && draft.by !== 'motor' && draft.by !== 'lock';
  return (
    <View style={{ gap: 6 }}>
      <ValueSelect
        label={label}
        none={ws.noButton}
        choices={choices}
        value={sense?.value ?? null}
        onChange={(value) => {
          const c = choices.find((x) => x.value === value);
          onChange(c ? accessSensePicked(c, at) : null);
        }}
        place={place}
        testID={`access-form-${at}`}
      />
      {sense && picked ? (
        <AccessPills
          label={ws.whenReads.replace(' {reading}', '')}
          value={sense.when}
          options={picked.readings.map((r) => ({ value: r.when, label: r.label }))}
          onChange={(when) => onChange({ ...sense, when })}
        />
      ) : null}
      {at === 'beam' ? <AccessQuiet>{sense ? ws.beamLine : ws.noBeam}</AccessQuiet> : null}
      {unsure ? <AccessQuiet>{ws.noClosed}</AccessQuiet> : null}
      <AccessProblem text={issue} />
    </View>
  );
}

/** One of the home's own values, with under it what it says now. One that is gone stays named by its id. */
function ValueSelect({
  label,
  choices,
  value,
  onChange,
  none,
  place,
  testID,
}: {
  label: string;
  choices: readonly AccessChoice[];
  value: string | null;
  onChange: (value: string | null) => void;
  none?: string;
  place: HomeAccessPlace;
  testID?: string;
}) {
  const ws = homeAccessWords(place.o.locale).setup;
  const picked = choices.find((c) => c.value === value);
  const now = (c: AccessChoice) => (c.now ? fillWords(ws.now, { reading: c.now }) : ws.nowUnknown);
  return (
    <View style={{ gap: 4 }}>
      <AccessSelect<string | null>
        label={label}
        value={value}
        options={[
          { value: null, label: none ?? '–' },
          ...(value && !picked ? [{ value, label: value }] : []),
          ...choices.map((c) => ({
            value: c.value,
            label: c.label,
            under: [c.room, now(c)].filter(Boolean).join(' · '),
          })),
        ]}
        onChange={onChange}
        {...(testID && { testID })}
      />
      {picked ? <AccessQuiet>{now(picked)}</AccessQuiet> : null}
    </View>
  );
}
