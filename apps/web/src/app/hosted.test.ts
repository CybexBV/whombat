import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  contentSecurityPolicy,
  HOME_LAN_WORKER_POLICY,
  hostedPermissions,
  sandboxContentSecurityPolicy,
} from '../../hosted';

const OPTIONS = { controlUrl: 'https://api.whombat.com', relayOrigins: ['wss://relay.whombat.com'] };
const directives = (policy: string) =>
  Object.fromEntries(policy.split('; ').map((d) => [d.split(' ')[0], d.split(' ').slice(1).join(' ')]));

describe('the hosted CSP (AP-23, AP-320, AP-326)', () => {
  it('allows only this origin’s frames and object URLs for media, nothing wider', () => {
    const app = directives(contentSecurityPolicy(OPTIONS, true));
    expect(app['img-src']).toBe("'self' blob: data: https://tile.openstreetmap.org");
    expect(app['frame-src']).toBe("'self'");
    expect(app['media-src']).toBe('blob:');
    expect(app['object-src']).toBe("'none'");
    expect(app['script-src']).toBe("'self'");
    expect(app['style-src']).toBe("'self'");
    expect(app['frame-ancestors']).toBe("'none'");
  });

  it('reaches control, the relay and its workers, a box’s Tailscale name and own address; the box’s own page its own origin and manual address search', () => {
    expect(directives(contentSecurityPolicy(OPTIONS, true))['connect-src']).toBe(
      'https://api.whombat.com wss://relay.whombat.com wss://*.relay.whombat.com wss://*.ts.net:* wss://*.whombat.app https://nominatim.openstreetmap.org/search',
    );
    // The open route's relays stay allowed whatever relay a build talks to (the harness's own).
    expect(
      directives(contentSecurityPolicy({ ...OPTIONS, relayOrigins: ['wss://relay.example'] }, true))[
        'connect-src'
      ],
    ).toContain('wss://relay.example wss://relay.whombat.com wss://*.relay.whombat.com');
    const box = directives(contentSecurityPolicy({ ...OPTIONS, box: true }, true));
    expect(box['connect-src']).toBe("'self' https://nominatim.openstreetmap.org/search");
    expect(box['upgrade-insecure-requests']).toBeUndefined();
  });

  it('isolates the Home socket in the dedicated worker and keeps upgrades on for the page', () => {
    const page = directives(contentSecurityPolicy(OPTIONS, true));
    expect(page['upgrade-insecure-requests']).toBeDefined();
    expect(page['worker-src']).toBe("'self'");
    expect(directives(HOME_LAN_WORKER_POLICY)).toEqual({
      'default-src': "'none'",
      'connect-src': 'ws://*:4792/app',
      'frame-ancestors': "'none'",
    });
  });

  it('allows the app alone to ask for a location pin and forbids it on preview pages', () => {
    expect(hostedPermissions(false)).toContain('geolocation=(self)');
    expect(hostedPermissions(true)).toContain('geolocation=()');
  });

  it('lets the preview frame run scripts with embedded assets only', () => {
    const frame = directives(sandboxContentSecurityPolicy(true));
    expect(frame).toEqual({
      'default-src': "'none'",
      'script-src': "'self' 'unsafe-inline' data:",
      'style-src': "'unsafe-inline'",
      'img-src': 'data: blob:',
      'font-src': 'data:',
      'media-src': 'data: blob:',
      'connect-src': "'none'",
      'form-action': "'none'",
      'frame-src': "'none'",
      'base-uri': "'none'",
      'frame-ancestors': "'self'",
    });
    expect(sandboxContentSecurityPolicy(false)).not.toContain('frame-ancestors');
  });

  it('is the policy the static frame page carries as a meta', () => {
    const page = readFileSync(resolve(import.meta.dirname, '../../public/sandbox/html-frame.html'), 'utf8');
    expect(page).toContain(`content="${sandboxContentSecurityPolicy(false)}"`);
    expect(page).toContain('<script src="/sandbox/html-frame.js"></script>');
  });
});
