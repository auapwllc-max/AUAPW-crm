import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {SOURCE_COLUMNS} from '../src/schema.js';
import {AUTH_RPC,encodeAuthPayload} from '../src/staging-auth.js';

// HTTP-level checks for owner alerts: admin-only controls, CSRF/origin/content-type guards,
// revision conflicts, rate limits, shift reports on sign-out, the scheduled handler and
// that no secret value or phone number ever appears in a response or a log line.
// Synthetic staff accounts and fake credentials only; JustCall is replaced by a fake fetch.
const workerUrl=new URL('../src/worker.js',import.meta.url);
const source=readFileSync(workerUrl,'utf8').replace(/import\s*\{\s*UI_HTML\s*\}\s*from\s*['"]\.\/ui\.js['"];?/,'const UI_HTML="<title>Owner alerts route fixture</title>";')
 .replace(/from\s*(['"])\.\/([^'"]+)\1/g,(_,quote,file)=>'from '+JSON.stringify(new URL(file,workerUrl).href)).replace(/import\((['"])\.\/([^'"]+)\1\)/g,(_,quote,file)=>'import('+JSON.stringify(new URL(file,workerUrl).href)+')');
const {default:worker}=await import('data:text/javascript;base64,'+Buffer.from(source).toString('base64'));
const ORIGIN='https://portal.example',TOKEN='c'.repeat(64);
const ADMIN={id:'own-route-admin',name:'Fixture Administrator',email:'admin@example.invalid',role:'admin',is_active:1};
const MANAGER={id:'own-route-manager',name:'Fixture Manager',email:'manager@example.invalid',role:'manager',is_active:1};
const STAFF={id:'own-route-staff',name:'Fixture Staff',email:'staff@example.invalid',role:'staff',is_active:1};
const SALES={id:'own-route-sales',name:'Fixture Sales',email:'sales@example.invalid',role:'sales',is_active:1};
const SECRETS={JUSTCALL_API_KEY:'jc-route-key-SECRET-111',JUSTCALL_API_SECRET:'jc-route-secret-SECRET-222',JUSTCALL_FROM_NUMBER:'+15550002222',OWNER_PHONE:'+919811122233'};
const SCHEMAS=['schema.sql','ai-schema.sql','manual-records-schema.sql','knowledge-schema.sql','reviews-schema.sql','chat-schema.sql','dashboard-schema.sql','routing-schema.sql','crm-schema.sql','collaboration-schema.sql','oversight-schema.sql','pipeline-schema.sql','logistics-schema.sql','inventory-schema.sql','owner-alerts-schema.sql'];
const GETS=['/api/owner/status','/api/owner/report','/api/owner/health'];
const POSTS=['/api/owner/settings','/api/owner/send-now'];

function leaks(text){return [...Object.values(SECRETS),'9811122233','5550002222'].filter(value=>text.includes(value));}
function fixture(t,{user=ADMIN,secrets=SECRETS,schemas=SCHEMAS}={}){
 const src=new DatabaseSync(':memory:'),ops=new DatabaseSync(':memory:');t.after(()=>{src.close();ops.close();});
 for(const [table,columns] of Object.entries(SOURCE_COLUMNS))src.exec(`CREATE TABLE "${table}" (${columns.map(column=>'"'+column.key+'" '+(column.sqlType||'TEXT')).join(',')})`);
 for(const file of schemas)ops.exec(readFileSync(new URL('../'+file,import.meta.url),'utf8'));
 const insert=(table,row)=>{const k=Object.keys(row);src.prepare(`INSERT INTO "${table}" (${k.map(x=>'"'+x+'"').join(',')}) VALUES(${k.map(()=>'?').join(',')})`).run(...Object.values(row));};
 for(const person of [ADMIN,MANAGER,STAFF,SALES])insert('users',{...person,must_change_password:0,totp_enabled:1});
 const queries=[],pending=[],rpc=[];let session={user,mustChangePassword:false,mustEnrolTotp:false};
 function adapter(sql,readOnly=false){return {prepare(query){if(readOnly)assert.match(query,/^\s*SELECT\b/);function bound(params=[]){function record(){queries.push({query,readOnly});}function run(){record();if(readOnly)throw new Error('Source writes are forbidden');const result=sql.prepare(query).run(...params);return {meta:{changes:result.changes}};}return {bind:(...next)=>bound(next),async first(){record();return sql.prepare(query).get(...params)||null;},async all(){record();return {results:sql.prepare(query).all(...params)};},async run(){return run();},_run:run};}return bound();},async batch(statements){assert.equal(readOnly,false,'The staging source is never written');sql.exec('BEGIN IMMEDIATE');try{const result=statements.map(statement=>statement._run());sql.exec('COMMIT');return result;}catch(error){sql.exec('ROLLBACK');throw error;}}};}
 const env={OPS:adapter(ops),READ:adapter(src,true),...secrets,AI_QUEUE:{async send(){}},STAGING:{async fetch(request){
  const id=new URL(request.url).pathname.split('/').at(-1);rpc.push(id);
  const result=id===AUTH_RPC.session?session:id===AUTH_RPC.logout?{ok:true}:assert.fail('Unexpected authentication call');
  return new Response(JSON.stringify(encodeAuthPayload({result,error:undefined,context:{}}).t),{headers:{'content-type':'application/json','x-tss-serialized':'true'}});
 }}};
 async function call(path,{method='GET',body,origin=ORIGIN,csrf=true,contentType='application/json'}={}){
  const headers=new Headers({'cookie':`auapw_admin=synthetic-session; __Host-auapw_ops_csrf=${TOKEN}`});
  if(!['GET','HEAD'].includes(method)){if(origin!==null)headers.set('origin',origin);if(csrf)headers.set('x-csrf-token',TOKEN);headers.set('content-type',contentType);}
  const response=await worker.fetch(new Request(ORIGIN+path,{method,headers,body:body===undefined?undefined:JSON.stringify(body)}),env,{waitUntil(promise){pending.push(promise);}});
  const text=await response.text();await Promise.all(pending.splice(0));
  assert.deepEqual(leaks(text),[],path+' must not return a secret or phone number');
  return {response,data:JSON.parse(text)};
 }
 return {src,ops,env,queries,rpc,call,setSession(next){session={...session,...next};}};
}
// Every request to the network goes through this fake; nothing leaves the process.
function stubFetch(t,{status=200,body='{"status":"success"}'}={}){
 const original=globalThis.fetch,calls=[];
 globalThis.fetch=async(url,init)=>{calls.push({url:String(url),init});return new Response(body,{status,headers:{'content-type':'application/json'}});};
 t.after(()=>{globalThis.fetch=original;});
 return calls;
}
function captureLogs(t){
 const lines=[],originals={log:console.log,error:console.error,warn:console.warn,info:console.info};
 for(const key of Object.keys(originals))console[key]=(...args)=>lines.push(args.map(value=>typeof value==='string'?value:JSON.stringify(value)).join(' '));
 t.after(()=>Object.assign(console,originals));
 return lines;
}
async function goAway(f,{alertsEnabled=true}={}){
 const status=await f.call('/api/owner/status');
 const saved=await f.call('/api/owner/settings',{method:'POST',body:{expectedRevision:status.data.settings.revision,away:true,alertsEnabled}});
 assert.equal(saved.response.status,200,JSON.stringify(saved.data));return saved.data;
}

test('owner alert views and controls are for administrators only',async t=>{
 for(const user of [MANAGER,STAFF,SALES]){
  const f=fixture(t,{user});
  for(const path of GETS){const result=await f.call(path);assert.equal(result.response.status,403,path);assert.equal(result.data.code,'OWNER_FORBIDDEN');}
  for(const path of POSTS){const result=await f.call(path,{method:'POST',body:{expectedRevision:0,away:true}});assert.equal(result.response.status,403,path);}
  const meta=(await f.call('/api/meta')).data.ownerAlerts;assert.equal(meta.canManage,false);assert.equal(meta.away,undefined,'non-admins do not see the away state');
  assert.equal(f.ops.prepare("SELECT count(*) n FROM settings WHERE key='ownerAlerts'").get().n,0);
 }
 const f=fixture(t,{user:SALES});
 assert.equal((await f.call('/api/owner/shift-reports')).response.status,403,'agents do not see shift reports');
 f.setSession({user:{...SALES,role:'customer'}});
 for(const path of GETS)assert.ok([401,403].includes((await f.call(path)).response.status));
 f.setSession({user:ADMIN,mustEnrolTotp:true});
 for(const path of GETS)assert.ok([401,403].includes((await f.call(path)).response.status));
});

test('owner alert changes reject foreign origins, missing CSRF tokens, non-JSON bodies and wrong methods',async t=>{
 const f=fixture(t);const calls=stubFetch(t);
 for(const path of POSTS){
  assert.equal((await f.call(path,{method:'POST',body:{expectedRevision:0,away:true},origin:'https://foreign.example'})).response.status,403);
  assert.equal((await f.call(path,{method:'POST',body:{expectedRevision:0,away:true},csrf:false})).response.status,403);
  assert.equal((await f.call(path,{method:'POST',body:{expectedRevision:0,away:true},contentType:'text/plain'})).response.status,415);
  assert.equal((await f.call(path)).response.status,405);
 }
 for(const path of GETS)assert.equal((await f.call(path,{method:'POST',body:{}})).response.status,405,path);
 assert.equal((await f.call('/api/owner/unknown')).response.status,404);
 assert.equal(f.ops.prepare("SELECT count(*) n FROM settings WHERE key='ownerAlerts'").get().n,0);
 assert.equal(f.ops.prepare('SELECT count(*) n FROM ops_owner_alert_sends').get().n,0);
 assert.equal(calls.length,0);
});

test('the administrator toggles away and Owner alerts with revision checks and an audit trail',async t=>{
 const f=fixture(t);const logs=captureLogs(t);
 const meta=(await f.call('/api/meta')).data.ownerAlerts;assert.deepEqual({...meta},{canManage:true,canViewShiftReports:true,away:false,awaySince:null,alertsEnabled:false,revision:0,storageReady:true});
 const first=await f.call('/api/owner/settings',{method:'POST',body:{expectedRevision:0,away:true}});
 assert.equal(first.response.status,200);assert.equal(first.data.settings.away,true);assert.equal(first.data.sending.ready,false);assert.equal(first.data.sending.reason,'alerts_off');
 const stale=await f.call('/api/owner/settings',{method:'POST',body:{expectedRevision:0,alertsEnabled:true}});
 assert.equal(stale.response.status,409);assert.equal(stale.data.code,'OWNER_REVISION_CONFLICT');
 const bad=await f.call('/api/owner/settings',{method:'POST',body:{expectedRevision:1,ownerPhone:'+15551234567'}});
 assert.equal(bad.response.status,400);
 const on=await f.call('/api/owner/settings',{method:'POST',body:{expectedRevision:1,alertsEnabled:true}});
 assert.equal(on.data.sending.ready,true);assert.equal(on.data.settings.revision,2);
 assert.equal((await f.call('/api/meta')).data.ownerAlerts.away,true);
 assert.deepEqual(f.ops.prepare("SELECT action,actor_id FROM events WHERE module='owner' ORDER BY created_at").all().map(row=>[row.action,row.actor_id]),[['owner_marked_away',ADMIN.id],['owner_alerts_changed',ADMIN.id]]);
 // The live session is checked again before the change is saved.
 f.setSession({user:{...ADMIN,role:'manager'}});
 assert.equal((await f.call('/api/owner/settings',{method:'POST',body:{expectedRevision:2,away:false}})).response.status,403);
 assert.deepEqual(leaks(logs.join('\n')),[]);
});

test('status, preview and health show secret names and states only',async t=>{
 const f=fixture(t,{secrets:{...SECRETS,OPENAI_API_KEY:'sk-route-SECRET-openai'}});const logs=captureLogs(t);
 const status=await f.call('/api/owner/status');
 assert.equal(status.response.status,200);
 assert.deepEqual(status.data.secrets,[{name:'JUSTCALL_API_KEY',status:'configured'},{name:'JUSTCALL_API_SECRET',status:'configured'},{name:'JUSTCALL_FROM_NUMBER',status:'configured'},{name:'OWNER_PHONE',status:'configured'}]);
 assert.equal(status.data.call.available,false);assert.equal(status.data.sending.reason,'alerts_off');
 const report=await f.call('/api/owner/report');assert.equal(report.response.status,200);assert.match(report.data.text,/^AUAPW CRM/);
 const health=await f.call('/api/owner/health');assert.equal(health.response.status,200);
 assert.equal(health.data.bindings.find(b=>b.name==='STAGING').status,'present');assert.equal(health.data.bindings.find(b=>b.name==='IDENTITY').status,'missing');
 assert.equal(health.data.schemas.find(s=>s.file==='owner-alerts-schema.sql').status,'applied');
 assert.equal(health.data.secrets.flatMap(g=>g.items).find(i=>i.name==='OPENAI_API_KEY').status,'configured');
 assert.ok(!JSON.stringify(health.data).includes('sk-route-SECRET-openai'));
 const missing=fixture(t,{secrets:{JUSTCALL_API_KEY:SECRETS.JUSTCALL_API_KEY}});
 const partial=await missing.call('/api/owner/status');
 assert.deepEqual(partial.data.secrets.map(s=>s.status),['configured','missing','missing','missing']);
 assert.equal(partial.data.sending.reason,'secrets_missing');assert.deepEqual(partial.data.sending.missing,['JUSTCALL_API_SECRET','JUSTCALL_FROM_NUMBER','OWNER_PHONE']);
 assert.deepEqual(leaks(logs.join('\n')),[]);
});

test('views explain a missing owner alerts schema instead of failing',async t=>{
 const f=fixture(t,{schemas:SCHEMAS.filter(file=>file!=='owner-alerts-schema.sql')});
 const status=await f.call('/api/owner/status');assert.equal(status.response.status,200);assert.equal(status.data.storageReady,false);assert.match(status.data.notice,/owner-alerts-schema\.sql/);
 assert.equal((await f.call('/api/owner/health')).data.schemas.find(s=>s.file==='owner-alerts-schema.sql').status,'not applied');
 const shifts=await f.call('/api/owner/shift-reports');assert.equal(shifts.response.status,200);assert.equal(shifts.data.storageReady,false);
 assert.equal((await f.call('/api/meta')).response.status,200);
 // The away switch itself lives in the existing settings table and still works.
 assert.equal((await f.call('/api/owner/settings',{method:'POST',body:{expectedRevision:0,away:true,alertsEnabled:true}})).response.status,200);
 const calls=stubFetch(t);
 const sent=await f.call('/api/owner/send-now',{method:'POST',body:{}});
 assert.equal(sent.response.status,503);assert.equal(sent.data.code,'OWNER_STORAGE_UNAVAILABLE');assert.equal(calls.length,0,'nothing is sent when attempts cannot be recorded');
});

test('Send report now sends one fake SMS, then waits; nothing is sent while the switch is off',async t=>{
 const f=fixture(t);const calls=stubFetch(t);const logs=captureLogs(t);
 await goAway(f,{alertsEnabled:false});
 const off=await f.call('/api/owner/send-now',{method:'POST',body:{}});
 assert.equal(off.response.status,409);assert.equal(off.data.code,'OWNER_SENDING_OFF');assert.equal(calls.length,0);
 const status=await f.call('/api/owner/status');
 await f.call('/api/owner/settings',{method:'POST',body:{expectedRevision:status.data.settings.revision,alertsEnabled:true}});
 const sent=await f.call('/api/owner/send-now',{method:'POST',body:{}});
 assert.equal(sent.response.status,200);assert.deepEqual(sent.data,{ok:true,status:'sent',reason:'',httpStatus:200});
 assert.equal(calls.length,1);
 assert.equal(calls[0].url,'https://api.justcall.io/v2.1/texts/new');assert.equal(calls[0].init.method,'POST');
 assert.equal(calls[0].init.headers.Authorization,SECRETS.JUSTCALL_API_KEY+':'+SECRETS.JUSTCALL_API_SECRET);
 const body=JSON.parse(calls[0].init.body);assert.deepEqual(Object.keys(body).sort(),['body','contact_number','justcall_number']);
 assert.equal(body.contact_number,SECRETS.OWNER_PHONE);assert.equal(body.justcall_number,SECRETS.JUSTCALL_FROM_NUMBER);assert.match(body.body,/^AUAPW CRM/);
 const again=await f.call('/api/owner/send-now',{method:'POST',body:{}});
 assert.equal(again.response.status,429);assert.equal(again.data.code,'OWNER_RATE_LIMITED');assert.equal(calls.length,1);
 const history=(await f.call('/api/owner/status')).data.sends;
 assert.deepEqual(history.map(row=>[row.kind,row.status]),[['test','sent']]);
 assert.deepEqual(leaks(JSON.stringify(f.ops.prepare('SELECT * FROM ops_owner_alert_sends').all())),[]);
 assert.deepEqual(leaks(JSON.stringify(f.ops.prepare('SELECT * FROM events').all())),[]);
 assert.deepEqual(leaks(logs.join('\n')),[]);
});

test('a failed provider call is reported as a status without the provider response',async t=>{
 const f=fixture(t);const calls=stubFetch(t,{status:401,body:JSON.stringify({message:'Invalid credentials '+SECRETS.JUSTCALL_API_KEY,to:SECRETS.OWNER_PHONE})});const logs=captureLogs(t);
 await goAway(f);
 const failed=await f.call('/api/owner/send-now',{method:'POST',body:{}});
 assert.equal(failed.response.status,502);assert.deepEqual(failed.data,{ok:false,status:'failed',reason:'http_401',httpStatus:401});
 assert.equal(calls.length,1);
 assert.deepEqual({...f.ops.prepare('SELECT kind,status,http_status,reason FROM ops_owner_alert_sends').get()},{kind:'test',status:'failed',http_status:401,reason:'http_401'});
 assert.deepEqual(leaks(logs.join('\n')),[]);
});

test('three warned or blocked stage moves escalate at once to the owner while away',async t=>{
 const f=fixture(t,{user:SALES});const calls=stubFetch(t);
 f.ops.prepare("INSERT INTO ops_team_members(user_id,team,is_manager,updated_by,updated_at) VALUES(?,?,?,?,?)").run(SALES.id,'sales',0,'fixture',new Date().toISOString());
 f.ops.prepare("INSERT INTO ops_team_members(user_id,team,is_manager,updated_by,updated_at) VALUES(?,?,?,?,?)").run(MANAGER.id,'sales',1,'fixture',new Date().toISOString());
 f.setSession({user:ADMIN});await goAway(f);f.setSession({user:SALES});
 const {checkEscalations}=await import('../src/owner-alerts.js');
 // Record two warnings directly, the way the pipeline pre-check does.
 const precheck=(id,record)=>f.ops.prepare("INSERT INTO ops_stage_prechecks(id,request_id,module,record_id,actor_id,actor_role,team,action,from_stage,to_stage,outcome,applied,acknowledged,findings_json,created_at) VALUES(?,?,'leads',?,?,'sales','sales','set_stage','new','quoted','warning',0,0,'[]',?)").run(id,'rq-'+id,record,SALES.id,new Date().toISOString());
 precheck('w1','L-1');precheck('w2','L-2');
 assert.deepEqual(await checkEscalations(f.env),[]);
 assert.equal(calls.length,0);
 precheck('w3','L-3');
 await worker.scheduled({cron:'*/15 * * * *',scheduledTime:Date.now()},f.env,{waitUntil(){}});
 const escalation=f.ops.prepare('SELECT agent_id,team,event_count,owner_notified FROM ops_owner_escalations').get();
 assert.deepEqual({...escalation},{agent_id:SALES.id,team:'sales',event_count:3,owner_notified:1});
 const texts=calls.filter(call=>call.url.startsWith('https://api.justcall.io/')).map(call=>JSON.parse(call.init.body).body);
 assert.equal(texts.length,1);assert.match(texts[0],/^AUAPW CRM URGENT: Fixture \(Sales\) had 3 pipeline warnings or blocks in 24h/);
 assert.ok(!texts[0].includes('Fixture Sales'),'only the first name is used');
 // The sales manager sees the escalation in their alerts; it also appears on the owner page.
 f.setSession({user:MANAGER});
 const alerts=await f.call('/api/alerts?since='+encodeURIComponent(new Date(Date.now()-3600000).toISOString()));
 assert.ok(alerts.data.alerts.some(item=>item.kind==='escalation'),JSON.stringify(alerts.data));
 f.setSession({user:ADMIN});
 const status=await f.call('/api/owner/status');assert.equal(status.data.escalations.length,1);
 assert.ok(status.data.cron.lastRunAt);
});

test('signing out records the agent\'s shift counts for managers to review',async t=>{
 const f=fixture(t,{user:SALES});
 f.ops.prepare("INSERT INTO ops_team_members(user_id,team,is_manager,updated_by,updated_at) VALUES(?,?,?,?,?)").run(SALES.id,'sales',0,'fixture',new Date().toISOString());
 f.ops.prepare("INSERT INTO ops_team_members(user_id,team,is_manager,updated_by,updated_at) VALUES(?,?,?,?,?)").run(MANAGER.id,'sales',1,'fixture',new Date().toISOString());
 f.ops.prepare("INSERT INTO events(id,actor_id,actor_name,actor_role,action,module,record_id,outcome,detail,created_at) VALUES('e1',?,?,'sales','record_opened','leads','L-1','opened','Customer Priya Example',?)").run(SALES.id,SALES.name,new Date().toISOString());
 const out=await f.call('/api/logout',{method:'POST',body:{}});
 assert.equal(out.response.status,200,JSON.stringify(out.data));
 assert.ok(f.rpc.includes(AUTH_RPC.logout));
 const row=f.ops.prepare('SELECT user_id,source,counts_json FROM ops_shift_reports').get();
 assert.equal(row.user_id,SALES.id);assert.equal(row.source,'sign_out');assert.equal(JSON.parse(row.counts_json).recordsOpened,1);
 assert.ok(!row.counts_json.includes('Priya'));
 f.setSession({user:MANAGER});
 const reports=await f.call('/api/owner/shift-reports');
 assert.equal(reports.response.status,200);assert.deepEqual(reports.data.agents.map(agent=>[agent.userId,agent.source]),[[SALES.id,'sign_out']]);
 assert.equal((await f.call('/api/owner/shift-reports?day=not-a-day')).response.status,400);
 assert.equal((await f.call('/api/meta')).data.ownerAlerts.canViewShiftReports,true);
});

test('the scheduled handler never sends without all four secrets and still runs the rest of the schedule',async t=>{
 const f=fixture(t,{secrets:{JUSTCALL_API_KEY:SECRETS.JUSTCALL_API_KEY,JUSTCALL_API_SECRET:SECRETS.JUSTCALL_API_SECRET,JUSTCALL_FROM_NUMBER:SECRETS.JUSTCALL_FROM_NUMBER}});
 const calls=stubFetch(t);const logs=captureLogs(t);
 await goAway(f);
 f.ops.prepare("INSERT INTO settings(key,value) VALUES('ownerAlerts',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(JSON.stringify({away:true,awaySince:new Date(Date.now()-5*3600000).toISOString(),alertsEnabled:true,revision:9}));
 await worker.scheduled({cron:'*/15 * * * *',scheduledTime:Date.now()},f.env,{waitUntil(){}});
 assert.equal(calls.filter(call=>call.url.includes('justcall')).length,0);
 assert.equal(f.ops.prepare('SELECT count(*) n FROM ops_owner_alert_sends').get().n,0);
 const cron=JSON.parse(f.ops.prepare("SELECT value FROM settings WHERE key='ownerAlertsCron'").get().value);
 assert.equal(cron.delivery.state,'secrets_missing');
 assert.ok(f.ops.prepare("SELECT 1 FROM deploy_checks WHERE id='scheduler'").get(),'the existing schedule still runs');
 assert.deepEqual(leaks(logs.join('\n')),[]);
});
