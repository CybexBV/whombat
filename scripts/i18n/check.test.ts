import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { sourceHash } from '../../packages/core/src/i18n/engine';
import { checkAllCatalogs, validateCatalogs } from './check';
import { countLiterals, lintLiterals } from './lint-literals';
import { parsePo, serializePo } from './po';
import { loadCatalogs } from './registry';

describe('i18n catalogs', () => {
  // Loading all eight packages transforms their dependency graphs on a cold run.
  let catalogs: Awaited<ReturnType<typeof loadCatalogs>>;
  beforeAll(async () => {
    catalogs = await loadCatalogs();
  }, 120_000);

  it('validates every co-located catalog for key, placeholder, CLDR plural and source-hash parity', async () => {
    const result = await checkAllCatalogs();
    expect(result.totalKeys).toBeGreaterThan(5000);
    expect(result.errors).toEqual([]);
  });

  it('catches missing keys, placeholder mismatches, plural omissions and stale source hashes', () => {
    const res = validateCatalogs(
      [
        {
          name: 'sample',
          en: {
            greeting: 'Hello {name}',
            items: { one: '{n} item', other: '{n} items' },
            missing: 'Only in English',
          },
          locales: {
            nl: {
              greeting: 'Hallo {who}',
              items: { other: '{n} items' },
              extra: 'Alleen in Nederlands',
            },
          },
        },
      ],
      { 'sample:greeting': '000000000000' },
    );
    expect(res.errors.some((e) => e.includes('missing key'))).toBe(true);
    expect(res.errors.some((e) => e.includes('extra key'))).toBe(true);
    expect(res.errors.some((e) => e.includes('placeholders'))).toBe(true);
    expect(res.errors.some((e) => e.includes('missing plural form "one"'))).toBe(true);
    expect(res.errors.some((e) => e.includes('English source changed'))).toBe(true);
  });

  it('flags undefined entries, blank optional forms and surplus Dutch server forms', () => {
    const words = { one: 'one', other: 'many' };
    const result = validateCatalogs(
      [
        {
          name: 'server',
          en: { items: { ...words, few: ' ' }, empty: 'text' },
          locales: { nl: { items: { ...words, few: 'TODO {typo}' }, empty: undefined as unknown as string } },
        },
      ],
      null,
    );
    expect(result.errors).toEqual(
      expect.arrayContaining([
        expect.stringContaining('[en.few]: empty plural form'),
        expect.stringContaining('[nl]: unexpected plural form'),
        expect.stringContaining('[nl.few]: contains TODO marker'),
        expect.stringContaining('[nl.few]: unknown placeholder {typo}'),
        expect.stringContaining('empty [nl]: undefined message'),
      ]),
    );
  });

  it('lets a plural form drop only the count, never another placeholder', () => {
    const check = (one: string) =>
      validateCatalogs(
        [
          {
            name: 'sample',
            en: { items: { one: 'One item for {name}', other: '{count} items for {name}' } },
            locales: { nl: { items: { one, other: '{count} items voor {name}' } } },
          },
        ],
        null,
      ).errors;
    expect(check('Eén item')).toEqual([expect.stringContaining('drops placeholder {name}')]);
    expect(check('Eén item voor {name}')).toEqual([]);

    const english = validateCatalogs(
      [
        {
          name: 'sample',
          en: { items: { one: 'One item', other: '{count} items for {name}' } },
          locales: { nl: { items: { one: 'Eén item voor {name}', other: '{count} items voor {name}' } } },
        },
      ],
      null,
    ).errors;
    expect(english).toEqual([expect.stringContaining('[en.one]: drops placeholder {name}')]);
  });

  it('hashes each message once and catches orphan hashes', () => {
    const en = { item: 'Hello', items: { one: '{n} item', other: '{n} items' } };
    const nl = { item: 'Hallo', items: { one: '{n} stuk', other: '{n} stuks' } };
    const stored = {
      'sample:item': sourceHash(en.item),
      'sample:items': sourceHash(en.items),
      'sample:removed': sourceHash('Removed'),
      'removed:item': sourceHash('Removed too'),
    };
    const { errors } = validateCatalogs([{ name: 'sample', en, locales: { nl } }], stored);
    expect(errors).toEqual([
      expect.stringContaining('sample:removed: orphan key'),
      expect.stringContaining('removed:item: orphan key'),
    ]);
  });

  it('round-trips every catalog cleanly through PO export and import', () => {
    for (const entry of catalogs) {
      expect(parsePo(serializePo(entry, 'nl')), entry.name).toEqual(entry.locales.nl);
    }
  });

  it('round-trips messages with newlines, quotes and literal backslashes', () => {
    const en = {
      message: 'First line\nSecond line',
      items: { one: '{n} item\nClick to open', other: '{n} items\nClick to open' },
    };
    const nl = {
      message: 'Eerste regel\nTweede regel met "aanhalingstekens" en \\n',
      items: { one: '{n} stuk\nKlik om te openen', other: '{n} stuks\nKlik om te openen' },
    };
    expect(parsePo(serializePo({ name: 'sample', en, locales: { nl } }, 'nl'))).toEqual(nl);
  });

  it('collects gettext continuation lines for message IDs and translations', () => {
    const po = String.raw`msgid ""
msgstr ""
"Language: nl\n"

msgid ""
"First line\n"
"Second line"
msgstr ""
"Eerste regel\n"
"Tweede regel"

msgctxt ""
"sample."
"items"
msgid ""
"{n} item\n"
"Click to open"
msgid_plural ""
"{n} items\n"
"Click to open"
msgstr[0] ""
"{n} stuk\n"
"Klik om te openen"
msgstr[1] ""
"{n} stuks\n"
"Klik om te openen"
`;
    expect(parsePo(po.replaceAll('\n', '\r\n'))).toEqual({
      'First line\nSecond line': 'Eerste regel\nTweede regel',
      'sample.items': { one: '{n} stuk\nKlik om te openen', other: '{n} stuks\nKlik om te openen' },
    });
  });
});

describe('i18n literal lint', () => {
  it('requires a baseline and only permits literal counts at or below it', () => {
    const root = mkdtempSync(join(tmpdir(), 'literal-lint-'));
    const baselinePath = join(root, 'baseline.json');
    const scanDirs = ['src'];
    const opts = { root, baselinePath, scanDirs };
    const literal = '<span>This is visible copy</span>';
    try {
      mkdirSync(join(root, 'src'));
      const existing = join(root, 'src', 'existing.tsx');
      const added = join(root, 'src', 'added.tsx');
      writeFileSync(existing, literal);
      expect(lintLiterals(opts).errors).toEqual([expect.stringContaining('--update-baseline')]);
      expect(existsSync(baselinePath)).toBe(false);

      expect(lintLiterals({ ...opts, updateBaseline: true }).current).toEqual({ 'src/existing.tsx': 1 });
      expect(lintLiterals(opts).errors).toEqual([]);

      writeFileSync(existing, `${literal}\n${literal}`);
      writeFileSync(added, literal);
      expect(lintLiterals(opts).errors).toEqual([
        expect.stringContaining('src/added.tsx: 1 hardcoded string(s) (baseline 0)'),
        expect.stringContaining('src/existing.tsx: 2 hardcoded string(s) (baseline 1)'),
      ]);

      writeFileSync(existing, '<span>{text}</span>');
      rmSync(added);
      expect(lintLiterals(opts)).toEqual({ current: {}, errors: [] });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('counts short JSX text and object-literal copy, not identifiers or code', () => {
    expect(countLiterals('<button>Send keys</button>', true)).toBe(1);
    expect(countLiterals('<Text accessibilityLabel="Moving faces" />', true)).toBe(1);
    expect(
      countLiterals(
        '<Check label="Start it once it’s made" /><Field label="VM ID" hint="Against other guests." /><Dialog kicker="NEW FOLDER" confirm="Stop the array" />',
        true,
      ),
    ).toBe(5);
    expect(
      countLiterals('<Check label="Cores" /><Field label={t(\'create.name\')} meta="vmid" />', true),
    ).toBe(0);
    expect(
      countLiterals(
        "const row = { label: 'Send keys', title: \"Moving faces\", hint: 'A device asks' };",
        false,
      ),
    ).toBe(3);
    expect(countLiterals("const row = { label: 'send_keys', title: 'API', empty: '' };", false)).toBe(0);
    expect(countLiterals('<span>OK</span><code>{x}</code>', true)).toBe(0);
    expect(countLiterals('<button>Send keys</button>', false)).toBe(0);
  });

  it('counts copy under a key or prop named for it, in a condition, and in a screen’s constant', () => {
    expect(
      countLiterals(
        "const T = { unreachableTitle: 'Can’t reach this Whombat', doneLabel: 'Got it', bodyText: 'Hold on' };",
        false,
      ),
    ).toBe(3);
    expect(countLiterals('<Empty emptyTitle="Nothing here yet" />', true)).toBe(1);
    expect(countLiterals("<b>{open ? 'Hide technical details' : 'Technical details'}</b>", true)).toBe(2);
    expect(countLiterals("const n = name ?? 'No name yet';", true)).toBe(1);
    expect(countLiterals("export const MESSAGE_DELETED = 'Message deleted.';", true)).toBe(1);
    expect(
      countLiterals('<Note text="Your agent replies through the runner, which isn’t running." />', true),
    ).toBe(1);
  });

  it('leaves ids, class names, addresses, keys and log lines alone', () => {
    expect(
      countLiterals(
        "const x = { testId: 'send keys', iconLabel: 'arrow-right', urlText: 'https://example.com/a b' };",
        false,
      ),
    ).toBe(0);
    expect(countLiterals("const cls = open ? 'row row-open' : 'row';", true)).toBe(0);
    expect(countLiterals("const k = a?.b ?? 'send_keys';", true)).toBe(0);
    expect(countLiterals("<b>{open ? t('details.hide') : t('details.show')}</b>", true)).toBe(0);
    expect(countLiterals("const BASE = '/api/v1';\nconst KIND = 'audit_log';", true)).toBe(0);
    expect(countLiterals("  const local = 'Send keys';", true)).toBe(0);
    // Outside a screen's file, a condition and a constant are code: log lines and errors.
    expect(
      countLiterals(
        "const LOG = 'Starting the runner';\nlog(ok ? 'Runner started' : 'Runner failed');",
        false,
      ),
    ).toBe(0);
  });

  it('leaves out lines and files marked as not user-facing', () => {
    expect(countLiterals('// i18n-ignore: font names\n<span>DM Mono</span>\n<b>Send keys</b>', true)).toBe(1);
    expect(countLiterals('<span>DM Mono</span> {/* i18n-ignore: a font */}', true)).toBe(0);
    expect(countLiterals("// i18n-ignore-file: test data\nconst a = { label: 'Send keys' };", false)).toBe(0);
  });

  it('finds no regressions across the repository', () => {
    expect(lintLiterals().errors).toEqual([]);
  });
});
