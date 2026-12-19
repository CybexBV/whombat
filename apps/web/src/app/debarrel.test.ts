import { RelayAssignment, TicketResponse } from '@whombat/control-contracts';
import { FinanceUploadId, ThingParam, Topic } from '@whombat/core/contracts';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { LEAF_CONTROL_OPS_CODE, LEAF_SCHEMAS_CODE } from '../../debarrel';

describe('debarrel leaf contract schemas parity', () => {
  it('matches Topic, ThingParam, and FinanceUploadId from @whombat/core/contracts', () => {
    const topicMatch = /Topic\s*=[\s\S]*?\.regex\((\/[^/]+\/)\)/.exec(LEAF_SCHEMAS_CODE);
    expect(topicMatch).not.toBeNull();
    const topicPattern = topicMatch?.[1] ?? '';
    const leafTopic = z.string().regex(new RegExp(topicPattern.slice(1, -1)));

    const topicCases = [
      'burrow:bur_abc123',
      'conv:cnv_1',
      'run:run_2',
      'me:acc_3',
      'canvas:cvs_4',
      'hosts-metrics:bur_1',
      'hosts:bur_1',
      'homebox:bur_1',
      'house:bur_1',
      'unknown:abc',
      'burrow:',
      '',
    ];
    for (const c of topicCases) {
      expect(leafTopic.safeParse(c).success).toBe(Topic.safeParse(c).success);
    }

    const thingMatch = /ThingParam\s*=[\s\S]*?\.min\((\d+)\)\.max\((\d+)\)/.exec(LEAF_SCHEMAS_CODE);
    expect(thingMatch).not.toBeNull();
    const leafThing = z.string().min(Number(thingMatch?.[1])).max(Number(thingMatch?.[2]));
    for (const c of ['', 'ab', 'abc', 'connection%3Acon_1', 'x'.repeat(220), 'x'.repeat(221)]) {
      expect(leafThing.safeParse(c).success).toBe(ThingParam.safeParse(c).success);
    }

    expect(LEAF_SCHEMAS_CODE).toContain("idSchema('fup')");
    expect(FinanceUploadId.safeParse('fup_abc123').success).toBe(true);
    expect(FinanceUploadId.safeParse('fdc_abc123').success).toBe(false);
  });

  it('matches RelayAssignment and TicketResponse shape keys from @whombat/control-contracts', () => {
    expect(Object.keys(RelayAssignment.shape).sort()).toEqual(['reassignAfter', 'url', 'worker']);
    expect(Object.keys(TicketResponse.shape).sort()).toEqual([
      'channel',
      'expiresAt',
      'link',
      'relay',
      'ticket',
    ]);
    for (const key of [
      'worker:',
      'url:',
      'reassignAfter:',
      'ticket:',
      'expiresAt:',
      'relay:',
      'channel:',
      'link:',
    ]) {
      expect(LEAF_CONTROL_OPS_CODE).toContain(key);
    }
  });
});
