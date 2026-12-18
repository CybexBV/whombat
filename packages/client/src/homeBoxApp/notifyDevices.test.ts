/**
 * The person's phones and browsers in Phone messages: the app each one gets a Home box's messages in when the Home box
 * says, this one's own mark, what removing another one asks first, and the note about messages coming twice. An older
 * Home box's rows read as before, and two rows are never taken for one phone by their names or platforms.
 */
import { describe, expect, it } from 'vitest';
import {
  type HomeNotifyDevice,
  homeNotifyDeviceApp,
  homeNotifyDeviceView,
  homeNotifyTwiceLine,
} from './notifyDevices';
import { homeNotifyWords } from './words';

const W = homeNotifyWords('en');
const NL = homeNotifyWords('nl');
const AT = { home: 'Birch Row', date: '3 Dec 2026' };

const row = (over: Partial<HomeNotifyDevice> = {}): HomeNotifyDevice => ({
  way: 'way_pixel',
  name: 'Pixel 9',
  platform: 'fcm',
  thisOne: false,
  registered: true,
  since: '2026-12-03T10:00:00Z',
  ...over,
});

describe('a phone or browser in Phone messages', () => {
  it('names the app it gets them in, when the Home box says', () => {
    expect(homeNotifyDeviceView(row({ app: 'whombat' }), AT, W).meta).toContain(W.apps.whombat);
    expect(homeNotifyDeviceView(row({ app: 'home' }), AT, W).meta).toContain(W.apps.home);
    expect(homeNotifyDeviceView(row({ app: 'browser', platform: 'webpush' }), AT, W).meta).toContain(
      W.apps.browser,
    );
    const dutch = homeNotifyDeviceView(row({ app: 'whombat' }), AT, NL);
    expect(dutch.meta).toContain(NL.apps.whombat);
    expect(dutch.removeLabel).toContain('Pixel 9');
    expect(dutch.removeLabel).toContain(NL.apps.whombat);
  });

  it('marks this one by the app it is, and tells two rows with one name apart to a screen reader', () => {
    const home = homeNotifyDeviceView(row({ thisOne: true, app: 'home' }), AT, W);
    const whombat = homeNotifyDeviceView(row({ way: 'way_old', app: 'whombat' }), AT, W);
    expect(home.here).toBe(W.thisApp);
    expect(whombat.here).toBeNull();
    expect(home.removeLabel).not.toBe(whombat.removeLabel);
    expect(homeNotifyDeviceView(row({ thisOne: true, app: 'browser' }), AT, W).here).toBe(W.thisBrowser);
  });

  it('reads as before on a Home box that doesn’t say, or names an app this one doesn’t know', () => {
    for (const app of [undefined, 'television']) {
      const old = { ...row({ thisOne: true }), app } as HomeNotifyDevice;
      const view = homeNotifyDeviceView(old, AT, W);
      expect(view.app).toBeNull();
      expect(view.here).toBe(W.thisOne);
      expect(view.removeLabel).toBe('Remove Pixel 9');
      expect(view.meta).toBe('Added 3 Dec 2026');
    }
    expect(homeNotifyDeviceView(row({ registered: false }), AT, W).meta).toContain(W.waits);
  });

  it('goes at once as this one, and asks first for another, saying which one, in which app, and what stays', () => {
    expect(homeNotifyDeviceView(row({ thisOne: true, app: 'home' }), AT, W).ask).toBeNull();
    const ask = homeNotifyDeviceView(row({ app: 'whombat' }), AT, W).ask;
    expect(ask?.title).toContain('Pixel 9');
    expect(ask?.line).toContain('Pixel 9');
    expect(ask?.line).toContain('Birch Row');
    expect(ask?.line).toContain('Whombat app');
    expect(ask?.line).toContain(W.stop.stays);
    // An older Home box's row asks too, naming no app.
    const old = homeNotifyDeviceView(row(), AT, W).ask;
    expect(old?.line).toContain('Pixel 9');
    expect(old?.line).not.toContain('Whombat app');
    expect(homeNotifyDeviceView(row({ app: 'browser' }), AT, NL).ask?.go).toBe(NL.stop.go);
  });
});

describe('messages that may come twice', () => {
  const here = row({ way: 'way_here', thisOne: true, app: 'home' });

  it('are mentioned while this one gets them and another row is the Whombat app', () => {
    expect(homeNotifyTwiceLine([here, row({ app: 'whombat' })], W)).toBe(W.twice);
    expect(homeNotifyTwiceLine([here, row({ app: 'whombat' })], NL)).toBe(NL.twice);
  });

  it('aren’t while this one isn’t registered, or no other row is the Whombat app', () => {
    expect(homeNotifyTwiceLine([{ ...here, registered: false }, row({ app: 'whombat' })], W)).toBeNull();
    expect(homeNotifyTwiceLine([row({ app: 'whombat' })], W)).toBeNull();
    expect(homeNotifyTwiceLine([here, row({ app: 'home' }), row({ app: 'browser' })], W)).toBeNull();
  });

  it('are never guessed from a row with the same name and platform when the Home box doesn’t say', () => {
    const old = { ...here, app: undefined };
    expect(homeNotifyTwiceLine([old, row({ name: here.name, platform: here.platform })], W)).toBeNull();
    expect(homeNotifyDeviceApp(row())).toBeNull();
  });
});
