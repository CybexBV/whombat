/**
 * Camera access in a Home box's Settings on the web, for its owner (Home API 2.31, `cameras.access`): who may see
 * snapshots or live view of which camera, by person, until when, and why a grant paused (their role changed); Revoke
 * for each; and Give access, where the owner chooses the person, the camera, what they may see and for how long, nothing
 * chosen for them. Every change names the revision the owner saw; a refusal or a lost answer reads the list again and
 * nothing is sent again by itself. Changes need the home network or the box's own Link; elsewhere the list says so.
 */
import { useLocation } from '@tanstack/react-router';
import type { HomeViewOptions } from '@whombat/client/home-box';
import {
  CAMERA_MEDIA_OPS,
  type CameraGrantRow,
  type CameraMediaOp,
  fillWords,
  HOME_CAMERA_GRANT_DAYS,
  HOME_CAMERA_GRANT_EMPTY,
  type HomeCameraGrantDays,
  type HomeCameraGrantDraft,
  homeAppErrorText,
  homeCameraAccessRefusalText,
  homeCameraDaysText,
  homeCameraGrantChoice,
  homeCameraGrantMissingText,
  homeCameraGrantPeople,
  homeCameraGrantStreamText,
  homeCameraGrantsByPerson,
  homeCameraKey,
  homeCamerasAccess,
  homeCamerasWords,
} from '@whombat/client/home-box-app';
import {
  type HomeCameraAccessChange,
  useHomeCameraAccess,
  useHomeCameraAccessChange,
  useHomeCameras,
  useHomePeople,
} from '@whombat/client/home-box-app/react';
import { Cctv, CircleAlert, Plus, ShieldCheck, UserRound, WifiOff } from 'lucide-react';
import { type RefObject, useEffect, useId, useMemo, useRef, useState } from 'react';
import hs from './Household.module.css';
import { type HomeCamerasPlace, useHomeCamerasPlace } from './HouseholdCameras';
import c from './HouseholdCameras.module.css';
import {
  Announcer,
  Button,
  Card,
  MoreButton,
  Notice,
  Row,
  Sheet,
  useAnnouncer,
  useHouseholdOptions,
} from './householdParts';

/** Camera access in the open Home box's Settings, for its owner, from 2.31. */
/** `location.state.homeCameraAccess`: a camera just connected, whose form opens filled in. */
export function HouseholdCameraAccessHere() {
  const camera = useLocation({ select: (l) => l.state.homeCameraAccess ?? null });
  const place = useHomeCamerasPlace();
  const o = useHouseholdOptions();
  return place ? <HouseholdCameraAccess key={camera ?? ''} place={place} o={o} camera={camera} /> : null;
}

/** What the change says, once, as the list's notice. */
function changeText(s: HomeCameraAccessChange, o: HomeViewOptions, names: ReadonlyMap<string, string>) {
  const w = homeCamerasWords(o.locale).access;
  const camera = (g: CameraGrantRow) => names.get(homeCameraKey(g)) ?? w.gone;
  switch (s.status) {
    case 'given':
      return { alert: false, text: fillWords(w.granted, { name: s.grant.name, camera: camera(s.grant) }) };
    case 'revoked':
      return { alert: false, text: fillWords(w.revoked, { name: s.grant.name, camera: camera(s.grant) }) };
    case 'refused':
      return { alert: true, text: homeCameraAccessRefusalText(s.why, o) };
    case 'lost':
      return { alert: true, text: w.lost };
    case 'failed':
      return { alert: true, text: homeAppErrorText(s.error, o) };
    default:
      return null;
  }
}

export function HouseholdCameraAccess({
  place,
  o,
  camera = null,
}: {
  place: HomeCamerasPlace;
  o: HomeViewOptions;
  camera?: string | null;
}) {
  const w = useMemo(() => homeCamerasWords(o.locale), [o.locale]);
  const access = homeCamerasAccess(place.version, place);
  const shown = access.view === 'shown' && access.owner;
  const may = access.view === 'shown' && access.grants;
  const list = useHomeCameraAccess(place.app, shown && may);
  const cams = useHomeCameras(place.app, {
    version: place.version,
    role: place.role,
    route: place.route,
    connected: place.connected,
    enabled: shown,
  });
  const change = useHomeCameraAccessChange(place.app, place.box);
  const [form, setForm] = useState(camera !== null);
  /** Filled in once: closing the form and opening it again starts empty, as always. */
  const [first, setFirst] = useState(camera);
  const giveRef = useRef<HTMLButtonElement>(null);
  const { said, say } = useAnnouncer();
  const names = useMemo(
    () => new Map((cams.rows ?? []).map((r) => [homeCameraKey(r), r.name] as const)),
    [cams.rows],
  );
  const groups = useMemo(
    () => (list.grants ? homeCameraGrantsByPerson(list.grants, cams.rows ?? [], cams.now, o) : null),
    [list.grants, cams.rows, cams.now, o],
  );
  const said1 = changeText(change.state, o, names);
  // A change that went through is said once to a screen reader too.
  const st = change.state;
  // biome-ignore lint/correctness/useExhaustiveDependencies: said once per outcome
  useEffect(() => {
    if (said1 && !said1.alert) say(said1.text);
  }, [st]);
  if (!shown) return null;
  const busy = change.sending || !may || list.revision === null;
  return (
    // In Settings as Household settings are: in the household's own box, so its type and narrow layout apply.
    <div className={hs.root} data-household-camera-access="">
      <Card
        title={w.access.title}
        data="camera-access"
        extra={
          may ? (
            <MoreButton buttonRef={giveRef} onClick={() => setForm(true)} disabled={busy}>
              {w.access.give}
            </MoreButton>
          ) : undefined
        }
      >
        <Notice icon={ShieldCheck} data="camera-access-lead">
          {w.access.lead}
        </Notice>
        {!access.connected ? (
          <Notice icon={WifiOff} role="status" data="camera-access-offline">
            {w.access.offline}
          </Notice>
        ) : !may ? (
          <Notice icon={ShieldCheck} data="camera-access-route">
            {w.access.route}
          </Notice>
        ) : null}
        {said1 && !form ? (
          <Notice
            icon={said1.alert ? CircleAlert : ShieldCheck}
            role={said1.alert ? 'alert' : undefined}
            data={`camera-access-${change.state.status}`}
          >
            {said1.text}
          </Notice>
        ) : null}
        {!may ? null : list.error ? (
          <Notice
            icon={WifiOff}
            role="alert"
            data="camera-access-failed"
            action={<Button onClick={list.readAgain}>{w.readAgain}</Button>}
          >
            {w.access.failed}
          </Notice>
        ) : !groups ? (
          <p className={c.status} role="status">
            {w.access.loading}
          </p>
        ) : groups.length === 0 ? (
          <p className={c.status} data-camera-access-none="">
            {w.access.none}
          </p>
        ) : (
          groups.map((g) => (
            // Each revoke button names the camera and the person, so the group needs no label of its own.
            <div key={g.person} className={c.person} data-camera-person={g.person}>
              <Row icon={UserRound} title={g.name} detail={g.detail} />
              {g.grants.map((v) => (
                <div key={v.grant} className={c.grant}>
                  <Row
                    icon={Cctv}
                    tone={v.state === 'open' ? undefined : 'amber'}
                    title={v.camera}
                    detail={v.detail}
                    data={`grant:${v.grant}`}
                    end={
                      <Button
                        onClick={() => {
                          if (list.revision !== null) void change.revoke(v.row, list.revision);
                        }}
                        disabled={busy}
                        label={v.revokeLabel}
                      >
                        {change.state.status === 'sending' && change.state.grant === v.grant
                          ? w.access.revoking
                          : w.access.revoke}
                      </Button>
                    }
                  />
                </div>
              ))}
            </div>
          ))
        )}
        {list.hasMore ? (
          <MoreButton onClick={list.more} disabled={list.readingMore}>
            {w.access.more}
          </MoreButton>
        ) : null}
      </Card>
      {form && may ? (
        <GrantSheet
          place={place}
          o={o}
          revision={list.revision}
          cameras={cams.rows ?? []}
          change={change}
          returnTo={giveRef}
          camera={first}
          onClose={() => {
            setForm(false);
            setFirst(null);
          }}
        />
      ) : null}
      <Announcer said={said} />
    </div>
  );
}

function GrantSheet({
  place,
  o,
  revision,
  cameras,
  change,
  returnTo,
  camera,
  onClose,
}: {
  place: HomeCamerasPlace;
  o: HomeViewOptions;
  revision: number | null;
  cameras: readonly { source: string; camera: string; name: string }[];
  change: ReturnType<typeof useHomeCameraAccessChange>;
  returnTo: RefObject<HTMLButtonElement | null>;
  camera: string | null;
  onClose: () => void;
}) {
  const w = useMemo(() => homeCamerasWords(o.locale), [o.locale]);
  // What live view gives depends on whether the Home box sends it (2.41).
  const streamLine = homeCameraGrantStreamText(homeCamerasAccess(place.version, place), o);
  const people = useHomePeople(place.app, true);
  const options = useMemo(() => homeCameraGrantPeople(people.data, o), [people.data, o]);
  const [draft, setDraft] = useState<HomeCameraGrantDraft>({ ...HOME_CAMERA_GRANT_EMPTY, camera });
  const [tried, setTried] = useState(false);
  const id = useId();
  const choice = homeCameraGrantChoice(draft, cameras, people.data?.people ?? []);
  const outcome = changeText(change.state, o, new Map());
  const failed = outcome?.alert ? outcome.text : null;
  const set = (next: Partial<HomeCameraGrantDraft>) => {
    change.dismiss();
    setDraft((d) => ({ ...d, ...next }));
  };
  const toggle = (op: CameraMediaOp, on: boolean) =>
    set({ ops: on ? [...draft.ops, op] : draft.ops.filter((x) => x !== op) });
  const give = async () => {
    setTried(true);
    if (!choice.ok || revision === null) return;
    const done = await change.give({ ...choice.input, revision });
    if (done.status === 'given') onClose();
  };
  const missing = tried && !choice.ok ? choice.missing : [];
  return (
    <Sheet
      open
      onClose={onClose}
      title={w.access.form.title}
      returnTo={returnTo}
      data="camera-grant"
      actions={
        <>
          <Button onClick={onClose}>{w.access.form.cancel}</Button>
          <Button
            primary
            icon={Plus}
            onClick={() => void give()}
            disabled={change.sending || revision === null}
          >
            {change.sending ? w.access.giving : w.access.give}
          </Button>
        </>
      }
    >
      {failed ? (
        <Notice icon={CircleAlert} role="alert" data="camera-grant-problem">
          {failed}
        </Notice>
      ) : null}
      <fieldset className={c.fields}>
        <legend className={c.legend}>{w.access.form.person}</legend>
        {people.isError ? (
          <p className={c.problem} role="alert">
            {homeAppErrorText(people.error, o)}
          </p>
        ) : !people.data ? (
          <p className={c.status}>{w.access.loading}</p>
        ) : (
          options.map((p) => (
            <label key={p.person} className={c.option}>
              <input
                type="radio"
                name={`${id}-person`}
                checked={draft.person === p.person}
                onChange={() => set({ person: p.person })}
              />
              <span>
                <strong>{p.label}</strong>
                <small className={c.status}>{` · ${p.roleLine}`}</small>
              </span>
            </label>
          ))
        )}
        {missing.includes('person') ? (
          <p className={c.problem}>{homeCameraGrantMissingText('person', o)}</p>
        ) : null}
      </fieldset>
      <fieldset className={c.fields}>
        <legend className={c.legend}>{w.access.form.camera}</legend>
        {cameras.length === 0 ? <p className={c.status}>{w.access.form.noCameras}</p> : null}
        {cameras.map((cam) => {
          const key = homeCameraKey(cam);
          return (
            <label key={key} className={c.option}>
              <input
                type="radio"
                name={`${id}-camera`}
                checked={draft.camera === key}
                onChange={() => set({ camera: key })}
              />
              {cam.name}
            </label>
          );
        })}
        {missing.includes('camera') ? (
          <p className={c.problem}>{homeCameraGrantMissingText('camera', o)}</p>
        ) : null}
      </fieldset>
      <fieldset className={c.fields}>
        <legend className={c.legend}>{w.access.form.media}</legend>
        {CAMERA_MEDIA_OPS.map((op) => (
          <label key={op} className={c.option}>
            <input
              type="checkbox"
              checked={draft.ops.includes(op)}
              onChange={(e) => toggle(op, e.target.checked)}
            />
            <span>
              {w.access.what[op]}
              {op === 'stream' ? <small className={c.status}>{` · ${streamLine}`}</small> : null}
            </span>
          </label>
        ))}
        {missing.includes('media') ? (
          <p className={c.problem}>{homeCameraGrantMissingText('media', o)}</p>
        ) : null}
      </fieldset>
      <fieldset className={c.fields}>
        <legend className={c.legend}>{w.access.form.days}</legend>
        {HOME_CAMERA_GRANT_DAYS.map((d: HomeCameraGrantDays) => (
          <label key={d} className={c.option}>
            <input
              type="radio"
              name={`${id}-days`}
              checked={draft.days === d}
              onChange={() => set({ days: d })}
            />
            {homeCameraDaysText(d, o)}
          </label>
        ))}
        <p className={c.status}>{w.access.form.daysLine}</p>
        {missing.includes('days') ? (
          <p className={c.problem}>{homeCameraGrantMissingText('days', o)}</p>
        ) : null}
      </fieldset>
    </Sheet>
  );
}
