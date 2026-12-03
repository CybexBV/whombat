# The house service (`whombat-house`)

Whombat House's own program on the box: native integrations (Hue, Shelly, HomeWizard, ESPHome, KNX, Nibe, …) and,
later, the house automations that run while the server is down. Plan: `docs/house/plan.md` ("The house service",
"Integrations"); decisions: `docs/decisions/house.md`.

- `src/integrations/integration.ts`: the one shape every integration has. Each integration lives in its own folder
  (`src/integrations/<id>/`) with its client, its mapping to the house model, its setup steps, recorded-reply tests
  (`src/integrations/testing.ts`) and a `NOTICE.md` crediting what it learned from.
- `src/integrations/index.ts`: every integration compiled in; nothing is loaded at run time.
- The setup steps and found things that cross to the server and the apps are Zod in `@whombat/core`
  (`packages/core/src/domain/house-native.ts`).
