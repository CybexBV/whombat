# Runbook: Prove Home Assistant Token Hand-Over on a Throwaway Container

This runbook proves that Home API 2.4's `ha.handOver` minting sequence (`auth/refresh_tokens` + `auth/long_lived_access_token`, named `Whombat Home · <home>`, lifespan 3650 days, icon `mdi:paw`) works against a real Home Assistant instance for all three Whombat Home Assistant sign-in methods (`password`, `token`, and `ha_oauth`), verifies non-admin refusal, and exercises the pasted-key fallback whenever a sign-in cannot mint.

No production Home Assistant is touched, and no raw tokens are written to disk or printed.

## Prerequisites

- A compute host with Docker and the leased resource wrapper (`agent-resource`, or `beast-resource` when running on the compute host)
- Node 24 and pnpm in this repository checkout

## 1. Launch a throwaway Home Assistant container under a lease

Run the container inside a bounded lease (`--ttl 1h --disposable-data`) so it and its temporary config folder are torn down automatically on exit:

```sh
agent-resource run --task "ha-handover-proof" --ttl 1h --disposable-data -- bash -euo pipefail -c '
  mkdir -p "$AGENT_RESOURCE_WORKSPACE/ha-config"
  agent-resource docker-run \
    --name "ha-handover-proof-$$" \
    -d \
    -p 127.0.0.1:18123:8123 \
    -v "$AGENT_RESOURCE_WORKSPACE/ha-config:/config" \
    ghcr.io/home-assistant/home-assistant:stable

  # Wait until Home Assistant answers on /api/onboarding (up to 90s).
  for i in $(seq 1 90); do
    if curl -fsS http://127.0.0.1:18123/api/onboarding >/dev/null 2>&1; then
      break
    fi
    sleep 1
  done

  pnpm exec tsx scripts/home-ha-handover-proof.ts \
    --url http://127.0.0.1:18123 \
    --home "Linden Lane" \
    --onboard
'
```

If running remotely on the compute host via `beast-resource`, wrap the same command with `beast-resource` so the container runs there and cleans up automatically when the command exits.

## 2. What the proof script verifies

1. **Fresh onboarding (`--onboard`):** Completes Home Assistant onboarding with a throwaway administrator (`whombat_admin`) and creates a second non-admin user (`whombat_guest`, group `system-users`).
2. **`password` sign-in (`signIn: 'token'`):** Runs Whombat's `provisionHomeAssistant` sequence (login flow -> short session -> mint `Whombat` long-lived token -> revoke short session), then opens a fresh WebSocket authenticated only with that long-lived token and runs `ha.handOver`'s minting calls (`auth/refresh_tokens` -> `auth/long_lived_access_token` named `Whombat Home · Linden Lane`). Confirms the newly minted key is distinct from Whombat's own token and authenticates `GET /api/` and WebSocket `auth_ok`.
3. **`token` sign-in (`signIn: 'token'`):** Simulates a manually created long-lived token pasted from Profile -> Security, opens a WebSocket authenticated only with that token, and runs `ha.handOver`'s minting calls (automatically choosing `Whombat Home · Linden Lane 2` without deleting the first token).
4. **`ha_oauth` sign-in (`signIn: 'ha_oauth'`):** Completes an OAuth login flow, runs a `grant_type=refresh_token` refresh at `/auth/token`, opens a WebSocket with the refreshed short-lived access token, and runs `ha.handOver`'s minting calls (`Whombat Home · Linden Lane 3`), then revokes the temporary OAuth refresh token.
5. **Non-admin refusal:** Authenticates as `whombat_guest` and confirms `auth/current_user` reports `is_admin: false` and `config_entries/get` returns `unauthorized` (`not_admin`), before any token is minted.
6. **Pasted-key fallback:** If Home Assistant refuses `auth/long_lived_access_token` for any sign-in method (returning an error code that `ha.handOver` maps to `{ code: 'home_assistant', problem: 'refused' }`), the script verifies that a manually created long-lived token directly authenticates `GET /api/` and WebSocket `auth_ok` as an administrator, which the app sends straight to the Home box via `homeAssistant.set`.

## 3. Expected output

Each of the three admin sign-in methods reports `minted=true` with distinct suffixed token names (`Whombat Home · Linden Lane`, `… 2`, `… 3`) and `fresh key works (HA <version>, admin=true)` (or, if a Home Assistant build disallows minting from a particular sign-in, `mint refused (...): maps to home_assistant/refused` with `pasted key verified`). The `non-admin user` row reports `is_admin=false, config_entries/get=unauthorized (expected unauthorized=true)`.

## 4. Cleanup verification

`agent-resource run` removes the container and `$AGENT_RESOURCE_WORKSPACE` automatically on exit. When using an interactive lease (`agent-resource lease`), release it and confirm nothing remains:

```sh
agent-resource release <lease-id>
agent-resource check <lease-id>
```
