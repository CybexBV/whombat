/**
 * The alarm setup in a Home box's Settings on the phone, for its owner (Home API 2.34, `alarm.setup`): on the home
 * network or the box's own Link only. The owner starts an alarm from scratch or changes the saved one: partitions with
 * their modes and delays, zones and sirens chosen from the home's own device values, the locks' and gates' remote use,
 * and each person's rights, every right its own. Home reviews the change exactly as a save will and the owner saves it,
 * always switched off; undo previews going back once. The saved setup rehearses in shadow or is switched off. Nothing
 * here connects an output: no siren, lock or gate is ever driven. Every change names the revision the owner saw; a
 * refusal or a lost answer reads the setup again and nothing is sent again by itself.
 */
import {
  ALARM_MODES,
  ALARM_ZONE_TYPES,
  type AlarmMode,
  type AlarmZoneType,
  fillWords,
  HOME_ALARM_BOUNDS,
  type HomeAlarmDraft,
  type HomeAlarmRight,
  type HomeAlarmValueChoice,
  type HomeAlarmWords,
  homeAlarmAccess,
  homeAlarmAccessSet,
  homeAlarmAddPartition,
  homeAlarmAddSiren,
  homeAlarmAddZone,
  homeAlarmClock,
  homeAlarmDraftChanged,
  homeAlarmDraftOf,
  homeAlarmDraftProblems,
  homeAlarmGrantRemove,
  homeAlarmGrantSet,
  homeAlarmPartitionSet,
  homeAlarmPreviewView,
  homeAlarmRemove,
  homeAlarmSeconds,
  homeAlarmSetupRefusalText,
  homeAlarmSetupView,
  homeAlarmValueChoices,
  homeAlarmWords,
  homeAlarmZoneSet,
  homeAppErrorText,
} from '@whombat/client/home-box-app';
import {
  type HomeAlarmSetupChange,
  useHomeAlarmDevices,
  useHomeAlarmSetup,
  useHomeAlarmSetupChange,
  useHomePeople,
} from '@whombat/client/home-box-app/react';
import { type ReactNode, useEffect, useMemo, useState } from 'react';
import { View } from 'react-native';
import { useI18n } from '../i18n';
import { Card, ErrorLine } from '../managed/ui';
import { announce } from '../screens/homeBox/householdParts';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { FormField } from '../ui/formField';
import { tint } from '../ui/glanceColors';
import { TriangleAlert, Unplug } from '../ui/icons';
import { Button } from '../ui/primitives';
import { type HomeAlarmPlace, useHomeAlarmPlace } from './alarmHere';
import type { HomeBoxHere } from './here';
import { Pill, Tick } from './MigrateLedger';
import { MoveChip } from './migrateParts';

type O = { locale: string };

/** The alarm setup in the open Home box's Settings, for its owner, from 2.34. */
export function HomeAlarmSetupPart({ here }: { here: HomeBoxHere }) {
  const place = useHomeAlarmPlace(here);
  const { rawLocale } = useI18n();
  const o = useMemo(() => ({ locale: rawLocale }), [rawLocale]);
  return place ? <AlarmSetupPart place={place} o={o} /> : null;
}

type Open =
  | { kind: 'partition'; id: string | null }
  | { kind: 'zone' }
  | { kind: 'siren' }
  | { kind: 'rights'; person: string };

/** What a change says, once. */
function changeText(s: HomeAlarmSetupChange, o: O) {
  const w = homeAlarmWords(o.locale).setup;
  switch (s.status) {
    case 'saved':
      return { alert: false, text: w.saved[s.change] };
    case 'switched':
      return { alert: false, text: w.switched[s.operation] };
    case 'refused':
      return { alert: true, text: homeAlarmSetupRefusalText(s.why, o) };
    case 'lost':
      return { alert: true, text: w.lost };
    case 'failed':
      return { alert: true, text: homeAppErrorText(s.error, o) };
    default:
      return null;
  }
}

function AlarmSetupPart({ place, o }: { place: HomeAlarmPlace; o: O }) {
  const theme = useTheme();
  const w = useMemo(() => homeAlarmWords(o.locale), [o.locale]);
  const ws = w.setup;
  const access = homeAlarmAccess(place.version, place);
  const shown = access.view === 'shown' && access.owner;
  const may = access.view === 'shown' && access.setup;
  const read = useHomeAlarmSetup(place.app, shown && may);
  const people = useHomePeople(place.app, shown && may);
  const change = useHomeAlarmSetupChange(place.app, { box: place.box, session: place.session });
  const [draft, setDraft] = useState<HomeAlarmDraft | null>(null);
  const [open, setOpen] = useState<Open | null>(null);
  // Another Home box, person or role: their draft and anything open go with them.
  const who = `${place.box}|${place.person ?? ''}|${place.role ?? ''}`;
  // biome-ignore lint/correctness/useExhaustiveDependencies: only who asks matters here
  useEffect(() => {
    setDraft(null);
    setOpen(null);
  }, [who]);
  const st = change.state;
  // biome-ignore lint/correctness/useExhaustiveDependencies: each outcome once
  useEffect(() => {
    if (st.status === 'saved') {
      setDraft(null);
      setOpen(null);
    }
    const t = changeText(st, o);
    if (t) announce(t.text);
  }, [st]);
  const list = useMemo(
    () => (people.data?.people ?? []).map((p) => ({ person: p.person, name: p.name })),
    [people.data],
  );
  const names = useMemo(() => new Map(list.map((p) => [p.person, p.name])), [list]);
  const saved = read.setup?.setup ?? null;
  const current = draft ?? saved;
  const view = useMemo(() => (current ? homeAlarmSetupView(current, list, o) : null), [current, list, o]);
  if (!shown) return null;

  const changed = homeAlarmDraftChanged(saved, draft);
  const problems = draft && changed ? homeAlarmDraftProblems(draft, names, o) : [];
  const said = changeText(change.state, o);
  const busy = change.sending || !access.connected;
  const edit = (next: HomeAlarmDraft | null) => {
    change.dismiss();
    setDraft(next);
  };
  const setup = read.setup;
  const operation = setup?.operation ?? 'off';
  const line = { borderTopWidth: 1, borderTopColor: theme.colors.line } as const;
  const held = change.state.status === 'preview' ? change.state : null;
  return (
    <Card label={ws.title}>
      <View style={{ padding: 16, gap: 10 }} testID="alarm-setup">
        <Note warn={false} testID="alarm-setup-rehearsal">
          {operation === 'shadow' ? w.rehearsal.shadow : w.rehearsal.off}
        </Note>
        {!access.connected ? (
          <Note warn testID="alarm-setup-offline">
            {ws.offline}
          </Note>
        ) : !may ? (
          <Note warn={false} testID="alarm-setup-route">
            {ws.route}
          </Note>
        ) : null}
        {said && !held ? (
          <View
            {...(said.alert && { accessibilityRole: 'alert' as const })}
            accessibilityLiveRegion="polite"
            testID={`alarm-setup-${change.state.status}`}
          >
            <Note warn={said.alert}>{said.text}</Note>
          </View>
        ) : null}
      </View>
      {!may ? null : read.error ? (
        <View style={[{ padding: 16, gap: 10 }, line]}>
          <ErrorLine text={homeAppErrorText(read.error, o)} />
          <Button label={w.readAgain} variant="secondary" onPress={read.readAgain} />
        </View>
      ) : !setup ? (
        <View style={[{ padding: 16 }, line]}>
          <MoveChip tone="plain" text={ws.loading} busy />
        </View>
      ) : (
        <>
          {setup.setup ? (
            <View style={[{ padding: 16, gap: 8 }, line]} testID="alarm-operation">
              <Text size={15} weight={600}>
                {operation === 'shadow' ? ws.shadow : ws.off}
              </Text>
              {setup.savedAt ? (
                <Text size={13} lh={1.4} color={theme.colors.mut}>
                  {fillWords(ws.savedAt, { time: homeAlarmClock(setup.savedAt, o) })}
                </Text>
              ) : null}
              {!changed && setup.digest ? (
                <View style={{ flexDirection: 'row' }}>
                  <Button
                    label={
                      change.state.status === 'sending' && change.state.kind === 'operation'
                        ? ws.switching
                        : operation === 'shadow'
                          ? ws.toOff
                          : ws.toShadow
                    }
                    variant="secondary"
                    disabled={busy}
                    onPress={() =>
                      void change.operation(
                        setup.revision,
                        setup.digest as string,
                        operation === 'shadow' ? 'off' : 'shadow',
                      )
                    }
                  />
                </View>
              ) : null}
            </View>
          ) : null}
          {held ? (
            <Review
              held={held}
              saved={saved}
              names={names}
              sending={change.sending}
              w={w}
              o={o}
              onSave={() => void change.save(held.preview)}
              onClose={() => change.dismiss()}
            />
          ) : open?.kind === 'partition' ? (
            <PartitionForm id={open.id} current={current} w={w} onEdit={edit} onClose={() => setOpen(null)} />
          ) : (open?.kind === 'zone' || open?.kind === 'siren') && current ? (
            <PickForm
              kind={open.kind}
              place={place}
              current={current}
              w={w}
              o={o}
              onEdit={edit}
              onClose={() => setOpen(null)}
            />
          ) : open?.kind === 'rights' && current && view ? (
            <RightsForm
              person={open.person}
              name={view.people.find((p) => p.person === open.person)?.name ?? ws.rights.gone}
              current={current}
              w={w}
              onEdit={edit}
              onClose={() => setOpen(null)}
            />
          ) : !view || !current ? (
            <View style={[{ padding: 16, gap: 10 }, line]} testID="alarm-setup-none">
              <Text size={13.5} lh={1.45} color={theme.colors.ink2}>
                {ws.none}
              </Text>
              <View style={{ flexDirection: 'row' }}>
                <Button
                  label={ws.start}
                  disabled={busy}
                  onPress={() => setOpen({ kind: 'partition', id: null })}
                />
              </View>
            </View>
          ) : (
            <SetupParts view={view} current={current} w={w} busy={busy} onOpen={setOpen} onEdit={edit} />
          )}
          {changed && !held && !open ? (
            <View style={[{ padding: 16, gap: 8 }, line]} testID="alarm-setup-draft">
              <Note warn>{ws.draft}</Note>
              {problems.length ? (
                <View style={{ gap: 4 }} testID="alarm-setup-problems">
                  <Legend>{ws.fix}</Legend>
                  {problems.map((p) => (
                    <Text key={p.key} size={13} lh={1.4} color={theme.colors.warnText}>
                      {p.text}
                    </Text>
                  ))}
                </View>
              ) : null}
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                <Button
                  label={
                    change.state.status === 'sending' && change.state.kind === 'preview'
                      ? ws.reviewing
                      : ws.review
                  }
                  busy={change.state.status === 'sending' && change.state.kind === 'preview'}
                  disabled={busy || problems.length > 0}
                  onPress={() => void change.preview(setup.revision, draft)}
                />
                <Button
                  label={ws.discard}
                  variant="secondary"
                  disabled={change.sending}
                  onPress={() => edit(null)}
                />
              </View>
            </View>
          ) : !changed && !held && !open && setup.undo ? (
            <View style={[{ padding: 16, gap: 6 }, line]} testID="alarm-setup-undo">
              <View style={{ flexDirection: 'row' }}>
                <Button
                  label={ws.undo}
                  variant="secondary"
                  disabled={busy}
                  onPress={() => void change.preview(setup.revision, null)}
                />
              </View>
              <Text size={13} lh={1.4} color={theme.colors.mut}>
                {ws.undoLine[setup.undo.to]}
              </Text>
            </View>
          ) : null}
        </>
      )}
    </Card>
  );
}

function SetupParts({
  view,
  current,
  w,
  busy,
  onOpen,
  onEdit,
}: {
  view: ReturnType<typeof homeAlarmSetupView>;
  current: HomeAlarmDraft;
  w: HomeAlarmWords;
  busy: boolean;
  onOpen: (open: Open) => void;
  onEdit: (draft: HomeAlarmDraft) => void;
}) {
  const theme = useTheme();
  const ws = w.setup;
  const of = (action: string, name: string) => fillWords(ws.of, { action, name });
  const line = { borderTopWidth: 1, borderTopColor: theme.colors.line } as const;
  const part = (key: string, name: string, detail: string, children?: ReactNode) => (
    <View key={key} style={{ gap: 4, paddingTop: 8 }} testID={`alarm-setup-${key}`}>
      <Text size={14.5} weight={600}>
        {name}
      </Text>
      <Text size={13} lh={1.4} color={theme.colors.mut}>
        {detail}
      </Text>
      {children}
    </View>
  );
  const buttons = (children: ReactNode) => (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 4 }}>{children}</View>
  );
  return (
    <>
      <View style={[{ padding: 16, gap: 6 }, line]}>
        <Legend>{ws.partitions}</Legend>
        {view.partitions.map((p) =>
          part(
            `partition-${p.id}`,
            p.name,
            p.detail,
            <>
              {p.delays.map((t) => (
                <Text key={t} size={13} lh={1.4} color={theme.colors.ink2}>
                  {t}
                </Text>
              ))}
              {buttons(
                <Button
                  label={ws.change}
                  accessibilityLabel={of(ws.change, p.name)}
                  variant="secondary"
                  onPress={() => onOpen({ kind: 'partition', id: p.id })}
                />,
              )}
            </>,
          ),
        )}
        {view.partitions.length < HOME_ALARM_BOUNDS.partitionsMax ? (
          <Button
            label={ws.add.partition}
            variant="quiet"
            disabled={busy}
            onPress={() => onOpen({ kind: 'partition', id: null })}
          />
        ) : null}
      </View>
      <View style={[{ padding: 16, gap: 6 }, line]}>
        <Legend>{ws.zones}</Legend>
        {view.zones.map((z) => {
          const zone = current.zones.find((x) => x.id === z.id);
          return part(
            `zone-${z.id}`,
            z.name,
            z.detail,
            <>
              {zone && zone.type !== 'day24' ? (
                <Tick
                  label={of(ws.bypassable, z.name)}
                  checked={zone.bypassable}
                  onChange={(on) => onEdit(homeAlarmZoneSet(current, z.id, on))}
                  testID={`alarm-setup-bypassable-${z.id}`}
                >
                  <Text size={13.5} color={theme.colors.ink2} style={{ flexShrink: 1 }}>
                    {ws.bypassable}
                  </Text>
                </Tick>
              ) : null}
              {buttons(
                <Button
                  label={ws.remove}
                  accessibilityLabel={of(ws.remove, z.name)}
                  variant="secondary"
                  onPress={() => onEdit(homeAlarmRemove(current, 'zone', z.id))}
                />,
              )}
            </>,
          );
        })}
        {view.partitions.length && view.zones.length < HOME_ALARM_BOUNDS.zonesMax ? (
          <Button
            label={ws.add.zone}
            variant="quiet"
            disabled={busy}
            onPress={() => onOpen({ kind: 'zone' })}
          />
        ) : null}
      </View>
      <View style={[{ padding: 16, gap: 6 }, line]}>
        <Legend>{ws.sirens}</Legend>
        {view.sirens.map((r) =>
          part(
            `siren-${r.id}`,
            r.name,
            r.detail,
            buttons(
              <Button
                label={ws.remove}
                accessibilityLabel={of(ws.remove, r.name)}
                variant="secondary"
                onPress={() => onEdit(homeAlarmRemove(current, 'siren', r.id))}
              />,
            ),
          ),
        )}
        {view.partitions.length && view.sirens.length < HOME_ALARM_BOUNDS.sirensMax ? (
          <Button
            label={ws.add.siren}
            variant="quiet"
            disabled={busy}
            onPress={() => onOpen({ kind: 'siren' })}
          />
        ) : null}
      </View>
      {view.access.length ? (
        <View style={[{ padding: 16, gap: 6 }, line]}>
          <Legend>{ws.access}</Legend>
          {view.access.map((d) => {
            const door = current.access.find((x) => x.id === d.id);
            return part(
              `access-${d.id}`,
              d.name,
              d.detail,
              <>
                {door ? (
                  <Tick
                    label={of(ws.remoteRelease, d.name)}
                    checked={door.remoteRelease}
                    onChange={(on) => onEdit(homeAlarmAccessSet(current, d.id, { remoteRelease: on }))}
                  >
                    <Text size={13.5} color={theme.colors.ink2} style={{ flexShrink: 1 }}>
                      {ws.remoteRelease}
                    </Text>
                  </Tick>
                ) : null}
                {door?.partition ? (
                  <Tick
                    label={of(ws.armRequiresSecured, d.name)}
                    checked={door.armRequiresSecured}
                    onChange={(on) => onEdit(homeAlarmAccessSet(current, d.id, { armRequiresSecured: on }))}
                  >
                    <Text size={13.5} color={theme.colors.ink2} style={{ flexShrink: 1 }}>
                      {ws.armRequiresSecured}
                    </Text>
                  </Tick>
                ) : null}
                {buttons(
                  <Button
                    label={ws.remove}
                    accessibilityLabel={of(ws.remove, d.name)}
                    variant="secondary"
                    onPress={() => onEdit(homeAlarmRemove(current, 'access', d.id))}
                  />,
                )}
              </>,
            );
          })}
        </View>
      ) : null}
      <View style={[{ padding: 16, gap: 6 }, line]}>
        <Legend>{ws.people}</Legend>
        <Text size={13} lh={1.4} color={theme.colors.mut}>
          {ws.rights.line}
        </Text>
        {view.people.map((p) =>
          part(
            `person-${p.person}`,
            p.name,
            p.detail,
            buttons(
              <Button
                label={ws.change}
                accessibilityLabel={fillWords(ws.rights.title, { name: p.name })}
                variant="secondary"
                onPress={() => onOpen({ kind: 'rights', person: p.person })}
              />,
            ),
          ),
        )}
      </View>
    </>
  );
}

/** A field for whole seconds: what the owner types stays, and only a whole number reaches the draft. */
function Seconds({
  label,
  value,
  problem,
  onCommit,
}: {
  label: string;
  value: number;
  /** What the field says while what is typed isn't whole seconds. */
  problem: string;
  onCommit: (n: number) => void;
}) {
  const [text, setText] = useState(String(value));
  // The draft's value wins when it changes elsewhere.
  useEffect(() => setText(String(value)), [value]);
  return (
    <FormField
      label={label}
      value={text}
      keyboardType="number-pad"
      error={homeAlarmSeconds(text) === null ? problem : null}
      onChangeText={(next) => {
        setText(next);
        const n = homeAlarmSeconds(next);
        if (n !== null) onCommit(n);
      }}
    />
  );
}

function FormFrame({ title, children, testID }: { title: string; children: ReactNode; testID: string }) {
  const theme = useTheme();
  return (
    <View
      style={{ padding: 16, gap: 8, borderTopWidth: 1, borderTopColor: theme.colors.line }}
      testID={testID}
    >
      <Text size={15} weight={700} accessibilityRole="header">
        {title}
      </Text>
      {children}
    </View>
  );
}

function Missing({ text }: { text: string }) {
  const theme = useTheme();
  return (
    <Text size={12.5} lh={1.4} color={theme.colors.warnText} accessibilityLiveRegion="polite">
      {text}
    </Text>
  );
}

function PartitionForm({
  id,
  current,
  w,
  onEdit,
  onClose,
}: {
  id: string | null;
  current: HomeAlarmDraft | null;
  w: HomeAlarmWords;
  onEdit: (draft: HomeAlarmDraft) => void;
  onClose: () => void;
}) {
  const ws = w.setup;
  const [name, setName] = useState(current?.partitions.length ? '' : ws.newPartition.firstName);
  const [modes, setModes] = useState<readonly AlarmMode[]>([]);
  const [tried, setTried] = useState(false);
  const p = id && current ? current.partitions.find((x) => x.id === id) : null;
  if (id && !p) return null;
  if (!p) {
    const missing = { name: !name.trim(), modes: modes.length === 0 };
    return (
      <FormFrame title={ws.newPartition.title} testID="alarm-setup-partition">
        <FormField label={ws.name} value={name} maxLength={48} onChangeText={setName} />
        {tried && missing.name ? <Missing text={ws.newPartition.chooseName} /> : null}
        <Legend>{ws.modes}</Legend>
        {ALARM_MODES.map((m) => (
          <Tick
            key={m}
            label={w.modes[m]}
            checked={modes.includes(m)}
            onChange={(on) => setModes((all) => (on ? [...all, m] : all.filter((x) => x !== m)))}
            testID={`alarm-setup-mode-${m}`}
          />
        ))}
        {tried && missing.modes ? <Missing text={ws.newPartition.chooseMode} /> : null}
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 8 }}>
          <Button
            label={ws.add.add}
            onPress={() => {
              setTried(true);
              if (missing.name || missing.modes) return;
              onEdit(homeAlarmAddPartition(current, name, modes));
              onClose();
            }}
          />
          <Button label={ws.cancel} variant="secondary" onPress={onClose} />
        </View>
      </FormFrame>
    );
  }
  const draft = current as HomeAlarmDraft;
  return (
    <FormFrame title={p.name} testID="alarm-setup-partition">
      {p.modes.map((m) => {
        const d = p.delays[m];
        if (!d) return null;
        return (
          <View key={m} style={{ gap: 6 }}>
            <Legend>{w.modes[m]}</Legend>
            {(['exitS', 'entryS', 'sirenS'] as const).map((k) => (
              <Seconds
                key={k}
                label={ws[k]}
                value={d[k]}
                problem={fillWords(ws.problems.delay, { name: ws[k] })}
                onCommit={(n) =>
                  onEdit(homeAlarmPartitionSet(draft, p.id, { mode: m, delay: k, seconds: n }))
                }
              />
            ))}
          </View>
        );
      })}
      <Seconds
        label={ws.maxBypass}
        value={p.maxBypass}
        problem={fillWords(ws.problems.delay, { name: ws.maxBypass })}
        onCommit={(n) => onEdit(homeAlarmPartitionSet(draft, p.id, { maxBypass: n }))}
      />
      <Tick
        label={ws.remoteDisarm}
        checked={p.remoteDisarm}
        onChange={(on) => onEdit(homeAlarmPartitionSet(draft, p.id, { remoteDisarm: on }))}
      />
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 8 }}>
        <Button label={ws.done} onPress={onClose} />
        <Button
          label={ws.remove}
          variant="secondary"
          onPress={() => {
            onEdit(homeAlarmRemove(draft, 'partition', p.id));
            onClose();
          }}
        />
      </View>
    </FormFrame>
  );
}

function PickForm({
  kind,
  place,
  current,
  w,
  o,
  onEdit,
  onClose,
}: {
  kind: 'zone' | 'siren';
  place: HomeAlarmPlace;
  current: HomeAlarmDraft;
  w: HomeAlarmWords;
  o: O;
  onEdit: (draft: HomeAlarmDraft) => void;
  onClose: () => void;
}) {
  const theme = useTheme();
  const ws = w.setup;
  const devices = useHomeAlarmDevices(place.app, true);
  const choices = useMemo(
    () => (devices.rows ? homeAlarmValueChoices(devices.rows, current, kind, o) : null),
    [devices.rows, current, kind, o],
  );
  const one = current.partitions.length === 1 ? (current.partitions[0]?.id ?? null) : null;
  const [partition, setPartition] = useState<string | null>(one);
  const [type, setType] = useState<AlarmZoneType | null>(null);
  const [value, setValue] = useState<HomeAlarmValueChoice | null>(null);
  const [name, setName] = useState('');
  const [tried, setTried] = useState(false);
  const missing = {
    partition: kind === 'zone' && !partition,
    type: kind === 'zone' && !type,
    value: !value,
    name: !name.trim(),
  };
  const add = () => {
    setTried(true);
    if (!value || missing.name || missing.partition || missing.type) return;
    onEdit(
      kind === 'zone'
        ? homeAlarmAddZone(current, {
            partition: partition as string,
            name,
            type: type as AlarmZoneType,
            value,
          })
        : homeAlarmAddSiren(current, { name, value }),
    );
    onClose();
  };
  return (
    <FormFrame
      title={kind === 'zone' ? ws.pick.zoneTitle : ws.pick.sirenTitle}
      testID={`alarm-setup-pick-${kind}`}
    >
      <Text size={13} lh={1.4} color={theme.colors.mut}>
        {kind === 'zone' ? ws.pick.lead : ws.pick.sirenLead}
      </Text>
      <Legend>{kind === 'zone' ? ws.zones : ws.sirens}</Legend>
      {devices.error ? (
        <ErrorLine text={homeAppErrorText(devices.error, o)} />
      ) : !choices ? (
        <MoveChip tone="plain" text={ws.pick.loading} busy />
      ) : choices.length === 0 ? (
        <Text size={13} color={theme.colors.mut}>
          {ws.pick.none}
        </Text>
      ) : (
        <View accessibilityRole="radiogroup" style={{ gap: 2 }}>
          {choices.map((c) => (
            <View key={c.valueId}>
              <Pill
                label={c.label}
                role="radio"
                chosen={value?.valueId === c.valueId}
                onPress={() => {
                  setValue(c);
                  if (!name.trim()) setName(c.label.slice(0, 48));
                }}
                testID={`alarm-setup-value-${c.valueId}`}
              />
              <Text size={12.5} lh={1.4} color={theme.colors.mut}>
                {[c.room, ws.senses[c.sense]].filter(Boolean).join(' · ')}
              </Text>
            </View>
          ))}
        </View>
      )}
      {devices.hasMore ? (
        <Button label={ws.pick.more} variant="quiet" disabled={devices.readingMore} onPress={devices.more} />
      ) : null}
      {tried && missing.value ? <Missing text={ws.pick.choose} /> : null}
      <FormField label={ws.name} value={name} maxLength={48} onChangeText={setName} />
      {tried && missing.name ? <Missing text={ws.newPartition.chooseName} /> : null}
      {kind === 'zone' ? (
        <>
          {current.partitions.length > 1 ? (
            <>
              <Legend>{ws.partition}</Legend>
              <View
                accessibilityRole="radiogroup"
                accessibilityLabel={ws.partition}
                style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: 8 }}
              >
                {current.partitions.map((p) => (
                  <Pill
                    key={p.id}
                    label={p.name}
                    role="radio"
                    chosen={partition === p.id}
                    onPress={() => setPartition(p.id)}
                  />
                ))}
              </View>
            </>
          ) : null}
          {tried && missing.partition ? <Missing text={ws.pick.choosePartition} /> : null}
          <Legend>{ws.type}</Legend>
          <View
            accessibilityRole="radiogroup"
            accessibilityLabel={ws.type}
            style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: 8 }}
          >
            {ALARM_ZONE_TYPES.map((t) => (
              <Pill
                key={t}
                label={ws.zoneTypes[t]}
                role="radio"
                chosen={type === t}
                onPress={() => setType(t)}
                testID={`alarm-setup-type-${t}`}
              />
            ))}
          </View>
          {tried && missing.type ? <Missing text={ws.pick.chooseType} /> : null}
        </>
      ) : null}
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 8 }}>
        <Button label={ws.add.add} onPress={add} />
        <Button label={ws.cancel} variant="secondary" onPress={onClose} />
      </View>
    </FormFrame>
  );
}

function RightsForm({
  person,
  name,
  current,
  w,
  onEdit,
  onClose,
}: {
  person: string;
  name: string;
  current: HomeAlarmDraft;
  w: HomeAlarmWords;
  onEdit: (draft: HomeAlarmDraft) => void;
  onClose: () => void;
}) {
  const theme = useTheme();
  const ws = w.setup;
  const grant = current.grants.find((g) => g.person === person) ?? {
    person,
    arm: [],
    disarm: [],
    access: [],
  };
  const group = (right: HomeAlarmRight, legend: string, items: readonly { id: string; name: string }[]) =>
    items.length ? (
      <View style={{ gap: 2 }}>
        <Legend>{legend}</Legend>
        {items.map((it) => (
          <Tick
            key={it.id}
            label={`${legend} · ${it.name}`}
            checked={grant[right].includes(it.id)}
            onChange={(on) => onEdit(homeAlarmGrantSet(current, person, right, it.id, on))}
            testID={`alarm-setup-right-${right}-${it.id}`}
          >
            <Text size={13.5} color={theme.colors.ink2} style={{ flexShrink: 1 }}>
              {it.name}
            </Text>
          </Tick>
        ))}
      </View>
    ) : null;
  return (
    <FormFrame title={fillWords(ws.rights.title, { name })} testID="alarm-setup-rights">
      <Text size={13} lh={1.4} color={theme.colors.mut}>
        {ws.rights.line}
      </Text>
      {group('arm', ws.rights.arm, current.partitions)}
      {group('disarm', ws.rights.disarm, current.partitions)}
      {group('access', ws.rights.release, current.access)}
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 8 }}>
        <Button label={ws.done} onPress={onClose} />
        {grant.arm.length || grant.disarm.length || grant.access.length ? (
          <Button
            label={ws.rights.remove}
            variant="secondary"
            onPress={() => {
              onEdit(homeAlarmGrantRemove(current, person));
              onClose();
            }}
          />
        ) : null}
      </View>
    </FormFrame>
  );
}

function Review({
  held,
  saved,
  names,
  sending,
  w,
  o,
  onSave,
  onClose,
}: {
  held: Extract<HomeAlarmSetupChange, { status: 'preview' }>;
  saved: HomeAlarmDraft | null;
  names: ReadonlyMap<string, string>;
  sending: boolean;
  w: HomeAlarmWords;
  o: O;
  onSave: () => void;
  onClose: () => void;
}) {
  const theme = useTheme();
  const wp = w.setup.preview;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 5_000);
    return () => clearInterval(id);
  }, []);
  const v = homeAlarmPreviewView(
    held.preview,
    held.draft ? homeAlarmDraftOf(held.draft) : null,
    saved,
    names,
    now,
    o,
  );
  const section = (title: string, lines: readonly string[], key: string) =>
    lines.length ? (
      <View style={{ gap: 3 }} testID={`alarm-review-${key}`}>
        <Legend>{title}</Legend>
        {lines.map((t) => (
          <Text key={t} size={13} lh={1.4} color={theme.colors.ink2}>
            {t}
          </Text>
        ))}
      </View>
    ) : null;
  return (
    <FormFrame title={wp.title} testID="alarm-setup-review">
      <Text size={13.5} lh={1.45} color={theme.colors.ink2}>
        {v.change}
      </Text>
      {section(wp.notReady, v.issues, 'issues')}
      {section(wp.notes, v.notes, 'notes')}
      {section(wp.owns, v.owns, 'owns')}
      {section(wp.frees, v.frees, 'frees')}
      {section(wp.grants, v.grants, 'grants')}
      {section(wp.clears, v.clears, 'clears')}
      {v.armed ? <Missing text={v.armed} /> : null}
      {v.expired ? (
        <View accessibilityRole="alert">
          <Missing text={wp.expired} />
        </View>
      ) : v.holds ? (
        <Text size={13} lh={1.4} color={theme.colors.mut}>
          {v.holds}
        </Text>
      ) : null}
      <Note warn={false} testID="alarm-review-off">
        {wp.offLine}
      </Note>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 8 }}>
        {v.confirm ? <Button label={sending ? wp.saving : wp.save} busy={sending} onPress={onSave} /> : null}
        <Button label={w.setup.cancel} variant="secondary" disabled={sending} onPress={onClose} />
      </View>
    </FormFrame>
  );
}

function Legend({ children }: { children: string }) {
  const theme = useTheme();
  return (
    <Text size={13} weight={600} color={theme.colors.ink} accessibilityRole="header" style={{ marginTop: 6 }}>
      {children}
    </Text>
  );
}

function Note({ children, warn, testID }: { children: string; warn: boolean; testID?: string }) {
  const theme = useTheme();
  const Glyph = warn ? TriangleAlert : Unplug;
  return (
    <View
      testID={testID}
      style={{
        flexDirection: 'row',
        gap: 10,
        padding: 12,
        borderRadius: 12,
        backgroundColor: warn ? tint(theme.colors.warn, 0.1) : theme.colors.sf2,
      }}
    >
      <Glyph
        size={16}
        color={warn ? theme.colors.warnText : theme.colors.mut}
        strokeWidth={1.75}
        style={{ marginTop: 1 }}
      />
      <Text size={13.5} lh={1.45} color={theme.colors.ink2} style={{ flex: 1 }}>
        {children}
      </Text>
    </View>
  );
}
