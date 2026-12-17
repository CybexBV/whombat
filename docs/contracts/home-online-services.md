# Home API 2.35: online accounts and the maintenance review

Home API 2.35 lets the owner keep a Home box's online accounts, read only, and lets owners and admins read the
maintenance jobs Bring in found, judged by what a resident would notice. The code is in `@whombat/home-api/v2`:

- `online` and `online.set` (`v2/online-services.ts`).
- `migration.maintenance` and `migration.maintenance.confirm` (`v2/maintenance-review.ts`).
- Examples in a made-up home are in `v2/media-examples.ts`.

Refusals are answers of the calls, so 2.35 adds no error code and no live message. Below 2.35 the four calls are
`unknown_call`.

## Who may ask what

| Call | Who | Routes | Changes |
|---|---|---|---|
| `online` | the owner | home network, own Link | nothing |
| `online.set` | the owner | home network, own Link | home records |
| `migration.maintenance` | owners and admins | any | nothing |
| `migration.maintenance.confirm` | the owner | home network, own Link | home records |

A linked Whombat's screen or assistant asks none of them. A call by a route not listed is answered `refused` with
`route`, and nothing is read or changed. `onlineView` and `maintenanceView` say the same for apps.

## Online accounts

An account is one sign-in of the owner with one provider (`home_connect` in 2.35), known by a reference the Home box
made (`oa_…`). No answer carries a token, a client id or secret, a sign-in code, a provider's address or a vendor's
appliance id, and no input takes one.

`online` answers the box-wide switch (`on`), the accounts, the providers with the scopes a Home box of 2.35 asks for
and how the owner signs in (`signIn`), and the `revision` of what the owner set. It changes with every owner's change
and never with a read. An account row has the owner's label, its status, whether it is switched on, the scopes asked
for, granted (of those asked for) and `unused` (granted beyond them, never used), when consent ends, when it was signed
in, whether and by whom it was revoked, its last failure (code, since, count and when the next read may be), its
budget (`perDay`, `perMinute`, `usedToday`), its last success and its appliances. Stored accounts that can't be read
answer `unreadable`: nothing is read online and no change is taken until they are repaired.

Status, most important first: `revoked`, `off`, `expired` (consent ended), `needs_sign_in`, `scope_missing`,
`no_egress` (the box allows no connection out), `over_quota`, `provider_down`, `active`. An account switched off is
`off` or `revoked`; `active` needs a sign-in.

An appliance row has its reference (`oap_…`), kind, whether the provider can reach it, its operation, door and its own
remote-control, remote-start and by-hand switches, how many fields it reported that the Home box doesn't read yet,
when it was observed and whether that stands for now (`fresh`, at most 30 minutes). One the provider can't reach has
no state and is never fresh.

`online.set` takes one change at the revision seen: `switch` the box-wide switch; `create` an account (switched off,
not signed in) with its label, scopes, consent days (1 to 365, 90 when left out) and budget (300 a day and 6
a minute when left out, at most 500 and 20); `enable` an account on or off; `renew` consent for 1 to 365 days from now; `revoke` (reads stop at once and
the secret is deleted; the account stays listed); and `forget` a revoked account. It answers `done` with the new
revision and the account, or `refused`: `stale`, `unreadable`, `scope_not_offered` (`settings` and `control` are never
asked for in 2.35, and are refused rather than dropped), `too_many` (8 accounts), `unknown_account`, `revoked`
(switching on or renewing a revoked account) or `not_revoked` (forgetting one in use). `onlineSetRefusal` maps the
registry's reasons to these.

**Sign-in is not offered.** A Home box of 2.35 can't complete a sign-in by itself: the box allows drivers no connection
out, and its transport reaches only the provider's documented reads and token refresh. Every provider says
`signIn: 'not_offered'`, an account switched on without a sign-in says `needs_sign_in`, and nothing claims to be
signed in. A later minor adds a sign-in when the box can do it with the secret staying in the drivers' vault.

## The maintenance review

`migration.maintenance` pages through the originals with maintenance steps (64 a page, at most 2,000 listed, the rest
counted), with the review's `revision` and rules' `version`, `totals` and the steps a bound left unvisited
(`skipped`). Every source is counted once: `maintenance + notMaintenance + unjudged = sources` and
`obsolete + homeFeature + stays + mixed = maintenance`. Before anything was brought in it answers `none`.

A row is an automation by the ledger's original (`lo_…`) or a script by the ledger's part (`lp_…`), with its name, its
enabled state as it was, its `outcome` (`obsolete`, `home_feature`, `stays`, or `mixed` when it also does other things
or its walk was cut short), its strongest maintenance outcome, its effects, up to 32 steps (`moreSteps` counts the
rest), `needsOwner` and when the owner confirmed it. A step has its place among the original's steps, its service
(only the domain for code: `shell_command.*`), its effect, its outcome and a reason code whose effect and outcome it
must match (`MAINTENANCE_REASON_TERMS`). No value, entity, template, file or Home Assistant id is copied.

An `obsolete` or `home_feature` job earns no credit until the owner confirms it; one that `stays` needs nothing.
`migration.maintenance.confirm` names the revision seen, the reference and `confirm` (or `false` to withdraw). It
answers `done` with the new revision and the row, or `refused`: `stale`, `none`, `unknown_original`, `stays` or
`feature_off` (a job that leans on the Home box's backups while they are off). Confirming switches, deletes, translates
and runs nothing.
