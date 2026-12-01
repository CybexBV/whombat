import { describe, expect, it } from 'vitest';
import {
  ACT_NOW_NOTE,
  CONTINUE_NOTE,
  EMPTY_AFTER_TOOLS_NOTE,
  EMPTY_REPLY_NOTE,
  runtimeNote,
  wrapUpNote,
} from '../loop/answers.js';
import type { ModelMessage } from '../model/types.js';
import {
  ANCHOR_INDEX_HEADING,
  buildSummaryExtras,
  CONTEXT_RECOVERY_HEADING,
  collectLoadedSkills,
  collectUserWords,
  PRUNED_SKILLS_HEADING,
  parseSkillReloadMarkers,
  RUNTIME_NOTE_PREFIX,
  stripSummaryExtras,
  USER_MESSAGES_HEADING,
} from './extras.js';
import { buildFallbackSummary } from './fallback.js';
import {
  formatCompactionSummaryMessage,
  HISTORICAL_TASK_HEADING,
  redactUrlCredentials,
  serializeMessagesForSummary,
} from './prompt.js';
import { sampleSummaryRecords } from './sample.js';
import { estimateRequestTokens } from './tokens.js';
import { fitToolOutput } from './trim.js';

function filler(label: string, chars: number): string {
  return `${label} ${'lorem ipsum dolor sit amet '.repeat(Math.ceil(chars / 27))}`.slice(0, chars);
}

describe('even sampling of an oversized transcript', () => {
  it('keeps runs from the start, the middle and the end within the bound', () => {
    const records = Array.from({ length: 120 }, (_, i) => `REC-${i} ${filler('x', 990)}`);
    const out = sampleSummaryRecords(records, 24_000);

    expect(out.length).toBeLessThanOrEqual(24_000);
    expect(out).toContain('REC-0 ');
    expect(out).toContain('REC-119 ');
    // A head-and-tail cut would show nothing from the middle third.
    const middle = Array.from({ length: 40 }, (_, i) => `REC-${40 + i} `).filter((tag) => out.includes(tag));
    expect(middle.length).toBeGreaterThan(0);
    expect(out).toContain('left out here');
  });

  it('returns everything untouched when it fits, and bounds one huge record', () => {
    expect(sampleSummaryRecords(['a', 'b'], 100)).toBe('a\n\nb');
    const huge = sampleSummaryRecords([filler('only', 50_000)], 5_000);
    expect(huge.length).toBeLessThanOrEqual(5_000);
    expect(huge.startsWith('only')).toBe(true);
  });

  it('samples the serialized conversation instead of dropping its middle', () => {
    const messages: ModelMessage[] = [];
    for (let i = 0; i < 60; i += 1) {
      messages.push({ role: 'user', content: `QUESTION-${i} ${filler('q', 2_000)}` });
      messages.push({ role: 'assistant', content: `ANSWER-${i} ${filler('a', 2_000)}` });
    }
    const text = serializeMessagesForSummary(messages, { maxTotalChars: 40_000 });
    expect(text.length).toBeLessThanOrEqual(40_000);
    expect(text).toContain('QUESTION-0 ');
    expect(text).toContain('ANSWER-59 ');
    const fromMiddle = Array.from({ length: 20 }, (_, i) => `QUESTION-${20 + i} `).some((t) =>
      text.includes(t),
    );
    expect(fromMiddle).toBe(true);
  });
});

describe('summary sections built without the model', () => {
  const summarized: ModelMessage[] = [
    {
      role: 'user',
      content: [
        { type: 'text', text: '<turn-context>\nclock: 09:00\n</turn-context>' },
        { type: 'text', text: 'Please never restart the backup service on weekdays.' },
      ],
    },
    {
      role: 'assistant',
      content: 'Loading the deploy skill.',
      toolCalls: [{ id: 'sv1', name: 'skill_view', input: { name: 'deploy-notes' } }],
    },
    { role: 'tool', toolCallId: 'sv1', content: '{"success":true,"name":"deploy-notes"}' },
    {
      role: 'assistant',
      content: null,
      toolCalls: [{ id: 'sv2', name: 'skill_view', input: { name: 'missing-skill' } }],
    },
    { role: 'tool', toolCallId: 'sv2', content: '{"success":false}', isError: true },
    {
      role: 'assistant',
      content: null,
      toolCalls: [{ id: 'r1', name: 'Read', input: { file_path: 'apps/server/src/main.ts' } }],
    },
    {
      role: 'tool',
      toolCallId: 'r1',
      content:
        'TypeError: cannot read properties of undefined\nsee https://example.com/docs/errors/42 and commit 9f3c2a1b7e',
    },
    { role: 'user', content: '[Your active task list was preserved across context compression]\n- [ ] x' },
    { role: 'user', content: 'Also check session 123e4567-e89b-12d3-a456-426614174000 next.' },
  ];

  it('quotes the person word for word, newest first, without engine-written rows', () => {
    const extras = buildSummaryExtras({ summarized });
    expect(extras).toContain(USER_MESSAGES_HEADING);
    const section = extras.slice(extras.indexOf(USER_MESSAGES_HEADING));
    expect(section).toContain('> Please never restart the backup service on weekdays.');
    expect(section).not.toContain('turn-context');
    expect(section).not.toContain('active task list');
    expect(section.indexOf('123e4567')).toBeLessThan(section.indexOf('backup service'));
  });

  it('indexes exact ids, paths, errors and links', () => {
    const extras = buildSummaryExtras({ summarized });
    const index = extras.slice(extras.indexOf(ANCHOR_INDEX_HEADING));
    expect(index).toContain('apps/server/src/main.ts');
    expect(index).toContain('9f3c2a1b7e');
    expect(index).toContain('https://example.com/docs/errors/42');
    expect(index).toContain('123e4567-e89b-12d3-a456-426614174000');
    expect(index).toContain('TypeError');
  });

  it('marks skills loaded in the summarised part, but not failed loads or ones loaded again later', () => {
    expect(collectLoadedSkills(summarized)).toEqual(['deploy-notes']);
    const extras = buildSummaryExtras({ summarized });
    expect(extras).toContain(PRUNED_SKILLS_HEADING);
    expect(parseSkillReloadMarkers(extras)).toEqual(['deploy-notes']);

    const reloadedLater = buildSummaryExtras({ summarized, kept: summarized.slice(1, 3) });
    expect(reloadedLater).not.toContain(PRUNED_SKILLS_HEADING);
  });

  it('points to session_search only when the turn has it and the session is known', () => {
    expect(buildSummaryExtras({ summarized, sessionId: 'digger:abc' })).not.toContain(
      CONTEXT_RECOVERY_HEADING,
    );
    expect(buildSummaryExtras({ summarized, sessionSearchAvailable: true })).not.toContain(
      CONTEXT_RECOVERY_HEADING,
    );
    const withSearch = buildSummaryExtras({
      summarized,
      sessionSearchAvailable: true,
      sessionId: 'digger:abc',
    });
    expect(withSearch).toContain(CONTEXT_RECOVERY_HEADING);
    expect(withSearch).toContain("session_search(query='<keywords>', session_id='digger:abc'");
  });

  it('keeps the quotes within budget and shrinks the budget on small windows', () => {
    const many: ModelMessage[] = Array.from({ length: 40 }, (_, i) => ({
      role: 'user' as const,
      content: `MSG-${i} ${filler('w', 3_000)}`,
    }));
    const full = buildSummaryExtras({ summarized: many, contextWindow: 1_000_000 });
    const quoted = full.slice(full.indexOf(USER_MESSAGES_HEADING));
    expect(quoted.length).toBeLessThan(26_000);
    expect(quoted).toContain('MSG-39 ');
    expect(quoted).not.toContain('MSG-0 ');

    const small = buildSummaryExtras({ summarized: many, contextWindow: 4_000 });
    expect(small.length).toBeLessThan(1_000);
  });

  it('carries the previous summary’s sections into the next one and strips them for rebuilding', () => {
    const first = buildSummaryExtras({ summarized });
    const previousSummary = `## Goal\nKeep backups safe.${first}\n\n<read-files>\na.ts\n</read-files>`;
    const later: ModelMessage[] = [{ role: 'user', content: 'Now look at the mail server.' }];
    const second = buildSummaryExtras({ summarized: later, previousSummary });

    const quotes = second.slice(second.indexOf(USER_MESSAGES_HEADING));
    expect(quotes.indexOf('mail server')).toBeLessThan(quotes.indexOf('backup service'));
    expect(parseSkillReloadMarkers(second)).toEqual(['deploy-notes']);
    expect(second).toContain('apps/server/src/main.ts');

    const stripped = stripSummaryExtras(previousSummary);
    expect(stripped).toContain('## Goal');
    expect(stripped).toContain('<read-files>');
    for (const heading of [USER_MESSAGES_HEADING, ANCHOR_INDEX_HEADING, PRUNED_SKILLS_HEADING]) {
      expect(stripped).not.toContain(heading);
    }
  });

  it('leaves a todo note that follows the sections in place', () => {
    const extras = buildSummaryExtras({ summarized, sessionSearchAvailable: true, sessionId: 'digger:abc' });
    const body = `## Goal\nX.${extras}\n\n[Your active task list was preserved across context compression]\n- [ ] keep`;
    const stripped = stripSummaryExtras(body);
    expect(stripped).toContain('[Your active task list was preserved');
    expect(stripped).not.toContain(CONTEXT_RECOVERY_HEADING);
  });
});

describe('summary written without the model', () => {
  it('keeps the last request, the start and end of the part, errors and the previous summary', () => {
    const messages: ModelMessage[] = [{ role: 'user', content: 'Set up the nightly backup for the NAS.' }];
    for (let i = 0; i < 20; i += 1) {
      messages.push({
        role: 'assistant',
        content: `Step ${i}`,
        toolCalls: [{ id: `c${i}`, name: 'terminal', input: { command: `step ${i}` } }],
      });
      messages.push({
        role: 'tool',
        toolCallId: `c${i}`,
        content: i === 19 ? 'Error: disk full' : `ok ${i}`,
      });
    }
    messages.push({ role: 'user', content: 'Why did it stop?' });

    const body = buildFallbackSummary({
      messages,
      previousSummary: `## Goal\nEarlier goal.\n\n${USER_MESSAGES_HEADING}\n> old words`,
      reason: 'overloaded',
    });
    expect(body).toContain(HISTORICAL_TASK_HEADING);
    expect(body).toContain('Why did it stop?');
    expect(body).toContain('Set up the nightly backup');
    expect(body).toContain('Error: disk full');
    expect(body).toContain('Earlier goal.');
    expect(body).not.toContain(USER_MESSAGES_HEADING);
    expect(body).toContain('overloaded');
    expect(body).toContain('left out');
    expect(body.length).toBeLessThan(12_000);
  });
});

describe('the engine’s own notes to the model', () => {
  const notes = [
    ACT_NOW_NOTE,
    CONTINUE_NOTE,
    EMPTY_REPLY_NOTE,
    EMPTY_AFTER_TOOLS_NOTE,
    wrapUpNote('step_limit'),
    wrapUpNote('stuck'),
  ];

  it('start the way compaction recognises', () => {
    expect(runtimeNote('x').startsWith(RUNTIME_NOTE_PREFIX)).toBe(true);
    for (const note of notes) expect(note.startsWith(RUNTIME_NOTE_PREFIX)).toBe(true);
  });

  it('are never quoted as the person’s words or named as their last request', () => {
    const messages: ModelMessage[] = [{ role: 'user', content: 'Clean up the old snapshots.' }];
    for (const note of notes) {
      messages.push({ role: 'assistant', content: 'Let me look.' });
      messages.push({ role: 'user', content: note });
    }

    expect(collectUserWords(messages)).toEqual(['Clean up the old snapshots.']);
    const quotes = buildSummaryExtras({ summarized: messages });
    expect(quotes).toContain('> Clean up the old snapshots.');
    expect(quotes).not.toContain(RUNTIME_NOTE_PREFIX);

    const fallback = buildFallbackSummary({ messages });
    const task = fallback.slice(0, fallback.indexOf('## Goal'));
    expect(task).toContain('Clean up the old snapshots.');
    expect(task).not.toContain(RUNTIME_NOTE_PREFIX);
    expect(fallback).not.toMatch(/USER: \[System note:/);
  });
});

describe('credentials in links kept by a summary', () => {
  it('takes out the part before the host and secret parameters, and keeps the rest of the link', () => {
    const cases: Array<[string, string]> = [
      [
        'https://alice:hunter2@git.example.com/org/repo.git',
        'https://[REDACTED]@git.example.com/org/repo.git',
      ],
      ['https://ghp_abcdefghijklmnop@example.com/x', 'https://[REDACTED]@example.com/x'],
      ['postgres://app:s3cret@10.100.0.5:5432/db', 'postgres://[REDACTED]@10.100.0.5:5432/db'],
      [
        'https://dl.example.com/file.iso?token=abc123&name=file.iso',
        'https://dl.example.com/file.iso?token=[REDACTED]&name=file.iso',
      ],
      [
        'https://bucket.example.com/a.zip?X-Amz-Credential=AKIA1&X-Amz-Signature=deadbeef&part=2',
        'https://bucket.example.com/a.zip?X-Amz-Credential=[REDACTED]&X-Amz-Signature=[REDACTED]&part=2',
      ],
      [
        'https://app.example.com/cb#access_token=eyJh.eyJz.sig&state=7',
        'https://app.example.com/cb#access_token=[REDACTED]&state=7',
      ],
      [
        'https://example.com/login?code=4/0Ab&sig=x%2By%3D',
        'https://example.com/login?code=[REDACTED]&sig=[REDACTED]',
      ],
      [
        'https://api.example.com/v1?api_key=k1&apikey=k2&key=k3&client_secret=k4&password=k5&page=3',
        'https://api.example.com/v1?api_key=[REDACTED]&apikey=[REDACTED]&key=[REDACTED]&client_secret=[REDACTED]&password=[REDACTED]&page=3',
      ],
      [
        'https://example.com/docs/errors/42?lang=en#setup',
        'https://example.com/docs/errors/42?lang=en#setup',
      ],
    ];
    for (const [input, expected] of cases) {
      expect(redactUrlCredentials(input)).toBe(expected);
      // Running it twice changes nothing more.
      expect(redactUrlCredentials(expected)).toBe(expected);
    }
    expect(redactUrlCredentials('Get it at (https://dl.example.com/f?token=abc).')).toBe(
      'Get it at (https://dl.example.com/f?token=[REDACTED]).',
    );
  });

  it('leaves no credential in the index, the quotes, the summariser’s input or the summary written without the model', () => {
    const messages: ModelMessage[] = [
      { role: 'user', content: 'Clone https://alice:hunter2@git.example.com/org/repo.git please.' },
      {
        role: 'assistant',
        content: null,
        toolCalls: [
          { id: 'f1', name: 'web_fetch', input: { url: 'https://dl.example.com/f.iso?token=tok-111' } },
        ],
      },
      {
        role: 'tool',
        toolCallId: 'f1',
        content: 'Error: download failed at https://dl.example.com/f.iso?token=tok-222&X-Amz-Signature=abcd',
      },
    ];
    const secrets = ['hunter2', 'tok-111', 'tok-222', 'abcd'];
    const extras = buildSummaryExtras({ summarized: messages });
    const fallback = buildFallbackSummary({ messages });
    const transcript = serializeMessagesForSummary(messages);
    for (const text of [extras, fallback, transcript]) {
      for (const secret of secrets) expect(text).not.toContain(secret);
    }
    // The link itself is still there to use.
    expect(extras).toContain('https://dl.example.com/f.iso?token=[REDACTED]');
    expect(extras).toContain('git.example.com/org/repo.git');
  });
});

describe('cutting tool output to fit', () => {
  it('cuts older outputs first and the newest round only when needed, keeping tool pairs', () => {
    const messages: ModelMessage[] = [
      { role: 'user', content: 'Read both logs.' },
      { role: 'assistant', content: null, toolCalls: [{ id: 'a', name: 'Read', input: { path: 'a.log' } }] },
      { role: 'tool', toolCallId: 'a', content: `OLD-START ${filler('a', 60_000)} OLD-END` },
      { role: 'assistant', content: null, toolCalls: [{ id: 'b', name: 'Read', input: { path: 'b.log' } }] },
      { role: 'tool', toolCallId: 'b', content: `NEW-START ${filler('b', 30_000)} NEW-END` },
    ];
    const before = estimateRequestTokens({ messages }).totalTokens;

    const older = fitToolOutput({ messages, targetTokens: before - 5_000 });
    expect(older.trimmed).toBe(1);
    expect(older.messages[4]).toBe(messages[4]);
    expect(String(older.messages[2]?.content)).toContain('OLD-START');
    expect(String(older.messages[2]?.content)).toContain('OLD-END');
    expect(String(older.messages[2]?.content)).toContain('cut to fit');

    const both = fitToolOutput({ messages, targetTokens: 3_000 });
    expect(both.trimmed).toBe(2);
    expect(both.totalTokens).toBeLessThanOrEqual(3_000);
    expect(both.messages.map((m) => m.role)).toEqual(messages.map((m) => m.role));
    expect(both.messages[4]?.role === 'tool' ? both.messages[4].toolCallId : '').toBe('b');
  });

  it('leaves a request that already fits alone', () => {
    const messages: ModelMessage[] = [
      formatCompactionSummaryMessage('## Goal\nX'),
      { role: 'user', content: 'hi' },
    ];
    const result = fitToolOutput({ messages, targetTokens: 10_000 });
    expect(result.trimmed).toBe(0);
    expect(result.messages).toEqual(messages);
  });
});
