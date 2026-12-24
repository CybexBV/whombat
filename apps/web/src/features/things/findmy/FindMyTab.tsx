/**
 * The Find My connection's Find My tab (docs/archive/implementation/macos/findmy.md §5, findmy-connection.md §1.3): the people
 * Find My shows on the Mac the connection reads, through Whombat Helper when the tab opens on an old read, every 15
 * minutes while someone looks and on “Read again”; a map the Mac draws in the page's theme with each person's avatar on
 * it, ＋ and − to zoom and “Fit everyone”; under it how the box reads while nobody looks; and the people, each a button
 * that takes the map to them. The screen's own reason (the Mac not checking in, the shell switch, Screen Sharing, its
 * password) comes first, as on the Mac's Screen tab. The tab names the Mac
 * (`ThingPageTab.server`); its page is read here.
 */
import { HUMAN_TONES, initialsFor } from '@whombat/avatars';
import { HumanAvatar } from '@whombat/avatars/react';
import {
  type FindMyPersonRow,
  findMyBackgroundLine,
  findMyCanZoom,
  findMyMapAsk,
  findMyMapRegion,
  findMyPins,
  findMyView,
  hostErrorInfo,
  macScreenView,
} from '@whombat/client/hosts';
import {
  type FindMyMapFocusState,
  useFindMyMap,
  useFindMyMapFocus,
  useFindMyTab,
  useHostServer,
} from '@whombat/client/hosts/react';
import type { HostFindMy, HostServerDetail } from '@whombat/core/domain';
import { Minus, Plus } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useTheme } from '../../../app/theme/ThemeProvider';
import { Icon } from '../../../components/Icon';
import { useToast } from '../../../components/Toast';
import { FIND_MY_WORDS } from '../../../i18n/clientWords';
import { currentLocale, useWebI18n } from '../../../i18n/provider';
import { useNow } from '../../messaging/useRoom';
import { Badge, Card, Empty, ErrorLine, Skeleton, StateCell } from '../parts';
import styles from '../Things.module.css';
import fm from './FindMy.module.css';

const toneOf = (p: Pick<FindMyPersonRow, 'tone'>) => HUMAN_TONES[p.tone] ?? HUMAN_TONES[0];

/** The tab of the Find My connection whose Mac is `serverId`: the Mac's page first, for its screen's switches. */
export function FindMyTab({ burrow, serverId }: { burrow: string; serverId: string }) {
  const { t } = useWebI18n();
  const detail = useHostServer({ params: { burrow, serverId }, query: { range: '24h' } }, { retry: false });
  if (detail.data) return <FindMyRead burrow={burrow} serverId={serverId} detail={detail.data} />;
  return detail.error ? (
    <Card id="mac-findmy" title={FIND_MY_WORDS.title}>
      <ErrorLine error={detail.error} onRetry={() => void detail.refetch()} />
    </Card>
  ) : (
    <div
      role="status"
      aria-busy="true"
      aria-label={t('things.loadingFindMy')}
      style={{ display: 'grid', gap: 18 }}
    >
      <Skeleton height={64} />
      <Skeleton height={360} />
    </div>
  );
}

function FindMyRead({
  burrow,
  serverId,
  detail,
}: {
  burrow: string;
  serverId: string;
  detail: HostServerDetail;
}) {
  const toast = useToast();
  const name = detail.server.name ?? serverId;
  const now = useNow(15_000);
  // The person may change their servers (Whombat is one person's); the server's switches decide the rest.
  const screen = macScreenView(detail, { name, owner: true, now: Date.parse(detail.asOf) })?.screen ?? null;
  const tab = useFindMyTab({ burrow, serverId, canRead: !!screen?.can });
  const focus = useFindMyMapFocus(tab.state);
  const mapRef = useRef<HTMLDivElement | null>(null);
  if (!screen) return null;
  const view = findMyView(tab.state, { name, now, screen, locale: currentLocale() });

  const say = (problem: string | null) => {
    if (problem) toast.show(problem);
  };
  const showOnMap = (p: FindMyPersonRow) => {
    focus.show(p.id);
    mapRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  };

  return (
    <>
      <Card
        id="mac-findmy"
        title={FIND_MY_WORDS.title}
        meta={view.readLine}
        link={
          <button
            type="button"
            className={`${styles.cardLink} ${fm.readAgain}`}
            disabled={!view.canRead || tab.asking}
            aria-busy={tab.asking || undefined}
            onClick={() => void tab.readNow().then(say)}
          >
            {FIND_MY_WORDS.readAgain}
          </button>
        }
      >
        {tab.error && !tab.state ? (
          <ErrorLine error={tab.error} />
        ) : view.status ? (
          <p className={fm.status} role="status">
            {view.status.tone === 'mut' ? (
              view.status.text
            ) : (
              <StateCell tone={view.status.tone} text={view.status.text} />
            )}
          </p>
        ) : null}
        {view.leftUnlocked ? (
          <p className={fm.status} role="alert">
            <StateCell tone="bad" text={view.leftUnlocked} />
          </p>
        ) : null}
        {view.anyLocated ? (
          <div ref={mapRef}>
            <FindMyMap
              burrow={burrow}
              serverId={serverId}
              name={name}
              state={tab.state}
              people={view.people}
              focus={focus}
            />
          </div>
        ) : null}
        {/* How the box reads while nobody looks (only then, every few minutes, or for an automation), and where the
            spots are, in one foot under the map. */}
        {tab.state ? (
          <div className={`${styles.cardNote} ${fm.foot}`}>
            <p data-findmy-background="">{findMyBackgroundLine(tab.state.background, currentLocale())}</p>
            {view.anyLocated ? <p>{FIND_MY_WORDS.note}</p> : null}
          </div>
        ) : null}
      </Card>

      {view.people.length > 0 || view.empty ? (
        <Card id="mac-findmy-people" title={FIND_MY_WORDS.people}>
          {view.empty ? (
            <Empty>{view.empty}</Empty>
          ) : (
            <div className={styles.rows}>
              {view.people.map((p) => (
                <PersonRow key={p.id} person={p} shown={focus.person === p.id} onShow={() => showOnMap(p)} />
              ))}
            </div>
          )}
        </Card>
      ) : null}
    </>
  );
}

/** One person: who, where they are and since when. With a spot on the map the row is a button that takes the map to them. */
function PersonRow({
  person: p,
  shown,
  onShow,
}: {
  person: FindMyPersonRow;
  shown: boolean;
  onShow: () => void;
}) {
  const inside = (
    <>
      <HumanAvatar initials={initialsFor(p.name)} tone={toneOf(p)} size={36} />
      <span className={styles.rowMain}>
        <b className={fm.name}>
          {p.name}
          {p.nearby ? <Badge tone="ok">{FIND_MY_WORDS.nearby}</Badge> : null}
        </b>
        <small>{p.line}</small>
      </span>
    </>
  );
  return p.located ? (
    <button
      type="button"
      className={`${styles.row} ${fm.person}`}
      title={FIND_MY_WORDS.showOnMap(p.name)}
      aria-pressed={shown}
      onClick={onShow}
    >
      {inside}
    </button>
  ) : (
    <div className={styles.row}>{inside}</div>
  );
}

/** The size of an element in CSS pixels, following it as the page changes. */
function useBoxSize<T extends HTMLElement>() {
  const ref = useRef<T | null>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const read = () => setSize({ w: el.clientWidth, h: el.clientHeight });
    read();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(read);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return [ref, size] as const;
}

/** The Mac's map at the box's size, each person with a spot as an avatar and first name, with ＋, − and Fit everyone. */
function FindMyMap({
  burrow,
  serverId,
  name,
  state,
  people,
  focus,
}: {
  burrow: string;
  serverId: string;
  name: string;
  state: HostFindMy | undefined;
  people: readonly FindMyPersonRow[];
  focus: FindMyMapFocusState;
}) {
  const { theme } = useTheme();
  const [ref, box] = useBoxSize<HTMLDivElement>();
  const { region } = focus;
  const ask = findMyMapAsk(box);
  const map = useFindMyMap({
    burrow,
    serverId,
    ask,
    dark: theme === 'dark',
    region,
    enabled: !!state?.readAt,
  });
  const shown = map.shown;
  const drawn = shown ? findMyMapRegion(shown.map) : null;
  // From the region drawn last, so a zoom while one is drawn goes on from what the person sees.
  const zoom = (dir: 'in' | 'out') => drawn && focus.zoom(drawn, dir);
  const byId = new Map(people.map((p) => [p.id, p]));
  const pins = shown ? findMyPins(shown.map.points, shown.ask, box) : [];

  return (
    <div ref={ref} className={fm.map} aria-busy={map.drawing || undefined}>
      {shown ? (
        <img
          className={fm.picture}
          src={`data:image/${shown.map.format};base64,${shown.map.imageB64}`}
          alt={FIND_MY_WORDS.mapAlt(name)}
          draggable={false}
        />
      ) : (
        <span className={fm.drawing} role={map.error ? 'status' : undefined}>
          {map.error ? hostErrorInfo(map.error, currentLocale()).message : FIND_MY_WORDS.drawing}
        </span>
      )}
      {pins.map((pin) => {
        const p = byId.get(pin.person);
        if (!p) return null;
        return (
          <span
            key={pin.person}
            className={pin.above ? `${fm.pin} ${fm.pinAbove}` : fm.pin}
            style={{ left: pin.x, top: pin.y }}
          >
            <HumanAvatar
              initials={initialsFor(p.name)}
              tone={toneOf(p)}
              size={30}
              label={p.name}
              className={fm.pinAvatar}
            />
            <span className={fm.pinName} aria-hidden="true">
              {p.firstName}
            </span>
          </span>
        );
      })}
      <span className={fm.zoom}>
        <button
          type="button"
          className={fm.zoomButton}
          aria-label={FIND_MY_WORDS.zoomIn}
          title={FIND_MY_WORDS.zoomIn}
          disabled={!drawn || !findMyCanZoom(drawn, 'in')}
          onClick={() => zoom('in')}
        >
          <Icon icon={Plus} size={16} />
        </button>
        <button
          type="button"
          className={fm.zoomButton}
          aria-label={FIND_MY_WORDS.zoomOut}
          title={FIND_MY_WORDS.zoomOut}
          disabled={!drawn || !findMyCanZoom(drawn, 'out')}
          onClick={() => zoom('out')}
        >
          <Icon icon={Minus} size={16} />
        </button>
      </span>
      {region ? (
        <button type="button" className={fm.fit} onClick={focus.fit}>
          {FIND_MY_WORDS.fit}
        </button>
      ) : null}
    </div>
  );
}
