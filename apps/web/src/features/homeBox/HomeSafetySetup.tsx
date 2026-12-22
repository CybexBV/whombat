/**
 * The safety sensors in a Home box's Settings on the web, for owners and admins (Home API 2.59): the detectors Home
 * found with one “Add all”, each with its kind, how it is and a test with its own button; who is warned; and whether new
 * detectors are added by themselves. Home watches the ones it recognises before anyone saves this: the page then shows
 * that choice, to keep or to change. Nothing changes until it is saved, and right above Save it says that Home replaces
 * no certified detector.
 */
import type { HomeViewOptions } from '@whombat/client/home-box';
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
  type SafetyKind,
} from '@whombat/client/home-box-app';
import {
  type HomeSafetyPlace,
  useHomePeople,
  useHomeSafetyAsk,
  useHomeSafetySetup,
} from '@whombat/client/home-box-app/react';
import { CircleAlert, CircleHelp, FlaskConical, ShieldCheck, TriangleAlert, WifiOff } from 'lucide-react';
import { Fragment, useId, useState } from 'react';
import { Icon } from '../../components/Icon';
import { useHomeBase } from '../homeBoxApp/context';
import a from './HomeAlarm.module.css';
import { Choice, Choices, Lacking } from './HomeAlarmSetupSheets';
import { SAFETY_ICONS, useHomeSafetyPlace, useHomeSafetyShown } from './HomeSafety';
import c from './HomeSafety.module.css';
import hs from './Household.module.css';
import { Button, Card, More, Notice, Row, Sheet, useHouseholdOptions } from './householdParts';

type W = ReturnType<typeof homeSafetyWords>;

export function HomeSafetySetupHere() {
  const place = useHomeSafetyPlace();
  const o = useHouseholdOptions();
  return place ? <HomeSafetySetup place={place} o={o} /> : null;
}

export function HomeSafetySetup({ place, o }: { place: HomeSafetyPlace; o: HomeViewOptions }) {
  const w = homeSafetyWords(o.locale);
  const s = useHomeSafetySetup(place, o.locale);
  const { view } = useHomeSafetyShown(place, o);
  const ask = useHomeSafetyAsk(place.app, o.locale);
  const people = useHomePeople(place.app, s.may);
  /** The detector being changed, or the one Home can't name whose kind the person says. */
  const [open, setOpen] = useState<{ value: string } | { found: SafetyFound } | null>(null);
  const who = useId();
  if (!s.may && !s.setup) return null;
  const { setup, draft } = s;
  const of = (action: string, name: string) => fillWords(w.of, { action, name });
  const problems = draft ? homeSafetyDraftProblems(draft, o.locale) : [];
  const busy = s.state.status === 'saving' || !place.connected;
  const left = setup && draft ? homeSafetyFoundLeft(setup, draft) : [];
  const rows = draft ? homeSafetySetupRows(draft, view, o.locale, setup) : [];
  const editing =
    open && 'value' in open ? (draft?.sensors.find((x) => x.valueId === open.value) ?? null) : null;
  return (
    <div className={hs.root} data-home-safety-setup="">
      <Card title={w.title} data="safety-setup">
        <p className={c.quiet}>{w.lead}</p>
        {view?.reach ? (
          <Notice icon={WifiOff} tone="bad" data="safety-setup-reach">
            {view.reach}
          </Notice>
        ) : null}
        {s.error ? (
          <Notice
            icon={WifiOff}
            role="alert"
            data="safety-setup-failed"
            action={<Button onClick={s.readAgain}>{w.readAgain}</Button>}
          >
            {homeAppErrorText(s.error, o)}
          </Notice>
        ) : !setup || !draft ? (
          <Notice icon={ShieldCheck} role="status" data="safety-setup-loading">
            {w.loading}
          </Notice>
        ) : (
          <>
            {s.defaults ? (
              <Notice icon={ShieldCheck} data="safety-setup-defaults">
                {w.defaults}
              </Notice>
            ) : null}
            {left.length ? (
              <>
                <Notice
                  icon={CircleAlert}
                  tone="warn"
                  data="safety-setup-found"
                  action={
                    left.some((f) => f.kind) ? (
                      <Button primary disabled={busy} onClick={() => s.edit(homeSafetyAddAll(setup, draft))}>
                        {w.addAll}
                      </Button>
                    ) : undefined
                  }
                >
                  {w.found(left.length, { count: String(left.length) })}
                </Notice>
                {left.map((f) => (
                  <Fragment key={f.valueId}>
                    <Row
                      icon={f.kind ? SAFETY_ICONS[f.kind] : CircleHelp}
                      title={homeSafetyPlace(f)}
                      detail={f.kind ? w.kinds[f.kind] : w.choose}
                      data={`safety-found:${f.valueId}`}
                      end={
                        <Button
                          label={of(w.add, homeSafetyPlace(f))}
                          disabled={busy}
                          onClick={() =>
                            f.kind ? s.edit(homeSafetyAdd(draft, f, f.kind)) : setOpen({ found: f })
                          }
                        >
                          {w.add}
                        </Button>
                      }
                    />
                    <About
                      imitable={f.canBeImitated}
                      routines={homeSafetyRoutines(setup, f.valueId, o.locale)}
                      w={w}
                    />
                  </Fragment>
                ))}
              </>
            ) : null}
            <h3 className={a.sub}>{w.sensors}</h3>
            {rows.length ? null : <p className={a.note}>{w.noneYet}</p>}
            {rows.map((r) => (
              <Detector
                key={r.valueId}
                r={r}
                w={w}
                connected={place.connected}
                asking={ask.state.status === 'asking'}
                problem={
                  ask.state.status !== 'idle' && ask.state.status !== 'asking' && ask.state.id === r.id
                    ? ask.state.status === 'refused'
                      ? ask.state.text
                      : w.lostAnswer
                    : null
                }
                onTest={(id, on) => void ask.test(id, on)}
                onChange={() => setOpen({ value: r.valueId })}
              />
            ))}
            <Choices legend={w.people.title}>
              {HOME_SAFETY_WHO.map((x) => (
                <Choice
                  key={x}
                  type="radio"
                  name={who}
                  checked={homeSafetyWho(draft.to) === x}
                  onChange={() => s.edit(homeSafetyTo(draft, x))}
                >
                  {w.people[x]}
                </Choice>
              ))}
              {'people' in draft.to ? (
                <Persons draft={draft} people={people.data?.people ?? []} onEdit={s.edit} />
              ) : null}
            </Choices>
            <Lacking text={s.changed ? (problems.find((p) => p.at === 'to')?.text ?? null) : null} />
            <Choice
              type="checkbox"
              checked={draft.addNew}
              onChange={(addNew) => s.edit({ ...draft, addNew })}
            >
              {w.addNew}
            </Choice>
            <div className={c.save}>
              <Notice icon={CircleAlert} tone="warn" data="safety-not-certified">
                {w.notCertified}
              </Notice>
              {s.state.status === 'refused' || s.state.status === 'lost' ? (
                <Notice icon={CircleAlert} tone="bad" role="alert" data={`safety-setup-${s.state.status}`}>
                  {s.state.status === 'refused' ? s.state.text : w.lostAnswer}
                </Notice>
              ) : s.state.status === 'saved' ? (
                <Notice icon={ShieldCheck} role="status" data="safety-setup-saved">
                  {w.saved}
                </Notice>
              ) : null}
              <div className={a.actions}>
                <Button
                  primary
                  disabled={busy || !(s.changed || s.defaults) || problems.length > 0}
                  onClick={() => void s.save()}
                >
                  {s.state.status === 'saving'
                    ? w.saving
                    : s.defaults && !s.changed
                      ? w.keepDefaults
                      : w.save}
                </Button>
                {s.changed ? (
                  <Button disabled={s.state.status === 'saving'} onClick={() => s.edit(null)}>
                    {w.discard}
                  </Button>
                ) : null}
              </div>
            </div>
          </>
        )}
      </Card>
      {open && 'found' in open && draft ? (
        <KindSheet
          found={open.found}
          w={w}
          locale={o.locale}
          onPick={(kind) => {
            s.edit(homeSafetyAdd(draft, open.found, kind));
            // What it reads when it goes off is this person's to check too, so its own settings open next.
            setOpen({ value: open.found.valueId });
          }}
          onClose={() => setOpen(null)}
        />
      ) : null}
      {editing && draft ? (
        <SensorSheet
          sensor={editing}
          draft={draft}
          w={w}
          locale={o.locale}
          onEdit={s.edit}
          onClose={() => setOpen(null)}
        />
      ) : null}
    </div>
  );
}

function Persons({
  draft,
  people,
  onEdit,
}: {
  draft: HomeSafetyDraft;
  people: readonly { person: string; name: string }[];
  onEdit: (d: HomeSafetyDraft) => void;
}) {
  const chosen = 'people' in draft.to ? draft.to.people : [];
  return people.map((p) => (
    <Choice
      key={p.person}
      type="checkbox"
      checked={chosen.includes(p.person)}
      onChange={(on) => onEdit(homeSafetyPerson(draft, p.person, on))}
    >
      {p.name}
    </Choice>
  ));
}

function Detector({
  r,
  w,
  connected,
  asking,
  problem,
  onTest,
  onChange,
}: {
  r: ReturnType<typeof homeSafetySetupRows>[number];
  w: W;
  connected: boolean;
  asking: boolean;
  problem: string | null;
  onTest: (id: string, on: boolean) => void;
  onChange: () => void;
}) {
  const of = (action: string) => fillWords(w.of, { action, name: r.name });
  const testing = r.live?.testing ?? null;
  const { id, live } = r;
  return (
    <div className={a.group} data-home-safety-detector={r.valueId}>
      <Row
        icon={SAFETY_ICONS[r.kind]}
        tone={live?.look || r.goingOff ? 'amber' : live ? 'sage' : null}
        title={r.name}
        detail={r.detail}
        data={`safety-sensor:${r.valueId}`}
      />
      {live?.unheard ? (
        <div className={a.under} data-home-safety-unheard="">
          <p className={a.note}>{live.unheard}</p>
        </div>
      ) : null}
      <About imitable={r.imitable} routines={r.routines} w={w} />
      <div className={a.under}>
        {live?.testDue ? <p className={a.note}>{w.testDue}</p> : null}
        {testing ? (
          <Notice icon={FlaskConical} role="status" data="safety-testing">
            {testing.passed ?? `${testing.line} ${w.test.real}`}
          </Notice>
        ) : null}
        {r.goingOff && !testing ? <p className={a.problem}>{w.refused.going_off}</p> : null}
        <Lacking text={problem} />
        <div className={a.actions}>
          {id && !r.goingOff ? (
            <Button
              label={of(testing ? w.test.stop : w.test.go)}
              disabled={asking || !connected}
              onClick={() => onTest(id, !testing)}
            >
              {testing ? w.test.stop : w.test.go}
            </Button>
          ) : null}
          {r.goingOff ? null : (
            <Button label={of(w.change)} onClick={onChange}>
              {w.change}
            </Button>
          )}
        </div>
      </div>
    </div>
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
  const base = useHomeBase();
  if (!imitable && !routines.length) return null;
  return (
    <div className={a.under} data-home-safety-about="">
      {imitable ? (
        <p className={c.imitable} data-home-safety-imitable="">
          <Icon icon={TriangleAlert} size={16} />
          {w.imitable}
        </p>
      ) : null}
      {routines.map((r) => (
        <div key={r.rule} data-home-safety-routine={r.rule}>
          <p className={a.note}>{r.text}</p>
          <More href={`${base}/automations/${encodeURIComponent(r.rule)}`}>{w.openRoutine}</More>
        </div>
      ))}
    </div>
  );
}

function KindSheet({
  found,
  w,
  locale,
  onPick,
  onClose,
}: {
  found: SafetyFound;
  w: W;
  locale: string | null | undefined;
  onPick: (kind: SafetyKind) => void;
  onClose: () => void;
}) {
  return (
    <Sheet
      open
      onClose={onClose}
      title={homeSafetyPlace(found)}
      data="safety-kind"
      actions={<Button onClick={onClose}>{w.cancel}</Button>}
    >
      <p className={a.note}>{w.choose}</p>
      {homeSafetyKinds(locale).map((k) => (
        <Row key={k.kind} icon={SAFETY_ICONS[k.kind]} title={k.label} onClick={() => onPick(k.kind)} />
      ))}
    </Sheet>
  );
}

function SensorSheet({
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
  locale: string | null | undefined;
  onEdit: (d: HomeSafetyDraft) => void;
  onClose: () => void;
}) {
  const names = { kind: useId(), active: useId(), silence: useId() };
  const edit = (change: Parameters<typeof homeSafetyEdit>[2]) =>
    onEdit(homeSafetyEdit(draft, sensor.valueId, change));
  const readings = homeSafetyActiveChoices(sensor.active, locale);
  return (
    <Sheet
      open
      onClose={onClose}
      title={sensor.name.trim() || w.kinds[sensor.kind]}
      data="safety-sensor"
      actions={
        <>
          <Button
            onClick={() => {
              onEdit(homeSafetyRemove(draft, sensor.valueId));
              onClose();
            }}
          >
            {w.remove}
          </Button>
          <Button primary onClick={onClose}>
            {w.done}
          </Button>
        </>
      }
    >
      <label className={a.field}>
        {w.name}
        <input value={sensor.name} maxLength={80} onChange={(e) => edit({ name: e.currentTarget.value })} />
      </label>
      <Lacking text={sensor.name.trim() ? null : w.pickName} />
      <Choices legend={w.choose}>
        {homeSafetyKinds(locale).map((k) => (
          <Choice
            key={k.kind}
            type="radio"
            name={names.kind}
            checked={sensor.kind === k.kind}
            onChange={() => edit({ kind: k.kind })}
          >
            {k.label}
          </Choice>
        ))}
      </Choices>
      {readings.length ? (
        <Choices legend={w.goesOff}>
          {readings.map((x) => (
            <Choice
              key={x.key}
              type="radio"
              name={names.active}
              checked={x.chosen}
              onChange={() => edit({ active: x.active })}
            >
              {x.label}
            </Choice>
          ))}
        </Choices>
      ) : null}
      <Choices legend={w.silence}>
        {homeSafetySilenceChoices(sensor.silentAfterS, locale).map((x) => (
          <Choice
            key={String(x.value)}
            type="radio"
            name={names.silence}
            checked={x.chosen}
            onChange={() => edit({ silentAfterS: x.value })}
          >
            {x.label}
          </Choice>
        ))}
      </Choices>
      <p className={a.note}>{w.removeLine}</p>
    </Sheet>
  );
}
