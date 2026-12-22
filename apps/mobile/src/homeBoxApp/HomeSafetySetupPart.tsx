/**
 * The safety sensors in a Home box's Settings on the phone, for owners and admins (Home API 2.59): the detectors Home
 * found with one “Add all”, each with its kind, how it is and a test with its own button; who is warned; and whether new
 * detectors are added by themselves. Home watches the ones it recognises before anyone saves this: the page then shows
 * that choice, to keep or to change. Nothing changes until it is saved, and right above Save it says that Home replaces
 * no certified detector.
 */
import {
  fillWords,
  HOME_SAFETY_WHO,
  type HomeSafetyDraft,
  type HomeSafetyRoutine,
  homeAppErrorText,
  homeSafetyActiveChoices,
  homeSafetyAdd,
  homeSafetyAddAll,
  homeSafetyDraftProblems,
  homeSafetyEdit,
  homeSafetyFoundLeft,
  homeSafetyKinds,
  homeSafetyPerson,
  homeSafetyPlace,
  homeSafetyRemove,
  homeSafetyRoutines,
  homeSafetySetupRows,
  homeSafetySilenceChoices,
  homeSafetyTo,
  homeSafetyWho,
  homeSafetyWords,
  type SafetyFound,
} from '@whombat/client/home-box-app';
import {
  type HomeSafetyPlace,
  useHomePeople,
  useHomeSafetyAsk,
  useHomeSafetySetup,
} from '@whombat/client/home-box-app/react';
import { Fragment, useMemo, useState } from 'react';
import { View } from 'react-native';
import { useI18n } from '../i18n';
import { Card, ErrorLine } from '../managed/ui';
import { useAppNavigation } from '../navigation/appNavigation';
import { homeSafetyPlaceOf, SAFETY_ICONS, useHomeSafetyShown } from '../screens/homeBox/HomeSafety';
import { HouseholdRowView } from '../screens/homeBox/householdParts';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { FormField } from '../ui/formField';
import { CircleHelp, TriangleAlert } from '../ui/icons';
import { Button } from '../ui/primitives';
import { FormFrame, Legend, Line, Missing, Note, Radios } from './HomeAlarmSetupPartForms';
import { Pill, Tick } from './HomeChoices';
import { type HomeBoxHere, useHomeBoxScope } from './here';
import { MoveChip } from './moveParts';

type W = ReturnType<typeof homeSafetyWords>;

export function HomeSafetySetupPart({ here }: { here: HomeBoxHere }) {
  const { rawLocale } = useI18n();
  const o = useMemo(() => ({ locale: rawLocale }), [rawLocale]);
  return <SafetySetup key={here.box} place={homeSafetyPlaceOf(here)} o={o} />;
}

export function SafetySetup({ place, o }: { place: HomeSafetyPlace; o: { locale: string } }) {
  const theme = useTheme();
  const w = homeSafetyWords(o.locale);
  const s = useHomeSafetySetup(place, o.locale);
  const { view } = useHomeSafetyShown(place, o);
  const ask = useHomeSafetyAsk(place.app, o.locale);
  const people = useHomePeople(place.app, s.may);
  /** The detector being changed, or the one Home can't name whose kind the person says. */
  const [open, setOpen] = useState<{ value: string } | { found: SafetyFound } | null>(null);
  if (!s.may && !s.setup) return null;
  const { setup, draft } = s;
  const of = (action: string, name: string) => fillWords(w.of, { action, name });
  const problems = draft ? homeSafetyDraftProblems(draft, o.locale) : [];
  const busy = s.state.status === 'saving' || !place.connected;
  const left = setup && draft ? homeSafetyFoundLeft(setup, draft) : [];
  const rows = draft ? homeSafetySetupRows(draft, view, o.locale, setup) : [];
  const line = { borderTopWidth: 1, borderTopColor: theme.colors.line, padding: 16, gap: 10 } as const;
  const editing =
    open && 'value' in open ? (draft?.sensors.find((x) => x.valueId === open.value) ?? null) : null;
  const chosen = draft && 'people' in draft.to ? draft.to.people : null;
  return (
    <Card label={w.title}>
      <View testID="safety-setup" style={{ padding: 16, gap: 10 }}>
        <Text size={13.5} lh={1.45} color={theme.colors.ink2}>
          {w.lead}
        </Text>
        {view?.reach ? (
          <Note warn testID="safety-setup-reach">
            {view.reach}
          </Note>
        ) : null}
        {s.error ? (
          <>
            <ErrorLine text={homeAppErrorText(s.error, o)} />
            <Button label={w.readAgain} variant="secondary" onPress={s.readAgain} />
          </>
        ) : !setup || !draft ? (
          <MoveChip tone="plain" text={w.loading} busy />
        ) : s.defaults ? (
          <Note warn={false} testID="safety-setup-defaults">
            {w.defaults}
          </Note>
        ) : null}
      </View>
      {!setup || !draft ? null : open && 'found' in open ? (
        <FormFrame title={homeSafetyPlace(open.found)} testID="safety-kind">
          <Line>{w.choose}</Line>
          <View style={{ gap: 2 }}>
            {homeSafetyKinds(o.locale).map((k) => (
              <Pill
                key={k.kind}
                label={k.label}
                chosen={false}
                testID={`safety-kind-${k.kind}`}
                onPress={() => {
                  s.edit(homeSafetyAdd(draft, open.found, k.kind));
                  // What it reads when it goes off is this person's to check too, so its own settings open next.
                  setOpen({ value: open.found.valueId });
                }}
              />
            ))}
          </View>
          <View style={{ flexDirection: 'row' }}>
            <Button label={w.cancel} variant="secondary" onPress={() => setOpen(null)} />
          </View>
        </FormFrame>
      ) : editing ? (
        <SensorForm
          sensor={editing}
          draft={draft}
          w={w}
          locale={o.locale}
          onEdit={s.edit}
          onClose={() => setOpen(null)}
        />
      ) : (
        <>
          {left.length ? (
            <View style={line} testID="safety-setup-found">
              <Note warn>{w.found(left.length, { count: String(left.length) })}</Note>
              {left.some((f) => f.kind) ? (
                <View style={{ flexDirection: 'row' }}>
                  <Button
                    label={w.addAll}
                    disabled={busy}
                    onPress={() => s.edit(homeSafetyAddAll(setup, draft))}
                  />
                </View>
              ) : null}
              {left.map((f, i) => (
                <Fragment key={f.valueId}>
                  <HouseholdRowView
                    row={{
                      glyph: 'help',
                      tone: null,
                      title: homeSafetyPlace(f),
                      detail: f.kind ? w.kinds[f.kind] : w.choose,
                      to: null,
                    }}
                    icon={f.kind ? SAFETY_ICONS[f.kind] : CircleHelp}
                    first={i === 0}
                    end={
                      <Button
                        label={w.add}
                        accessibilityLabel={of(w.add, homeSafetyPlace(f))}
                        variant="secondary"
                        disabled={busy}
                        onPress={() =>
                          f.kind ? s.edit(homeSafetyAdd(draft, f, f.kind)) : setOpen({ found: f })
                        }
                      />
                    }
                  />
                  <About
                    imitable={f.canBeImitated}
                    routines={homeSafetyRoutines(setup, f.valueId, o.locale)}
                    w={w}
                  />
                </Fragment>
              ))}
            </View>
          ) : null}
          <View style={line}>
            <Legend>{w.sensors}</Legend>
            {rows.length ? null : <Line>{w.noneYet}</Line>}
            {rows.map((r, i) => {
              const { id } = r;
              const testing = r.live?.testing ?? null;
              const said =
                ask.state.status === 'refused' && ask.state.id === id
                  ? ask.state.text
                  : ask.state.status === 'lost' && ask.state.id === id
                    ? w.lostAnswer
                    : null;
              return (
                <View key={r.valueId} testID={`safety-sensor-${r.valueId}`} style={{ gap: 6 }}>
                  <HouseholdRowView
                    row={{
                      glyph: 'shield',
                      tone: r.live?.look || r.goingOff ? 'amber' : r.live ? 'sage' : null,
                      title: r.name,
                      detail: r.detail,
                      to: null,
                    }}
                    icon={SAFETY_ICONS[r.kind]}
                    first={i === 0}
                  />
                  {r.live?.unheard ? <Line testID="safety-unheard">{r.live.unheard}</Line> : null}
                  <About imitable={r.imitable} routines={r.routines} w={w} />
                  {r.live?.testDue ? <Line>{w.testDue}</Line> : null}
                  {testing ? (
                    <View accessibilityLiveRegion="polite">
                      <Note warn={false} testID="safety-testing">
                        {testing.passed ?? `${testing.line} ${w.test.real}`}
                      </Note>
                    </View>
                  ) : null}
                  {r.goingOff && !testing ? <Missing text={w.refused.going_off} /> : null}
                  {said ? <Missing text={said} /> : null}
                  {r.goingOff ? null : (
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingBottom: 8 }}>
                      {id ? (
                        <Button
                          label={testing ? w.test.stop : w.test.go}
                          accessibilityLabel={of(testing ? w.test.stop : w.test.go, r.name)}
                          variant="secondary"
                          disabled={ask.state.status === 'asking' || !place.connected}
                          onPress={() => void ask.test(id, !testing)}
                        />
                      ) : null}
                      <Button
                        label={w.change}
                        accessibilityLabel={of(w.change, r.name)}
                        variant="secondary"
                        onPress={() => setOpen({ value: r.valueId })}
                      />
                    </View>
                  )}
                </View>
              );
            })}
          </View>
          <View style={line}>
            <Legend>{w.people.title}</Legend>
            <Radios label={w.people.title}>
              {HOME_SAFETY_WHO.map((x) => (
                <Pill
                  key={x}
                  label={w.people[x]}
                  role="radio"
                  chosen={homeSafetyWho(draft.to) === x}
                  testID={`safety-${x}`}
                  onPress={() => s.edit(homeSafetyTo(draft, x))}
                />
              ))}
            </Radios>
            {chosen
              ? (people.data?.people ?? []).map((p) => (
                  <Tick
                    key={p.person}
                    label={p.name}
                    checked={chosen.includes(p.person)}
                    onChange={(on) => s.edit(homeSafetyPerson(draft, p.person, on))}
                  />
                ))
              : null}
            {s.changed && problems.some((p) => p.at === 'to') ? <Missing text={w.pickSome} /> : null}
            <Tick
              label={w.addNew}
              checked={draft.addNew}
              onChange={(addNew) => s.edit({ ...draft, addNew })}
            />
          </View>
          <View style={line}>
            <Note warn testID="safety-not-certified">
              {w.notCertified}
            </Note>
            {s.state.status === 'refused' || s.state.status === 'lost' ? (
              <View accessibilityRole="alert" testID={`safety-setup-${s.state.status}`}>
                <Note warn>{s.state.status === 'refused' ? s.state.text : w.lostAnswer}</Note>
              </View>
            ) : s.state.status === 'saved' ? (
              <View accessibilityLiveRegion="polite" testID="safety-setup-saved">
                <Note warn={false}>{w.saved}</Note>
              </View>
            ) : null}
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
              <Button
                label={
                  s.state.status === 'saving' ? w.saving : s.defaults && !s.changed ? w.keepDefaults : w.save
                }
                busy={s.state.status === 'saving'}
                disabled={busy || !(s.changed || s.defaults) || problems.length > 0}
                onPress={() => void s.save()}
              />
              {s.changed ? (
                <Button
                  label={w.discard}
                  variant="secondary"
                  disabled={s.state.status === 'saving'}
                  onPress={() => s.edit(null)}
                />
              ) : null}
            </View>
          </View>
        </>
      )}
    </Card>
  );
}

/** What to know of a detector before relying on it: whether others could fake it, and who else already warns for it. */
function About({
  imitable,
  routines,
  w,
}: {
  imitable: boolean;
  routines: readonly HomeSafetyRoutine[];
  w: W;
}) {
  const theme = useTheme();
  const navigation = useAppNavigation();
  const here = useHomeBoxScope();
  if (!imitable && !routines.length) return null;
  return (
    <View style={{ gap: 6 }}>
      {imitable ? (
        <View testID="safety-imitable" style={{ flexDirection: 'row', gap: 8 }}>
          <TriangleAlert size={16} strokeWidth={1.75} color={theme.colors.warnText} />
          <Text size={13.5} lh={1.45} color={theme.colors.ink2} style={{ flex: 1 }}>
            {w.imitable}
          </Text>
        </View>
      ) : null}
      {routines.map((r) => (
        <View key={r.rule} testID={`safety-routine-${r.rule}`} style={{ gap: 6 }}>
          <Line>{r.text}</Line>
          {here ? (
            <View style={{ flexDirection: 'row' }}>
              <Button
                label={w.openRoutine}
                variant="secondary"
                onPress={() => navigation.navigate('HomeRule', { rule: r.rule, homeBox: here.box })}
              />
            </View>
          ) : null}
        </View>
      ))}
    </View>
  );
}

function SensorForm({
  sensor,
  draft,
  w,
  locale,
  onEdit,
  onClose,
}: {
  sensor: HomeSafetyDraft['sensors'][number];
  draft: HomeSafetyDraft;
  w: W;
  locale: string;
  onEdit: (d: HomeSafetyDraft) => void;
  onClose: () => void;
}) {
  const edit = (change: Parameters<typeof homeSafetyEdit>[2]) =>
    onEdit(homeSafetyEdit(draft, sensor.valueId, change));
  const readings = homeSafetyActiveChoices(sensor.active, locale);
  return (
    <FormFrame title={sensor.name.trim() || w.kinds[sensor.kind]} testID="safety-sensor">
      <FormField label={w.name} value={sensor.name} maxLength={80} onChangeText={(name) => edit({ name })} />
      {sensor.name.trim() ? null : <Missing text={w.pickName} />}
      <Legend>{w.choose}</Legend>
      <Radios label={w.choose}>
        {homeSafetyKinds(locale).map((k) => (
          <Pill
            key={k.kind}
            label={k.label}
            role="radio"
            chosen={sensor.kind === k.kind}
            onPress={() => edit({ kind: k.kind })}
          />
        ))}
      </Radios>
      {readings.length ? (
        <>
          <Legend>{w.goesOff}</Legend>
          <Radios label={w.goesOff}>
            {readings.map((x) => (
              <Pill
                key={x.key}
                label={x.label}
                role="radio"
                chosen={x.chosen}
                onPress={() => edit({ active: x.active })}
              />
            ))}
          </Radios>
        </>
      ) : null}
      <Legend>{w.silence}</Legend>
      <Radios label={w.silence}>
        {homeSafetySilenceChoices(sensor.silentAfterS, locale).map((x) => (
          <Pill
            key={String(x.value)}
            label={x.label}
            role="radio"
            chosen={x.chosen}
            onPress={() => edit({ silentAfterS: x.value })}
          />
        ))}
      </Radios>
      <Line>{w.removeLine}</Line>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 8 }}>
        <Button label={w.done} onPress={onClose} />
        <Button
          label={w.remove}
          variant="secondary"
          onPress={() => {
            onEdit(homeSafetyRemove(draft, sensor.valueId));
            onClose();
          }}
        />
      </View>
    </FormFrame>
  );
}
