from datetime import datetime, UTC
from fastapi.testclient import TestClient
from app.core.config import Settings
from app.main import create_app
from app.services.incident_workflow import read_workflow, save_workflow
from app.services.scheduling import default_profile, last_expected_occurrence
from app.domain.scheduling import ScheduleDefinition
import pytest


def test_local_handoff_preserves_history_and_rejects_lost_updates(tmp_path):
    s=Settings(evidence_dir=str(tmp_path))
    assert read_workflow(s,'incident')['revision']==0
    saved=save_workflow(s,'incident',0,{'owner':'operator','notes':'Investigating'},'alice')
    assert saved['revision']==1 and saved['history'][0]['actor']=='alice'
    with pytest.raises(ValueError):
        save_workflow(s,'incident',0,{'owner':'other'},'bob')
    assert read_workflow(s,'incident')['workflow']['owner']=='operator'
    save_workflow(s,'incident',1,{'owner':'operator','notes':'Waiting for change'},'bob')
    result=read_workflow(s,'incident')
    assert [h['revision'] for h in result['history']]==[2,1]
    assert result['history'][1]['workflow']['notes']=='Investigating'


def test_handoff_api_auth_validation_and_no_prism_requests(tmp_path,monkeypatch):
    s=Settings(demo_mode=True,evidence_dir=str(tmp_path),admin_db_path=str(tmp_path/'admin.sqlite3'))
    incident={'id':'incident','resolved':False,'availability':'UNAVAILABLE','triage':{'category':'Prism Central microservices infrastructure'}}
    monkeypatch.setattr('app.api.routes.latest_monitoring',lambda _: {'incidents':[incident],'collectors':[],'generated_at':datetime.now(UTC).isoformat()})
    monkeypatch.setattr('app.adapters.nutanix.NutanixReadOnlyAdapter._request',lambda *a,**k: pytest.fail('Handoff must not call Prism'))
    client=TestClient(create_app(s));url='/api/v1/monitoring/incidents/incident/workflow'
    assert client.get(url).status_code==401
    token=client.post('/api/v1/auth/login',json={'username':'admin','password':'ChangeMe123!'}).json()['token'];admin={'Authorization':f'Bearer {token}'}
    assert client.put(url,headers=admin,json={'revision':0,'owner':'operator','status':'INVESTIGATING'}).status_code==200
    assert client.put(url,headers=admin,json={'revision':0}).status_code==409
    assert client.put(url,headers=admin,json={'revision':1,'notes':'x'*4001}).status_code==422
    assert client.put(url,headers=admin,json={'revision':1,'next_update_at':'2026-12-15T10:00:00'}).status_code==422
    assert client.put(url,headers=admin,json={'revision':1,'status':'RECOVERY_VERIFIED','components_healthy':True,'functions_validated':True,'change_validated':True}).status_code==409
    assert client.get('/api/v1/monitoring/incidents/missing/workflow',headers=admin).status_code==404
    client.post('/api/v1/rbac/users',headers=admin,json={'username':'reader','name':'Reader','email':'reader@local','role_id':'viewer','password':'test-reader'})
    token=client.post('/api/v1/auth/login',json={'username':'reader','password':'test-reader'}).json()['token'];reader={'Authorization':f'Bearer {token}'}
    assert client.get(url,headers=reader).status_code==200
    assert client.put(url,headers=reader,json={'revision':1}).status_code==403


def test_previous_due_time_uses_schedule_timezone_and_weekly_interval():
    daily=ScheduleDefinition(schedule_id='daily',name='Daily',profile=default_profile(),target_cluster_ids=['sample'],timezone='Europe/Berlin',start_time='12:00',recurrence='daily')
    now=datetime(2026,12,15,6,0,tzinfo=UTC)
    assert last_expected_occurrence(daily,now)=='2026-12-14T11:00:00+00:00'
    weekly=daily.model_copy(update={'recurrence':'weekly','weekly_day':0})
    assert last_expected_occurrence(weekly,now)=='2026-12-14T11:00:00+00:00'
    assert last_expected_occurrence(daily.model_copy(update={'enabled':False}),now) is None


def test_recovery_verification_rejects_stale_future_or_blocked_deployment():
    from app.services.incident_workflow import recovery_can_be_verified
    from datetime import timedelta
    now=datetime(2026,12,15,12,tzinfo=UTC)
    report={'generated_at':now.isoformat(),'status':'COLLECTED','collectors':[{'source':source,'kind':kind,'complete':True} for source in ('prism-central','prism-element') for kind in ('alerts','events')]}
    i={'resolved':True,'availability':'CURRENT','triage':{'category':'Prism Central microservices infrastructure'},'deployment_diagnostics':{'observed_at':now.isoformat(),'status':'NO_CONFIRMED_BLOCKER','tasks':[{'status':'SUCCEEDED'}]}}
    assert recovery_can_be_verified(report,i,now)
    for value in ['invalid',(now-timedelta(seconds=121)).isoformat(),(now+timedelta(seconds=30)).isoformat()]:
        i['deployment_diagnostics']['observed_at']=value
        assert not recovery_can_be_verified(report,i,now)
    i['deployment_diagnostics']['observed_at']=now.isoformat()
    i['deployment_diagnostics']['tasks']=[{'status':'FAILED'}]
    assert not recovery_can_be_verified(report,i,now)
    i['deployment_diagnostics']['tasks']=[]
    assert not recovery_can_be_verified(report,i,now)


def test_inventory_success_timestamp_survives_failed_attempt(tmp_path):
    from app.services.inventory_run import write_inventory_evidence,read_latest_inventory_evidence
    class Report:
        def __init__(self,status,at):self.status=status;self.at=at
        def api_dict(self):return {'collectors':[{'status':self.status}],'generated_at':self.at}
    write_inventory_evidence(Report('HEALTHY','2026-12-15T10:00:00+00:00'),tmp_path)
    write_inventory_evidence(Report('UNKNOWN','2026-12-15T11:00:00+00:00'),tmp_path)
    latest=read_latest_inventory_evidence(tmp_path)
    assert latest['generated_at']=='2026-12-15T11:00:00+00:00'
    assert latest['last_success_at']=='2026-12-15T10:00:00+00:00'
