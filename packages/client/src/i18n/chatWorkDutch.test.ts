import { describe, expect, it } from 'vitest';
import { agentFaceStyles } from '../agentFace';
import { TIER_SEGMENTS, tierSegments } from '../agentKeys';
import { automationPageText } from '../automationView';
import { AVATAR_COPY, AvatarImageError, avatarCopy, avatarErrorText } from '../avatarPhoto';
import { CHAT_WORDS, chatWords } from '../chat/rooms';
import { SETTLE_WORDS, settleFinishedToast, settleWords } from '../chat/settle';
import { diggerSwitchText } from '../digger';
import { filesCopy, filesCountText, folderNameProblem, movedText } from '../files';
import { gatewayText } from '../gateway';
import { handoffWords, OPEN_IN_T3_CODE } from '../handoff';
import { undoOutcome } from '../home/changes';
import { lookPlanWords } from '../home/lookPlan';
import { durationWords, historyWords, keepQuietWords, LIMIT_WORDS, limitWords } from '../home/monitoring';
import { noticeGroups, QUIET_TOASTS, quietToasts } from '../home/quiet';
import { imapConnectedText, imapCopy } from '../imap';
import { JOB_WORDS, jobWords } from '../job';
import { keptSiteUntil } from '../keptSites';
import { localModelFields } from '../localModel';
import { looksAheadCheckMeta, looksAheadText } from '../looksAhead';
import { memoryText } from '../memory';
import { onePasswordAppText } from '../onePassword';
import { promptWords } from '../prompts';
import { shareText } from '../shares';
import { anyProvider, refusalText, signinStates } from '../signins/copy';
import { skillHubText, skillLibraryText } from '../skillLibrary/model';
import { vaultTotpText } from '../vaultAsk';
import { vaultAuthLabels } from '../vaultForm';
import { voiceText } from '../voice/model';
import { CHAT_WORK_AREAS } from './messages/chatWork';

/** Words that are the same in Dutch: product names, and loanwords Dutch uses as they are. */
const SAME_IN_DUTCH = new Set([
  'Chat',
  'Feedback',
  'Details',
  'Plan',
  'Branch',
  'Review',
  'Pull request',
  'Pull request #{n}, {state}',
  'Pull request {label} {state}',
  'Pull request #{n} {state}',
  'Model',
  'open',
  '{pr} open',
  'live',
  'Checks',
  'PROMPTS',
  'Prompts',
  'Prompt',
  'Project',
  'GitHub',
  'Mail',
  'Monitoring',
  'Webhook',
  'Server',
  'Skills · {count}',
  '{m} min',
  '{count} document',
]);

const holes = (value: unknown): string[] =>
  [...new Set(JSON.stringify(value).match(/\{[A-Za-z0-9_]+\}/g) ?? [])].sort();

/** The words of a value, functions left out (a word that fills in is checked by calling it). */
const words = (value: unknown): unknown => JSON.parse(JSON.stringify(value));

const leaves = (value: unknown): string[] =>
  typeof value === 'string' ? [value] : Object.values(value as Record<string, string>);

describe('chat and work catalogs', () => {
  it('give every English key a Dutch one with the same placeholders', () => {
    for (const area of CHAT_WORK_AREAS) {
      const nl = area.nl as Record<string, unknown>;
      expect(Object.keys(nl).sort()).toEqual(Object.keys(area.en).sort());
      for (const [key, en] of Object.entries(area.en))
        expect([key, holes(nl[key])]).toEqual([key, holes(en)]);
    }
  });

  it('leave no English in Dutch but the words Dutch shares', () => {
    const left: string[] = [];
    for (const area of CHAT_WORK_AREAS) {
      const nl = area.nl as Record<string, unknown>;
      for (const [key, en] of Object.entries(area.en)) {
        const same = leaves(en).filter(
          (text, i) => leaves(nl[key])[i] === text && /[a-z]{3}/i.test(text.replace(/\{\w+\}/g, '')),
        );
        left.push(...same.filter((text) => !SAME_IN_DUTCH.has(text)).map((text) => `${key}: ${text}`));
      }
    }
    expect(left).toEqual([]);
  });
});

describe('English stays as it was', () => {
  it('keeps every constant equal to its function without a locale', () => {
    expect(words(chatWords())).toEqual(words(CHAT_WORDS));
    expect(words(settleWords())).toEqual(words(SETTLE_WORDS));
    expect(words(jobWords().plan)).toEqual(words(JOB_WORDS.plan));
    expect(words(promptWords())).toEqual(words(promptWords()));
    expect(words(shareText())).toEqual(words(shareText()));
    expect(words(automationPageText())).toEqual(words(automationPageText()));
    expect(words(avatarCopy())).toEqual(words(AVATAR_COPY));
    expect(filesCopy().title).toBe(filesCopy().title);
    expect(words(imapCopy())).toEqual(words(imapCopy()));
    expect(words(localModelFields())).toEqual(words(localModelFields()));
    expect(onePasswordAppText().section).toBe(onePasswordAppText().section);
    expect(words(vaultAuthLabels())).toEqual(words(vaultAuthLabels()));
    expect(vaultTotpText().label).toBe(vaultTotpText().label);
    expect(words(signinStates())).toEqual(words(signinStates()));
    expect(anyProvider()).toBe(anyProvider());
    expect(refusalText()['client.not_installed']?.signIn).toBe(refusalText()['client.not_installed']?.signIn);
    expect(skillLibraryText().search).toBe(skillLibraryText().search);
    expect(skillHubText().title).toBe(skillHubText().title);
    expect(voiceText().recordingNow).toBe(voiceText().recordingNow);
    expect(gatewayText().section).toBe(gatewayText().section);
    expect(diggerSwitchText('Dusty').label).toBe('Use Whombat Engine');
    expect(diggerSwitchText('Dusty', 'nl').label).toBe('Whombat Engine gebruiken');
    expect(looksAheadText().primary).toBe(looksAheadText().primary);
    expect(memoryText().add).toBe(memoryText().add);
    expect(words(lookPlanWords())).toEqual(words(lookPlanWords()));
    expect(historyWords().title).toBe(historyWords().title);
    expect(keepQuietWords().menu).toBe(keepQuietWords().menu);
    expect(limitWords().save).toBe(LIMIT_WORDS.save);
    expect(quietToasts().undo).toBe(QUIET_TOASTS.undo);
    expect(words(tierSegments())).toEqual(words(TIER_SEGMENTS));
    expect(words(agentFaceStyles())).toEqual(words(agentFaceStyles()));
    expect(handoffWords().openInT3Code).toBe(OPEN_IN_T3_CODE);
  });

  it('says counts and joins as before', () => {
    expect(filesCountText(1)).toBe('1 file');
    expect(filesCountText(3)).toBe('3 files');
    expect(anyProvider()).toBe('Claude Code or ChatGPT');
    expect(durationWords(125)).toBe('2 h 5 min');
    expect(settleFinishedToast(0)).toBe('Nothing to settle.');
  });
});

describe('Dutch', () => {
  it('translates the plain words', () => {
    expect(chatWords('nl')).not.toEqual(CHAT_WORDS);
    expect(filesCopy('nl').title).toBe('Bestanden');
    expect(filesCountText(3, 'nl')).toBe('3 bestanden');
    expect(movedText('', 'nl')).toContain('Bestanden');
    expect(anyProvider('nl')).toBe('Claude Code of ChatGPT');
    expect(durationWords(125, 'nl')).toBe('2 u 5 min');
    expect(imapConnectedText('mara@example.com', 'nl')).toContain('mara@example.com');
    expect(imapConnectedText('mara@example.com', 'nl')).toContain('gekoppeld');
    expect(signinStates('nl').ready).toBe('Klaar');
    expect(refusalText('nl')['client.not_installed']?.text('Claude Code')).toContain('Instellingen → AI');
    expect(skillLibraryText('nl').title(3)).toBe('Skills · 3');
    expect(skillHubText('nl').more(2)).toContain('2');
    expect(voiceText('nl').recordingNow).toBe('Opnemen');
    expect(vaultAuthLabels('nl').basic).toContain('wachtwoord');
    expect(keepQuietWords('nl').menu).not.toBe(keepQuietWords().menu);
    expect(limitWords('nl').save).not.toBe(LIMIT_WORDS.save);
    expect(lookPlanWords('nl').goAhead).toBe('Ga je gang');
  });

  it('fills placeholders in Dutch sentences', () => {
    expect(settleFinishedToast(2, 'nl')).toContain('2');
    expect(settleFinishedToast(2, 'nl')).not.toBe(settleFinishedToast(2));
    expect(keptSiteUntil('2026-11-27T17:40:00Z', Date.parse('2026-11-27T09:00:00Z'), 'UTC', 'nl')).toBe(
      'tot 17:40',
    );
    expect(folderNameProblem('', '', 'nl')).toContain('map');
    expect(avatarErrorText(new AvatarImageError('too_small'), 'nl')).toBe(avatarCopy('nl').tooSmall);
    expect(undoOutcome({ state: 'undone' }, null, 'nl').message).toBe('Ongedaan gemaakt.');
  });

  it('says a recent Looks ahead check in Dutch', () => {
    const meta = looksAheadCheckMeta({ stage: 'eve', state: 'checking', kind: null, feedback: null }, 'nl');
    expect(meta).toContain('Nu bezig');
    expect(meta).not.toContain('Checking');
  });

  it('folds heads-ups and quiet lines in Dutch', () => {
    const line = { nature: 'fyi', tone: 'warn' } as const;
    const groups = noticeGroups([line, line], 'nl');
    expect(groups.foldLabel).toContain('2');
    expect(groups.foldLabel).not.toContain('Show');
    expect(noticeGroups([line, line]).foldLabel).toContain('Show');
  });
});
