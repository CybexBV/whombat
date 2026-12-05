import { describe, expect, it } from 'vitest';
import { apnsControlEnv } from './services.ts';

describe("control's APNs settings on the dev stack (IN-518)", () => {
  it("sends nothing without a key, refuses half the settings, and uses Apple's production host by default", () => {
    expect(apnsControlEnv({})).toEqual({});
    expect(() => apnsControlEnv({ WB_MGD_APNS_KEY_FILE: '/k.p8' })).toThrow(/WB_MGD_APNS_KEY_ID/);
    expect(
      apnsControlEnv({
        WB_MGD_APNS_KEY_FILE: '/k.p8',
        WB_MGD_APNS_KEY_ID: 'KEY1',
        WB_MGD_APNS_TEAM_ID: 'TEAM1',
      }),
    ).toMatchObject({
      APNS_KEY_FILE: '/k.p8',
      APNS_KEY_ID: 'KEY1',
      APNS_TEAM_ID: 'TEAM1',
      APNS_TOPIC: 'com.whombat.mobile',
      APNS_HOST: 'https://api.push.apple.com',
    });
  });
});
