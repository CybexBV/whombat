/**
 * Activity on a Home box at Home API 2.13 (docs/design-handoff/home-everywhere/, `?view=activity`): each light's latest
 * choice with the reply apart from it, today and earlier, and each routine decision with its original reason: the
 * readings and checks it kept then, the replies that came later, and whether part of it wasn't kept. A private or
 * missing reason says so; nothing is rebuilt from today's rule (`householdActivityView`).
 */
import type { HomeViewOptions } from '@whombat/client/home-box';
import { homeList } from '@whombat/client/home-box';
import { useHomeDevices } from '@whombat/client/home-box/react';
import {
  type HouseholdEvent,
  houseHomeNow,
  householdActivityView,
  houseTargetList,
} from '@whombat/client/home-box-app';
import { CircleAlert, CircleHelp } from 'lucide-react';
import { useMemo, useRef } from 'react';
import { useHomeApi } from '../homeBoxApp/context';
import s from './Household.module.css';
import { useHomeRulesHere } from './homeRulesContext';
import {
  Announcer,
  Banner,
  Card,
  GLYPHS,
  Mark,
  Notice,
  PlaceHead,
  StateNotice,
  useAnnouncer,
  useHouseholdRead,
  useHouseholdWords,
  useStamp,
} from './householdParts';

/** The day an instant falls on, in the home's own time zone. */
function dayOf(ms: number, o: HomeViewOptions): string {
  return new Intl.DateTimeFormat('en-CA', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    ...(o.timeZone ? { timeZone: o.timeZone } : {}),
  }).format(new Date(ms));
}

/**
 * The names of the devices a routine's replies come from: the Home box's own name for each, else the lights and
 * switches Home shows on it.
 */
export function useHouseholdDeviceNames(o: HomeViewOptions, targets: ReturnType<typeof houseTargetList>) {
  const homeBox = useHomeApi();
  const devices = useHomeDevices(homeBox, { limit: 200 });
  return useMemo(() => {
    const names = new Map<string, string>();
    for (const r of devices.data?.rows ?? []) names.set(r.id, r.name);
    const onDevice = new Map<string, string[]>();
    for (const t of targets) onDevice.set(t.device, [...(onDevice.get(t.device) ?? []), t.name]);
    for (const [device, list] of onDevice)
      if (!names.has(device)) names.set(device, homeList(list, o.locale));
    return names;
  }, [devices.data, targets, o.locale]);
}

function Events({ events }: { events: readonly HouseholdEvent[] }) {
  return (
    <ol className={s.timeline}>
      {events.map((e) => (
        <li key={e.id} className={s.event} data-household-event={e.id}>
          <Mark icon={GLYPHS[e.glyph] ?? CircleHelp} tone={e.tone} />
          <div className={s.flex}>
            <time className={s.time} dateTime={new Date(e.atMs).toISOString()}>
              {e.time}
            </time>
            <h3>{e.title}</h3>
            {e.lines.map((line) => (
              <p key={line}>{line}</p>
            ))}
          </div>
        </li>
      ))}
    </ol>
  );
}

export function HouseholdActivity({ o }: { o: HomeViewOptions }) {
  const w = useHouseholdWords(o);
  const rulesHere = useHomeRulesHere();
  const rules = useMemo(
    () => new Map((rulesHere?.rules.data?.rules ?? []).map((r) => [r.rule, r.name] as const)),
    [rulesHere?.rules.data],
  );
  const read = useHouseholdRead(o, { decisions: true, rules });
  const targets = useMemo(() => houseTargetList(read.input?.house ?? null), [read.input?.house]);
  const devices = useHouseholdDeviceNames(o, targets);
  const stamp = useStamp(read);
  const { said, say } = useAnnouncer();
  const titleRef = useRef<HTMLHeadingElement>(null);
  const view = useMemo(
    () => (read.input && read.status === 'ready' ? householdActivityView({ ...read.input, devices }) : null),
    [read.input, read.status, devices],
  );
  const { today, earlier } = useMemo(() => {
    if (!view || !read.input) return { today: [], earlier: [] };
    const now = dayOf(houseHomeNow(read.input.house, read.input.localNow), o);
    return {
      today: view.events.filter((e) => dayOf(e.atMs, o) === now),
      earlier: view.events.filter((e) => dayOf(e.atMs, o) !== now),
    };
  }, [view, read.input, o]);

  const retry = async () => {
    const ok = await read.retry();
    titleRef.current?.focus();
    say(ok ? w.state.fresh : w.state.error);
  };
  const empty = view && !view.events.length && !view.reasons.length;

  return (
    <div className={s.root} data-household-place="activity">
      <PlaceHead title={w.nav.activity} stamp={stamp} cached={read.cached} titleRef={titleRef} />
      {view ? <Banner read={read} w={w} onRetry={retry} /> : null}
      {!view || empty ? (
        <StateNotice read={read} w={w} empty={empty ? w.empty.activity : null} onRetry={retry} />
      ) : (
        <div className={`${s.columns} ${s.feed}`}>
          <div className={s.column}>
            <Card title={w.activity.today} data="today">
              {today.length ? <Events events={today} /> : <p className={s.quiet}>{w.empty.activity}</p>}
            </Card>
            {earlier.length ? (
              <Card title={w.activity.earlier} data="earlier">
                <Events events={earlier} />
              </Card>
            ) : null}
          </div>
          <div className={s.column}>
            <Card title={w.activity.reasons} data="reasons">
              {view.reasons.length ? (
                view.reasons.map((r) => (
                  <section key={r.id} className={s.reason} data-household-reason={r.id}>
                    <time className={s.time} dateTime={new Date(r.atMs).toISOString()}>
                      {r.time}
                    </time>
                    <h3>{r.title}</h3>
                    {r.evidence ? <p>{r.evidence}</p> : null}
                    {r.replies.map((reply) => (
                      <p key={reply}>{reply}</p>
                    ))}
                    {r.notes.map((note) => (
                      <Notice key={note} icon={CircleAlert} data="note">
                        {note}
                      </Notice>
                    ))}
                  </section>
                ))
              ) : (
                <p className={s.quiet}>{w.activity.noReasons}</p>
              )}
            </Card>
          </div>
        </div>
      )}
      <Announcer said={said} />
    </div>
  );
}
