/**
 * The alarm setup in a Home box's Settings on the phone, for its owner (Home API 2.34, `alarm.setup`): on the home
 * network or the box's own Link only. The owner starts an alarm from scratch or changes the saved one: partitions with
 * their modes, delays, behaviour after a trigger and who hears of incidents; zones with their modes, tamper input and
 * silence; sirens and what they sound for; locks and gates from scratch (`HomeAlarmSetupPartAccess.tsx`); and each
 * person's rights, every right its own. What is still to add is said apart from what is wrong. Home reviews the change
 * exactly as a save will and the owner saves it,
 * always switched off; undo previews going back once. The saved setup rehearses in shadow or is switched off. Nothing
 * here connects an output: no siren, lock or gate is ever driven. From 2.59 the setup has more parts
 * (`HomeAlarmSetupPartMore.tsx`), and the steps to a live alarm open in its place (`HomeAlarmStepsPart.tsx`), the only
 * way to one. Every change names the revision the owner saw; a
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
  homeAlarmAddPartition,
  homeAlarmAddSiren,
  homeAlarmAddSounder,
  homeAlarmAddZone,
  homeAlarmClock,
  homeAlarmDraftChanged,
  homeAlarmDraftOf,
  homeAlarmDraftProblems,
  homeAlarmFitText,
  homeAlarmGrantRemove,
  homeAlarmGrantSet,
  homeAlarmGuardsOn,
  homeAlarmLiveWords,
  homeAlarmPartitionSet,
  homeAlarmPreviewView,
  homeAlarmRemove,
  homeAlarmSetupRefusalText,
  homeAlarmSetupView,
  homeAlarmWords,
  homeAlarmZoneSet,
  homeAppErrorText,
} from '@whombat/client/home-box-app';
import {
  type HomeAlarmSetupChange,
  useHomeAlarm,
  useHomeAlarmPick,
  useHomeAlarmSetup,
  useHomeAlarmSetupChange,
  useHomePeople,
} from '@whombat/client/home-box-app/react';
import { type ReactNode, useEffect, useMemo, useState } from 'react';
import { View } from 'react-native';
import { useI18n } from '../i18n';
import { Card, ErrorLine } from '../managed/ui';
import { announce } from '../screens/homeBox/householdParts';
import type { SettingsScroll } from '../settings/settingsScroll';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { FormField } from '../ui/formField';
import { Button } from '../ui/primitives';
import { type HomeAlarmPlace, useHomeAlarmPlace } from './alarmHere';
import { AccessForm } from './HomeAlarmSetupPartAccess';
import {
  FormFrame,
  Legend,
  Missing,
  Note,
  PartitionMore,
  SirenForm,
  WholeField,
  ZoneForm,
} from './HomeAlarmSetupPartForms';
import {
  DoorsForm,
  DuressForm,
  MoreParts,
  PartitionLive,
  PersonCode,
  SharedForm,
  SounderForm,
} from './HomeAlarmSetupPartMore';
import {
  type AlarmFormPlace,
  FormPlaceProvider,
  Landing,
  useAlarmFormPlace,
} from './HomeAlarmSetupPartPlace';
import { HomeAlarmStepsPart } from './HomeAlarmStepsPart';
import { Pill, Tick } from './HomeChoices';
import type { HomeBoxHere } from './here';
import { MoveChip } from './moveParts';

type O = { locale: string };

/**
 * The alarm setup in the open Home box's Settings, for its owner, from 2.34. With the page's `scroll`, its forms open
 * at their heading and close back where they were opened (`HomeAlarmSetupPartPlace.tsx`).
 */
export function HomeAlarmSetupPart({ here, scroll }: { here: HomeBoxHere; scroll?: SettingsScroll }) {
  const place = useHomeAlarmPlace(here);
  const { rawLocale } = useI18n();
  const o = useMemo(() => ({ locale: rawLocale }), [rawLocale]);
  return place ? <AlarmSetupPart place={place} o={o} scroll={scroll} /> : null;
}

type Open =
  | { kind: 'partition'; id: string | null }
  | { kind: 'zone' }
  | { kind: 'siren' }
  | { kind: 'sounder' }
  | { kind: 'sounderEdit'; id: string }
  | { kind: 'doors' | 'shared' | 'duress' | 'steps' }
  | { kind: 'zoneEdit'; id: string }
  | { kind: 'sirenEdit'; id: string }
  /** A lock or gate to change, or null for a new one. */
  | { kind: 'access'; id: string | null }
  | { kind: 'rights'; person: string };

/** The parts a form comes back to as it closes, the one it was opened from first, then the start of the setup. */
function backTo(open: Open): string[] {
  const of = (key: string | null, all: string) => (key ? [key, all, 'top'] : [all, 'top']);
  switch (open.kind) {
    case 'partition':
      // The first partition is started where the setup said there was none.
      return open.id ? of(`partition-${open.id}`, 'partitions') : ['partitions', 'none', 'top'];
    case 'zone':
      return of(null, 'zones');
    case 'zoneEdit':
      return of(`zone-${open.id}`, 'zones');
    case 'siren':
      return of(null, 'sirens');
    case 'sirenEdit':
      return of(`siren-${open.id}`, 'sirens');
    case 'sounder':
    case 'sounderEdit':
    case 'doors':
    case 'shared':
    case 'duress':
      return of(null, 'more');
    case 'steps':
      return ['top'];
    case 'access':
      return of(open.id && `access-${open.id}`, 'access');
    case 'rights':
      return of(`person-${open.person}`, 'people');
  }
}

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

function AlarmSetupPart({
  place,
  o,
  scroll,
}: {
  place: HomeAlarmPlace;
  o: O;
  scroll: SettingsScroll | undefined;
}) {
  const theme = useTheme();
  const w = useMemo(() => homeAlarmWords(o.locale), [o.locale]);
  const ws = w.setup;
  const access = homeAlarmAccess(place.version, place);
  const shown = access.view === 'shown' && access.owner;
  const may = access.view === 'shown' && access.setup;
  const more = access.view === 'shown' && access.more;
  const wl = homeAlarmLiveWords(o.locale);
  // How far Home trusts each saved sensor comes with the alarm's own answer.
  const alarm = useHomeAlarm(place.app, { ...place, enabled: shown && may && more });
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
  const view = useMemo(
    () => (current ? homeAlarmSetupView(current, list, o, more) : null),
    [current, list, o, more],
  );
  const held = change.state.status === 'preview' ? change.state : null;
  const spot = useAlarmFormPlace(scroll, held ? 'review' : open ? JSON.stringify(open) : null);
  if (!shown) return null;

  const changed = homeAlarmDraftChanged(saved, draft);
  const problems = draft && changed ? homeAlarmDraftProblems(draft, names, o) : [];
  const gaps = problems.filter((p) => p.kind === 'gap');
  const wrong = problems.filter((p) => p.kind === 'invalid');
  const said = changeText(change.state, o);
  const busy = change.sending || !access.connected;
  const edit = (next: HomeAlarmDraft | null) => {
    change.dismiss();
    // After the siren every partition guards on: no app sends anything else any more.
    setDraft(next && more ? homeAlarmGuardsOn(next) : next);
  };
  const openForm = (next: Open) => {
    spot.from(backTo(next));
    setOpen(next);
  };
  const setup = read.setup;
  const operation = setup?.operation ?? 'off';
  const line = { borderTopWidth: 1, borderTopColor: theme.colors.line } as const;
  const live = operation === 'live';
  const rehearsal = live ? wl.lead.live : operation === 'shadow' ? w.rehearsal.shadow : w.rehearsal.off;
  const zones = alarm.status?.status === 'alarm' ? alarm.status.zones : [];
  return (
    <Card label={ws.title}>
      <View ref={spot.box('top')} style={{ padding: 16, gap: 10 }} testID="alarm-setup">
        <Landing at={spot.title('top')} label={rehearsal}>
          <Note warn={false} testID="alarm-setup-rehearsal">
            {rehearsal}
          </Note>
        </Landing>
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
        <FormPlaceProvider place={spot.form}>
          {setup.setup ? (
            <View style={[{ padding: 16, gap: 8 }, line]} testID="alarm-operation">
              <Text size={15} weight={600}>
                {live ? wl.tag.on : operation === 'shadow' ? ws.shadow : ws.off}
              </Text>
              {setup.savedAt ? (
                <Text size={13} lh={1.4} color={theme.colors.mut}>
                  {fillWords(ws.savedAt, { time: homeAlarmClock(setup.savedAt, o) })}
                </Text>
              ) : null}
              {!changed && setup.digest ? (
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                  {more && operation !== 'off' && !open && !held ? (
                    <Button
                      label={wl.steps.see}
                      disabled={!access.connected}
                      onPress={() => openForm({ kind: 'steps' })}
                    />
                  ) : null}
                  <Button
                    label={
                      change.state.status === 'sending' && change.state.kind === 'operation'
                        ? ws.switching
                        : operation === 'off'
                          ? ws.toShadow
                          : ws.toOff
                    }
                    variant="secondary"
                    disabled={busy}
                    onPress={() =>
                      void change.operation(
                        setup.revision,
                        setup.digest as string,
                        operation === 'off' ? 'shadow' : 'off',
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
              note={live ? wl.changed : null}
              saved={saved}
              names={names}
              sending={change.sending}
              w={w}
              o={o}
              onSave={() => {
                // The review goes as the save starts; the outcome is said at the start of the setup.
                spot.from(['top'], 'show');
                void change.save(held.preview);
              }}
              onClose={() => change.dismiss()}
            />
          ) : open?.kind === 'partition' ? (
            <PartitionForm
              id={open.id}
              current={current}
              w={w}
              live={more ? { locale: o.locale } : null}
              onEdit={edit}
              onClose={() => setOpen(null)}
            />
          ) : open?.kind === 'steps' ? (
            <HomeAlarmStepsPart
              place={place}
              access={access}
              setup={saved}
              people={names}
              onFix={(part) => {
                if (!part) return setOpen(null);
                const to: Open | null =
                  part.kind === 'person'
                    ? { kind: 'rights', person: part.id }
                    : part.kind === 'zone'
                      ? { kind: 'zoneEdit', id: part.id }
                      : part.kind === 'siren'
                        ? { kind: 'sirenEdit', id: part.id }
                        : part.kind === 'sounder'
                          ? { kind: 'sounderEdit', id: part.id }
                          : part.kind === 'partition'
                            ? { kind: 'partition', id: part.id }
                            : null;
                if (to) openForm(to);
                else setOpen(null);
              }}
              onClose={() => setOpen(null)}
              o={o}
            />
          ) : open?.kind === 'doors' && current ? (
            <DoorsForm place={place} current={current} onEdit={edit} onClose={() => setOpen(null)} o={o} />
          ) : open?.kind === 'shared' && current ? (
            <SharedForm place={place} current={current} onEdit={edit} onClose={() => setOpen(null)} o={o} />
          ) : open?.kind === 'duress' && current ? (
            <DuressForm people={list} current={current} onEdit={edit} onClose={() => setOpen(null)} o={o} />
          ) : open?.kind === 'sounderEdit' && current ? (
            <SounderForm id={open.id} current={current} onEdit={edit} onClose={() => setOpen(null)} o={o} />
          ) : (open?.kind === 'zone' || open?.kind === 'siren' || open?.kind === 'sounder') && current ? (
            <PickForm
              kind={open.kind}
              more={more}
              place={place}
              current={current}
              w={w}
              o={o}
              onEdit={edit}
              onClose={() => setOpen(null)}
            />
          ) : open?.kind === 'zoneEdit' && current ? (
            <ZoneForm
              id={open.id}
              more={more}
              place={place}
              current={current}
              w={w}
              o={o}
              onEdit={edit}
              onClose={() => setOpen(null)}
            />
          ) : open?.kind === 'sirenEdit' && current ? (
            <SirenForm id={open.id} current={current} w={w} onEdit={edit} onClose={() => setOpen(null)} />
          ) : open?.kind === 'access' && current ? (
            <AccessForm
              id={open.id}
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
              code={
                more ? (
                  <PersonCode
                    place={place}
                    person={open.person}
                    name={names.get(open.person) ?? ws.rights.gone}
                    o={o}
                  />
                ) : null
              }
              current={current}
              w={w}
              onEdit={edit}
              onClose={() => setOpen(null)}
            />
          ) : !view || !current ? (
            <View ref={spot.box('none')} style={[{ padding: 16, gap: 10 }, line]} testID="alarm-setup-none">
              <Landing at={spot.title('none')} label={ws.none}>
                <Text size={13.5} lh={1.45} color={theme.colors.ink2}>
                  {ws.none}
                </Text>
              </Landing>
              <View style={{ flexDirection: 'row' }}>
                <Button
                  label={ws.start}
                  disabled={busy}
                  onPress={() => openForm({ kind: 'partition', id: null })}
                />
              </View>
            </View>
          ) : (
            <SetupParts
              view={view}
              current={current}
              w={w}
              busy={busy}
              spot={spot}
              fit={(id) => {
                const z = zones.find((x) => x.id === id);
                return z ? homeAlarmFitText(z, o) : null;
              }}
              more={
                more ? (
                  <MoreParts
                    current={current}
                    people={names}
                    busy={busy}
                    onOpen={openForm}
                    onEdit={edit}
                    o={o}
                  />
                ) : null
              }
              onOpen={openForm}
              onEdit={edit}
            />
          )}
          {changed && !held && !open ? (
            <View ref={spot.box('draft')} style={[{ padding: 16, gap: 8 }, line]} testID="alarm-setup-draft">
              <Landing at={spot.title('draft')} label={ws.draft}>
                <Note warn>{ws.draft}</Note>
              </Landing>
              {live ? (
                <Note warn testID="alarm-setup-goes-off">
                  {wl.changed}
                </Note>
              ) : null}
              {gaps.length ? (
                <View style={{ gap: 4 }} testID="alarm-setup-gaps">
                  <Legend>{ws.toAdd}</Legend>
                  {gaps.map((p) => (
                    <Text key={p.key} size={13} lh={1.4} color={theme.colors.ink2}>
                      {p.text}
                    </Text>
                  ))}
                </View>
              ) : null}
              {wrong.length ? (
                <View style={{ gap: 4 }} testID="alarm-setup-problems">
                  <Legend>{ws.fix}</Legend>
                  {wrong.map((p) => (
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
                  disabled={busy || problems.some((p) => p.blocks)}
                  onPress={() => {
                    spot.from(['draft', 'top']);
                    void change.preview(setup.revision, draft);
                  }}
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
            <View ref={spot.box('undo')} style={[{ padding: 16, gap: 6 }, line]} testID="alarm-setup-undo">
              <View style={{ flexDirection: 'row' }}>
                <Button
                  label={ws.undo}
                  variant="secondary"
                  disabled={busy}
                  onPress={() => {
                    spot.from(['undo', 'top']);
                    void change.preview(setup.revision, null);
                  }}
                />
              </View>
              <Landing at={spot.title('undo')} label={ws.undoLine[setup.undo.to]}>
                <Text size={13} lh={1.4} color={theme.colors.mut}>
                  {ws.undoLine[setup.undo.to]}
                </Text>
              </Landing>
            </View>
          ) : null}
        </FormPlaceProvider>
      )}
    </Card>
  );
}

function SetupParts({
  view,
  current,
  w,
  busy,
  spot,
  fit,
  more,
  onOpen,
  onEdit,
}: {
  /** From 2.59: how far Home trusts a saved sensor. */
  fit: (zone: string) => string | null;
  /** From 2.59: the parts after the sirens. */
  more: ReactNode;
  view: ReturnType<typeof homeAlarmSetupView>;
  current: HomeAlarmDraft;
  w: HomeAlarmWords;
  busy: boolean;
  /** Where a form opened from a part comes back to. */
  spot: AlarmFormPlace;
  onOpen: (open: Open) => void;
  onEdit: (draft: HomeAlarmDraft) => void;
}) {
  const theme = useTheme();
  const ws = w.setup;
  const of = (action: string, name: string) => fillWords(ws.of, { action, name });
  const line = { borderTopWidth: 1, borderTopColor: theme.colors.line } as const;
  const part = (key: string, name: string, detail: string, children?: ReactNode) => (
    <View key={key} ref={spot.box(key)} style={{ gap: 4, paddingTop: 8 }} testID={`alarm-setup-${key}`}>
      <Landing at={spot.title(key)} label={name}>
        <Text size={14.5} weight={600}>
          {name}
        </Text>
      </Landing>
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
      <View
        ref={spot.box('partitions')}
        style={[{ padding: 16, gap: 6 }, line]}
        testID="alarm-setup-section-partitions"
      >
        <Legend at={spot.title('partitions')}>{ws.partitions}</Legend>
        {view.partitions.map((p) =>
          part(
            `partition-${p.id}`,
            p.name,
            p.detail,
            <>
              {[...p.delays, ...p.settings].map((t) => (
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
      <View
        ref={spot.box('zones')}
        style={[{ padding: 16, gap: 6 }, line]}
        testID="alarm-setup-section-zones"
      >
        <Legend at={spot.title('zones')}>{ws.zones}</Legend>
        {view.zones.map((z) => {
          const zone = current.zones.find((x) => x.id === z.id);
          return part(
            `zone-${z.id}`,
            z.name,
            [z.detail, fit(z.id)].filter(Boolean).join(' · '),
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
                <>
                  <Button
                    label={ws.change}
                    accessibilityLabel={of(ws.change, z.name)}
                    variant="secondary"
                    onPress={() => onOpen({ kind: 'zoneEdit', id: z.id })}
                  />
                  <Button
                    label={ws.remove}
                    accessibilityLabel={of(ws.remove, z.name)}
                    variant="secondary"
                    onPress={() => onEdit(homeAlarmRemove(current, 'zone', z.id))}
                  />
                </>,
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
      <View
        ref={spot.box('sirens')}
        style={[{ padding: 16, gap: 6 }, line]}
        testID="alarm-setup-section-sirens"
      >
        <Legend at={spot.title('sirens')}>{ws.sirens}</Legend>
        {view.sirens.map((r) =>
          part(
            `siren-${r.id}`,
            r.name,
            r.detail,
            buttons(
              <Button
                label={ws.change}
                accessibilityLabel={of(ws.change, r.name)}
                variant="secondary"
                onPress={() => onOpen({ kind: 'sirenEdit', id: r.id })}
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
      {more ? (
        <View
          ref={spot.box('more')}
          style={[{ padding: 16, gap: 6 }, line]}
          testID="alarm-setup-section-more"
        >
          {more}
        </View>
      ) : null}
      {/* From 2.59 a door is the home's own: the alarm's list only shows while an old setup still has one. */}
      {more && !view.access.length ? null : (
        <View
          ref={spot.box('access')}
          style={[{ padding: 16, gap: 6 }, line]}
          testID="alarm-setup-section-access"
        >
          <Legend at={spot.title('access')}>{ws.access}</Legend>
          {view.access.map((d) =>
            part(
              `access-${d.id}`,
              d.name,
              d.detail,
              buttons(
                <>
                  <Button
                    label={ws.change}
                    accessibilityLabel={of(ws.change, d.name)}
                    variant="secondary"
                    onPress={() => onOpen({ kind: 'access', id: d.id })}
                  />
                  <Button
                    label={ws.remove}
                    accessibilityLabel={of(ws.remove, d.name)}
                    variant="secondary"
                    onPress={() => onEdit(homeAlarmRemove(current, 'access', d.id))}
                  />
                </>,
              ),
            ),
          )}
          {!more && view.access.length < HOME_ALARM_BOUNDS.accessMax ? (
            <Button
              label={ws.add.access}
              variant="quiet"
              disabled={busy}
              onPress={() => onOpen({ kind: 'access', id: null })}
            />
          ) : null}
        </View>
      )}
      <View
        ref={spot.box('people')}
        style={[{ padding: 16, gap: 6 }, line]}
        testID="alarm-setup-section-people"
      >
        <Legend at={spot.title('people')}>{ws.people}</Legend>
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

function PartitionForm({
  id,
  current,
  w,
  live,
  onEdit,
  onClose,
}: {
  id: string | null;
  current: HomeAlarmDraft | null;
  w: HomeAlarmWords;
  /** From 2.59: the proof, panic and automations. */
  live: { locale: string } | null;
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
              <WholeField
                key={k}
                label={ws[k]}
                value={d[k]}
                problem={fillWords(ws.problems.delay, { name: ws[k] })}
                onValue={(n) =>
                  n !== null && onEdit(homeAlarmPartitionSet(draft, p.id, { mode: m, delay: k, seconds: n }))
                }
              />
            ))}
          </View>
        );
      })}
      <WholeField
        label={ws.maxBypass}
        value={p.maxBypass}
        problem={fillWords(ws.problems.delay, { name: ws.maxBypass })}
        onValue={(n) => n !== null && onEdit(homeAlarmPartitionSet(draft, p.id, { maxBypass: n }))}
      />
      <Tick
        label={ws.remoteDisarm}
        checked={p.remoteDisarm}
        onChange={(on) => onEdit(homeAlarmPartitionSet(draft, p.id, { remoteDisarm: on }))}
      />
      {live ? <PartitionLive id={p.id} current={draft} onEdit={onEdit} locale={live.locale} /> : null}
      <PartitionMore id={p.id} current={draft} w={w} guardsOn={live !== null} onEdit={onEdit} />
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
  more,
  place,
  current,
  w,
  o,
  onEdit,
  onClose,
}: {
  kind: 'zone' | 'siren' | 'sounder';
  /** From 2.59: the sensors as Home judged them. */
  more: boolean;
  place: HomeAlarmPlace;
  current: HomeAlarmDraft;
  w: HomeAlarmWords;
  o: O;
  onEdit: (draft: HomeAlarmDraft) => void;
  onClose: () => void;
}) {
  const theme = useTheme();
  const ws = w.setup;
  const wl = homeAlarmLiveWords(o.locale).setup;
  const list = useHomeAlarmPick(place.app, kind === 'zone' ? 'zone' : 'siren', more, current, o);
  const { choices } = list;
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
        : kind === 'siren'
          ? homeAlarmAddSiren(current, { name, value })
          : homeAlarmAddSounder(current, { name, value }),
    );
    onClose();
  };
  return (
    <FormFrame
      title={kind === 'zone' ? ws.pick.zoneTitle : kind === 'siren' ? ws.pick.sirenTitle : wl.sounderAdd}
      testID={`alarm-setup-pick-${kind}`}
    >
      <Text size={13} lh={1.4} color={theme.colors.mut}>
        {kind === 'zone'
          ? more
            ? wl.pickLead
            : ws.pick.lead
          : kind === 'siren'
            ? ws.pick.sirenLead
            : wl.sounderLead}
      </Text>
      <Legend>{kind === 'zone' ? ws.zones : kind === 'siren' ? ws.sirens : wl.sounders}</Legend>
      {list.problem ? (
        <ErrorLine text={list.problem} />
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
              {c.sensor ? (
                <Text size={12.5} lh={1.4} color={theme.colors.mut}>
                  {homeAlarmFitText({ fit: c.sensor.fit ?? undefined, fitWhy: c.sensor.why }, o)}
                </Text>
              ) : null}
            </View>
          ))}
        </View>
      )}
      {list.hasMore ? (
        <Button label={ws.pick.more} variant="quiet" disabled={list.readingMore} onPress={list.readMore} />
      ) : null}
      {list.never.length ? (
        <View testID="alarm-setup-never" style={{ gap: 8 }}>
          <Legend>{wl.nevers}</Legend>
          {list.never.map((n) => (
            <View key={n.valueId}>
              <Text size={15} weight={600}>
                {n.label}
              </Text>
              <Text size={12.5} lh={1.4} color={theme.colors.mut}>
                {n.why}
              </Text>
            </View>
          ))}
        </View>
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
  code,
  onEdit,
  onClose,
}: {
  person: string;
  name: string;
  /** From 2.59: whether they have a code, and taking it away. */
  code: ReactNode;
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
      {code}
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
  note,
  saved,
  names,
  sending,
  w,
  o,
  onSave,
  onClose,
}: {
  held: Extract<HomeAlarmSetupChange, { status: 'preview' }>;
  /** What saving over a live alarm does first. */
  note: string | null;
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
      {note ? (
        <Note warn testID="alarm-review-goes-off">
          {note}
        </Note>
      ) : null}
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
