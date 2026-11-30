/**
 * Blind A/B reading workflow: pairs Hermes and Digger answers per task, shuffles A/B with the key
 * written separately, generates a self-contained local HTML page for reading and marking, and
 * unblinds the saved marks afterwards.
 */
import { randomInt, randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import type { AgentEngine } from '@whombat/core/domain';
import {
  type BlindKey,
  type BlindKeyEntry,
  type BlindMark,
  BlindMarksFile,
  type BlindPacket,
  type BlindPair,
  type TaskRunRecord,
} from './schema.js';
import { WIN_RULE } from './win-rule.js';

export interface CreateBlindPacketOptions {
  /** Which repetitions to include: `'first'` pairs rep 1 only; `'all'` pairs every matched repetition. */
  pairing?: 'first' | 'all';
  /** Injectable random integer generator `[0, max)` for deterministic tests. */
  nextRandomInt?: (max: number) => number;
  /** Optional packet id override for deterministic tests. */
  packetId?: string;
  /** Optional timestamp override for deterministic tests. */
  createdAt?: string;
}

export interface BlindPacketBundle {
  packet: BlindPacket;
  key: BlindKey;
}

export interface UnblindedPairResult {
  pairId: string;
  taskId: string;
  repetition: number;
  heldBack: boolean;
  choice: BlindMark['choice'];
  winner: AgentEngine | 'tie' | 'both_bad';
  note: string | null;
}

export interface UnblindedSummary {
  packetId: string;
  totalPairs: number;
  markedPairs: number;
  unmarkedPairIds: string[];
  diggerWins: number;
  hermesWins: number;
  ties: number;
  bothBad: number;
  winOrTieShare: number;
  meetsPreferenceRule: boolean;
  pairs: UnblindedPairResult[];
}

function combinedAnswerText(record: TaskRunRecord): string {
  const promptSteps = record.steps.filter((s) => s.kind === 'prompt');
  if (promptSteps.length <= 1) {
    return (promptSteps[0]?.answerText ?? '').trim() || '(no reply posted)';
  }
  return promptSteps
    .map((s, idx) => `Turn ${idx + 1}: ${s.answerText.trim() || '(no reply posted)'}`)
    .join('\n\n');
}

function promptsOf(record: TaskRunRecord): string[] {
  return record.steps
    .filter((s) => s.kind === 'prompt' || s.kind === 'steer')
    .map((s) => (s.kind === 'steer' ? `[steer] ${s.promptText ?? ''}` : (s.promptText ?? '')))
    .filter(Boolean);
}

/**
 * Pairs Hermes and Digger runs for the same `(taskId, repetition)` and shuffles each pair into A/B.
 * Returns the reader-facing `packet` (containing zero engine identifiers) and the separate `key`.
 */
export function createBlindPacket(
  records: readonly TaskRunRecord[],
  options: CreateBlindPacketOptions = {},
): BlindPacketBundle {
  const pairing = options.pairing ?? 'all';
  const randInt = options.nextRandomInt ?? ((max: number) => randomInt(0, max));
  const packetId = options.packetId ?? `blind-${randomUUID().slice(0, 8)}`;
  const createdAt = options.createdAt ?? new Date().toISOString();

  // Group records by taskId -> repetition -> engine.
  const grouped = new Map<string, Map<number, Partial<Record<AgentEngine, TaskRunRecord>>>>();
  for (const r of records) {
    const byRep = grouped.get(r.taskId) ?? new Map();
    const pair = byRep.get(r.repetition) ?? {};
    pair[r.engine] = r;
    byRep.set(r.repetition, pair);
    grouped.set(r.taskId, byRep);
  }

  const rawPairs: { hermes: TaskRunRecord; digger: TaskRunRecord }[] = [];
  for (const taskId of [...grouped.keys()].sort((a, b) => a.localeCompare(b))) {
    const byRep = grouped.get(taskId);
    if (!byRep) continue;
    const reps = [...byRep.keys()].sort((a, b) => a - b);
    for (const rep of reps) {
      const slot = byRep.get(rep);
      if (slot?.hermes && slot?.digger) {
        rawPairs.push({ hermes: slot.hermes, digger: slot.digger });
        if (pairing === 'first') break;
      }
    }
  }

  // Fisher-Yates shuffle of pair presentation order so task patterns don't reveal order.
  for (let i = rawPairs.length - 1; i > 0; i--) {
    const j = randInt(i + 1);
    const tmp = rawPairs[i] as { hermes: TaskRunRecord; digger: TaskRunRecord };
    rawPairs[i] = rawPairs[j] as { hermes: TaskRunRecord; digger: TaskRunRecord };
    rawPairs[j] = tmp;
  }

  const pairs: BlindPair[] = [];
  const entries: BlindKeyEntry[] = [];

  for (let idx = 0; idx < rawPairs.length; idx++) {
    const item = rawPairs[idx] as { hermes: TaskRunRecord; digger: TaskRunRecord };
    const pairId = `pair-${String(idx + 1).padStart(3, '0')}`;
    const diggerIsA = randInt(2) === 1;
    const recA = diggerIsA ? item.digger : item.hermes;
    const recB = diggerIsA ? item.hermes : item.digger;

    pairs.push({
      pairId,
      taskId: item.hermes.taskId,
      taskTitle: item.hermes.taskTitle,
      taskCategory: item.hermes.taskCategory,
      heldBack: item.hermes.heldBack,
      repetition: item.hermes.repetition,
      prompts: promptsOf(item.hermes),
      answerA: combinedAnswerText(recA),
      answerB: combinedAnswerText(recB),
    });
    entries.push({
      pairId,
      taskId: item.hermes.taskId,
      repetition: item.hermes.repetition,
      heldBack: item.hermes.heldBack,
      engineA: recA.engine,
      engineB: recB.engine,
      runIdA: recA.runId,
      runIdB: recB.runId,
    });
  }

  return {
    packet: { schemaVersion: 1, createdAt, packetId, pairs },
    key: { schemaVersion: 1, createdAt, packetId, entries },
  };
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Generates a self-contained local HTML reading and marking page (zero external requests, zero engine hints).
 * The owner reads Answer A vs Answer B side by side, marks each pair and clicks "Save marks JSON".
 */
export function renderBlindReadingHtml(packet: BlindPacket): string {
  const safeDataJson = JSON.stringify(packet).replace(/</g, '\\u003c');
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Blind A/B reading · ${escapeHtml(packet.packetId)}</title>
  <style>
    :root {
      color-scheme: light dark;
      --bg: #f6f6f4;
      --card: #ffffff;
      --fg: #1d1d1f;
      --muted: #5c5c63;
      --border: #dcdce0;
      --accent: #2563eb;
      --accent-soft: #e8f0fe;
    }
    @media (prefers-color-scheme: dark) {
      :root {
        --bg: #141416;
        --card: #1e1e22;
        --fg: #f2f2f5;
        --muted: #a1a1aa;
        --border: #323238;
        --accent: #60a5fa;
        --accent-soft: #1e293b;
      }
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 24px;
      font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      background: var(--bg);
      color: var(--fg);
      line-height: 1.5;
    }
    .wrap { max-width: 1100px; margin: 0 auto; }
    header {
      display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between;
      gap: 12px; margin-bottom: 20px; padding-bottom: 14px; border-bottom: 1px solid var(--border);
    }
    h1 { margin: 0; font-size: 1.35rem; }
    .meta { color: var(--muted); font-size: 0.9rem; }
    .bar { display: flex; gap: 10px; align-items: center; }
    button {
      font: inherit; padding: 8px 14px; border-radius: 8px; border: 1px solid var(--border);
      background: var(--card); color: var(--fg); cursor: pointer;
    }
    button.primary { background: var(--accent); border-color: var(--accent); color: #fff; font-weight: 600; }
    .pair {
      background: var(--card); border: 1px solid var(--border); border-radius: 12px;
      padding: 18px; margin-bottom: 18px;
    }
    .pair-head { display: flex; justify-content: space-between; gap: 8px; margin-bottom: 8px; }
    .pair-title { font-weight: 600; }
    .prompt {
      background: var(--bg); border-radius: 8px; padding: 10px 12px; margin: 8px 0 14px;
      font-size: 0.95rem; white-space: pre-wrap;
    }
    .cols { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; }
    @media (max-width: 760px) { .cols { grid-template-columns: 1fr; } }
    .answer {
      border: 1px solid var(--border); border-radius: 10px; padding: 12px;
      display: flex; flex-direction: column; gap: 6px;
    }
    .answer h3 { margin: 0; font-size: 0.95rem; color: var(--muted); }
    .answer pre {
      margin: 0; white-space: pre-wrap; word-break: break-word; font-family: inherit; font-size: 0.95rem;
    }
    .choices { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 14px; align-items: center; }
    .choice-btn.selected { background: var(--accent-soft); border-color: var(--accent); font-weight: 600; }
    .note {
      flex: 1 1 240px; padding: 7px 10px; border-radius: 8px; border: 1px solid var(--border);
      background: var(--bg); color: var(--fg); font: inherit; font-size: 0.9rem;
    }
  </style>
</head>
<body>
  <div class="wrap">
    <header>
      <div>
        <h1>Blind A/B reading</h1>
        <div class="meta">Packet ${escapeHtml(packet.packetId)} · <span id="progress">0 / ${packet.pairs.length} marked</span></div>
      </div>
      <div class="bar">
        <button id="exportBtn" class="primary" type="button">Save marks JSON</button>
      </div>
    </header>
    <main id="pairs"></main>
  </div>
  <script>
    const PACKET = ${safeDataJson};
    const STORAGE_KEY = 'yardstick-blind-marks-' + PACKET.packetId;
    const saved = (() => {
      try { return JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}'); } catch { return {}; }
    })();
    const marks = saved && typeof saved === 'object' ? saved : {};

    function persist() {
      try { localStorage.setItem(STORAGE_KEY, JSON.stringify(marks)); } catch {}
      const count = PACKET.pairs.filter((p) => marks[p.pairId]?.choice).length;
      document.getElementById('progress').textContent = count + ' / ' + PACKET.pairs.length + ' marked';
    }

    function render() {
      const root = document.getElementById('pairs');
      root.innerHTML = '';
      for (const pair of PACKET.pairs) {
        const cur = marks[pair.pairId] || { choice: null, note: '' };
        const section = document.createElement('section');
        section.className = 'pair';

        const head = document.createElement('div');
        head.className = 'pair-head';
        head.innerHTML = '<div class="pair-title">' + pair.pairId + ' · ' + pair.taskTitle + '</div>'
          + '<div class="meta">' + pair.taskCategory + ' · rep ' + pair.repetition + '</div>';
        section.appendChild(head);

        const prompt = document.createElement('div');
        prompt.className = 'prompt';
        prompt.textContent = pair.prompts.join('\\n\\n');
        section.appendChild(prompt);

        const cols = document.createElement('div');
        cols.className = 'cols';
        for (const [label, body] of [['Answer A', pair.answerA], ['Answer B', pair.answerB]]) {
          const box = document.createElement('div');
          box.className = 'answer';
          const h3 = document.createElement('h3');
          h3.textContent = label;
          const pre = document.createElement('pre');
          pre.textContent = body;
          box.append(h3, pre);
          cols.appendChild(box);
        }
        section.appendChild(cols);

        const bar = document.createElement('div');
        bar.className = 'choices';
        const options = [
          ['A', 'A is better'],
          ['B', 'B is better'],
          ['tie', 'Tie'],
          ['both_bad', 'Both bad'],
        ];
        for (const [val, text] of options) {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'choice-btn' + (cur.choice === val ? ' selected' : '');
          btn.textContent = text;
          btn.addEventListener('click', () => {
            marks[pair.pairId] = { choice: val, note: (marks[pair.pairId]?.note || '') };
            for (const sib of bar.querySelectorAll('.choice-btn')) sib.classList.remove('selected');
            btn.classList.add('selected');
            persist();
          });
          bar.appendChild(btn);
        }
        const note = document.createElement('input');
        note.type = 'text';
        note.className = 'note';
        note.placeholder = 'Optional short note';
        note.value = cur.note || '';
        note.addEventListener('input', () => {
          marks[pair.pairId] = { choice: marks[pair.pairId]?.choice || null, note: note.value };
          persist();
        });
        bar.appendChild(note);
        section.appendChild(bar);
        root.appendChild(section);
      }
      persist();
    }

    document.getElementById('exportBtn').addEventListener('click', () => {
      const list = PACKET.pairs
        .filter((p) => marks[p.pairId]?.choice)
        .map((p) => ({
          pairId: p.pairId,
          choice: marks[p.pairId].choice,
          ...(marks[p.pairId].note?.trim() ? { note: marks[p.pairId].note.trim() } : {}),
        }));
      const payload = {
        schemaVersion: 1,
        packetId: PACKET.packetId,
        markedAt: new Date().toISOString(),
        marks: list,
      };
      const blob = new Blob([JSON.stringify(payload, null, 2) + '\\n'], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'blind-marks-' + PACKET.packetId + '.json';
      a.click();
      URL.revokeObjectURL(url);
    });

    render();
  </script>
</body>
</html>
`;
}

export interface WriteBlindReadingOptions extends CreateBlindPacketOptions {
  /** Directory for the reader-facing files (`blind-reading.html`, `blind-pairs.json`, `blind-marks.template.json`). */
  readerDir: string;
  /** Separate path where `blind-key.json` is stored so the reader does not accidentally see it. */
  keyFile: string;
}

export interface WriteBlindReadingResult {
  packetPath: string;
  htmlPath: string;
  marksTemplatePath: string;
  keyPath: string;
  bundle: BlindPacketBundle;
}

/** Creates and writes the reader files and separate key file for blind A/B evaluation. */
export async function writeBlindReadingFiles(
  records: readonly TaskRunRecord[],
  options: WriteBlindReadingOptions,
): Promise<WriteBlindReadingResult> {
  const bundle = createBlindPacket(records, options);
  const readerDir = resolve(options.readerDir);
  const keyPath = resolve(options.keyFile);
  await mkdir(readerDir, { recursive: true });
  await mkdir(dirname(keyPath), { recursive: true });

  const packetPath = join(readerDir, 'blind-pairs.json');
  const htmlPath = join(readerDir, 'blind-reading.html');
  const marksTemplatePath = join(readerDir, 'blind-marks.template.json');

  const templateMarks = {
    schemaVersion: 1,
    packetId: bundle.packet.packetId,
    marks: bundle.packet.pairs.map((p) => ({
      pairId: p.pairId,
      choice: 'tie' as const,
      note: '',
    })),
  };

  await writeFile(packetPath, `${JSON.stringify(bundle.packet, null, 2)}\n`, 'utf8');
  await writeFile(htmlPath, renderBlindReadingHtml(bundle.packet), 'utf8');
  await writeFile(marksTemplatePath, `${JSON.stringify(templateMarks, null, 2)}\n`, 'utf8');
  await writeFile(keyPath, `${JSON.stringify(bundle.key, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });

  return { packetPath, htmlPath, marksTemplatePath, keyPath, bundle };
}

/** Unblinds a completed marks file using the separate key file and computes preference totals. */
export function unblindMarks(key: BlindKey, rawMarks: unknown): UnblindedSummary {
  const marksFile = BlindMarksFile.parse(rawMarks);
  if (marksFile.packetId !== key.packetId) {
    throw new Error(`Marks packetId "${marksFile.packetId}" does not match key packetId "${key.packetId}".`);
  }

  const keyByPair = new Map(key.entries.map((e) => [e.pairId, e]));
  const seen = new Set<string>();
  const pairs: UnblindedPairResult[] = [];
  let diggerWins = 0;
  let hermesWins = 0;
  let ties = 0;
  let bothBad = 0;

  for (const mark of marksFile.marks) {
    const entry = keyByPair.get(mark.pairId);
    if (!entry) {
      throw new Error(`Marks file references unknown pairId "${mark.pairId}".`);
    }
    if (seen.has(mark.pairId)) {
      throw new Error(`Marks file contains duplicate mark for "${mark.pairId}".`);
    }
    seen.add(mark.pairId);

    let winner: AgentEngine | 'tie' | 'both_bad';
    if (mark.choice === 'A') {
      winner = entry.engineA;
    } else if (mark.choice === 'B') {
      winner = entry.engineB;
    } else {
      winner = mark.choice;
    }

    if (winner === 'digger') diggerWins++;
    else if (winner === 'hermes') hermesWins++;
    else if (winner === 'tie') ties++;
    else bothBad++;

    pairs.push({
      pairId: entry.pairId,
      taskId: entry.taskId,
      repetition: entry.repetition,
      heldBack: entry.heldBack,
      choice: mark.choice,
      winner,
      note: mark.note?.trim() || null,
    });
  }

  const unmarkedPairIds = key.entries.filter((e) => !seen.has(e.pairId)).map((e) => e.pairId);
  const markedPairs = pairs.length;
  const winOrTieShare = markedPairs > 0 ? (diggerWins + ties) / markedPairs : 0;
  const meetsPreferenceRule =
    markedPairs > 0 &&
    unmarkedPairIds.length === 0 &&
    winOrTieShare + 1e-9 >= WIN_RULE.blindWinOrTieMinShare &&
    diggerWins >= hermesWins;

  return {
    packetId: key.packetId,
    totalPairs: key.entries.length,
    markedPairs,
    unmarkedPairIds,
    diggerWins,
    hermesWins,
    ties,
    bothBad,
    winOrTieShare,
    meetsPreferenceRule,
    pairs,
  };
}

/** Convenience helper to read key + marks files from disk and unblind them. */
export async function unblindFiles(keyPath: string, marksPath: string): Promise<UnblindedSummary> {
  const key = JSON.parse(await readFile(resolve(keyPath), 'utf8')) as BlindKey;
  const marks = JSON.parse(await readFile(resolve(marksPath), 'utf8')) as unknown;
  return unblindMarks(key, marks);
}

/** Renders an unblinded preference summary as concise Markdown. */
export function formatUnblindedMarkdown(summary: UnblindedSummary): string {
  const lines: string[] = [];
  lines.push(`# Blind reading results (${summary.packetId})`);
  lines.push('');
  lines.push(
    `- Marked: ${summary.markedPairs}/${summary.totalPairs} pairs` +
      (summary.unmarkedPairIds.length ? ` (${summary.unmarkedPairIds.length} unmarked)` : ''),
  );
  lines.push(`- Digger wins: ${summary.diggerWins}`);
  lines.push(`- Hermes wins: ${summary.hermesWins}`);
  lines.push(`- Ties: ${summary.ties}`);
  lines.push(`- Both bad: ${summary.bothBad}`);
  lines.push(
    `- Digger win-or-tie share: ${(summary.winOrTieShare * 100).toFixed(1)}% (requires ≥ ${(WIN_RULE.blindWinOrTieMinShare * 100).toFixed(0)}% and wins ≥ losses)`,
  );
  lines.push(`- Preference rule: **${summary.meetsPreferenceRule ? 'PASS' : 'FAIL / INCOMPLETE'}**`);
  lines.push('');
  lines.push('| Pair | Task | Rep | Winner | Note |');
  lines.push('| --- | --- | ---: | --- | --- |');
  for (const p of summary.pairs) {
    lines.push(`| ${p.pairId} | ${p.taskId} | ${p.repetition} | ${p.winner} | ${p.note ?? ''} |`);
  }
  lines.push('');
  return lines.join('\n');
}
