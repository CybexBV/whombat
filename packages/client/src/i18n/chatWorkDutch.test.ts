import { describe, expect, it } from 'vitest';
import { AvatarImageError, avatarCopy, avatarErrorText } from '../avatarPhoto';
import { settleFinishedToast } from '../chat/settle';
import { diggerSwitchText } from '../digger';
import { filesCopy, filesCountText, folderNameProblem, movedText } from '../files';
import { undoOutcome } from '../home/changes';
import { lookPlanWords } from '../home/lookPlan';
import { durationWords } from '../home/monitoring';
import { noticeGroups } from '../home/quiet';
import { imapConnectedText } from '../imap';
import { keptSiteUntil } from '../keptSites';
import { looksAheadCheckMeta } from '../looksAhead';
import { anyProvider, refusalText, signinStates } from '../signins/copy';
import { skillHubText, skillLibraryText } from '../skillLibrary/model';
import { vaultAuthLabels } from '../vaultForm';
import { voiceText } from '../voice/model';
import { CHAT_WORK_AREAS } from './messages/chatWork';

/** Words that are the same in Dutch: product names, and loanwords Dutch uses as they are. */
const SAME_IN_DUTCH = new Set([
  'Chat',
  // How a coding prompt works: the coding agents' own words, in English in every language.
  'Swarm',
  'Subagents',
  'Helpers',
  '→ Main',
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
  'Live',
  'Checks',
  'PROMPTS',
  'Prompts',
  'Prompt',
  'Project',
  // The kinds of work a project step runs, as Dutch developers say them.
  'Contract',
  'Backend',
  'Frontend',
  'GitHub',
  'Mail',
  'Monitoring',
  'Webhook',
  'Server',
  'Skills · {count}',
  '{m} min',
  '{count} document',
]);

const leaves = (value: unknown): string[] =>
  typeof value === 'string' ? [value] : Object.values(value as Record<string, string>);

describe('chat and work catalogs', () => {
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

describe('Dutch', () => {
  it('translates the plain words and counts, English staying as before', () => {
    expect(filesCountText(1)).toBe('1 file');
    expect(filesCountText(3)).toBe('3 files');
    expect(durationWords(125)).toBe('2 h 5 min');
    expect(diggerSwitchText('Dusty', 'nl').label).toBe('Digger gebruiken');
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
    expect(lookPlanWords('nl').goAhead).toBe('Ga je gang');
  });

  it('fills placeholders in Dutch sentences, a Looks ahead check’s too', () => {
    expect(settleFinishedToast(2, 'nl')).toContain('2');
    expect(settleFinishedToast(2, 'nl')).not.toBe(settleFinishedToast(2));
    expect(keptSiteUntil('2026-11-27T17:40:00Z', Date.parse('2026-11-27T09:00:00Z'), 'UTC', 'nl')).toBe(
      'tot 17:40',
    );
    expect(folderNameProblem('', '', 'nl')).toContain('map');
    expect(avatarErrorText(new AvatarImageError('too_small'), 'nl')).toBe(avatarCopy('nl').tooSmall);
    expect(undoOutcome({ state: 'undone' }, null, 'nl').message).toBe('Ongedaan gemaakt.');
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
