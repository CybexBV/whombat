import {
  fillWords,
  type PlaceIcon,
  type PresencePlacesOutput,
  type SavedPlace,
  searchPlaceAddress,
} from '@whombat/client/home-box-app';
import type { DashPeople } from '@whombat/client/home-box-app/react';
import { useEffect, useRef, useState } from 'react';
import { Alert, AppState, View } from 'react-native';
import { Text } from '../../../theme/Text';
import { useTheme } from '../../../theme/theme';
import { FormField, FormMessage } from '../../../ui/formField';
import { ArrowLeft, ChevronRight, MapPin, Plus, Search, Trash } from '../../../ui/icons';
import { Button } from '../../../ui/primitives';
import { Touchable } from '../../../ui/Touchable';
import { PeopleMap } from './PeopleMap';
import { type MobileWords, placeIcons } from './PeoplePortrait';
import { usePin } from './PeopleSheet';
import { DashSlider } from './parts';
import type { DashCtx } from './sections';

type PlacePoint = Pick<SavedPlace, 'latitude' | 'longitude'>;
type Props = {
  title: string;
  data: DashPeople;
  places: PresencePlacesOutput | null;
  m: MobileWords;
  w: DashCtx['w']['people'];
  box: string;
  back: () => void;
  real: boolean;
};
export function PlacesList(props: Props) {
  const { title, data, places, m, w, back } = props;
  const { colors } = useTheme();
  const [draft, setDraft] = useState<{ place: SavedPlace | null; revision: number } | null>(null);
  if (draft) return <EditPlace {...props} {...draft} back={() => setDraft(null)} />;
  if (!places) return null;
  return (
    <>
      <Text size={22} weight={600} accessibilityRole="header">
        {title}
      </Text>
      <Text size={14} color={colors.ink2}>
        {m.shared}
      </Text>
      {!places.places.some((p) => p.id === 'home') ? (
        <Text size={14} color={colors.mut}>
          {m.homeHint}
        </Text>
      ) : null}
      <View>
        {places.places.map((place) => {
          const Icon = placeIcons[place.icon];
          const label = place.id === 'home' ? w.home : place.name;
          return (
            <Touchable
              key={place.id}
              disabled={!places.canEdit || data.pending}
              accessibilityLabel={label}
              feedback="wash"
              onPress={() => setDraft({ place, revision: places.revision })}
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                gap: 12,
                paddingVertical: 12,
                borderTopWidth: 1,
                borderTopColor: colors.line,
              }}
            >
              <View style={{ backgroundColor: colors.sf2, borderRadius: 11, padding: 10 }}>
                <Icon size={18} color={colors.ink2} />
              </View>
              <View style={{ flex: 1, gap: 3 }}>
                <Text weight={600}>{label}</Text>
                <Text size={13} color={colors.mut}>
                  {m.radius} · {place.radiusM} m
                </Text>
              </View>
              {places.canEdit ? <ChevronRight size={16} color={colors.mut} /> : null}
            </Touchable>
          );
        })}
      </View>
      {places.canEdit && places.places.length < 32 ? (
        <Button
          label={m.add}
          icon={Plus}
          onPress={() => setDraft({ place: null, revision: places.revision })}
        />
      ) : null}
      <Button label={m.done} variant="secondary" onPress={back} />
    </>
  );
}

function EditPlace({
  places,
  data,
  place,
  revision,
  box,
  m,
  w,
  back,
  real,
}: Props & { place: SavedPlace | null; revision: number }) {
  const { colors } = useTheme();
  const home = place?.id === 'home';
  const [name, setName] = useState(home ? w.home : (place?.name ?? ''));
  const [icon, setIcon] = useState<PlaceIcon>(place?.icon ?? 'pin');
  const [radiusM, setRadius] = useState(place?.radiusM ?? 150);
  const [point, setPoint] = useState<PlacePoint | null>(place ?? null);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<Awaited<ReturnType<typeof searchPlaceAddress>>>([]);
  const [error, setError] = useState<string | null>(null);
  const [searching, setSearching] = useState(false);
  const [attempted, setAttempted] = useState(false);
  const pin = usePin(!!places, real && !home);
  const current = useRef(true);
  useEffect(() => {
    current.current = true;
    return () => {
      current.current = false;
    };
  }, []);
  useEffect(() => {
    if (pin.point) {
      setPoint(pin.point);
      setQuery('');
      pin.remove();
      setResults([]);
      setError(null);
    }
  }, [pin]);
  if (!places) return null;
  // A new place can be pinned near Home without sharing an address or reading the phone.
  // The initial map centre isn't a selection and cannot be saved.
  const centre = point ?? places.places.find((p) => p.id === 'home');
  const busy = data.pending || searching || pin.waiting;
  const save = async (remove = false) => {
    if (!places.canEdit || busy || !point || AppState.currentState !== 'active' || !current.current) return;
    setAttempted(true);
    const saved = await data.changePlaces?.(
      remove && place
        ? { action: 'delete', id: place.id, revision }
        : {
            action: 'save',
            revision,
            place: {
              ...(place && { id: place.id }),
              name: home && place ? place.name : name.trim(),
              icon,
              radiusM,
              latitude: point.latitude,
              longitude: point.longitude,
            },
          },
    );
    if (saved) back();
  };
  const search = async () => {
    if (!query.trim() || busy || AppState.currentState !== 'active') return;
    setSearching(true);
    setError(null);
    setResults([]);
    try {
      const matches = await searchPlaceAddress(query.trim());
      if (!matches.length) setError(m.noResults);
      setResults(matches);
    } catch {
      setError(m.failed);
    } finally {
      setSearching(false);
    }
  };
  return (
    <>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
        <Touchable
          accessibilityLabel={m.back}
          disabled={data.pending}
          onPress={back}
          style={{ padding: 11, backgroundColor: colors.sf2, borderRadius: 12 }}
        >
          <ArrowLeft size={22} color={colors.ink} />
        </Touchable>
        <Text size={21} weight={600} style={{ flex: 1 }} accessibilityRole="header">
          {home ? w.home : (place?.name ?? m.add)}
        </Text>
      </View>
      {home ? (
        <Text size={14} color={colors.mut}>
          {m.homeHint}
        </Text>
      ) : (
        <>
          <FormField
            label={m.name}
            value={name}
            onChangeText={setName}
            maxLength={40}
            editable={!data.pending}
          />
          <View style={{ flexDirection: 'row', gap: 5, flexWrap: 'wrap' }} accessibilityLabel={m.icon}>
            {(Object.keys(placeIcons) as PlaceIcon[]).map((id) => {
              const Glyph = placeIcons[id];
              return (
                <Touchable
                  key={id}
                  accessibilityLabel={m.icons[id]}
                  accessibilityState={{ selected: icon === id }}
                  disabled={data.pending}
                  onPress={() => setIcon(id)}
                  style={{
                    padding: 12,
                    borderRadius: 12,
                    backgroundColor: icon === id ? colors.btn : colors.sf2,
                  }}
                >
                  <Glyph size={20} color={icon === id ? colors.btnfg : colors.ink} />
                </Touchable>
              );
            })}
          </View>
          <View style={{ gap: 8 }}>
            <FormField
              label={m.address}
              value={query}
              onChangeText={(text) => {
                setQuery(text);
                setPoint(null);
                setResults([]);
                setError(null);
              }}
              editable={!busy}
              maxLength={180}
              autoCorrect={false}
              autoComplete="off"
              importantForAutofill="no"
            />
            <Text color={colors.mut} size={13}>
              {m.searchHint}
            </Text>
            <Button
              label={m.search}
              variant="secondary"
              icon={Search}
              onPress={() => void search()}
              disabled={busy || !query.trim()}
              busy={searching}
            />
            <FormMessage text={error} />
            {results.map((result, index) => (
              <Touchable
                key={String(index) + result.name}
                accessibilityLabel={result.name}
                onPress={() => {
                  setPoint(result);
                  setResults([]);
                  setQuery(result.name);
                }}
                disabled={busy}
                style={{ padding: 12, minHeight: 44, backgroundColor: colors.sf2, borderRadius: 12 }}
              >
                <Text>{result.name}</Text>
              </Touchable>
            ))}
            {pin.supported && real ? (
              <Button
                variant="secondary"
                label={pin.waiting ? w.locating : m.use}
                wrap
                icon={MapPin}
                onPress={() => void pin.add()}
                disabled={busy}
              />
            ) : null}
            <FormMessage text={pin.failed ? w.failedPin : null} />
          </View>
        </>
      )}
      {centre && data.person ? (
        <View style={{ gap: 4 }}>
          <PeopleMap
            box={box}
            viewer={data.person}
            pin={{
              person: 'place',
              name,
              label: name || m.add,
              point: { latitude: centre.latitude, longitude: centre.longitude, accuracyM: radiusM },
              at: places.now,
              ageMinutes: 0,
            }}
            centre={m.centre}
            radius={radiusM}
            waitingForPin={!point}
            {...(!home &&
              !busy && {
                move: (next: PlacePoint) => {
                  setPoint(next);
                  setResults([]);
                  setQuery('');
                  setError(null);
                },
              })}
            w={w}
          />
          {!home ? (
            <Text size={13} color={colors.mut}>
              {m.move}
            </Text>
          ) : null}
        </View>
      ) : null}
      <View>
        <Text weight={600}>
          {m.radius} · {radiusM} m
        </Text>
        <DashSlider
          min={100}
          max={2000}
          step={25}
          label={m.radius}
          value={radiusM}
          valueText={(value) => `${value} m`}
          onSet={setRadius}
          disabled={busy}
        />
      </View>
      <FormMessage text={attempted && data.failure ? w.failed : null} />
      <Button
        label={m.save}
        onPress={() => void save()}
        disabled={busy || !name.trim() || !point || !places.canEdit || !data.changePlaces}
      />
      {place && !home ? (
        <Button
          label={m.remove}
          icon={Trash}
          variant="secondary"
          disabled={busy || !places.canEdit}
          onPress={() =>
            Alert.alert(fillWords(m.confirm, { name: place.name }), undefined, [
              { text: w.cancel, style: 'cancel' },
              { text: m.remove, style: 'destructive', onPress: () => void save(true) },
            ])
          }
        />
      ) : null}
    </>
  );
}
