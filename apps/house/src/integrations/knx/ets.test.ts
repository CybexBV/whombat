import { zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { parseEtsFile, parseGroupAddressCsv, parseGroupAddressXml } from './ets.js';

const enc = new TextEncoder();

const SAMPLE_XML = `<?xml version="1.0" encoding="utf-8" standalone="yes"?>
<GroupAddress-Export xmlns="http://knx.org/xml/ga-export/01">
  <GroupRange Name="Lighting" RangeStart="2048" RangeEnd="4095">
    <GroupRange Name="Living room" RangeStart="2048" RangeEnd="2303">
      <GroupAddress Name="Ceiling light switch" Address="1/0/1" DPTs="DPST-1-1" Description="Main lamp"/>
      <GroupAddress Name="Ceiling light status" Address="1/0/2" DPTs="DPST-1-1"/>
      <GroupAddress Name="Ceiling light brightness" Address="1/0/3" DPTs="DPST-5-1"/>
    </GroupRange>
  </GroupRange>
</GroupAddress-Export>`;

const SAMPLE_CSV_EN = `"Main","Middle","Sub","Address","Central","Unfiltered","Description","DatapointType","Security"
"Lighting","","","1/-/-","","","","","Auto"
"","Kitchen","","1/1/-","","","","","Auto"
"","","Island light switch","1/1/1","","","","DPST-1-1","Auto"
"","","Island light status","1/1/2","","","","DPST-1-1","Auto"
"","","Island light dimming","1/1/3","","","","DPST-3-7","Auto"`;

const SAMPLE_CSV_NL = `\uFEFF"Hoofdgroep";"Middengroep";"Subgroep";"Adres";"Centraal";"Ongefilterd";"Beschrijving";"Datapunttype"
"Klimaat";"";"";"2/-/-";"";"";"";""
"";"Woonkamer";"";"2/0/-";"";"";"";""
"";"";"Woonkamer temperatuur";"2/0/1";"";"";"";"DPST-9-1"
"";"";"Woonkamer doeltemperatuur";"2/0/2";"";"";"";"DPST-9-1"
"";"";"Woonkamer modus";"2/0/3";"";"";"";"DPST-20-102"`;

const SAMPLE_PROJECT_ZERO_XML = `<?xml version="1.0" encoding="utf-8"?>
<KNX xmlns="http://knx.org/xml/project/21">
  <Project Id="P-01A2">
    <ProjectInformation Name="Example Villa"/>
    <Installations>
      <Installation Name="">
        <Topology>
          <Area Address="1">
            <Line Address="1">
              <DeviceInstance Id="P-01A2-0_DI-1" Address="10">
                <ComObjectInstanceRefs>
                  <ComObjectInstanceRef DatapointType="DPST-9-4" Links="GA-4"/>
                </ComObjectInstanceRefs>
              </DeviceInstance>
            </Line>
          </Area>
        </Topology>
        <GroupAddresses>
          <GroupRanges>
            <GroupRange Name="Ground floor">
              <GroupRange Name="Living room">
                <GroupAddress Id="P-01A2-0_GA-1" Address="2049" Name="Main spot switch" DatapointType="DPST-1-1"/>
                <GroupAddress Id="P-01A2-0_GA-2" Address="2050" Name="Main spot status" DatapointType="DPST-1-1"/>
                <GroupAddress Id="P-01A2-0_GA-3" Address="2051" Name="Main spot value" DatapointType="DPST-5-1"/>
                <GroupAddress Id="P-01A2-0_GA-4" Address="4097" Name="Living room lux"/>
              </GroupRange>
            </GroupRange>
          </GroupRanges>
        </GroupAddresses>
        <Locations>
          <Space Type="Building" Name="House">
            <Space Type="Floor" Name="Ground">
              <Space Type="Room" Name="Living room">
                <Function Id="P-01A2-0_F-1" Name="Main spot" Type="FT-2">
                  <GroupAddressRef RefId="P-01A2-0_GA-1" Role="SwitchOnOff"/>
                  <GroupAddressRef RefId="P-01A2-0_GA-2" Role="InfoOnOff"/>
                  <GroupAddressRef RefId="P-01A2-0_GA-3" Role="DimmingValue"/>
                </Function>
              </Space>
            </Space>
          </Space>
        </Locations>
      </Installation>
    </Installations>
  </Project>
</KNX>`;

describe('ETS import parsers (XML, CSV, .knxproj)', () => {
  it('parses ETS Group Address Export XML with nested group ranges', () => {
    const res = parseGroupAddressXml(SAMPLE_XML);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.project.format).toBe('xml');
    expect(res.project.groupAddresses).toHaveLength(3);
    expect(res.project.groupAddresses[0]).toEqual({
      id: null,
      address: '1/0/1',
      name: 'Ceiling light switch',
      dpt: '1.001',
      groupPath: ['Lighting', 'Living room'],
      description: 'Main lamp',
    });
    expect(res.project.groupAddresses[2]?.dpt).toBe('5.001');
  });

  it('parses ETS CSV exports in English (comma) and Dutch (semicolon + BOM)', () => {
    const en = parseGroupAddressCsv(SAMPLE_CSV_EN);
    expect(en.ok).toBe(true);
    if (!en.ok) return;
    expect(en.project.groupAddresses).toHaveLength(3);
    expect(en.project.groupAddresses[0]).toMatchObject({
      address: '1/1/1',
      name: 'Island light switch',
      dpt: '1.001',
      groupPath: ['Lighting', 'Kitchen'],
    });
    expect(en.project.groupAddresses[2]?.dpt).toBe('3.007');

    const nl = parseGroupAddressCsv(SAMPLE_CSV_NL);
    expect(nl.ok).toBe(true);
    if (!nl.ok) return;
    expect(nl.project.groupAddresses).toHaveLength(3);
    expect(nl.project.groupAddresses[0]).toMatchObject({
      address: '2/0/1',
      name: 'Woonkamer temperatuur',
      dpt: '9.001',
      groupPath: ['Klimaat', 'Woonkamer'],
    });
    expect(nl.project.groupAddresses[2]?.dpt).toBe('20.102');
  });

  it('parses unencrypted .knxproj ZIP with ETS 6 functions and ComObject DPT fallback', () => {
    const archive = zipSync({
      'P-01A2/0.xml': enc.encode(SAMPLE_PROJECT_ZERO_XML),
      'M-0083/M-0083_H-huge.xml': enc.encode('<KNX/>'),
    });
    const res = parseEtsFile('villa.knxproj', archive);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.project.format).toBe('knxproj');
    expect(res.project.name).toBe('Example Villa');
    expect(res.project.groupAddresses).toHaveLength(4);
    expect(res.project.groupAddresses[0]?.address).toBe('1/0/1');
    // GA-4 omitted DatapointType on <GroupAddress> and inherited DPST-9-4 from ComObjectInstanceRef.
    expect(res.project.groupAddresses[3]).toMatchObject({
      address: '2/0/1',
      name: 'Living room lux',
      dpt: '9.004',
    });
    expect(res.project.functions).toEqual([
      {
        id: 'P-01A2-0_F-1',
        name: 'Main spot',
        type: 'FT-2',
        roomName: 'Living room',
        groupAddresses: [
          { address: '1/0/1', role: 'SwitchOnOff' },
          { address: '1/0/2', role: 'InfoOnOff' },
          { address: '1/0/3', role: 'DimmingValue' },
        ],
      },
    ]);
  });

  it('resolves ETS 5 (schema 14) Connectors Send/Receive DPT fallbacks', () => {
    const ets5Xml = `<?xml version="1.0" encoding="utf-8"?>
<KNX xmlns="http://knx.org/xml/project/14">
  <Project Id="P-00B1">
    <ProjectInformation Name="ETS 5 House"/>
    <Installations>
      <Installation Name="">
        <Topology>
          <Area Address="1">
            <Line Address="1">
              <DeviceInstance Id="P-00B1-0_DI-1" Address="5">
                <ComObjectInstanceRefs>
                  <ComObjectInstanceRef DatapointType="DPST-9-1">
                    <Connectors>
                      <Send GroupAddressRefId="P-00B1-0_GA-10"/>
                      <Receive GroupAddressRefId="P-00B1-0_GA-11"/>
                    </Connectors>
                  </ComObjectInstanceRef>
                </ComObjectInstanceRefs>
              </DeviceInstance>
            </Line>
          </Area>
        </Topology>
        <GroupAddresses>
          <GroupRanges>
            <GroupRange Name="Climate">
              <GroupAddress Id="P-00B1-0_GA-10" Address="6145" Name="Study temperature"/>
              <GroupAddress Id="P-00B1-0_GA-11" Address="6146" Name="Study setpoint"/>
            </GroupRange>
          </GroupRanges>
        </GroupAddresses>
      </Installation>
    </Installations>
  </Project>
</KNX>`;
    const archive = zipSync({ 'P-00B1/0.xml': enc.encode(ets5Xml) });
    const res = parseEtsFile('ets5.knxproj', archive);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.project.groupAddresses).toEqual([
      {
        id: 'P-00B1-0_GA-10',
        address: '3/0/1',
        name: 'Study temperature',
        dpt: '9.001',
        groupPath: ['Climate'],
        description: null,
      },
      {
        id: 'P-00B1-0_GA-11',
        address: '3/0/2',
        name: 'Study setpoint',
        dpt: '9.001',
        groupPath: ['Climate'],
        description: null,
      },
    ]);
  });

  it('detects password-protected .knxproj archives (encrypted ZIP header and nested encrypted P-XXXX.zip)', () => {
    // 1. Nested P-01A2.zip with encrypted bit flag set on its local file header.
    const inner = zipSync({ '0.xml': enc.encode('<KNX/>') });
    inner[6] = (inner[6] ?? 0) | 0x01; // general purpose bit 0 = encrypted
    const outerWithInner = zipSync({
      'P-01A2.zip': inner,
      'P-01A2/project.xml': enc.encode('<KNX><Project><ProjectInformation Name="Locked"/></Project></KNX>'),
    });
    const res1 = parseEtsFile('locked.knxproj', outerWithInner);
    expect(res1).toEqual({ ok: false, reason: 'password_protected', detail: null });

    // 2. Outer ZIP entry marked encrypted directly.
    const outerEncrypted = zipSync({ 'P-01A2/0.xml': enc.encode('<KNX/>') });
    outerEncrypted[6] = (outerEncrypted[6] ?? 0) | 0x01;
    const res2 = parseEtsFile('encrypted.knxproj', outerEncrypted);
    expect(res2).toEqual({ ok: false, reason: 'password_protected', detail: null });
  });

  it('rejects empty and malformed files cleanly', () => {
    expect(parseEtsFile('empty.xml', new Uint8Array(0))).toEqual({
      ok: false,
      reason: 'empty',
      detail: null,
    });
    const badXml = parseEtsFile('bad.xml', enc.encode('<NotEts><Foo/></NotEts>'));
    expect(badXml.ok).toBe(false);
    if (!badXml.ok) expect(badXml.reason).toBe('invalid_file');

    const badZip = parseEtsFile('corrupt.knxproj', enc.encode('not a zip at all'));
    expect(badZip.ok).toBe(false);
    if (!badZip.ok) expect(badZip.reason).toBe('invalid_file');
  });
});
