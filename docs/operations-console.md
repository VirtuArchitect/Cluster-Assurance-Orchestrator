# Operations console

The default theme is light, including the sidebar. An explicitly selected dark theme is retained in this browser. Dark mode uses Windows neutral charcoal layers.

## Start a shift

1. Read the compact status strip. Worker availability, collection coverage, transport configuration and notification delivery are separate.
2. If visibility is lost, review Connections first for authentication/authorization problems, or Collection Diagnostics for other failed probes. A failed recent attempt does not refresh successful evidence.
3. Review the shared Action Queue. Current and last-known unresolved source alerts remain visible; monitoring failures and recovery follow-ups have separate labels. Source severity is not confirmed business impact.
4. Open an incident. Overview gives the immediate action and observation age; Checks gives observed versus expected evidence; Runbook contains guided investigation; Timeline and Evidence preserve provenance.
5. Use Handoff to record local ownership, investigation status, next update, change/support reference and validation checks. Never enter credentials or sensitive raw logs.

## Status meanings

- Service condition: source-reported critical/warning or unknown. A successful inventory request is not infrastructure health.
- Collection: current, partial/failed, stale or not collected. Known HTTP 401/403 failures are access incidents; they do not prove a cluster fault.
- Last attempt: when requests ran, even if they failed. Last successful collection: the last recorded complete response set. Older runs without this metadata show Not recorded until a complete new collection establishes it.
- Transport: strict TLS configuration is reported separately from API authentication and completeness.
- Notifications OFF: no active destination, not successful delivery. Receiver acceptance, when recorded, is not human acknowledgement.
- A grey source-posture bar segment means unknown/unmonitored; green means no critical/warning alerts in fresh complete source evidence, not independently verified cluster health.

## Local workflow and safety

Handoff data and its append-only audit history are stored in the shared monitoring-control SQLite database on the evidence volume. Concurrent saves use revisions; reload saved handoff before retrying a conflict. Viewers can read; roles with read-only collection permission can update this local workflow. This permission never enables Prism mutations.

RECOVERY_VERIFIED requires explicit source resolution, fresh complete PE/PC feeds and every operator validation checkbox. For A200335 it also requires fresh, successful deployment/precheck task evidence with no confirmed blocker. Missing, stale, future-dated or failed checks prevent verification. Local sign-off becomes historical when source evidence ages and does not close Prism alerts.

All PE/PC checks remain read-only. No SSH, NCC, VM resizing, service restart, network change or Prism acknowledgement/resolution is introduced.

## Page guide

- Dashboard: overall priorities and visibility gaps.
- Action Queue: the same shared priorities for investigation.
- Infrastructure: source identities, roles, versions and inventory availability.
- Collection Runs: inventory attempts, outcomes and successful-evidence timestamps.
- Monitoring Status: worker, source failures, last complete collection and delivery state.
- Collection Diagnostics: grouped access incidents and failed/successful probe totals.
- Schedules: expected occurrences, recorded completions and execution gaps. Scheduled inventory jobs and continuous worker polling are distinct. A preview is not execution evidence.
- Evidence: completeness first, then recorded hashes and retention metadata.
- Settings: saved configuration and manual tests, with actual collection failures taking precedence over stale READY tests.

## Verification boundaries

Test authentication failure, partial coverage, stale/future timestamps, retained unresolved observations, resolved-but-unverified recovery, disabled delivery and concurrent local handoff updates. Check light/dark sidebars and keyboard focus at desktop and narrow widths. A GUI review is not a full accessibility, scale, HA or production-readiness certification.
