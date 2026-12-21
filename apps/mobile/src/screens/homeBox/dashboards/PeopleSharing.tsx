import type { HomeViewOptions } from '@whombat/client/home-box';
import {
  type DashPeopleRow,
  firstName,
  type PeopleCardWords,
  type PlacePreferences,
  type PresencePlacesOutput,
  peopleStatus,
} from '@whombat/client/home-box-app';
import type { DashPeople } from '@whombat/client/home-box-app/react';
import { Image } from 'expo-image';
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { AppState, Linking, Switch, View } from 'react-native';

import type { HomeBoxHere } from '../../../homeBoxApp/here';

import { Text } from '../../../theme/Text';
import { useTheme } from '../../../theme/theme';
import { FormMessage } from '../../../ui/formField';
import { Camera, ChevronRight, EyeOff, Folder, ImageIcon, Smartphone } from '../../../ui/icons';
import { Button } from '../../../ui/primitives';
import { RadioCards } from '../../../ui/radioCards';
import { switchColors } from '../../../ui/switchColors';
import { Touchable } from '../../../ui/Touchable';
import { PersonRow, RowBox } from './PeopleCard';
import { PeopleLiveRow } from './PeopleLive';
import { type MobileWords, SquareFace } from './PeoplePortrait';
import { PortraitFrame } from './PortraitFrame';
import type { PortraitDraft, PortraitSource } from './peoplePhoto';
import { centred } from './portraitCrop';
import type { DashCtx } from './sections';

const HomeAppSensorsPart = lazy(async () => ({
  default: (await import('../../../homeBoxApp/AppSensorsPart')).HomeAppSensorsPart,
}));

type Mode = 'place' | 'home' | 'nothing';
interface Common {
  data: DashPeople;
  m: MobileWords;
  w: DashCtx['w']['people'];
  words: PeopleCardWords;
}

/** What the household sees of you: the preview, the three choices and what goes with them. */
export function Sharing({
  data,
  places,
  placesSpoken,
  me,
  m,
  w,
  words,
  o,
  enabled,
  live,
  edit,
  more,
}: Common & {
  places: PresencePlacesOutput | null;
  /** This Home box can have places, so not having them now means they couldn't be read. */
  placesSpoken: boolean;
  /** You, also when you share nothing. */
  me: Pick<DashPeopleRow, 'person' | 'name' | 'photo'>;
  o: HomeViewOptions;
  enabled: boolean;
  live: (() => void) | undefined;
  edit: () => void;
  more: () => void;
}) {
  const { colors } = useTheme();
  const settings = places?.settings;
  const settled = data.status === 'ready' || data.status === 'empty';
  // Without the places nobody can say which of the two it is.
  const unread = placesSpoken && !places && data.sharing;
  const actual: Mode | null =
    !settled || unread ? null : !data.sharing ? 'nothing' : settings?.sharing ? 'place' : 'home';
  // A choice stays marked while the Home box takes it and answers again.
  const [shown, setShown] = useState<Mode | null>(actual);
  if (actual && !data.pending && shown !== actual) setShown(actual);
  const mode = unread ? null : shown;
  if (!mode && !unread)
    return (
      <>
        <Heading text={words.settings.title} />
        <Text color={colors.ink2}>{w.loading}</Text>
      </>
    );

  const busy = data.pending || !settled;
  const ready = () => !busy && AppState.currentState === 'active';
  const update = (patch: Partial<PlacePreferences>) => {
    if (settings) void data.changePlaces?.({ action: 'settings', settings: { ...settings, ...patch } });
  };
  const choose = (next: Mode) => {
    if (!ready() || next === mode) return;
    setShown(next);
    if (next === 'nothing') void data.setSharing(false);
    else if (!data.sharing) void data.setSharing(true, next === 'place');
    // Almost home is a choice of its own: it never comes along with the place.
    else
      update({
        sharing: next === 'place',
        history: false,
        device: false,
        ...(settings?.arrival !== undefined && { arrival: false }),
      });
  };
  const self = mode === 'nothing' ? undefined : data.rows.find((row) => row.you);
  const status = self && peopleStatus(self, o);
  return (
    <>
      <Heading text={words.settings.title} />
      {self && status ? (
        <View accessible accessibilityLabel={`${self.name}, ${status.line}`}>
          <PersonRow row={self} status={status} words={words} o={o} now={data.now} asOthers />
        </View>
      ) : (
        <RowBox>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
            <SquareFace person={me} size={52} radius={10} dim />
            <View style={{ flex: 1, gap: 3 }}>
              <Text size={17} weight={600} lh={1.2} tracking={-0.02}>
                {firstName(me.name)}
              </Text>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                {mode === 'nothing' ? <EyeOff size={15} color={colors.mut} /> : null}
                <Text size={14} color={colors.mut} style={{ flexShrink: 1 }}>
                  {mode === 'nothing' ? words.settings.hidden : w.loading}
                </Text>
              </View>
            </View>
          </View>
        </RowBox>
      )}
      {unread ? (
        <>
          <Text color={colors.ink2}>{w.unavailable}</Text>
          <Button label={w.retry} variant="secondary" onPress={data.refresh} />
        </>
      ) : null}
      <RadioCards<Mode | 'unread'>
        label={words.settings.title}
        disabled={busy}
        value={mode ?? 'unread'}
        onChange={(next) => {
          if (next !== 'unread') choose(next);
        }}
        options={[
          ...(places
            ? [{ value: 'place' as const, title: words.settings.place, line: words.settings.placeHint }]
            : []),
          ...(unread
            ? []
            : [{ value: 'home' as const, title: words.settings.home, line: words.settings.homeHint }]),
          { value: 'nothing', title: words.settings.nothing, line: words.settings.nothingHint },
        ]}
      />
      <Text size={13} color={colors.mut} lh={1.4}>
        {mode === 'nothing' ? `${w.presenceNote} ${m.offHint}` : m.offHint}
      </Text>
      {settings?.arrival !== undefined ? (
        <SwitchRow
          title={words.settings.almost}
          detail={words.settings.almostHint}
          value={mode === 'place' && settings.arrival}
          disabled={busy || mode !== 'place' || !settings.sharing}
          change={(arrival) => {
            if (ready()) update({ arrival });
          }}
        />
      ) : null}
      <FormMessage text={data.failure ? w.failed : null} />
      <View>
        {live ? <PeopleLiveRow w={w} data={data} enabled={enabled} open={live} /> : null}
        {places ? (
          <>
            <NextRow
              label={words.settings.places}
              value={String(places.places.length)}
              open={edit}
              disabled={busy}
            />
            <NextRow label={words.settings.more} open={more} disabled={busy} />
          </>
        ) : null}
      </View>
    </>
  );
}

/** Your photo, what your phone adds and the visits only you see. */
export function MoreSharing({
  data,
  here,
  places,
  m,
  w,
  words,
  portrait,
  back,
}: Common & {
  here: HomeBoxHere;
  places: PresencePlacesOutput;
  portrait: () => void;
  back: () => void;
}) {
  const [battery, setBattery] = useState(false);
  const { settings } = places;
  const busy = data.pending;
  const toggle = (key: 'history' | 'device', title: string, detail: string) => (
    <SwitchRow
      title={title}
      detail={detail}
      value={settings[key]}
      disabled={busy || !data.sharing || !settings.sharing}
      change={(value) => {
        if (!busy && AppState.currentState === 'active')
          void data.changePlaces?.({ action: 'settings', settings: { ...settings, [key]: value } });
      }}
    />
  );
  return (
    <>
      <Heading text={words.settings.more} />
      {data.setPhoto ? (
        <Button label={m.photo} icon={Camera} variant="secondary" onPress={portrait} disabled={busy} />
      ) : null}
      {toggle('device', m.device, m.deviceHint)}
      {toggle('history', m.history, m.historyHint)}
      <FormMessage text={data.failure ? w.failed : null} />
      <Button label={m.battery} icon={Smartphone} variant="secondary" onPress={() => setBattery(!battery)} />
      {battery ? (
        <Suspense fallback={<Text>{w.loading}</Text>}>
          <HomeAppSensorsPart here={here} />
        </Suspense>
      ) : null}
      <Button variant="quiet" label={m.back} onPress={back} disabled={busy} />
    </>
  );
}

function Heading({ text }: { text: string }) {
  return (
    <Text size={21} weight={600} lh={1.15} tracking={-0.025} accessibilityRole="header">
      {text}
    </Text>
  );
}

function SwitchRow({
  title,
  detail,
  value,
  disabled,
  change,
}: {
  title: string;
  detail: string;
  value: boolean;
  disabled: boolean;
  change: (value: boolean) => void;
}) {
  const theme = useTheme();
  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 12,
        minHeight: 52,
        opacity: disabled ? 0.55 : 1,
      }}
    >
      <View style={{ flex: 1, gap: 3 }}>
        <Text weight={600}>{title}</Text>
        <Text size={13.5} color={theme.colors.mut} lh={1.4}>
          {detail}
        </Text>
      </View>
      <Switch
        style={{ minHeight: 44 }}
        accessibilityLabel={title}
        accessibilityHint={detail}
        accessibilityRole="switch"
        disabled={disabled}
        value={value}
        onValueChange={change}
        {...switchColors(theme, value)}
      />
    </View>
  );
}

function NextRow({
  label,
  value,
  open,
  disabled,
}: {
  label: string;
  value?: string;
  open: () => void;
  disabled: boolean;
}) {
  const { colors } = useTheme();
  return (
    <Touchable
      accessibilityLabel={value ? `${label}, ${value}` : label}
      feedback="wash"
      disabled={disabled}
      onPress={open}
      style={{
        minHeight: 50,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 11,
        paddingVertical: 8,
        borderTopWidth: 1,
        borderTopColor: colors.line,
      }}
    >
      <Text style={{ flex: 1 }}>{label}</Text>
      {value ? (
        <Text size={14} color={colors.mut}>
          {value}
        </Text>
      ) : null}
      <ChevronRight size={17} color={colors.mut} />
    </Touchable>
  );
}

/** Keep the editor above the sheet contents. The system camera can briefly background the app. */
export function usePortraitDraft() {
  const [draft, setDraft] = useState<PortraitDraft | null>(null);
  const [frame, setFrame] = useState(centred);
  const [problem, setProblem] = useState<'camera' | 'photo' | null>(null);
  const [busy, setBusy] = useState(false);
  const task = useRef<symbol | null>(null);
  const file = useRef<PortraitDraft | null>(null);
  const clearPhoto = useCallback(() => {
    task.current = null;
    file.current?.release();
    file.current = null;
    setDraft(null);
    setProblem(null);
    setBusy(false);
    setFrame(centred);
  }, []);
  useEffect(
    () => () => {
      task.current = null;
      file.current?.release();
      file.current = null;
    },
    [],
  );
  const run = async (work: (active: () => boolean) => Promise<void>) => {
    if (task.current || AppState.currentState !== 'active') return;
    const id = Symbol();
    task.current = id;
    setBusy(true);
    setProblem(null);
    const active = () => task.current === id;
    try {
      await work(active);
    } catch {
      if (active()) setProblem('photo');
    } finally {
      if (active()) {
        task.current = null;
        setBusy(false);
      }
    }
  };
  const choose = (source: PortraitSource) =>
    run(async (active) => {
      const { pickPortrait } = await import('./peoplePhoto');
      if (!active()) return;
      const next = await pickPortrait(source, active);
      if (!next) return;
      if (next === 'denied') {
        if (active()) setProblem('camera');
        return;
      }
      if (!active()) {
        next.release();
        return;
      }
      file.current?.release();
      file.current = next;
      setDraft(next);
      setFrame(centred);
    });
  return { draft, frame, setFrame, problem, busy, clearPhoto, choose, run };
}

export function PortraitPicker({
  data,
  current,
  m,
  w,
  editor,
  back,
}: {
  data: Pick<DashPeople, 'pending' | 'setPhoto'> & { failure: DashPeople['failure'] | boolean };
  current: string | undefined;
  m: MobileWords;
  w: DashCtx['w']['people'];
  editor: ReturnType<typeof usePortraitDraft>;
  back: () => void;
}) {
  const { colors } = useTheme();
  const { draft, frame, setFrame, problem, choose, run } = editor;
  const busy = data.pending || editor.busy;
  const save = (remove: boolean) =>
    run(async (active) => {
      if (!remove && !draft) return;
      const jpeg = remove || !draft ? null : await draft.encode(frame);
      if (active() && AppState.currentState === 'active' && (await data.setPhoto?.(jpeg)) && active()) back();
    });
  return (
    <>
      <Text size={22} weight={600} accessibilityRole="header">
        {m.photo}
      </Text>
      <Text size={14} color={colors.ink2}>
        {m.photoHint}
      </Text>
      {draft ? (
        <PortraitFrame draft={draft} frame={frame} change={setFrame} m={m} disabled={busy} />
      ) : current ? (
        <Image
          source={{ uri: current }}
          style={{ width: 160, height: 200, borderRadius: 15, alignSelf: 'center' }}
          cachePolicy="none"
          contentFit="cover"
        />
      ) : null}
      <FormMessage
        text={problem === 'camera' ? m.cameraDenied : problem ? m.photoError : data.failure ? w.failed : null}
      />
      {problem === 'camera' ? (
        <Button label={m.openSettings} variant="secondary" onPress={() => void Linking.openSettings()} />
      ) : null}
      {draft ? (
        <>
          <Button label={m.upload} onPress={() => void save(false)} disabled={busy} />
          <Button label={m.chooseAgain} variant="secondary" onPress={editor.clearPhoto} disabled={busy} />
        </>
      ) : (
        <>
          <Button
            label={m.takePhoto}
            icon={Camera}
            variant="secondary"
            onPress={() => void choose('camera')}
            disabled={busy}
          />
          <Button
            label={m.choose}
            icon={ImageIcon}
            variant="secondary"
            onPress={() => void choose('gallery')}
            disabled={busy}
          />
          <Button
            label={m.files}
            icon={Folder}
            variant="secondary"
            onPress={() => void choose('files')}
            disabled={busy}
          />
          {current ? (
            <Button variant="quiet" label={m.clear} onPress={() => void save(true)} disabled={busy} />
          ) : null}
        </>
      )}
      <Button variant="quiet" label={m.back} onPress={back} disabled={data.pending} />
    </>
  );
}
