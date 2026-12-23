import { describe, expect, it } from 'vitest';
import { homeAddressFrom, homeAddressProblemText } from './homeAddressFrom';

describe('an address out of what people paste', () => {
  it.each([
    ['192.168.20.10', '192.168.20.10', null],
    ['  192.168.20.10  ', '192.168.20.10', null],
    ['https://192.168.20.10', '192.168.20.10', null],
    ['https://192.168.20.10:443/protect/dashboard?x=10.0.0.1', '192.168.20.10', 443],
    ['http://192.168.1.20:8971/#cameras', '192.168.1.20', 8971],
    ['HTTPS://10.0.4.7/', '10.0.4.7', null],
    ['192.168.20.10/protect', '192.168.20.10', null],
    ['192.168.1.20:5000', '192.168.1.20', 5000],
    ['192.168. 1 .20', '192.168.1.20', null],
    ['192,168,1,20', '192.168.1.20', null],
    ['192.168.001.020', '192.168.1.20', null],
    ['IP: 172.16.4.9.', '172.16.4.9', null],
    ['“192.168.1.20”', '192.168.1.20', null],
    ['\u200b192.168.1.20\u200b', '192.168.1.20', null],
    ['mqtt://192.168.1.20:1883', '192.168.1.20', 1883],
    ['192.168.1.20/24', '192.168.1.20', null],
    ['10.0.0.255', '10.0.0.255', null],
    ['192,168,1,20:8971', '192.168.1.20', 8971],
    ['192, 168, 1, 20', '192.168.1.20', null],
    ['192.168.1.20:443000', '192.168.1.20', null],
    ['192.168.1.20/api/v1.2.3.4', '192.168.1.20', null],
    ['192.168.1.20 (firmware 2.4.12.0)', '192.168.1.20', null],
    ['//192.168.1.20:8971/cameras', '192.168.1.20', 8971],
    ['UNVR Pro  192.168.1.20  AA:BB:CC:DD:EE:FF', '192.168.1.20', null],
  ])('reads %s', (typed, address, port) => {
    expect(homeAddressFrom(typed)).toEqual({ address, port });
  });

  it('drops a login in a link', () => {
    const out = homeAddressFrom('http://admin:hunter2@192.168.1.20:80/x');
    expect(out).toEqual({ address: '192.168.1.20', port: 80 });
    expect(JSON.stringify(out)).not.toContain('hunter2');
  });

  it.each([
    ['', 'empty'],
    [null, 'empty'],
    ['unvr.local', 'name'],
    ['https://unifi.ui.com/consoles/192.168.1.1', 'name'],
    ['URL: https://unifi.ui.com/consoles/192.168.1.1', 'name'],
    ['unifi.ui.com/consoles/192.168.1.1', 'name'],
    ['https://192.168.1.20.nip.io/', 'name'],
    ['192.168.1.20.local', 'name'],
    ['https://192.168.1.20-gw.home.arpa/', 'name'],
    ['8.8.8.8', 'public'],
    ['https://203.0.113.7/', 'public'],
    ['127.0.0.1', 'itself'],
    ['http://localhost:8080', 'itself'],
    ['fe80::1', 'ipv6'],
    ['IP: fe80::1%br-lan', 'ipv6'],
    ['fd00:0:0:1:a:b:c:d', 'ipv6'],
    ['http://[fd00::12]:80/', 'ipv6'],
    ['192.168.1.20 or 192.168.1.21', 'several'],
    ['192.168.1.20, 192.168.1.21', 'several'],
    ['192.168.1', 'unclear'],
    ['192.168.1.999', 'unclear'],
    ['192.168.1.0/24', 'unclear'],
    ['192.168.1.0/24 (LAN)', 'unclear'],
    ['10:30:15', 'unclear'],
    ['169.254.169.254', 'unclear'],
  ] as const)('says why %s isn’t one', (typed, problem) => {
    expect(homeAddressFrom(typed)).toEqual({ problem });
    const [en, nl] = [homeAddressProblemText(problem, 'en'), homeAddressProblemText(problem, 'nl')];
    expect(en).toBeTruthy();
    expect(nl).not.toBe(en);
  });
});
