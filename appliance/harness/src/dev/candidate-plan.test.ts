import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { frozen, parseArgs, unfrozenStage } from './candidate.ts';
import {
  appendSection,
  type BuiltRelease,
  betaBuilds,
  cloudPinned,
  controlSpeaks,
  deployArgs,
  githubPublishArgs,
  healthContracts,
  hostBuildFor,
  hostedPlan,
  hostedWords,
  memoryHighFor,
  newestOnBeta,
  nextProdId,
  parseCloudPlan,
  releasesTarget,
  vendoredContracts,
  WEB_PATHS,
  webBuildCommit,
  webDecision,
} from './candidate-plan.ts';

const OLD = 'dd3d564156a1ea4154ec79d48db43597e5b78132';
const NEW = '272918ff73f9864856366a09799de3f82be932df';
const NOW = new Date('2026-10-19T06:29:25Z');

describe('the contracts', () => {
  it('reads the contracts Whombat vendors', () => {
    const pkg = JSON.stringify({
      dependencies: { '@whombat/core': 'file:vendor/whombat-contracts/0.93.0/whombat-core-0.93.0.tgz' },
    });
    expect(vendoredContracts(pkg)).toBe('0.93.0');
    expect(() => vendoredContracts('{}')).toThrow();
  });
});

describe('the releases runbook', () => {
  it('puts the releases runbook’s new section at its end', () => {
    const rb = '# Releases\n\n### whombat-20261120.1: candidate 0.282.0\n\ntext\n\n';
    const out = appendSection(rb, '### whombat-20261120.2: candidate 0.282.1\n\nnew\n');
    expect(out.indexOf('20261120.1')).toBeLessThan(out.indexOf('20261120.2'));
    expect(out.endsWith('new\n')).toBe(true);
    expect(appendSection('# Releases', '### s')).toBe('# Releases\n\n### s\n');
  });
});

describe('ids', () => {
  it('takes the next production id of the day', () => {
    expect(nextProdId(['whombat-20261018.18', 'whombat-dev-20261018.40', 'whombat-20260928.902'], NOW)).toBe(
      'whombat-20261019.1',
    );
    expect(nextProdId(['whombat-20261019.1', 'whombat-20261019.3'], NOW)).toBe('whombat-20261019.4');
    // ONE-04: one family with today's whombat-dev- ids (Home moves from whombat-dev-… to whombat-… and never back).
    expect(nextProdId(['whombat-20261019.2', 'whombat-dev-20261019.9'], NOW)).toBe('whombat-20261019.10');
  });
});

describe('Beta and production (ONE-01, ONE-19)', () => {
  it('needs the publisher’s clone and token before anything starts', () => {
    expect(releasesTarget({ WHOMBAT_RELEASES_DIR: '/srv/releases', WHOMBAT_RELEASES_TOKEN: 't' })).toEqual({
      dir: '/srv/releases',
    });
    expect(() => releasesTarget({})).toThrow(/WHOMBAT_RELEASES_DIR.*WHOMBAT_RELEASES_TOKEN.*releases\.env/);
    expect(() => releasesTarget({ WHOMBAT_RELEASES_DIR: '/srv/releases' })).toThrow(/WHOMBAT_RELEASES_TOKEN/);
    expect(githubPublishArgs('/srv/releases', '/b/whombat-20261120.1/release')).toEqual([
      'gh-publish',
      '--dir',
      '/srv/releases',
      '--release-dir',
      '/b/whombat-20261120.1/release',
    ]);
  });

  it('says the options that went with DEV are gone', () => {
    expect(() => parseArgs(['--what', 'x', '--github'], {})).toThrow(/went with DEV/);
    expect(() => parseArgs(['--what', 'x', '--no-rollout'], {})).toThrow(/Beta has no rollouts/);
  });

  it('says the options that named a commit of another repository are gone, and what replaced each', () => {
    expect(() => parseArgs(['--what', 'x', '--whombat', 'abc1234'], {})).toThrow(/ships origin\/main/);
    expect(() => parseArgs(['--what', 'x', '--hosts', 'd2098f2'], {})).toThrow(/signs the agents/);
    expect(() => parseArgs(['--what', 'x', '--reuse-host', 'whombat-20261019.6'], {})).toThrow(
      /--host forces/,
    );
  });

  it('reads the commit production’s account site was built from', () => {
    expect(webBuildCommit(JSON.stringify({ version: '3.132.0', build: '3.132.0+43a0982' }))).toBe('43a0982');
    expect(webBuildCommit(JSON.stringify({ version: '3.132.0', build: '3.132.0' }))).toBeNull();
    expect(webBuildCommit('<html>')).toBeNull();
    expect(webBuildCommit(null)).toBeNull();
  });

  it('deploys the account site when its paths moved, or when production’s is unknown', () => {
    const rev = '43a09823ffffffffffffffffffffffffffffffff';
    expect(webDecision({ deployed: '43a0982', rev, changed: null })).toMatchObject({ deploy: false });
    expect(webDecision({ deployed: '1111111', rev, changed: false })).toMatchObject({ deploy: false });
    expect(webDecision({ deployed: '1111111', rev, changed: true })).toMatchObject({
      deploy: true,
      why: expect.stringMatching(/changed since Whombat 1111111/),
    });
    expect(webDecision({ deployed: '1111111', rev, changed: null })).toMatchObject({ deploy: true });
    expect(webDecision({ deployed: null, rev, changed: null })).toMatchObject({ deploy: true });
    expect(WEB_PATHS).toContain('apps/web');
    expect(WEB_PATHS).toContain('packages');
  });

  it('refuses to ship ahead of control: the release and site need contracts control must speak (R2 A11)', () => {
    expect(controlSpeaks({ needed: '4.7.0', control: '4.7.0', from: 'production control' })).toBeNull();
    expect(controlSpeaks({ needed: '4.7.0', control: '4.8.0', from: 'production control' })).toBeNull();
    expect(controlSpeaks({ needed: '4.8.0', control: '4.7.0', from: 'production control' })).toMatch(
      /production control speaks contracts 4\.7\.0, older than the 4\.8\.0.*--cloud/,
    );
    expect(controlSpeaks({ needed: '4.8.0', control: null, from: 'production control' })).toMatch(
      /says no contracts/,
    );
    expect(healthContracts('{"ok":true,"env":"prod","version":"12e8db0f97df","contracts":"4.0.0"}')).toBe(
      '4.0.0',
    );
    expect(healthContracts('{"ok":true}')).toBeNull();
    expect(healthContracts('<html>')).toBeNull();
    expect(healthContracts(null)).toBeNull();
  });

  it('deploys control first, then the relay, then the account site and its embed; a stopped run’s are left out', () => {
    const web = { deploy: true, why: 'w' };
    const cloud = {
      rev: 'a'.repeat(40),
      plan: parseCloudPlan(
        'control deploy 111111111111 control/ changed\nrelay deploy 222222222222 relay/ changed\n',
      ),
    };
    const plan = hostedPlan({ cloud, whombatRev: 'c'.repeat(40), web });
    expect(plan.map((h) => h.part)).toEqual(['control', 'relay', 'web', 'embed']);
    expect(plan[0]?.why).toBe('control/ changed');
    expect(deployArgs(plan[0] as never)).toEqual(['control', 'a'.repeat(40)]);
    expect(deployArgs(plan[1] as never)).toEqual(['relay', 'a'.repeat(40)]);
    expect(hostedPlan({ cloud: null, whombatRev: 'c', web: { deploy: false, why: '' } })).toEqual([]);
    const done = plan.slice(0, 2);
    expect(hostedPlan({ cloud, whombatRev: 'c'.repeat(40), web, done }).map((h) => h.part)).toEqual([
      'web',
      'embed',
    ]);
    expect(hostedWords([])).toMatch(/nothing hosted deployed/);
    expect(hostedWords(plan)).toMatch(
      /whombat-cloud.*dump first.*control at `aaaaaaaaaaaa`, relay at `aaaaaaaaaaaa`/,
    );
  });
});

describe('control and the relay from one whombat-cloud commit (--cloud)', () => {
  const REV = 'c10d'.repeat(10);
  const LIVE = '0a9eb3ab16f4';
  const lines = (control: string, relay: string) =>
    parseCloudPlan(`control ${control} ${LIVE} c-why\nrelay ${relay} fae185340f70 r-why\n`);

  it('reads deploy.sh plan: one line a part, and refuses anything less', () => {
    expect(lines('deploy', 'keep')).toEqual([
      { part: 'control', verdict: 'deploy', live: LIVE, why: 'c-why' },
      { part: 'relay', verdict: 'keep', live: 'fae185340f70', why: 'r-why' },
    ]);
    expect(() => parseCloudPlan('control deploy x why\n')).toThrow(/nothing usable about relay/);
    expect(() => parseCloudPlan('')).toThrow(/control and relay/);
    expect(() => parseCloudPlan('control maybe x why\nrelay keep y why\n')).toThrow(/control/);
  });

  it('deploys only the part whose folder changed', () => {
    const only = (control: string, relay: string) =>
      hostedPlan({
        cloud: { rev: REV, plan: lines(control, relay) },
        whombatRev: 'w',
        web: { deploy: false, why: '' },
      }).map((h) => h.part);
    expect(only('deploy', 'keep')).toEqual(['control']);
    expect(only('keep', 'deploy')).toEqual(['relay']);
    expect(only('keep', 'keep')).toEqual([]);
    // Production runs that commit already (a run that stopped after deploying it): nothing to do again.
    expect(only('same', 'deploy')).toEqual(['relay']);
  });

  it('pins the commit for a part that moves to it, and leaves a part that stays', () => {
    expect(cloudPinned(lines('deploy', 'keep'))).toEqual(['control']);
    expect(cloudPinned(lines('same', 'deploy'))).toEqual(['control', 'relay']);
    expect(cloudPinned(lines('keep', 'keep'))).toEqual([]);
  });

  it('takes --cloud, and says so to the options it replaced', () => {
    expect(parseArgs(['--what', 'x', '--cloud', 'c10dc10'], {}).cloud).toBe('c10dc10');
    expect(parseArgs(['--what', 'x'], {}).cloud).toBeNull();
    expect(() => parseArgs(['--what', 'x', '--cloud'], {})).toThrow(/--cloud needs a value/);
    expect(() => parseArgs(['--what', 'x', '--api', 'b2a1c0f'], {})).toThrow(/--cloud <a commit/);
    expect(() => parseArgs(['--what', 'x', '--relay', 'd00rc0f'], {})).toThrow(/--cloud <a commit/);
  });
});

describe('the host release (--host)', () => {
  it('takes --host to force a host release, --version and --minor', () => {
    expect(parseArgs(['--what', 'x', '--host'], {}).host).toBe(true);
    expect(parseArgs(['--what', 'x'], {})).toMatchObject({ host: false, version: null, minor: false });
    expect(parseArgs(['--what', 'x', '--version', '0.284.3', '--minor'], {})).toMatchObject({
      version: '0.284.3',
      minor: true,
    });
    expect(() => parseArgs(['--what', 'x', '--version', 'v1'], {})).toThrow(/x\.y\.z/);
  });

  const built = (id: string, host: string, candidate: string, whombatRev = NEW): BuiltRelease => ({
    id,
    env: 'prod',
    twin: null,
    whombatRev,
    host,
    candidate,
  });
  const all = [
    built('whombat-20261019.6', 'whombat-20261019.6', '0.102.5', OLD),
    built('whombat-20261019.16', 'whombat-20261019.6', '0.109.0'),
    // A PROD release of before ONE-02 with its DEV twin, which Beta carried.
    { ...built('whombat-20261019.3', 'whombat-20261019.3', '0.101.0', OLD), twin: 'whombat-dev-20261019.3' },
  ];

  it('reuses the host of Beta’s newest release when it is a build of the image here', () => {
    const beta = ['whombat-dev-20261019.3', 'whombat-20261019.6', 'whombat-20261019.16', 'x'];
    expect(newestOnBeta(beta)).toBe('whombat-20261019.16');
    // One family (ONE-04): a DEV twin of a later number is newer.
    expect(newestOnBeta(['whombat-20261019.6', 'whombat-dev-20261019.9'])).toBe('whombat-dev-20261019.9');
    expect(newestOnBeta(['nothing'])).toBeNull();
    const { on, host } = betaBuilds(all, newestOnBeta(beta));
    expect(on?.id).toBe('whombat-20261019.16');
    expect(on?.host).toBe('whombat-20261019.6');
    expect(host?.candidate).toBe('0.102.5');
    expect(betaBuilds(all, 'whombat-20261019.6').host?.id).toBe('whombat-20261019.6');
    // Beta's newest is a DEV twin (the first release of the one image) or a build from elsewhere: a host release.
    expect(betaBuilds(all, 'whombat-dev-20261019.3')).toEqual({ on: null, host: null });
    expect(betaBuilds(all, 'whombat-20261001.1')).toEqual({ on: null, host: null });
    expect(betaBuilds(all, null)).toEqual({ on: null, host: null });
    // Hermes comes from the real host's Whombat pin, even when the runtime already has the requested commit.
    expect(hostBuildFor(all, 'whombat-20261019.16')?.whombatRev).toBe(OLD);
    expect(hostBuildFor(all, 'whombat-20261019.6')?.whombatRev).toBe(OLD);
    expect(hostBuildFor(all, 'unknown')).toBeNull();
  });
});

describe('the scopes its commands run in', () => {
  it('caps what reads many files, and leaves what works in a container or a unit', () => {
    expect(memoryHighFor('tar', {})).toBe('1G');
    expect(memoryHighFor('git', {})).toBe('1G');
    expect(memoryHighFor('nix', {})).toBe('4G');
    expect(memoryHighFor('pnpm', {})).toBe('4G');
    expect(memoryHighFor('node', {})).toBe('4G');
    expect(memoryHighFor('/home/me/Code/.wt/x/dev/sign-agents', {})).toBe('4G');
    expect(memoryHighFor('/home/me/Code/.wt/x/release/ship', {})).toBe('8G');
    for (const cmd of ['docker', 'systemctl', '/home/me/Services/whombat-appliance-dev/dev/status'])
      expect(memoryHighFor(cmd, {})).toBeNull();
  });

  it('takes the caps from the environment', () => {
    const env = { WB_MEMORY_HIGH_FILES: '512M', WB_MEMORY_HIGH_BUILD: '6G', WB_MEMORY_HIGH_SHIP: '12G' };
    expect(memoryHighFor('tar', env)).toBe('512M');
    expect(memoryHighFor('nix', env)).toBe('6G');
    expect(memoryHighFor('release/ship', env)).toBe('12G');
    expect(memoryHighFor('git', { WB_MEMORY_HIGH_FILES: '' })).toBe('1G');
  });
});

describe('the freeze and a run that stopped', () => {
  it('refuses candidates while the freeze is on, and says how to lift it', () => {
    const home = mkdtempSync(join(tmpdir(), 'freeze-'));
    const file = join(home, 'freeze');
    const e = { WHOMBAT_CANDIDATE_FREEZE: file };
    expect(frozen({ dryRun: false }, e, home)).toBeNull();
    writeFileSync(file, 'the key ceremony, 2026-11-20\n');
    const msg = frozen({ dryRun: false }, e, home);
    expect(msg).toContain('the key ceremony, 2026-11-20');
    expect(msg).toContain(`rm ${file}`);
    expect(frozen({ dryRun: true }, e, home)).toBeNull();
    // The default place, for every session on the machine.
    expect(frozen({ dryRun: false }, {}, home)).toBeNull();
  });

  it('checks the freeze again right before it publishes or deploys: one set while the run built stops it there', async () => {
    const home = mkdtempSync(join(tmpdir(), 'freeze-'));
    const file = join(home, 'freeze');
    const e = { WHOMBAT_CANDIDATE_FREEZE: file };
    let published = 0;
    const publish = async () => ++published;
    await unfrozenStage({ dryRun: false }, 'beta', publish, e, home);
    expect(published).toBe(1);
    writeFileSync(file, 'the key ceremony, 2026-11-20\n');
    await expect(unfrozenStage({ dryRun: false }, 'beta', publish, e, home)).rejects.toThrow(
      /came while this run was under way.*the key ceremony, 2026-11-20/,
    );
    expect(published).toBe(1);
  });
});
