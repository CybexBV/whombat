# Home API 2.35 and 2.42: online accounts, signing in and the maintenance review

Home API 2.35 lets the owner keep a Home box's online accounts, read only, and lets owners and admins read the
maintenance jobs Bring in found, judged by what a resident would notice. Home API 2.42 lets the owner sign an account
in with its provider, at home, where the operator configured that provider's sign-in. The code is in
`@whombat/home-api/v2`:

- `online` and `online.set` (`v2/online-services.ts`).
- `online.signIn` (`v2/online-sign-in.ts`), from 2.42.
- `migration.maintenance` and `migration.maintenance.confirm` (`v2/maintenance-review.ts`).
- Examples in a made-up home are in `v2/media-examples.ts` and `v2/online-sign-in-examples.ts`.

Refusals are answers of the calls, so neither minor adds an error code or a live message. Below 2.35 the four calls of
2.35 are `unknown_call`; below 2.42 `online.signIn` is.

## Who may ask what

| Call | Who | Routes | Changes |
|---|---|---|---|
| `online` | the owner | home network, own Link | nothing |
| `online.set` | the owner | home network, own Link | home records |
| `online.signIn` | the owner | home network | home records |
| `migration.maintenance` | owners and admins | any | nothing |
| `migration.maintenance.confirm` | the owner | home network, own Link | home records |

A linked Whombat's screen or assistant asks none of them, and the box's root socket never answers `online.signIn`
for support (`onlineSignInForSupport`). A call by a route not listed is answered `refused` with `route`, and nothing is
read or changed. `onlineView`, `onlineSignInView` and `maintenanceView` say the same for apps.

## Online accounts

An account is one sign-in of the owner with one provider (`home_connect` in 2.35), known by a reference the Home box
made (`oa_…`). No answer carries a token, a client id or secret, a provider's device code, a provider's address or a
vendor's appliance id, and no input takes one. The one exception is a 2.42 sign-in's start answer, below: the short
code the owner types and the provider's public page to type it on.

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

**Sign-in at 2.35.** A Home box of 2.35 can't complete a sign-in by itself: the box allows drivers no connection out,
and its transport reaches only the provider's documented reads and token refresh. Every provider says
`signIn: 'not_offered'`, an account switched on without a sign-in says `needs_sign_in`, and nothing claims to be
signed in.

## Signing an account in (2.42)

`online.signIn` signs one account in with its provider by the provider's device authorization (the OAuth 2.0 device
flow, RFC 8628, as Home Connect documents it). The owner reads a short code on their phone, types it on the provider's
own page, and says yes there. The secret stays with the drivers.

**Off unless configured.** A Home box offers a provider's sign-in only when its operator configured it: an
`OnlineSignInSetting` naming the provider's exact public verification page. The page must be HTTPS on the provider's
documented host, under the path of its documented OAuth endpoints, with one plain last segment and no port, user,
query or fragment (`ONLINE_VERIFICATION_PAGES`: for Home Connect, `https://api.home-connect.com/security/oauth/…`).
With no setting, the default, and with a setting that isn't exactly allowed or two that disagree, the provider's
sign-in isn't offered. `online` then says `signIn: 'device'` for that provider, but only to an app at 2.42 or later on
the home network (`onlineSignInOffer`). Through the box's own Link, and to every app below 2.42, it stays
`not_offered` (`onlineWithoutSignIn` for the answers the box makes at its own minor).

**Start.** `{ action: 'start', revision, account, scopes }` names an existing account, the revision of `online` the
owner saw and the read scopes to ask for: exactly the account's own, `identify` and `monitor` at most. `settings` and
`control` aren't words it takes. The Home box checks, in this order, and refuses with the first that holds: `route`
(not the home network), `unreadable`, `stale` (anything changed since the revision), `unknown_account`, `revoked`,
`expired` (consent ended: renew it first), `scope_mismatch`, `not_offered` (no setting for the account's provider),
`off` (the box-wide switch), `no_egress` (no connection out to the provider), `too_often` (10 starts in the last hour).
An account switched off may be signed in, ready for when the owner switches it on. Then the box asks the provider for
a device authorization and answers either `failed` (the provider couldn't be reached, timed out, failed, rate limited
with `retryAt` when it said until when, rejected the request, or answered out of shape; nothing is pending), or
`started`: an opaque handle (`osi_…`), the account, provider and scopes, the user code, the verification page,
`expires` and `checkAfter`.

**The start answer is the only one with the code and the page.** The app shows them now and keeps them nowhere. The
page is exactly the configured one: a provider answer naming any other page, a device code that is missing or equals
the user code, a time under a minute or an interval over 60 seconds is a `bad_response` (`onlineSignInShown`). The
provider's `verification_uri_complete` is never read or shown: its documented example carries the device code. A
sign-in holds as long as the provider says, at most 15 minutes.

**Check.** `{ action: 'check', handle }` answers `pending` (not yet; check again after `checkAfter`, with why the last
ask got no answer: `unreachable`, `timeout`, `provider_error` or `rate_limited`), `signed_in` (the accounts' new
revision and the account as it is now, signed in, with what the provider granted recorded as 2.35 says) or `ended`
with why: `denied` (the owner said no at the provider), `expired`, `account_changed` (the account was revoked,
forgotten or its consent ended meanwhile), `not_offered` (the box-wide switch went off, the setting went or the
connection out closed), `rejected` (the provider refused the request), `bad_response` or `not_saved` (the box couldn't
keep the secret, so nothing was signed in). The box asks the provider's token endpoint at most once per check and never
before `checkAfter`: a check sooner answers `pending` without asking. `slow_down` adds 5 seconds to the interval, up
to 60; a rate limit waits as long as the provider says, never past the end (`onlineSignInAfterAsk`).

**Cancel.** `{ action: 'cancel', handle }` drops the sign-in and answers `cancelled`; nothing more is asked of the
provider for it.

**One handle, used once.** The handle is random and holds one sign-in of one account for the owner who started it.
Anyone else, including the box's root socket, hears `unknown_handle`. The Home box keeps one sign-in in memory.
A new start replaces it only when the request goes out to the provider. A refusal leaves the current handle usable.
After `signed_in`, `ended` or `cancelled`, the handle is unknown. A check or a cancel refuses only `route` or
`unknown_handle`, without a revision.

**Nothing by itself.** The box asks the provider only for the owner's start or check. Nothing polls in the background,
nothing is retried later and nothing is sent again by itself; a sign-in nobody checks runs out. No input takes a
client id, a secret, a device code, a user code or a page: the provider is the account's own and the page the
operator's.

The box's own checks are in the contract so every Home box makes them alike: `onlineSignInStartCheck`,
`onlineSignInHandleCheck`, `onlineSignInShown` and `onlineSignInAfterAsk`. `onlineSignInAnswers` tells an app whether
an answer belongs to the input it sent.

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
