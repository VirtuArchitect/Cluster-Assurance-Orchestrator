import { IncidentHandoff } from "./incidentHandoff";
import React, { useEffect, useRef, useState } from "react";
import { actionTotals, monitoringGaps, operatorQueue, ageSeconds, monitoringPosture, formatEvidenceAge } from "./operational";
import { A200335RemediationPlan } from "./a200335RemediationPlan";

type Evidence = { method: string; path: string; http_status: number | null; artifact?: string; sha256?: string; elapsed_ms?: number; size_bytes?: number };
type Entity = { id: string; name: string; type: string };
type PrismEvent = { id: string; source_id: string; source: string; title: string; message: string; severity: string; occurred_at: string | null; affected_entities: Entity[]; evidence: Evidence };
type Incident = PrismEvent & {
  local_workflow?: {owner?:string;status?:string;next_update_at?:string|null;case_reference?:string};
  recurrence?: { source_id: string; occurred_at: string | null; last_occurrence_at: string | null; source_resolved_at: string; auto_resolved: boolean | null; resolved_by_username: string; availability: string; observed_at: string; evidence: Evidence };
  deployment_diagnostics?: { status: string; observed_at: string; run_id: string; conclusion: string; error?: string;
    blockers?: string[]; next_actions: string[]; task_records_collected?: number; task_correlation?: string;
    tasks: Array<{ uuid: string; operation_type: string; status: string; creation_time: string; last_update_time: string; progress_message?: string; error_detail?: string }>;
    prerequisites: { pe_host: string; cluster_uuid: string; cluster_vip: string | null; data_services_ip: string | null; fqdn_status: string } | null;
    evidence: Array<Evidence & { source: string }> };
  source_key: string; cluster_id: string; check_id: string; resolved: boolean; acknowledged: boolean;
  availability: string; lifecycle: string; first_seen_at: string; observed_at: string;
  last_occurrence_at: string | null; source_resolved_at: string | null; last_seen_run_id: string;
  vendor_possible_causes: unknown; vendor_details: unknown; related_events: PrismEvent[];
  vendor_description?: string; vendor_guidance?: { possible_cause: string | null; recommended_action: string | null; reported_impact: string | null };
  source_versions?: { software: string | null; ncc: string | null }; unresolved_parameters?: string[];
  history: Array<{ at: string; state: string; severity: string; run_id: string; evidence?: Evidence }>;
  triage: { category: string; basis: string; steps: Array<{ check: string; expected: string; if_failed: string }>;
    resolution_criteria: string[]; escalation: string; safety: string; kb_links: string[]; reference: string; applicability: string;
    curated_references?: Array<{ title: string; url: string; basis: string }> };
};
type Feed = { source: string; source_key: string; kind: string; status: string; complete: boolean; count: number; error: string | null; pages: Evidence[] };
export type MonitoringReport = {
  last_success_by_source?: Record<string, string | null>;
  available: boolean; run_id?: string; generated_at: string | null; completed_at?: string; status?: string; tls_mode?: string;
  summary?: { critical: number; warning: number; open: number; unavailable: number };
  collectors: Feed[]; incidents: Incident[]; events: PrismEvent[];
};
const API = import.meta.env.VITE_API_BASE ?? "http://127.0.0.1:8000";
const emptyReport: MonitoringReport = { available: false, generated_at: null, collectors: [], incidents: [], events: [] };
const date = (value?: string | null) => value ? new Date(value).toLocaleString() : "Not reported";
const age = (value?: string | null) => formatEvidenceAge(ageSeconds(value)).replace(/ ago$/, "");
const tone = (value: string) => value === "CRITICAL" ? "critical" : ["WARNING", "FAILED"].includes(value) ? "warning" : value === "COLLECTED" ? "healthy" : "unknown";
const Badge = ({ value }: { value: string }) => <span className={`status ${tone(value)}`}>{value.replaceAll("_", " ")}</span>;

export function MonitoringSummary({ report, onOpen }: { report: MonitoringReport | null; onOpen: () => void }) {
  const verified = monitoringPosture(report).verified;
  const stale = report?.generated_at ? (ageSeconds(report.generated_at) ?? Infinity) > 120 : true;
  return <section className="panel monitoring-summary" aria-label="Prism alert posture">
    <div><h2>Prism alert posture</h2>
      <p>{!report?.available ? "Alerts and events have not been collected. Infrastructure health remains unknown." :
        `${verified ? "Current collection" : "Saved / unconfirmed"}: ${actionTotals(report).critical} critical · ${actionTotals(report).warning} warning · ${actionTotals(report).open} open source observations · ${report.summary?.unavailable ?? 0} last-known incidents`}</p>
      <small>{report?.available ? `Monitoring evidence ${age(report.generated_at)} old · ${stale ? "STALE" : "recent"} · ${monitoringPosture(report).verified ? "COLLECTED" : monitoringGaps(report).some(g=>g.failed) ? "FAILED" : "UNCONFIRMED"} · ${report.tls_mode === "strict" ? "strict TLS" : "TLS unverified"}. Alert posture is not a complete health evaluation.` : "Read-only collection is available to operators."}</small>
    </div><button className="primary-button" onClick={onOpen}>Open Prism incidents</button>
  </section>;
}

export function MonitoringPage(props: { authToken: string; initial: MonitoringReport | null; onUpdate: (report: MonitoringReport) => void; canCollect: boolean; onConnections: () => void; initialTarget?: { id?: string; source?: string } }) {
  const [report, setReport] = useState(props.initial ?? emptyReport);
  const [selected, setSelected] = useState<string | null>(props.initialTarget?.id ?? null);
  const [query, setQuery] = useState("");
  const [state, setState] = useState("actionable");
  const [severity, setSeverity] = useState("all");
  const [source, setSource] = useState(props.initialTarget?.source ?? "all");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const busyRef = useRef(false);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useEffect(() => { if (props.initial) setReport(props.initial); }, [props.initial]);
  async function update(collect = false) {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true); setError(null);
    try {
      const response = await fetch(`${API}/api/v1/monitoring/${collect ? "collect" : "latest"}`, {
        method: collect ? "POST" : "GET", headers: { Authorization: `Bearer ${props.authToken}` }
      });
      if (!response.ok) {
        const payload = await response.json().catch(() => ({}));
        throw new Error(typeof payload.detail === "string" ? payload.detail : `Monitoring request failed (HTTP ${response.status})`);
      }
      const result = await response.json() as MonitoringReport;
      if (!alive.current) return;
      setReport(result); props.onUpdate(result);
    } catch (failure) { if (alive.current) setError(failure instanceof Error ? failure.message : "Monitoring is unavailable; retained evidence may be stale."); }
    finally { busyRef.current = false; if (alive.current) setBusy(false); }
  }
  useEffect(() => {
    void update();
    const timer = window.setInterval(() => { void update(); }, 30_000);
    return () => window.clearInterval(timer);
  }, [props.authToken, props.canCollect]);
  const incident = report.incidents.find((item) => item.id === selected);
  const sources = Array.from(new Set(report.collectors.map((item) => item.source)));
  const actionableIds = new Set(operatorQueue(report).map(r=>r.incident.id));
  const totals = actionTotals(report);
  const filtered = report.incidents.filter((item) =>
    (state === "actionable" && actionableIds.has(item.id) || state === "all" || state === "open" && item.availability === "CURRENT" && !item.resolved || state === "resolved" && item.resolved || state === "unavailable" && item.availability !== "CURRENT") &&
    (severity === "all" || item.severity === severity) && (source === "all" || item.source === source) &&
    `${item.title} ${item.message} ${item.source_id} ${item.cluster_id} ${item.affected_entities.map((e) => e.name).join(" ")}`.toLowerCase().includes(query.toLowerCase()));
  const failedSources = sources.filter((name) => report.collectors.some((c) => c.source === name && !c.complete));
  return <>
    <section className="panel">
      <h2>Prism alerts and events</h2>
      <p>Source alerts, diagnostic evidence and guided investigation. No Prism acknowledgement, resolution or infrastructure changes are performed.</p>
      <div className="toolbar monitoring-toolbar">
        <button className="primary-button" disabled={busy || !props.canCollect} onClick={() => void update(true)}>{busy ? "Collecting / loading…" : "Collect alerts and events"}</button>
        <button className="secondary-button" disabled={busy} onClick={() => void update()}>Refresh saved evidence</button>
        <span>Saved evidence refreshes every 30 seconds. Unattended collection runs in the worker.</span>
      </div>
      {error ? <p role="alert" className="monitoring-warning">{error} Prior evidence is retained; this is not a clear-health result.</p> : null}
      {report.available ? <p>Last collected {date(report.generated_at)} ({age(report.generated_at)} ago) · <Badge value={monitoringPosture(report).verified ? "COLLECTED" : monitoringGaps(report).some(g=>g.failed) ? "FAILED" : "UNCONFIRMED"} /> · Run <code>{report.run_id}</code> · {report.tls_mode === "strict" ? "Strict TLS" : "TLS verification bypassed: lab evidence only"}</p> : <p>No monitoring evidence yet. Collect alerts and events to establish source coverage.</p>}
      {report.available && (ageSeconds(report.generated_at) ?? Infinity) > 120 ? <p role="status" className="monitoring-warning">Monitoring evidence is stale. No current clear-health claim can be made.</p> : null}
      <div className="monitoring-counters">
        <span>{monitoringPosture(report).verified ? "Critical open" : "Critical unresolved (last-known included)"}: <strong>{totals.critical}</strong></span><span>{monitoringPosture(report).verified ? "Warning open" : "Warning unresolved (last-known included)"}: <strong>{totals.warning}</strong></span>
        <span>{monitoringPosture(report).verified ? "Open source observations" : "Unresolved source observations"}: <strong>{totals.open}</strong></span><span>Last-known incidents: <strong>{report.summary?.unavailable ?? "Unknown"}</strong></span>
      </div>
      <small>PE and PC observations retain separate source identities. Matching affected entities and events provide context; counts are not deduplicated infrastructure incidents.</small>
    </section>
    <details className="panel ops-coverage" open={failedSources.length > 0}><summary>Collection coverage &amp; diagnostics <span>{failedSources.length ? `${failedSources.length} source(s) need attention` : "View feed status and source evidence"}</span></summary>
      {failedSources.length > 0 && <button className="primary-button" onClick={props.onConnections}>Review connections</button>}
      {failedSources.map((name) => {
        const failures = report.collectors.filter((c) => c.source === name && !c.complete);
        const http = failures.map((c) => c.pages.at(-1)?.http_status);
        const action = http.includes(401) ? "Check stored credentials, account state and authentication source; test the connection, then recollect." : http.includes(403) ? "Check the account's monitoring permissions and entity scope; do not assume the password is wrong." : http.includes(404) || http.includes(405) ? "Verify the monitoring API against the installed Prism version; do not repeatedly retry an unsupported route." : "Inspect response completeness, paging, connectivity and evidence. Prior incidents remain last-known until source visibility recovers.";
        return <article className="monitoring-warning" key={name}><strong>{name}: {failures.length} affected feed(s)</strong><p>{failures.map((c) => `${c.kind}: ${c.error}`).join(" · ")}</p><p>Recommended triage: {action}</p></article>;
      })}
      <div className="monitoring-table-wrap"><table className="monitoring-table"><thead><tr><th>Source / feed</th><th>Coverage</th><th>Records / pages</th><th>Evidence</th></tr></thead><tbody>
        {report.collectors.map((c) => <tr key={`${c.source_key}-${c.kind}`}><td>{c.source} / {c.kind}</td><td><Badge value={c.complete ? "COLLECTED" : "FAILED"} /></td><td>{c.count} / {c.pages.length}</td><td><details><summary>Requests and artifact hashes</summary>{c.pages.map((p, n) => <EvidenceDetail key={n} evidence={p} />)}</details></td></tr>)}
      </tbody></table></div>
    </details>
    {incident ? <IncidentDetail incident={incident} report={report} token={props.authToken} canEdit={props.canCollect} onConnections={props.onConnections} onBack={() => setSelected(null)} /> : <section className="panel"><h2>Incident queue</h2>
      <div className="toolbar monitoring-toolbar">
        <label>Search incidents<input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Symptom, alert ID, entity or cluster" /></label>
        <label>Lifecycle<select value={state} onChange={(e) => setState(e.target.value)}><option value="actionable">Actionable — current + last-known + recovery</option><option value="open">Currently observed open in Prism</option><option value="resolved">Resolved in Prism</option><option value="unavailable">Last known / unavailable</option><option value="all">All incidents</option></select></label>
        <label>Severity<select value={severity} onChange={(e) => setSeverity(e.target.value)}><option value="all">All severities</option>{["CRITICAL", "WARNING", "INFO", "UNKNOWN"].map((v) => <option key={v}>{v}</option>)}</select></label>
        <label>Source<select value={source} onChange={(e) => setSource(e.target.value)}><option value="all">All sources</option>{sources.map((s) => <option key={s}>{s}</option>)}</select></label>
      </div><p>{filtered.length} matching source observations. Missing alerts are never automatically resolved.</p>
      <div className="monitoring-table-wrap"><table className="monitoring-table"><thead><tr><th>Severity / state</th><th>What happened</th><th>Affected entity / source</th><th>Source occurrence / observed</th></tr></thead><tbody>
        {filtered.map((item) => <tr key={item.id}><td><Badge value={item.severity} /><p>{item.availability === "CURRENT" ? item.lifecycle.replaceAll("_", " ") : item.availability.replaceAll("_", " ")}</p></td>
          <td><button className="incident-title" aria-label={`Open incident: ${item.title}`} onClick={() => setSelected(item.id)}>{item.title}</button><small>{item.triage.category}</small></td>
          <td>{item.affected_entities.map((e) => e.name).join(", ") || "Not reported"}<small>{item.source}</small></td><td>{date(item.last_occurrence_at || item.occurred_at)}<small>Observed {age(item.observed_at)} ago</small></td></tr>)}
      </tbody></table></div>{!filtered.length ? <p>No matches for this filter. Monitoring may be incomplete; this is not an all-clear result. Select Actionable to include last-known unresolved issues.</p> : null}
    </section>}
    <details className="panel ops-coverage"><summary>Prism events <span>{report.events.length} collected events · investigation context</span></summary><p>Event proximity or shared entities do not prove root cause.</p><EventTable events={report.events} /></details>
  </>;
}

function EvidenceDetail({ evidence }: { evidence: Evidence }) {
  return <dl className="incident-evidence"><dt>Read-only request</dt><dd>{evidence.method} {evidence.path}</dd><dt>HTTP / elapsed</dt><dd>{evidence.http_status ?? "No response"} / {evidence.elapsed_ms ?? "Unknown"} ms</dd><dt>Raw artifact</dt><dd>{evidence.artifact ?? "No response body"}</dd><dt>SHA-256</dt><dd><code>{evidence.sha256 ?? "Not available"}</code></dd></dl>;
}

function EventTable({ events }: { events: PrismEvent[] }) {
  return <div className="monitoring-table-wrap"><table className="monitoring-table"><thead><tr><th>Occurred / source</th><th>Event</th><th>Affected entities</th><th>Evidence</th></tr></thead><tbody>
    {events.map((e) => <tr key={e.id}><td>{date(e.occurred_at)}<small>{e.source}</small></td><td>{e.message}<small>ID {e.source_id}</small></td><td>{e.affected_entities.map((a) => a.name).join(", ") || "Not reported"}</td><td><details><summary>Request evidence</summary><EvidenceDetail evidence={e.evidence} /></details></td></tr>)}
  </tbody></table>{!events.length ? <p>No related events in the collected source window. This does not establish absence of a cause.</p> : null}</div>;
}

function IncidentDetail({ incident: i, report, token, canEdit, onConnections, onBack }: { incident: Incident; report: MonitoringReport; token: string; canEdit: boolean; onConnections:()=>void; onBack: () => void }) {
  const detail = useRef<HTMLElement | null>(null);
  const [section,setSection]=useState("Overview");
  useEffect(() => { setSection("Overview"); detail.current?.focus(); detail.current?.scrollIntoView({ block: "start" }); }, [i.id]);
  const current=i.availability === "CURRENT" && monitoringPosture(report,i.source).verified;
  const diagnosticFresh=current && i.deployment_diagnostics && (ageSeconds(i.deployment_diagnostics.observed_at) ?? Infinity)<=120;
  const next=!current?"Restore authenticated monitoring visibility, then confirm the current source state before acting on historical findings.":i.deployment_diagnostics?.next_actions[0]??i.triage.steps[0]?.check??"Confirm service impact and inspect the source evidence.";
  return <section ref={detail} tabIndex={-1} className="panel incident-detail" aria-label="Incident detail">
    <button className="secondary-button" onClick={onBack}>Back to incident queue</button>
    <h2>{i.title}</h2><p><Badge value={i.severity} /> {i.source} · {current?i.lifecycle.replaceAll("_"," "):"LAST-KNOWN — current state unverified"}</p>
    <div className="incident-decision"><strong>Immediate next action</strong><p>{next}</p>{!current&&<button className="primary-button" onClick={onConnections}>Review connections</button>}<p>Last observed: {date(i.observed_at)} ({age(i.observed_at)} ago). Independent service impact: not verified.</p></div>
    <nav className="incident-sections" aria-label="Incident sections">{["Overview","Checks","Runbook","Timeline","Evidence","Handoff"].map(name=><button key={name} className={section===name?"primary-button":"secondary-button"} aria-pressed={section===name} onClick={()=>setSection(name)}>{name}</button>)}</nav>
    <div hidden={section!=="Overview"}>
      <h3>What happened</h3><p className="incident-message">{i.message}</p>
      {i.triage.category === "Prism Central microservices infrastructure" && <section className="monitoring-warning" aria-label="Recovery verification"><h3>{diagnosticFresh&&i.deployment_diagnostics?.status==='BLOCKED'?"Recovery incomplete — prerequisites blocked":"Recovery not independently verified"}</h3><p>{current?(i.resolved?"Prism reports the alert resolved; recovery still requires validation.":"Prism reports the alert open."):"Source state and deployment checks are unavailable or stale. Historical alert resolution does not confirm recovery."}</p><p>{diagnosticFresh?i.deployment_diagnostics?.conclusion:"Restore access first. Current PE prerequisites and PC deployment health cannot be confirmed."}</p><p>Remaining actions: validate prerequisites, complete the supported deployment checks, verify microservices and affected functions, then monitor for recurrence. Record operator validation under Handoff.</p></section>}
      <details><summary>Source identity, lifecycle and impact details</summary>
    <dl className="details-grid"><div><dt>Original alert ID</dt><dd>{i.source_id}</dd></div><div><dt>Check ID</dt><dd>{i.check_id || "Not supplied"}</dd></div><div><dt>Cluster ID</dt><dd>{i.cluster_id || "Not supplied"}</dd></div>
      <div><dt>Source first occurrence</dt><dd>{date(i.occurred_at)}</dd></div><div><dt>Source last occurrence</dt><dd>{date(i.last_occurrence_at)}</dd></div><div><dt>Collected / observed</dt><dd>{date(i.observed_at)} ({age(i.observed_at)} ago)</dd></div>
      <div><dt>First seen by this app</dt><dd>{date(i.first_seen_at)}</dd></div><div><dt>Acknowledged in Prism</dt><dd>{i.acknowledged ? "Yes" : "No"} — separate from resolution</dd></div><div><dt>Resolved in Prism</dt><dd>{i.resolved ? `Yes · ${date(i.source_resolved_at)}` : "No"}</dd></div></dl>
    <h3>Affected systems and impact</h3><ul>{i.affected_entities.map((e) => <li key={`${e.type}-${e.id}`}>{e.name} · {e.type} · <code>{e.id}</code></li>)}</ul>
    <p>Business and workload impact has not been independently established. Confirm it with the affected service owner.</p>
    {i.vendor_guidance?.reported_impact ? <p>Prism-reported potential impact: {i.vendor_guidance.reported_impact}</p> : null}
    <h3>Source-reported diagnostic context</h3><p>Software version: {i.source_versions?.software ?? "Not reported"} · NCC: {i.source_versions?.ncc ?? "Not reported"}</p>
      </details>
    </div>
    <div hidden={section!=="Checks"}><h3>Observed checks and expected outcome</h3><p>{current?"Current source evidence; applicability still requires review.":"Current checks unavailable. Restore source access before acting on saved values."}</p>
    {i.triage.category === "Prism Central microservices infrastructure" ? <section className="panel" aria-label="Deployment blocker evidence">
      <h3>Deployment blocker evidence</h3>
      {!i.deployment_diagnostics ? <p>Current deployment tasks and PE prerequisites are unverified. Collect alerts and events to refresh these checks, including for resolved A200335 observations.</p> : <>
        <p><strong>{i.deployment_diagnostics.status.replaceAll("_", " ")}</strong> · checked {date(i.deployment_diagnostics.observed_at)} ({age(i.deployment_diagnostics.observed_at)} ago){(ageSeconds(i.deployment_diagnostics.observed_at) ?? Infinity) > 120 ? " · STALE" : ""}</p>
        <p>{i.deployment_diagnostics.conclusion}</p>
        {i.deployment_diagnostics.error ? <p role="alert">Diagnostic collection problem: {i.deployment_diagnostics.error}</p> : null}
        <ul>{i.deployment_diagnostics.blockers?.map((blocker) => <li key={blocker}>{blocker}</li>)}</ul>
        {i.deployment_diagnostics.prerequisites ? <dl className="details-grid">
          <div><dt>Matched PE endpoint</dt><dd>{i.deployment_diagnostics.prerequisites.pe_host}</dd></div>
          <div><dt>PE cluster ID</dt><dd>{i.deployment_diagnostics.prerequisites.cluster_uuid}</dd></div>
          <div><dt>Cluster VIP</dt><dd>{i.deployment_diagnostics.prerequisites.cluster_vip || "Unset in PE response"}</dd></div>
          <div><dt>Data Services IP</dt><dd>{i.deployment_diagnostics.prerequisites.data_services_ip || "Unset in PE response"}</dd></div>
          <div><dt>Cluster FQDN</dt><dd>{i.deployment_diagnostics.prerequisites.fqdn_status}</dd></div>
        </dl> : null}
        <p>{i.deployment_diagnostics.task_records_collected ?? 0} task records collected. {i.deployment_diagnostics.task_correlation}</p>
        {i.deployment_diagnostics.tasks.map((task) => <article key={task.uuid}><h4>{task.operation_type} · {task.status}</h4><p>ID {task.uuid} · started {date(task.creation_time)} · updated {date(task.last_update_time)}</p><p>{task.error_detail || task.progress_message}</p></article>)}
        <h4>Recommended next actions</h4><ol>{i.deployment_diagnostics.next_actions.map((action) => <li key={action}>{action}</li>)}</ol>
        <details><summary>Diagnostic request evidence</summary><p>Run {i.deployment_diagnostics.run_id}</p>{i.deployment_diagnostics.evidence.map((e, index) => <div key={index}><p>{e.source}</p><EvidenceDetail evidence={e} /></div>)}</details>
      </>}
    </section> : null}
<ol>{i.triage.steps.map((step,n)=><li key={n}><strong>{step.check}</strong><p>Expected: {step.expected}</p><p>If not: {step.if_failed}</p></li>)}</ol></div>
    <div hidden={section!=="Runbook"}>
    {i.triage.category === "Prism Central microservices infrastructure" ? <A200335RemediationPlan /> : null}
    {i.vendor_description ? <p className="incident-message">{i.vendor_description}</p> : null}
    {i.vendor_guidance?.possible_cause ? <p>Prism-reported possible cause: {i.vendor_guidance.possible_cause}</p> : null}
    {i.vendor_guidance?.recommended_action ? <p>Prism-recommended action (review before execution): {i.vendor_guidance.recommended_action}</p> : null}
    <h3>Recommended triage · {i.triage.category}</h3><p>{i.triage.basis}</p><p>{i.triage.applicability}</p>
    <ol className="triage-instructions">{i.triage.steps.map((step, n) => <li key={n}><strong>{step.check}</strong><p>Expected: {step.expected}</p><p>If not: {step.if_failed}</p></li>)}</ol>
    <details><summary>Vendor-provided possible causes and metric details</summary><pre>{JSON.stringify({ possible_causes: i.vendor_possible_causes, details: i.vendor_details }, null, 2)}</pre></details>
    <p>{i.triage.kb_links.map((link) => <a key={link} href={link} target="_blank" rel="noreferrer">Nutanix KB {link.split("/").at(-1)} </a>)}<a href={i.triage.reference} target="_blank" rel="noreferrer">Nutanix Support Portal</a></p>
    {i.triage.curated_references?.length ? <section aria-label="Curated investigation references"><h3>Curated investigation references</h3>{i.triage.curated_references.map((ref) => <div key={ref.url}><a href={ref.url} target="_blank" rel="noreferrer">{ref.title}</a><p>{ref.basis}</p></div>)}</section> : null}
    <h3>When to escalate</h3><p>{i.triage.escalation}</p><p className="monitoring-warning">{i.triage.safety}</p>
    <h3>Resolution and validation criteria</h3><ul>{i.triage.resolution_criteria.map((text) => <li key={text}>{text}</li>)}</ul><p>Prism resolution alone does not confirm workload recovery. See Handoff for separately recorded local validation; it does not change Prism state.</p>
    </div>
    <div hidden={section!=="Timeline"}>
    {i.recurrence ? <section className="panel" aria-label="A200335 recurrence comparison">
      <h3>A200335 recurrence · previous resolution did not verify recovery</h3>
      <p>Same source, cluster, check and affected entity; different Prism alert records. This comparison does not prove the runtime trigger.</p>
      <dl className="details-grid">
        <div><dt>Previous alert</dt><dd>{i.recurrence.source_id}</dd></div>
        <div><dt>Previous first / last occurrence</dt><dd>{date(i.recurrence.occurred_at)} / {date(i.recurrence.last_occurrence_at)}</dd></div>
        <div><dt>Previous resolution</dt><dd>{date(i.recurrence.source_resolved_at)} · {i.recurrence.auto_resolved === false && i.recurrence.resolved_by_username ? `Manually resolved by ${i.recurrence.resolved_by_username}` : i.recurrence.auto_resolved === true ? "Automatically resolved" : "Resolution method unverified"}</dd></div>
        <div><dt>New alert / first occurrence</dt><dd>{i.source_id} · {date(i.occurred_at)}</dd></div>
        <div><dt>Previous observation evidence</dt><dd>{i.recurrence.availability} · observed {date(i.recurrence.observed_at)}</dd></div>
      </dl>
      <p>The latest deployment/precheck evidence below must be reviewed separately. A failed task predating resolution and unchanged current prerequisites support an unresolved deployment problem; they do not establish PE configuration at the exact resolution time or independently prove microservices runtime health.</p>
      <p><strong>Remaining actions:</strong> validate the PE prerequisites, follow supported deployment recovery, independently verify components and affected PC functions, and monitor for recurrence. Resolving the alert manually is not remediation.</p>
      <details><summary>Previous alert source evidence</summary><EvidenceDetail evidence={i.recurrence.evidence} /></details>
    </section> : null}
    <h3>Incident history</h3><ol>{i.history.map((h, n) => <li key={n}>{date(h.at)} · {h.state.replaceAll("_", " ")} · {h.severity} · run <code>{h.run_id}</code>{h.evidence ? <details><summary>Transition evidence</summary><EvidenceDetail evidence={h.evidence} /></details> : null}</li>)}</ol>
    </div>
    <div hidden={section!=="Evidence"}>
    <h3>Last successful source observation evidence</h3><p>Run <code>{i.last_seen_run_id}</code></p><EvidenceDetail evidence={i.evidence} />
    <h3>Related events</h3><p>Shared affected entity within one hour of the alert occurrence. Context only; no causal relationship is asserted.</p><EventTable events={i.related_events} />
    </div>
    <div hidden={section!=="Handoff"}><IncidentHandoff id={i.id} token={token} api={API} canEdit={canEdit}/></div>
  </section>;
}
