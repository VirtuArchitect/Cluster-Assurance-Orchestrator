"""Local incident handoff state. Never acknowledges, resolves or mutates Prism."""
from datetime import datetime, UTC
import json
from app.services.monitoring_control import connect


def schema(db):
    db.executescript('''CREATE TABLE IF NOT EXISTS incident_workflow (
      incident_id TEXT PRIMARY KEY, revision INTEGER NOT NULL, payload TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS incident_workflow_audit (
      id INTEGER PRIMARY KEY AUTOINCREMENT, incident_id TEXT NOT NULL, at TEXT NOT NULL,
      actor TEXT NOT NULL, revision INTEGER NOT NULL, payload TEXT NOT NULL);''')


def read_workflow(settings, incident_id):
    with connect(settings) as db:
        schema(db)
        row = db.execute('SELECT revision,payload FROM incident_workflow WHERE incident_id=?', (incident_id,)).fetchone()
        history = [dict(r) for r in db.execute('SELECT at,actor,revision,payload FROM incident_workflow_audit WHERE incident_id=? ORDER BY id DESC LIMIT 50', (incident_id,))]
    return {'revision': row['revision'] if row else 0,
            'workflow': json.loads(row['payload']) if row else {},
            'history': [{'at': r['at'], 'actor': r['actor'], 'revision': r['revision'], 'workflow': json.loads(r['payload'])} for r in history]}


def save_workflow(settings, incident_id, expected_revision, payload, actor):
    with connect(settings) as db:
        schema(db)
        db.execute('BEGIN IMMEDIATE')
        row = db.execute('SELECT revision FROM incident_workflow WHERE incident_id=?', (incident_id,)).fetchone()
        revision = row['revision'] if row else 0
        if revision != expected_revision:
            raise ValueError('Workflow changed. Reload before saving to preserve another operator\'s update.')
        revision += 1
        data = json.dumps(payload)
        db.execute('INSERT INTO incident_workflow VALUES(?,?,?) ON CONFLICT(incident_id) DO UPDATE SET revision=excluded.revision,payload=excluded.payload', (incident_id, revision, data))
        db.execute('INSERT INTO incident_workflow_audit(incident_id,at,actor,revision,payload) VALUES(?,?,?,?,?)', (incident_id,datetime.now(UTC).isoformat(),actor,revision,data))
    return read_workflow(settings, incident_id)


def with_workflow_summaries(settings, report):
    with connect(settings) as db:
        schema(db)
        summaries = {r['incident_id']: json.loads(r['payload']) for r in db.execute('SELECT incident_id,payload FROM incident_workflow')}
    for incident in report.get('incidents', []):
        value = summaries.get(incident['id'])
        if value:
            incident['local_workflow'] = {key: value.get(key) for key in ('owner', 'status', 'next_update_at', 'case_reference')}
    return report


def recovery_can_be_verified(report, incident, now=None):
    from app.services.monitoring_control import fresh_complete
    now = now or datetime.now(UTC)
    feeds = report.get('collectors', [])
    complete = all(any(f.get('source') == source and f.get('kind') == kind and f.get('complete') is True for f in feeds)
                   for source in ('prism-central', 'prism-element') for kind in ('alerts', 'events'))
    if not (complete and incident.get('resolved') and incident.get('availability') == 'CURRENT' and fresh_complete(report, now=now.timestamp())):
        return False
    if incident.get('triage', {}).get('category') != 'Prism Central microservices infrastructure':
        return True
    diagnostic = incident.get('deployment_diagnostics') or {}
    try:
        at = datetime.fromisoformat(diagnostic['observed_at'])
        age = (now-at).total_seconds()
        return (0 <= age <= 120 and diagnostic.get('status') == 'NO_CONFIRMED_BLOCKER'
                and bool(diagnostic.get('tasks')) and all(t.get('status') == 'SUCCEEDED' for t in diagnostic['tasks']))
    except (KeyError, ValueError, TypeError):
        return False
