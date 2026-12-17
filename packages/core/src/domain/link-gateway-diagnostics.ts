/** Android facts accepted from a fixed USB check. Drop unknown fields at every level.
 * A missing reading is unknown, even when the rest of the check completed. */
import { z } from 'zod';

const number = (max: number, min = 0) => z.number().int().min(min).max(max).optional();
const flag = z.boolean().optional();
const percent = number(100);
const count = number(1000);
const temp = number(1500, -500);
const memory = number(1048576);
const size = number(16777216);
const service = z.enum(['in', 'out', 'emergency', 'off', 'unknown']).optional();

const required = z.enum([
  'read_phone_state',
  'read_phone_numbers',
  'call_phone',
  'send_sms',
  'receive_sms',
  'post_notifications',
]);
const permission = z.enum([
  ...required.options,
  'answer_phone_calls',
  'read_call_log',
  'read_sms',
  'record_audio',

  'receive_mms',
  'read_contacts',
  'access_fine_location',
  'access_coarse_location',
  'bluetooth_connect',
]);

const gateway = z.object({
  installed: flag,
  version_code: number(2147483647),
  target_sdk: number(99, 1),
  enabled_state: z
    .enum(['default', 'enabled', 'disabled', 'disabled_user', 'disabled_until_used', 'unknown'])
    .optional(),
  stopped: flag,
  suspended: flag,
  hidden: flag,
  permissions: z
    .object({
      all_required_granted: flag,
      granted_count: number(256),
      denied_count: number(256),
      missing_required: z.array(required).max(required.options.length).optional(),
      details: z
        .array(
          z.object({
            name: permission,
            required: z.boolean(),
            state: z.enum(['granted', 'denied', 'not_requested', 'unknown']),
          }),
        )
        .max(permission.options.length)
        .optional(),
    })
    .optional(),
  battery_restrictions: z
    .object({
      mode: z.enum(['unrestricted', 'optimized', 'restricted', 'unknown']).optional(),
      doze_exempt: flag,
      background_run: z.enum(['allow', 'restricted', 'default', 'foreground', 'unknown']).optional(),
      standby_bucket: z
        .enum(['exempted', 'active', 'working_set', 'frequent', 'rare', 'restricted', 'never', 'unknown'])
        .optional(),
      hibernated: flag,
      auto_revoke_unused: flag,
      exact_alarm_allowed: flag,
      power_save_mode: flag,
      data_saver_enabled: flag,
    })
    .optional(),
  services: z
    .object({
      recovery_running: flag,
      active_count: number(64),
      foreground_count: number(64),
      restarting_count: number(64),
      max_crash_count: count,
      max_restart_count: count,
      failed_system_services: z
        .array(z.enum(['phone', 'isms', 'telecom', 'audio', 'connectivity', 'wifi', 'usb']))
        .max(7)
        .optional(),
    })
    .refine((s) => within(s.foreground_count, s.active_count))
    .optional(),
  crashes: z
    .object({
      recent_exit_count: number(100),
      crash_count: number(100),
      anr_count: number(100),
      lmk_count: number(100),
      last_exit_reason: z
        .enum([
          'none',
          'crash',
          'crash_native',
          'anr',
          'low_memory',
          'excessive_resource',
          'permission_change',
          'user_requested',
          'user_stopped',
          'init_failure',
          'dependency_died',
          'freezer',
          'package_updated',
          'package_state_change',
          'signaled',
          'exit_self',
          'other',
          'unknown',
        ])
        .optional(),
    })
    .optional(),
  android_errors: z
    .object({
      system_server_crashes: count,
      system_server_anrs: count,
      watchdog_events: count,
      tombstones: count,
      kernel_panics: count,
      app_crashes: count,
      app_anrs: count,
    })
    .optional(),
});

function within(part?: number, total?: number): boolean {
  return part === undefined || total === undefined || part <= total;
}

const boot = z.object({
  uptime_s: number(2147483647),
  boot_completed: flag,
  user_unlocked: flag,
  user_state: z.enum(['unlocked', 'locked', 'unlocking', 'booting', 'stopping', 'unknown']).optional(),
  keyguard_locked: flag,
  boot_count: number(2147483647),
  reboot_reason: z
    .enum([
      'user_requested',
      'update',
      'thermal',
      'power',
      'cold_boot',
      'crash_or_watchdog',
      'recovery',
      'other',
      'unknown',
    ])
    .optional(),
});

const update = z.object({
  status: z
    .enum([
      'idle',
      'checking',
      'available',
      'downloading',
      'verifying',
      'finalizing',
      'needs_reboot',
      'error',
      'rolling_back',
      'disabled',
      'needs_permission',
      'unknown',
    ])
    .optional(),
  progress_percent: percent,
  reboot_required: flag,
  security_update: flag,
  auto_update_disabled: flag,
  active_slot: z.enum(['a', 'b']).optional(),
  android_release: z
    .string()
    .regex(/^[0-9]{1,2}(\.[0-9]{1,2}){0,2}$/)
    .optional(),
  sdk_level: number(99, 1),
  security_patch: z.iso.date().optional(),
});

const network = z.object({
  wifi: z
    .object({
      enabled: flag,
      state: z
        .enum(['connected', 'connecting', 'scanning', 'disconnected', 'disabled', 'unknown'])
        .optional(),
      rssi_dbm: number(0, -126),
      link_speed_mbps: number(100000),
      band: z.enum(['2.4ghz', '5ghz', '6ghz', 'unknown']).optional(),
    })
    .optional(),
  dns: z
    .object({
      private_dns_mode: z.enum(['off', 'opportunistic', 'strict', 'unknown']).optional(),
      servers_configured: flag,
      private_dns_validated: flag,
    })
    .optional(),
  mobile: z
    .object({
      airplane_mode: flag,
      mobile_data_enabled: flag,
      sim_state: z
        .enum([
          'ready',
          'absent',
          'pin_required',
          'puk_required',
          'network_locked',
          'not_ready',
          'error',
          'unknown',
        ])
        .optional(),
      voice_service: service,
      data_service: service,
      data_connection: z
        .enum(['connected', 'connecting', 'disconnected', 'suspended', 'disconnecting', 'unknown'])
        .optional(),
      rat: z.enum(['nr', 'nr_nsa', 'lte', 'umts', 'gsm', 'none', 'unknown']).optional(),
      roaming: flag,
      signal_level: number(4),
    })
    .optional(),
  connectivity: z
    .object({
      default_transport: z.enum(['wifi', 'cellular', 'ethernet', 'vpn', 'none', 'unknown']).optional(),
      validated: flag,
      captive_portal: flag,
      metered: flag,
      vpn_active: flag,
      internet_capability: flag,
    })
    .optional(),
  usb: z
    .object({
      connected: flag,
      configured: flag,
      adb_enabled: flag,
      tethering_mode: z.enum(['ncm', 'rndis', 'none', 'unknown']).optional(),
      tether_active: flag,
      data_role: z.enum(['device', 'host', 'none', 'unknown']).optional(),
      power_role: z.enum(['sink', 'source', 'none', 'unknown']).optional(),
    })
    .optional(),
});

const system = z.object({
  cpu: z
    .object({
      cores: number(64, 1),
      usage_percent: percent,
      load_1m_centi: number(6400),
      load_5m_centi: number(6400),
      load_15m_centi: number(6400),
    })
    .optional(),
  memory: z
    .object({
      total_mb: memory,
      available_mb: memory,
      used_percent: percent,
      swap_total_mb: memory,
      swap_free_mb: memory,
    })
    .refine((m) => within(m.available_mb, m.total_mb) && within(m.swap_free_mb, m.swap_total_mb))
    .optional(),
  storage: z
    .object({
      total_mb: size,
      free_mb: size,
      used_percent: percent,
      low_storage: flag,
    })
    .refine((s) => within(s.free_mb, s.total_mb))
    .optional(),
  battery: z
    .object({
      percent,
      charge: z.enum(['charging', 'full', 'paused', 'unplugged', 'unknown']).optional(),
      plugged: z.enum(['usb', 'ac', 'wireless', 'dock', 'none', 'unknown']).optional(),
      temp_deci_c: number(1000, -500),
      health: z.enum(['good', 'overheat', 'dead', 'over_voltage', 'cold', 'failure', 'unknown']).optional(),
      present: flag,
      voltage_mv: number(20000),
      cycles: number(100000),
      charge_counter_mah: number(50000),
      capacity_percent: number(150),
    })
    .optional(),
});

const hardware = z
  .object({
    thermal: z
      .object({
        status: z
          .enum(['none', 'light', 'moderate', 'severe', 'critical', 'emergency', 'shutdown', 'unknown'])
          .optional(),
        skin_deci_c: temp,
        cpu_deci_c: temp,
        gpu_deci_c: temp,
        battery_deci_c: temp,
        usb_port_deci_c: temp,
        modem_deci_c: temp,
      })
      .optional(),
    modem_present: flag,
    sim_slots_present: number(2),
    sim_slots_ready: number(2),
    mic_muted: flag,
    audio_mode: z
      .enum(['normal', 'ringtone', 'in_call', 'in_communication', 'call_screening', 'unknown'])
      .optional(),
    audio_hal_ok: flag,
    wakefulness: z.enum(['awake', 'asleep', 'dozing', 'dreaming', 'unknown']).optional(),
    stay_on: flag,
    sensor_count: number(256),
    sensors_ok: flag,
    usb_port_connected: flag,
    usb_contaminant: flag,
    verified_boot: z.enum(['green', 'yellow', 'orange', 'red', 'unknown']).optional(),
    bootloader_locked: flag,
    storage_wear_percent: percent,
  })
  .refine((h) => within(h.sim_slots_ready, h.sim_slots_present));

const reason = z.enum([
  'not_installed',
  'package_disabled',
  'package_stopped',
  'package_suspended',
  'service_stopped',
  'service_restarting',
  'user_locked',
  'boot_incomplete',
  'recent_reboot',
  'recent_crash',
  'missing_permissions',
  'battery_restricted',
  'call_active',
  'call_state_unknown',
  'update_pending_reboot',
  'no_network',
  'no_mobile_service',
  'usb_tether_off',
  'low_storage',
  'low_battery',
  'thermal_throttling',
  'system_service_failed',
  'android_errors',
  'usb_contaminant',
  'diagnostics_incomplete',
]);
const recovery = z.object({
  status: z.enum(['healthy', 'degraded', 'needs_recovery', 'unavailable']),
  can_start: z.boolean(),
  recommended_action: z.enum([
    'none',
    'wait_for_boot',
    'unlock_phone',
    'reinstall_gateway',
    'enable_gateway',
    'wait_for_call',
    'start_gateway',
    'grant_permissions',
    'disable_battery_restriction',
    'reboot_for_update',
    'check_hardware',
    'check_network',
    'investigate',
  ]),
  reasons: z.array(reason).max(reason.options.length).optional(),
});

export const LinkGatewayDiagnostics = z.object({
  complete: z.boolean(),
  gateway: gateway.optional(),
  boot: boot.optional(),
  update: update.optional(),
  network: network.optional(),
  system: system.optional(),
  hardware: hardware.optional(),
  recovery: recovery.optional(),
});
export type LinkGatewayDiagnostics = z.infer<typeof LinkGatewayDiagnostics>;
