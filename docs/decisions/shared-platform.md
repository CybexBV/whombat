# Shared platform

| # | Decision | Why |
|---|---|---|
| PLT-01 | Whombat and Home share code at build time. Each keeps its own installation, identity, release channel, signing roots and local permissions. | A home must work without the assistant. A release of either must work with older apps and the other product switched off. |
| PLT-02 | Share hardware facts and pure conversions. Connections on Whombat and drivers on Home keep their own device IDs, polling rates, limits and command checks. | A physical register means the same thing on both boxes. A reading gives no permission to control a device. |
| PLT-03 | A module owns its table operations. The caller passes its transaction to operations that must commit together. | Moving code into a module must preserve one writer, rollback, event order and audit records. |
| PLT-04 | Define which reads may be kept offline in the shared client. The app supplies storage scoped to its account and box, and rechecks saved data on load. A temporary outage can keep an already saved answer. A refusal removes it immediately, even when a pending change prevents a new save. | An app update must not expose a previously saved read that is now excluded. |
| PLT-05 | Box Link builds and validates push requests for both boxes. Each box chooses its recipients and whether previews or urgent delivery are allowed. | Sharing a delivery format gives neither box access to the other's accounts or phone registrations. |
| PLT-06 | The optional [combined installer](../../appliance/docs/runbooks/install-combined.md) runs each product in its own virtual machine on a wired host. Each has a dedicated volume, network address, boot settings and resource budget. | Home must keep working through assistant load, restarts and upgrades. A physical shutdown affects both. Existing standalone disks keep their own layout. |

The [migration plan](../platform/plan.md) describes the release order and the evidence required before removing an implementation.
