import subprocess,json,hmac,hashlib
U=lambda n:f'00000000-0000-0000-0000-{n:012d}'
A,B,SA,SB=map(U,[1,2,201,102])
def quote(x):return "'"+str(x).replace("'","''")+"'"
def sql(x):
 p=subprocess.run(['psql','-XqAt','-v','ON_ERROR_STOP=1','-c',x],capture_output=True,text=True)
 if p.returncode:raise RuntimeError(p.stderr)
 return p.stdout.strip().splitlines()[-1] if p.stdout.strip() else ''
def call(u,sid,stmt):
 return sql("begin;set local role authenticated;select set_config('request.jwt.sub','"+u+"',true);select set_config('request.jwt.claims',"+quote(json.dumps({'session_id':sid}))+",true);"+stmt+";commit;")
def count():return int(sql('select count(*) from net.qa_http_calls'))
def req(u,sid,seats,kind):
 return json.loads(call(u,sid,f"select bol_discount_{kind}('jj-lq',current_date+3,'09:30',0,3,array[{','.join(quote(x) for x in seats)}]::text[],'Grupo QA despacho',10500)"))
assert sql("select jobname||'|'||schedule from cron.qa_jobs")=='panamericano-push-descuentos|* * * * *'
assert count()==0
assert sql('select bol_push_tick()')=='f'
sql(f"insert into auth.sessions(id,user_id) values('{SA}','{A}');")
ep='https://fcm.googleapis.com/fcm/send/schedulerqa'
call(A,SA,f"select bol_push_register('{ep}',repeat('B',87),repeat('A',22))")
# No historical events for this newly registered device.
assert sql('select bol_push_tick()')=='f'
assert req(A,SA,['11','12'],'direct')['status']=='aprobada'
assert count()==0
r=req(B,SB,['13','14'],'request')
assert count()==1
x=json.loads(sql("select to_jsonb(c) from net.qa_http_calls c order by id desc limit 1"))
assert x['url']=='https://panamericanoweb.vercel.app/api/push/dispatch' and x['timeout_milliseconds']==10000
b=x['body'];assert set(b)=={'ts','nonce','signature'}
assert b['signature']==hmac.new(b'qa-hmac-only',(str(b['ts'])+':'+b['nonce']).encode(),hashlib.sha256).hexdigest()
# rollback should not persist a queue request.
sql(f"begin;set local role authenticated;select set_config('request.jwt.sub','{B}',true);select bol_discount_request('jj-lq',current_date+3,'09:30',0,3,array['15','16']::text[],'QA rollback',10500);rollback;")
assert count()==1
# Signed dispatcher claims exactly this request. No network in QA.
j=json.loads(sql(f"begin;set local role service_role;select bol_push_claim({b['ts']},'{b['nonce']}','{b['signature']}');commit;"))
assert len(j['jobs'])==1 and j['jobs'][0]['request_id']==r['id']
job=j['jobs'][0]
assert sql(f"begin;set local role service_role;select bol_push_finish('{job['id']}','{job['lease']}','sent');commit;")=='t'
assert sql('select bol_push_tick()')=='f' and count()==1
sql('update bol_push_config_state set enabled=false')
req(B,SB,['17','18'],'request')
assert count()==1
print('PASS scheduler: no empty/disabled calls, deferred direct-admin no alert, rollback, HMAC exact, pending wake and no duplicate after sent. Stub network/cron only.')
