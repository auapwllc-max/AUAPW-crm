import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {SOURCE_COLUMNS} from '../src/schema.js';
import {AUTH_RPC,encodeAuthPayload} from '../src/staging-auth.js';
import {TEAMS} from '../src/ai.js';
import {reportingPeriods} from '../src/periods.js';

const workerUrl=new URL('../src/worker.js',import.meta.url);
const source=readFileSync(workerUrl,'utf8').replace(/import\s*\{\s*UI_HTML\s*\}\s*from\s*['"]\.\/ui\.js['"];?/,'const UI_HTML="<title>Leads board fixture</title>";')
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
 for(const file of ['schema.sql','ai-schema.sql','manual-records-schema.sql','knowledge-schema.sql','reviews-schema.sql','chat-schema.sql','dashboard-schema.sql','routing-schema.sql','crm-schema.sql','collaboration-schema.sql','portal-access-schema.sql','lead-board-schema.sql'])ops.exec(readFileSync(new URL('../'+file,import.meta.url),'utf8'));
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

// Build phase 2: the leads board and its seven stages.
const move=(f,recordId,stage,{expectedRevision=0,lostReason='',requestId=crypto.randomUUID()}={})=>f.call('/api/leads/stage',{method:'POST',body:{requestId,recordId,stage,lostReason,expectedRevision}});
const column=(board,key)=>board.columns.find(item=>item.key===key);
const ids=(board,key)=>column(board,key).cards.map(card=>card.id).sort();

test('the board shows the seven stages and starts every lead from its source status',async t=>{
 const f=fixture(t);f.source.prepare("UPDATE parts_requests SET status='quoted' WHERE id='other-lead'").run();
 const board=(await f.call('/api/leads/board')).data;
 assert.deepEqual(board.columns.map(item=>item.label),['New','Contacted','Quote sent','Negotiating','Payment pending','Won','Lost']);
 assert.deepEqual(ids(board,'new'),['own-lead']);assert.deepEqual(ids(board,'quote_sent'),['other-lead']);
 assert.equal(board.stagesReady,true);assert.equal(board.totalsAvailable,false);
 const mine=(await f.call('/api/leads/board?scope=mine')).data;assert.deepEqual(mine.columns.flatMap(item=>item.cards.map(card=>card.id)),['own-lead']);
});

test('the lead owner moves a lead, the change is recorded, and a stale board cannot overwrite it',async t=>{
 const f=fixture(t);const moved=await move(f,'own-lead','contacted');
 assert.equal(moved.response.status,200);assert.equal(moved.data.from,'new');assert.equal(moved.data.lead.stage,'contacted');assert.equal(moved.data.lead.revision,1);
 assert.deepEqual(ids((await f.call('/api/leads/board')).data,'contacted'),['own-lead']);
 const event=f.ops.prepare("SELECT actor_id,outcome FROM events WHERE action='lead_stage_changed'").get();assert.deepEqual({...event},{actor_id:SALES.id,outcome:'contacted'});
 const stale=await move(f,'own-lead','quote_sent',{expectedRevision:0});assert.equal(stale.response.status,409);assert.equal(stale.data.code,'LEAD_STAGE_CONFLICT');
 assert.equal((await move(f,'own-lead','quote_sent',{expectedRevision:1})).data.lead.revision,2);
});

test('only the owner or a manager can move a lead',async t=>{
 const f=fixture(t);const refused=await move(f,'other-lead','contacted');assert.equal(refused.response.status,403);assert.equal(refused.data.code,'LEAD_STAGE_FORBIDDEN');
 f.setSession({user:MANAGER});assert.equal((await move(f,'other-lead','contacted')).response.status,200);
 assert.equal(f.ops.prepare('SELECT count(*) AS n FROM ops_lead_stages').get().n,1);
});

test('Lost needs a reason and keeps it on the card',async t=>{
 const f=fixture(t);const missing=await move(f,'own-lead','lost');assert.equal(missing.response.status,400);assert.equal(missing.data.code,'LEAD_LOST_REASON_REQUIRED');
 const lost=await move(f,'own-lead','lost',{lostReason:'Price too high'});assert.equal(lost.response.status,200);
 const card=column((await f.call('/api/leads/board')).data,'lost').cards[0];assert.equal(card.lostReason,'Price too high');
});

test('Won hands the deal to Buying and Support once and cannot be moved back',async t=>{
 const f=fixture(t);const won=await move(f,'own-lead','won');
 assert.equal(won.response.status,200);assert.deepEqual(won.data.handoff,{created:true,departments:['buying','support']});
 assert.deepEqual(f.ops.prepare("SELECT department FROM ops_deal_handoffs WHERE module='leads' AND record_id='own-lead' ORDER BY department").all().map(row=>row.department),['buying','support']);
 assert.equal(f.ops.prepare("SELECT status FROM record_state WHERE module='leads' AND record_id='own-lead'").get().status,'confirmed');
 const back=await move(f,'own-lead','quote_sent',{expectedRevision:1});assert.equal(back.response.status,409);assert.equal(back.data.code,'LEAD_STAGE_FINAL');
});

test('a Limited team member’s board holds only their own leads',async t=>{
 const f=fixture(t,ADMIN);await f.call('/api/admin/portal-access',{method:'POST',body:{requestId:crypto.randomUUID(),userId:SALES.id,team:'sales',accessLevel:'limited',assistantEnabled:true,expectedRevision:0}});
 f.setSession({user:SALES});const board=(await f.call('/api/leads/board')).data;
 assert.equal(board.limitedToAssigned,true);assert.deepEqual(board.columns.flatMap(item=>item.cards.map(card=>card.id)),['own-lead']);
 assert.equal((await move(f,'other-lead','contacted')).response.status,404);
});

test('a repeated request is answered once, and unsupported input changes nothing',async t=>{
 const f=fixture(t);const requestId=crypto.randomUUID();
 assert.equal((await move(f,'own-lead','contacted',{requestId})).response.status,200);
 const again=await move(f,'own-lead','contacted',{requestId,expectedRevision:0});assert.equal(again.response.status,200);assert.equal(again.data.duplicate,true);
 for(const body of [{requestId:crypto.randomUUID(),recordId:'own-lead',stage:'closed',lostReason:'',expectedRevision:1},{requestId:crypto.randomUUID(),recordId:'own-lead',stage:'new',lostReason:'',expectedRevision:1,owner:'x'}])
  assert.equal((await f.call('/api/leads/stage',{method:'POST',body})).response.status,400);
 assert.equal(f.ops.prepare('SELECT revision FROM ops_lead_stages').get().revision,1);
});

test('before the board update is applied, leads still show but cannot be moved',async t=>{
 const f=fixture(t);f.ops.exec('DROP TABLE ops_lead_stages');
 const board=(await f.call('/api/leads/board')).data;assert.equal(board.stagesReady,false);assert.equal(board.canMove,false);assert.deepEqual(ids(board,'new'),['other-lead','own-lead']);
 const refused=await move(f,'own-lead','contacted');assert.equal(refused.response.status,503);assert.equal(refused.data.code,'LEAD_STAGE_UNAVAILABLE');
});

// Build phase 5: the manager check before Negotiating.
test('an agent’s move to Negotiating waits for a manager, who approves it',async t=>{
 const f=fixture(t);const asked=await move(f,'own-lead','negotiating');
 assert.equal(asked.response.status,200);assert.equal(asked.data.pendingApproval.toStage,'negotiating');
 assert.equal(f.ops.prepare('SELECT count(*) AS n FROM ops_lead_stages').get().n,0);
 const card=column((await f.call('/api/leads/board')).data,'new').cards.find(item=>item.id==='own-lead');assert.equal(card.pendingApproval.toStage,'negotiating');
 const blocked=await move(f,'own-lead','contacted');assert.equal(blocked.response.status,409);assert.equal(blocked.data.code,'LEAD_APPROVAL_PENDING');
 assert.equal((await f.call('/api/leads/approvals')).response.status,403);
 f.setSession({user:MANAGER});const list=(await f.call('/api/leads/approvals')).data;assert.equal(list.rows.length,1);assert.equal(list.rows[0].to,'Negotiating');
 const decided=await f.call('/api/leads/approvals/'+list.rows[0].id,{method:'POST',body:{requestId:crypto.randomUUID(),decision:'approve'}});
 assert.equal(decided.response.status,200);assert.equal(decided.data.lead.stage,'negotiating');
 assert.equal(f.ops.prepare('SELECT status,decided_by FROM ops_lead_stage_requests').get().status,'approved');
 const again=await f.call('/api/leads/approvals/'+list.rows[0].id,{method:'POST',body:{requestId:crypto.randomUUID(),decision:'decline'}});assert.equal(again.response.status,409);
 f.setSession({user:SALES});assert.equal((await move(f,'own-lead','payment_pending',{expectedRevision:1})).response.status,200);
});

test('a declined request leaves the lead where it was, and managers move to Negotiating directly',async t=>{
 const f=fixture(t);await move(f,'own-lead','negotiating');f.setSession({user:MANAGER});
 const id=(await f.call('/api/leads/approvals')).data.rows[0].id;
 assert.equal((await f.call('/api/leads/approvals/'+id,{method:'POST',body:{requestId:crypto.randomUUID(),decision:'decline'}})).data.lead,null);
 assert.equal(f.ops.prepare('SELECT count(*) AS n FROM ops_lead_stages').get().n,0);
 const direct=await move(f,'other-lead','negotiating');assert.equal(direct.data.lead.stage,'negotiating');assert.equal(direct.data.pendingApproval,undefined);
 const summary=(await f.call('/api/operations')).data;assert.equal(summary.alerts.approvalsWaiting,0);assert.equal(summary.leadsByStage.find(stage=>stage.key==='negotiating').count,1);
 f.setSession({user:SALES});assert.equal((await f.call('/api/operations')).response.status,403);
});
