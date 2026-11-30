import { describe, expect, it } from 'vitest';
import { DISK_CACHES, HOTPLUG_WORDS, OS_TYPES } from './config';
import { forwardWords } from './libvirt';
import { CONTENT_WORDS } from './manage';
import { hostOptions, optionKey } from './options';

describe('the servers’ option lists', () => {
  it('keeps the English lists as they are', () => {
    const en = hostOptions();
    expect(en.diskCaches).toEqual(DISK_CACHES);
    expect(en.osTypes).toEqual(OS_TYPES);
  });

  it('words each list in the page’s language, keeping values and product names', () => {
    const en = hostOptions('en-GB');
    const nl = hostOptions('nl-NL');
    for (const [name, list] of Object.entries(nl)) {
      const english = en[name as keyof typeof en];
      if (!Array.isArray(list) || !Array.isArray(english)) {
        // A table of words by value: the same values in every language.
        expect(Object.keys(list), name).toEqual(Object.keys(english));
        continue;
      }
      expect(
        list.map((o) => o.value),
        name,
      ).toEqual(english.map((o) => o.value));
    }
    expect(en.hotplugWords).toEqual(HOTPLUG_WORDS);
    expect(nl.hotplugWords.disk).not.toBe(HOTPLUG_WORDS.disk);
    expect(nl.contentWords.iso).not.toBe(CONTENT_WORDS.iso);
    expect(nl.nicModelWords.e1000).toBe('Intel E1000');
    expect(nl.diskCaches.find((o) => o.value === '')?.label).not.toBe(DISK_CACHES[0]?.label);
    expect(nl.backupSchedulePresets.find((o) => o.value === 'mon..fri 22:00')?.label).toContain('22:00');
    // A product's name says the same in every language.
    expect(nl.scsiControllers.find((o) => o.value === 'pvscsi')?.label).toBe('VMware PVSCSI');
  });

  it('keys an option by its value', () => {
    expect(optionKey('')).toBe('blank');
    expect(optionKey('@hourly')).toBe('_hourly');
    expect(optionKey('host-model')).toBe('host-model');
  });

  it('names a libvirt network’s way out in the page’s language', () => {
    expect(forwardWords({ forward: 'bridge', bridge: 'br0' })).toBe('Bridged to br0');
    expect(forwardWords({ forward: 'bridge', bridge: 'br0' }, 'nl-NL')).toContain('br0');
    expect(forwardWords({ forward: null, bridge: null }, 'nl-NL')).not.toBe(
      forwardWords({ forward: null, bridge: null }),
    );
  });
});
