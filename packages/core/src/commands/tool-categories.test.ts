/**
 * A Hermes tool call at Ask as a `run_command` card: the categories `web` and `browser` and their words.
 */
import { describe, expect, it } from 'vitest';
import { runCommandPhrase } from '../keys/actions.js';
import { classifyCommand } from './classify.js';
import { commandBlockedText, commandDeclinedText, commandWaitingText } from './copy.js';

describe('web and browser categories', () => {
  it('are never what the classifier finds', () => {
    for (const command of ['curl https://example.com', 'wget example.com', 'chromium https://example.com'])
      expect(['web', 'browser']).not.toContain(classifyCommand(command, { productionServers: [] })?.category);
  });

  it('name the host when there is one, and never call a tool call a command', () => {
    expect(runCommandPhrase('web', 'example.com')).toContain('example.com');
    expect(runCommandPhrase('browser', 'example.com')).toContain('example.com');
    for (const category of ['web', 'browser'] as const) {
      expect(runCommandPhrase(category, null)).not.toContain('command');
      expect(commandWaitingText(category)).not.toContain('command');
      expect(commandBlockedText(category, 'Dusty')).not.toContain('command');
      expect(commandBlockedText(category, 'Dusty')).toContain('Dusty');
      expect(commandDeclinedText('Mara', category)).not.toContain('command');
    }
    expect(commandWaitingText('destructive')).toContain('command');
    expect(commandDeclinedText('Mara', 'deploy')).toContain('command');
  });
});
