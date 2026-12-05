/**
 * What an app from Whombat House's Beta trial may still send. A frame that doesn't decode closes the whole session, so
 * these keep decoding and the box refuses them one by one: the topic is denied, the stream refused, the ops unknown.
 */
import { describe, expect, it } from 'vitest';
import { UPLOAD_MIN_CHUNK_BYTES } from '../limits.js';
import { ClientMessage, StreamSpec, Welcome } from './messages.js';
import { API_OPERATIONS, SESSION_OPERATIONS } from './operations.js';

describe('Whombat House, retired', () => {
  it('still decodes a subscribe to the house topic and a setup file upload', () => {
    const subscribe = ClientMessage.safeParse({
      t: 'subscribe',
      sub: 's1',
      topics: ['burrow:bur_a', 'house:bur_a'],
    });
    expect(subscribe.success).toBe(true);
    const upload = StreamSpec.safeParse({
      kind: 'upload',
      target: { type: 'house-setup-file', burrow: 'bur_a', setupId: 'setup_1', name: 'project.knxproj' },
      size: 10,
      chunkSize: UPLOAD_MIN_CHUNK_BYTES,
    });
    expect(upload.success).toBe(true);
  });

  it('has no House operation, room screen or presence-only session left', () => {
    const ops = [...API_OPERATIONS.keys(), ...SESSION_OPERATIONS.keys()];
    expect(ops.filter((op) => op.startsWith('house.') || op.startsWith('screen.house.'))).toEqual([]);
    expect(Welcome.shape.channel.options).toEqual(['app', 'enroll']);
    expect(Welcome.shape.screenKind.unwrap().options).toEqual(['desk']);
  });
});
