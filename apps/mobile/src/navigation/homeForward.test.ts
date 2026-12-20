/**
 * The Whombat app hands on a Whombat Home link it still receives: the hosted app's own address, opened by the phone
 * (Whombat Home, or the browser), the browser inside the app when it came straight back, and nothing else.
 */
import { Linking } from 'react-native';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { forwardHomeLink, forwardHomePath } from './homeForward';

const browser = vi.hoisted(() => ({ openBrowserAsync: vi.fn(async () => ({ type: 'opened' })) }));
vi.mock('expo-web-browser', () => browser);

const BOX = '12D3KooWQ9bS5mVd4yTtKX3hZJvnU6b1mRk8pEwzFq2cN7oAxGhL';
const INVITE = `${BOX}.qrstuvwxyzABCDEFGHIJKL`;

afterEach(() => {
  vi.restoreAllMocks();
  browser.openBrowserAsync.mockClear();
});

describe('a Whombat Home link in the Whombat app', () => {
  it('opens the Home box’s page on the hosted app, which Whombat Home opens where it is installed', () => {
    const open = vi.spyOn(Linking, 'openURL').mockResolvedValue(true);
    expect(forwardHomeLink(`whombat://homebox/${BOX}/people`, 1_000)).toBe(true);
    expect(open).toHaveBeenCalledWith(`https://app.whombat.com/homebox/${BOX}/people`);
  });

  it('forwards only the Home picker from a hosted link or older app link', () => {
    const open = vi.spyOn(Linking, 'openURL').mockResolvedValue(true);
    const target = `https://app.whombat.com/homebox/${BOX}/connectors`;
    expect(forwardHomeLink(`${target}?setup=1#secret`, 30_000)).toBe(true);
    expect(open).toHaveBeenLastCalledWith(target);
    expect(forwardHomeLink(`whombat://homebox/${BOX}/discover?address=secret`, 50_000)).toBe(true);
    expect(open).toHaveBeenLastCalledWith(target);
    expect(forwardHomeLink(`${target}/choice/private?setup=1`, 80_000)).toBe(true);
    expect(open).toHaveBeenLastCalledWith(target);
    expect(forwardHomeLink(`${target}/choice/a%2Fb?setup=1#private`, 90_000)).toBe(true);
    expect(open).toHaveBeenLastCalledWith(target);
    expect(open).toHaveBeenCalledTimes(4);
  });

  it('opens the browser inside the app when the same address comes straight back', async () => {
    const open = vi.spyOn(Linking, 'openURL').mockResolvedValue(true);
    const url = `https://app.whombat.com/home/join#${INVITE}`;
    expect(forwardHomeLink(url, 100_000)).toBe(true);
    expect(forwardHomeLink(url, 102_000)).toBe(true);
    expect(open).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(browser.openBrowserAsync).toHaveBeenCalledWith(url));
    // Later, the phone is asked again.
    expect(forwardHomeLink(url, 200_000)).toBe(true);
    expect(open).toHaveBeenCalledTimes(2);
  });

  it('leaves every other link to the app', () => {
    const open = vi.spyOn(Linking, 'openURL').mockResolvedValue(true);
    for (const url of [
      null,
      'whombat://inbox',
      'https://app.whombat.com/auth/verify#token=t',
      'https://evil.example/homebox',
    ])
      expect(forwardHomeLink(url, 300_000)).toBe(false);
    expect(open).not.toHaveBeenCalled();
  });

  it('reads a link’s path as the app does: Home’s pages go on, what the Overview’s old `/home` opened stays', () => {
    const open = vi.spyOn(Linking, 'openURL').mockResolvedValue(true);
    expect(forwardHomePath(`/homebox/${BOX}/dashboards/main`)).toBe(true);
    expect(open).toHaveBeenLastCalledWith(`https://app.whombat.com/homebox/${BOX}/dashboards/main`);
    // A Whombat's Home place and its rooms were a home's pages: Home's start, carrying nothing.
    expect(forwardHomePath('/home/rooms/kitchen')).toBe(true);
    expect(forwardHomePath('/home')).toBe(true);
    expect(open).toHaveBeenLastCalledWith('https://app.whombat.com/homebox');
    open.mockClear();
    for (const path of ['/home?tab=connections', '/home?add=1', '/chat?thread=msg_1'])
      expect(forwardHomePath(path)).toBe(false);
    expect(open).not.toHaveBeenCalled();
  });
});
