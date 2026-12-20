/** Edit one LAN source using Home's shared form and validation. Other families stay as Home last read them. */
import {
  type HomeShellyDraft,
  type HomeSourceMaker,
  type HomeSources,
  type HomeSourcesDraft,
  homeBoxErrorText,
  homeSetupWords,
  homeShellyDraft,
  homeSourceFloor,
  homeSourcesCheck,
  homeSourcesDraft,
  homeSourcesView,
  type Maker,
} from '@whombat/client/home-box';
import { useHomeSources, useHomeSourcesSave } from '@whombat/client/home-box/react';
import { connectorDirectoryWords, fillWords } from '@whombat/client/home-box-app';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, View } from 'react-native';
import { showToast } from '../data/toast';
import { useI18n, useMobileT } from '../i18n';
import { HomeBrandMark } from '../screens/homeBox/HomeBrandMark';
import { HomeCard, HomeHeading } from '../screens/homeBox/parts';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { FormField, FormMessage } from '../ui/formField';
import { ChevronRight } from '../ui/icons';
import { Button } from '../ui/primitives';
import { Touchable } from '../ui/Touchable';
import { Pill, Tick } from './HomeChoices';
import type { HomeBoxHere } from './here';
import { Hint } from './parts';

interface Props {
  here: HomeBoxHere;
  maker: Maker | null;
  close: () => void;
  knx: (() => void) | null;
}

export function HomeConnectorSources({ here, maker, close, knx }: Props) {
  const { rawLocale: locale } = useI18n();
  const { t } = useMobileT();
  const { colors } = useTheme();
  const [picked, setPicked] = useState(maker);
  const sources = useHomeSources(here.api);
  const w = connectorDirectoryWords(locale);
  if (!sources.data)
    return sources.isError ? (
      <>
        <FormMessage text={homeBoxErrorText(sources.error, { locale })} />
        <Button label={w.refresh} onPress={() => void sources.refetch()} />
      </>
    ) : (
      <ActivityIndicator color={colors.mut} accessibilityLabel={w.access.loading} />
    );
  const view = homeSourcesView(sources.data, { locale });
  const selected = view.rows.find((r) => r.maker === picked);
  if (selected && !(selected.maker === 'knx' && knx))
    return (
      <Editor
        here={here}
        sources={sources.data}
        reload={() => sources.refetch({ throwOnError: true }).then((result) => result.data)}
        maker={selected.maker}
        close={close}
        cancel={maker ? close : () => setPicked(null)}
      />
    );
  return (
    <>
      <HomeHeading title={t('homeSettings.sourceChoose')} />
      <HomeCard>
        {view.rows.map((r, i) => {
          const detail = [r.stateText, r.address, r.pace, r.devices].filter(Boolean).join(' · ');
          return (
            <Touchable
              key={r.maker}
              accessibilityRole="button"
              accessibilityLabel={r.name}
              accessibilityHint={detail}
              feedback="wash"
              onPress={() => (r.maker === 'knx' && knx ? knx() : setPicked(r.maker))}
              style={{
                minHeight: 64,
                padding: 16,
                flexDirection: 'row',
                alignItems: 'center',
                gap: 12,
                borderTopWidth: i ? 1 : 0,
                borderTopColor: colors.line,
              }}
            >
              <HomeBrandMark tile brand={r.brand} maker={r.maker} />
              <View style={{ flex: 1, gap: 3 }}>
                <Text size={15.5} weight={600}>
                  {r.name}
                </Text>
                <Hint>{detail}</Hint>
              </View>
              <ChevronRight size={17} color={colors.mut} />
            </Touchable>
          );
        })}
      </HomeCard>
    </>
  );
}

function Editor({
  here,
  sources,
  reload,
  maker,
  close,
  cancel,
}: {
  here: HomeBoxHere;
  sources: HomeSources;
  reload: () => Promise<HomeSources | undefined>;
  maker: HomeSourceMaker;
  close: () => void;
  cancel: () => void;
}) {
  const { rawLocale: locale } = useI18n();
  const { t } = useMobileT();
  const w = homeSetupWords(locale).sources;
  const [original] = useState(sources.settings);
  const [draft, setDraft] = useState(() => homeSourcesDraft(original));
  const [tried, setTried] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const saving = useRef(false);
  const active = useRef(false);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  const save = useHomeSourcesSave(here.api);
  const { settings, problems } = homeSourcesCheck(draft, { locale });
  const error = (field: string) => (tried ? problems[`${maker}.${field}`] : null);
  const session = here.connection.session();
  const submit = async () => {
    setTried(true);
    if (!settings || !session || saving.current) return;
    saving.current = true;
    setBusy(true);
    setProblem(null);
    try {
      // sources.set accepts the whole document. Never replace another edit with an old or partial draft.
      const current = await reload();
      if (!active.current || here.connection.session() !== session || here.connection.state() !== here.state)
        return;
      if (!current || JSON.stringify(current.settings[maker]) !== JSON.stringify(original[maker])) {
        setProblem(t('homeSettings.sourceChanged'));
        return;
      }
      await save.mutateAsync({ ...current.settings, [maker]: settings[maker] });
      if (active.current) {
        showToast(w.saved);
        close();
      }
    } catch (reason) {
      if (active.current) setProblem(homeBoxErrorText(reason, { locale }));
    } finally {
      saving.current = false;
      if (active.current) setBusy(false);
    }
  };
  return (
    <>
      <HomeHeading title={w.makers[maker]} />
      <Hint>{t('homeSettings.sourceLead')}</Hint>
      <View style={{ gap: 12 }} pointerEvents={busy ? 'none' : 'auto'}>
        <Tick
          label={w.read}
          checked={draft[maker].on}
          disabled={busy}
          onChange={(on) => setDraft({ ...draft, [maker]: { ...draft[maker], on } })}
        />
        {maker === 'knx' ? (
          <FormField
            label={w.interface}
            value={draft.knx.interface}
            mono
            autoCapitalize="none"
            autoCorrect={false}
            error={error('interface')}
            onChangeText={(value) => setDraft({ ...draft, knx: { ...draft.knx, interface: value } })}
          />
        ) : maker === 'shelly' ? (
          <Shellys
            devices={draft.shelly.devices}
            change={(devices) => setDraft({ ...draft, shelly: { ...draft.shelly, devices } })}
            error={error}
            pushPort={homeSourcesView(sources, { locale }).pushPort}
          />
        ) : (
          <>
            <FormField
              label={w.address}
              mono
              autoCapitalize="none"
              autoCorrect={false}
              value={draft[maker].address}
              error={error('address')}
              onChangeText={(address) => setDraft({ ...draft, [maker]: { ...draft[maker], address } })}
            />
            <FormField
              label={w.everySeconds}
              keyboardType="number-pad"
              value={draft[maker].every}
              hint={homeSourceFloor(maker, { locale })}
              error={error('every')}
              onChangeText={(every) => setDraft({ ...draft, [maker]: { ...draft[maker], every } })}
            />
          </>
        )}
      </View>
      <FormMessage text={problem ?? (tried ? (problems.form ?? problems.shelly) : null)} />
      <Button wrap label={busy ? w.saving : w.save} disabled={busy} onPress={() => void submit()} />
      <Button wrap variant="secondary" label={w.cancel} disabled={busy} onPress={cancel} />
    </>
  );
}

function Shellys({
  devices,
  change,
  pushPort,
  error,
}: {
  devices: HomeSourcesDraft['shelly']['devices'];
  change: (devices: HomeShellyDraft[]) => void;
  pushPort: string;
  error: (field: string) => string | null | undefined;
}) {
  const { rawLocale: locale } = useI18n();
  const w = homeSetupWords(locale).sources;
  const next = useRef(0);
  return (
    <>
      <Hint>{pushPort}</Hint>
      {devices.map((row, i) => {
        const edit = (patch: Partial<HomeShellyDraft>) =>
          change(devices.map((d) => (d === row ? { ...d, ...patch } : d)));
        return (
          <HomeCard key={row.key}>
            <View style={{ padding: 16, gap: 12 }}>
              <FormField
                label={w.shellyName}
                value={row.name}
                onChangeText={(name) => edit({ name })}
                maxLength={80}
              />
              <FormField
                label={w.address}
                mono
                autoCapitalize="none"
                autoCorrect={false}
                value={row.address}
                error={error(`${i}.address`)}
                onChangeText={(address) => edit({ address })}
              />
              <Hint>{w.shellyGeneration}</Hint>
              <View
                accessibilityRole="radiogroup"
                accessibilityLabel={w.shellyGeneration}
                style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}
              >
                {([1, 2, 3, 4] as const).map((generation) => (
                  <Pill
                    key={generation}
                    label={fillWords(w.shellyGenerationValue, { generation: String(generation) })}
                    role="radio"
                    chosen={generation === row.generation}
                    onPress={() => edit({ generation })}
                  />
                ))}
              </View>
              <Tick label={w.shellySleeps} checked={row.sleeps} onChange={(sleeps) => edit({ sleeps })} />
              <Button
                wrap
                variant="secondary"
                label={w.removeShelly}
                accessibilityLabel={[w.removeShelly, row.name, row.address].filter(Boolean).join(', ')}
                onPress={() => change(devices.filter((d) => d !== row))}
              />
            </View>
          </HomeCard>
        );
      })}
      <Button
        wrap
        variant="secondary"
        label={w.addShelly}
        onPress={() => change([...devices, homeShellyDraft(`new-${++next.current}`)])}
      />
    </>
  );
}
