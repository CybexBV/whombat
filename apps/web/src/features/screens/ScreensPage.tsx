/**
 * Screens in the app (Whombat desk-display.md DK-217; desk-display-web.md AP-10150…AP-10155): the Whombat's screens
 * drawn as they show now, one at a time, on a page of the app at `/screens` (the box's own first) and `/screens/<id>`.
 * Their views are read every 10 s (`desk.screen.views`, unlocked: the person is signed in here); pages turn as the
 * screen's layout says and when touched. *Full screen* fills the window with the screen and keeps the display awake.
 * Nothing opens over it by itself, since the app has its own Inbox: the pill still says what needs the person, and in
 * its list *Answer* goes to the Inbox and *Open* to the server's page. Switched off (Settings → Screens → *Screens in
 * the app*), or on a box without it, the address opens Settings → Screens.
 */
import { deskLayoutWidgets, fillDeskWords } from '@whombat/client/desk';
import {
  DESK_VIEWS_LIVE_MS,
  useDeskClock,
  useDeskScreen,
  useDeskScreens,
  useDeskScreenViews,
} from '@whombat/client/desk/react';
import { serverHref } from '@whombat/client/hosts';
import { useTheAgent } from '@whombat/client/react';
import type { DeskAttentionItem } from '@whombat/core';
import { FittedScreen } from '@whombat/screen/react';
import { Maximize, Minimize, Settings2 } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigateHref } from '../../app/routing/navigation';
import { INBOX_PATH } from '../../app/shell/location';
import { Button } from '../../components/Button';
import { Icon } from '../../components/Icon';
import { SegmentedControl } from '../../components/SegmentedControl';
import { DESK_SCREENS_TEXT } from '../../i18n/clientWords';
import { liveText } from '../../i18n/live';
import { useWebI18n } from '../../i18n/provider';
import { useDeskHere } from '../desk/useDeskHere';
import { COUNCIL_ART, useScreenImages } from './drawing';
import s from './ScreensPage.module.css';
import { SCREEN_MODE_TEXT } from './screenMode/model';
import { useWakeLock } from './wakeLock';

const T = liveText({
  title: 'screensPage.title',
  which: 'screensPage.which',
  settings: 'screensPage.settings',
  reading: 'screensPage.reading',
  couldntRead: 'screensPage.couldntRead',
});

/** Where the switch is, and where the address goes while it is off. */
export const SCREENS_SETTINGS_HREF = '/settings?tab=screens';

/** A screen's own address on this page. */
export const screensPageHref = (screen?: string) => (screen ? `/screens/${screen}` : '/screens');

export function ScreensPage({ burrow, screen }: { burrow: string; screen?: string | undefined }) {
  const here = useDeskHere(burrow);
  const list = useDeskScreens(here.api);
  const go = useNavigateHref();
  const off = list.isError || (list.data !== undefined && list.data.inApp !== true);
  const known = list.data?.screens.some((x) => x.id === screen) ?? false;
  const shown = (screen && known ? screen : list.data?.screens[0]?.id) ?? null;
  useEffect(() => {
    if (off) go(SCREENS_SETTINGS_HREF, { replace: true });
    // A screen that's gone (removed, or an old link): the first one.
    else if (list.data && screen && !known) go(screensPageHref(), { replace: true });
  }, [off, list.data, screen, known, go]);
  if (!here.api || !list.data || off || !shown) return null;
  const screens = list.data.screens;
  return (
    <div className={s.page} data-screen="screens">
      <div className={s.head}>
        <h1 className={s.title}>{T.title}</h1>
        {screens.length > 1 ? (
          <SegmentedControl
            label={T.which}
            size="sm"
            options={screens.map((x) => ({ value: x.id, label: x.name }))}
            value={shown}
            onChange={(id) => go(screensPageHref(id))}
          />
        ) : null}
        <span className={s.spacer} />
        <Button
          size="md"
          iconStart={<Icon icon={Settings2} size={16} />}
          onClick={() => go(`${SCREENS_SETTINGS_HREF}&screen=${encodeURIComponent(shown)}`)}
        >
          {T.settings}
        </Button>
      </div>
      <LiveScreen key={shown} burrow={burrow} id={shown} />
    </div>
  );
}

function LiveScreen({ burrow, id }: { burrow: string; id: string }) {
  const here = useDeskHere(burrow);
  const api = here.api;
  const { tag: uiLocale } = useWebI18n();
  const assistant = useTheAgent(burrow).words.name;
  const detail = useDeskScreen(api, id);
  const input = useMemo(
    () =>
      detail.data
        ? { screen: detail.data.id, widgets: deskLayoutWidgets(detail.data.layout).slice(0, 64) }
        : null,
    [detail.data],
  );
  const views = useDeskScreenViews(api, input, DESK_VIEWS_LIVE_MS);
  const now = useDeskClock(true, 1000);
  const loadImage = useScreenImages(burrow);
  const go = useNavigateHref();
  const stage = useRef<HTMLElement>(null);
  const full = useFullscreen(stage);
  useWakeLock(full.on);
  const onServer = useCallback((server: string) => go(serverHref(server)), [go]);
  const onServers = useCallback(() => go('/servers'), [go]);
  const onDoneToday = useCallback(() => go('/done'), [go]);
  const onAnswer = useCallback(() => go(INBOX_PATH), [go]);
  const onOpen = useCallback(
    (item: DeskAttentionItem) => go(item.server ? serverHref(item.server) : INBOX_PATH),
    [go],
  );
  const size = detail.data?.size ?? { width: 1280, height: 800 };
  const name = detail.data?.name ?? '';
  return (
    <section
      ref={stage}
      className={s.stage}
      data-full={full.on || undefined}
      aria-label={fillDeskWords(DESK_SCREENS_TEXT.thumbnail, { name })}
    >
      {detail.data && views.data ? (
        <FittedScreen
          fit="contain"
          keep={`app:${id}`}
          width={size.width}
          height={size.height}
          grid={{
            screen: detail.data.id,
            layout: detail.data.layout,
            views: views.data.views,
            attention: views.data.attention,
            // The app says what needs the person itself: nothing opens over the screen here by itself.
            popups: 'none',
          }}
          calm={views.data.calm}
          name={views.data.name}
          assistant={assistant}
          timeZone={here.timeZone}
          locale={uiLocale}
          now={now}
          loadImage={loadImage}
          {...COUNCIL_ART}
          onServer={onServer}
          onServers={onServers}
          onDoneToday={onDoneToday}
          onAnswer={onAnswer}
          onOpen={onOpen}
          // In the screen's own top bar, where a tablet's screen has it, so it stays at hand in full screen too.
          chips={
            full.can ? (
              <button
                type="button"
                className={s.chipButton}
                aria-label={full.on ? SCREEN_MODE_TEXT.exitFullscreen : SCREEN_MODE_TEXT.fullscreen}
                onClick={full.toggle}
              >
                <Icon icon={full.on ? Minimize : Maximize} size={16} />
              </button>
            ) : null
          }
        />
      ) : (
        <p className={s.state} role="status">
          {views.isError || detail.isError ? T.couldntRead : T.reading}
        </p>
      )}
    </section>
  );
}

/** The stage in full screen (the Fullscreen API on that element), where the browser has it. */
function useFullscreen(el: React.RefObject<HTMLElement | null>) {
  const [on, setOn] = useState(false);
  useEffect(() => {
    const change = () =>
      setOn(document.fullscreenElement !== null && document.fullscreenElement === el.current);
    document.addEventListener('fullscreenchange', change);
    return () => document.removeEventListener('fullscreenchange', change);
  }, [el]);
  const toggle = useCallback(() => {
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
    else void el.current?.requestFullscreen().catch(() => {});
  }, [el]);
  return { on, toggle, can: typeof document !== 'undefined' && document.fullscreenEnabled === true };
}
