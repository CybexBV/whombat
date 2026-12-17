/**
 * Synthetic Dutch SBR XBRL and Inline XBRL fixture builders for tests (all names, numbers and addresses made up).
 */

/** Synthetic entities used across the accountant document fixtures (all RSINs pass the eleven check). */
export const SYNTHETIC_ENTITIES = {
  holding: {
    name: 'Voorbeeld Holding B.V.',
    vat: 'NL123456782B01',
    rsin: '123456782',
    kvk: '12345678',
  },
  werk: {
    name: 'Voorbeeld Werkmaatschappij B.V.',
    vat: 'NL234567892B01',
    rsin: '234567892',
    kvk: '23456789',
  },
  vastgoed: {
    name: 'Voorbeeld Vastgoed B.V.',
    vat: 'NL800000018B01',
    rsin: '800000018',
    kvk: '34567890',
  },
  diensten: {
    name: 'Voorbeeld Diensten B.V.',
    vat: 'NL800000031B01',
    rsin: '800000031',
    kvk: '45678901',
  },
  person: {
    name: 'J. Voorbeeld',
    bsn: '111222333',
  },
} as const;

export interface ObReturnOptions {
  nt?: 20 | 21;
  year?: number;
  startDate?: string;
  endDate?: string;
  vatNumber?: string;
  reference?: string;
  createdAt?: string;
  latin1?: boolean;
  /** Whole-euro amounts (matching Belastingdienst XBRL decimals="INF"). */
  box1aBase?: number;
  box1aVat?: number;
  box1bBase?: number;
  box1bVat?: number;
  box3bBase?: number;
  box5aVat?: number;
  box5bVat?: number;
  box5gVat?: number;
}

/** Builds a synthetic Belastingdienst OB (VAT) return XBRL (NT20 or NT21, optionally ISO-8859-1 encoded). */
export function buildObReturnXbrl(opts: ObReturnOptions = {}): Buffer {
  const nt = opts.nt ?? 20;
  const versionDate = nt === 21 ? '20261209' : '20251210';
  const year = opts.year ?? (nt === 21 ? 2027 : 2026);
  const startDate = opts.startDate ?? `${year}-07-01`;
  const endDate = opts.endDate ?? `${year}-09-30`;
  const vat = opts.vatNumber ?? SYNTHETIC_ENTITIES.holding.vat;
  const reference = opts.reference ?? `OB-${year}-Q3-001`;
  const createdAt = opts.createdAt ?? `${year}10151430`;
  const encoding = opts.latin1 ? 'ISO-8859-1' : 'UTF-8';
  const href = `http://www.nltaxonomie.nl/nt${nt}/bd/${versionDate}/entrypoints/bd-rpt-ob-aangifte-${year}.xsd`;

  const box1aBase = opts.box1aBase ?? 25000;
  const box1aVat = opts.box1aVat ?? 5250;
  const box1bBase = opts.box1bBase ?? 2000;
  const box1bVat = opts.box1bVat ?? 180;
  const box3bBase = opts.box3bBase ?? 4000;
  const box5aVat = opts.box5aVat ?? box1aVat + box1bVat;
  const box5bVat = opts.box5bVat ?? 1230;
  const box5gVat = opts.box5gVat ?? box5aVat - box5bVat;

  // Include a non-ASCII Latin-1 character (`ë`) when latin1 is enabled to exercise ISO-8859-1 decoding.
  const comment = opts.latin1 ? '<!-- Aangifte omzetbelasting Coöperatie & België voorbeeld -->' : '';

  const xml = `<?xml version="1.0" encoding="${encoding}"?>
${comment}
<xbrli:xbrl
  xmlns:xbrli="http://www.xbrl.org/2003/instance"
  xmlns:link="http://www.xbrl.org/2003/linkbase"
  xmlns:xlink="http://www.w3.org/1999/xlink"
  xmlns:iso4217="http://www.xbrl.org/2003/iso4217"
  xmlns:bd-i="http://www.nltaxonomie.nl/nt${nt}/bd/${versionDate}/dictionary/bd-data">
  <link:schemaRef xlink:type="simple" xlink:href="${href}"/>
  <xbrli:context id="ctx_ob">
    <xbrli:entity>
      <xbrli:identifier scheme="www.belastingdienst.nl/omzetbelastingnummer">${vat}</xbrli:identifier>
    </xbrli:entity>
    <xbrli:period>
      <xbrli:startDate>${startDate}</xbrli:startDate>
      <xbrli:endDate>${endDate}</xbrli:endDate>
    </xbrli:period>
  </xbrli:context>
  <xbrli:unit id="u_eur">
    <xbrli:measure>iso4217:EUR</xbrli:measure>
  </xbrli:unit>
  <bd-i:MessageReferenceSupplierVAT contextRef="ctx_ob">${reference}</bd-i:MessageReferenceSupplierVAT>
  <bd-i:DateTimeCreation contextRef="ctx_ob">${createdAt}</bd-i:DateTimeCreation>
  <bd-i:TaxedTurnoverSuppliesServicesGeneralTariff contextRef="ctx_ob" unitRef="u_eur" decimals="INF">${box1aBase}</bd-i:TaxedTurnoverSuppliesServicesGeneralTariff>
  <bd-i:ValueAddedTaxSuppliesServicesGeneralTariff contextRef="ctx_ob" unitRef="u_eur" decimals="INF">${box1aVat}</bd-i:ValueAddedTaxSuppliesServicesGeneralTariff>
  <bd-i:TaxedTurnoverSuppliesServicesReducedTariff contextRef="ctx_ob" unitRef="u_eur" decimals="INF">${box1bBase}</bd-i:TaxedTurnoverSuppliesServicesReducedTariff>
  <bd-i:ValueAddedTaxSuppliesServicesReducedTariff contextRef="ctx_ob" unitRef="u_eur" decimals="INF">${box1bVat}</bd-i:ValueAddedTaxSuppliesServicesReducedTariff>
  <bd-i:SuppliesToCountriesWithinTheEC contextRef="ctx_ob" unitRef="u_eur" decimals="INF">${box3bBase}</bd-i:SuppliesToCountriesWithinTheEC>
  <bd-i:ValueAddedTaxOwed contextRef="ctx_ob" unitRef="u_eur" decimals="INF">${box5aVat}</bd-i:ValueAddedTaxOwed>
  <bd-i:ValueAddedTaxOnInput contextRef="ctx_ob" unitRef="u_eur" decimals="INF">${box5bVat}</bd-i:ValueAddedTaxOnInput>
  <bd-i:ValueAddedTaxOwedToBePaidBack contextRef="ctx_ob" unitRef="u_eur" decimals="INF">${box5gVat}</bd-i:ValueAddedTaxOwedToBePaidBack>
</xbrli:xbrl>
`;
  return Buffer.from(xml, opts.latin1 ? 'latin1' : 'utf8');
}

/** Builds a synthetic Belastingdienst OB suppletie (VAT correction) XBRL. */
export function buildObSuppletieXbrl(
  opts: {
    year?: number;
    vatNumber?: string;
    reference?: string;
    totalOld?: number;
    totalNew?: number;
    difference?: number;
  } = {},
): Buffer {
  const year = opts.year ?? 2026;
  const vat = opts.vatNumber ?? SYNTHETIC_ENTITIES.holding.vat;
  const reference = opts.reference ?? `SUP-${year}-001`;
  const totalOld = opts.totalOld ?? 4200;
  const totalNew = opts.totalNew ?? 5700;
  const difference = opts.difference ?? totalNew - totalOld;

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<xbrli:xbrl
  xmlns:xbrli="http://www.xbrl.org/2003/instance"
  xmlns:link="http://www.xbrl.org/2003/linkbase"
  xmlns:xlink="http://www.w3.org/1999/xlink"
  xmlns:iso4217="http://www.xbrl.org/2003/iso4217"
  xmlns:bd-i="http://www.nltaxonomie.nl/nt20/bd/20251210/dictionary/bd-data">
  <link:schemaRef xlink:type="simple" xlink:href="http://www.nltaxonomie.nl/nt20/bd/20251210/entrypoints/bd-rpt-ob-suppletie-${year}.xsd"/>
  <xbrli:context id="ctx_sup">
    <xbrli:entity>
      <xbrli:identifier scheme="www.belastingdienst.nl/omzetbelastingnummer">${vat}</xbrli:identifier>
    </xbrli:entity>
    <xbrli:period>
      <xbrli:startDate>${year}-01-01</xbrli:startDate>
      <xbrli:endDate>${year}-12-31</xbrli:endDate>
    </xbrli:period>
  </xbrli:context>
  <xbrli:unit id="u_eur"><xbrli:measure>iso4217:EUR</xbrli:measure></xbrli:unit>
  <bd-i:MessageReferenceSupplierVAT contextRef="ctx_sup">${reference}</bd-i:MessageReferenceSupplierVAT>
  <bd-i:DateTimeCreation contextRef="ctx_sup">${year}12201015</bd-i:DateTimeCreation>
  <bd-i:TaxedTurnoverSuppliesServicesGeneralTariff contextRef="ctx_sup" unitRef="u_eur" decimals="INF">100000</bd-i:TaxedTurnoverSuppliesServicesGeneralTariff>
  <bd-i:ValueAddedTaxSuppliesServicesGeneralTariff contextRef="ctx_sup" unitRef="u_eur" decimals="INF">21000</bd-i:ValueAddedTaxSuppliesServicesGeneralTariff>
  <bd-i:ValueAddedTaxOwedToBePaidBack contextRef="ctx_sup" unitRef="u_eur" decimals="INF">${totalNew}</bd-i:ValueAddedTaxOwedToBePaidBack>
  <bd-i:ValueAddedTaxAmountTotalOld contextRef="ctx_sup" unitRef="u_eur" decimals="INF">${totalOld}</bd-i:ValueAddedTaxAmountTotalOld>
  <bd-i:ValueAddedTaxAmountTotalNew contextRef="ctx_sup" unitRef="u_eur" decimals="INF">${totalNew}</bd-i:ValueAddedTaxAmountTotalNew>
  <bd-i:ValueAddedTaxToBePaidAdditionalToBePaidBack contextRef="ctx_sup" unitRef="u_eur" decimals="INF">${difference}</bd-i:ValueAddedTaxToBePaidAdditionalToBePaidBack>
</xbrli:xbrl>
`;
  return Buffer.from(xml, 'utf8');
}

/** Builds a synthetic ICP (EU sales list) XBRL with multiple customer contexts to verify per-concept summing. */
export function buildIcpXbrl(
  opts: { year?: number; startDate?: string; endDate?: string; vatNumber?: string; reference?: string } = {},
): Buffer {
  const year = opts.year ?? 2026;
  const startDate = opts.startDate ?? `${year}-07-01`;
  const endDate = opts.endDate ?? `${year}-09-30`;
  const vat = opts.vatNumber ?? SYNTHETIC_ENTITIES.werk.vat;
  const reference = opts.reference ?? `ICP-${year}-Q3-001`;

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<xbrli:xbrl
  xmlns:xbrli="http://www.xbrl.org/2003/instance"
  xmlns:xbrldi="http://xbrl.org/2006/xbrldi"
  xmlns:link="http://www.xbrl.org/2003/linkbase"
  xmlns:xlink="http://www.w3.org/1999/xlink"
  xmlns:iso4217="http://www.xbrl.org/2003/iso4217"
  xmlns:bd-i="http://www.nltaxonomie.nl/nt20/bd/20251210/dictionary/bd-data"
  xmlns:bd-dim="http://www.nltaxonomie.nl/nt20/bd/20251210/dictionary/bd-axes">
  <link:schemaRef xlink:type="simple" xlink:href="http://www.nltaxonomie.nl/nt20/bd/20251210/entrypoints/bd-rpt-icp-opgaaf-${year}.xsd"/>
  <xbrli:context id="ctx_base">
    <xbrli:entity>
      <xbrli:identifier scheme="www.belastingdienst.nl/omzetbelastingnummer">${vat}</xbrli:identifier>
    </xbrli:entity>
    <xbrli:period>
      <xbrli:startDate>${startDate}</xbrli:startDate>
      <xbrli:endDate>${endDate}</xbrli:endDate>
    </xbrli:period>
  </xbrli:context>
  <xbrli:context id="ctx_de">
    <xbrli:entity>
      <xbrli:identifier scheme="www.belastingdienst.nl/omzetbelastingnummer">${vat}</xbrli:identifier>
      <xbrli:segment>
        <xbrldi:typedMember dimension="bd-dim:VATNumberDimension"><bd-dim:VATNumberDomain>DE111111111</bd-dim:VATNumberDomain></xbrldi:typedMember>
      </xbrli:segment>
    </xbrli:entity>
    <xbrli:period>
      <xbrli:startDate>${startDate}</xbrli:startDate>
      <xbrli:endDate>${endDate}</xbrli:endDate>
    </xbrli:period>
  </xbrli:context>
  <xbrli:context id="ctx_be">
    <xbrli:entity>
      <xbrli:identifier scheme="www.belastingdienst.nl/omzetbelastingnummer">${vat}</xbrli:identifier>
      <xbrli:segment>
        <xbrldi:typedMember dimension="bd-dim:VATNumberDimension"><bd-dim:VATNumberDomain>BE0123456789</bd-dim:VATNumberDomain></xbrldi:typedMember>
      </xbrli:segment>
    </xbrli:entity>
    <xbrli:period>
      <xbrli:startDate>${startDate}</xbrli:startDate>
      <xbrli:endDate>${endDate}</xbrli:endDate>
    </xbrli:period>
  </xbrli:context>
  <xbrli:unit id="u_eur"><xbrli:measure>iso4217:EUR</xbrli:measure></xbrli:unit>
  <bd-i:MessageReferenceSupplierICP contextRef="ctx_base">${reference}</bd-i:MessageReferenceSupplierICP>
  <bd-i:SuppliesAmount contextRef="ctx_de" unitRef="u_eur" decimals="INF">1500</bd-i:SuppliesAmount>
  <bd-i:SuppliesAmount contextRef="ctx_be" unitRef="u_eur" decimals="INF">2500</bd-i:SuppliesAmount>
  <bd-i:ServicesAmount contextRef="ctx_de" unitRef="u_eur" decimals="INF">800</bd-i:ServicesAmount>
  <bd-i:ServicesAmount contextRef="ctx_be" unitRef="u_eur" decimals="INF">1200</bd-i:ServicesAmount>
  <bd-i:ABCSuppliesAmount contextRef="ctx_de" unitRef="u_eur" decimals="INF">500</bd-i:ABCSuppliesAmount>
</xbrli:xbrl>
`;
  return Buffer.from(xml, 'utf8');
}

/**
 * Builds a synthetic VPB (corporate tax) XBRL with Declarant, SubsidiaryCompany and Begin/End TimeDimension
 * contexts to verify that only Declarant + End figures are extracted.
 */
export function buildVpbXbrl(
  opts: { year?: number; rsin?: string; subsidiaryRsin?: string; name?: string; currency?: string } = {},
): Buffer {
  const year = opts.year ?? 2025;
  const rsin = opts.rsin ?? SYNTHETIC_ENTITIES.holding.rsin;
  const subsidiaryRsin = opts.subsidiaryRsin ?? SYNTHETIC_ENTITIES.werk.rsin;
  const name = opts.name ?? SYNTHETIC_ENTITIES.holding.name;
  const currency = opts.currency ?? 'EUR';

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<xbrli:xbrl
  xmlns:xbrli="http://www.xbrl.org/2003/instance"
  xmlns:xbrldi="http://xbrl.org/2006/xbrldi"
  xmlns:link="http://www.xbrl.org/2003/linkbase"
  xmlns:xlink="http://www.w3.org/1999/xlink"
  xmlns:iso4217="http://www.xbrl.org/2003/iso4217"
  xmlns:bd-i="http://www.nltaxonomie.nl/nt20/bd/20251210/dictionary/bd-data"
  xmlns:bd-dim-dim="http://www.nltaxonomie.nl/nt20/bd/20251210/dictionary/bd-axes"
  xmlns:bd-dim-dom="http://www.nltaxonomie.nl/nt20/bd/20251210/dictionary/bd-domains">
  <link:schemaRef xlink:type="simple" xlink:href="http://www.nltaxonomie.nl/nt20/bd/20251210/entrypoints/bd-rpt-vpb-aangifte-${year}.xsd"/>
  <xbrli:context id="ctx_decl">
    <xbrli:entity>
      <xbrli:identifier scheme="http://www.belastingdienst.nl/identificatie">${rsin}</xbrli:identifier>
      <xbrli:segment>
        <xbrldi:explicitMember dimension="bd-dim-dim:PartyDimension">bd-dim-dom:Declarant</xbrldi:explicitMember>
      </xbrli:segment>
    </xbrli:entity>
    <xbrli:period>
      <xbrli:startDate>${year}-01-01</xbrli:startDate>
      <xbrli:endDate>${year}-12-31</xbrli:endDate>
    </xbrli:period>
  </xbrli:context>
  <xbrli:context id="ctx_decl_begin">
    <xbrli:entity>
      <xbrli:identifier scheme="http://www.belastingdienst.nl/identificatie">${rsin}</xbrli:identifier>
      <xbrli:segment>
        <xbrldi:explicitMember dimension="bd-dim-dim:PartyDimension">bd-dim-dom:Declarant</xbrldi:explicitMember>
        <xbrldi:explicitMember dimension="bd-dim-dim:TimeDimension">bd-dim-dom:Begin</xbrldi:explicitMember>
      </xbrli:segment>
    </xbrli:entity>
    <xbrli:period>
      <xbrli:startDate>${year}-01-01</xbrli:startDate>
      <xbrli:endDate>${year}-12-31</xbrli:endDate>
    </xbrli:period>
  </xbrli:context>
  <xbrli:context id="ctx_decl_end">
    <xbrli:entity>
      <xbrli:identifier scheme="http://www.belastingdienst.nl/identificatie">${rsin}</xbrli:identifier>
      <xbrli:segment>
        <xbrldi:explicitMember dimension="bd-dim-dim:PartyDimension">bd-dim-dom:Declarant</xbrldi:explicitMember>
        <xbrldi:explicitMember dimension="bd-dim-dim:TimeDimension">bd-dim-dom:End</xbrldi:explicitMember>
      </xbrli:segment>
    </xbrli:entity>
    <xbrli:period>
      <xbrli:startDate>${year}-01-01</xbrli:startDate>
      <xbrli:endDate>${year}-12-31</xbrli:endDate>
    </xbrli:period>
  </xbrli:context>
  <xbrli:context id="ctx_sub">
    <xbrli:entity>
      <xbrli:identifier scheme="http://www.belastingdienst.nl/identificatie">${subsidiaryRsin}</xbrli:identifier>
      <xbrli:segment>
        <xbrldi:explicitMember dimension="bd-dim-dim:PartyDimension">bd-dim-dom:SubsidiaryCompany</xbrldi:explicitMember>
      </xbrli:segment>
    </xbrli:entity>
    <xbrli:period>
      <xbrli:startDate>${year}-01-01</xbrli:startDate>
      <xbrli:endDate>${year}-12-31</xbrli:endDate>
    </xbrli:period>
  </xbrli:context>
  <xbrli:unit id="u_cur"><xbrli:measure>iso4217:${currency}</xbrli:measure></xbrli:unit>
  <bd-i:LegalPersonName contextRef="ctx_decl">${name}</bd-i:LegalPersonName>
  <bd-i:TaxableProfit contextRef="ctx_decl" unitRef="u_cur" decimals="INF">85000</bd-i:TaxableProfit>
  <bd-i:TaxableProfit contextRef="ctx_sub" unitRef="u_cur" decimals="INF">999999</bd-i:TaxableProfit>
  <bd-i:CorporationTaxTaxableAmount contextRef="ctx_decl" unitRef="u_cur" decimals="INF">85000</bd-i:CorporationTaxTaxableAmount>
  <bd-i:TaxAmountBalance contextRef="ctx_decl" unitRef="u_cur" decimals="INF">16150</bd-i:TaxAmountBalance>
  <bd-i:AssetsTotalAmountFiscal contextRef="ctx_decl_begin" unitRef="u_cur" decimals="INF">180000</bd-i:AssetsTotalAmountFiscal>
  <bd-i:AssetsTotalAmountFiscal contextRef="ctx_decl_end" unitRef="u_cur" decimals="INF">240000</bd-i:AssetsTotalAmountFiscal>
  <bd-i:EquityCapitalBusinessAssetsTotalFiscal contextRef="ctx_decl_end" unitRef="u_cur" decimals="INF">160000</bd-i:EquityCapitalBusinessAssetsTotalFiscal>
</xbrli:xbrl>
`;
  return Buffer.from(xml, 'utf8');
}

/** Builds a synthetic dividend tax return XBRL (`bd-rpt-div-aangifte`). */
export function buildDividendTaxXbrl(
  opts: { rsin?: string; name?: string; madeAvailableOn?: string; dividend?: number; tax?: number } = {},
): Buffer {
  const rsin = opts.rsin ?? SYNTHETIC_ENTITIES.holding.rsin;
  const name = opts.name ?? SYNTHETIC_ENTITIES.holding.name;
  const madeAvailableOn = opts.madeAvailableOn ?? '2026-05-15';
  const dividend = opts.dividend ?? 40000;
  const tax = opts.tax ?? 6000;

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<xbrli:xbrl
  xmlns:xbrli="http://www.xbrl.org/2003/instance"
  xmlns:link="http://www.xbrl.org/2003/linkbase"
  xmlns:xlink="http://www.w3.org/1999/xlink"
  xmlns:iso4217="http://www.xbrl.org/2003/iso4217"
  xmlns:bd-i="http://www.nltaxonomie.nl/nt18/bd/20240515/dictionary/bd-data">
  <link:schemaRef xlink:type="simple" xlink:href="http://www.nltaxonomie.nl/nt18/bd/20240515/entrypoints/bd-rpt-div-aangifte.xsd"/>
  <xbrli:context id="ctx_div">
    <xbrli:entity>
      <xbrli:identifier scheme="www.belastingdienst.nl/identificatie">${rsin}</xbrli:identifier>
    </xbrli:entity>
    <xbrli:period>
      <xbrli:instant>${madeAvailableOn}</xbrli:instant>
    </xbrli:period>
  </xbrli:context>
  <xbrli:unit id="u_eur"><xbrli:measure>iso4217:EUR</xbrli:measure></xbrli:unit>
  <bd-i:WithholdingAgentIdentificationNumber contextRef="ctx_div">${rsin}</bd-i:WithholdingAgentIdentificationNumber>
  <bd-i:WithholdingAgentName contextRef="ctx_div">${name}</bd-i:WithholdingAgentName>
  <bd-i:DividendMadeAvailableDate contextRef="ctx_div">${madeAvailableOn}</bd-i:DividendMadeAvailableDate>
  <bd-i:DividendPaymentTotal contextRef="ctx_div" unitRef="u_eur" decimals="INF">${dividend}</bd-i:DividendPaymentTotal>
  <bd-i:DividendTaxToBePaid contextRef="ctx_div" unitRef="u_eur" decimals="INF">${tax}</bd-i:DividendTaxToBePaid>
  <bd-i:ExemptedDividendPaymentTotal contextRef="ctx_div" unitRef="u_eur" decimals="INF">0</bd-i:ExemptedDividendPaymentTotal>
</xbrli:xbrl>
`;
  return Buffer.from(xml, 'utf8');
}

/** Builds a synthetic private-person income tax return XBRL (`bd-rpt-ihz-aangifte`) with a synthetic BSN. */
export function buildIhzXbrl(opts: { year?: number; bsn?: string } = {}): Buffer {
  const year = opts.year ?? 2025;
  const bsn = opts.bsn ?? SYNTHETIC_ENTITIES.person.bsn;
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<xbrli:xbrl
  xmlns:xbrli="http://www.xbrl.org/2003/instance"
  xmlns:link="http://www.xbrl.org/2003/linkbase"
  xmlns:xlink="http://www.w3.org/1999/xlink"
  xmlns:iso4217="http://www.xbrl.org/2003/iso4217"
  xmlns:bd-i="http://www.nltaxonomie.nl/nt20/bd/20251210/dictionary/bd-data">
  <link:schemaRef xlink:type="simple" xlink:href="http://www.nltaxonomie.nl/nt20/bd/20251210/entrypoints/bd-rpt-ihz-aangifte-${year}.xsd"/>
  <xbrli:context id="ctx_ihz">
    <xbrli:entity>
      <xbrli:identifier scheme="http://www.belastingdienst.nl/identificatie">${bsn}</xbrli:identifier>
    </xbrli:entity>
    <xbrli:period>
      <xbrli:startDate>${year}-01-01</xbrli:startDate>
      <xbrli:endDate>${year}-12-31</xbrli:endDate>
    </xbrli:period>
  </xbrli:context>
  <xbrli:unit id="u_eur"><xbrli:measure>iso4217:EUR</xbrli:measure></xbrli:unit>
  <bd-i:TaxableProfit contextRef="ctx_ihz" unitRef="u_eur" decimals="INF">55000</bd-i:TaxableProfit>
</xbrli:xbrl>
`;
  return Buffer.from(xml, 'utf8');
}

/** Builds a synthetic KvK NT annual accounts XBRL (micro full or publicatiestukken) with current & previous year. */
export function buildKvkAnnualAccountsXbrl(
  opts: { year?: number; publicatiestukken?: boolean; kvk?: string; name?: string } = {},
): Buffer {
  const year = opts.year ?? 2025;
  const prev = year - 1;
  const kvk = opts.kvk ?? SYNTHETIC_ENTITIES.holding.kvk;
  const name = opts.name ?? SYNTHETIC_ENTITIES.holding.name;
  const suffix = opts.publicatiestukken ? '-publicatiestukken' : '';
  const href = `http://www.nltaxonomie.nl/nt20/kvk/20251210/entrypoints/kvk-rpt-jaarverantwoording-${year}-nlgaap-micro${suffix}.xsd`;

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<xbrli:xbrl
  xmlns:xbrli="http://www.xbrl.org/2003/instance"
  xmlns:link="http://www.xbrl.org/2003/linkbase"
  xmlns:xlink="http://www.w3.org/1999/xlink"
  xmlns:iso4217="http://www.xbrl.org/2003/iso4217"
  xmlns:jenv-bw2-i="http://www.nltaxonomie.nl/nt20/jenv/20251210/dictionary/jenv-bw2-data"
  xmlns:nl-cd="http://www.nltaxonomie.nl/nt20/sbr/20251210/dictionary/nl-common-data">
  <link:schemaRef xlink:type="simple" xlink:href="${href}"/>
  <xbrli:context id="ctx_cur_dur">
    <xbrli:entity><xbrli:identifier scheme="http://www.kvk.nl/kvk-id">${kvk}</xbrli:identifier></xbrli:entity>
    <xbrli:period><xbrli:startDate>${year}-01-01</xbrli:startDate><xbrli:endDate>${year}-12-31</xbrli:endDate></xbrli:period>
  </xbrli:context>
  <xbrli:context id="ctx_cur_inst">
    <xbrli:entity><xbrli:identifier scheme="http://www.kvk.nl/kvk-id">${kvk}</xbrli:identifier></xbrli:entity>
    <xbrli:period><xbrli:instant>${year}-12-31</xbrli:instant></xbrli:period>
  </xbrli:context>
  <xbrli:context id="ctx_prev_dur">
    <xbrli:entity><xbrli:identifier scheme="http://www.kvk.nl/kvk-id">${kvk}</xbrli:identifier></xbrli:entity>
    <xbrli:period><xbrli:startDate>${prev}-01-01</xbrli:startDate><xbrli:endDate>${prev}-12-31</xbrli:endDate></xbrli:period>
  </xbrli:context>
  <xbrli:context id="ctx_prev_inst">
    <xbrli:entity><xbrli:identifier scheme="http://www.kvk.nl/kvk-id">${kvk}</xbrli:identifier></xbrli:entity>
    <xbrli:period><xbrli:instant>${prev}-12-31</xbrli:instant></xbrli:period>
  </xbrli:context>
  <xbrli:unit id="u_eur"><xbrli:measure>iso4217:EUR</xbrli:measure></xbrli:unit>
  <nl-cd:ChamberOfCommerceRegistrationNumber contextRef="ctx_cur_dur">${kvk}</nl-cd:ChamberOfCommerceRegistrationNumber>
  <nl-cd:LegalEntityName contextRef="ctx_cur_dur">${name}</nl-cd:LegalEntityName>
  <jenv-bw2-i:FinancialReportingPeriodCurrentStartDate contextRef="ctx_cur_dur">${year}-01-01</jenv-bw2-i:FinancialReportingPeriodCurrentStartDate>
  <jenv-bw2-i:FinancialReportingPeriodCurrentEndDate contextRef="ctx_cur_dur">${year}-12-31</jenv-bw2-i:FinancialReportingPeriodCurrentEndDate>
  <jenv-bw2-i:DocumentAdoptionStatus contextRef="ctx_cur_dur">Ja</jenv-bw2-i:DocumentAdoptionStatus>
  <jenv-bw2-i:DocumentAdoptionDate contextRef="ctx_cur_dur">${year + 1}-04-20</jenv-bw2-i:DocumentAdoptionDate>
  <jenv-bw2-i:Assets contextRef="ctx_cur_inst" unitRef="u_eur" decimals="0">250000</jenv-bw2-i:Assets>
  <jenv-bw2-i:Assets contextRef="ctx_prev_inst" unitRef="u_eur" decimals="0">195000</jenv-bw2-i:Assets>
  <jenv-bw2-i:Equity contextRef="ctx_cur_inst" unitRef="u_eur" decimals="0">175000</jenv-bw2-i:Equity>
  <jenv-bw2-i:Equity contextRef="ctx_prev_inst" unitRef="u_eur" decimals="0">130000</jenv-bw2-i:Equity>
  <jenv-bw2-i:Liabilities contextRef="ctx_cur_inst" unitRef="u_eur" decimals="0">75000</jenv-bw2-i:Liabilities>
  <jenv-bw2-i:Liabilities contextRef="ctx_prev_inst" unitRef="u_eur" decimals="0">65000</jenv-bw2-i:Liabilities>
  ${
    opts.publicatiestukken
      ? ''
      : `<jenv-bw2-i:NetRevenue contextRef="ctx_cur_dur" unitRef="u_eur" decimals="0">320000</jenv-bw2-i:NetRevenue>
  <jenv-bw2-i:NetRevenue contextRef="ctx_prev_dur" unitRef="u_eur" decimals="0">280000</jenv-bw2-i:NetRevenue>
  <jenv-bw2-i:ResultAfterTax contextRef="ctx_cur_dur" unitRef="u_eur" decimals="0">45000</jenv-bw2-i:ResultAfterTax>
  <jenv-bw2-i:ResultAfterTax contextRef="ctx_prev_dur" unitRef="u_eur" decimals="0">31000</jenv-bw2-i:ResultAfterTax>`
  }
</xbrli:xbrl>
`;
  return Buffer.from(xml, 'utf8');
}

/** Builds a synthetic KvK Inline XBRL (XHTML) document, optionally injecting a hostile construct. */
export function buildKvkIxbrlXhtml(
  opts: {
    year?: number;
    kvk?: string;
    name?: string;
    hostile?: 'script' | 'base' | 'xml_base' | 'event_handler' | 'external_ref';
  } = {},
): Buffer {
  const year = opts.year ?? 2025;
  const prev = year - 1;
  const kvk = opts.kvk ?? SYNTHETIC_ENTITIES.vastgoed.kvk;
  const name = opts.name ?? SYNTHETIC_ENTITIES.vastgoed.name;

  const htmlAttr = opts.hostile === 'xml_base' ? ' xml:base="https://example.com/"' : '';
  const headExtra =
    opts.hostile === 'script'
      ? '<script>window.pwn = 1;</script>'
      : opts.hostile === 'base'
        ? '<base href="https://example.com/"/>'
        : opts.hostile === 'external_ref'
          ? '<link rel="stylesheet" href="https://example.com/evil.css"/>'
          : '';
  const bodyAttr = opts.hostile === 'event_handler' ? ' onload="fetch(\'https://example.com\')"' : '';

  const xhtml = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml"
  xmlns:ix="http://www.xbrl.org/2013/inlineXBRL"
  xmlns:ixt="http://www.xbrl.org/inlineXBRL/transformation/2020-02-12"
  xmlns:xbrli="http://www.xbrl.org/2003/instance"
  xmlns:link="http://www.xbrl.org/2003/linkbase"
  xmlns:xlink="http://www.w3.org/1999/xlink"
  xmlns:iso4217="http://www.xbrl.org/2003/iso4217"
  xmlns:bw2="https://www.nltaxonomie.nl/kvk/2026-12-31/bw2-titel9-cor"
  xmlns:kvk="https://www.nltaxonomie.nl/kvk/2026-12-31/kvk-cor"${htmlAttr}>
<head>
  <title>Jaarrekening ${year}</title>
  ${headExtra}
</head>
<body${bodyAttr}>
  <div style="display:none">
    <ix:header>
      <ix:references>
        <link:schemaRef xlink:type="simple" xlink:href="https://www.nltaxonomie.nl/kvk/2026-12-31/kvk-annual-report-nlgaap-ext.xsd"/>
      </ix:references>
      <ix:resources>
        <xbrli:context id="c_cur_dur">
          <xbrli:entity><xbrli:identifier scheme="http://www.kvk.nl/kvk-id">${kvk}</xbrli:identifier></xbrli:entity>
          <xbrli:period><xbrli:startDate>${year}-01-01</xbrli:startDate><xbrli:endDate>${year}-12-31</xbrli:endDate></xbrli:period>
        </xbrli:context>
        <xbrli:context id="c_cur_inst">
          <xbrli:entity><xbrli:identifier scheme="http://www.kvk.nl/kvk-id">${kvk}</xbrli:identifier></xbrli:entity>
          <xbrli:period><xbrli:instant>${year}-12-31</xbrli:instant></xbrli:period>
        </xbrli:context>
        <xbrli:context id="c_prev_inst">
          <xbrli:entity><xbrli:identifier scheme="http://www.kvk.nl/kvk-id">${kvk}</xbrli:identifier></xbrli:entity>
          <xbrli:period><xbrli:instant>${prev}-12-31</xbrli:instant></xbrli:period>
        </xbrli:context>
        <xbrli:unit id="u_eur"><xbrli:measure>iso4217:EUR</xbrli:measure></xbrli:unit>
      </ix:resources>
    </ix:header>
  </div>
  <h1><ix:nonNumeric name="kvk:LegalEntityName" contextRef="c_cur_dur">${name}</ix:nonNumeric></h1>
  <p>KvK: <ix:nonNumeric name="kvk:ChamberOfCommerceRegistrationNumber" contextRef="c_cur_dur">${kvk}</ix:nonNumeric></p>
  <p>Boekjaar eindigt op <ix:nonNumeric name="kvk:FinancialReportingPeriodEndDate" contextRef="c_cur_dur" format="ixt:date-day-monthname-year-nl">31 december ${year}</ix:nonNumeric></p>
  <p>Vastgesteld op <ix:nonNumeric name="kvk:DocumentAdoptionDate" contextRef="c_cur_dur" format="ixt:date-day-month-year">15-05-${year + 1}</ix:nonNumeric></p>
  <p>Bedragen in duizenden euro's:</p>
  <table>
    <tr>
      <td>Activa</td>
      <td><ix:nonFraction name="bw2:Assets" contextRef="c_cur_inst" unitRef="u_eur" decimals="-3" scale="3" format="ixt:num-comma-decimal">412,5</ix:nonFraction></td>
      <td><ix:nonFraction name="bw2:Assets" contextRef="c_prev_inst" unitRef="u_eur" decimals="-3" scale="3" format="ixt:num-dot-decimal">380.0</ix:nonFraction></td>
    </tr>
    <tr>
      <td>Eigen vermogen</td>
      <td><ix:nonFraction name="bw2:Equity" contextRef="c_cur_inst" unitRef="u_eur" decimals="0" scale="0" format="ixt:num-comma-decimal">210.000</ix:nonFraction></td>
      <td><ix:nonFraction name="bw2:Equity" contextRef="c_prev_inst" unitRef="u_eur" decimals="0" scale="0" format="ixt:num-comma-decimal">190.000</ix:nonFraction></td>
    </tr>
    <tr>
      <td>Resultaat na belastingen</td>
      <td>(<ix:nonFraction name="bw2:ResultAfterTax" contextRef="c_cur_dur" unitRef="u_eur" decimals="0" scale="0" sign="-" format="ixt:num-comma-decimal">12.450</ix:nonFraction>)</td>
    </tr>
  </table>
</body>
</html>
`;
  return Buffer.from(xhtml, 'utf8');
}

/** Builds a synthetic NBA samenstellingsverklaring (compilation report) XBRL. */
export function buildNbaCompilationReportXbrl(
  opts: { year?: number; kvk?: string; name?: string } = {},
): Buffer {
  const year = opts.year ?? 2025;
  const kvk = opts.kvk ?? SYNTHETIC_ENTITIES.holding.kvk;
  const name = opts.name ?? SYNTHETIC_ENTITIES.holding.name;
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<xbrli:xbrl
  xmlns:xbrli="http://www.xbrl.org/2003/instance"
  xmlns:link="http://www.xbrl.org/2003/linkbase"
  xmlns:xlink="http://www.w3.org/1999/xlink"
  xmlns:nl-cd="http://www.nltaxonomie.nl/nt20/sbr/20251210/dictionary/nl-common-data">
  <link:schemaRef xlink:type="simple" xlink:href="http://www.nltaxonomie.nl/nba/2.1/entrypoints/nba-rpt-samenstellingsverklaring.xsd"/>
  <xbrli:context id="ctx_nba">
    <xbrli:entity><xbrli:identifier scheme="http://www.kvk.nl/kvk-id">${kvk}</xbrli:identifier></xbrli:entity>
    <xbrli:period><xbrli:startDate>${year}-01-01</xbrli:startDate><xbrli:endDate>${year}-12-31</xbrli:endDate></xbrli:period>
  </xbrli:context>
  <nl-cd:ChamberOfCommerceRegistrationNumber contextRef="ctx_nba">${kvk}</nl-cd:ChamberOfCommerceRegistrationNumber>
  <nl-cd:LegalEntityName contextRef="ctx_nba">${name}</nl-cd:LegalEntityName>
</xbrli:xbrl>
`;
  return Buffer.from(xml, 'utf8');
}

/** Builds a hostile XBRL instance containing a DOCTYPE / XXE entity declaration. */
export function buildHostileXxeXbrl(): Buffer {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE xbrl [
  <!ENTITY secret SYSTEM "file:///etc/passwd">
]>
<xbrli:xbrl
  xmlns:xbrli="http://www.xbrl.org/2003/instance"
  xmlns:link="http://www.xbrl.org/2003/linkbase"
  xmlns:xlink="http://www.w3.org/1999/xlink"
  xmlns:bd-i="http://www.nltaxonomie.nl/nt20/bd/20251210/dictionary/bd-data">
  <link:schemaRef xlink:type="simple" xlink:href="http://www.nltaxonomie.nl/nt20/bd/20251210/entrypoints/bd-rpt-ob-aangifte-2026.xsd"/>
  <xbrli:context id="ctx_ob">
    <xbrli:entity><xbrli:identifier scheme="www.belastingdienst.nl/omzetbelastingnummer">NL123456782B01</xbrli:identifier></xbrli:entity>
    <xbrli:period><xbrli:startDate>2026-07-01</xbrli:startDate><xbrli:endDate>2026-09-30</xbrli:endDate></xbrli:period>
  </xbrli:context>
  <bd-i:MessageReferenceSupplierVAT contextRef="ctx_ob">&secret;</bd-i:MessageReferenceSupplierVAT>
</xbrli:xbrl>
`;
  return Buffer.from(xml, 'utf8');
}
