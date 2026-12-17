/**
 * Synthetic Logius Digipoort XML fixture builders (`aanleverResponse`, `getStatussenProcesResponse`, `aanleverRequest`).
 */
import { SYNTHETIC_ENTITIES } from './xbrl';

export interface DigipoortResponseOptions {
  statuscode: string;
  kenmerk?: string;
  aanleverkenmerk?: string;
  berichtsoort?: string;
  identiteitNummer?: string;
  identiteitType?: string;
  tijdstempelAangeleverd?: string;
  tijdstempelStatus?: string;
  soapWrapped?: boolean;
}

/** Builds a synthetic Digipoort `aanleverResponse` (e.g. status 500 accepted or 510 rejected). */
export function buildDigipoortAanleverResponse(opts: DigipoortResponseOptions): Buffer {
  const kenmerk = opts.kenmerk ?? 'DG-2026-00012345';
  const aanleverkenmerk = opts.aanleverkenmerk ?? 'OB-2026-Q3-001';
  const berichtsoort = opts.berichtsoort ?? 'Omzetbelasting';
  const nummer = opts.identiteitNummer ?? SYNTHETIC_ENTITIES.holding.vat;
  const idType = opts.identiteitType ?? 'B01';
  const deliveredAt = opts.tijdstempelAangeleverd ?? '2026-10-15T14:31:00Z';
  const statusAt = opts.tijdstempelStatus ?? '2026-10-15T14:32:10Z';
  const desc = opts.statuscode === '500' ? 'Afgeleverd en verwerkt' : 'Afgekeurd door uitvragende partij';

  const body = `<dp:aanleverResponse xmlns:dp="http://logius.nl/digipoort/koppelvlakservices/1.2/">
  <dp:kenmerk>${kenmerk}</dp:kenmerk>
  <dp:berichtsoort>${berichtsoort}</dp:berichtsoort>
  <dp:aanleverkenmerk>${aanleverkenmerk}</dp:aanleverkenmerk>
  <dp:tijdstempelAangeleverd>${deliveredAt}</dp:tijdstempelAangeleverd>
  <dp:identiteitBelanghebbende>
    <dp:nummer>${nummer}</dp:nummer>
    <dp:type>${idType}</dp:type>
  </dp:identiteitBelanghebbende>
  <dp:rolBelanghebbende>Belastingplichtige</dp:rolBelanghebbende>
  <dp:statuscode>${opts.statuscode}</dp:statuscode>
  <dp:tijdstempelStatus>${statusAt}</dp:tijdstempelStatus>
  <dp:statusomschrijving>${desc}</dp:statusomschrijving>
</dp:aanleverResponse>`;

  const xml = opts.soapWrapped
    ? `<?xml version="1.0" encoding="UTF-8"?>
<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/">
  <soap:Body>${body}</soap:Body>
</soap:Envelope>
`
    : `<?xml version="1.0" encoding="UTF-8"?>\n${body}\n`;

  return Buffer.from(xml, 'utf8');
}

/** Builds a synthetic Digipoort `getStatussenProcesResponse` with multiple chronological `StatusResultaat` items. */
export function buildDigipoortStatussenResponse(
  opts: {
    kenmerk?: string;
    identiteitNummer?: string;
    identiteitType?: string;
    statuses?: readonly { code: string; at: string; description: string }[];
  } = {},
): Buffer {
  const kenmerk = opts.kenmerk ?? 'DG-2026-00054321';
  const nummer = opts.identiteitNummer ?? SYNTHETIC_ENTITIES.holding.rsin;
  const idType = opts.identiteitType ?? 'Fi';
  const statuses = opts.statuses ?? [
    { code: '100', at: '2026-04-10T09:00:00Z', description: 'Ontvangen' },
    { code: '400', at: '2026-04-10T09:00:12Z', description: 'Afgeleverd' },
    { code: '500', at: '2026-04-10T09:01:05Z', description: 'Geaccepteerd' },
  ];

  const items = statuses
    .map(
      (s) => `    <dp:StatusResultaat>
      <dp:kenmerk>${kenmerk}</dp:kenmerk>
      <dp:identiteitBelanghebbende>
        <dp:nummer>${nummer}</dp:nummer>
        <dp:type>${idType}</dp:type>
      </dp:identiteitBelanghebbende>
      <dp:statuscode>${s.code}</dp:statuscode>
      <dp:tijdstempelStatus>${s.at}</dp:tijdstempelStatus>
      <dp:statusomschrijving>${s.description}</dp:statusomschrijving>
    </dp:StatusResultaat>`,
    )
    .join('\n');

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<dp:getStatussenProcesResponse xmlns:dp="http://logius.nl/digipoort/koppelvlakservices/1.2/">
  <dp:getStatussenProcesReturn>
${items}
  </dp:getStatussenProcesReturn>
</dp:getStatussenProcesResponse>
`;
  return Buffer.from(xml, 'utf8');
}

/** Builds a synthetic Digipoort `aanleverRequest` wrapping a base64-encoded filing payload. */
export function buildDigipoortAanleverRequest(
  innerBytes: Buffer,
  opts: {
    kenmerk?: string;
    aanleverkenmerk?: string;
    berichtsoort?: string;
    fileName?: string;
    identiteitNummer?: string;
    identiteitType?: string;
  } = {},
): Buffer {
  const kenmerk = opts.kenmerk ?? 'DG-REQ-2026-001';
  const aanleverkenmerk = opts.aanleverkenmerk ?? 'OB-2026-Q3-WRAP';
  const berichtsoort = opts.berichtsoort ?? 'Omzetbelasting';
  const fileName = opts.fileName ?? 'aangifte-ob.xbrl';
  const nummer = opts.identiteitNummer ?? SYNTHETIC_ENTITIES.holding.vat;
  const idType = opts.identiteitType ?? 'B01';

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<dp:aanleverRequest xmlns:dp="http://logius.nl/digipoort/koppelvlakservices/1.2/">
  <dp:kenmerk>${kenmerk}</dp:kenmerk>
  <dp:berichtsoort>${berichtsoort}</dp:berichtsoort>
  <dp:aanleverkenmerk>${aanleverkenmerk}</dp:aanleverkenmerk>
  <dp:identiteitBelanghebbende>
    <dp:nummer>${nummer}</dp:nummer>
    <dp:type>${idType}</dp:type>
  </dp:identiteitBelanghebbende>
  <dp:rolBelanghebbende>Belastingplichtige</dp:rolBelanghebbende>
  <dp:berichtInhoud>
    <dp:mimeType>application/xml</dp:mimeType>
    <dp:bestandsnaam>${fileName}</dp:bestandsnaam>
    <dp:inhoud>${innerBytes.toString('base64')}</dp:inhoud>
  </dp:berichtInhoud>
</dp:aanleverRequest>
`;
  return Buffer.from(xml, 'utf8');
}
