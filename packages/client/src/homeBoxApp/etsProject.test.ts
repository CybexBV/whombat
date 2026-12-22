/**
 * Original, synthetic ETS-shaped projects. No customer export, manufacturer catalogue, ETS software
 * or licensed KNX schema is bundled. The same shared ZIP writer makes the fixtures for both runtimes.
 */
import { crc32, type ZipInput, zipStored } from '@whombat/core/text';
import { encodeUtf8 } from '@whombat/core/text/utf8';
import { deflateRaw } from '@whombat/protocol/frame';
import { describe, expect, it, vi } from 'vitest';
import {
  ETS_PROJECT_MAX_BYTES,
  parseEtsGroups,
  parseEtsProject,
  readEtsGroups,
  readEtsProject,
} from './etsProject';
import { KNX_PROJECT_TYPES } from './knxDevicesForm';

const INFO = 'P-00AB/project.xml';
const DATA = 'P-00AB/0.xml';
const HEADER =
  '\uFEFF<?xml version="1.0" encoding="utf-8"?>\n' +
  '<KNX xmlns="http://knx.org/xml/project/21" CreatedBy="ETS6"><Project Id="P-00AB">';
const FOOTER = '</Project></KNX>';
const PROJECT = `${HEADER}<ProjectInformation Name="private-home" GroupAddressStyle="ThreeLevel"/>${FOOTER}`;
const GROUP = '<GroupAddress Id="P-00AB-0_GA-1" Address="2308" Name="Kitchen" DatapointType="DPST-1-1" />';

function installation(groups = GROUP) {
  return [
    HEADER,
    '<Installations><Installation Id="P-00AB-0_I-1" BCUKey="private-key">',
    '<Topology/><GroupAddresses><GroupRanges>',
    '<GroupRange Name="private-floor"><GroupRange Name="private-room">',
    groups,
    '</GroupRange></GroupRange></GroupRanges></GroupAddresses>',
    '</Installation></Installations>',
    FOOTER,
  ].join('');
}

function file(path: string, xml: string): ZipInput {
  return { path, bytes: encodeUtf8(xml) };
}

function join(parts: Uint8Array[]) {
  const bytes = new Uint8Array(parts.reduce((size, part) => size + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    bytes.set(part, offset);
    offset += part.length;
  }
  return bytes;
}

function archive(xml = installation(), info = PROJECT, ...other: ZipInput[]) {
  return join(zipStored([file(INFO, info), file(DATA, xml), ...other]));
}

function view(bytes: Uint8Array) {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

/** Change only the last entry into a raw DEFLATE entry, optionally with a streaming ZIP data descriptor. */
function compressed(xml: string, descriptor = false) {
  const raw = encodeUtf8(xml);
  const packed = deflateRaw(raw);
  const parts = zipStored([file(INFO, PROJECT), { path: DATA, bytes: packed }]);
  const local = view(parts[2] as Uint8Array);
  const central = view(parts[5] as Uint8Array);
  local.setUint16(8, 8, true);
  central.setUint16(10, 8, true);
  central.setUint32(16, crc32(raw), true);
  central.setUint32(24, raw.length, true);
  if (descriptor) {
    local.setUint16(6, 8, true);
    central.setUint16(8, 8, true);
    local.setUint32(14, 0, true);
    local.setUint32(18, 0, true);
    local.setUint32(22, 0, true);
    const tail = new Uint8Array(16);
    const sizes = view(tail);
    sizes.setUint32(0, 0x08074b50, true);
    sizes.setUint32(4, crc32(raw), true);
    sizes.setUint32(8, packed.length, true);
    sizes.setUint32(12, raw.length, true);
    const end = view(parts[6] as Uint8Array);
    end.setUint32(16, end.getUint32(16, true) + tail.length, true);
    parts.splice(4, 0, tail);
  } else {
    local.setUint32(14, crc32(raw), true);
    local.setUint32(22, raw.length, true);
  }
  return join(parts);
}

describe('local ETS review', () => {
  it.each([
    ['20', []],
    ['22', [file('P-00AB.certificate', 'private-certificate')]],
  ] as const)('reads schema %s with signature files beside the project folder', (version, extras) => {
    const schema = (xml: string) => xml.replace('project/21', `project/${version}`);
    const bytes = archive(
      schema(installation()),
      schema(PROJECT),
      file('P-00AB.signature', 'private-signature'),
      ...extras,
    );
    expect(parseEtsProject(bytes)).toMatchObject({
      ok: true,
      reviewRequired: true,
      candidates: [{ address: '1/1/4', dpt: '1.001' }],
    });
  });

  it('recognizes the ETS4 Project.xml layout without inferring a type from a linked object', () => {
    const ets4 = (xml: string) => xml.replace('project/21', 'project/11').replace('ETS6', 'ETS4');
    const xml = installation(GROUP.replace(' DatapointType="DPST-1-1"', '')).replace(
      '<Topology/>',
      '<Topology><ComObjectInstanceRef DatapointType="DPST-1-1">' +
        '<Connectors><Send GroupAddressRefId="P-00AB-0_GA-1"/></Connectors></ComObjectInstanceRef></Topology>',
    );
    const bytes = join(
      zipStored([
        file('P-00AB.signature', 'private-signature'),
        file('P-00AB/Project.xml', ets4(PROJECT)),
        file(DATA, ets4(xml)),
      ]),
    );
    expect(parseEtsProject(bytes)).toEqual({ ok: false, problem: 'no_candidates' });
  });

  it('accepts a legacy namespace with the standard schema declarations and a single group range', () => {
    const legacy = (xml: string) =>
      xml
        .replace('project/21', 'project/14')
        .replace(
          'CreatedBy="ETS6"',
          'xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:xsd="http://www.w3.org/2001/XMLSchema"',
        );
    const xml = installation().replace('<GroupRange Name="private-room">', '').replace('</GroupRange>', '');
    expect(parseEtsProject(archive(legacy(xml), legacy(PROJECT)))).toMatchObject({
      ok: true,
      candidates: [{ address: '1/1/4', dpt: '1.001' }],
    });
  });

  it('only previews explicitly typed groups and never pairs them, even when labels suggest a direction', () => {
    const xml = installation(
      [
        `<!--${GROUP}--><![CDATA[${GROUP}]]>`,
        '<GroupAddress Address="1" DatapointType="DPST-1-1" Name="Hall &amp; stair &#x1F4A1; send" />',
        '<GroupAddress Address="65535" DatapointType="DPST-5-1" Name="Hal&#32;terugmelding" Security="Off"></GroupAddress>',
        '<GroupAddress Address="2308" Name="Light without a type" />',
        '<GroupAddress Address="2309" DatapointType="DPT-1" />',
        '<GroupAddress Address="2310" DatapointType="DPST-1-1 DPST-1-2" />',
        '<GroupAddress Address="2311" DatapointType="DPST-1-1" Security="On" />',
        '<GroupAddress Address="2312" DatapointType="DPST-9-1" />',
      ].join(''),
    );
    const bytes = archive(
      xml,
      PROJECT,
      file('M-0001/Hardware.xml', GROUP),
      file('knx_master.xml', 'private-data'),
    );
    expect(parseEtsProject(bytes)).toEqual({
      ok: true,
      reviewRequired: true,
      skipped: 5,
      candidates: [
        {
          address: '0/0/1',
          dpt: '1.001',
          name: 'Hall & stair 💡 send',
          duplicate: false,
          alreadyMapped: false,
        },
        {
          address: '31/7/255',
          dpt: '5.001',
          name: 'Hal terugmelding',
          duplicate: false,
          alreadyMapped: false,
        },
      ],
    });
  });

  it.each([false, true])('reads DEFLATE from a byte view (data descriptor %s)', (descriptor) => {
    const bytes = compressed(installation(), descriptor);
    const slice = join([new Uint8Array(3), bytes, new Uint8Array(4)]).subarray(3, 3 + bytes.length);
    expect(parseEtsProject(slice)).toEqual({
      ok: true,
      reviewRequired: true,
      skipped: 0,
      candidates: [
        { address: '1/1/4', dpt: '1.001', name: 'Kitchen', duplicate: false, alreadyMapped: false },
      ],
    });
  });

  it('marks every duplicate, including clashes with skipped groups and known mappings', () => {
    const xml = installation(
      [
        GROUP,
        '<GroupAddress Address="2308" DatapointType="DPST-5-1" />',
        '<GroupAddress Address="2309" DatapointType="DPST-1-1" />',
        '<GroupAddress Address="2309" DatapointType="DPST-9-1" />',
        '<GroupAddress Address="2310" DatapointType="DPST-1-1" />',
      ].join(''),
    );
    expect(parseEtsProject(archive(xml), ['1/1/6'])).toMatchObject({
      ok: true,
      skipped: 1,
      candidates: [
        { address: '1/1/4', duplicate: true, alreadyMapped: false },
        { address: '1/1/4', duplicate: true, alreadyMapped: false },
        { address: '1/1/5', duplicate: true, alreadyMapped: false },
        { address: '1/1/6', duplicate: true, alreadyMapped: true },
      ],
    });
  });

  it('keeps secrets, notes, file paths and unsafe labels out of the preview', () => {
    const xml = installation(
      [
        '<GroupAddress Address="1" Name="password=private-value" DatapointType="DPST-1-1" />',
        '<GroupAddress Address="2" Name="&lt;private-tag&gt;" DatapointType="DPST-1-1" />',
        '<GroupAddress Address="3" Name="&#x202e;Hall&#xA; light" Description="private-note" DatapointType="DPST-1-1" />',
      ].join(''),
    );
    const result = parseEtsProject(archive(xml, PROJECT, file('private-file.xml', 'private-data')));
    expect(result).toMatchObject({
      ok: true,
      candidates: [{ name: null }, { name: null }, { name: 'Hall light' }],
    });
    expect(JSON.stringify(result)).not.toContain('private');
  });

  it('returns no suggestions for a project with only generic or non-light groups', () => {
    const xml = installation(GROUP.replace('DPST-1-1', 'DPT-5'));
    expect(parseEtsProject(archive(xml))).toEqual({ ok: false, problem: 'no_candidates' });
  });
});

describe('reject the whole project on ambiguity or damage', () => {
  it.each([
    ['a protected inner archive', join(zipStored([file('P-00AB.zip', 'private')]))],
    [
      'a protected project alongside plaintext',
      archive(installation(), PROJECT, file('P-00AB.zip', 'private')),
    ],
    ['a password marker', archive(installation(), PROJECT.replace('Name=', 'PasswordHash="private" Name='))],
    [
      'a password element',
      archive(installation(), PROJECT.replace(FOOTER, `<PasswordHash>private</PasswordHash>${FOOTER}`)),
    ],
    ['an encrypted project', archive(installation().replace('BCUKey', 'Encrypted'))],
  ])('does not open %s', (_label, bytes) => {
    expect(parseEtsProject(bytes)).toEqual({ ok: false, problem: 'protected' });
  });

  it('checks for encryption even on a signature that it will never read', () => {
    const bytes = join(
      zipStored([file('P-00AB.signature', 'private'), file(INFO, PROJECT), file(DATA, installation())]),
    );
    view(bytes).setUint16(6, 1, true);
    expect(parseEtsProject(bytes)).toEqual({ ok: false, problem: 'protected' });
  });

  it.each([
    ['central', 8, 1],
    ['local', 6, 1],
    ['central', 8, 64],
    ['local', 8, 99],
  ] as const)('checks encryption in the %s header (offset %i, value %i)', (which, offset, word) => {
    const bytes = archive();
    const start = which === 'local' ? 0 : view(bytes).getUint32(bytes.length - 6, true);
    view(bytes).setUint16(start + offset, word, true);
    expect(parseEtsProject(bytes)).toEqual({ ok: false, problem: 'protected' });
  });

  it.each([
    ['a raw XML document', encodeUtf8(installation())],
    ['a renamed unrelated ZIP', join(zipStored([file('0.xml', installation())]))],
    ['a missing project description', join(zipStored([file(DATA, installation())]))],
    ['multiple installations', archive(installation(), PROJECT, file('P-00AB/1.xml', installation()))],
    ['another project', archive(installation(), PROJECT, file('P-00AC/0.xml', installation()))],
    ['another project’s signature', archive(installation(), PROJECT, file('P-00AC.signature', 'private'))],
    ['an unknown project file', archive(installation(), PROJECT, file('P-00AB.signature.bak', 'private'))],
    ['two project descriptions', archive(installation(), PROJECT, file('P-00AB/Project.xml', PROJECT))],
    ['an ambiguous path', archive(installation(), PROJECT, file('P-00AB/./0.xml', installation()))],
    ['a repeated path', archive(installation(), PROJECT, file(DATA, installation()))],
    ['a case alias', archive(installation(), PROJECT, file('p-00ab/0.xml', installation()))],
    ['traversal', archive(installation(), PROJECT, file('../private', 'private'))],
    ['a truncated archive', archive().subarray(0, -4)],
    ['a damaged CRC', archive().fill(42, 64, 65)],
    ['a different local name', archive().fill(42, 32, 33)],
    [
      'a damaged data descriptor',
      compressed(installation(), true).fill(
        42,
        -22 - 46 * 2 - DATA.length - INFO.length - 4,
        -22 - 46 * 2 - DATA.length - INFO.length,
      ),
    ],
  ])('rejects %s', (_label, bytes) => {
    expect(parseEtsProject(bytes)).toEqual({ ok: false, problem: expect.any(String) });
  });

  it('caps inflation even when both headers claim a smaller XML size', () => {
    const bytes = compressed(installation(GROUP.repeat(50)));
    const header = view(bytes);
    const central = header.getUint32(bytes.length - 6, true) + 46 + INFO.length;
    const local = header.getUint32(central + 42, true);
    header.setUint32(central + 24, 200, true);
    header.setUint32(local + 22, 200, true);
    expect(parseEtsProject(bytes)).toEqual({ ok: false, problem: 'too_big' });
  });

  it('refuses oversized directories and project metadata before opening a document', () => {
    const bytes = archive();
    const footer = view(bytes);
    footer.setUint16(bytes.length - 14, 4097, true);
    footer.setUint16(bytes.length - 12, 4097, true);
    expect(parseEtsProject(bytes)).toEqual({ ok: false, problem: 'too_big' });
    expect(parseEtsProject(archive(installation(), 'x'.repeat(1024 * 1024 + 1)))).toEqual({
      ok: false,
      problem: 'too_big',
    });
  });

  it('rejects invalid UTF-8 even when the entry checksum is correct', () => {
    const info = file(INFO, PROJECT);
    info.bytes[0] = 0xff;
    const bytes = join(zipStored([info, file(DATA, installation())]));
    expect(parseEtsProject(bytes)).toEqual({ ok: false, problem: 'unsupported' });
  });

  it('turns away links, unrecognized compression and a local-only method change', () => {
    const link = archive();
    const central = view(link).getUint32(link.length - 6, true);
    view(link).setUint32(central + 38, 0xa0000000, true);
    expect(parseEtsProject(link)).toEqual({ ok: false, problem: 'unsupported' });
    const method = archive();
    view(method).setUint16(central + 10, 12, true);
    expect(parseEtsProject(method)).toEqual({ ok: false, problem: 'unsupported' });
    const mismatch = archive();
    view(mismatch).setUint16(8, 8, true);
    expect(parseEtsProject(mismatch)).toEqual({ ok: false, problem: 'invalid' });
  });

  it.each([
    ['mismatched project', installation().replace('P-00AB', 'P-00BC')],
    ['a second project', installation().replace(FOOTER, '</Project><Project Id="P-00AB"/></KNX>')],
    ['unknown namespace', installation().replace('project/21', 'project/99')],
    ['mixed namespaces', installation().replace('project/21', 'project/20')],
    ['a namespace override', installation(GROUP.replace('Name=', 'xmlns="private" Name='))],
    ['a false schema declaration', installation().replace('CreatedBy', 'xmlns:xsi')],
    ['a group outside the ranges', installation().replace('<Topology/>', GROUP)],
    ['a second installation', installation().replace('</Installations>', '<Installation/></Installations>')],
    ['a DTD', installation().replace('<KNX', '<!DOCTYPE KNX [<!ENTITY x SYSTEM "private">]><KNX')],
    ['a processing instruction', installation(`${GROUP}<?target private?>`)],
    ['a second root', `${installation()}<KNX/>`],
    ['text outside the root', `${installation()}private`],
    ['a malformed closing tag', installation().replace('</Installations>', '</Installation>')],
    ['an unknown entity', installation(GROUP.replace('Kitchen', '&private;'))],
    ['an invalid numeric reference', installation(GROUP.replace('Kitchen', '&#xD800;'))],
    ['a duplicate attribute', installation(GROUP.replace('Name=', 'Name="private" Name='))],
    ['missing space between attributes', installation(GROUP.replace(' Name=', 'Name='))],
  ])('rejects %s without returning a partial preview', (_label, xml) => {
    expect(parseEtsProject(archive(xml))).toEqual({ ok: false, problem: expect.any(String) });
  });

  it.each(['0', '-1', '65536', '', '1/1/4', '1e3', '2308x'])('refuses the address %j', (address) => {
    const xml = installation(GROUP + GROUP.replace('2308', address));
    expect(parseEtsProject(archive(xml))).toEqual({ ok: false, problem: 'invalid' });
  });

  it('bounds nesting, group counts and attribute lengths', () => {
    for (const extra of [
      '<A>'.repeat(48) + '</A>'.repeat(48),
      GROUP.repeat(4096),
      `<A b="${'x'.repeat(65_537)}"/>`,
      '&amp;'.repeat(14_000),
    ]) {
      expect(parseEtsProject(archive(installation(GROUP + extra)))).toEqual({
        ok: false,
        problem: 'too_big',
      });
    }
  });
});

describe('read the chosen file within a limit', () => {
  it('rejects the wrong extension and known oversized files before reading', async () => {
    const read = vi.fn(async () => archive());
    await expect(readEtsProject({ name: 'home.zip', size: null, read })).resolves.toEqual({
      ok: false,
      problem: 'not_project',
    });
    await expect(
      readEtsProject({ name: 'home.knxproj', size: ETS_PROJECT_MAX_BYTES + 1, read }),
    ).resolves.toEqual({ ok: false, problem: 'too_big' });
    expect(read).not.toHaveBeenCalled();
  });

  it('checks size again after a bounded read and compares existing addresses', async () => {
    const read = vi.fn(async (_limit: number) => archive());
    const source = { name: 'private.KNXPROJ', size: null, read };
    await expect(readEtsProject(source, ['1/1/4'])).resolves.toMatchObject({
      ok: true,
      candidates: [{ alreadyMapped: true }],
    });
    expect(read).toHaveBeenCalledWith(ETS_PROJECT_MAX_BYTES + 1);
    read.mockImplementationOnce(async (limit) => new Uint8Array(limit));
    await expect(readEtsProject(source)).resolves.toEqual({ ok: false, problem: 'too_big' });
    await expect(readEtsProject({ ...source, size: 44 })).resolves.toEqual({
      ok: false,
      problem: 'unreadable',
    });
  });

  it('never propagates a picker error with a file name or private contents', async () => {
    const read = vi.fn().mockRejectedValue(new Error('private-error'));
    await expect(readEtsProject({ name: 'private.knxproj', size: null, read })).resolves.toEqual({
      ok: false,
      problem: 'unreadable',
    });
  });
});

describe('groups for any KNX device', () => {
  const group = (address: number, type: string, name = '') =>
    `<GroupAddress Address="${address}" Name="${name}" DatapointType="${type}"/>`;

  it('keeps every type the form knows with the two folders above it, and marks a repeated address', () => {
    const range = (name: string, inside: string) => `<GroupRange Name="${name}">${inside}</GroupRange>`;
    const xml = installation('').replace(
      /<GroupRanges>.*<\/GroupRanges>/,
      `<GroupRanges>${[
        range(
          'Blinds',
          range('Up and down', group(4100, 'DPST-1-8', 'Garden')) + range('Stop', group(4356, 'DPST-1-7')),
        ),
        range(
          'Climate',
          range('Mode', group(6145, 'DPST-20-102') + group(6146, 'DPST-14-56') + group(6147, 'DPST-1-100')),
        ),
        range('Loose', group(8193, 'DPST-9-1') + group(8193, 'DPST-16-0') + group(8194, 'DPT-1')),
      ].join('')}</GroupRanges>`,
    );
    const result = parseEtsGroups(archive(xml), KNX_PROJECT_TYPES);
    if (!result.ok) throw new Error(result.problem);
    expect(result.skipped).toBe(2);
    expect(result.groups[0]).toEqual({
      address: '2/0/4',
      name: 'Garden',
      dpt: '1.008',
      under: ['Blinds', 'Up and down'],
      repeated: false,
    });
    expect(result.groups.map((g) => [g.address, g.dpt, g.under.join('/')])).toEqual([
      ['2/0/4', '1.008', 'Blinds/Up and down'],
      ['2/1/4', '1.007', 'Blinds/Stop'],
      ['3/0/1', '20.102', 'Climate/Mode'],
      ['3/0/2', '14.056', 'Climate/Mode'],
      ['3/0/3', '1.100', 'Climate/Mode'],
      ['4/0/1', '9.001', 'Loose'],
    ]);
    expect(result.groups.at(-1)?.repeated).toBe(true);
  });

  it('answers the same problems as the reader for lights', async () => {
    const read = vi.fn();
    const file = { name: 'house.zip', size: 1, read };
    expect(await readEtsGroups(file, KNX_PROJECT_TYPES)).toEqual({ ok: false, problem: 'not_project' });
    expect(read).not.toHaveBeenCalled();
    expect(parseEtsGroups(archive(installation(group(1, 'DPST-16-0'))), KNX_PROJECT_TYPES)).toEqual({
      ok: false,
      problem: 'no_candidates',
    });
  });
});
