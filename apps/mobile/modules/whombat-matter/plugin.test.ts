import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
type Mod = (c: Record<string, unknown>) => Promise<{ modResults: Record<string, unknown> }>;
const plugin = require('./app.plugin.cjs') as ((config: object) => { mods: { ios: Record<string, Mod> } }) & {
  TARGET: string;
  KEYCHAIN_GROUP: string;
  GROUP_KEY: string;
};
/** Expo's own Xcode project and the library that edits it, as a prebuild has them. */
const expo = createRequire(require.resolve('expo/package.json'));
const xcode = createRequire(expo.resolve('@expo/config-plugins/package.json'))('xcode') as {
  project(file: string): Project;
};
interface Project {
  parseSync(): Project;
  writeSync(): string;
}

const app = { name: 'Whombat Home', slug: 'whombat-home', version: '1.2.3' };
const ios = { bundleIdentifier: 'com.whombat.home', buildNumber: '1002003' };

/** One of the plugin's turns in a prebuild. */
async function turn(name: string, modResults: unknown, platformProjectRoot = '') {
  const mod = plugin({ ...app, ios: { ...ios } }).mods.ios[name];
  if (!mod) throw new Error(`no ${name} mod`);
  const nextMod = async (c: unknown) => c;
  const done = await mod({ ...app, ios, modRequest: { platformProjectRoot, nextMod }, modResults });
  return done.modResults;
}

describe('the iPhone’s Matter extension', () => {
  let root = '';
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'matter-plugin-'));
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it('shares one Keychain group with the app, after the app’s own', async () => {
    const groups = ['$(AppIdentifierPrefix)com.whombat.home', plugin.KEYCHAIN_GROUP];
    const once = await turn('entitlements', {});
    expect(once['keychain-access-groups']).toEqual(groups);
    expect((await turn('entitlements', once))['keychain-access-groups']).toEqual(groups);
    expect((await turn('infoPlist', {}))[plugin.GROUP_KEY]).toBe(plugin.KEYCHAIN_GROUP);

    await turn('dangerous', {}, root);
    const folder = join(root, plugin.TARGET);
    expect(readdirSync(folder).sort()).toEqual([
      'Info.plist',
      'WhombatHomeMatter.entitlements',
      'WhombatMatterMailbox.swift',
      'WhombatMatterRequestHandler.swift',
    ]);
    // The extension reaches the shared group only, by the name its code reads.
    const entitlements = readFileSync(join(folder, 'WhombatHomeMatter.entitlements'), 'utf8');
    expect(entitlements.match(/<string>[^<]*/g)).toEqual([`<string>${plugin.KEYCHAIN_GROUP}`]);
    const plist = readFileSync(join(folder, 'Info.plist'), 'utf8');
    expect(plist).toContain(`<string>${plugin.KEYCHAIN_GROUP}</string>`);
    expect(plist).toContain('com.apple.matter.support.extension.device-setup');
  });

  it('is a target of its own, signed and numbered with the app, and made once', async () => {
    const file = join(root, 'project.pbxproj');
    const inside = 'package/ios/HelloWorld.xcodeproj/project.pbxproj';
    writeFileSync(file, execFileSync('tar', ['-xzOf', expo.resolve('./template.tgz'), inside]));
    const project = xcode.project(file).parseSync();
    await turn('xcodeproj', project);
    const text = project.writeSync();
    await turn('xcodeproj', project);
    expect(project.writeSync()).toBe(text);
    if (process.env.KEEP_PBXPROJ) writeFileSync(process.env.KEEP_PBXPROJ, text);

    expect(text).toContain('PRODUCT_BUNDLE_IDENTIFIER = "com.whombat.home.WhombatHomeMatter"');
    expect(text).toContain('CODE_SIGN_ENTITLEMENTS = WhombatHomeMatter/WhombatHomeMatter.entitlements');
    expect(text).toContain('CURRENT_PROJECT_VERSION = 1002003');
    for (const part of ['RequestHandler.swift in Sources', 'Mailbox.swift in Sources'])
      expect(text).toContain(`WhombatMatter${part}`);
    expect(text).toContain('WhombatHomeMatter.appex in Copy Files');
  });
});
