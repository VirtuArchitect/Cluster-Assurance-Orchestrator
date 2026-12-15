import type { Collector, InventoryRun, HealthStatus, Observation } from "./main";
import type { MonitoringReport } from "./monitoring";

export function collectionEvidenceConfidence(input: { available: boolean; demo: boolean; failureCount: number; age: number | null; tls: string | null }) : { status: HealthStatus; label: string; detail: string } {
  if (!input.available) return { status: "UNKNOWN", label: "No evidence", detail: "Collect inventory to create saved evidence." };
  if (input.demo) return { status: "UNKNOWN", label: "Synthetic", detail: "Demo evidence only; Prism was not contacted." };
  if (input.failureCount) return { status: "WARNING", label: "Partial", detail: `${input.failureCount} collector(s) failed.` };
  if (input.age == null || input.age < 0 || !Number.isFinite(input.age)) return { status: "UNKNOWN", label: "Age unverified", detail: "A valid collection timestamp is required before trusting freshness." };
  if (input.age >= 86400) return { status: "WARNING", label: "Stale", detail: "Saved inventory evidence is at least 24 hours old." };
  if (input.tls !== "strict") return { status: "WARNING", label: "TLS unverified", detail: "Strict TLS was not recorded for this collection." };
  return { status: "HEALTHY", label: "Collection verified", detail: "Fresh, complete collection with recorded strict TLS; infrastructure health and production readiness remain unverified." };
}

export function connectionTestPosture(statuses: string[]): HealthStatus {
  if (!statuses.length) return "UNKNOWN";
  return statuses.every(status => status === "READY") ? "HEALTHY" : "WARNING";
}

export function sourceTrafficLight(report: MonitoringReport | null, now = Date.now()) {
  const segments = [
    { key: "critical", label: "Sources with critical alerts", count: 0 },
    { key: "warning", label: "Sources with warnings", count: 0 },
    { key: "clear", label: "Sources without critical / warning alerts", count: 0 },
    { key: "unknown", label: "Sources unknown / unmonitored", count: 0 }
  ];
  for (const source of ["prism-element", "prism-central"]) {
    const state = monitoringPosture(report, source, now);
    const key = !state.verified || state.tone === "unknown" ? "unknown" : state.critical ? "critical" : state.warning ? "warning" : "clear";
    segments.find(segment => segment.key === key)!.count++;
  }
  return segments;
}

export function operatorQueue(report: MonitoringReport | null, now = Date.now()) {
  const recoveries = incompleteRecoveries(report, now);
  const recoveryIds = new Set(recoveries.map(item => item.incident.id));
  const open = (report?.incidents ?? []).filter(item => !item.resolved && !recoveryIds.has(item.id));
  const rows = [...recoveries.map(item => ({ incident: item.incident, recovery: true, confirmed: item.confirmed })),
    ...open.map(incident => ({ incident, recovery: incident.triage?.category === "Prism Central microservices infrastructure", confirmed: incident.triage?.category !== "Prism Central microservices infrastructure" && incident.availability === "CURRENT" && monitoringPosture(report, incident.source, now).verified }))];
  const rank = (row: typeof rows[number]) => row.incident.severity === "CRITICAL" ? 0 : row.recovery ? 1 : row.incident.severity === "WARNING" ? 2 : 3;
  return rows.sort((a, b) => rank(a) - rank(b) || Number(b.recovery) - Number(a.recovery));
}

/** Shared across Dashboard, Action queue and Incidents. Source alerts and monitoring gaps are distinct. */
export function actionTotals(report: MonitoringReport | null, now = Date.now()) {
  const rows = operatorQueue(report, now);
  const unresolved = (report?.incidents ?? []).filter(i => !i.resolved);
  return { critical: unresolved.filter(i => i.severity === "CRITICAL").length,
    warning: unresolved.filter(i => i.severity === "WARNING").length, open: unresolved.length,
    recovery: rows.filter(r => r.recovery).length,
    current: unresolved.filter(i => i.availability === "CURRENT" && monitoringPosture(report, i.source, now).verified).length,
    lastKnown: unresolved.filter(i => i.availability !== "CURRENT" || !monitoringPosture(report, i.source, now).verified).length };
}

export function monitoringGaps(report: MonitoringReport | null) {
  return ["prism-element", "prism-central"].flatMap(source => {
    const state = monitoringPosture(report, source);
    if (state.verified) return [];
    const failures = state.feeds.filter(f => !f.complete || f.status !== "COLLECTED");
    const codes = failures.flatMap(f => f.pages?.map(p => p.http_status) ?? []);
    const auth = codes.includes(401), forbidden = codes.includes(403);
    return [{source, label: auth ? "Authentication failed" : forbidden ? "Access forbidden" : failures.length ? "Collection failed" : state.fresh ? "Coverage incomplete" : "Evidence stale / unavailable",
      failed: failures.length, action: auth || forbidden ? "Review connections" : "Review failed checks", connection: auth || forbidden,
      detail: failures.map(f => `${f.kind}: ${f.error || f.status}`).join(" · ") || "No complete current alert/event evidence.",
      lastSuccess: report?.last_success_by_source?.[source] ?? null}];
  });
}

export function collectionOutcome(collectors: Collector[]) {
  const succeeded = collectors.filter(c => c.status === "HEALTHY").length;
  const failed = collectors.length - succeeded;
  return {succeeded, failed, total: collectors.length, label: !collectors.length ? "Not collected" : !failed ? "Collected" : succeeded ? "Partial — probes failed" : "Failed", fresh: !!collectors.length && !failed};
}

export function connectionEvidence(connection: { type: string; status: string; lastCheckedAt?: string | null }, report: MonitoringReport | null, now = Date.now()) {
  const source = connection.type === "Prism Central" ? "prism-central" : "prism-element";
  const state = monitoringPosture(report, source, now);
  const failure = state.feeds.some(f => !f.complete);
  if (state.age != null && state.age <= 120 && failure) return {label: "Collection failed", tone: "warning", detail: "Latest collection rejected or incomplete; an older test does not override this."};
  if (state.verified) return {label: "Collecting", tone: "healthy", detail: "Fresh complete alert/event collection."};
  const testAge = ageSeconds(connection.lastCheckedAt, now);
  return {label: testAge == null || testAge >= 86400 ? "Test stale / unverified" : "Test only", tone: "unknown", detail: `Last manual test: ${connection.status}. Current collection is unconfirmed.`};
}

export function formatEvidenceAge(seconds: number | null) {
  return seconds == null ? "Time unknown" : seconds < 60 ? `${seconds}s ago` : seconds < 3600 ? `${Math.floor(seconds / 60)}m ago` : seconds < 86400 ? `${Math.floor(seconds / 3600)}h ago` : `${Math.floor(seconds / 86400)}d ago`;
}

export function incompleteRecoveries(report: MonitoringReport | null, now = Date.now()) {
  const latest = new Map<string, NonNullable<MonitoringReport>["incidents"][number]>();
  for (const item of report?.incidents ?? []) {
    if (item.source !== "prism-central" || item.triage?.category !== "Prism Central microservices infrastructure") continue;
    const key = `${item.source_key}:${item.cluster_id}:${item.check_id}`;
    const previous = latest.get(key);
    if (!previous || (Date.parse(item.last_occurrence_at ?? item.occurred_at ?? "") || 0) > (Date.parse(previous.last_occurrence_at ?? previous.occurred_at ?? "") || 0)) latest.set(key, item);
  }
  return [...latest.values()].filter(item => {
    const diagnostic = item.deployment_diagnostics;
    const signedOff = item.local_workflow?.status === "RECOVERY_VERIFIED";
    const diagnosticAge = ageSeconds(diagnostic?.observed_at, now);
    const recovered = signedOff && item.resolved && item.availability === "CURRENT" && monitoringPosture(report, item.source, now).verified
      && diagnostic?.status === "NO_CONFIRMED_BLOCKER" && diagnosticAge != null && diagnosticAge <= 120
      && diagnostic.tasks.length > 0 && diagnostic.tasks.every(task => task.status === "SUCCEEDED");
    return !recovered;
  }).map(item => {
    const age = ageSeconds(item.deployment_diagnostics?.observed_at, now);
    return { incident: item, confirmed: item.deployment_diagnostics?.status === "BLOCKED" && item.availability === "CURRENT" && monitoringPosture(report, "prism-central", now).verified && age != null && age <= 120 };
  });
}

export function monitoringPosture(report: MonitoringReport | null, source?: string, now = Date.now()) {
  const feeds = (report?.collectors ?? []).filter((feed) => !source || feed.source === source);
  const age = ageSeconds(report?.generated_at, now);
  const fresh = !!report?.available && age != null && age <= 120;
  const complete = (source ? [source] : ["prism-central", "prism-element"]).every((name) =>
    ["alerts", "events"].every((kind) => feeds.some((feed) => feed.source === name && feed.kind === kind && feed.complete && feed.status === "COLLECTED")));
  const open = (report?.incidents ?? []).filter((incident) => (!source || incident.source === source) && incident.availability === "CURRENT" && !incident.resolved);
  const rank = (severity: string) => ({ CRITICAL: 0, WARNING: 1, UNKNOWN: 2, INFO: 3 }[severity] ?? 2);
  const incidents = [...open].sort((a, b) => rank(a.severity) - rank(b.severity) || (Date.parse(b.last_occurrence_at ?? "") || 0) - (Date.parse(a.last_occurrence_at ?? "") || 0));
  const critical = open.filter((incident) => incident.severity === "CRITICAL").length;
  const warning = open.filter((incident) => incident.severity === "WARNING").length;
  const unknown = open.some((incident) => !["CRITICAL", "WARNING", "INFO"].includes(incident.severity));
  const verified = fresh && complete;
  const label = !verified ? "Current status unknown" : critical ? "Critical alerts reported" : warning ? "Warnings reported" : unknown ? "Review unclassified alerts" : "No critical or warning alerts";
  const tone = !verified ? "unknown" : critical ? "critical" : warning ? "warning" : unknown ? "unknown" : "clear";
  return { feeds, age, fresh, complete, verified, incidents, critical, warning, label, tone };
}

export function hasCollectionPermission(user: { permissions?: string[] } | null): boolean {
  return user?.permissions?.some((permission) => ["all_permissions", "run_read_only_inventory"].includes(permission)) ?? false;
}

export function ageSeconds(timestamp: string | null | undefined, now = Date.now()): number | null {
  const value = Date.parse(timestamp ?? "");
  if (!Number.isFinite(value) || value > now + 60_000) return null;
  return Math.max(0, Math.floor((now - value) / 1000));
}

export function runIsStale(run: InventoryRun | null) {
  const age = ageSeconds(run?.generated_at);
  return age == null || age >= 24 * 60 * 60;
}

export function collectionStatus(run: InventoryRun | null): HealthStatus {
  if (!run?.collectors.length) return "UNKNOWN";
  if (runIsStale(run)) return "OVERDUE";
  return domainStatus(run.collectors, "UNKNOWN");
}

export function inventoryHealthStatus(_run: InventoryRun | null): HealthStatus {
  // These collectors capture inventory; no infrastructure health rules run here.
  return "UNKNOWN";
}

export function groupAuthenticationFailures(collectors: Collector[]): Collector[] {
  const groups = new Map<string, Collector[]>();
  const other: Collector[] = [];
  for (const collector of collectors) {
    if (collector.status_code !== 401 && collector.status_code !== 403) {
      other.push(collector);
      continue;
    }
    const key = `${collector.source}:${collector.endpoint_alias}:${collector.status_code}`;
    groups.set(key, [...(groups.get(key) ?? []), collector]);
  }
  return [...groups.values()].map((items) => ({
    ...items[0],
    status: "UNKNOWN" as HealthStatus,
    summary: `${items[0].status_code === 401 ? "Authentication rejected" : "Access forbidden"}: ${items.length} affected collector(s) (${items.map((item) => item.domain ?? "inventory").join(", ")}). Review stored credentials${items[0].status_code === 403 ? " and permissions" : ""}, test the connection, then rerun collection.`
  })).concat(other);
}

export function groupedFindingObservations(run: InventoryRun | null): Observation[] {
  const auth = (run?.collectors ?? []).filter((collector) => collector.status_code === 401 || collector.status_code === 403);
  const observations = (run?.observations ?? []).filter((observation) => !auth.some((collector) =>
    collector.source === observation.source && collector.summary === observation.summary));
  return groupAuthenticationFailures(auth).map((collector) => ({
    check_id: collector.status_code === 401 ? "AUTHENTICATION" : "AUTHORIZATION",
    status: "UNKNOWN" as HealthStatus,
    source: collector.source,
    summary: collector.summary,
    evidence_ref: collector.raw_artifact?.uri ?? null
  })).concat(observations);
}


export function domainStatus(collectors: Collector[], fallback: HealthStatus): HealthStatus {
  if (!collectors.length) {
    return fallback;
  }
  const statuses = collectors.map((collector) => collector.status);
  if (statuses.includes("CRITICAL")) {
    return "CRITICAL";
  }
  if (statuses.includes("UNKNOWN")) {
    return "UNKNOWN";
  }
  if (statuses.includes("WARNING") || statuses.includes("OVERDUE")) {
    return "WARNING";
  }
  return "HEALTHY";
}
