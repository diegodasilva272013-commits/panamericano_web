import subprocess,json,uuid,hmac,hashlib,time
U=lambda n:f'00000000-0000-0000-0000-{n:012d}'
A,B,C,D=map(U,[1,2,3,4]); SA,SB,SC,SD=map(U,[101,102,103,104])
SS='San Salvador de Jujuy'
def q(s):return "'"+str(s).replace("'","''")+"'"
def sql(s,fail=None):
 p=subprocess.run(['psql','-XqAt','-v','ON_ERROR_STOP=1','-c',s],capture_output=True,text=True)
 if fail:
  assert p.returncode and fail in p.stderr,(p.returncode,p.stderr)
  return
 if p.returncode:raise RuntimeError(p.stderr)
 return p.stdout.strip().splitlines()[-1] if p.stdout.strip() else ''
def as_user(u,sid,s):
 return f"set local role authenticated;select set_config('request.jwt.sub','{u}',true);select set_config('request.jwt.claims',{q(json.dumps({'session_id':sid}))},true);"+s
def call(u,sid,s,fail=None):return sql('begin;'+as_user(u,sid,s)+';commit;',fail)
def srv(s,fail=None):return sql('begin;set local role service_role;'+s+';commit;',fail)
def claim(nonce=None,sig=None,fail=None):
 ts=int(time.time());nonce=nonce or str(uuid.uuid4());sig=sig or hmac.new(b'qa-hmac-only',f'{ts}:{nonce}'.encode(),hashlib.sha256).hexdigest()
 j=srv(f"select public.bol_push_claim({ts},'{nonce}','{sig}')",fail)
 return json.loads(j) if j else None
def request(u,sid,seats,mode='request'):
 args=f"'jj-lq',current_date+3,'09:30',0,3,array[{','.join(q(s) for s in seats)}]::text[],'Grupo QA',10500"
 return json.loads(call(u,sid,f"select public.bol_discount_{mode}({args})"))
def register(u,sid,e,fail=None):return call(u,sid,f"select public.bol_push_register({q(e)},{q('B'*87)},{q('A'*22)})",fail)
def finish(j,res):return srv(f"select public.bol_push_finish('{j['id']}','{j['lease']}','{res}')")
def auth(j):return srv(f"select public.bol_push_authorize('{j['id']}','{j['lease']}')")
def pending_jobs():return int(sql("select count(*) from bol_push_deliveries where state in ('pending','retry','claimed')"))
e1='https://fcm.googleapis.com/fcm/send/qa1';e2='https://updates.push.services.mozilla.com/wpush/v2/qa2';e3='https://web.push.apple.com/qa3'
sql(f"insert into auth.users(id,email) values('{A}','admin@qa'),('{B}','boletero@qa'),('{C}','boletero2@qa'),('{D}','admin2@qa');insert into auth.sessions(id,user_id) values('{SA}','{A}'),('{SB}','{B}'),('{SC}','{C}'),('{SD}','{D}');insert into admins(user_id,email) values('{A}','admin@qa'),('{D}','admin2@qa');insert into staff(user_id,username,name,boleteria,role) values('{B}','qa-bol','Boletero QA','{SS}','boleteria'),('{C}','qa-bol2','Boletero 2 QA','{SS}','boleteria')")
data={'booking':{'enabled':True,'maxSeats':6,'daysAhead':60,'cutoffMinutes':30,'directOnly':True,'discountMaxPct':50},'routes':[{'id':'jj-lq','from':SS,'to':'La Quiaca','stops':['Tilcara','Humahuaca','La Quiaca'],'times':['09:30'],'direct':['09:30'],'fares':{'Tilcara':5000,'Humahuaca':9000,'La Quiaca':15000},'pairFares':{SS:{'La Quiaca':15000}}}]}
sql("insert into site_content(id,data) values('main',"+q(json.dumps(data))+"::jsonb)")
w=json.loads(call(A,SA,f"select public.bol_window_save(null,'QA ventana','{SS}',true,true)"))['id']
for u in (B,C): call(A,SA,f"select public.bol_window_assign('{w}','{u}',true)")
for u,sid in [(A,SA),(B,SB),(C,SC)]:call(u,sid,f"select public.bol_cash_open('{w}',1000)")
assert json.loads(call(A,SA,'select bol_push_config()'))['enabled']==False
register(A,SA,e1,'no están habilitados')
disabled=request(B,SB,['1','2'])
assert sql("select count(*) from bol_push_events")=='0'
sql("update bol_push_config_state set enabled=true,public_key=repeat('B',87);insert into vault.decrypted_secrets values ('pan_push_dispatch_hmac','qa-hmac-only'),('pan_push_vapid_private','qa-private-key-only')")
register(B,SB,e1,'PERMISO')
register(A,SA,'https://fcm.googleapis.com.evil.test/qa','no compatible')
register(A,SA,'https://fcm.googleapis.com@evil.test/qa','no compatible')
sql('begin;set local role anon;select bol_push_config();commit;','permission denied')
sql('begin;set local role authenticated;select * from bol_push_subscriptions;commit;','permission denied')
sql('begin;set local role authenticated;select bol_push_claim(0,gen_random_uuid(),repeat(\'a\',64));commit;','permission denied')
for u,sid,e in [(A,SA,e1),(A,SA,e2),(D,SD,e3)]:assert json.loads(register(u,sid,e))['active']
assert call(A,SA,f'select bol_push_status({q(e1)})')=='t'
generation=sql(f"select generation from bol_push_subscriptions where endpoint={q(e1)}")
register(A,SA,e1);assert sql(f"select generation from bol_push_subscriptions where endpoint={q(e1)}")==generation
print('PASS: disabled, opt-in, roles, session, endpoints, private RLS, idempotent registration')
# direct admin creates then approves in the same transaction; only pending seller request can claim.
direct=request(A,SA,['3','4'],'direct');assert direct['status']=='aprobada'
pending=request(B,SB,['5','6'])
# rollback cannot leave an outbox event
sql('begin;'+as_user(B,SB,"select public.bol_discount_request('jj-lq',current_date+3,'09:30',0,3,array['7','8']::text[],'Rollback QA',10500)")+';rollback;')
assert sql('select count(*) from bol_push_events')=='2'
claim(sig='0'*64,fail='Firma de aviso inválida')
nonce=str(uuid.uuid4());j=claim(nonce=nonce);assert len(j['jobs'])==3 and {x['request_id'] for x in j['jobs']}=={pending['id']}
claim(nonce=nonce,fail='Aviso repetido')
assert claim()['jobs']==[]
assert j['private_key']=='qa-private-key-only'
mapj={json.loads(auth(x))['endpoint']:x for x in j['jobs']}
assert all(set(json.loads(auth(x)))=={'request_id','endpoint','keys'} for x in j['jobs'])
assert finish(mapj[e1],'sent')=='t'
assert finish(mapj[e2],'retry')=='t'
assert finish(mapj[e3],'gone')=='t'
assert call(D,SD,f'select bol_push_status({q(e3)})')=='f'
assert finish(mapj[e1],'sent')=='f'
sql("update bol_push_deliveries set next_attempt_at=now()-interval '1 second' where state='retry'")
r=claim()['jobs'];assert len(r)==1 and r[0]['attempts']==2
# Approve the request while retry claimed; next authorization must not send.
call(A,SA,f"select bol_discount_decide('{pending['id']}',true,'precio',10500,'QA',30)")
assert auth(r[0])==''
assert pending_jobs()==0
print('PASS: direct admin no alert, rollback, signature and replay, fanout, lease, retry, gone, late approval')
# shared device ownership transfer, logout and permission revocation after claim.
register(D,SD,e3)
p2=request(B,SB,['9','10'])
j2=claim()['jobs'];assert len(j2)==3
by={json.loads(auth(x))['endpoint']:x for x in j2}
register(D,SD,e1)
assert call(A,SA,f'select bol_push_status({q(e1)})')=='f'
assert auth(by[e1])==''
sql(f"delete from auth.sessions where id='{SA}'")
assert auth(by[e2])==''
sql(f"delete from admins where user_id='{D}'")
assert auth(by[e3])==''
assert pending_jobs()==0
assert sql('select count(*) from tickets')=='0' and sql('select count(*) from payments')=='0'
print('PASS: shared browser reassignment, logout, permission revocation, no sales or payments')
