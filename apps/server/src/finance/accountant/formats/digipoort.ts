/**
 * Reading Logius Digipoort XML messages (`http://logius.nl/digipoort/koppelvlakservices/1.2/`):
 * - `aanleverResponse`, `afleverResponse` and `getStatussenProcesResponse` (`StatusResultaat`) become
 *   `submission_receipt` (`role: 'evidence'`) with `submission` and `submission.*` facts.
 * - `aanleverRequest` (and `afleverRequest`) envelopes whose `<berichtInhoud><inhoud>` holds a base64-encoded XBRL
 *   filing are unwrapped (bounded) and read as that filing.
 */
import {
  type AccountantDocKind,
  type AccountantFact,
  type AccountantIdentifiers,
  FINANCE_DOCUMENT_MAX_BYTES,
} from '@whombat/core';
import {
  accountantEntrypoint,
  accountantEntrypointKind,
  accountantStampKey,
  accountantTopicForKind,
  DIGIPOORT_NAMESPACE,
  digipoortStatus,
} from '@whombat/core/finance';
import { descendants, kid, parseXml, textAt, textOf, type XmlElement, XmlError } from '../../formats/xml';
import {
  addUnique,
  emptyIdentifiers,
  emptyRead,
  mergeIdentifiers,
  normalizeStamp,
  normalizeVatNumber,
  peekEntrypointKind,
} from './common';
import { looksLikeIxbrl, readIxbrlBytes } from './ixbrl';
import type { AccountantRead, AccountantSubmission } from './types';
import { readXbrlTree } from './xbrl';

const MAX_BASE64_CHARS = Math.ceil((FINANCE_DOCUMENT_MAX_BYTES * 4) / 3) + 4096;

function hasDigipoortNamespace(el: XmlElement): boolean {
  for (const [k, v] of Object.entries(el.attributes)) {
    if ((k === 'xmlns' || k.startsWith('xmlns:')) && DIGIPOORT_NAMESPACE.test(v.trim())) {
      return true;
    }
  }
  return false;
}

/** Unwraps a SOAP Envelope/Body if present and returns the Digipoort payload element, or null when not Digipoort. */
export function findDigipoortPayload(root: XmlElement): XmlElement | null {
  if (hasDigipoortNamespace(root)) return root;
  if (root.local === 'Envelope') {
    const body = kid(root, 'Body');
    if (body) {
      for (const child of body.children) {
        if (hasDigipoortNamespace(child)) return child;
      }
    }
  }
  return null;
}

/** Maps Digipoort's `berichtsoort` value to an `AccountantDocKind`, or null when unrecognised. */
export function digipoortBerichtsoortKind(raw: string | null | undefined): AccountantDocKind | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const ep = accountantEntrypoint(trimmed);
  if (ep) return accountantEntrypointKind(ep)?.kind ?? null;
  const lower = trimmed.toLowerCase();
  if (lower.includes('suppletie') || lower.includes('ob-suppletie')) return 'vat_correction';
  if (lower.includes('icp') || lower.includes('intracommunautair')) return 'icp_return';
  if (lower.includes('omzetbelasting') || lower === 'ob' || /^ob[\s_-]/.test(lower)) return 'vat_return';
  if (lower.includes('vennootschapsbelasting') || lower === 'vpb' || /^vpb[\s_-]/.test(lower)) {
    if (lower.includes('verzoek') || lower.includes('wijziging') || lower.includes('sba')) {
      return 'corporate_tax_other';
    }
    return 'corporate_tax_return';
  }
  if (lower.includes('dividendbelasting') || lower === 'div' || /^div[\s_-]/.test(lower)) {
    return 'dividend_tax_return';
  }
  if (
    lower.includes('inkomstenbelasting') ||
    lower === 'ib' ||
    lower === 'ihz' ||
    /^(?:ib|ihz)[\s_-]/.test(lower)
  ) {
    return 'income_tax_return';
  }
  if (lower.includes('jaarrekening') || lower.includes('jaarverantwoording') || lower.includes('kvk')) {
    return lower.includes('publicatie') ? 'annual_accounts_public' : 'annual_accounts';
  }
  return null;
}

function readDigipoortIdentity(
  container: XmlElement,
  about: AccountantDocKind | null,
): AccountantIdentifiers {
  const ids = emptyIdentifiers();
  const idEl = kid(container, 'identiteitBelanghebbende');
  if (!idEl) {
    if (about === 'income_tax_return') ids.privatePerson = true;
    return ids;
  }
  const rawNum = textOf(kid(idEl, 'nummer'))?.trim() ?? '';
  const rawType = textOf(kid(idEl, 'type'))?.trim().toLowerCase() ?? '';

  if (
    about === 'income_tax_return' ||
    rawType === 'bsn' ||
    rawType === 'b03' ||
    rawType.includes('burgerservice')
  ) {
    ids.privatePerson = true;
    return ids;
  }

  if (rawType === 'b01' || rawType === 'ob' || rawType === 'btw' || rawType.includes('omzetbelasting')) {
    const vat = normalizeVatNumber(rawNum);
    if (vat) addUnique(ids.vatNumbers, vat, 10);
  } else if (rawType === 'kvk' || rawType.includes('kvk') || rawType.includes('handelsregister')) {
    const digits = rawNum.replace(/[\s.]/g, '');
    if (/^\d{8}$/.test(digits)) addUnique(ids.kvks, digits, 10);
  } else if (rawType === 'fi' || rawType === 'rsin' || rawType === 'b02' || rawType.includes('fiscaal')) {
    const digits = rawNum.replace(/[\s.]/g, '');
    if (/^\d{9}$/.test(digits)) addUnique(ids.rsins, digits, 10);
  } else {
    // Unknown type tag: infer only unambiguous Dutch VAT format.
    const vat = normalizeVatNumber(rawNum);
    if (vat) addUnique(ids.vatNumbers, vat, 10);
  }
  return ids;
}

function buildSubmissionReceipt(args: {
  status: AccountantSubmission['status'];
  code: string | null;
  at: string | null;
  atElement: string;
  reference: string | null;
  answers: string | null;
  about: AccountantDocKind | null;
  berichtsoort: string | null;
  identifiers: AccountantIdentifiers;
}): AccountantRead {
  const submission: AccountantSubmission = {
    status: args.status,
    code: args.code,
    at: args.at,
    reference: args.reference,
    answers: args.answers,
    about: args.about,
  };

  const facts: AccountantFact[] = [];
  if (!args.identifiers.privatePerson) {
    facts.push({
      key: 'submission.status',
      value: { type: 'text', text: submission.status },
      evidence: { source: 'digipoort', element: 'statuscode' },
    });
    if (submission.code) {
      facts.push({
        key: 'submission.status_code',
        value: { type: 'text', text: submission.code.slice(0, 200) },
        evidence: { source: 'digipoort', element: 'statuscode' },
      });
    }
    if (submission.at) {
      facts.push({
        key: 'submission.at',
        value: { type: 'text', text: submission.at.slice(0, 200) },
        evidence: { source: 'digipoort', element: args.atElement },
      });
    }
    if (submission.reference) {
      facts.push({
        key: 'submission.reference',
        value: { type: 'text', text: submission.reference.slice(0, 200) },
        evidence: { source: 'digipoort', element: 'kenmerk' },
      });
    }
    const kindText = submission.about ?? args.berichtsoort;
    if (kindText) {
      facts.push({
        key: 'submission.kind',
        value: { type: 'text', text: kindText.slice(0, 200) },
        evidence: { source: 'digipoort', element: 'berichtsoort' },
      });
    }
  }

  return emptyRead({
    kind: 'submission_receipt',
    topic: args.about ? accountantTopicForKind(args.about) : 'other',
    role: 'evidence',
    readSource: 'digipoort',
    sure: true,
    reference: args.reference ? args.reference.slice(0, 120) : null,
    stampedAt: args.at,
    identifiers: args.identifiers,
    facts,
    problems: args.identifiers.privatePerson ? [{ code: 'private_person', at: null }] : [],
    submission,
  });
}

function readResponseMessage(payload: XmlElement): AccountantRead {
  const berichtsoort = textAt(payload, 'berichtsoort');
  const about = digipoortBerichtsoortKind(berichtsoort);
  const reference = textAt(payload, 'kenmerk');
  const answers = textAt(payload, 'aanleverkenmerk');
  const code = textAt(payload, 'statuscode');
  const mappedStatus = code ? digipoortStatus(code) : null;
  const statusAt = normalizeStamp(textAt(payload, 'tijdstempelStatus'));
  const deliveredAt = normalizeStamp(
    textAt(payload, 'tijdstempelAangeleverd') ?? textAt(payload, 'tijdstempelAfgeleverd'),
  );
  const at = statusAt ?? deliveredAt;
  const atElement = statusAt ? 'tijdstempelStatus' : 'tijdstempelAangeleverd';

  // An `aanleverResponse` without an explicit statuscode means Digipoort accepted the delivery (`on_its_way`).
  const status = mappedStatus ?? (code ? null : 'on_its_way');
  if (!status) {
    return emptyRead({
      kind: 'submission_receipt',
      topic: about ? accountantTopicForKind(about) : 'other',
      role: 'evidence',
      readSource: null,
      sure: false,
      problems: [{ code: 'unreadable', at: 'statuscode' }],
    });
  }

  const identifiers = readDigipoortIdentity(payload, about);
  return buildSubmissionReceipt({
    status,
    code: code ?? null,
    at,
    atElement,
    reference,
    answers,
    about,
    berichtsoort,
    identifiers,
  });
}

function statusOrderRank(status: AccountantSubmission['status']): number {
  return status === 'on_its_way' ? 0 : 1;
}

function readStatusListMessage(payload: XmlElement): AccountantRead {
  const items = descendants(payload, 'StatusResultaat');
  if (items.length === 0) {
    return emptyRead({
      kind: 'submission_receipt',
      role: 'evidence',
      readSource: null,
      sure: false,
      problems: [{ code: 'unreadable', at: 'StatusResultaat' }],
    });
  }

  let chosen: {
    el: XmlElement;
    status: AccountantSubmission['status'];
    code: string;
    at: string | null;
    index: number;
  } | null = null;

  items.forEach((el, index) => {
    const code = textAt(el, 'statuscode');
    const status = code ? digipoortStatus(code) : null;
    if (!code || !status) return;
    const at = normalizeStamp(textAt(el, 'tijdstempelStatus'));
    if (!chosen) {
      chosen = { el, status, code, at, index };
      return;
    }
    // Prefer the newest timestamp (in UTC where it names its zone); break ties by terminal status (`accepted`/`refused`),
    // then document order.
    const cmpTime = (accountantStampKey(at) ?? '').localeCompare(accountantStampKey(chosen.at) ?? '');
    if (
      cmpTime > 0 ||
      (cmpTime === 0 &&
        (statusOrderRank(status) > statusOrderRank(chosen.status) ||
          (statusOrderRank(status) === statusOrderRank(chosen.status) && index > chosen.index)))
    ) {
      chosen = { el, status, code, at, index };
    }
  });

  if (!chosen) {
    return emptyRead({
      kind: 'submission_receipt',
      role: 'evidence',
      readSource: null,
      sure: false,
      problems: [{ code: 'unreadable', at: 'statuscode' }],
    });
  }

  const picked = chosen as {
    el: XmlElement;
    status: AccountantSubmission['status'];
    code: string;
    at: string | null;
  };
  const berichtsoort = textAt(payload, 'berichtsoort') ?? textAt(picked.el, 'berichtsoort');
  const about = digipoortBerichtsoortKind(berichtsoort);
  const identifiers = readDigipoortIdentity(picked.el, about);
  return buildSubmissionReceipt({
    status: picked.status,
    code: picked.code,
    at: picked.at,
    atElement: 'tijdstempelStatus',
    reference: textAt(picked.el, 'kenmerk'),
    answers: textAt(picked.el, 'aanleverkenmerk') ?? textAt(payload, 'aanleverkenmerk'),
    about,
    berichtsoort,
    identifiers,
  });
}

/** Unwraps `aanleverRequest` / `afleverRequest` / `BerichtResultaat` base64 `berichtInhoud` into its XBRL filing. */
function readRequestEnvelope(payload: XmlElement): AccountantRead {
  const inhoudRaw = textAt(payload, 'berichtInhoud', 'inhoud');
  if (!inhoudRaw) {
    return emptyRead({ problems: [{ code: 'unreadable', at: 'berichtInhoud' }] });
  }
  const compact = inhoudRaw.replace(/\s+/g, '');
  if (compact.length > MAX_BASE64_CHARS) {
    return emptyRead({ problems: [{ code: 'too_large', at: 'berichtInhoud' }] });
  }
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(compact) || compact.length % 4 === 1) {
    return emptyRead({ problems: [{ code: 'unreadable', at: 'berichtInhoud' }] });
  }

  const innerBytes = Buffer.from(compact, 'base64');
  if (innerBytes.byteLength === 0 || innerBytes.byteLength > FINANCE_DOCUMENT_MAX_BYTES) {
    return emptyRead({
      problems: [
        {
          code: innerBytes.byteLength > FINANCE_DOCUMENT_MAX_BYTES ? 'too_large' : 'unreadable',
          at: 'berichtInhoud',
        },
      ],
    });
  }

  const head = new TextDecoder('latin1').decode(innerBytes.subarray(0, 4096));
  let innerRead: AccountantRead;
  if (looksLikeIxbrl(head)) {
    innerRead = readIxbrlBytes(innerBytes);
  } else {
    try {
      const innerRoot = parseXml(innerBytes, { maxBytes: FINANCE_DOCUMENT_MAX_BYTES });
      innerRead = innerRoot.local === 'xbrl' ? readXbrlTree(innerRoot) : emptyRead();
    } catch (err) {
      if (err instanceof XmlError && err.code === 'doctype') {
        const hint = peekEntrypointKind(innerBytes);
        return emptyRead({
          ...(hint ?? {}),
          readSource: null,
          sure: false,
          problems: [{ code: 'unsafe', at: 'doctype' }],
        });
      }
      return emptyRead({ problems: [{ code: 'unreadable', at: 'berichtInhoud' }] });
    }
  }

  // Propagate unsafe/unrecognized without trusting envelope metadata over an unsafe inner filing.
  if (innerRead.problems.some((p) => p.code === 'unsafe')) return innerRead;
  if (innerRead.readSource === null) {
    return emptyRead({ problems: [{ code: 'unreadable', at: 'berichtInhoud' }] });
  }

  // Enrich with wrapper reference and identifiers (never overriding private-person stripping).
  const wrapperRef = textAt(payload, 'aanleverkenmerk') ?? textAt(payload, 'kenmerk');
  const wrapperAbout = digipoortBerichtsoortKind(textAt(payload, 'berichtsoort'));
  const wrapperIds = readDigipoortIdentity(payload, innerRead.kind ?? wrapperAbout);
  const identifiers = mergeIdentifiers(innerRead.identifiers, wrapperIds);

  // The wrapper names a person: their file keeps nothing read and says why, as when the filing itself names them.
  const personal = identifiers.privatePerson && !innerRead.problems.some((p) => p.code === 'private_person');
  return {
    ...innerRead,
    reference: innerRead.reference ?? (wrapperRef ? wrapperRef.slice(0, 120) : null),
    identifiers,
    ...(identifiers.privatePerson ? { facts: [], pages: null } : {}),
    ...(personal
      ? { problems: [...innerRead.problems, { code: 'private_person' as const, at: null }].slice(0, 20) }
      : {}),
  };
}

/** Reads a Digipoort XML payload element. */
export function readDigipoortPayload(payload: XmlElement): AccountantRead {
  switch (payload.local) {
    case 'aanleverResponse':
    case 'afleverResponse':
    case 'zetStatusRequest':
    case 'zetStatusResponse':
      return readResponseMessage(payload);
    case 'getStatussenProcesResponse':
    case 'getNieuweStatussenProcesResponse':
    case 'getNieuweStatussenResponse':
      return readStatusListMessage(payload);
    case 'aanleverRequest':
    case 'afleverRequest':
      return readRequestEnvelope(payload);
    case 'getBerichtenResponse':
    case 'getNieuweBerichtenResponse':
    case 'getBerichtenKenmerkResponse':
    case 'getNieuweBerichtenKenmerkResponse': {
      const first = descendants(payload, 'BerichtResultaat')[0];
      return first
        ? readRequestEnvelope(first)
        : emptyRead({ problems: [{ code: 'unreadable', at: 'BerichtResultaat' }] });
    }
    default:
      return emptyRead();
  }
}
