import type { PlacePreferences, PresencePlacesOutput } from '@whombat/client/home-box-app';
import type { DashPeople } from '@whombat/client/home-box-app/react';
import { Image } from 'expo-image';
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { AppState, Switch, View } from 'react-native';

import type { HomeBoxHere } from '../../../homeBoxApp/here';

import { Text } from '../../../theme/Text';
import { useTheme } from '../../../theme/theme';
import { FormMessage } from '../../../ui/formField';
import { Camera, MapPin, Smartphone } from '../../../ui/icons';
import { Button } from '../../../ui/primitives';
import { Segmented } from '../../../ui/Segmented';
import { switchColors } from '../../../ui/switchColors';
import { PeopleLiveRow } from './PeopleLive';
import type { MobileWords } from './PeoplePortrait';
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

export function usePortraitDraft() {
  const [draft, setDraft] = useState<string | null>(null);
  const [photoError, setPhotoError] = useState(false);
  const picking = useRef(false);
  const clearPhoto = useCallback(() => {
    picking.current = false;
    setDraft(null);
    setPhotoError(false);
  }, []);
  const choose = async () => {
    if (picking.current || AppState.currentState !== 'active') return;
    picking.current = true;
    setPhotoError(false);
    try {
      const { pickPortrait } = await import('./peoplePhoto');
      if (!picking.current) return;
      const jpeg = await pickPortrait();
      if (picking.current && jpeg) setDraft(jpeg);
    } catch {
      if (picking.current) setPhotoError(true);
    } finally {
      picking.current = false;
    }
  };

  useEffect(
    () => () => {
      picking.current = false;
    },
    [],
  );
  return { draft, photoError, clearPhoto, choose };
}

export function PortraitPicker({
  data,
  current,
  m,
  w,
  draft,
  choose,
  failed,
  back,
}: {
  data: Pick<DashPeople, 'pending' | 'setPhoto'> & { failure: DashPeople['failure'] | boolean };
  current: string | undefined;
  m: MobileWords;
  w: DashCtx['w']['people'];
  draft: string | null;
  failed: boolean;
  choose: () => void;
  back: () => void;
}) {
  const { colors } = useTheme();
  const photo = draft ? `data:image/jpeg;base64,${draft}` : current;
  const save = async (jpeg: string | null) => {
    if (AppState.currentState === 'active' && (await data.setPhoto?.(jpeg))) back();
  };
  return (
    <>
      <Text size={22} weight={600} accessibilityRole="header">
        {m.photo}
      </Text>
      <Text size={14} color={colors.ink2}>
        {m.photoHint}
      </Text>
      {photo ? (
        <Image
          source={{ uri: photo }}
          style={{ width: 176, height: 220, borderRadius: 15, alignSelf: 'center' }}
          cachePolicy="none"
          contentFit="cover"
        />
      ) : null}
      <Button label={m.choose} icon={Camera} variant="secondary" onPress={choose} disabled={data.pending} />
      <FormMessage text={failed ? m.photoError : data.failure ? w.failed : null} />
      {draft ? <Button label={m.upload} onPress={() => void save(draft)} disabled={data.pending} /> : null}
      {current ? (
        <Button variant="secondary" label={m.clear} onPress={() => void save(null)} disabled={data.pending} />
      ) : null}
      <Button variant="secondary" label={m.back} onPress={back} disabled={data.pending} />
    </>
  );
}
