/**
 * Cameras in the apps (Home API 2.31), the pure part: who may ask what on which route and minor, a camera's row in
 * words (both languages), a snapshot joined only when every piece came in order with Home's size and SHA-256, live view
 * never offered as if it played, and the owner's grants by person with a new grant chosen whole. Hearth Court and
 * everything in it are invented; the contract's own example snapshot checks the join against Home's own pieces.
 */
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import {
  CAMERA_SNAPSHOT_PIECE_BYTES,
  type CameraGrantRow,
  type CameraRow,
  type CameraSnapshotPiece,
  CameraSnapshotPiece as CameraSnapshotPieceSchema,
} from '@whombat/home-api/v2';
import { FRONT_DOOR_PIECES, FRONT_DOOR_SNAPSHOT } from '@whombat/home-api/v2/examples';
import { describe, expect, it } from 'vitest';
import { base64 } from '../svg';
import {
  type CameraSnapshotJoin,
  cameraSnapshotAdd,
  cameraSnapshotAsk,
  cameraSnapshotFinish,
  cameraSnapshotStart,
  HOME_CAMERA_GRANT_EMPTY,
  homeCameraGrantChoice,
  homeCameraGrantPeople,
  homeCameraGrantsByPerson,
  homeCameraRowView,
  homeCamerasAccess,
  homeCamerasSpoken,
} from './cameras';

const V31 = { major: 2, minor: 31 };
const V30 = { major: 2, minor: 30 };
const NOW = Date.parse('2027-03-04T19:05:00+01:00');
const o = { locale: 'en', timeZone: 'Europe/Amsterdam' };
const nl = { locale: 'nl-NL', timeZone: 'Europe/Amsterdam' };

/* Hearth Court, an invented home: a gate doorbell on one source, a shed camera on another. */
const GATE: CameraRow = {
  source: 'yard',
  camera: 'gate-bell',
  name: 'Gate bell',
  live: true,
  connected: true,
  active: ['doorbell', 'person'],
  last: { kind: 'doorbell', at: '2027-03-04T19:01:30+01:00' },
  media: ['snapshot'],
  snapshot: ['standard'],
  stream: [],
};
const SHED: CameraRow = {
  source: 'barn',
  camera: 'shed',
  name: 'Shed',
  live: false,
  connected: true,
  active: [],
  last: { kind: 'animal', at: '2027-03-01T03:12:00+01:00' },
  media: [],
  snapshot: [],
  stream: [],
};

/** An invented JPEG of `size` bytes: its start marker, a pattern, its end marker. */
function jpeg(size: number, seed = 7): Uint8Array {
  const b = new Uint8Array(size);
  for (let i = 0; i < size; i++) b[i] = (i * seed + 11) & 255;
  b.set([0xff, 0xd8, 0xff], 0);
  b.set([0xff, 0xd9], size - 2);
  return b;
}

/** Home's pieces of `bytes`, as the contract has them. */
function piecesOf(bytes: Uint8Array, over: Partial<CameraSnapshotPiece> = {}): CameraSnapshotPiece[] {
  const count = Math.ceil(bytes.length / CAMERA_SNAPSHOT_PIECE_BYTES);
  const sha = bytesToHex(sha256(bytes));
  return Array.from({ length: count }, (_, index) =>
    CameraSnapshotPieceSchema.parse({
      status: 'piece',
      snapshot: 'sn_aGVhcnRoLWNvdXJ0LWdhdA',
      source: 'yard',
      camera: 'gate-bell',
      quality: 'standard',
      contentType: 'image/jpeg',
      taken: '2027-03-04T19:05:00+01:00',
      holds: '2027-03-04T19:05:30+01:00',
      bytes: bytes.length,
      sha256: sha,
      count,
      index,
      data: base64(
        bytes.subarray(index * CAMERA_SNAPSHOT_PIECE_BYTES, (index + 1) * CAMERA_SNAPSHOT_PIECE_BYTES),
      ),
      ...over,
    }),
  );
}

const ASKED = { source: 'yard', camera: 'gate-bell', quality: 'standard' } as const;

function joinAll(pieces: readonly CameraSnapshotPiece[]) {
  let join = cameraSnapshotStart(pieces[0] as CameraSnapshotPiece, ASKED);
  for (const p of pieces.slice(1)) {
    if ('spoiled' in join) return join;
    join = cameraSnapshotAdd(join, p);
  }
  return join;
}

describe('who may ask what', () => {
  it('shows nothing below 2.31, and nothing to an app that does not know the minor', () => {
    expect(homeCamerasSpoken(V30)).toBe(false);
    expect(homeCamerasSpoken(null)).toBe(false);
    expect(homeCamerasAccess(V30, { role: 'owner', route: 'home_network', connected: true })).toEqual({
      view: 'older',
    });
    expect(
      homeCamerasAccess({ major: 3, minor: 40 }, { role: 'owner', route: 'home_network', connected: true }),
    ).toEqual({ view: 'older' });
  });

  it('opens snapshots at home and on the own Link, streams only at home, grants only to the owner there', () => {
    const at = (role: 'owner' | 'admin' | 'member', route: 'home_network' | 'own_link' | 'whombat') =>
      homeCamerasAccess(V31, { role, route, connected: true });
    expect(at('owner', 'home_network')).toMatchObject({
      snapshot: true,
      stream: true,
      grants: true,
      owner: true,
    });
    expect(at('owner', 'own_link')).toMatchObject({ snapshot: true, stream: false, grants: true });
    expect(at('owner', 'whombat')).toMatchObject({
      snapshot: false,
      stream: false,
      grants: false,
      owner: true,
    });
    expect(at('admin', 'home_network')).toMatchObject({ snapshot: true, grants: false, owner: false });
    expect(at('member', 'own_link')).toMatchObject({ snapshot: true, grants: false });
  });

  it('asks nothing while the session is away, whatever route it last had, and a role not yet known is a member’s', () => {
    expect(homeCamerasAccess(V31, { role: 'owner', route: 'home_network', connected: false })).toMatchObject({
      snapshot: false,
      grants: false,
      owner: true,
      connected: false,
    });
    expect(homeCamerasAccess(V31, { role: null, route: 'home_network', connected: true })).toMatchObject({
      grants: false,
      owner: false,
    });
  });
});

describe('a camera’s row', () => {
  const home = homeCamerasAccess(V31, { role: 'member', route: 'home_network', connected: true });
  const relay = homeCamerasAccess(V31, { role: 'member', route: 'whombat', connected: true });

  it('says what goes on now and the last event, and offers the qualities the grant opens', () => {
    const v = homeCameraRowView(GATE, home, NOW, o);
    expect(v).toMatchObject({ key: 'yard/gate-bell', glyph: 'doorbell', busy: true, status: 'live' });
    expect(v.detail).toContain('Doorbell, Person');
    expect(v.detail).toContain('19:01');
    expect(v.snapshot).toEqual(['standard']);
    expect(v.snapshotAway).toBe(false);
    expect(v.stream).toBeNull();
  });

  it('offers no snapshot through a Whombat, and says why the grant does not open there', () => {
    const v = homeCameraRowView(GATE, relay, NOW, o);
    expect(v.snapshot).toEqual([]);
    expect(v.snapshotAway).toBe(true);
  });

  it('offers nothing without a grant, says a source that isn’t live and the day of an older event, in Dutch too', () => {
    const v = homeCameraRowView(SHED, home, NOW, o);
    expect(v).toMatchObject({
      glyph: 'camera',
      busy: false,
      status: 'not_live',
      snapshot: [],
      snapshotAway: false,
    });
    expect(v.detail).toContain('1 March');
    const d = homeCameraRowView(SHED, home, NOW, nl);
    expect(d.detail).toContain('1 maart');
    expect(d.detail).toContain('Dier');
  });

  it('never offers live view as if it played: unavailable at home, away elsewhere', () => {
    const streamed: CameraRow = { ...GATE, media: ['snapshot', 'stream'], stream: ['low'] };
    expect(homeCameraRowView(streamed, home, NOW, o).stream).toBe('unavailable');
    expect(homeCameraRowView(streamed, relay, NOW, o).stream).toBe('away');
  });
});

describe('a snapshot from its pieces', () => {
  it('joins Home’s own example pieces into the picture its SHA-256 names', async () => {
    // The example was taken of the front door: asked of the gate, its first piece is someone else's.
    const wrong = cameraSnapshotStart(FRONT_DOOR_PIECES[0] as unknown as CameraSnapshotPiece, ASKED);
    expect(wrong).toEqual({ spoiled: 'mismatch' });
    const right = cameraSnapshotStart(FRONT_DOOR_PIECES[0] as unknown as CameraSnapshotPiece, {
      source: 'porch',
      camera: 'front-door',
      quality: 'standard',
    }) as CameraSnapshotJoin;
    const whole = cameraSnapshotAdd(right, FRONT_DOOR_PIECES[1] as unknown as CameraSnapshotPiece);
    const done = await cameraSnapshotFinish(whole as CameraSnapshotJoin);
    expect('bytes' in done && done.bytes.length).toBe(FRONT_DOOR_SNAPSHOT.bytes);
  });

  it('asks for each next piece in order while Home holds it, and joins three pieces exactly', async () => {
    const bytes = jpeg(2 * CAMERA_SNAPSHOT_PIECE_BYTES + 1234);
    const pieces = piecesOf(bytes);
    let join = cameraSnapshotStart(pieces[0] as CameraSnapshotPiece, ASKED) as CameraSnapshotJoin;
    expect(cameraSnapshotAsk(join, NOW)).toEqual({
      action: 'piece',
      snapshot: pieces[0]?.snapshot,
      index: 1,
    });
    join = cameraSnapshotAdd(join, pieces[1] as CameraSnapshotPiece) as CameraSnapshotJoin;
    expect(cameraSnapshotAsk(join, NOW)?.index).toBe(2);
    join = cameraSnapshotAdd(join, pieces[2] as CameraSnapshotPiece) as CameraSnapshotJoin;
    expect(cameraSnapshotAsk(join, NOW)).toBeNull();
    const done = await cameraSnapshotFinish(join);
    expect('bytes' in done && Array.from(done.bytes)).toEqual(Array.from(bytes));
  });

  it('stops asking once the hold ended, and an unfinished picture is never shown', async () => {
    const pieces = piecesOf(jpeg(CAMERA_SNAPSHOT_PIECE_BYTES + 10));
    const join = cameraSnapshotStart(pieces[0] as CameraSnapshotPiece, ASKED) as CameraSnapshotJoin;
    expect(cameraSnapshotAsk(join, Date.parse('2027-03-04T19:05:30+01:00'))).toBeNull();
    expect(await cameraSnapshotFinish(join)).toEqual({ spoiled: 'held' });
  });

  it('spoils a piece out of order, a piece of another picture and a size that isn’t Home’s', () => {
    const pieces = piecesOf(jpeg(2 * CAMERA_SNAPSHOT_PIECE_BYTES + 5));
    const join = cameraSnapshotStart(pieces[0] as CameraSnapshotPiece, ASKED) as CameraSnapshotJoin;
    expect(cameraSnapshotAdd(join, pieces[2] as CameraSnapshotPiece)).toEqual({ spoiled: 'order' });
    expect(cameraSnapshotStart(pieces[1] as CameraSnapshotPiece, ASKED)).toEqual({ spoiled: 'order' });
    const other = piecesOf(jpeg(2 * CAMERA_SNAPSHOT_PIECE_BYTES + 5, 3), {
      snapshot: 'sn_b3RoZXItcGljdHVyZS1ub3',
    });
    expect(cameraSnapshotAdd(join, other[1] as CameraSnapshotPiece)).toEqual({ spoiled: 'mismatch' });
    const retaken = piecesOf(jpeg(2 * CAMERA_SNAPSHOT_PIECE_BYTES + 5), {
      taken: '2027-03-04T19:05:01+01:00',
    });
    expect(cameraSnapshotAdd(join, retaken[1] as CameraSnapshotPiece)).toEqual({ spoiled: 'mismatch' });
    // A piece whose data is a byte short of its place, as an app without the contract's check could get it.
    const short = { ...(pieces[1] as CameraSnapshotPiece), data: base64(new Uint8Array(100)) };
    expect(cameraSnapshotAdd(join, short)).toEqual({ spoiled: 'size' });
  });

  it('spoils a whole picture whose SHA-256 doesn’t match, and a first piece that isn’t a JPEG', async () => {
    const bytes = jpeg(CAMERA_SNAPSHOT_PIECE_BYTES + 100);
    const pieces = piecesOf(bytes, {
      sha256: bytesToHex(sha256(jpeg(CAMERA_SNAPSHOT_PIECE_BYTES + 100, 5))),
    });
    const join = joinAll(pieces) as CameraSnapshotJoin;
    expect(await cameraSnapshotFinish(join)).toEqual({ spoiled: 'digest' });
    // The portable digest gives the same answer as the platform's.
    const portable = await cameraSnapshotFinish(join, async (b) => bytesToHex(sha256(b)));
    expect(portable).toEqual({ spoiled: 'digest' });
    const notJpeg = { ...(piecesOf(jpeg(40))[0] as CameraSnapshotPiece) };
    notJpeg.data = base64(new Uint8Array(40).fill(1));
    expect(cameraSnapshotStart(notJpeg, ASKED)).toEqual({ spoiled: 'not_jpeg' });
  });
});

describe('the owner’s grants', () => {
  const grant = (over: Partial<CameraGrantRow>): CameraGrantRow => ({
    grant: 'cg_aaaaaaaaaaaaaaaa',
    person: 'hp_ilsevandenbergaa',
    name: 'Ilse',
    role: 'member',
    roleNow: 'member',
    source: 'yard',
    camera: 'gate-bell',
    ops: ['snapshot'],
    from: '2027-03-01T10:00:00+01:00',
    until: '2027-03-31T10:00:00+02:00',
    ...over,
  });

  it('groups grants by person by name, each by camera, and says what each opens until when or why not', () => {
    const groups = homeCameraGrantsByPerson(
      [
        grant({}),
        grant({ grant: 'cg_bbbbbbbbbbbbbbbb', source: 'barn', camera: 'shed', ops: ['snapshot', 'stream'] }),
        grant({
          grant: 'cg_cccccccccccccccc',
          person: 'hp_bramdekkeraaaaaa',
          name: 'Bram',
          role: 'admin',
          roleNow: 'member',
        }),
        grant({
          grant: 'cg_dddddddddddddddd',
          person: 'hp_bramdekkeraaaaaa',
          name: 'Bram',
          source: 'old',
          camera: 'x',
        }),
      ],
      [GATE, SHED],
      NOW,
      o,
    );
    expect(groups.map((g) => g.name)).toEqual(['Bram', 'Ilse']);
    const [bram, ilse] = groups as [(typeof groups)[0], (typeof groups)[0]];
    expect(ilse.detail).toContain('2 cameras');
    expect(ilse.grants.map((g) => g.camera)).toEqual(['Gate bell', 'Shed']);
    expect(ilse.grants[0]).toMatchObject({ state: 'open' });
    expect(ilse.grants[0]?.detail).toContain('31 March');
    expect(ilse.grants[1]?.detail).toContain('Snapshots and live view');
    expect(bram.grants.find((g) => g.grant === 'cg_cccccccccccccccc')?.state).toBe('role_changed');
    expect(bram.grants.find((g) => g.grant === 'cg_dddddddddddddddd')?.camera).toContain('no longer lists');
    expect(ilse.grants[0]?.revokeLabel).toContain('Ilse');
  });

  it('builds a grant only when the owner chose a person, a camera Home lists, some media and a length', () => {
    const people = [{ person: 'hp_ilsevandenbergaa' }];
    expect(homeCameraGrantChoice(HOME_CAMERA_GRANT_EMPTY, [GATE], people)).toEqual({
      ok: false,
      missing: ['person', 'camera', 'media', 'days'],
    });
    const chosen = {
      person: 'hp_ilsevandenbergaa',
      camera: 'yard/gate-bell',
      ops: ['stream', 'snapshot'] as const,
      days: 7 as const,
    };
    expect(homeCameraGrantChoice(chosen, [GATE], people)).toEqual({
      ok: true,
      input: {
        person: 'hp_ilsevandenbergaa',
        source: 'yard',
        camera: 'gate-bell',
        ops: ['snapshot', 'stream'],
        days: 7,
      },
    });
    // A camera Home no longer lists, or someone who left, is missing again: nothing guessed in their place.
    expect(homeCameraGrantChoice({ ...chosen, camera: 'yard/gone' }, [GATE], people)).toMatchObject({
      ok: false,
      missing: ['camera'],
    });
    expect(homeCameraGrantChoice(chosen, [GATE], [])).toMatchObject({ ok: false, missing: ['person'] });
  });

  it('lists people by name with the owner marked, and the line that their role holds it', () => {
    const list = homeCameraGrantPeople(
      {
        you: 'hp_ownerhearthcour',
        people: [
          {
            person: 'hp_ownerhearthcour',
            name: 'Wil',
            role: 'owner',
            since: '2026-01-01T00:00:00Z',
            ways: null,
          },
          {
            person: 'hp_ilsevandenbergaa',
            name: 'Ilse',
            role: 'member',
            since: '2026-01-01T00:00:00Z',
            ways: null,
          },
        ],
      },
      nl,
    );
    expect(list.map((p) => p.label)).toEqual(['Ilse', 'Wil (jij)']);
    expect(list[0]?.roleLine).toContain('nu');
  });
});
