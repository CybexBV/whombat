/**
 * The ways to set up a device name the places that exist on a device that's already set up: the settings page by its
 * own title and the buttons on it by their own labels, in every language, so a rename can't leave them pointing nowhere.
 */
import { describe, expect, it } from 'vitest';
import { settingsPageWords } from '../settingsPages';
import { linkText } from './community';
import { managedCopyText } from './copy';
import { passkeyCopy } from './passkeys';
import { thisWhombatText } from './this-whombat';

describe.each(['en', 'nl'])('where to add a device, in %s', (locale) => {
  const page = settingsPageWords('Dusty', locale).security.title;

  it('Set up this device names Sign-in and security and its buttons that give a link', () => {
    const way = managedCopyText(locale).setup.ways[0];
    expect(way).toContain(page);
    // “Add a computer” where the Whombat pairs with a code, “Show QR code” where it makes a link (its own address).
    expect(way).toContain(thisWhombatText(locale).addComputer);
    expect(way).toContain(linkText(locale).device.make);
    // An already set-up phone has its own button.
    expect(way).toContain(managedCopyText(locale).addLink.show);
  });

  it('a passkey that isn’t on this device sends you to Sign-in and security', () => {
    expect(passkeyCopy(locale).errors.none).toContain(page);
  });
});
