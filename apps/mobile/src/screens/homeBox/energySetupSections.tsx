/** The four parts of the energy setup on the phone: the equipment, the limits, the checks and what Home may do. */
import {
  type EnergyField,
  type EnergyForm,
  type EnergyFunctionView,
  type EnergyUnitView,
  energyLimitsOpen,
  energySuggestion,
  energyUnitStands,
  fillWords,
  homeEnergySetupWords,
} from '@whombat/client/home-box-app';
import {
  useEnergyCheck,
  type useEnergyLimitsForm,
  useEnergyTest,
  useEnergyUnitForm,
  useEnergyUnitOptions,
} from '@whombat/client/home-box-app/react';
import { useEffect, useRef, useState } from 'react';
import { View } from 'react-native';
import { plainMenu } from '../../data/plainMenu';
import { useHomeBoxScope } from '../../homeBoxApp/here';
import { useAppNavigation } from '../../navigation/appNavigation';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { ChevronDown, ChevronUp } from '../../ui/icons';
import { PickerRow } from '../../ui/pickerRow';
import { Button } from '../../ui/primitives';
import { Touchable } from '../../ui/Touchable';
import {
  EnergyChip,
  EnergyFieldRow,
  EnergyLink,
  EnergySmall,
  EnergySwitch,
  energyToneColor,
} from './energySetupParts';
import type { EnergyPartProps } from './energySetupPlaces';
import { HomeCard } from './parts';

const SIDE = 16;

function PartHead({
  part,
  title,
  lead,
  anchors,
}: Pick<EnergyPartProps, 'anchors'> & { part: string; title: string; lead?: string }) {
  return (
    <View ref={anchors.at(part)} collapsable={false} style={{ gap: 3, marginTop: 6 }}>
      <Text size={19} weight={700} tracking={-0.01} accessibilityRole="header">
        {title}
      </Text>
      {lead ? <EnergySmall>{lead}</EnergySmall> : null}
    </View>
  );
}

function Kicker({ text }: { text: string }) {
  const theme = useTheme();
  return (
    <Text size={13} weight={600} color={theme.colors.mut} accessibilityRole="header">
      {text}
    </Text>
  );
}

function Fold({ label, open, onPress }: { label: string; open: boolean; onPress: () => void }) {
  const theme = useTheme();
  const Icon = open ? ChevronUp : ChevronDown;
  return (
    <Touchable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ expanded: open }}
      feedback="wash"
      ringRadius={10}
      onPress={onPress}
      style={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}
    >
      <Icon size={18} color={theme.colors.mut} strokeWidth={1.75} />
    </Touchable>
  );
}

function Problem({ state, at }: Pick<EnergyPartProps, 'state'> & { at: string }) {
  const theme = useTheme();
  return state.problem?.at === at ? (
    <EnergySmall color={theme.colors.bad} live>
      {state.problem.text}
    </EnergySmall>
  ) : null;
}

/* Equipment ------------------------------------------------------------------------------------------------------- */

export function EquipmentPart(props: EnergyPartProps & { target: string | null }) {
  const { setup, view, o, anchors } = props;
  const w = homeEnergySetupWords(o.locale, view.advice);
  const navigation = useAppNavigation();
  const scope = useHomeBoxScope();
  return (
    <>
      <PartHead part="equipment" title={w.steps.equipment} lead={w.equipment.lead} anchors={anchors} />
      {setup.origin === 'moved' ? (
        <HomeCard>
          <View style={{ padding: SIDE }}>
            <EnergySmall>{w.moved}</EnergySmall>
          </View>
        </HomeCard>
      ) : null}
      {view.groups.map((g) => (
        <View key={g.role} style={{ gap: 8 }}>
          <Kicker text={g.title} />
          {g.units.map((u) => (
            <Unit key={u.id} {...props} u={u} />
          ))}
        </View>
      ))}
      {view.without.length ? (
        <View style={{ gap: 8 }}>
          <Kicker text={w.equipment.none} />
          <HomeCard>
            <View style={{ gap: 10, padding: SIDE }}>
              <EnergySmall>{view.without.map((r) => r.title).join(', ')}</EnergySmall>
              <Button
                variant="secondary"
                label={w.equipment.add}
                onPress={() =>
                  scope &&
                  navigation.navigate('HomeBoxSettings', {
                    box: scope.box,
                    back: w.title,
                    section: 'connectors',
                    addHomeDevice: true,
                  })
                }
              />
            </View>
          </HomeCard>
        </View>
      ) : null}
    </>
  );
}

function Unit({ u, target, ...props }: EnergyPartProps & { u: EnergyUnitView; target: string | null }) {
  const { state, view, o, go, anchors } = props;
  const theme = useTheme();
  const w = homeEnergySetupWords(o.locale, view.advice);
  const [open, setOpen] = useState(target === u.id);
  useEffect(() => {
    if (target === u.id) setOpen(true);
  }, [target, u.id]);
  // A first setup leaves the units open one after another; once it is done they fold away.
  const { guided } = state;
  const led = useRef(guided);
  useEffect(() => {
    if (led.current && !guided) setOpen(false);
    led.current = guided;
  }, [guided]);
  const [first] = u.todos.filter((t) => t.place.part === 'equipment');
  const commands = u.commands.filter((c) => c.here);
  const use = `${w.equipment.use}: ${u.name}`;
  return (
    <HomeCard>
      <View
        ref={anchors.at(`equipment:${u.id}`)}
        collapsable={false}
        testID={`energy-unit-${u.id}`}
        style={{ gap: 10, paddingVertical: 12, paddingLeft: SIDE, paddingRight: 6 }}
      >
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
            <Text size={15} weight={600} lh={1.35}>
              {u.name}
            </Text>
            {u.room || !u.used ? (
              <EnergySmall>{[u.room, u.used ? null : u.state].filter(Boolean).join(' · ')}</EnergySmall>
            ) : null}
          </View>
          {view.owner && !u.open ? (
            <EnergySwitch
              label={use}
              on={u.used}
              live={u.steers?.tone !== 'advice'}
              disabled={state.busy}
              onChange={(on) => state.use(u.unit, on, () => setOpen(on))}
            />
          ) : null}
          <Fold
            label={fillWords(w.equipment.details, { name: u.name })}
            open={open}
            onPress={() => setOpen((v) => !v)}
          />
        </View>
        <View style={{ gap: 8, paddingRight: SIDE - 6 }}>
          {u.problem ? <EnergySmall color={theme.colors.warnText}>{u.problem}</EnergySmall> : null}
          {!open && first ? <EnergySmall color={theme.colors.warnText}>{first.text}</EnergySmall> : null}
          {u.note ? <EnergySmall>{u.note}</EnergySmall> : null}
          {u.again ? <EnergySmall>{w.equipment.useThisSub}</EnergySmall> : null}
          {view.owner && u.again ? (
            <Button
              variant="secondary"
              label={w.equipment.useThis}
              accessibilityLabel={`${w.equipment.useThis}: ${u.name}`}
              disabled={state.busy}
              onPress={() => state.use(u.unit, true, () => setOpen(true))}
            />
          ) : null}
          {u.open && u.sheds ? <EnergySmall>{w.settings.shedSub}</EnergySmall> : null}
          {view.owner && u.open ? (
            <View style={{ flexDirection: 'row', gap: 8 }}>
              <Button
                variant="secondary"
                label={w.equipment.use}
                accessibilityLabel={use}
                disabled={state.busy}
                onPress={() => state.use(u.unit, true, () => setOpen(true))}
                style={{ flex: 1 }}
              />
              <Button
                variant="quiet"
                label={w.equipment.leaveOut}
                accessibilityLabel={`${w.equipment.leaveOut}: ${u.name}`}
                disabled={state.busy}
                onPress={() => state.use(u.unit, false)}
                style={{ flex: 1 }}
              />
            </View>
          ) : null}
          <Problem state={state} at={`use:${u.id}`} />
        </View>
      </View>
      {open ? (
        <View style={{ gap: 18, padding: SIDE, borderTopWidth: 1, borderTopColor: theme.colors.line }}>
          {u.used && !u.again ? <Questions {...props} u={u} /> : null}
          {u.allow ? (
            <View>
              <EnergySmall>{u.allow}</EnergySmall>
              <EnergyLink
                text={w.equipment.allowOpen}
                onPress={() => go({ part: 'permissions', unit: u.id, field: null })}
              />
            </View>
          ) : null}
          <View style={{ gap: 6 }}>
            <Kicker text={w.equipment.readsTitle} />
            {u.readings
              .filter((r) => r.here || r.required)
              .map((r) => (
                <Line
                  key={r.need}
                  label={r.label}
                  value={[r.value ?? (r.here ? w.equipment.noReading : w.equipment.noValue), r.asOf]
                    .filter(Boolean)
                    .join(' · ')}
                  gone={!r.value}
                />
              ))}
            {view.owner && u.used && !u.again ? <Values {...props} u={u} /> : null}
          </View>
          {commands.length ? (
            <View style={{ gap: 6 }}>
              <Kicker text={u.steers?.tone === 'advice' ? w.equipment.setsLater : w.equipment.setsTitle} />
              {commands.map((c) => (
                <Line key={c.command} label={c.label} value={c.proof ?? ''} gone />
              ))}
            </View>
          ) : u.steers ? (
            <EnergySmall>{u.steers.text}</EnergySmall>
          ) : null}
        </View>
      ) : null}
    </HomeCard>
  );
}

function Line({ label, value, gone = false }: { label: string; value: string; gone?: boolean }) {
  const theme = useTheme();
  return (
    <View
      accessible
      accessibilityLabel={[label, value].filter(Boolean).join(', ')}
      style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 12 }}
    >
      <Text size={14} lh={1.4} color={theme.colors.ink2} style={{ flexShrink: 1 }}>
        {label}
      </Text>
      {value ? (
        <Text
          size={14}
          lh={1.4}
          weight={gone ? 400 : 500}
          color={gone ? theme.colors.mut : theme.colors.ink}
          style={{ maxWidth: '55%', textAlign: 'right' }}
        >
          {value}
        </Text>
      ) : null}
    </View>
  );
}

/** The answers as plain text, for someone who can't change them. */
function Answers({
  fields,
  form,
  locale,
}: {
  fields: readonly EnergyField[];
  form: EnergyForm;
  locale: string | null | undefined;
}) {
  const w = homeEnergySetupWords(locale);
  return (
    <>
      {fields.map((f) => {
        const value = form[f.key] ?? '';
        const shown =
          f.kind === 'choice'
            ? f.choices.find((c) => c.value === value)?.label
            : value && [value, f.unit].filter(Boolean).join('\u00a0');
        return <Line key={f.key} label={f.label} value={shown || w.equipment.notYet} gone={!shown} />;
      })}
      <EnergySmall>{w.ownerOnly}</EnergySmall>
    </>
  );
}

function SaveRow({
  form,
  locale,
}: {
  form: {
    save: () => void;
    saving: boolean;
    busy: boolean;
    changed: boolean;
    saved: boolean;
    error: string | null;
  };
  locale: string | null | undefined;
}) {
  const theme = useTheme();
  const w = homeEnergySetupWords(locale);
  return (
    <View style={{ gap: 8 }}>
      {form.error ? (
        <EnergySmall color={theme.colors.bad} live>
          {form.error}
        </EnergySmall>
      ) : null}
      <Button
        label={form.saving ? w.saving : w.save}
        busy={form.saving}
        disabled={!form.changed || form.busy}
        onPress={() => form.save()}
      />
      {form.saved || form.changed ? <EnergySmall live>{form.saved ? w.saved : w.unsaved}</EnergySmall> : null}
    </View>
  );
}

function Questions({ u, state, view, o, anchors }: EnergyPartProps & { u: EnergyUnitView }) {
  const w = homeEnergySetupWords(o.locale, view.advice);
  const form = useEnergyUnitForm(state, u.unit, o);
  if (!form.fields.length) return null;
  return (
    <View style={{ gap: 16 }}>
      <Kicker text={w.equipment.settingsTitle} />
      {view.owner ? (
        <>
          {form.fields.map((field) => (
            <View key={field.key} ref={anchors.at(`${u.id}:${field.key}`)} collapsable={false}>
              <EnergyFieldRow
                field={field}
                form={form.form}
                onChange={form.set}
                guess={energySuggestion(u.unit, field, form.form, o.locale)}
                wrong={form.wrong?.field === field.key ? form.wrong.text : null}
                locale={o.locale}
              />
            </View>
          ))}
          <SaveRow form={form} locale={o.locale} />
        </>
      ) : (
        <Answers fields={form.fields} form={form.form} locale={o.locale} />
      )}
    </View>
  );
}

/** Another value for a reading. A new one has to be checked again before Home uses it. */
function Values({ u, place, state, view, o }: EnergyPartProps & { u: EnergyUnitView }) {
  const theme = useTheme();
  const w = homeEnergySetupWords(o.locale, view.advice);
  const [open, setOpen] = useState(false);
  const at = `values:${u.id}`;
  const options = useEnergyUnitOptions(place, u.id, open);
  return (
    <View>
      <EnergyLink text={w.equipment.other} expanded={open} onPress={() => setOpen((v) => !v)} />
      {open && options.failed ? (
        <EnergySmall color={theme.colors.bad} live>
          {options.failed}
        </EnergySmall>
      ) : open && !options.unit ? (
        <EnergySmall live>{w.loading}</EnergySmall>
      ) : open ? (
        options.unit?.readings.map((r) => {
          const label = u.readings.find((x) => x.need === r.need)?.label;
          if (!label || r.options.length === 0) return null;
          const choices = [
            ...(r.required && r.value !== null ? [] : [{ id: '', title: w.equipment.noValue }]),
            ...r.options.map((x) => ({ id: x.value as string, title: `${x.deviceName} · ${x.valueName}` })),
          ].map((c) => ({ ...c, checked: c.id === (r.value ?? '') }));
          const chosen = choices.find((c) => c.id === (r.value ?? ''))?.title ?? w.equipment.noValue;
          return (
            <PickerRow
              key={r.need}
              label={label}
              value={chosen}
              spoken={`${label}: ${chosen}`}
              enabled={!state.busy && choices.length > 1}
              menu={plainMenu([choices], label)}
              onPick={(id) => state.save(at, { units: [{ id: u.id, values: { [r.need]: id || null } }] })}
            />
          );
        })
      ) : null}
      <Problem state={state} at={at} />
    </View>
  );
}

/* Limits ---------------------------------------------------------------------------------------------------------- */

export function LimitsPart({
  setup,
  view,
  state,
  o,
  anchors,
  form,
}: EnergyPartProps & { form: ReturnType<typeof useEnergyLimitsForm> }) {
  const w = homeEnergySetupWords(o.locale, view.advice);
  return (
    <>
      <PartHead part="limits" title={w.steps.limits} lead={w.limits.lead} anchors={anchors} />
      <HomeCard>
        <View style={{ gap: 18, padding: SIDE }}>
          {view.owner ? (
            <>
              {form.fields.map((field) => (
                <View key={field.key} ref={anchors.at(`limits:${field.key}`)} collapsable={false}>
                  <EnergyFieldRow
                    field={field}
                    form={form.form}
                    onChange={form.set}
                    wrong={form.wrong?.field === field.key ? form.wrong.text : null}
                    locale={o.locale}
                  />
                </View>
              ))}
              {energyLimitsOpen(setup.limits) ? <EnergySmall>{w.limits.ask}</EnergySmall> : null}
              {state.guided && !form.error ? null : <SaveRow form={form} locale={o.locale} />}
            </>
          ) : (
            <Answers fields={form.fields} form={form.form} locale={o.locale} />
          )}
        </View>
      </HomeCard>
    </>
  );
}

/* Checks ---------------------------------------------------------------------------------------------------------- */

export function CheckPart(props: EnergyPartProps & { shown: boolean; target: string | null }) {
  const { view, o, shown, target, anchors } = props;
  const w = homeEnergySetupWords(o.locale, view.advice);
  // A device that changed is checked once its owner said that it is the right one.
  const units = view.groups.flatMap((g) => g.units).filter((u) => u.used && !u.again);
  const looks = (u: EnergyUnitView) => energyUnitStands(u.unit).look;
  // The first unit that needs a look is open by itself; after that it is the person's choice.
  const [picked, setPicked] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    if (target) setPicked(target);
  }, [target]);
  const open = picked === undefined ? (units.find(looks)?.id ?? null) : picked;
  return (
    <>
      <PartHead
        part="check"
        title={w.steps.check}
        lead={units.length === 0 ? w.check.none : units.some(looks) ? w.check.lead : w.check.all}
        anchors={anchors}
      />
      {units.map((u) => (
        <CheckUnit
          key={u.id}
          {...props}
          u={u}
          open={open === u.id}
          asking={shown && open === u.id}
          onOpen={() => setPicked(open === u.id ? null : u.id)}
        />
      ))}
    </>
  );
}

function CheckUnit({
  u,
  open,
  asking,
  onOpen,
  ...props
}: EnergyPartProps & { u: EnergyUnitView; open: boolean; asking: boolean; onOpen: () => void }) {
  const theme = useTheme();
  const stands = energyUnitStands(u.unit, props.o.locale);
  const Icon = open ? ChevronUp : ChevronDown;
  return (
    <HomeCard>
      <View ref={props.anchors.at(`check:${u.id}`)} collapsable={false}>
        <Touchable
          accessibilityRole="button"
          accessibilityLabel={`${u.name}, ${stands.text}`}
          accessibilityState={{ expanded: open }}
          feedback="wash"
          onPress={onOpen}
          style={{
            minHeight: 56,
            flexDirection: 'row',
            alignItems: 'center',
            gap: 10,
            paddingHorizontal: SIDE,
          }}
        >
          <Text size={15} weight={600} style={{ flex: 1 }}>
            {u.name}
          </Text>
          <EnergyChip text={stands.text} tone={stands.tone} />
          <Icon size={18} color={theme.colors.mut} strokeWidth={1.75} />
        </Touchable>
      </View>
      {open ? <CheckInside {...props} u={u} asking={asking} /> : null}
    </HomeCard>
  );
}

function CheckInside({
  u,
  asking,
  place,
  state,
  view,
  o,
}: EnergyPartProps & { u: EnergyUnitView; asking: boolean }) {
  const theme = useTheme();
  const w = homeEnergySetupWords(o.locale, view.advice);
  const check = useEnergyCheck(place, state, u.unit, asking);
  const test = useEnergyTest(place, u.unit, asking);
  const words = { right: w.check.right, other_way: w.check.otherWay, turn: w.check.turn };
  return (
    <View style={{ gap: 14, padding: SIDE, borderTopWidth: 1, borderTopColor: theme.colors.line }}>
      {check.rows.map((r) => (
        <View key={r.need} style={{ gap: 6 }}>
          <View accessible style={{ gap: 1 }}>
            <Text size={15} weight={500} lh={1.4}>
              {r.says}
            </Text>
            <Text size={13} weight={600} color={energyToneColor(theme, r.tone)}>
              {r.state}
            </Text>
          </View>
          {r.todo ? <EnergySmall>{r.todo}</EnergySmall> : null}
          {r.may.map((a) => (
            <Button
              key={a}
              variant="secondary"
              wrap
              label={words[a]}
              disabled={check.saying !== null}
              onPress={() => check.say(r.need, a === 'right' ? 'right' : 'other_way')}
            />
          ))}
        </View>
      ))}
      {check.balance ? (
        <EnergySmall color={check.balance.tone === 'warn' ? theme.colors.warnText : undefined}>
          {check.balance.text}
        </EnergySmall>
      ) : null}
      {check.error ? (
        <EnergySmall color={theme.colors.bad} live>
          {check.error}
        </EnergySmall>
      ) : null}
      {test.shown ? (
        <View style={{ gap: 10, paddingTop: 14, borderTopWidth: 1, borderTopColor: theme.colors.line }}>
          <EnergySmall>{test.sub}</EnergySmall>
          {test.running ? (
            <Text size={14.5} weight={600} accessibilityLiveRegion="polite">
              {test.running}
            </Text>
          ) : test.result ? (
            <Text
              size={14.5}
              weight={600}
              lh={1.4}
              color={energyToneColor(theme, test.result.tone)}
              accessibilityLiveRegion="polite"
            >
              {test.result.text}
            </Text>
          ) : null}
          {test.away ? (
            <EnergySmall>{test.away}</EnergySmall>
          ) : (
            <Button
              variant="secondary"
              label={w.check.test}
              accessibilityLabel={`${w.check.test}: ${u.name}`}
              busy={test.running !== null}
              disabled={!test.may}
              onPress={test.start}
            />
          )}
          {test.error ? (
            <EnergySmall color={theme.colors.bad} live>
              {test.error}
            </EnergySmall>
          ) : null}
        </View>
      ) : u.note ? (
        <EnergySmall>{u.note}</EnergySmall>
      ) : null}
    </View>
  );
}

/* What Home may do ------------------------------------------------------------------------------------------------- */

export function FunctionsPart(props: EnergyPartProps) {
  const { view, o, anchors } = props;
  const w = homeEnergySetupWords(o.locale, view.advice);
  return (
    <>
      <PartHead part="functions" title={w.steps.functions} anchors={anchors} />
      <HomeCard>
        {view.functions.map((f, i) => (
          <FunctionRow key={f.function} f={f} first={i === 0} {...props} />
        ))}
      </HomeCard>
    </>
  );
}

function FunctionRow({
  f,
  first: top,
  state,
  view,
  o,
  go,
}: EnergyPartProps & { f: EnergyFunctionView; first: boolean }) {
  const theme = useTheme();
  const w = homeEnergySetupWords(o.locale, view.advice);
  const [all, setAll] = useState(false);
  const { function: name } = f;
  const [first, ...rest] = f.todos;
  const guard = {
    waits: w.functionState.waits,
    advises: w.now.advice,
    off: w.state.off,
    does: w.functionState.always,
    rooms: w.functionState.always,
    no: w.state.off,
  }[f.kind];
  return (
    <View
      testID={`energy-function-${name}`}
      style={{ padding: SIDE, borderTopWidth: top ? 0 : 1, borderTopColor: theme.colors.line }}
    >
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
        <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
          <Text size={15} weight={600} lh={1.35}>
            {f.name}
          </Text>
          <EnergySmall>{f.note ?? f.sub}</EnergySmall>
          {f.gap ? <EnergySmall>{f.gap}</EnergySmall> : null}
          {f.says && f.choice ? (
            <EnergySmall color={energyToneColor(theme, f.says.tone)}>{f.says.text}</EnergySmall>
          ) : null}
        </View>
        {name === 'fuse_guard' ? (
          <EnergySmall>{guard}</EnergySmall>
        ) : f.may ? (
          <EnergySwitch
            label={f.name}
            on={f.on}
            live={f.kind === 'does'}
            disabled={state.busy}
            onChange={(on) => state.choose(name, on)}
          />
        ) : (
          <EnergySmall>{f.on ? w.state.on : w.state.off}</EnergySmall>
        )}
      </View>
      {first ? (
        <View style={{ marginTop: 6 }}>
          <EnergySmall>{w.needsFirst}</EnergySmall>
          {[first, ...(all ? rest : [])].map((t) => (
            <EnergyLink key={t.key} text={t.text} onPress={() => go(t.place)} />
          ))}
          {rest.length ? (
            <EnergyLink
              text={all ? w.fewer : w.more(rest.length)}
              expanded={all}
              onPress={() => setAll((v) => !v)}
            />
          ) : null}
        </View>
      ) : null}
      <Problem state={state} at={`function:${name}`} />
    </View>
  );
}
