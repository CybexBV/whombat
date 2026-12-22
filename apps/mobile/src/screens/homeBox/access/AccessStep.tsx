/**
 * Gates, garage doors and locks in an automation on the phone: the step that closes or locks one or opens a gate, and on
 * the automation's page the owner's own yes to an opening, for these steps, on fixed days in a short window.
 */
import {
  type AccessWindow,
  accessWindowDays,
  accessWindowFits,
  accessWindowOf,
  accessWindowWeekdays,
  type HomeAccessStepForm,
  type HomeDoForm,
  homeAccessStepActions,
  homeRuleEditorWords,
  homeRuleOpens,
  homeWeekdays,
  type RuleBody,
} from '@whombat/client/home-box';
import { fillWords, homeAccessWords } from '@whombat/client/home-box-app';
import {
  type HomeAccessPlace,
  useAccessAllow,
  useAccessSetup,
  useHomeAccess,
} from '@whombat/client/home-box-app/react';
import { formatLocaleList } from '@whombat/core/i18n';
import { useState } from 'react';
import { View } from 'react-native';
import { Text } from '../../../theme/Text';
import { useTheme } from '../../../theme/theme';
import { Choice, DaysRow, Hint, TimeRow } from '../HomeRuleEditorInputs';
import { HomeCard, HomeCardHead } from '../parts';
import { PilotButton } from '../roomPilotParts';
import { AccessProblem } from './accessFields';
import { useAccessPlace } from './accessParts';

export function AccessStepRows({
  step,
  onChange,
}: {
  step: HomeAccessStepForm;
  onChange: (step: HomeDoForm) => void;
}) {
  const place = useAccessPlace();
  const w = homeAccessWords(place.o.locale).automation;
  const points = useHomeAccess(place).data?.points ?? [];
  // Only the owner is told what automations may do with it; Home refuses the rest at the save.
  const setup = useAccessSetup(place).answer?.points.find((p) => p.device === step.device)?.setup;
  const door = points.find((p) => p.device === step.device);
  const words = { close: w.stepClose, lock: w.stepLock, open: w.stepOpen };
  return (
    <>
      <Choice<string>
        label={w.door}
        value={step.device ?? ''}
        items={[
          ...(step.device && door ? [] : [{ id: step.device ?? '', title: step.device ? w.gone : w.pick }]),
          ...points.map((p) => ({ id: p.device, title: p.name })),
        ]}
        onPick={(device) => {
          const kind = points.find((p) => p.device === device)?.kind;
          // What nobody has to think twice about: closing or locking. Opening is chosen on purpose.
          if (kind) onChange({ do: 'access', device, action: homeAccessStepActions(kind)[0] ?? null });
        }}
      />
      {door && step.action ? (
        <Choice
          label={w.what}
          value={step.action}
          items={homeAccessStepActions(door.kind).map((a) => ({ id: a, title: words[a] }))}
          onPick={(action) => onChange({ ...step, action })}
        />
      ) : null}
      {step.action === 'open' ? (
        <Hint text={`${w.openLine} ${w.trigger}`} />
      ) : setup && !setup.automationsMayClose ? (
        <Hint text={w.mayNotClose} />
      ) : null}
    </>
  );
}

/** One card for each gate the automation opens; nothing for any other automation. */
export function AccessAllowCards({ rule, body }: { rule: string; body: RuleBody }) {
  const place = useAccessPlace();
  if (!place.spoken) return null;
  return homeRuleOpens(body).map((device) => (
    <AllowCard key={device} place={place} rule={rule} body={body} device={device} />
  ));
}

function AllowCard({
  place,
  rule,
  body,
  device,
}: {
  place: HomeAccessPlace;
  rule: string;
  body: RuleBody;
  device: string;
}) {
  const theme = useTheme();
  const { locale } = place.o;
  const w = homeAccessWords(locale).automation;
  const ew = homeRuleEditorWords(locale);
  const name = useHomeAccess(place).data?.points.find((p) => p.device === device)?.name ?? device;
  const allow = useAccessAllow(place, rule, device, place.owner);
  const [draft, setDraft] = useState<AccessWindow | null>(null);
  const window = draft ?? accessWindowOf(body);
  const { allowed } = allow;
  const week = homeWeekdays(locale);
  const days = (all: readonly number[]) =>
    formatLocaleList(
      all.map((d) => week[d - 1]?.long ?? String(d)),
      locale,
    );
  const fits = window !== null && accessWindowFits(window);
  const para = (text: string, warn = false) => (
    <Text size={14} lh={1.5} color={warn ? theme.colors.warnText : theme.colors.ink2}>
      {text}
    </Text>
  );
  return (
    <HomeCard>
      <HomeCardHead title={fillWords(w.title, { name })} />
      <View style={{ paddingHorizontal: 16, paddingBottom: 16, gap: 10 }} testID={`access-allow-${device}`}>
        {!place.owner ? (
          para(fillWords(w.onlyOwner, { name }))
        ) : allowed?.holds ? (
          <>
            {para(fillWords(w.allowed, { days: days(allowed.days), from: allowed.from, to: allowed.to }))}
            <PilotButton
              label={w.take}
              disabled={!allow.ready}
              busy={allow.busy}
              onPress={() => allow.set(null)}
            />
          </>
        ) : !window ? (
          para(w.trigger, true)
        ) : (
          <>
            {allowed ? para(w.again, true) : null}
            {para(fillWords(w.allowLine, { from: window.from, to: window.to }))}
            <DaysRow
              days={accessWindowWeekdays(window.days)}
              onChange={(next) => setDraft({ ...window, days: accessWindowDays(next) })}
              w={ew}
              locale={locale ?? null}
            />
            <TimeRow label={w.from} value={window.from} onChange={(from) => setDraft({ ...window, from })} />
            <TimeRow label={w.to} value={window.to} onChange={(to) => setDraft({ ...window, to })} />
            {fits ? null : <AccessProblem text={w.window} />}
            <PilotButton
              label={allow.ready ? w.allow : w.busy}
              kind="primary"
              disabled={!fits || !allow.ready}
              busy={allow.busy}
              onPress={() => allow.set(window)}
            />
          </>
        )}
        <AccessProblem text={allow.problem} />
      </View>
    </HomeCard>
  );
}
