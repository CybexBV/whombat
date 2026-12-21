import type { PlacePreferences, PresencePlacesOutput } from '@whombat/client/home-box-app';
import type { DashPeople } from '@whombat/client/home-box-app/react';
import { Image } from 'expo-image';
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { AppState, Linking, Switch, View } from 'react-native';

import type { HomeBoxHere } from '../../../homeBoxApp/here';

import { Text } from '../../../theme/Text';
import { useTheme } from '../../../theme/theme';
import { FormMessage } from '../../../ui/formField';
import { Camera, Folder, ImageIcon, MapPin, Smartphone } from '../../../ui/icons';
import { Button } from '../../../ui/primitives';
import { Segmented } from '../../../ui/Segmented';
import { switchColors } from '../../../ui/switchColors';
import { PeopleLiveRow } from './PeopleLive';
import type { MobileWords } from './PeoplePortrait';
import { PortraitFrame } from './PortraitFrame';
import type { PortraitDraft, PortraitSource } from './peoplePhoto';
import { centred } from './portraitCrop';
import type { DashCtx } from './sections';

const HomeAppSensorsPart = lazy(async () => ({
  default: (await import('../../../homeBoxApp/AppSensorsPart')).HomeAppSensorsPart,
}));
type Props = {
  data: DashPeople;
  here: HomeBoxHere;
  places: PresencePlacesOutput;
  m: MobileWords;
  w: DashCtx['w']['people'];
  enabled: boolean;

  live: (() => void) | undefined;
  edit: () => void;
  portrait: () => void;
};
export function Sharing({ data, here, places, m, w, enabled, live, edit, portrait }: Props) {
  const theme = useTheme();
  const { colors } = theme;
  const [battery, setBattery] = useState(false);
  const { settings } = places;
  const busy = data.pending;
  const update = (patch: Partial<PlacePreferences>) => {
    if (!busy && AppState.currentState === 'active')
      void data.changePlaces?.({ action: 'settings', settings: { ...settings, ...patch } });
  };
  const toggle = (key: 'history' | 'device', title: string, detail: string) => (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 52 }}>
      <View style={{ flex: 1, gap: 3 }}>
        <Text weight={600}>{title}</Text>
        <Text size={13.5} color={colors.mut} lh={1.4}>
          {detail}
        </Text>
      </View>
      <Switch
        style={{ minHeight: 44 }}
        accessibilityLabel={title}
        accessibilityRole="switch"
        disabled={busy || !data.sharing || !settings.sharing}
        value={settings[key]}
        onValueChange={(value) => update({ [key]: value })}
        {...switchColors(theme, settings[key])}
      />
    </View>
  );
  return (
    <>
      <Text size={22} weight={600} accessibilityRole="header">
        {m.settings}
      </Text>
      <View style={{ gap: 7 }}>
        <Text weight={600}>{m.mode}</Text>
        <Text size={14} color={colors.ink2} lh={1.45}>
          {data.sharing ? m.modeHint : w.presenceNote}
        </Text>
        {data.sharing ? (
          <Segmented
            label={m.mode}
            lines={2}
            disabled={busy}
            options={[
              { value: 'places', label: m.places },
              { value: 'presence', label: m.presence },
              { value: 'off', label: m.off },
            ]}
            value={settings.sharing ? 'places' : 'presence'}
            onChange={(value) => {
              if (busy || AppState.currentState !== 'active') return;
              if (value === 'off') void data.setSharing(false);
              else if ((value === 'places') !== settings.sharing)
                update({ sharing: value === 'places', history: false, device: false });
            }}
          />
        ) : (
          <Button
            label={w.sharePresence}
            disabled={busy}
            onPress={() => {
              if (AppState.currentState === 'active') void data.setSharing(true);
            }}
          />
        )}
        <Text size={13} color={colors.mut} lh={1.4}>
          {m.offHint}
        </Text>
      </View>

      {live ? <PeopleLiveRow w={w} data={data} enabled={enabled} open={live} /> : null}
      {toggle('history', m.history, m.historyHint)}
      {toggle('device', m.device, m.deviceHint)}
      <FormMessage text={data.failure ? w.failed : null} />
      <Button label={m.battery} icon={Smartphone} variant="secondary" onPress={() => setBattery(!battery)} />
      {battery ? (
        <Suspense fallback={<Text>{w.loading}</Text>}>
          <HomeAppSensorsPart here={here} />
        </Suspense>
      ) : null}
      <Button label={m.places} icon={MapPin} variant="secondary" onPress={edit} disabled={busy} />
      {data.setPhoto ? (
        <Button label={m.photo} icon={Camera} variant="secondary" onPress={portrait} disabled={busy} />
      ) : null}
    </>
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
