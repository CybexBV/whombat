/**
 * Channels and local devices on the web (`/homebox/<key>/channels`, Home API 2.25): channel review and, with `?push`,
 * local MQTT and encrypted ESPHome setup, in one page with a switch between them. Only the owner opens it, and only on
 * the home network or the box's own Link; below 2.25 it says an update brings it. Devices and Find devices lead here.
 */
import { useNavigate, useSearch } from '@tanstack/react-router';
import type { HomeViewOptions } from '@whombat/client/home-box';
import { homeBoxName, homeChannelsWords, homeDiscoverySpoken } from '@whombat/client/home-box-app';
import { useHomePlace } from '@whombat/client/home-box-app/react';
import { Cable, ChevronLeft } from 'lucide-react';
import { useMemo } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { SegmentedControl } from '../../components/SegmentedControl';
import { useWebI18n } from '../../i18n/provider';
import { type HomeBoxHere, useHomeBoxHere } from './context';
import { ChannelReview } from './HomeChannelReview';
import x from './HomeChannelRows.module.css';
import type { SetupCtx } from './HomeChannelSetupBits';
import m from './HomeMigrate.module.css';
import { Frame } from './HomeMigrateBits';
import { PushSetup } from './HomePushSetup';

type View = 'channels' | 'push';

export function HomeChannelSetupPage() {
  const here = useHomeBoxHere();
  if (!here) return null;
  // Another Home box starts afresh: nothing of one box's previews or lists goes with it.
  return <ChannelSetup key={here.box} here={here} />;
}

function ChannelSetup({ here }: { here: HomeBoxHere }) {
  const { tag } = useWebI18n();
  const placeSpoken = here.state.phase === 'open' && homeDiscoverySpoken(here.state.api);
  const timeZone = useHomePlace(here.app, placeSpoken).data?.timeZone;
  const o = useMemo<HomeViewOptions>(
    () => (timeZone ? { locale: tag, timeZone } : { locale: tag }),
    [tag, timeZone],
  );
  const cw = useMemo(() => homeChannelsWords(o.locale), [o.locale]);
  const ctx: SetupCtx = { here, o, cw };
  const navigate = useNavigate();
  const search = useSearch({ strict: false }) as { push?: true };
  const view: View = search.push ? 'push' : 'channels';
  const choose = (next: View) =>
    void navigate({
      to: `${here.base}/channels` as never,
      search: (next === 'push' ? { push: true } : {}) as never,
      replace: true,
    });
  const back = () => void navigate({ to: `${here.base}/devices` as never });
  return (
    <Frame page="channels">
      <div data-home-channel-setup={view}>
        <p className={m.kick}>
          <Icon icon={Cable} size={14} />
          {homeBoxName(here.entry)}
        </p>
        <div className={m.ptop}>
          <h1>{cw.title}</h1>
          <div className={x.acts}>
            <button type="button" className={cx(m.btn, m.sm)} onClick={back} data-home-channel-setup-back="">
              <Icon icon={ChevronLeft} size={15} />
              {cw.back}
            </button>
          </div>
        </div>
        <p className={m.lead}>{cw.lead}</p>
        <div className={x.viewSwitch}>
          <SegmentedControl
            label={cw.views.label}
            role="radiogroup"
            value={view}
            onChange={choose}
            options={[
              { value: 'channels', label: cw.views.channels },
              { value: 'push', label: cw.views.push },
            ]}
          />
        </div>
        <div className={m.body}>
          {view === 'push' ? <PushSetup ctx={ctx} /> : <ChannelReview ctx={ctx} />}
        </div>
      </div>
    </Frame>
  );
}
