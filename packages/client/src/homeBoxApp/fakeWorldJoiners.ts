/**
 * Someone else's phone or browser reaching the fake world's Home box over its letters channel, as the Home app does:
 * a made-up person proving the letters and waiting for the owner, or a person's own new phone opening the invite People
 * made for them. Each has a key of its own and runs the apps' own join, so the Home box checks it as it would a real one.
 */
import { type PeerIdString, readHomeInviteLink } from '@whombat/home-api/v2';
import { type ByteStream, generateIdentity, memoryByteStreamPair } from '@whombat/secure-channel';
import { joinHomeBoxByInviteOverPipe, joinHomeBoxOverPipe } from '../homeBox/v2/join';
import { fakeWorldJoinCode } from './fakeWorld';
import { fakeWorldStreamPipe } from './fakeWorldStreamPipe';

/** The Home box as a joiner reaches it: its key, and its letters channel taking a stream from someone else's app. */
export interface FakeWorldJoinTarget {
  key: string;
  letters(stream: ByteStream): void;
}

/** A made-up person proves the letters and waits for the owner's yes; returns the code their screen shows. */
export async function fakeWorldOtherJoins(
  box: FakeWorldJoinTarget,
  letters: string,
  input: { name: string; kind: 'phone' | 'browser' },
): Promise<string> {
  const joiner = await generateIdentity();
  const [mine, theirs] = memoryByteStreamPair();
  box.letters(theirs);
  const outcome = await joinHomeBoxOverPipe({
    pipe: fakeWorldStreamPipe(mine),
    appIdentity: joiner,
    letters,
    name: input.name,
    joiner: { kind: input.kind, device: input.kind === 'phone' ? `${input.name}’s phone` : 'Browser' },
    stopOnWaiting: true,
  });
  if (outcome.ok === false) throw new Error(`the join was refused: ${JSON.stringify(outcome.refused)}`);
  return fakeWorldJoinCode(joiner.peerId);
}

/**
 * A new phone or browser of the person an invite is for opens its link and joins as theirs. False when the link isn't
 * this Home box's or the Home box refuses it (used, expired, or the key is someone else's).
 */
export async function fakeWorldInviteJoins(
  box: FakeWorldJoinTarget,
  input: { link: string; kind: 'phone' | 'browser'; device: string },
): Promise<boolean> {
  const invite = readHomeInviteLink(input.link);
  if (!invite || invite.box !== box.key) return false;
  const joiner = await generateIdentity();
  const [mine, theirs] = memoryByteStreamPair();
  box.letters(theirs);
  const outcome = await joinHomeBoxByInviteOverPipe({
    pipe: fakeWorldStreamPipe(mine),
    appIdentity: joiner,
    expectedHomeBoxPeerId: box.key as PeerIdString,
    code: invite.code,
    joiner: { kind: input.kind, device: input.device },
  });
  return outcome.ok;
}
