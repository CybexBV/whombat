import { describe, expect, it } from 'vitest';
import { homeProposalTool, toolEntry, withHomeConnectorIntent } from './served';

describe('the connector input on post_card', () => {
  it('only advertises search in private Chat and keeps placements for a reviewed question', () => {
    const ordinary = toolEntry('post_card');
    const chat = withHomeConnectorIntent(ordinary);
    const reviewed = homeProposalTool({
      intent: 'place',
      family: 'Hue',
      allowed: true,
      evidence: 'family',
      requires: [],
      rooms: 1,
      devices: 1,
    });
    const start = homeProposalTool({
      intent: 'start',
      family: 'Hue',
      allowed: true,
      evidence: 'family',
      requires: [],
    });
    expect(ordinary.inputSchema.properties).not.toHaveProperty('homeConnector');
    expect(chat.inputSchema.properties).toHaveProperty('homeConnector.properties.query');
    expect(chat.inputSchema.properties).not.toHaveProperty('homeConnector.properties.suggestions');
    expect(chat.inputSchema.properties).toHaveProperty('homeConnector.properties.intent.enum', [
      'compatibility',
      'find',
      'start',
      'resume',
      'place',
    ]);
    expect(reviewed.inputSchema.properties).not.toHaveProperty('homeConnector.properties.query');
    expect(reviewed.inputSchema.properties).toHaveProperty('homeConnector.properties.suggestions');
    expect(reviewed.inputSchema.properties).not.toHaveProperty('homeRoutine');
    expect(start.inputSchema.properties).not.toHaveProperty('homeConnector.properties.suggestions');
    expect(start.inputSchema.properties).toHaveProperty('homeConnector.properties.intent.const', 'start');
    expect(homeProposalTool('control').inputSchema.properties).not.toHaveProperty('homeConnector');
    expect(() =>
      homeProposalTool({
        intent: 'help',
        family: 'UniFi Protect',
        evidence: 'family',
        requires: [],
        allowed: false,
        help: { step: 'sign_in', guide: [], found: 'none', problem: 'login_refused' },
      }),
    ).toThrow();
  });
});
