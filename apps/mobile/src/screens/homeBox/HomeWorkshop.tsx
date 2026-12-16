/**
 * The routine workshop on the phone (Home API 2.21, `rules.workshop`), for owners and admins in their own session: the
 * Templates card on Automations (use one, change or remove a household one, undo), and on an automation's page the
 * check of what it would do now, Make a template, who each run's messages reached and the runs it skipped with why.
 * The shared `useHomeTemplate*` and `useHomeRule*` hooks do the work; this file draws what they give, in their words.
 */
import { fillWords, homeWorkshopWords } from '@whombat/client/home-box-app';
import {
  type HomeWorkshopTemplateRow,
  useHomeRuleDeliveries,
  useHomeRuleDryRun,
  useHomeRuleSkipped,
  useHomeTemplateRemove,
  useHomeWorkshopTemplates,
} from '@whombat/client/home-box-app/react';
import { type ReactNode, useEffect, useState } from 'react';
import { Alert, View } from 'react-native';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { FormMessage } from '../../ui/formField';
import { ChevronDown, CircleMinus, Layers, ListChecks, Undo2 } from '../../ui/icons';
import { Button } from '../../ui/primitives';
import { Touchable } from '../../ui/Touchable';
import { TemplateMakerCard, TemplateUseCard } from './HomeWorkshopForms';
import { DryRunBody, Message, useSpoken, type WorkshopHere } from './HomeWorkshopParts';
import { HomeCard, HomeCardHead, HomeSmallButton } from './parts';
import { HomeRuleNote } from './rules';

export { homeWorkshopHere, type WorkshopHere } from './HomeWorkshopParts';

/** An automation's body, as its page reads it. */
type RuleBody = Parameters<typeof useHomeRuleDryRun>[2];

/* Templates on Automations --------------------------------------------------------------------------------------- */

/**
 * Templates, at the end of the Automations tab for owners and admins, and after it what `helpers` brings (the helpers
 * and event permissions, drawn by their own component).
 */
export function HomeWorkshopTemplates({
  at,
  onOpenRule,
  helpers,
}: {
  at: WorkshopHere;
  /** Opens an automation a template just made. */
  onOpenRule: (rule: string) => void;
  helpers?: ReactNode;
}) {
  const theme = useTheme();
  const { rules, context } = at;
  const q = useHomeWorkshopTemplates(rules.app);
  const remove = useHomeTemplateRemove(rules.app, context);
  const [open, setOpen] = useState<{ kind: 'use' | 'edit'; template: string } | null>(null);
  const w = remove.words;
  useSpoken(remove.error ?? remove.line);
  const rows = q.data ?? [];
  const ask = (row: HomeWorkshopTemplateRow) =>
    Alert.alert(fillWords(w.templates.removeAsk, { name: row.name }), w.templates.removeNote, [
      { text: w.common.cancel, style: 'cancel' },
      {
        text: w.templates.removeYes,
        style: 'destructive',
        onPress: () => {
          if (open?.template === row.template) setOpen(null);
          void remove.remove(row);
        },
      },
    ]);
  return (
    <>
      <View style={{ gap: 10, marginTop: 10 }} testID="home-workshop-templates">
        <HomeCard>
          <HomeCardHead icon={Layers} title={w.templates.title} sub={w.templates.sub} />
          {q.isError ? (
            <View style={{ paddingHorizontal: 16, paddingBottom: 14, gap: 8 }}>
              <HomeRuleNote text={w.templates.loadError} />
              <HomeSmallButton label={w.common.retry} onPress={() => void q.refetch()} />
            </View>
          ) : q.isPending ? (
            <Text size={14} color={theme.colors.mut} style={{ paddingHorizontal: 16, paddingBottom: 14 }}>
              {w.common.loading}
            </Text>
          ) : rows.length === 0 ? (
            <Text size={14} color={theme.colors.mut} style={{ paddingHorizontal: 16, paddingBottom: 14 }}>
              {w.templates.none}
            </Text>
          ) : (
            rows.map((row, i) => (
              <View
                key={row.template}
                testID={`home-workshop-template-${row.template}`}
                style={{
                  paddingVertical: 12,
                  paddingHorizontal: 16,
                  borderTopWidth: i === 0 ? 0 : 1,
                  borderTopColor: theme.colors.line,
                  gap: 8,
                }}
              >
                <View accessible style={{ gap: 3 }}>
                  <Text size={15} weight={600}>
                    {row.name}
                  </Text>
                  <Text size={13.5} lh={1.45} color={theme.colors.ink2}>
                    {row.about}
                  </Text>
                  <Text size={12.5} lh={1.4} color={theme.colors.mut}>
                    {`${row.origin === 'built_in' ? w.templates.builtIn : w.templates.household} · ${
                      row.params.length
                        ? `${w.templates.choices(row.params.length)}: ${row.params.map((p) => p.name).join(', ')}`
                        : w.templates.noChoices
                    }`}
                  </Text>
                </View>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                  <HomeSmallButton
                    label={w.templates.use}
                    accessibilityLabel={fillWords(w.templates.useLabel, { name: row.name })}
                    onPress={() => setOpen({ kind: 'use', template: row.template })}
                  />
                  {row.origin === 'household' ? (
                    <>
                      <HomeSmallButton
                        label={w.templates.edit}
                        accessibilityLabel={fillWords(w.templates.editLabel, { name: row.name })}
                        onPress={() => setOpen({ kind: 'edit', template: row.template })}
                      />
                      <HomeSmallButton
                        ghost
                        label={w.templates.remove}
                        accessibilityLabel={fillWords(w.templates.removeLabel, { name: row.name })}
                        disabled={remove.busy}
                        onPress={() => ask(row)}
                      />
                    </>
                  ) : null}
                </View>
              </View>
            ))
          )}
          {remove.line || remove.error ? (
            <View
              accessibilityLiveRegion="polite"
              style={{
                paddingVertical: 12,
                paddingHorizontal: 16,
                gap: 8,
                borderTopWidth: 1,
                borderTopColor: theme.colors.line,
                backgroundColor: theme.colors.sf2,
              }}
            >
              {remove.error ? (
                <FormMessage text={remove.error} />
              ) : (
                <Text size={14} weight={600}>
                  {remove.line}
                </Text>
              )}
              {remove.undoLine && !remove.error ? (
                <Text size={13} color={theme.colors.mut}>
                  {remove.undoLine}
                </Text>
              ) : null}
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                {remove.canUndo ? (
                  <Button
                    variant="secondary"
                    icon={Undo2}
                    label={w.common.undo}
                    busy={remove.busy}
                    onPress={() => void remove.undo()}
                  />
                ) : null}
                <HomeSmallButton
                  ghost
                  label={w.common.close}
                  disabled={remove.busy}
                  onPress={remove.dismiss}
                />
              </View>
            </View>
          ) : null}
        </HomeCard>
        {open?.kind === 'use' ? (
          <TemplateUseCard
            key={`use:${open.template}`}
            at={at}
            template={open.template}
            onClose={() => setOpen(null)}
            onOpenRule={onOpenRule}
          />
        ) : open?.kind === 'edit' ? (
          <TemplateMakerCard
            key={`edit:${open.template}`}
            at={at}
            source={{ kind: 'template', template: open.template }}
            onClose={() => setOpen(null)}
          />
        ) : null}
      </View>
      {helpers}
    </>
  );
}

/* On an automation's page ---------------------------------------------------------------------------------------- */

/** Check what it would do and Make a template, under Copy to another room. One panel at a time. */
export function HomeRuleWorkshop({
  at,
  rule,
  name,
  says,
  body,
}: {
  at: WorkshopHere;
  rule: string;
  name: string;
  says: string;
  body: RuleBody;
}) {
  const [open, setOpen] = useState<'dry' | 'make' | null>(null);
  const w = homeWorkshopWords(at.context.locale);
  const steps = body?.kind === 'steps' ? body : null;
  if (open === 'dry') return <RuleDryRun at={at} rule={rule} body={body} onClose={() => setOpen(null)} />;
  if (open === 'make' && steps)
    return (
      <TemplateMakerCard
        at={at}
        source={{ kind: 'rule', name, says, body: steps }}
        onClose={() => setOpen(null)}
      />
    );
  return (
    <View style={{ gap: 8 }}>
      <Button
        wrap
        variant="secondary"
        icon={ListChecks}
        label={w.dryRun.open}
        onPress={() => setOpen('dry')}
      />
      {steps ? (
        <Button wrap variant="secondary" icon={Layers} label={w.make.open} onPress={() => setOpen('make')} />
      ) : null}
    </View>
  );
}

function RuleDryRun({
  at,
  rule,
  body,
  onClose,
}: {
  at: WorkshopHere;
  rule: string;
  body: RuleBody;
  onClose: () => void;
}) {
  const dry = useHomeRuleDryRun(at.rules.app, rule, body, at.context);
  const w = dry.words;
  const check = dry.check;
  // biome-ignore lint/correctness/useExhaustiveDependencies: the check runs once, when the card opens.
  useEffect(() => {
    void check('do');
  }, []);
  useSpoken(dry.error ?? dry.view?.headline ?? null);
  const close = () => {
    dry.close();
    onClose();
  };
  return (
    <HomeCard>
      <HomeCardHead
        icon={ListChecks}
        title={w.dryRun.title}
        right={<HomeSmallButton ghost label={w.common.close} onPress={close} />}
      />
      <View style={{ paddingHorizontal: 16, paddingBottom: 16, gap: 14 }} testID="home-workshop-dry">
        {dry.hasUntil ? (
          <View
            accessibilityRole="radiogroup"
            accessibilityLabel={w.dryRun.parts}
            style={{ flexDirection: 'row', gap: 8 }}
          >
            {(['do', 'until'] as const).map((part) => (
              <View key={part} style={{ flex: 1 }}>
                <Button
                  wrap
                  variant={dry.part === part ? 'primary' : 'secondary'}
                  label={part === 'do' ? w.dryRun.start : w.dryRun.stop}
                  accessibilityState={{ selected: dry.part === part }}
                  disabled={dry.busy}
                  onPress={() => void dry.check(part)}
                />
              </View>
            ))}
          </View>
        ) : null}
        {dry.busy && !dry.view ? <Text accessibilityLiveRegion="polite">{w.common.loading}</Text> : null}
        {dry.view ? <DryRunBody view={dry.view} words={w} /> : null}
        <FormMessage text={dry.error} />
        <Button
          wrap
          variant="secondary"
          label={w.dryRun.again}
          busy={dry.busy}
          onPress={() => void dry.check(dry.part)}
        />
      </View>
    </HomeCard>
  );
}

/* After a run ---------------------------------------------------------------------------------------------------- */

/** Who got a run's messages, under that run; read from the Home box when the person opens it. */
export function HomeRunDeliveries({
  at,
  rule,
  run,
  time,
}: {
  at: WorkshopHere;
  rule: string;
  run: string;
  time: string;
}) {
  const theme = useTheme();
  const [open, setOpen] = useState(false);
  const w = homeWorkshopWords(at.context.locale).deliveries;
  return (
    <View style={{ paddingLeft: 23, marginTop: 2 }}>
      <Touchable
        accessibilityRole="button"
        accessibilityLabel={open ? w.hide : fillWords(w.openLabel, { time })}
        accessibilityState={{ expanded: open }}
        feedback="wash"
        ringRadius={10}
        onPress={() => setOpen(!open)}
        style={{ minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 6, alignSelf: 'flex-start' }}
      >
        <ChevronDown
          size={15}
          strokeWidth={1.75}
          color={theme.colors.brand}
          style={open ? { transform: [{ rotate: '180deg' }] } : undefined}
        />
        <Text size={13.5} weight={600} color={theme.colors.brand}>
          {open ? w.hide : w.open}
        </Text>
      </Touchable>
      {open ? <Deliveries at={at} rule={rule} run={run} /> : null}
    </View>
  );
}

function Deliveries({ at, rule, run }: { at: WorkshopHere; rule: string; run: string }) {
  const theme = useTheme();
  const q = useHomeRuleDeliveries(at.rules.app, rule, run, true, at.context);
  const w = q.words;
  if (q.loading) return <Text color={theme.colors.mut}>{w.common.loading}</Text>;
  if (q.error)
    return (
      <View style={{ gap: 6 }}>
        <FormMessage text={q.error} />
        <HomeSmallButton label={w.common.retry} onPress={q.retry} />
      </View>
    );
  if (!q.view) return null;
  return (
    <View
      testID="home-workshop-deliveries"
      style={{ borderWidth: 1, borderColor: theme.colors.line, borderRadius: 12, overflow: 'hidden' }}
    >
      {q.view.none ? (
        <Text size={13.5} color={theme.colors.ink2} style={{ padding: 12 }}>
          {q.view.none}
        </Text>
      ) : null}
      {q.view.messages.map((m) => (
        <Message
          key={m.key}
          title={m.title}
          to={m.to}
          urgent={m.urgent ? w.deliveries.urgent : null}
          people={m.recipients}
        />
      ))}
    </View>
  );
}

/** The runs an automation skipped lately, and why: a card under its runs. */
export function HomeRuleSkipped({ at, rule, body }: { at: WorkshopHere; rule: string; body: RuleBody }) {
  const theme = useTheme();
  const q = useHomeRuleSkipped(at.rules.app, rule, body, true, at.context);
  const w = q.words.skipped;
  return (
    <HomeCard>
      <HomeCardHead icon={CircleMinus} title={w.title} sub={w.sub} />
      <View testID="home-workshop-skipped">
        {q.loading ? (
          <Text size={14} color={theme.colors.mut} style={{ paddingHorizontal: 16, paddingBottom: 14 }}>
            {q.words.common.loading}
          </Text>
        ) : q.error ? (
          <View style={{ paddingHorizontal: 16, paddingBottom: 14, gap: 8 }}>
            <FormMessage text={q.error} />
            <HomeSmallButton label={q.words.common.retry} onPress={q.retry} />
          </View>
        ) : q.rows.length === 0 ? (
          <Text size={14} color={theme.colors.mut} style={{ paddingHorizontal: 16, paddingBottom: 14 }}>
            {w.none}
          </Text>
        ) : (
          q.rows.map((row, i) => (
            <View
              key={row.key}
              accessible
              testID="home-workshop-skip"
              style={{
                paddingVertical: 12,
                paddingHorizontal: 16,
                borderTopWidth: i === 0 ? 0 : 1,
                borderTopColor: theme.colors.line,
                gap: 2,
              }}
            >
              <Text size={12.5} mono color={theme.colors.mut}>
                {row.time}
              </Text>
              <Text size={14.5} lh={1.45}>
                <Text size={14.5} weight={600}>
                  {row.part}
                </Text>
                {` · ${row.text}`}
              </Text>
              {row.by ? (
                <Text size={13} lh={1.45} color={theme.colors.mut}>
                  {row.by}
                </Text>
              ) : null}
            </View>
          ))
        )}
        {q.more || q.loadingMore ? (
          <View
            style={{
              paddingHorizontal: 16,
              paddingVertical: 8,
              borderTopWidth: 1,
              borderTopColor: theme.colors.line,
            }}
          >
            <Button wrap variant="quiet" label={w.more} busy={q.loadingMore} onPress={q.showMore} />
          </View>
        ) : null}
      </View>
    </HomeCard>
  );
}
