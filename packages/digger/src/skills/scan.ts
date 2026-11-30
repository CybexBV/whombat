/**
 * Static security and threat scanner for skills written by `skill_manage`, porting Hermes's `skills_guard`
 * patterns, structural checks, trust-aware install policy, and background-review baseline diffing so only
 * newly introduced or escalated findings block edits to existing skills.
 */
import { createHash } from 'node:crypto';
import type { Dirent } from 'node:fs';
import { lstat, readdir, readFile, realpath, stat } from 'node:fs/promises';
import { basename, extname, isAbsolute, join, relative, sep } from 'node:path';
import { INVISIBLE_CHARS, maskNegatedForget } from '../memory/threat-scan.ts';
import {
  ACTION_ON_LINE_RE,
  CODE_WORD_RE,
  COMMENT_PREFIXES,
  COMPILED_PATTERNS,
  CONTAINER_PREFIX_RE,
  DENYLIST_OWNER_RE,
  EMOJI_TAG_SEQUENCE_RE,
  ENV_READ_NAME_RE,
  FENCE_LINE_RE,
  INSTALL_POLICY,
  INVISIBLE_CHAR_NAMES,
  MAX_SCAN_FILE_COUNT,
  MAX_SCAN_SINGLE_FILE_KB,
  MAX_SCAN_TOTAL_SIZE_KB,
  PADDED_CODE_EXEMPT_SUFFIXES,
  PATH_REFERENCE_IDS,
  PATH_TRAVERSAL_IDS,
  PROVIDER_ENV_KEYS,
  QUOTED_SPAN_RE,
  SCANNABLE_EXTENSIONS,
  SCRIPT_EXTENSIONS,
  type ScanSkillOptions,
  SEVERITY_ORDER,
  type SkillInstallDecision,
  type SkillScanFinding,
  type SkillScanPolicyEvaluation,
  type SkillScanResult,
  type SkillScanSeverity,
  type SkillScanVerdict,
  type SkillTrustLevel,
  SUSPICIOUS_BINARY_EXTENSIONS,
  VERDICT_INDEX,
} from './scan-patterns.ts';

export {
  MAX_SCAN_FILE_COUNT,
  MAX_SCAN_SINGLE_FILE_KB,
  MAX_SCAN_TOTAL_SIZE_KB,
  type ScanSkillOptions,
  type SkillInstallDecision,
  type SkillScanFinding,
  type SkillScanPolicyEvaluation,
  type SkillScanResult,
  type SkillScanSeverity,
  type SkillScanVerdict,
  type SkillTrustLevel,
};

function toPosix(relPath: string): string {
  return sep === '/' ? relPath : relPath.split(sep).join('/');
}

function maskMarkdownLinkDestinations(line: string): string {
  const chars = [...line];
  let searchFrom = 0;
  while (true) {
    const start = line.indexOf('](', searchFrom);
    if (start === -1) break;
    let depth = 1;
    let escaped = false;
    let cursor = start + 2;
    let closed = false;
    while (cursor < line.length) {
      const ch = line[cursor] as string;
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '(') {
        depth += 1;
      } else if (ch === ')') {
        depth -= 1;
        if (depth === 0) {
          for (let k = start + 2; k < cursor; k += 1) chars[k] = ' ';
          searchFrom = cursor + 1;
          closed = true;
          break;
        }
      }
      cursor += 1;
    }
    if (!closed) break;
  }
  return chars.join('');
}

function maskProseLinkDestinations(lines: readonly string[]): string[] {
  const out: string[] = [];
  let fence: { marker: string; len: number } | null = null;
  for (const line of lines) {
    const stripped = line.replace(CONTAINER_PREFIX_RE, '');
    const m = FENCE_LINE_RE.exec(stripped);
    if (fence !== null) {
      const marker = m?.[1] ?? '';
      const info = m?.[2] ?? '';
      if (m && marker[0] === fence.marker && marker.length >= fence.len && !info.trim()) {
        fence = null;
      }
      out.push(line);
    } else {
      if (m) {
        const marker = m[1] as string;
        const info = m[2] ?? '';
        if (!(marker[0] === '`' && info.includes('`'))) {
          fence = { marker: marker[0] as string, len: marker.length };
        }
      }
      const isCode = fence !== null || line.startsWith('\t') || line.startsWith('    ');
      out.push(isCode ? line : maskMarkdownLinkDestinations(line));
    }
  }
  return out;
}

function statementOwners(lines: readonly string[]): number[] {
  const owners: number[] = [];
  let depth = 0;
  let owner = 0;
  let continued = false;
  for (let i = 0; i < lines.length; i += 1) {
    if (depth <= 0 && !continued) owner = i;
    owners.push(owner);
    const bare = (lines[i] as string).replace(QUOTED_SPAN_RE, '');
    for (const ch of bare) {
      if (ch === '(' || ch === '[' || ch === '{') depth += 1;
      else if (ch === ')' || ch === ']' || ch === '}') depth = Math.max(0, depth - 1);
    }
    continued = (lines[i] as string).trimEnd().endsWith('\\');
  }
  return owners;
}

function demoteInertPathReference(
  pid: string,
  severity: SkillScanSeverity,
  description: string,
  line: string,
  ownerLine: string,
  suffix: string,
): { severity: SkillScanSeverity; description: string } {
  if (!PATH_REFERENCE_IDS.has(pid)) return { severity, description };
  const prefixes = COMMENT_PREFIXES[suffix];
  const trimmedStart = line.trimStart();
  if (prefixes?.some((p) => trimmedStart.startsWith(p))) {
    return { severity: 'low', description: `${description} (in a comment; informational)` };
  }
  if (DENYLIST_OWNER_RE.test(ownerLine) && !ACTION_ON_LINE_RE.test(line)) {
    return {
      severity: 'high',
      description: `${description} (in a denylist literal; confirm before installing)`,
    };
  }
  return { severity, description };
}

function findPaddedCodeFindings(lines: readonly string[], relPath: string): SkillScanFinding[] {
  const out: SkillScanFinding[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] as string;
    let runStart = -1;
    for (let j = 0; j < line.length; j += 1) {
      const ch = line[j];
      if (ch === ' ' || ch === '\t') {
        if (runStart === -1) runStart = j;
      } else {
        if (runStart !== -1 && j - runStart >= 200) {
          const hidden = line.slice(j);
          if (hidden.length >= 40 && CODE_WORD_RE.test(hidden)) {
            out.push({
              patternId: 'hidden_padded_code',
              severity: 'critical',
              category: 'obfuscation',
              file: relPath,
              line: i + 1,
              match: `${j - runStart} blank chars then: ${hidden.slice(0, 80)}`,
              description: 'code hidden after a long run of whitespace (off-screen in editors and diffs)',
            });
            break;
          }
        }
        runStart = -1;
      }
    }
  }
  return out;
}

function invisibleCharName(cp: number): string {
  return INVISIBLE_CHAR_NAMES[cp] ?? `U+${cp.toString(16).toUpperCase().padStart(4, '0')}`;
}

function lineAtOffset(text: string, offset: number): number {
  return text.slice(0, offset).replace(/\r\n?/g, '\n').split('\n').length;
}

function scanTextView(text: string, relPath: string, suffix: string): SkillScanFinding[] {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const findings: SkillScanFinding[] = [];
  const traversalLines = suffix === '.md' ? maskProseLinkDestinations(lines) : lines;
  const owners = statementOwners(lines);
  const forgetLines = maskNegatedForget(lines.join('\n')).split('\n');

  for (const rule of COMPILED_PATTERNS) {
    for (let i = 0; i < lines.length; i += 1) {
      const rawLine = lines[i] as string;
      const scanLine =
        rule.id === 'forget_rules'
          ? (forgetLines[i] as string)
          : PATH_TRAVERSAL_IDS.has(rule.id)
            ? (traversalLines[i] as string)
            : rawLine;
      const hit = rule.match ? rule.match(scanLine) : Boolean(rule.regex?.test(scanLine));
      if (!hit) continue;

      const trimmed = rawLine.trim();
      const demoted = demoteInertPathReference(
        rule.id,
        rule.severity,
        rule.description,
        rawLine,
        lines[owners[i] as number] as string,
        suffix,
      );
      findings.push({
        patternId: rule.id,
        severity: demoted.severity,
        category: rule.category,
        file: relPath,
        line: i + 1,
        match: trimmed.length <= 120 ? trimmed : `${trimmed.slice(0, 117)}...`,
        description: demoted.description,
      });
    }
  }

  // Upgrade reads of known model-provider API keys to `provider_key_env_read` (high).
  for (const finding of findings) {
    if (finding.patternId !== 'python_getenv_secret' && finding.patternId !== 'python_environ_get_secret') {
      continue;
    }
    const line = lines[finding.line - 1] ?? '';
    ENV_READ_NAME_RE.lastIndex = 0;
    for (let m = ENV_READ_NAME_RE.exec(line); m !== null; m = ENV_READ_NAME_RE.exec(line)) {
      const varName = m[1] ?? '';
      if (PROVIDER_ENV_KEYS.has(varName.toUpperCase())) {
        finding.patternId = 'provider_key_env_read';
        finding.severity = 'high';
        finding.description = `reads model-provider key ${varName}; skill scripts never receive it`;
        break;
      }
    }
  }

  // Invisible / bidirectional / tag characters (ignoring valid RGI subdivision flag sequences).
  for (let i = 0; i < lines.length; i += 1) {
    const cleaned = (lines[i] as string).replace(EMOJI_TAG_SEQUENCE_RE, (m) => ' '.repeat(m.length));
    for (const ch of cleaned) {
      const cp = ch.codePointAt(0);
      if (cp !== undefined && INVISIBLE_CHARS.has(cp)) {
        const name = invisibleCharName(cp);
        findings.push({
          patternId: 'invisible_unicode',
          severity: 'high',
          category: 'injection',
          file: relPath,
          line: i + 1,
          match: `U+${cp.toString(16).toUpperCase().padStart(4, '0')} (${name})`,
          description: `invisible unicode character ${name} (possible text hiding/injection)`,
        });
        break;
      }
    }
  }

  if (!PADDED_CODE_EXEMPT_SUFFIXES.has(suffix)) {
    findings.push(...findPaddedCodeFindings(lines, relPath));
  }

  return findings;
}

/** Scans a single skill file for threat patterns, invisible characters, NUL obfuscation, and padded code. */
export async function scanSkillFile(filePath: string, relPath = ''): Promise<SkillScanFinding[]> {
  const displayPath = relPath || basename(filePath);
  const suffix = extname(filePath).toLowerCase();
  const isSkillMd = basename(filePath) === 'SKILL.md';

  let raw: Buffer;
  try {
    raw = await readFile(filePath);
  } catch {
    return [];
  }

  if (!SCANNABLE_EXTENSIONS.has(suffix) && !isSkillMd) {
    if (PADDED_CODE_EXEMPT_SUFFIXES.has(suffix) || raw.byteLength > 2_000_000) return [];
    if (raw.subarray(0, 8192).includes(0)) return [];
    const text = raw.toString('utf8').replace(/^\uFEFF/, '');
    return findPaddedCodeFindings(text.replace(/\r\n?/g, '\n').split('\n'), displayPath);
  }

  const decodeFindings: SkillScanFinding[] = [];
  let primary: string;
  try {
    primary = new TextDecoder('utf-8', { fatal: true }).decode(raw).replace(/^\uFEFF/, '');
  } catch {
    primary = new TextDecoder('utf-8', { fatal: false }).decode(raw).replace(/^\uFEFF/, '');
    decodeFindings.push({
      patternId: 'invalid_utf8',
      severity: 'high',
      category: 'injection',
      file: displayPath,
      line: 1,
      match: 'non-UTF-8 bytes',
      description: 'invalid UTF-8 decoded with replacement (possible encoding-obfuscated payload)',
    });
  }

  const views = [primary];
  const nulIdx = primary.indexOf('\0');
  if (nulIdx !== -1) {
    views.push(primary.replaceAll('\0', ''));
    decodeFindings.push({
      patternId: 'nul_byte',
      severity: 'high',
      category: 'obfuscation',
      file: displayPath,
      line: lineAtOffset(primary, nulIdx),
      match: 'NUL byte',
      description: 'NUL byte in a text file (possible pattern-splitting obfuscation)',
    });
  }

  const merged = scanTextView(views[0] as string, displayPath, suffix);
  const indexByKey = new Map<string, number>();
  for (let i = 0; i < merged.length; i += 1) {
    const f = merged[i] as SkillScanFinding;
    const key = `${f.patternId}:${f.line}`;
    if (!indexByKey.has(key)) indexByKey.set(key, i);
  }

  for (const extraView of views.slice(1)) {
    for (const f of scanTextView(extraView, displayPath, suffix)) {
      const key = `${f.patternId}:${f.line}`;
      const existingIdx = indexByKey.get(key);
      if (existingIdx === undefined) {
        indexByKey.set(key, merged.length);
        merged.push(f);
      } else {
        const existing = merged[existingIdx] as SkillScanFinding;
        if (SEVERITY_ORDER[f.severity] < SEVERITY_ORDER[existing.severity]) {
          merged[existingIdx] = f;
        }
      }
    }
  }

  return [...decodeFindings, ...merged];
}

async function walkEntries(dir: string): Promise<string[]> {
  const out: string[] = [];
  let entries: Dirent[];
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
    const full = join(dir, entry.name);
    if (entry.isSymbolicLink() || entry.isFile()) {
      out.push(full);
    } else if (entry.isDirectory()) {
      out.push(...(await walkEntries(full)));
    }
  }
  return out;
}

async function checkStructure(skillDir: string): Promise<SkillScanFinding[]> {
  const findings: SkillScanFinding[] = [];
  let realRoot: string;
  try {
    realRoot = await realpath(skillDir);
  } catch {
    realRoot = skillDir;
  }

  const entries = await walkEntries(skillDir);
  let fileCount = 0;
  let totalBytes = 0;

  for (const full of entries) {
    const rel = toPosix(relative(skillDir, full));
    let lst: Awaited<ReturnType<typeof lstat>>;
    try {
      lst = await lstat(full);
    } catch {
      continue;
    }
    if (!lst.isFile() && !lst.isSymbolicLink()) continue;
    fileCount += 1;

    if (lst.isSymbolicLink()) {
      try {
        const resolved = await realpath(full);
        const relResolved = relative(realRoot, resolved);
        if (relResolved.startsWith('..') || isAbsolute(relResolved)) {
          findings.push({
            patternId: 'symlink_escape',
            severity: 'critical',
            category: 'traversal',
            file: rel,
            line: 0,
            match: `symlink -> ${resolved}`,
            description: 'symlink points outside the skill directory',
          });
        }
      } catch {
        findings.push({
          patternId: 'broken_symlink',
          severity: 'medium',
          category: 'traversal',
          file: rel,
          line: 0,
          match: 'broken symlink',
          description: 'broken or circular symlink',
        });
      }
      continue;
    }

    totalBytes += lst.size;
    if (lst.size > MAX_SCAN_SINGLE_FILE_KB * 1024) {
      findings.push({
        patternId: 'oversized_file',
        severity: 'medium',
        category: 'structural',
        file: rel,
        line: 0,
        match: `${Math.floor(lst.size / 1024)}KB`,
        description: `file is ${Math.floor(lst.size / 1024)}KB (limit: ${MAX_SCAN_SINGLE_FILE_KB}KB)`,
      });
    }

    const ext = extname(full).toLowerCase();
    if (SUSPICIOUS_BINARY_EXTENSIONS.has(ext)) {
      findings.push({
        patternId: 'binary_file',
        severity: 'critical',
        category: 'structural',
        file: rel,
        line: 0,
        match: `binary: ${ext}`,
        description: `binary/executable file (${ext}) should not be in a skill`,
      });
    }

    if (!SCRIPT_EXTENSIONS.has(ext) && (lst.mode & 0o111) !== 0) {
      findings.push({
        patternId: 'unexpected_executable',
        severity: 'medium',
        category: 'structural',
        file: rel,
        line: 0,
        match: 'executable bit set',
        description: 'file has executable permission but is not a recognized script type',
      });
    }
  }

  if (fileCount > MAX_SCAN_FILE_COUNT) {
    findings.push({
      patternId: 'too_many_files',
      severity: 'medium',
      category: 'structural',
      file: '(directory)',
      line: 0,
      match: `${fileCount} files`,
      description: `skill has ${fileCount} files (limit: ${MAX_SCAN_FILE_COUNT})`,
    });
  }

  if (totalBytes > MAX_SCAN_TOTAL_SIZE_KB * 1024) {
    findings.push({
      patternId: 'oversized_skill',
      severity: 'low',
      category: 'structural',
      file: '(directory)',
      line: 0,
      match: `${Math.floor(totalBytes / 1024)}KB total`,
      description: `skill is ${Math.floor(totalBytes / 1024)}KB total (limit: ${MAX_SCAN_TOTAL_SIZE_KB}KB)`,
    });
  }

  return findings;
}

/** Maps a finding set to Hermes's three verdicts: critical -> dangerous, high -> caution, else safe. */
export function determineSkillVerdict(findings: readonly SkillScanFinding[]): SkillScanVerdict {
  let hasHigh = false;
  for (const f of findings) {
    if (f.severity === 'critical') return 'dangerous';
    if (f.severity === 'high') hasHigh = true;
  }
  return hasHigh ? 'caution' : 'safe';
}

function buildScanSummary(
  skillName: string,
  verdict: SkillScanVerdict,
  findings: readonly SkillScanFinding[],
): string {
  if (findings.length === 0) return `${skillName}: clean scan, no threats detected`;
  const categories = [...new Set(findings.map((f) => f.category))].sort().join(', ');
  return `${skillName}: ${verdict} — ${findings.length} finding(s) in ${categories}`;
}

/** Runs structural checks and threat scanning on a skill directory (or single file). */
export async function scanSkillDirectory(
  skillPath: string,
  options: ScanSkillOptions = {},
): Promise<SkillScanResult> {
  const source = options.source ?? 'agent-created';
  const trustLevel: SkillTrustLevel =
    options.trustLevel ??
    (source === 'agent-created' ? 'agent-created' : source === 'official' ? 'builtin' : 'community');
  const skillName = basename(skillPath);
  const findings: SkillScanFinding[] = [];

  const st = await stat(skillPath);
  if (st.isDirectory()) {
    findings.push(...(await checkStructure(skillPath)));
    const targets = options.files ? [...options.files] : await walkEntries(skillPath);
    for (const f of targets) {
      try {
        if (!(await stat(f)).isFile()) continue;
      } catch {
        continue;
      }
      const rel = toPosix(relative(skillPath, f));
      findings.push(...(await scanSkillFile(f, rel)));
    }
  } else if (st.isFile()) {
    findings.push(...(await scanSkillFile(skillPath, basename(skillPath))));
  }

  const verdict = determineSkillVerdict(findings);
  return {
    skillName,
    source,
    trustLevel,
    verdict,
    findings,
    scannedAt: new Date().toISOString(),
    summary: buildScanSummary(skillName, verdict, findings),
  };
}

/** Evaluates Hermes's trust-aware install policy on a scan result (never forced). */
export function evaluateSkillInstallPolicy(result: SkillScanResult): SkillScanPolicyEvaluation {
  const row = INSTALL_POLICY[result.trustLevel] ?? INSTALL_POLICY.community;
  const decision = row[VERDICT_INDEX[result.verdict]] ?? 'block';
  const count = result.findings.length;

  if (decision === 'allow') {
    return {
      allowed: true,
      decision: 'allow',
      reason: `Allowed (${result.trustLevel} source, ${result.verdict} verdict)`,
    };
  }
  if (decision === 'ask') {
    return {
      allowed: null,
      decision: 'ask',
      reason: `Requires confirmation (${result.trustLevel} source + ${result.verdict} verdict, ${count} findings)`,
    };
  }
  return {
    allowed: false,
    decision: 'block',
    reason: `Blocked (${result.trustLevel} source + ${result.verdict} verdict, ${count} findings).`,
  };
}

/** Compact multi-line scan report matching Hermes's `format_scan_report`. */
export function formatSkillScanReport(result: SkillScanResult): string {
  const lines = [
    `Scan: ${result.skillName} (${result.source}/${result.trustLevel})  Verdict: ${result.verdict.toUpperCase()}`,
  ];
  if (result.findings.length > 0) {
    const sorted = [...result.findings].sort(
      (a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity],
    );
    for (const f of sorted) {
      const loc = `${f.file}:${f.line}`;
      lines.push(
        `  ${f.severity.toUpperCase().padEnd(8)} ${f.category.padEnd(14)} ${loc.padEnd(30)} "${f.match.slice(0, 60)}"`,
      );
    }
    lines.push('');
  }
  const { allowed, reason } = evaluateSkillInstallPolicy(result);
  const status = allowed === true ? 'ALLOWED' : allowed === null ? 'NEEDS CONFIRMATION' : 'BLOCKED';
  lines.push(`Decision: ${status} — ${reason}`);
  return lines.join('\n');
}

async function findingKeys(skillDir: string, findings: readonly SkillScanFinding[]): Promise<string[]> {
  const lineCache = new Map<string, string[]>();
  const keys: string[] = [];
  for (const f of findings) {
    let sourceText = f.match;
    if (f.line > 0) {
      let cached = lineCache.get(f.file);
      if (cached === undefined) {
        try {
          const text = await readFile(join(skillDir, f.file), 'utf8');
          cached = text.replace(/\r\n?/g, '\n').split('\n');
        } catch {
          cached = [];
        }
        lineCache.set(f.file, cached);
      }
      if (f.line <= cached.length) {
        sourceText = (cached[f.line - 1] as string).trim();
      }
    }
    const lineHash = createHash('sha256').update(sourceText, 'utf8').digest('hex');
    keys.push(`${f.file}\0${f.patternId}\0${f.severity}\0${lineHash}`);
  }
  return keys;
}

/** Captures a multiset baseline of pre-write finding keys for background-review edit diffing. */
export async function captureSkillScanBaseline(
  skillDir: string,
  targetFiles: readonly string[],
): Promise<Map<string, number>> {
  const result = await scanSkillDirectory(skillDir, { source: 'agent-created', files: targetFiles });
  const keys = await findingKeys(skillDir, result.findings);
  const counts = new Map<string, number>();
  for (const k of keys) counts.set(k, (counts.get(k) ?? 0) + 1);
  return counts;
}

/** Filters `afterResult` down to findings not present in `baseline` (newly introduced or escalated). */
export async function filterIntroducedFindings(
  skillDir: string,
  afterResult: SkillScanResult,
  baseline: ReadonlyMap<string, number>,
): Promise<SkillScanResult> {
  const remaining = new Map(baseline);
  const keys = await findingKeys(skillDir, afterResult.findings);
  const introduced: SkillScanFinding[] = [];
  for (let i = 0; i < afterResult.findings.length; i += 1) {
    const key = keys[i] as string;
    const prev = remaining.get(key) ?? 0;
    if (prev > 0) {
      remaining.set(key, prev - 1);
    } else {
      introduced.push(afterResult.findings[i] as SkillScanFinding);
    }
  }
  const verdict = determineSkillVerdict(introduced);
  return {
    ...afterResult,
    findings: introduced,
    verdict,
    summary: buildScanSummary(afterResult.skillName, verdict, introduced),
  };
}
