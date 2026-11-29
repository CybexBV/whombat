import { describe, expect, it } from 'vitest';
import { bulkDoneText, bulkQuestion, bulkWords } from '../hosts/bulk';
import { consoleCloseText } from '../hosts/console';
import {
  fieldError,
  incusDoneText,
  incusGroups,
  incusGuestTabWords,
  incusNewErrors,
  incusServerTabWords,
  incusTaskWhat,
} from '../hosts/incus';
import { libvirtCreateErrors, libvirtGuestTabWords, osVariantNote, storageWord } from '../hosts/libvirt';
import { checksumError, guestNameError, vmErrors } from '../hosts/manage';

describe('the server screens’ checks and words in Dutch', () => {
  it('words a form’s problems in the page’s language, English when none is given', () => {
    expect(guestNameError('')).toBe('Give it a name.');
    expect(guestNameError('', 'nl')).not.toBe(guestNameError(''));
    const vm = {
      vmid: 'x',
      name: '',
      storage: '',
      diskGb: '0',
      cores: '0',
      sockets: '0',
      memoryMb: '0',
      bridge: '',
      vlan: 'x',
    };
    const en = vmErrors(vm as never);
    const nl = vmErrors(vm as never, 'nl');
    for (const key of Object.keys(en) as (keyof typeof en)[])
      if (en[key]) expect(nl[key], key).not.toBe(en[key]);
    expect(checksumError('abc', 'sha256', 'nl')).toContain('SHA256');
    expect(checksumError('abc', 'sha256', 'nl')).toContain('64');
    expect(
      incusNewErrors(
        { name: '', image: '', cpu: '0', memory: 'x', diskGb: 'x', cloudInit: 'x' } as never,
        'nl',
      ),
    ).not.toEqual(
      incusNewErrors({ name: '', image: '', cpu: '0', memory: 'x', diskGb: 'x', cloudInit: 'x' } as never),
    );
    const lv = { name: '', vcpus: 'x', memoryMb: '1', diskGb: '1', storage: '', link: '' } as never;
    expect(libvirtCreateErrors(lv, 'nl').memoryMb).toContain('128 MiB');
    expect(libvirtCreateErrors(lv, 'nl').vcpus).not.toBe(libvirtCreateErrors(lv).vcpus);
  });

  it('names the Incus settings, tabs and changes in Dutch', () => {
    const [en, nl] = [incusGroups(), incusGroups('nl')];
    expect(nl.map((g) => g.id)).toEqual(en.map((g) => g.id));
    expect(nl.flatMap((g) => g.fields.map((f) => f.key))).toEqual(
      en.flatMap((g) => g.fields.map((f) => f.key)),
    );
    expect(nl[0]?.title).not.toBe(en[0]?.title);
    const swap = nl[0]?.fields.find((f) => f.key === 'limits.memory.swap');
    expect(swap?.containersOnly).toBe(true);
    expect(fieldError({ key: 'x', kind: 'text', label: '', unset: '' }, 'a b', 'nl')).not.toBe(
      fieldError({ key: 'x', kind: 'text', label: '', unset: '' }, 'a b'),
    );
    expect(incusServerTabWords('nl').storage).not.toBe(incusServerTabWords().storage);
    expect(incusGuestTabWords('nl').devices).not.toBe(incusGuestTabWords().devices);
    expect(libvirtGuestTabWords('nl').options).not.toBe(libvirtGuestTabWords().options);
    expect(incusTaskWhat('guest.clone', 'web', 'nl')).toContain('web');
    expect(incusTaskWhat('guest.clone', 'web', 'nl')).not.toBe(incusTaskWhat('guest.clone', 'web'));
    expect(incusDoneText('volume.delete', 'data', 'nl')).toContain('data');
    expect(incusDoneText('volume.delete', 'data', 'nl')).not.toBe(incusDoneText('volume.delete', 'data'));
  });

  it('says a console’s end, bulk power and libvirt notes in Dutch', () => {
    expect(consoleCloseText('revoked', 'nl')).not.toBe(consoleCloseText('revoked'));
    expect(consoleCloseText('nothing', 'nl')).toBe('');
    expect(bulkWords('nl').stop.label).not.toBe(bulkWords().stop.label);
    expect(bulkQuestion('stop', 3, 'nl').title).toContain('3');
    expect(bulkQuestion('stop', 3, 'nl').title).not.toBe(bulkQuestion('stop', 3).title);
    const failed = [{ name: 'web', message: 'Offline.' }];
    expect(bulkDoneText('reboot', 3, failed, 'nl')).toContain('web: Offline');
    expect(bulkDoneText('reboot', 3, failed, 'nl')).not.toBe(bulkDoneText('reboot', 3, failed));
    expect(storageWord('folder:isos', 'nl')).not.toBe(storageWord('folder:isos'));
    const win = { id: 'win11', label: 'Windows 11', firmware: 'uefi', tpm: true } as never;
    expect(osVariantNote(win, { uefi: false, tpm: true } as never, 'nl')?.text).toContain('Windows 11');
    expect(osVariantNote(win, { uefi: true, tpm: true } as never, 'nl')?.text).not.toBe(
      osVariantNote(win, { uefi: true, tpm: true } as never)?.text,
    );
  });
});
