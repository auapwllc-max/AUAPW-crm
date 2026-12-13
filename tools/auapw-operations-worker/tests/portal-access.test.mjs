import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {SOURCE_COLUMNS} from '../src/schema.js';
import {AUTH_RPC,encodeAuthPayload} from '../src/staging-auth.js';
import {TEAMS} from '../src/ai.js';
import {reportingPeriods} from '../src/periods.js';

const workerUrl=new URL('../src/worker.js',import.meta.url);
const source=readFileSync(workerUrl,'utf8').replace(/import\s*\{\s*UI_HTML\s*\}\s*from\s*['"]\.\/ui\.js['"];?/,'const UI_HTML="<title>Team access fixture</title>";')
 .replace(/from\s*(['"])\.\/([^'"]+)\1/g,(_,quote,file)=>'from '+JSON.stringify(new URL(file,workerUrl).href)).replace(/import\((['"])\.\/([^'"]+)\1\)/g,(_,quote,file)=>'import('+JSON.stringify(new URL(file,workerUrl).href)+')');
const {default:worker,scheduledRun}=await import('data:text/javascript;base64,'+Buffer.from(source).toString('base64'));
const ORIGIN='https://portal.example',TOKEN='c'.repeat(64);
const SALES={id:'workspace-sales',name:'Synthetic Sales',email:'sales@example.invalid',role:'sales',is_active:1};
const OTHER={id:'workspace-other',name:'Other Staff',email:'other@example.invalid',role:'staff',is_active:1};
const MANAGER={id:'workspace-manager',name:'Synthetic Manager',email:'manager@example.invalid',role:'manager',is_active:1};
const ADMIN={id:'workspace-admin',name:'Synthetic Administrator',email:'admin@example.invalid',role:'admin',is_active:1};
const preference={emailClient:'gmail',displayName:'Staff signature',signature:'Kind regards,\nAUAPW',justcallEmail:'staff@example.invalid',justcallLine:'Sales line'};
const costInput=()=>({requestId:crypto.randomUUID(),expectedRevision:0,purchaseCents:10000,shippingCents:500,otherCents:200,note:'Verified fixture costs'});
const taskInput=(extra={})=>({action:'create',requestId:crypto.randomUUID(),module:'leads',recordId:'own-lead',kind:'call',title:'Confirm the part details',note:'Internal follow-up',dueAt:new Date(Date.now()+3600000).toISOString(),...extra});

function fixture(t,user=SALES){
 const source=new DatabaseSync(':memory:'),ops=new DatabaseSync(':memory:');t.after(()=>{source.close();ops.close();});
 for(const [table,columns] of Object.entries(SOURCE_COLUMNS))source.exec(`CREATE TABLE "${table}" (${columns.map(column=>'"'+column.key+'" '+(column.sqlType||'TEXT')).join(',')})`);
 source.exec('CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY,value TEXT)');
 for(const file of ['schema.sql','ai-schema.sql','manual-records-schema.sql','knowledge-schema.sql','reviews-schema.sql','chat-schema.sql','dashboard-schema.sql','routing-schema.sql','crm-schema.sql','collaboration-schema.sql','portal-access-schema.sql'])ops.exec(readFileSync(new URL('../'+file,import.meta.url),'utf8'));
 const queries=[],queued=[],state={afterRead:null,onAuth:null,authCalls:0,modelCalls:0},pending=[];
 const created=new Date((Date.parse(reportingPeriods().current.from)+Date.now())/2).toISOString();
 function insert(table,row){const fields=Object.keys(row);source.prepare(`INSERT INTO "${table}" (${fields.map(field=>'"'+field+'"').join(',')}) VALUES(${fields.map(()=>'?').join(',')})`).run(...Object.values(row));}
 for(const person of [SALES,OTHER,MANAGER,ADMIN])insert('users',{...person,must_change_password:0,totp_enabled:1});
 for(const [id,total] of [['own-order',30000],['other-order',900000]])insert('orders',{id,order_number:id,status:'paid',payment_status:'paid',currency:'USD',subtotal_cents:total,shipping_cents:0,tax_cents:0,total_cents:total,created_at:created,updated_at:created,paid_at:created,assigned_to:''});
 insert('parts_requests',{id:'own-lead',status:'new',created_at:created,updated_at:created});insert('parts_requests',{id:'other-lead',status:'new',created_at:created,updated_at:created});
 const assign=(module,id,owner)=>ops.prepare('INSERT INTO record_state(module,record_id,assigned_to) VALUES(?,?,?) ON CONFLICT(module,record_id) DO UPDATE SET assigned_to=excluded.assigned_to,updated_at=strftime(\'%Y-%m-%dT%H:%M:%fZ\',\'now\')').run(module,id,owner);
 assign('orders','own-order',SALES.id);assign('orders','other-order',OTHER.id);assign('leads','own-lead',SALES.id);assign('leads','other-lead',OTHER.id);
 let session={user,mustChangePassword:false,mustEnrolTotp:false};
 function adapter(sql,readOnly=false){return {prepare(query){if(readOnly)assert.match(query,/^SELECT\b/);function bound(params=[]){function record(){queries.push({query,readOnly});assert.ok(params.length<=100);}function after(value){if(state.afterRead)state.afterRead(query,readOnly);return value;}function run(){record();const result=sql.prepare(query).run(...params);return {meta:{changes:result.changes}};}return {bind:(...next)=>bound(next),async first(){record();return after(sql.prepare(query).get(...params)||null);},async all(){record();return after({results:sql.prepare(query).all(...params)});},async run(){return run();},_run:run};}return bound();},async batch(statements){assert.equal(readOnly,false);ops.exec('BEGIN IMMEDIATE');try{const result=statements.map(statement=>statement._run());ops.exec('COMMIT');return result;}catch(error){ops.exec('ROLLBACK');throw error;}}};}
 const env={OPS:adapter(ops),READ:adapter(source,true),STAGING:{async fetch(request){state.authCalls++;if(state.onAuth)state.onAuth(state.authCalls);assert.equal(new URL(request.url).pathname.split('/').at(-1),AUTH_RPC.session);return new Response(JSON.stringify(encodeAuthPayload({result:session,error:undefined,context:{}}).t),{headers:{'content-type':'application/json','x-tss-serialized':'true'}});}},AI_QUEUE:{async send(value){queued.push(value);}},AI:{async run(_model,input){state.modelCalls++;const context=JSON.parse(input.messages[1].content);return {response:{summary:'Synthetic bounded result',suggestions:[],draft:'',evidence:[context.evidencePaths[0],...(context.knowledge?.length?['knowledge.0.content']:[])],limitations:[]}};}}};
 async function call(path,{method='GET',body,origin=ORIGIN,csrf=true,contentType='application/json'}={}){const headers=new Headers({'cookie':`auapw_admin=synthetic-session; __Host-auapw_ops_csrf=${TOKEN}`});if(!['GET','HEAD'].includes(method)){if(origin!==null)headers.set('origin',origin);if(csrf)headers.set('x-csrf-token',TOKEN);headers.set('content-type',contentType);}const response=await worker.fetch(new Request(ORIGIN+path,{method,headers,body:body===undefined?undefined:JSON.stringify(body)}),env,{waitUntil(promise){pending.push(promise);}});const data=await response.json();await Promise.all(pending.splice(0));return {response,data};}
 return {source,ops,env,state,queries,queued,call,insert,assign,created,setSession(next){session={...session,...next};}};
}

// Build phase 1: teams, access levels and landing pages.
const save=(f,userId,{team='sales',accessLevel='limited',assistantEnabled=true,expectedRevision=0}={})=>f.call('/api/admin/portal-access',{method:'POST',body:{requestId:crypto.randomUUID(),userId,team,accessLevel,assistantEnabled,expectedRevision}});
const moduleKeys=data=>data.modules.map(module=>module.key).sort();

test('without a saved team, Sales keeps today’s workspaces and lands on the overview',async t=>{
 const f=fixture(t);const meta=(await f.call('/api/meta')).data;
 assert.deepEqual(meta.portalAccess,{team:null,teamLabel:null,accessLevel:'limited',assistantEnabled:true,landing:'overview',ready:true});
 assert.ok(['leads','orders','tickets','customers'].every(key=>moduleKeys(meta).includes(key)));
 const orders=(await f.call('/api/records/orders')).data;assert.equal(orders.limitedToAssigned,false);assert.equal(orders.total,2);
});

test('only the administrator can read or change team access',async t=>{
 const f=fixture(t,MANAGER);
 assert.equal((await f.call('/api/admin/portal-access')).response.status,403);
 assert.equal((await save(f,SALES.id)).response.status,403);
 f.setSession({user:SALES});assert.equal((await save(f,SALES.id,{accessLevel:'all'})).response.status,403);
 assert.equal(f.ops.prepare('SELECT count(*) AS n FROM ops_portal_access').get().n,0);
 f.setSession({user:ADMIN});const list=(await f.call('/api/admin/portal-access')).data;
 assert.deepEqual(list.teams.map(team=>team.key),['sales','billing','buying_shipping','support','marketing','developer']);
 const sales=list.rows.find(row=>row.id===SALES.id),manager=list.rows.find(row=>row.id===MANAGER.id);
 assert.equal(sales.editable,true);assert.equal(sales.team,null);assert.equal(manager.editable,false);assert.equal(manager.accessLevel,'all');
});

test('a Limited team member sees only their team’s workspaces and their own assigned orders',async t=>{
 const f=fixture(t,ADMIN);const saved=await save(f,SALES.id,{team:'billing'});
 assert.equal(saved.response.status,200);assert.equal(saved.data.access.team,'billing');assert.equal(saved.data.access.revision,1);
 const audit=f.ops.prepare("SELECT actor_id,action,record_id,outcome FROM events WHERE action='portal_access_changed'").all();
 assert.deepEqual(audit.map(row=>({...row})),[{actor_id:ADMIN.id,action:'portal_access_changed',record_id:SALES.id,outcome:'limited'}]);
 f.setSession({user:SALES});const meta=(await f.call('/api/meta')).data;
 assert.deepEqual(moduleKeys(meta),['orders']);assert.equal(meta.portalAccess.team,'billing');assert.equal(meta.portalAccess.landing,'team/billing');
 for(const path of ['/api/records/leads','/api/records/tickets','/api/records/customers','/api/records/leads/own-lead?track=0'])assert.equal((await f.call(path)).response.status,403,path);
 const orders=(await f.call('/api/records/orders?scope=all')).data;
 assert.equal(orders.limitedToAssigned,true);assert.equal(orders.scope,'mine');assert.deepEqual(orders.rows.map(row=>row.id),['own-order']);
 assert.equal((await f.call('/api/records/orders/own-order?track=0')).response.status,200);
 assert.equal((await f.call('/api/records/orders/other-order?track=0')).response.status,404);
 const overview=(await f.call('/api/overview')).data;assert.deepEqual(Object.keys(overview.counts),['orders']);
});

test('All access shows every record in the team’s workspaces but never another team’s',async t=>{
 const f=fixture(t,ADMIN);await save(f,SALES.id,{team:'billing',accessLevel:'all'});
 f.setSession({user:SALES});
 const orders=(await f.call('/api/records/orders')).data;assert.equal(orders.limitedToAssigned,false);assert.equal(orders.total,2);
 assert.equal((await f.call('/api/records/orders/other-order?track=0')).response.status,200);
 assert.equal((await f.call('/api/records/leads')).response.status,403);
});

test('each team lands on its own workspace',async t=>{
 const f=fixture(t,ADMIN);const expected={sales:'leads',billing:'team/billing',buying_shipping:'team/buying_shipping',support:'team/support',marketing:'overview',developer:'settings'};
 let revision=0;
 for(const [team,landing] of Object.entries(expected)){
  f.setSession({user:ADMIN});const saved=await save(f,OTHER.id,{team,expectedRevision:revision});assert.equal(saved.response.status,200,team);revision=saved.data.access.revision;
  f.setSession({user:OTHER});const meta=(await f.call('/api/meta')).data;assert.equal(meta.portalAccess.landing,landing,team);
  if(['marketing','developer'].includes(team))assert.deepEqual(moduleKeys(meta),[],team);
 }
});

test('managers see every workspace except inventory, and teams apply only to Sales and Staff',async t=>{
 const f=fixture(t,MANAGER);const meta=(await f.call('/api/meta')).data;
 assert.ok(!moduleKeys(meta).includes('parts'));assert.ok(moduleKeys(meta).includes('refunds'));assert.equal(meta.portalAccess.accessLevel,'all');
 assert.equal((await f.call('/api/records/parts')).response.status,403);
 f.setSession({user:ADMIN});assert.ok(moduleKeys((await f.call('/api/meta')).data).includes('parts'));
 const refused=await save(f,MANAGER.id);assert.equal(refused.response.status,409);assert.equal(refused.data.code,'PORTAL_ACCESS_ROLE');
});

test('a stale revision cannot overwrite a newer access change, and clearing restores today’s access',async t=>{
 const f=fixture(t,ADMIN);await save(f,SALES.id,{team:'support'});
 const stale=await save(f,SALES.id,{team:'sales',expectedRevision:0});assert.equal(stale.response.status,409);assert.equal(stale.data.code,'PORTAL_ACCESS_CONFLICT');
 const cleared=await save(f,SALES.id,{team:null,expectedRevision:1});assert.equal(cleared.response.status,200);assert.equal(cleared.data.access.team,null);
 f.setSession({user:SALES});const meta=(await f.call('/api/meta')).data;assert.equal(meta.portalAccess.team,null);assert.ok(moduleKeys(meta).includes('leads'));
});

test('turning the assistant off blocks assistant requests and on-open analysis',async t=>{
 const f=fixture(t,ADMIN);await save(f,SALES.id,{team:'sales',assistantEnabled:false});
 f.setSession({user:SALES});
 const opened=(await f.call('/api/records/leads/own-lead')).data;assert.equal(opened.automaticJob,null);
 const asked=await f.call('/api/ai/jobs',{method:'POST',body:{module:'leads',recordId:'own-lead',team:'sales'}});
 assert.equal(asked.response.status,403);assert.equal(asked.data.code,'ASSISTANT_DISABLED');
 assert.equal(f.ops.prepare('SELECT count(*) AS n FROM ai_jobs').get().n,0);
});

test('team access rejects unsupported fields and unknown teams before any change',async t=>{
 const f=fixture(t,ADMIN);
 for(const body of [{requestId:crypto.randomUUID(),userId:SALES.id,team:'finance',accessLevel:'limited',assistantEnabled:true,expectedRevision:0},
  {requestId:crypto.randomUUID(),userId:SALES.id,team:'sales',accessLevel:'owner',assistantEnabled:true,expectedRevision:0},
  {requestId:crypto.randomUUID(),userId:SALES.id,team:'sales',accessLevel:'limited',assistantEnabled:true,expectedRevision:0,role:'admin'}])
  assert.equal((await f.call('/api/admin/portal-access',{method:'POST',body})).response.status,400);
 assert.equal(f.ops.prepare('SELECT count(*) AS n FROM ops_portal_access').get().n,0);
});

test('before the migration is applied, everyone keeps today’s access',async t=>{
 const f=fixture(t);f.ops.exec('DROP TABLE ops_portal_access');
 const meta=(await f.call('/api/meta')).data;assert.equal(meta.portalAccess.ready,false);assert.ok(moduleKeys(meta).includes('leads'));
 assert.equal((await f.call('/api/records/orders')).data.total,2);
});
