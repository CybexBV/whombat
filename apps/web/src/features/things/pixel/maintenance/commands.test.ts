import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { APPS_INVENTORY_CMD, APPS_RESOURCES_CMD, parseAppInventoryOutput } from './apps';
import { HARDWARE_POWER_USB_CMD, HARDWARE_SENSORS_THERMAL_CMD } from './hardware';
import { NETWORK_STATE_CMD } from './network';
import { DEBUG_RECOVERY_STATUS_CMD, OPEN_GATEWAY_SCREEN_COMMANDS } from './recovery';
import { parseSafetyOutput, SAFETY_PROBE_CMD } from './safety';
import { OPEN_UPDATE_SCREEN_CMD, UPDATE_PREFLIGHT_ENV_CMD, UPDATE_STATUS_CMD } from './updates';

// The fake ADB peer returns filtered facts. Check that the actual scripts can
// produce them, including the quotes and newlines in the compiled commands.
describe.skipIf(process.platform === 'win32')('Android shell filters', () => {
  it('parses each fixed command without starting an Android activity', () => {
    for (const command of [
      APPS_INVENTORY_CMD,
      APPS_RESOURCES_CMD,
      SAFETY_PROBE_CMD,
      HARDWARE_POWER_USB_CMD,
      HARDWARE_SENSORS_THERMAL_CMD,
      NETWORK_STATE_CMD,
      DEBUG_RECOVERY_STATUS_CMD,
      ...Object.values(OPEN_GATEWAY_SCREEN_COMMANDS),
      OPEN_UPDATE_SCREEN_CMD,
      UPDATE_PREFLIGHT_ENV_CMD,
      UPDATE_STATUS_CMD,
    ]) {
      execFileSync('/bin/sh', ['-n', '-c', command]);
    }
  });

  it('filters a package dump down to version, category and user state', () => {
    const script = `
      cmd() { case "$*" in *" -s "*) echo 'package:com.example.app versionCode:33';; esac; }
      dumpsys() {
        echo '  Package [com.example.app] (abcd):
          versionName=1.2.3
          flags=[ SYSTEM UPDATED_SYSTEM_APP ]
          User 0: installed=true suspended=false enabled=1 stopped=true
          unrecognized=private-marker'
      }
    `;
    const filtered = execFileSync('/bin/sh', ['-c', script + APPS_INVENTORY_CMD], { encoding: 'utf8' });
    expect(filtered).not.toContain('private-marker');
    expect(parseAppInventoryOutput(filtered).get('com.example.app')).toMatchObject({
      versionName: '1.2.3',
      versionCode: 33,
      updatedSystemApp: true,
      stopped: true,
    });
  });

  it('checks both modems and keyguard without returning private fields', () => {
    const script = `
      getprop() {
        case "$1" in
          ro.product.model) echo 'Pixel 9 Pro XL';;
          ro.product.device) echo komodo;;
          sys.boot_completed) echo 1;;
          sys.user.0.ce_available) echo true;;
        esac
      }
      dumpsys() {
        case "$3" in
          window) echo '    KeyguardServiceDelegate
            showing=false
            inputRestricted=false
            occluded=false';;
          telephony.registry) echo '  Phone Id=0
            mCallState=0
            mCallIncomingNumber=private-marker
            Phone Id=1
            mCallState=1
            mDefaultPhoneId=0';;
          audio) echo '  In mode: MODE_NORMAL';;
        esac
      }
    `;
    const filtered = execFileSync('/bin/sh', ['-c', script + SAFETY_PROBE_CMD], { encoding: 'utf8' });
    expect(filtered).not.toContain('private-marker');
    expect(parseSafetyOutput(filtered)).toMatchObject({
      line: 'ringing',
      modemCount: 2,
      keyguard: 'unlocked',
      deviceVerified: true,
      adbSafeForInput: false,
    });
  });
});
