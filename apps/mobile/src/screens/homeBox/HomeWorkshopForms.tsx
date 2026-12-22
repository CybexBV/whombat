/**
 * Making a template and using one on the phone (Home API 2.21, `rules.workshop`). Making: the person picks, part by
 * part, which fields people choose (nothing is picked for them), names each choice and its bounds, and saves only when
 * the choices fit. Using: the person answers each typed choice, the Home box checks the automation with a dry run, and it
 * is saved switched off while the review holds, with Undo after. From 2.32 a template may offer a manual override: how
 * long the automation leaves alone what someone changed by hand, which its maker bounds and each use may choose within.
 * The hooks hold the flows; this file draws them.
 */
import {
  formatHomeStateWord,
  HOME_PLACE_MODES,
  type HomeEditorChoices,
  homeRuleEditorWords,
  homeWeekdays,
} from '@whombat/client/home-box';
import {
  type HomeWorkshopAnswer,
  type HomeWorkshopHoldDraft,
  homeWorkshopHoldSeconds,
  homeWorkshopReading,
} from '@whombat/client/home-box-app';
import {
  type HomeTemplateSource,
  useHomeTemplateMaker,
  useHomeTemplateUse,
} from '@whombat/client/home-box-app/react';
import { useEffect, useState } from 'react';
import { View } from 'react-native';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { FormField, FormMessage } from '../../ui/formField';
import { Layers, Undo2 } from '../../ui/icons';
import { PickerRow } from '../../ui/pickerRow';
import { Button } from '../../ui/primitives';
import { RadioCards } from '../../ui/radioCards';
import { ButtonRows } from './HomeRuleEditorButtons';
import { ValueChoice } from './HomeRuleEditorParts';
import { DryRunBody, NumberField, Tick, useSpoken, type WorkshopHere } from './HomeWorkshopParts';
import { HomeCard, HomeCardHead, HomeSmallButton } from './parts';
import { HomeRuleNote } from './rules';
import { useHomeEditorChoices } from './rulesHere';

type Maker = ReturnType<typeof useHomeTemplateMaker>;
type Use = ReturnType<typeof useHomeTemplateUse>;
type TemplateParam = Use['params'][number]['param'];

/** A row opening the app's menu of a few choices. */
function Pick({
  label,
  value,
  items,
  onPick,
  enabled = true,
}: {
  label: string;
  value: string;
  items: readonly { id: string; title: string }[];
  onPick: (id: string) => void;
  enabled?: boolean;
}) {
  const shown = items.find((i) => i.id === value)?.title ?? '';
  return (
    <View style={{ marginHorizontal: -16 }}>
      <PickerRow
        label={label}
        value={shown}
        spoken={`${label}: ${shown}`}
        enabled={enabled}
        menu={{
          title: label,
          reactions: null,
          more: null,
          sections: [items.map((i) => ({ id: i.id, title: i.title, checked: i.id === value }))],
        }}
        onPick={onPick}
      />
    </View>
  );
}

function Header({ text }: { text: string }) {
  const theme = useTheme();
  return (
    <Text size={12} weight={600} tracking={0.04} color={theme.colors.mut} accessibilityRole="header">
      {text.toUpperCase()}
    </Text>
  );
}

/* Making or changing a template ---------------------------------------------------------------------------------- */

export function TemplateMakerCard({
  at,
  source,
  onClose,
}: {
  at: WorkshopHere;
  source: HomeTemplateSource;
  onClose: () => void;
}) {
  const choices = useHomeEditorChoices(at.rules);
  const m = useHomeTemplateMaker(at.rules.app, source, { ...at.context, choices });
  const w = m.words;
  const open = m.open;
  // biome-ignore lint/correctness/useExhaustiveDependencies: the card opens the flow once, when it mounts.
  useEffect(() => {
    void open();
  }, []);
  useSpoken(m.error ?? (m.phase === 'saved' ? w.make.saved : m.phase === 'undone' ? w.make.undone : null));
  const close = () => {
    m.close();
    onClose();
  };
  return (
    <HomeCard>
      <HomeCardHead
        icon={Layers}
        title={m.title}
        sub={source.kind === 'rule' ? source.name : undefined}
        right={<HomeSmallButton ghost label={w.common.close} disabled={m.busy} onPress={close} />}
      />
      <View style={{ paddingHorizontal: 16, paddingBottom: 16, gap: 14 }} testID="home-workshop-maker">
        {m.phase === 'loading' || m.phase === 'closed' ? (
          <Text accessibilityLiveRegion="polite">{w.common.loading}</Text>
        ) : null}
        {m.phase === 'edit' ? <MakerForm m={m} locale={at.context.locale ?? null} /> : null}
        {m.phase === 'saved' || m.phase === 'undone' ? (
          <View style={{ gap: 5 }}>
            <Text weight={600} accessibilityLiveRegion="polite">
              {m.phase === 'saved' ? w.make.saved : w.make.undone}
            </Text>
            {m.phase === 'saved' && m.undoLine ? <Text size={13.5}>{m.undoLine}</Text> : null}
          </View>
        ) : null}
        <FormMessage text={m.error} />
        {m.phase === 'unavailable' ? (
          <Button wrap label={w.common.retry} onPress={() => void m.open()} />
        ) : null}
        {m.phase === 'edit' ? (
          <Button
            wrap
            label={w.make.save}
            busy={m.busy}
            disabled={!m.canSave}
            onPress={() => void m.save()}
          />
        ) : null}
        {m.phase === 'saved' ? (
          <Button
            wrap
            variant="secondary"
            icon={Undo2}
            label={w.common.undo}
            busy={m.busy}
            onPress={() => void m.undo()}
          />
        ) : null}
      </View>
    </HomeCard>
  );
}

function MakerForm({ m, locale }: { m: Maker; locale: string | null }) {
  const theme = useTheme();
  const w = m.words;
  return (
    <>
      <Text lh={1.45}>{w.make.intro}</Text>
      {m.note ? <Text lh={1.45}>{m.note}</Text> : null}
      <FormField
        label={w.make.name}
        value={m.name}
        maxLength={80}
        editable={!m.busy}
        onChangeText={m.setName}
      />
      <FormField
        label={w.make.about}
        value={m.about}
        maxLength={280}
        editable={!m.busy}
        onChangeText={m.setAbout}
      />
      <View style={{ gap: 8 }}>
        <Header text={w.make.parts} />
        {m.slots.length === 0 ? <HomeRuleNote text={w.make.none} /> : null}
        {m.slots.map((slot) => (
          <View key={slot.key} style={{ gap: 2 }} testID={`home-workshop-slot-${slot.key}`}>
            <Text size={14.5} weight={600}>{`${slot.part} · ${slot.field}`}</Text>
            <Text size={13} lh={1.4} color={theme.colors.mut}>
              {slot.current ? `${slot.element} · ${slot.current}` : slot.element}
            </Text>
            <Pick
              label={`${slot.part} · ${slot.field}`}
              value={slot.value}
              items={slot.options.map((o) => ({ id: o.value, title: o.label }))}
              enabled={!m.busy}
              onPick={(to) => m.bind(slot.key, to)}
            />
          </View>
        ))}
      </View>
      {m.drafts.length ? (
        <View style={{ gap: 10 }}>
          <Header text={w.make.choicesTitle} />
          {m.drafts.map((d) => (
            <DraftCard key={d.id} m={m} d={d} locale={locale} />
          ))}
        </View>
      ) : null}
      {m.holdOffered ? <HoldMaker m={m} /> : null}
      {m.problems.map((p) => (
        <HomeRuleNote key={p} text={p} />
      ))}
    </>
  );
}

/**
 * The template's manual override (2.32): offered with a tick box; its name, its usual, shortest and longest length in
 * one unit, and whether it leaves alone only the device someone changed or everything the automation sets. A template
 * that has one shows it as it is, and Save waits until it fits.
 */
function HoldMaker({ m }: { m: Maker }) {
  const theme = useTheme();
  const w = m.words.hold;
  const hold = m.hold;
  const editable = !m.busy;
  const set = (patch: Partial<HomeWorkshopHoldDraft>) => hold && m.setHold({ ...hold, ...patch });
  // Lengths are in minutes, or in seconds where the template's own aren't whole minutes.
  const unit = hold ? w[hold.unit] : '';
  return (
    <View style={{ gap: 10 }} testID="home-workshop-hold">
      <Header text={w.namePlaceholder} />
      <Tick label={w.offer} checked={!!hold} disabled={!editable} onPress={() => m.offerHold(!hold)} />
      <Text size={13} lh={1.4} color={theme.colors.mut}>
        {w.offerNote}
      </Text>
      {hold ? (
        <View
          testID="home-workshop-hold-draft"
          style={{ gap: 10, padding: 12, borderWidth: 1, borderColor: theme.colors.line, borderRadius: 12 }}
        >
          <FormField
            label={w.name}
            value={hold.name}
            maxLength={80}
            editable={editable}
            onChangeText={(name) => set({ name })}
          />
          <NumberField
            label={`${w.usual} (${unit})`}
            value={hold.seconds}
            editable={editable}
            onChange={(seconds) => set({ seconds })}
          />
          <NumberField
            label={`${w.shortest} (${unit})`}
            value={hold.min}
            editable={editable}
            onChange={(min) => set({ min })}
          />
          <NumberField
            label={`${w.longest} (${unit})`}
            value={hold.max}
            editable={editable}
            onChange={(max) => set({ max })}
          />
          <Pick
            label={w.scope}
            value={hold.scope}
            items={[
              { id: 'device', title: w.scopes.device },
              { id: 'rule', title: w.scopes.rule },
            ]}
            enabled={editable}
            onPick={(scope) => set({ scope: scope as HomeWorkshopHoldDraft['scope'] })}
          />
          {m.holdProblem ? <HomeRuleNote text={m.holdProblem} /> : null}
        </View>
      ) : null}
    </View>
  );
}

function DraftCard({ m, d, locale }: { m: Maker; d: Maker['drafts'][number]; locale: string | null }) {
  const theme = useTheme();
  const w = m.words.make;
  const editable = !m.busy;
  return (
    <View
      testID={`home-workshop-draft-${d.kind}`}
      style={{ gap: 10, padding: 12, borderWidth: 1, borderColor: theme.colors.line, borderRadius: 12 }}
    >
      <View style={{ gap: 2 }}>
        <Text size={14.5} weight={600}>
          {d.name.trim() || d.kindText}
        </Text>
        <Text size={13} color={theme.colors.mut}>{`${d.kindText} · ${d.fills}`}</Text>
      </View>
      <FormField
        label={w.choiceName}
        value={d.name}
        maxLength={80}
        editable={editable}
        error={d.problem}
        onChangeText={(name) => m.setDraft(d.id, { name })}
      />
      {d.kind === 'number' ? (
        <>
          <NumberField
            label={w.lowest}
            value={d.min}
            editable={editable}
            signed
            onChange={(min) => m.setDraft(d.id, { min })}
          />
          <NumberField
            label={w.highest}
            value={d.max}
            editable={editable}
            signed
            onChange={(max) => m.setDraft(d.id, { max })}
          />
          <NumberField
            label={w.step}
            value={d.step}
            editable={editable}
            onChange={(step) => m.setDraft(d.id, { step })}
          />
        </>
      ) : null}
      {d.kind === 'duration' ? (
        <>
          <NumberField
            label={w.shortest}
            value={d.min === null ? null : d.min / 60}
            editable={editable}
            onChange={(v) => m.setDraft(d.id, { min: v === null ? null : Math.round(v * 60) })}
          />
          <NumberField
            label={w.longest}
            value={d.max === null ? null : d.max / 60}
            editable={editable}
            onChange={(v) => m.setDraft(d.id, { max: v === null ? null : Math.round(v * 60) })}
          />
        </>
      ) : null}
      {d.kind === 'choice' ? (
        <View accessibilityLabel={w.options}>
          <Text size={13.5} weight={600} color={theme.colors.ink2}>
            {w.options}
          </Text>
          {d.allOptions.map((o) => (
            <Tick
              key={o}
              label={formatHomeStateWord(o, locale)}
              checked={d.options.includes(o)}
              disabled={!editable}
              onPress={() =>
                m.setDraft(d.id, {
                  options: d.options.includes(o) ? d.options.filter((x) => x !== o) : [...d.options, o],
                })
              }
            />
          ))}
        </View>
      ) : null}
      <Tick
        label={w.required}
        checked={d.required}
        disabled={!editable}
        onPress={() => m.setDraft(d.id, { required: !d.required })}
      />
    </View>
  );
}

/* Using a template ----------------------------------------------------------------------------------------------- */

export function TemplateUseCard({
  at,
  template,
  onClose,
  onOpenRule,
}: {
  at: WorkshopHere;
  template: string;
  onClose: () => void;
  onOpenRule: (rule: string) => void;
}) {
  const theme = useTheme();
  const choices = useHomeEditorChoices(at.rules);
  const u = useHomeTemplateUse(at.rules.app, template, { ...at.context, choices });
  const w = u.words;
  const open = u.open;
  // biome-ignore lint/correctness/useExhaustiveDependencies: the card opens the flow once, when it mounts.
  useEffect(() => {
    void open();
  }, []);
  useSpoken(u.error ?? (u.phase === 'saved' ? w.use.saved : u.phase === 'undone' ? w.use.undone : null));
  const close = () => {
    u.close();
    onClose();
  };
  const locale = at.context.locale ?? null;
  return (
    <HomeCard>
      <HomeCardHead
        icon={Layers}
        title={u.title || w.templates.title}
        sub={u.about || undefined}
        right={<HomeSmallButton ghost label={w.common.close} disabled={u.busy} onPress={close} />}
      />
      <View style={{ paddingHorizontal: 16, paddingBottom: 16, gap: 14 }} testID="home-workshop-use">
        {u.phase === 'loading' || u.phase === 'closed' ? (
          <Text accessibilityLiveRegion="polite">{w.common.loading}</Text>
        ) : null}
        {u.phase === 'fill' ? (
          <>
            <FormField
              label={w.use.name}
              value={u.name}
              maxLength={80}
              editable={!u.busy}
              onChangeText={u.setName}
            />
            {u.params.map((p) => (
              <Answer key={p.param.param} u={u} p={p} choices={choices} locale={locale} />
            ))}
            {u.hold ? <HoldAnswer u={u} hold={u.hold} /> : null}
            {u.missing ? <HomeRuleNote text={u.missing} /> : null}
            {u.problems.map((p) => (
              <HomeRuleNote key={p} text={p} />
            ))}
          </>
        ) : null}
        {u.phase === 'review' && u.reviewed ? (
          <>
            {u.reviewed.says ? (
              <View style={{ gap: 6 }}>
                <Header text={w.use.says} />
                <Text size={15.5} lh={1.5}>
                  {u.reviewed.says}
                </Text>
                {u.reviewed.rooms ? (
                  <Text size={13.5} color={theme.colors.mut}>
                    {u.reviewed.rooms}
                  </Text>
                ) : null}
                {u.reviewed.hold ? (
                  <Text size={13.5} color={theme.colors.mut} testID="home-workshop-use-hold-reviewed">
                    {u.reviewed.hold}
                  </Text>
                ) : null}
              </View>
            ) : null}
            {u.reviewed.dryRun ? <DryRunBody view={u.reviewed.dryRun} words={w} /> : null}
            <View style={{ gap: 4 }}>
              <Text weight={600} size={14}>
                {w.use.off}
              </Text>
              <Text
                accessibilityRole="timer"
                size={13.5}
                mono
                color={u.seconds <= 30 ? theme.colors.warnText : theme.colors.mut}
              >
                {`${w.common.expires} ${u.clock}`}
              </Text>
            </View>
          </>
        ) : null}
        {u.phase === 'saved' || u.phase === 'undone' ? (
          <View style={{ gap: 5 }}>
            <Text weight={600} accessibilityLiveRegion="polite">
              {u.phase === 'saved' ? w.use.saved : w.use.undone}
            </Text>
            {u.phase === 'saved' ? <Text size={13.5}>{w.use.off}</Text> : null}
            {u.phase === 'saved' && u.undoLine ? <Text size={13.5}>{u.undoLine}</Text> : null}
          </View>
        ) : null}
        <FormMessage text={u.error} />
        {u.phase === 'unavailable' ? (
          <Button wrap label={w.common.retry} onPress={() => void u.open()} />
        ) : null}
        {u.phase === 'fill' ? (
          <Button
            wrap
            label={w.use.review}
            busy={u.busy}
            disabled={!u.canReview}
            onPress={() => void u.review()}
          />
        ) : null}
        {u.phase === 'review' ? (
          <View style={{ gap: 8 }}>
            <Button
              wrap
              label={w.use.save}
              busy={u.busy}
              disabled={!u.canSave}
              onPress={() => void u.save()}
            />
            <Button wrap variant="secondary" label={w.use.back} disabled={u.busy} onPress={u.back} />
          </View>
        ) : null}
        {u.phase === 'saved' ? (
          <View style={{ gap: 8 }}>
            {u.created ? (
              <Button
                wrap
                label={w.use.openRule}
                disabled={u.busy}
                onPress={() => {
                  const created = u.created;
                  if (created) onOpenRule(created);
                }}
              />
            ) : null}
            <Button
              wrap
              variant="secondary"
              icon={Undo2}
              label={w.common.undo}
              busy={u.busy}
              onPress={() => void u.undo()}
            />
          </View>
        ) : null}
      </View>
    </HomeCard>
  );
}

/** The template's manual override (2.32): its length in its unit, within its bounds, and what it leaves alone. */
function HoldAnswer({ u, hold }: { u: Use; hold: NonNullable<Use['hold']> }) {
  const theme = useTheme();
  const w = u.words.hold;
  // What is typed stays while it doesn't fit yet (“1.555”), and the review waits.
  const [typed, setTyped] = useState(hold.value === null ? '' : String(hold.value));
  return (
    <View style={{ gap: 6 }} testID="home-workshop-use-hold">
      <View style={{ gap: 1 }}>
        <Text size={14.5} weight={600}>
          {hold.name}
        </Text>
        <Text size={13} color={theme.colors.mut}>
          {hold.range}
        </Text>
      </View>
      <FormField
        label={`${w.length} (${hold.unitText})`}
        value={typed}
        editable={!u.busy}
        hint={hold.note}
        error={hold.problem}
        keyboardType="decimal-pad"
        onChangeText={(next) => {
          setTyped(next);
          const n = Number(next.replace(',', '.'));
          u.setHold(next.trim() === '' || !Number.isFinite(n) ? null : homeWorkshopHoldSeconds(n, hold.unit));
        }}
      />
    </View>
  );
}

/** One choice of the template, answered with the input of its kind; an optional one may keep the template's own. */
function Answer({
  u,
  p,
  choices,
  locale,
}: {
  u: Use;
  p: Use['params'][number];
  choices: HomeEditorChoices | null;
  locale: string | null;
}) {
  const theme = useTheme();
  const w = u.words;
  const param = p.param;
  const kept = !param.required && p.answer === null;
  return (
    <View style={{ gap: 6 }} testID={`home-workshop-answer-${param.param}`}>
      <View style={{ gap: 1 }}>
        <Text size={14.5} weight={600}>
          {param.name}
        </Text>
        <Text size={13} color={theme.colors.mut}>
          {[p.kindText, param.required ? null : w.common.optional, p.bounds].filter(Boolean).join(' · ')}
        </Text>
      </View>
      {param.required ? null : (
        <Tick
          label={w.use.keep}
          checked={kept}
          disabled={u.busy}
          onPress={() => u.setAnswer(param.param, kept ? p.blank : null)}
        />
      )}
      {kept ? null : (
        <AnswerInput
          param={param}
          answer={p.answer ?? p.blank}
          rooms={p.rooms}
          choices={choices}
          locale={locale}
          busy={u.busy}
          set={(a) => u.setAnswer(param.param, a)}
          w={w}
        />
      )}
    </View>
  );
}

function AnswerInput({
  param,
  answer,
  rooms,
  choices,
  locale,
  busy,
  set,
  w,
}: {
  param: TemplateParam;
  answer: HomeWorkshopAnswer | null;
  rooms: Use['params'][number]['rooms'];
  choices: HomeEditorChoices | null;
  locale: string | null;
  busy: boolean;
  set: (a: HomeWorkshopAnswer) => void;
  w: Use['words'];
}) {
  const ew = homeRuleEditorWords(locale);
  const label = param.name;
  if (!answer) return null;
  switch (answer.kind) {
    case 'target':
    case 'source':
      return choices ? (
        <View style={{ marginHorizontal: -16 }}>
          <ValueChoice
            label={label}
            placeholder={w.common.pick}
            value={answer.value}
            rooms={rooms}
            choices={choices}
            w={ew}
            onPick={(v) => set({ kind: answer.kind, value: v.id })}
          />
        </View>
      ) : (
        <Text>{w.common.loading}</Text>
      );
    case 'number':
      return (
        <NumberField
          label={label}
          value={answer.value}
          editable={!busy}
          signed
          onChange={(value) => set({ kind: 'number', value })}
        />
      );
    case 'switch':
      return (
        <RadioCards
          label={label}
          disabled={busy}
          value={answer.value ? 'on' : 'off'}
          options={(['on', 'off'] as const).map((v) => ({
            value: v,
            title: homeWorkshopReading({ kind: 'on', on: v === 'on' }, locale) ?? v,
          }))}
          onChange={(v) => set({ kind: 'switch', value: v === 'on' })}
        />
      );
    case 'choice':
      return (
        <Pick
          label={label}
          value={answer.value ?? ''}
          enabled={!busy}
          items={(param.kind === 'choice' ? param.options : []).map((o) => ({
            id: o,
            title: formatHomeStateWord(o, locale),
          }))}
          onPick={(value) => set({ kind: 'choice', value })}
        />
      );
    case 'duration': {
      const inMinutes = param.kind === 'duration' && param.min % 60 === 0 && param.max % 60 === 0;
      const per = inMinutes ? 60 : 1;
      return (
        <NumberField
          label={`${label} (${inMinutes ? w.use.minutes : w.use.seconds})`}
          value={answer.seconds === null ? null : answer.seconds / per}
          editable={!busy}
          onChange={(v) => set({ kind: 'duration', seconds: v === null ? null : Math.round(v * per) })}
        />
      );
    }
    case 'time':
      return (
        <FormField
          label={label}
          value={answer.at}
          placeholder="07:00"
          maxLength={5}
          keyboardType="numbers-and-punctuation"
          editable={!busy}
          onChangeText={(at) => set({ kind: 'time', at })}
        />
      );
    case 'days':
      return (
        <View>
          {homeWeekdays(locale).map((day) => (
            <Tick
              key={day.day}
              label={day.long}
              checked={answer.days.includes(day.day)}
              disabled={busy}
              onPress={() =>
                set({
                  kind: 'days',
                  days: answer.days.includes(day.day)
                    ? answer.days.filter((x) => x !== day.day)
                    : homeWeekdays(locale)
                        .map((x) => x.day)
                        .filter((x) => x === day.day || answer.days.includes(x)),
                })
              }
            />
          ))}
        </View>
      );
    case 'offset':
      return (
        <NumberField
          label={`${label} (${w.use.minutes})`}
          value={answer.minutes}
          editable={!busy}
          signed
          onChange={(minutes) => set({ kind: 'offset', minutes })}
        />
      );
    case 'scene':
      return (
        <Pick
          label={label}
          value={answer.scene ?? ''}
          enabled={!busy}
          items={(choices?.scenes ?? []).map((s) => ({ id: s.scene, title: s.name }))}
          onPick={(scene) => set({ kind: 'scene', scene })}
        />
      );
    case 'mode':
      return (
        <Pick
          label={label}
          value={answer.mode ?? ''}
          enabled={!busy}
          items={HOME_PLACE_MODES.map((mode) => ({ id: mode, title: ew.mode[mode] }))}
          onPick={(mode) =>
            set({ kind: 'mode', mode: mode as Extract<HomeWorkshopAnswer, { kind: 'mode' }>['mode'] })
          }
        />
      );
    case 'recipients':
      return (
        <View style={{ gap: 8 }}>
          <RadioCards
            label={label}
            disabled={busy}
            value={answer.everyone ? 'everyone' : 'chosen'}
            options={[
              { value: 'everyone', title: w.use.everyone },
              { value: 'chosen', title: w.use.chosen },
            ]}
            onChange={(v) => set({ ...answer, everyone: v === 'everyone' })}
          />
          {answer.everyone
            ? null
            : (choices?.people ?? []).map((person) => (
                <Tick
                  key={person.person}
                  label={person.name}
                  checked={answer.people.includes(person.person)}
                  disabled={busy}
                  onPress={() =>
                    set({
                      ...answer,
                      people: answer.people.includes(person.person)
                        ? answer.people.filter((x) => x !== person.person)
                        : [...answer.people, person.person],
                    })
                  }
                />
              ))}
        </View>
      );
    case 'message':
      return (
        <FormField
          label={label}
          value={answer.text}
          maxLength={param.kind === 'message' ? param.max : undefined}
          editable={!busy}
          onChangeText={(text) => set({ kind: 'message', text })}
        />
      );
    case 'button':
      return choices ? (
        <View style={{ marginHorizontal: -16 }}>
          <ButtonRows
            when={answer.when}
            choices={choices}
            w={ew}
            locale={locale}
            onChange={(when) => when.on === 'button' && set({ kind: 'button', when })}
          />
        </View>
      ) : (
        <Text>{w.common.loading}</Text>
      );
  }
}
