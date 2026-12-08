import { describe, expect, it } from 'vitest';
import { evcsPageUrl, evcsUptime, newerVersion, parseEvcsWeb } from './evcs-web';

/** The station's `/commonDataRead` answer, its shape as firmware 2.05 gives it (stand-in serial, address and network). */
const COMMON = {
  pid: 'C026',
  un: '',
  wp: '-73',
  fw: 'v2.05',
  sn: 'HQ0000EXAMPLE',
  ip: '192.168.1.60',
  pwr: 0.0,
  cur: 0.0,
  dt: '2026.12.08 20:25:41',
  ut: '00:07:26',
  tsrc: 'SNTP',
  ble: 1,
  invErr: 0,
  iCurrLim: 63.0,
  fwUpdActive: 0,
  dFwUpdActive: 0,
  fwUpdOnlV: 'v2.10',
  fwUpdOnlS: '',
  fwUpdOnlL: '',
  fwUpdOnlP: 0,
  fwUpdOnlR: 0,
  ssid: 'Example',
  wst: 2,
  hrv: 10,
};

describe('the charging station’s web page', () => {
  it('says its firmware, the newer one it found, its signal and how long it has run', () => {
    expect(parseEvcsWeb(COMMON)).toEqual({
      firmware: '2.05',
      available: '2.10',
      updating: false,
      wifiDbm: -73,
      uptimeS: 446,
    });
  });

  it('has nothing to install when the version online is the one it runs, or older', () => {
    expect(parseEvcsWeb({ ...COMMON, fwUpdOnlV: 'v2.05' })?.available).toBeNull();
    expect(parseEvcsWeb({ ...COMMON, fwUpdOnlV: 'v2.04' })?.available).toBeNull();
    expect(parseEvcsWeb({ ...COMMON, fwUpdOnlV: '' })?.available).toBeNull();
  });

  it('says an update is under way, of the station or its display', () => {
    expect(parseEvcsWeb({ ...COMMON, fwUpdActive: 1 })?.updating).toBe(true);
    expect(parseEvcsWeb({ ...COMMON, dFwUpdActive: 1 })?.updating).toBe(true);
  });

  it('leaves out what it doesn’t say', () => {
    expect(parseEvcsWeb({ fw: 'v2.05', wp: '0' })).toEqual({
      firmware: '2.05',
      available: null,
      updating: false,
      wifiDbm: null,
      uptimeS: null,
    });
    expect(parseEvcsWeb('not json')).toBeNull();
  });

  it('reads an uptime of days', () => {
    expect(evcsUptime('3 days, 04:05:06')).toBe(3 * 86_400 + 4 * 3600 + 5 * 60 + 6);
    expect(evcsUptime('1 day, 00:00:01')).toBe(86_401);
    expect(evcsUptime('soon')).toBeNull();
  });

  it('orders versions by their numbers, a release after its test builds', () => {
    expect(newerVersion('2.10', '2.05')).toBe(true);
    expect(newerVersion('2.05', '2.10')).toBe(false);
    expect(newerVersion('2.10', '2.10~3')).toBe(true);
    expect(newerVersion('3.00', '2.99')).toBe(true);
  });

  it('opens on port 80 of the station’s host', () => {
    expect(evcsPageUrl('http://192.168.1.60:502')).toBe('http://192.168.1.60/');
  });
});
