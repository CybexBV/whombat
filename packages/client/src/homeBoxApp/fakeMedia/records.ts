import {
  type HomeRoute,
  type MaintenanceConfirmInput,
  type MaintenanceConfirmOutput,
  MaintenanceOutput,
  maintenanceRouteAllowed,
  ONLINE_ACCOUNTS_MAX,
  ONLINE_CONSENT_DAYS_DEFAULT,
  ONLINE_OFFERED_SCOPES,
  ONLINE_PER_DAY_DEFAULT,
  ONLINE_PER_MINUTE_DEFAULT,
  type OnlineAccountRow,
  OnlineOutput,
  type OnlineSetInput,
  type OnlineSetOutput,
  type OnlineSetRefusal,
  onlineRouteAllowed,
} from '@whombat/home-api/v2';
import { MEDIA_CALL_EXAMPLES, MEDIA_REFS } from '@whombat/home-api/v2/examples';

export function createAccounts(now: () => string) {
  const page = OnlineOutput.parse(MEDIA_CALL_EXAMPLES.online.output);
  if (page.status !== 'accounts') throw Error('missing demo accounts');
  const { accounts, providers } = page;
  let revision: string = page.revision;
  let sequence = 0;
  let on = false;
  const until = (days: number) => new Date(Date.parse(now()) + days * 86400000).toISOString();
  // Restored records show the last outage and a spent budget. No credentials were restored.
  const kitchen = accounts[0];
  if (!kitchen) throw Error('missing demo kitchen');
  const budgetDay = new Date(now()).toISOString().slice(0, 10);
  const since = new Date(Date.parse(now()) - 3600000).toISOString();
  kitchen.consentUntil = until(90);
  kitchen.failure = { code: 'unreachable', count: 2, since, retryAt: null };
  kitchen.appliances = [
    {
      appliance: MEDIA_REFS.dishwasher,
      kind: 'dishwasher',
      connected: false,
      operation: null,
      door: null,
      remoteControl: null,
      remoteStart: null,
      localControl: null,
      unsupported: 0,
      observed: since,
      fresh: false,
    },
  ];
  accounts.push({
    ...kitchen,
    account: 'oa_000000000000000a',
    label: 'Laundry',
    failure: { code: 'rate_limited', count: 1, since, retryAt: null },
    quota: { perDay: 10, perMinute: 2, usedToday: 10 },
    appliances: [],
  });
  function row(a: OnlineAccountRow): OnlineAccountRow {
    const status = a.revoked
      ? 'revoked'
      : !a.on
        ? 'off'
        : Date.parse(a.consentUntil) <= Date.parse(now())
          ? 'expired'
          : 'needs_sign_in';
    const quota = new Date(now()).toISOString().startsWith(budgetDay)
      ? a.quota
      : { ...a.quota, usedToday: 0 };
    return { ...a, status, quota };
  }
  function read(route: HomeRoute): OnlineOutput {
    if (!onlineRouteAllowed(route)) return { status: 'refused', why: 'route' };
    return { status: 'accounts', revision, on, providers, accounts: accounts.map(row) };
  }
  function set(input: OnlineSetInput, route: HomeRoute): OnlineSetOutput {
    if (!onlineRouteAllowed(route)) return { status: 'refused', why: 'route', revision: null };
    const refuse = (why: OnlineSetRefusal): OnlineSetOutput => ({ status: 'refused', why, revision });
    if (revision !== input.revision) return refuse('stale');
    let account: OnlineAccountRow | null = null;
    if (input.action === 'switch') on = input.on;
    else if (input.action === 'create') {
      if (input.scopes.some((s) => !ONLINE_OFFERED_SCOPES.some((offered) => offered === s)))
        return refuse('scope_not_offered');
      if (accounts.length >= ONLINE_ACCOUNTS_MAX) return refuse('too_many');
      account = {
        account: `oa_${(sequence + 16).toString(16).padStart(16, '0')}`,
        label: input.label,
        provider: input.provider,
        requested: input.scopes,
        granted: [],
        unused: [],
        revoked: null,
        on: false,
        status: 'off',
        signedIn: null,
        consentUntil: until(input.consentDays ?? ONLINE_CONSENT_DAYS_DEFAULT),
        lastSuccess: null,
        failure: null,
        appliances: [],
        quota: {
          perDay: input.perDay ?? ONLINE_PER_DAY_DEFAULT,
          perMinute: input.perMinute ?? ONLINE_PER_MINUTE_DEFAULT,
          usedToday: 0,
        },
      };
      accounts.push(account);
    } else {
      const found = accounts.find((a) => a.account === input.account);
      if (!found) return refuse('unknown_account');
      account = found;
      if (input.action === 'forget') {
        if (!found.revoked) return refuse('not_revoked');
        accounts.splice(accounts.indexOf(found), 1);
        account = null;
      } else if (found.revoked) return refuse('revoked');
      else if (input.action === 'enable') found.on = input.on;
      else if (input.action === 'renew') found.consentUntil = until(input.days);
      else {
        found.on = false;
        found.revoked = { at: now(), by: 'owner' };
      }
    }
    revision = (++sequence).toString(16).padStart(32, '0');
    return { status: 'done', revision, account: account ? row(account) : null };
  }
  return { read, set };
}

export function createMaintenance(now: () => string, imported: () => boolean, backupsOn: () => boolean) {
  function seed() {
    const page = MaintenanceOutput.parse(MEDIA_CALL_EXAMPLES['migration.maintenance'].output);
    if (page.status !== 'review') throw Error('missing demo review');
    return page;
  }
  let page = seed();
  function reset() {
    page = { ...seed(), revision: page.revision + 1 };
  }
  function read(after?: string): MaintenanceOutput {
    if (!imported()) return { status: 'none' };
    return after ? { ...page, rows: [] } : page;
  }
  function confirm(input: MaintenanceConfirmInput, route: HomeRoute): MaintenanceConfirmOutput {
    if (!maintenanceRouteAllowed('migration.maintenance.confirm', route))
      return { status: 'refused', why: 'route', revision: null };
    if (!imported()) return { status: 'refused', why: 'none', revision: null };
    const { revision } = page;
    if (input.revision !== revision) return { status: 'refused', why: 'stale', revision };
    const row = page.rows.find((r) => r.ref === input.ref);
    if (!row) return { status: 'refused', why: 'unknown_original', revision };
    if (!row.needsOwner) return { status: 'refused', why: 'stays', revision };
    if (input.confirm && row.effects.includes('backup_made') && !backupsOn())
      return { status: 'refused', why: 'feature_off', revision };
    row.confirmed = input.confirm ? { at: now() } : null;
    page.totals.confirmed = page.rows.filter((r) => r.confirmed).length;
    return { status: 'done', revision: ++page.revision, row };
  }
  return { reset, read, confirm };
}
