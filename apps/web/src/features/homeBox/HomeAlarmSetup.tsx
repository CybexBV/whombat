/**
 * The alarm setup in a Home box's Settings on the web, for its owner (Home API 2.34, `alarm.setup`): on the home network
 * or the box's own Link only. The owner starts an alarm from scratch or changes the saved one: partitions with their
 * modes, delays, behaviour after a trigger and who hears of incidents; zones with their modes, tamper input and
 * silence; sirens and what they sound for; locks and gates from scratch (`HomeAlarmSetupAccess.tsx`); and each
 * person's rights, every right its own. What is still to add is said apart from what is wrong. Home reviews the change
 * exactly as a save will and the owner saves it,
 * always switched off; undo previews going back once. The saved setup rehearses in shadow or is switched off. Nothing
 * here connects an output: no siren, lock or gate is ever driven. From 2.59 the setup has more parts
 * (`HomeAlarmSetupMore.tsx`), and the steps to a live alarm open in its place (`HomeAlarmSteps.tsx`), the only way to
 * one. Every change names the revision the owner saw; a
 * refusal or a lost answer reads the setup again and nothing is sent again by itself.
 */
import type { HomeViewOptions } from '@whombat/client/home-box';
import {
  ALARM_MODES,
  ALARM_ZONE_TYPES,
  type AlarmMode,
  type AlarmZoneType,
  fillWords,
  HOME_ALARM_BOUNDS,
  type HomeAlarmDraft,
  type HomeAlarmRight,
  type HomeAlarmValueChoice,
  type HomeAlarmWords,
  homeAlarmAccess,
  homeAlarmAddPartition,
  homeAlarmAddSiren,
  homeAlarmAddSounder,
  homeAlarmAddZone,
  homeAlarmClock,
  homeAlarmDraftChanged,
  homeAlarmDraftOf,
  homeAlarmDraftProblems,
  homeAlarmFitText,
  homeAlarmGrantRemove,
  homeAlarmGrantSet,
  homeAlarmGuardsOn,
  homeAlarmLiveWords,
  homeAlarmPartitionSet,
  homeAlarmPreviewView,
  homeAlarmRemove,
  homeAlarmSetupRefusalText,
  homeAlarmSetupView,
  homeAlarmWords,
  homeAlarmZoneSet,
  homeAppErrorText,
} from '@whombat/client/home-box-app';
import {
  type HomeAlarmSetupChange,
  useHomeAlarm,
  useHomeAlarmPick,
  useHomeAlarmSetup,
  useHomeAlarmSetupChange,
  useHomePeople,
} from '@whombat/client/home-box-app/react';
import {
  CircleAlert,
  Fence,
  LockKeyhole,
  Power,
  Radar,
  Shield,
  Siren,
  Undo2,
  Unplug,
  UserRound,
  WifiOff,
} from 'lucide-react';
import { type ReactNode, useEffect, useId, useMemo, useState } from 'react';
import { type HomeAlarmPlace, useHomeAlarmPlace } from './HomeAlarm';
import a from './HomeAlarm.module.css';
import { AccessSheet } from './HomeAlarmSetupAccess';
import { MoreParts, PartitionLive, PersonCode, SounderSheet } from './HomeAlarmSetupMore';
import { PartitionMore, SirenSheet, WholeField, ZoneSheet } from './HomeAlarmSetupSheets';
import { HomeAlarmSteps } from './HomeAlarmSteps';
import hs from './Household.module.css';
import {
  Announcer,
  Button,
  Card,
  MoreButton,
  Notice,
  Row,
  Sheet,
  Tag,
  useAnnouncer,
  useHouseholdOptions,
} from './householdParts';

/** The alarm setup in the open Home box's Settings, for its owner, from 2.34. */
export function HomeAlarmSetupHere() {
  const place = useHomeAlarmPlace();
  const o = useHouseholdOptions();
  return place ? <HomeAlarmSetup key={place.box} place={place} o={o} /> : null;
}

type Open =
  | { kind: 'partition'; id: string | null }
  | { kind: 'zone' }
  | { kind: 'siren' }
  | { kind: 'sounder' }
  | { kind: 'sounderEdit'; id: string }
  | { kind: 'steps' }
  | { kind: 'zoneEdit'; id: string }
  | { kind: 'sirenEdit'; id: string }
  /** A lock or gate to change, or null for a new one. */
  | { kind: 'access'; id: string | null }
  | { kind: 'rights'; person: string }
  | { kind: 'review' };

/** What a change says, once, as the card's notice. */
function changeText(s: HomeAlarmSetupChange, o: HomeViewOptions) {
  const w = homeAlarmWords(o.locale).setup;
  switch (s.status) {
    case 'saved':
      return { alert: false, text: w.saved[s.change] };
    case 'switched':
      return { alert: false, text: w.switched[s.operation] };
    case 'refused':
      return { alert: true, text: homeAlarmSetupRefusalText(s.why, o) };
    case 'lost':
      return { alert: true, text: w.lost };
    case 'failed':
      return { alert: true, text: homeAppErrorText(s.error, o) };
    default:
      return null;
  }
}

export function HomeAlarmSetup({ place, o }: { place: HomeAlarmPlace; o: HomeViewOptions }) {
  const w = useMemo(() => homeAlarmWords(o.locale), [o.locale]);
  const ws = w.setup;
  const access = homeAlarmAccess(place.version, place);
  const shown = access.view === 'shown' && access.owner;
  const may = access.view === 'shown' && access.setup;
  const more = access.view === 'shown' && access.more;
  const wl = homeAlarmLiveWords(o.locale);
  // How far Home trusts each saved sensor comes with the alarm's own answer.
  const alarm = useHomeAlarm(place.app, { ...place, enabled: shown && may && more });
  const read = useHomeAlarmSetup(place.app, shown && may);
  const people = useHomePeople(place.app, shown && may);
  const change = useHomeAlarmSetupChange(place.app, { box: place.box, session: place.session });
  const [draft, setDraft] = useState<HomeAlarmDraft | null>(null);
  const [open, setOpen] = useState<Open | null>(null);
  const { said, say } = useAnnouncer();
  // Another person or role: their draft and anything open go with them.
  const who = `${place.person ?? ''}|${place.role ?? ''}`;
  // biome-ignore lint/correctness/useExhaustiveDependencies: only who asks matters here
  useEffect(() => {
    setDraft(null);
    setOpen(null);
  }, [who]);
  const st = change.state;
  // biome-ignore lint/correctness/useExhaustiveDependencies: each outcome once
  useEffect(() => {
    if (st.status === 'saved') {
      setDraft(null);
      setOpen(null);
    }
    if (st.status === 'preview') setOpen({ kind: 'review' });
    const t = changeText(st, o);
    if (t && !t.alert) say(t.text);
  }, [st]);
  const list = useMemo(
    () => (people.data?.people ?? []).map((p) => ({ person: p.person, name: p.name })),
    [people.data],
  );
  const names = useMemo(() => new Map(list.map((p) => [p.person, p.name])), [list]);
  const saved = read.setup?.setup ?? null;
  const current = draft ?? saved;
  const view = useMemo(
    () => (current ? homeAlarmSetupView(current, list, o, more) : null),
    [current, list, o, more],
  );
  if (!shown) return null;

  const changed = homeAlarmDraftChanged(saved, draft);
  const problems = draft && changed ? homeAlarmDraftProblems(draft, names, o) : [];
  const gaps = problems.filter((p) => p.kind === 'gap');
  const wrong = problems.filter((p) => p.kind === 'invalid');
  const outcome = changeText(change.state, o);
  const busy = change.sending || !access.connected;
  // Each edit sets aside what the last change said; a draft held back to the saved setup is no draft.
  const edit = (next: HomeAlarmDraft | null) => {
    change.dismiss();
    // After the siren every partition guards on: no app sends anything else any more.
    setDraft(next && more ? homeAlarmGuardsOn(next) : next);
  };
  const setup = read.setup;
  const operation = setup?.operation ?? 'off';
  const live = operation === 'live';
  const zones = alarm.status?.status === 'alarm' ? alarm.status.zones : [];
  if (open?.kind === 'steps')
    return (
      <div className={hs.root} data-home-alarm-setup="steps">
        <HomeAlarmSteps
          place={place}
          access={access}
          setup={saved}
          people={names}
          onFix={(part) =>
            setOpen(
              !part
                ? null
                : part.kind === 'person'
                  ? { kind: 'rights', person: part.id }
                  : part.kind === 'zone'
                    ? { kind: 'zoneEdit', id: part.id }
                    : part.kind === 'siren'
                      ? { kind: 'sirenEdit', id: part.id }
                      : part.kind === 'sounder'
                        ? { kind: 'sounderEdit', id: part.id }
                        : part.kind === 'partition'
                          ? { kind: 'partition', id: part.id }
                          : null,
            )
          }
          onClose={() => setOpen(null)}
          o={o}
        />
      </div>
    );
  return (
    // In Settings as the household cards are: in the household's own box, so its type and narrow layout apply.
    <div className={hs.root} data-home-alarm-setup="">
      <Card
        title={ws.title}
        data="alarm-setup"
        extra={live ? <Tag tone="sage">{wl.tag.on}</Tag> : <Tag tone="lilac">{w.rehearsal.tag}</Tag>}
      >
        <Notice icon={Unplug} data="alarm-setup-rehearsal">
          {live ? wl.lead.live : operation === 'shadow' ? w.rehearsal.shadow : w.rehearsal.off}
        </Notice>
        {!access.connected ? (
          <Notice icon={WifiOff} role="status" data="alarm-setup-offline">
            {ws.offline}
          </Notice>
        ) : !may ? (
          <Notice icon={Shield} data="alarm-setup-route">
            {ws.route}
          </Notice>
        ) : null}
        {outcome && open?.kind !== 'review' ? (
          <div role={outcome.alert ? 'alert' : undefined} data-alarm-setup-outcome={change.state.status}>
            <Notice icon={outcome.alert ? CircleAlert : Unplug}>{outcome.text}</Notice>
          </div>
        ) : null}
        {!may ? null : read.error ? (
          <Notice
            icon={WifiOff}
            role="alert"
            data="alarm-setup-failed"
            action={<Button onClick={read.readAgain}>{w.readAgain}</Button>}
          >
            {homeAppErrorText(read.error, o)}
          </Notice>
        ) : !setup ? (
          <Notice icon={Unplug} role="status" data="alarm-setup-loading">
            {ws.loading}
          </Notice>
        ) : (
          <>
            {setup.setup ? (
              <Row
                icon={Power}
                tone={operation === 'off' ? null : 'sage'}
                title={live ? wl.tag.on : operation === 'shadow' ? ws.shadow : ws.off}
                detail={
                  setup.savedAt
                    ? fillWords(ws.savedAt, { time: homeAlarmClock(setup.savedAt, o) })
                    : undefined
                }
                data="alarm-operation"
                end={
                  !changed && setup.digest ? (
                    <Button
                      disabled={busy}
                      onClick={() =>
                        void change.operation(
                          setup.revision,
                          setup.digest as string,
                          operation === 'off' ? 'shadow' : 'off',
                        )
                      }
                    >
                      {change.state.status === 'sending' && change.state.kind === 'operation'
                        ? ws.switching
                        : operation === 'off'
                          ? ws.toShadow
                          : ws.toOff}
                    </Button>
                  ) : undefined
                }
              />
            ) : null}
            {more && setup.setup && !changed && operation !== 'off' ? (
              <div className={a.actions}>
                <Button disabled={!access.connected} onClick={() => setOpen({ kind: 'steps' })}>
                  {wl.steps.see}
                </Button>
              </div>
            ) : null}
            {!view ? (
              <Notice
                icon={Unplug}
                data="alarm-setup-none"
                action={
                  <Button primary disabled={busy} onClick={() => setOpen({ kind: 'partition', id: null })}>
                    {ws.start}
                  </Button>
                }
              >
                {ws.none}
              </Notice>
            ) : (
              <SetupParts
                view={view}
                w={w}
                fit={(id) => {
                  const z = zones.find((x) => x.id === id);
                  return z ? homeAlarmFitText(z, o) : null;
                }}
                more={
                  more ? (
                    <MoreParts
                      place={place}
                      current={current as HomeAlarmDraft}
                      busy={busy}
                      onAddSounder={() => setOpen({ kind: 'sounder' })}
                      onSounder={(id) => setOpen({ kind: 'sounderEdit', id })}
                      onEdit={edit}
                      o={o}
                    />
                  ) : null
                }
                busy={busy}
                current={current as HomeAlarmDraft}
                onOpen={setOpen}
                onEdit={edit}
              />
            )}
            {changed ? (
              <div data-alarm-setup-draft="">
                <Notice icon={CircleAlert} data="alarm-setup-changed">
                  {ws.draft}
                </Notice>
                {live ? (
                  <Notice icon={CircleAlert} tone="bad" data="alarm-setup-goes-off">
                    {wl.changed}
                  </Notice>
                ) : null}
                {gaps.length ? (
                  <>
                    <h3 className={a.label}>{ws.toAdd}</h3>
                    <ul className={`${a.list} ${a.note}`} data-alarm-setup-gaps="">
                      {gaps.map((p) => (
                        <li key={p.key}>{p.text}</li>
                      ))}
                    </ul>
                  </>
                ) : null}
                {wrong.length ? (
                  <>
                    <h3 className={a.label}>{ws.fix}</h3>
                    <ul className={`${a.list} ${a.problem}`} data-alarm-setup-problems="">
                      {wrong.map((p) => (
                        <li key={p.key}>{p.text}</li>
                      ))}
                    </ul>
                  </>
                ) : null}
                <div className={a.actions}>
                  <Button
                    primary
                    disabled={busy || problems.some((p) => p.blocks)}
                    onClick={() => void change.preview(setup.revision, draft)}
                  >
                    {change.state.status === 'sending' && change.state.kind === 'preview'
                      ? ws.reviewing
                      : ws.review}
                  </Button>
                  <Button disabled={change.sending} onClick={() => edit(null)}>
                    {ws.discard}
                  </Button>
                </div>
              </div>
            ) : setup.undo ? (
              <div className={a.actions} data-alarm-setup-undo="">
                <Button
                  icon={Undo2}
                  disabled={busy}
                  onClick={() => void change.preview(setup.revision, null)}
                >
                  {ws.undo}
                </Button>
                <p className={a.note}>{ws.undoLine[setup.undo.to]}</p>
              </div>
            ) : null}
          </>
        )}
      </Card>
      {open?.kind === 'partition' ? (
        <PartitionSheet
          id={open.id}
          current={current}
          w={w}
          live={more ? { locale: o.locale } : null}
          onEdit={edit}
          onClose={() => setOpen(null)}
        />
      ) : null}
      {open?.kind === 'sounderEdit' && current ? (
        <SounderSheet id={open.id} current={current} onEdit={edit} onClose={() => setOpen(null)} o={o} />
      ) : null}
      {(open?.kind === 'zone' || open?.kind === 'siren' || open?.kind === 'sounder') && current ? (
        <PickSheet
          kind={open.kind}
          more={more}
          place={place}
          current={current}
          w={w}
          o={o}
          onEdit={edit}
          onClose={() => setOpen(null)}
        />
      ) : null}
      {open?.kind === 'access' && current ? (
        <AccessSheet
          id={open.id}
          place={place}
          current={current}
          w={w}
          o={o}
          onEdit={edit}
          onClose={() => setOpen(null)}
        />
      ) : null}
      {open?.kind === 'zoneEdit' && current ? (
        <ZoneSheet
          id={open.id}
          more={more}
          place={place}
          current={current}
          w={w}
          o={o}
          onEdit={edit}
          onClose={() => setOpen(null)}
        />
      ) : null}
      {open?.kind === 'sirenEdit' && current ? (
        <SirenSheet id={open.id} current={current} w={w} onEdit={edit} onClose={() => setOpen(null)} />
      ) : null}
      {open?.kind === 'rights' && current && view ? (
        <RightsSheet
          person={open.person}
          name={view.people.find((p) => p.person === open.person)?.name ?? ws.rights.gone}
          current={current}
          w={w}
          code={
            more ? (
              <PersonCode
                place={place}
                person={open.person}
                name={names.get(open.person) ?? ws.rights.gone}
                o={o}
              />
            ) : null
          }
          onEdit={edit}
          onClose={() => setOpen(null)}
        />
      ) : null}
      <ReviewSheet
        note={live ? wl.changed : null}
        open={open?.kind === 'review'}
        change={change}
        saved={saved}
        names={names}
        w={w}
        o={o}
        onClose={() => {
          change.dismiss();
          setOpen(null);
        }}
      />
      <Announcer said={said} />
    </div>
  );
}

function SetupParts({
  view,
  w,
  busy,
  current,
  fit,
  more,
  onOpen,
  onEdit,
}: {
  /** From 2.59: how far Home trusts a saved sensor. */
  fit: (zone: string) => string | null;
  /** From 2.59: the parts after the sirens. */
  more: ReactNode;
  view: ReturnType<typeof homeAlarmSetupView>;
  w: HomeAlarmWords;
  busy: boolean;
  current: HomeAlarmDraft;
  onOpen: (open: Open) => void;
  onEdit: (draft: HomeAlarmDraft) => void;
}) {
  const ws = w.setup;
  const of = (action: string, name: string) => fillWords(ws.of, { action, name });
  return (
    <>
      <h3 className={a.sub}>{ws.partitions}</h3>
      {view.partitions.map((p) => (
        <div key={p.id} className={a.group}>
          <Row
            icon={Shield}
            title={p.name}
            detail={p.detail}
            data={`alarm-setup-partition:${p.id}`}
            end={
              <Button label={of(ws.change, p.name)} onClick={() => onOpen({ kind: 'partition', id: p.id })}>
                {ws.change}
              </Button>
            }
          />
          <ul className={`${a.list} ${a.under}`}>
            {[...p.delays, ...p.settings.filter((t) => t === ws.partitionMore.guardsOn)].map((t) => (
              <li key={t} className={a.note}>
                {t}
              </li>
            ))}
          </ul>
        </div>
      ))}
      {view.partitions.length < HOME_ALARM_BOUNDS.partitionsMax ? (
        <MoreButton onClick={() => onOpen({ kind: 'partition', id: null })} disabled={busy}>
          {ws.add.partition}
        </MoreButton>
      ) : null}
      <h3 className={a.sub}>{ws.zones}</h3>
      {view.zones.map((z) => {
        const zone = current.zones.find((x) => x.id === z.id);
        // Its two buttons go under it, where long words and large text can wrap.
        return (
          <div key={z.id} className={a.group}>
            <Row
              icon={Radar}
              title={z.name}
              detail={[z.detail, fit(z.id)].filter(Boolean).join(' · ')}
              data={`alarm-setup-zone:${z.id}`}
            />
            <div className={`${a.under} ${a.actions}`}>
              <Button label={of(ws.change, z.name)} onClick={() => onOpen({ kind: 'zoneEdit', id: z.id })}>
                {ws.change}
              </Button>
              {zone && zone.type !== 'day24' ? (
                <Button
                  label={of(zone.bypassable ? ws.notBypassable : ws.bypassable, z.name)}
                  onClick={() => onEdit(homeAlarmZoneSet(current, z.id, !zone.bypassable))}
                >
                  {zone.bypassable ? ws.notBypassable : ws.bypassable}
                </Button>
              ) : null}
              <Button
                label={of(ws.remove, z.name)}
                onClick={() => onEdit(homeAlarmRemove(current, 'zone', z.id))}
              >
                {ws.remove}
              </Button>
            </div>
          </div>
        );
      })}
      {view.partitions.length && view.zones.length < HOME_ALARM_BOUNDS.zonesMax ? (
        <MoreButton onClick={() => onOpen({ kind: 'zone' })} disabled={busy}>
          {ws.add.zone}
        </MoreButton>
      ) : null}
      <h3 className={a.sub}>{ws.sirens}</h3>
      {view.sirens.map((r) => (
        <Row
          key={r.id}
          icon={Siren}
          title={r.name}
          detail={r.detail}
          data={`alarm-setup-siren:${r.id}`}
          end={
            <Button label={of(ws.change, r.name)} onClick={() => onOpen({ kind: 'sirenEdit', id: r.id })}>
              {ws.change}
            </Button>
          }
        />
      ))}
      {view.partitions.length && view.sirens.length < HOME_ALARM_BOUNDS.sirensMax ? (
        <MoreButton onClick={() => onOpen({ kind: 'siren' })} disabled={busy}>
          {ws.add.siren}
        </MoreButton>
      ) : null}
      {more}
      {/* From 2.59 a door is the home's own: the alarm's list only shows while an old setup still has one. */}
      {more && !view.access.length ? null : <h3 className={a.sub}>{ws.access}</h3>}
      {view.access.map((d) => (
        <Row
          key={d.id}
          icon={current.access.find((x) => x.id === d.id)?.kind === 'gate' ? Fence : LockKeyhole}
          title={d.name}
          detail={d.detail}
          data={`alarm-setup-access:${d.id}`}
          end={
            <Button label={of(ws.change, d.name)} onClick={() => onOpen({ kind: 'access', id: d.id })}>
              {ws.change}
            </Button>
          }
        />
      ))}
      {!more && view.access.length < HOME_ALARM_BOUNDS.accessMax ? (
        <MoreButton onClick={() => onOpen({ kind: 'access', id: null })} disabled={busy}>
          {ws.add.access}
        </MoreButton>
      ) : null}
      <h3 className={a.sub}>{ws.people}</h3>
      <p className={a.note}>{ws.rights.line}</p>
      {view.people.map((p) => (
        <Row
          key={p.person}
          icon={UserRound}
          tone={p.gone ? 'amber' : null}
          title={p.name}
          detail={p.detail}
          data={`alarm-setup-person:${p.person}`}
          end={
            <Button
              label={fillWords(ws.rights.title, { name: p.name })}
              onClick={() => onOpen({ kind: 'rights', person: p.person })}
            >
              {ws.change}
            </Button>
          }
        />
      ))}
    </>
  );
}

function PartitionSheet({
  id,
  current,
  w,
  live,
  onEdit,
  onClose,
}: {
  id: string | null;
  current: HomeAlarmDraft | null;
  w: HomeAlarmWords;
  /** From 2.59: the proof, panic and automations. */
  live: { locale: string | null | undefined } | null;
  onEdit: (draft: HomeAlarmDraft) => void;
  onClose: () => void;
}) {
  const ws = w.setup;
  const legend = useId();
  const [name, setName] = useState(current?.partitions.length ? '' : ws.newPartition.firstName);
  const [modes, setModes] = useState<readonly AlarmMode[]>([]);
  const [tried, setTried] = useState(false);
  const p = id && current ? current.partitions.find((x) => x.id === id) : null;
  if (id && !p) return null;
  if (!p) {
    const missing = { name: !name.trim(), modes: modes.length === 0 };
    return (
      <Sheet
        open
        onClose={onClose}
        title={ws.newPartition.title}
        data="alarm-setup-partition"
        actions={
          <>
            <Button onClick={onClose}>{ws.cancel}</Button>
            <Button
              primary
              onClick={() => {
                setTried(true);
                if (missing.name || missing.modes) return;
                onEdit(homeAlarmAddPartition(current, name, modes));
                onClose();
              }}
            >
              {ws.add.add}
            </Button>
          </>
        }
      >
        <label className={a.field}>
          {ws.name}
          <input value={name} maxLength={48} onChange={(e) => setName(e.currentTarget.value)} />
        </label>
        {tried && missing.name ? (
          <p className={a.problem} role="alert">
            {ws.newPartition.chooseName}
          </p>
        ) : null}
        <fieldset className={a.fields} aria-labelledby={legend}>
          <legend id={legend} className={a.legend}>
            {ws.modes}
          </legend>
          {ALARM_MODES.map((m) => (
            <label key={m} className={a.option}>
              <input
                type="checkbox"
                checked={modes.includes(m)}
                onChange={(e) => {
                  const on = e.currentTarget.checked;
                  setModes((all) => (on ? [...all, m] : all.filter((x) => x !== m)));
                }}
              />
              {w.modes[m]}
            </label>
          ))}
        </fieldset>
        {tried && missing.modes ? (
          <p className={a.problem} role="alert">
            {ws.newPartition.chooseMode}
          </p>
        ) : null}
        <p className={a.note}>{w.rehearsal.off}</p>
      </Sheet>
    );
  }
  const draft = current as HomeAlarmDraft;
  return (
    <Sheet
      open
      onClose={onClose}
      title={p.name}
      data="alarm-setup-partition"
      actions={
        <>
          <Button
            onClick={() => {
              onEdit(homeAlarmRemove(draft, 'partition', p.id));
              onClose();
            }}
          >
            {ws.remove}
          </Button>
          <Button primary onClick={onClose}>
            {ws.done}
          </Button>
        </>
      }
    >
      {p.modes.map((m) => {
        const d = p.delays[m];
        if (!d) return null;
        return (
          <fieldset key={m} className={a.fields}>
            <legend className={a.legend}>{w.modes[m]}</legend>
            <div className={a.numbers}>
              {(['exitS', 'entryS', 'sirenS'] as const).map((k) => (
                <WholeField
                  key={k}
                  label={ws[k]}
                  value={d[k]}
                  onValue={(n) =>
                    n !== null &&
                    onEdit(homeAlarmPartitionSet(draft, p.id, { mode: m, delay: k, seconds: n }))
                  }
                />
              ))}
            </div>
          </fieldset>
        );
      })}
      <WholeField
        label={ws.maxBypass}
        value={p.maxBypass}
        onValue={(n) => n !== null && onEdit(homeAlarmPartitionSet(draft, p.id, { maxBypass: n }))}
      />
      <label className={a.option}>
        <input
          type="checkbox"
          checked={p.remoteDisarm}
          onChange={(e) =>
            onEdit(homeAlarmPartitionSet(draft, p.id, { remoteDisarm: e.currentTarget.checked }))
          }
        />
        {ws.remoteDisarm}
      </label>
      {live ? <PartitionLive id={p.id} current={draft} onEdit={onEdit} locale={live.locale} /> : null}
      <PartitionMore id={p.id} current={draft} w={w} guardsOn={live !== null} onEdit={onEdit} />
    </Sheet>
  );
}

function PickSheet({
  kind,
  more,
  place,
  current,
  w,
  o,
  onEdit,
  onClose,
}: {
  kind: 'zone' | 'siren' | 'sounder';
  /** From 2.59: the sensors as Home judged them. */
  more: boolean;
  place: HomeAlarmPlace;
  current: HomeAlarmDraft;
  w: HomeAlarmWords;
  o: HomeViewOptions;
  onEdit: (draft: HomeAlarmDraft) => void;
  onClose: () => void;
}) {
  const ws = w.setup;
  const wl = homeAlarmLiveWords(o.locale).setup;
  const list = useHomeAlarmPick(place.app, kind === 'zone' ? 'zone' : 'siren', more, current, o);
  const { choices } = list;
  const one = current.partitions.length === 1 ? (current.partitions[0]?.id ?? null) : null;
  const [partition, setPartition] = useState<string | null>(one);
  const [type, setType] = useState<AlarmZoneType | null>(null);
  const [value, setValue] = useState<HomeAlarmValueChoice | null>(null);
  const [name, setName] = useState('');
  const [tried, setTried] = useState(false);
  const ids = { part: useId(), type: useId(), value: useId() };
  const missing = {
    partition: kind === 'zone' && !partition,
    type: kind === 'zone' && !type,
    value: !value,
    name: !name.trim(),
  };
  const add = () => {
    setTried(true);
    if (!value || missing.name || missing.partition || missing.type) return;
    onEdit(
      kind === 'zone'
        ? homeAlarmAddZone(current, {
            partition: partition as string,
            name,
            type: type as AlarmZoneType,
            value,
          })
        : kind === 'siren'
          ? homeAlarmAddSiren(current, { name, value })
          : homeAlarmAddSounder(current, { name, value }),
    );
    onClose();
  };
  const problem = (text: string) => (
    <p className={a.problem} role="alert">
      {text}
    </p>
  );
  return (
    <Sheet
      open
      onClose={onClose}
      title={kind === 'zone' ? ws.pick.zoneTitle : kind === 'siren' ? ws.pick.sirenTitle : wl.sounderAdd}
      data={`alarm-setup-pick-${kind}`}
      actions={
        <>
          <Button onClick={onClose}>{ws.cancel}</Button>
          <Button primary onClick={add}>
            {ws.add.add}
          </Button>
        </>
      }
    >
      <p className={a.note}>
        {kind === 'zone'
          ? more
            ? wl.pickLead
            : ws.pick.lead
          : kind === 'siren'
            ? ws.pick.sirenLead
            : wl.sounderLead}
      </p>
      <fieldset className={a.fields} aria-labelledby={ids.value}>
        <legend id={ids.value} className={a.legend}>
          {kind === 'zone' ? ws.zones : kind === 'siren' ? ws.sirens : wl.sounders}
        </legend>
        {list.problem ? (
          <p className={a.problem}>{list.problem}</p>
        ) : !choices ? (
          <p className={a.note}>{ws.pick.loading}</p>
        ) : choices.length === 0 ? (
          <p className={a.note}>{ws.pick.none}</p>
        ) : (
          choices.map((c) => (
            <label key={c.valueId} className={a.option}>
              <input
                type="radio"
                name={`${ids.value}-value`}
                checked={value?.valueId === c.valueId}
                onChange={() => {
                  setValue(c);
                  if (!name.trim()) setName(c.label.slice(0, 48));
                }}
              />
              <span>
                {c.label}
                <span className={`${a.note} ${a.muted}`}>
                  {' · '}
                  {[c.room, ws.senses[c.sense]].filter(Boolean).join(' · ')}
                  {c.sensor ? (
                    <>
                      <br />
                      {homeAlarmFitText({ fit: c.sensor.fit ?? undefined, fitWhy: c.sensor.why }, o)}
                    </>
                  ) : null}
                </span>
              </span>
            </label>
          ))
        )}
        {list.hasMore ? (
          <MoreButton onClick={list.readMore} disabled={list.readingMore}>
            {ws.pick.more}
          </MoreButton>
        ) : null}
      </fieldset>
      {list.never.length ? (
        <div data-alarm-setup-never="">
          <h4 className={a.legend}>{wl.nevers}</h4>
          {list.never.map((n) => (
            <p key={n.valueId} className={a.note}>
              <strong>{n.label}</strong>
              <br />
              {n.why}
            </p>
          ))}
        </div>
      ) : null}
      {tried && missing.value ? problem(ws.pick.choose) : null}
      <label className={a.field}>
        {ws.name}
        <input value={name} maxLength={48} onChange={(e) => setName(e.currentTarget.value)} />
      </label>
      {tried && missing.name ? problem(ws.newPartition.chooseName) : null}
      {kind === 'zone' ? (
        <>
          {current.partitions.length > 1 ? (
            <fieldset className={a.fields} aria-labelledby={ids.part}>
              <legend id={ids.part} className={a.legend}>
                {ws.partition}
              </legend>
              {current.partitions.map((p) => (
                <label key={p.id} className={a.option}>
                  <input
                    type="radio"
                    name={`${ids.part}-partition`}
                    checked={partition === p.id}
                    onChange={() => setPartition(p.id)}
                  />
                  {p.name}
                </label>
              ))}
            </fieldset>
          ) : null}
          {tried && missing.partition ? problem(ws.pick.choosePartition) : null}
          <fieldset className={a.fields} aria-labelledby={ids.type}>
            <legend id={ids.type} className={a.legend}>
              {ws.type}
            </legend>
            {ALARM_ZONE_TYPES.map((t) => (
              <label key={t} className={a.option}>
                <input
                  type="radio"
                  name={`${ids.type}-type`}
                  checked={type === t}
                  onChange={() => setType(t)}
                />
                {ws.zoneTypes[t]}
              </label>
            ))}
          </fieldset>
          {tried && missing.type ? problem(ws.pick.chooseType) : null}
        </>
      ) : null}
    </Sheet>
  );
}

function RightsSheet({
  person,
  name,
  current,
  w,
  code,
  onEdit,
  onClose,
}: {
  person: string;
  name: string;
  /** From 2.59: whether they have a code, and taking it away. */
  code: ReactNode;
  current: HomeAlarmDraft;
  w: HomeAlarmWords;
  onEdit: (draft: HomeAlarmDraft) => void;
  onClose: () => void;
}) {
  const ws = w.setup;
  const grant = current.grants.find((g) => g.person === person) ?? {
    person,
    arm: [],
    disarm: [],
    access: [],
  };
  const set = (right: HomeAlarmRight, id: string, on: boolean) =>
    onEdit(homeAlarmGrantSet(current, person, right, id, on));
  const group = (right: HomeAlarmRight, legend: string, items: readonly { id: string; name: string }[]) =>
    items.length ? (
      <fieldset className={a.fields}>
        <legend className={a.legend}>{legend}</legend>
        {items.map((it) => (
          <label key={it.id} className={a.option}>
            <input
              type="checkbox"
              checked={grant[right].includes(it.id)}
              onChange={(e) => set(right, it.id, e.currentTarget.checked)}
            />
            {it.name}
          </label>
        ))}
      </fieldset>
    ) : null;
  return (
    <Sheet
      open
      onClose={onClose}
      title={fillWords(ws.rights.title, { name })}
      data="alarm-setup-rights"
      actions={
        <>
          {grant.arm.length || grant.disarm.length || grant.access.length ? (
            <Button
              onClick={() => {
                onEdit(homeAlarmGrantRemove(current, person));
                onClose();
              }}
            >
              {ws.rights.remove}
            </Button>
          ) : null}
          <Button primary onClick={onClose}>
            {ws.done}
          </Button>
        </>
      }
    >
      <p className={a.note}>{ws.rights.line}</p>
      {group('arm', ws.rights.arm, current.partitions)}
      {group('disarm', ws.rights.disarm, current.partitions)}
      {group('access', ws.rights.release, current.access)}
      {code}
    </Sheet>
  );
}

function ReviewSheet({
  open,
  change,
  saved,
  names,
  w,
  o,
  note,
  onClose,
}: {
  open: boolean;
  /** What saving over a live alarm does first. */
  note: string | null;
  change: ReturnType<typeof useHomeAlarmSetupChange>;
  saved: HomeAlarmDraft | null;
  names: ReadonlyMap<string, string>;
  w: HomeAlarmWords;
  o: HomeViewOptions;
  onClose: () => void;
}) {
  const wp = w.setup.preview;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!open) return;
    const id = setInterval(() => setNow(Date.now()), 5_000);
    return () => clearInterval(id);
  }, [open]);
  const s = change.state;
  const held = s.status === 'preview' ? s : null;
  const v = held
    ? homeAlarmPreviewView(
        held.preview,
        held.draft ? homeAlarmDraftOf(held.draft) : null,
        saved,
        names,
        now,
        o,
      )
    : null;
  const outcome = changeText(s, o);
  const section = (title: string, lines: readonly string[], data: string) =>
    lines.length ? (
      <>
        <h3 className={a.label}>{title}</h3>
        <ul className={a.list} data-alarm-review={data}>
          {lines.map((t) => (
            <li key={t} className={a.note}>
              {t}
            </li>
          ))}
        </ul>
      </>
    ) : null;
  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={wp.title}
      data="alarm-setup-review"
      actions={
        <>
          <Button onClick={onClose}>{w.setup.cancel}</Button>
          {held && v?.confirm ? (
            <Button primary disabled={change.sending} onClick={() => void change.save(held.preview)}>
              {change.sending ? wp.saving : wp.save}
            </Button>
          ) : null}
        </>
      }
    >
      {v ? (
        <>
          <p className={a.note}>{v.change}</p>
          {note ? (
            <Notice icon={CircleAlert} tone="bad" data="alarm-review-goes-off">
              {note}
            </Notice>
          ) : null}
          {section(wp.notReady, v.issues, 'issues')}
          {section(wp.notes, v.notes, 'notes')}
          {section(wp.owns, v.owns, 'owns')}
          {section(wp.frees, v.frees, 'frees')}
          {section(wp.grants, v.grants, 'grants')}
          {section(wp.clears, v.clears, 'clears')}
          {v.armed ? <p className={a.problem}>{v.armed}</p> : null}
          {v.expired ? (
            <p className={a.problem} role="alert">
              {wp.expired}
            </p>
          ) : v.holds ? (
            <p className={a.note}>{v.holds}</p>
          ) : null}
          <Notice icon={Unplug} data="alarm-review-off">
            {wp.offLine}
          </Notice>
        </>
      ) : outcome ? (
        <div role={outcome.alert ? 'alert' : undefined}>
          <Notice icon={CircleAlert}>{outcome.text}</Notice>
        </div>
      ) : null}
    </Sheet>
  );
}
