import { describe, expect, it } from 'vitest';
import {
  ACT_NOW_NOTE,
  CONTINUE_NOTE,
  EMPTY_AFTER_TOOLS_NOTE,
  EMPTY_REPLY_NOTE,
  runtimeNote,
  wrapUpNote,
} from '../loop/answers.js';
import { FakeModelTransport, fakeTextReply } from '../model/fake.js';
import type { ModelMessage } from '../model/types.js';
import { TODO_INJECTION_HEADER } from '../tools/todo.js';
import { compactHistory } from './compact.js';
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
  stripTaskListNote,
  USER_MESSAGES_HEADING,
} from './extras.js';
import { buildFallbackSummary } from './fallback.js';
import {
  formatCompactionSummaryMessage,
  HISTORICAL_TASK_HEADING,
  redactSecretFields,
  redactSummarySecrets,
  redactUrlCredentials,
  serializeMessagesForSummary,
} from './prompt.js';
import { sampleSummaryRecords } from './sample.js';
import { estimateRequestTokens } from './tokens.js';
import { fitToolOutput } from './trim.js';

/** A key of a known shape, put together at run time so the source holds no token-shaped text for secret scanners. */
const shaped = (prefix: string, rest: string): string => prefix + rest;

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

describe('secrets through the whole compaction', () => {
  // Made-up values only. Each one must be gone from everything a summary keeps or the summariser reads.
  const S = {
    longLogin: Array.from({ length: 40 }, (_, i) => `lg${i}q`).join(''),
    loginPassword: 'Pw7madeUpLoginPass',
    amzCredential: 'AKIAMADEUPEXAMPLE7',
    amzSignature: '5e1fa2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d5e6f708192a3b4c5d6e7f',
    dbUuid: '6f1e2d3c-4b5a-4978-8a6b-5c4d3e2f1a0b',
    redisPassword: 'RedisMadeUp99',
    bearerUuid: '7d1c2b3a-9f8e-4d7c-8b6a-5f4e3d2c1b0a',
    bearerHex: 'e4c3b2a1d0f9',
    basicCredentials: 'bWFkZTp1cDEyMw==',
    githubHeader: 'madeUpHeaderToken42',
    slackSecret: 'MadeUpSlackSecret123',
    discordToken: 'MadeUp-Discord_Token-0a1b2c3d4e5f',
    resetToken: '9f8e7d6c5b4a39281706f5e4d3c2b1a0',
    verifyToken: '5f3-0a1b2c3d4e5f6a7b8c9d',
    inviteToken: '9a8b7c6d5e4f3a2b1c0d',
    magicToken: 'Mg5aB4cD3eF2gH1iJ0kL',
    nasPassword: 'NasMadeUp42',
    quotedPassword: 'correct horse made up',
    jsonApiKey: 'k-made-up-key-123',
    envToken: 'made_up_env_token_value',
    dutchPassword: 'WachtMadeUp77',
    secretWord: 'SecretMadeUp55',
    // A structured argument longer than the summariser's 400-character cut, and secret-named fields deeper down.
    longArgPassword: `LongPw${'q7Zr'.repeat(120)}`,
    clientSecret: 'NestedMadeUp31',
    cookieSession: 'CookieMadeUp64',
    csrfCookie: 'CsrfMadeUp19',
    refreshToken: 'RefreshMadeUp52',
    // Generic webhooks, a route after `#`, session parameters and short codes after reset or invite parts.
    webhookHex: 'a1b2c3d4e5f60718293a4b5c6d7e8f90',
    hookCode: 'Hk7mQ2zP',
    fragmentToken: 'FragMadeUp42xyz',
    sessionParam: 'SessMadeUp77',
    sidParam: 'SidMadeUp88',
    inviteLetters: 'QwErTyUi',
    verifyDigits: '482913',
    confirmLower: 'qzxwvbnm',
    // Keys and tokens known by their shape, wherever they stand.
    githubPat: shaped('github_pat_', '11MADEUP0abcdefghijklmnopqrstuv'),
    githubOauth: shaped('gho_', 'MadeUpOauthToken7Q3w9E5r2T8y'),
    githubServer: shaped('ghs_', 'MadeUpServerToken5U7i9O1p3'),
    awsKeyId: shaped('AKIA', 'MADEUPKEYID7XYZ0'),
    googleKey: shaped('AIza', 'MadeUpGoogleKey_Lm4Np6Qr8St0'),
    slackBot: shaped('xoxb-', '975318642024-MadeUpSlackBot'),
    openAiKey: shaped('sk-', 'MadeUpOpenAiKey2468ace0Kq'),
    pemBody: 'MIIEvMadeUpPemBody0123456789',
  };
  const longPath = Array.from({ length: 30 }, (_, i) => `folder${i}`).join('/');
  const presigned = `https://bucket.example.com/${longPath}/disk.iso?X-Amz-Credential=${S.amzCredential}&X-Amz-Date=20261130T000000Z&X-Amz-Signature=${S.amzSignature}`;
  const longLoginUrl = `https://${S.longLogin}:${S.loginPassword}@git.example.com/org/repo.git`;

  /** One short line per shape, so no place that keeps them can pass the test by cutting them off instead. */
  const shapes = [
    `hook https://example.com/webhooks/${S.webhookHex}`,
    `zap https://hooks.example.com/hooks/catch/123456/${S.hookCode}/`,
    `app https://app.example.com/#/reset/${S.fragmentToken}?lang=en`,
    `sso https://sso.example.com/start?session=${S.sessionParam}&sid=${S.sidParam}&page=2`,
    `join https://app.example.com/invite/${S.inviteLetters}`,
    `code https://app.example.com/verify/${S.verifyDigits}`,
    `leave https://news.example.com/unsubscribe/${S.confirmLower}`,
    `pat ${S.githubPat}`,
    `oauth ${S.githubOauth} server ${S.githubServer}`,
    `aws ${S.awsKeyId} google ${S.googleKey}`,
    `slack ${S.slackBot} openai ${S.openAiKey}`,
    `cookie: Cookie: sessionid=${S.cookieSession}; csrftoken=${S.csrfCookie}`,
    `-----BEGIN PRIVATE KEY-----\n${S.pemBody}\nQkFTRTY0TWFkZVVw\n-----END PRIVATE KEY-----`,
  ];
  /** The same shapes as an assistant's tool arguments: one field each, plus secret-named fields. */
  const shapeArgs = {
    ...Object.fromEntries(shapes.map((shape, i) => [`line${i}`, shape])),
    password: S.longArgPassword,
    options: { client_secret: S.clientSecret, retries: 3 },
    headers: { Cookie: `sessionid=${S.cookieSession}`, Accept: 'application/json' },
    grants: [{ refreshToken: S.refreshToken }],
  };

  function messages(): ModelMessage[] {
    return [
      { role: 'user', content: `Clone ${longLoginUrl} and fetch ${presigned} please.\n${shapes.join('\n')}` },
      {
        role: 'assistant',
        content: 'Checking the database and the API.',
        toolCalls: [
          {
            id: 'c1',
            name: 'terminal',
            input: {
              command: `psql postgres://app:${S.dbUuid}@db.example.com:5432/app -c 'select 1' && redis-cli -u redis://:${S.redisPassword}@cache.example.com:6379/0 ping`,
            },
          },
          { id: 'c2', name: 'web_fetch', input: { url: longLoginUrl, note: 'x'.repeat(500) } },
          {
            id: 'c3',
            name: 'terminal',
            input: {
              command: `curl -H "Authorization: Bearer ${S.bearerUuid}" https://api.example.com/v1/me`,
            },
          },
          { id: 'c4', name: 'http_request', input: shapeArgs },
        ],
      },
      {
        role: 'tool',
        toolCallId: 'c1',
        content:
          `Error: connection to postgres://app:${S.dbUuid}@db.example.com:5432/app failed\n` +
          `request: Authorization: Bearer ${S.bearerHex}\nproxy said Authorization: Basic ${S.basicCredentials}\n` +
          `github: Authorization: token ${S.githubHeader}`,
      },
      {
        role: 'tool',
        toolCallId: 'c2',
        content:
          `Hooks: https://hooks.slack.com/services/T0EXAMPLE/B0EXAMPLE/${S.slackSecret} and ` +
          `https://discord.com/api/webhooks/123456789012345678/${S.discordToken}\n` +
          `Links: https://app.example.com/reset/${S.resetToken}. https://app.example.com/accounts/verify/MQ/${S.verifyToken}/ ` +
          `https://app.example.com/invite/${S.inviteToken} https://app.example.com/magic-link/${S.magicToken}\n` +
          `config: password: "${S.quotedPassword}"\n{"api_key": "${S.jsonApiKey}"}\nexport GITHUB_TOKEN=${S.envToken}`,
      },
      { role: 'tool', toolCallId: 'c3', content: `401 for Bearer ${S.bearerUuid}` },
      {
        role: 'tool',
        toolCallId: 'c4',
        content: `${shapes.join('\n')}\n{"password": "${S.longArgPassword}", "token_count": 12}`,
      },
      {
        role: 'user',
        content: `The password for the NAS is ${S.nasPassword}. Het wachtwoord van de router is ${S.dutchPassword}. The secret is ${S.secretWord}.`,
      },
      { role: 'assistant', content: `Noted. ${'filler '.repeat(300)}` },
      { role: 'user', content: 'Thanks, carry on.' },
    ];
  }

  /** True when `text` still holds the secret, or a stretch of 10 characters of it. */
  function leaks(text: string, secret: string): boolean {
    if (secret.length <= 10) return text.includes(secret);
    for (let i = 0; i + 10 <= secret.length; i += 1) {
      if (text.includes(secret.slice(i, i + 10))) return true;
    }
    return false;
  }

  function expectNoSecrets(where: string, text: string | undefined): void {
    expect(text, where).toBeTruthy();
    const found = Object.entries(S)
      .filter(([, secret]) => leaks(text as string, secret))
      .map(([name]) => name);
    expect(found, where).toEqual([]);
  }

  it('leaves none in the index, the quotes, the summariser’s input, the summary or the one written without the model', async () => {
    const extras = buildSummaryExtras({ summarized: messages() });
    expectNoSecrets('extras', extras);
    // What is not a secret stays usable.
    expect(extras).toContain('git.example.com/org/repo.git');
    expect(extras).toContain('X-Amz-Signature=[REDACTED]');
    expect(extras).toContain('https://hooks.slack.com/services/T0EXAMPLE/B0EXAMPLE/[REDACTED]');
    expect(extras).toContain('db.example.com:5432/app');

    const transcript = serializeMessagesForSummary(messages());
    expectNoSecrets('transcript', transcript);
    // The long secret-named argument is gone whole, not cut short with its name left behind.
    expect(transcript).toContain('password="[REDACTED]"');
    expect(transcript).toContain('options={"client_secret":"[REDACTED]","retries":3}');
    expectNoSecrets('fallback', buildFallbackSummary({ messages: messages() }));
    // Every shape on a line of its own, where the summary written without the model shows it whole.
    const oneShapeEach: ModelMessage[] = [];
    for (let i = 0; i < shapes.length; i += 2) {
      oneShapeEach.push({ role: 'user', content: shapes.slice(i, i + 2).join('\n') });
    }
    expectNoSecrets('fallback, one shape a message', buildFallbackSummary({ messages: oneShapeEach }));

    // The model's own summary repeats them, as a careless summary might.
    const transport = new FakeModelTransport([
      fakeTextReply(
        `## Goal\nClone the repo.\n## Critical Context\nBearer ${S.bearerUuid}, NAS password is ${S.nasPassword}, ${presigned}\n` +
          `${shapes.join('\n')}\npassword: "${S.longArgPassword}"`,
      ),
    ]);
    const params = { model: 'sonnet', keepRecentTokens: 20, protectedPrefixCount: 0, messages: messages() };
    const outcome = await compactHistory({ ...params, transport });
    const request = transport.requests[0]?.request;
    const requestText = `${request?.system}\n${String(request?.messages[0]?.content)}`;
    expectNoSecrets('summariser input', requestText);
    expect(requestText).toContain('password="[REDACTED]"');
    expectNoSecrets('summary', outcome.summary);
    expect(outcome.messages.at(-1)).toEqual({ role: 'user', content: 'Thanks, carry on.' });
    // What is not a secret in those links stays usable.
    expect(outcome.summary).toContain('https://app.example.com/#/reset/[REDACTED]?lang=en');
    expect(outcome.summary).toContain('session=[REDACTED]&sid=[REDACTED]&page=2');
    expect(outcome.summary).toContain('hooks/catch/123456/[REDACTED]/');

    const failing = new FakeModelTransport([fakeTextReply('')]);
    const fallback = await compactHistory({ ...params, transport: failing, fallbackSummary: true });
    expect(fallback.stats.fallbackUsed).toBe(true);
    expectNoSecrets('summary written without the model', fallback.summary);

    // A later compaction reads the earlier summary back and still adds nothing.
    const laterTransport = new FakeModelTransport([fakeTextReply('## Goal\nStill cloning.')]);
    const later = await compactHistory({
      ...params,
      messages: [...(outcome.messages.slice(0, -1) as ModelMessage[]), ...messages()],
      transport: laterTransport,
    });
    const laterRequest = laterTransport.requests[0]?.request;
    expect(String(laterRequest?.messages[0]?.content)).toContain('<previous-summary>');
    expectNoSecrets(
      'summariser input, second time',
      `${laterRequest?.system}\n${String(laterRequest?.messages[0]?.content)}`,
    );
    expectNoSecrets('updated summary', later.summary);
  });

  it('takes secret-named fields out of structured arguments at any depth, and nothing else', () => {
    expect(
      redactSecretFields({
        password: 'Pw9'.repeat(200),
        nested: { apiKey: 'k1', list: [{ refresh_token: 'r1' }], 'X-Api-Key': 'k2' },
        headers: { Authorization: 'Bearer b1', Cookie: 'a=b', Accept: 'text/html' },
        credentials: { user: 'alice', pass: 'p1' },
        pin: 4821,
        db_pass: 'p2',
        password_hint: 'the dog',
        is_secret: true,
        token: '$GITHUB_TOKEN',
      }),
    ).toEqual({
      password: '[REDACTED]',
      nested: { apiKey: '[REDACTED]', list: [{ refresh_token: '[REDACTED]' }], 'X-Api-Key': '[REDACTED]' },
      headers: { Authorization: '[REDACTED]', Cookie: '[REDACTED]', Accept: 'text/html' },
      credentials: { user: '[REDACTED]', pass: '[REDACTED]' },
      pin: '[REDACTED]',
      db_pass: '[REDACTED]',
      password_hint: 'the dog',
      is_secret: true,
      token: '$GITHUB_TOKEN',
    });
    const ordinary = {
      max_tokens: 4096,
      token_count: 12,
      session_id: 'digger:6f1e2d3c',
      bypass: 'cache',
      path: 'src/compress/prompt.ts',
      command: 'ls -la',
    };
    expect(redactSecretFields(ordinary)).toEqual(ordinary);
  });

  it('keeps ordinary words and placeholders, and changes nothing on a second pass', () => {
    const kept = [
      'Bearer tokens are fine. Basic authentication works.',
      'The password is wrong and the token is expired.',
      'password: $DB_PASSWORD, token: ********, secret: <deploy key>',
      'max_tokens: 4096 and the token count is 2048.',
      'See https://app.example.com/docs/verify/report-2026-11-30.pdf for details.',
      'https://example.com/docs/errors/42?lang=en#setup',
      'Read https://docs.example.com/en/webhooks/using-webhooks/creating-webhooks first.',
      'GET https://api.example.com/repos/org/repo/hooks/12345678 and https://example.com/webhooks/github',
      'Open https://app.example.com/invite/accept or https://app.example.com/#/settings/profile?tab=2',
      'https://app.example.com/verify/email/getting-started',
      'Set the cookie: it lasts a day. The session ended. sk-learn-tutorial-for-beginners',
      'The private key is stored in the vault.',
    ];
    for (const text of kept) expect(redactSummarySecrets(text)).toBe(text);

    const once = redactSummarySecrets(serializeMessagesForSummary(messages()));
    expect(redactSummarySecrets(once)).toBe(once);
    expect(redactSummarySecrets(`Reset at https://app.example.com/reset/${S.resetToken}.`)).toBe(
      'Reset at https://app.example.com/reset/[REDACTED].',
    );
    expect(redactSummarySecrets(`The password for the NAS is ${S.nasPassword}.`)).toBe(
      'The password for the NAS is [REDACTED].',
    );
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

describe('the task list an earlier summary carried', () => {
  it('is taken off the end of the summary, and left where a section follows the same words', () => {
    const list = `${TODO_INJECTION_HEADER}\n- [>] 1. Check the NAS schedule (in_progress)`;
    expect(stripTaskListNote(`## Goal\nBackups.\n\n<read-files>\na.txt\n</read-files>\n\n${list}`)).toBe(
      '## Goal\nBackups.\n\n<read-files>\na.txt\n</read-files>',
    );
    const quoted = `## Goal\nBackups.\n${TODO_INJECTION_HEADER}\n\n## Active State\nWaiting.`;
    expect(stripTaskListNote(quoted)).toBe(quoted);
    expect(stripTaskListNote('## Goal\nBackups.')).toBe('## Goal\nBackups.');
  });
});
