import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {SOURCE_COLUMNS} from '../src/schema.js';
import {AUTH_RPC,encodeAuthPayload} from '../src/staging-auth.js';
import {TEAMS} from '../src/ai.js';
import {reportingPeriods} from '../src/periods.js';

const workerUrl=new URL('../src/worker.js',import.meta.url);
const source=readFileSync(workerUrl,'utf8').replace(/import\s*\{\s*UI_HTML\s*\}\s*from\s*['"]\.\/ui\.js['"];?/,'const UI_HTML="<title>Team workspace fixture</title>";')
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
 for(const file of ['schema.sql','ai-schema.sql','manual-records-schema.sql','knowledge-schema.sql','reviews-schema.sql','chat-schema.sql','dashboard-schema.sql','routing-schema.sql','crm-schema.sql','collaboration-schema.sql','portal-access-schema.sql','lead-board-schema.sql','order-flow-schema.sql'])ops.exec(readFileSync(new URL('../'+file,import.meta.url),'utf8'));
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

// Build phase 3: Billing, Buying & Shipping and Support team workspaces.
const setTeam=async(f,userId,team,accessLevel='limited')=>{const before=f.ops.prepare('SELECT revision FROM ops_portal_access WHERE user_id=?').get(userId);f.setSession({user:ADMIN});const result=await f.call('/api/admin/portal-access',{method:'POST',body:{requestId:crypto.randomUUID(),userId,team,accessLevel,assistantEnabled:true,expectedRevision:before?.revision||0}});assert.equal(result.response.status,200);};
const winLead=async f=>{f.setSession({user:SALES});const won=await f.call('/api/leads/stage',{method:'POST',body:{requestId:crypto.randomUUID(),recordId:'own-lead',stage:'won',lostReason:'',expectedRevision:0}});assert.equal(won.response.status,200);return won.data;};
const queue=async(f,team,user)=>{f.setSession({user});return f.call('/api/teams/'+team+'/queue');};
const flow=(f,id,action,body)=>f.call('/api/flow/'+id+'/'+action,{method:'POST',body:{requestId:crypto.randomUUID(),...body}});

test('a won lead becomes an order waiting in Billing',async t=>{
 const f=fixture(t);const won=await winLead(f);assert.deepEqual(won.billing,{queued:true});
 const billing=(await queue(f,'billing',MANAGER)).data;
 assert.equal(billing.rows.length,1);assert.equal(billing.rows[0].sourceModule,'leads');assert.equal(billing.rows[0].sourceId,'own-lead');assert.equal(billing.rows[0].stage,'to_invoice');
 assert.deepEqual(billing.tiles.map(tile=>[tile.key,tile.count]),[['to_invoice',1],['invoiced',0],['paid',0]]);
 const record=(await f.call('/api/records/leads/own-lead?track=0')).data;assert.equal(record.orderFlow.team,'billing');assert.deepEqual(record.orderFlow.teams.map(team=>team.state),['current','waiting','waiting']);
});

test('only the team that holds an order can open its queue',async t=>{
 const f=fixture(t);await winLead(f);await setTeam(f,OTHER.id,'billing');
 assert.equal((await queue(f,'billing',SALES)).response.status,403);
 assert.equal((await queue(f,'support',OTHER)).response.status,403);
 assert.equal((await queue(f,'billing',OTHER)).response.status,200);
 assert.equal((await queue(f,'billing',ADMIN)).response.status,200);
 f.setSession({user:OTHER});assert.deepEqual((await f.call('/api/meta')).data.teamWorkspaces,[{key:'billing',label:'Billing'}]);
});

test('a Limited Billing member takes an order, then moves it through Billing to Buying & Shipping',async t=>{
 const f=fixture(t);await winLead(f);await setTeam(f,OTHER.id,'billing');
 let row=(await queue(f,'billing',OTHER)).data.rows[0];assert.equal(row.canTake,true);assert.equal(row.canMove,false);
 const early=await flow(f,row.id,'stage',{stage:'invoiced',expectedRevision:row.revision});assert.equal(early.response.status,403);
 const taken=await flow(f,row.id,'assign',{assignedTo:OTHER.id,expectedRevision:row.revision});assert.equal(taken.response.status,200);assert.equal(taken.data.order.assignedName,OTHER.name);
 row=taken.data.order;const invoiced=await flow(f,row.id,'stage',{stage:'invoiced',expectedRevision:row.revision});assert.equal(invoiced.data.order.stage,'invoiced');
 const stale=await flow(f,row.id,'stage',{stage:'paid',expectedRevision:row.revision});assert.equal(stale.response.status,409);assert.equal(stale.data.code,'FLOW_CONFLICT');
 const paid=await flow(f,row.id,'stage',{stage:'paid',expectedRevision:invoiced.data.order.revision});
 assert.equal(paid.data.order.team,'buying_shipping');assert.equal(paid.data.order.stage,'to_source');assert.equal(paid.data.order.assignedTo,'');
 const billing=(await queue(f,'billing',OTHER)).data;assert.equal(billing.rows.length,0);assert.equal(billing.tiles.find(tile=>tile.key==='paid').count,1);
 assert.equal((await flow(f,row.id,'stage',{stage:'to_invoice',expectedRevision:paid.data.order.revision})).response.status,403);
 const events=f.ops.prepare("SELECT action FROM events WHERE action LIKE 'order_%' ORDER BY created_at").all().map(item=>item.action);
 assert.deepEqual(events,['order_assignment_changed','order_stage_changed','order_handed_on']);
});

test('Buying & Shipping needs tracking to ship, and Support records disputes and closes the order',async t=>{
 const f=fixture(t);await winLead(f);f.setSession({user:MANAGER});
 let row=(await queue(f,'billing',MANAGER)).data.rows[0];
 row=(await flow(f,row.id,'stage',{stage:'paid',expectedRevision:row.revision})).data.order;
 const missing=await flow(f,row.id,'stage',{stage:'shipped',expectedRevision:row.revision});assert.equal(missing.response.status,400);assert.equal(missing.data.code,'FLOW_TRACKING_REQUIRED');
 row=(await flow(f,row.id,'stage',{stage:'shipped',trackingCarrier:'UPS',trackingNumber:'1Z999',expectedRevision:row.revision})).data.order;
 assert.equal(row.team,'support');assert.equal(row.trackingNumber,'1Z999');
 const wrongTeam=await flow(f,row.id,'stage',{stage:'ready_to_ship',expectedRevision:row.revision});assert.equal(wrongTeam.response.status,400);assert.equal(wrongTeam.data.code,'FLOW_STAGE_INVALID');
 row=(await flow(f,row.id,'stage',{stage:'to_follow_up',dispute:'chargeback',expectedRevision:row.revision})).data.order;assert.equal(row.dispute,'chargeback');assert.equal(row.stage,'to_follow_up');
 row=(await flow(f,row.id,'stage',{stage:'closed',expectedRevision:row.revision})).data.order;assert.equal(row.team,'done');
 const after=await flow(f,row.id,'stage',{stage:'in_progress',expectedRevision:row.revision});assert.equal(after.response.status,409);assert.equal(after.data.code,'FLOW_FINAL');
});

test('Billing or a manager can start an existing order in Billing once',async t=>{
 const f=fixture(t,SALES);const add=body=>f.call('/api/flow',{method:'POST',body:{requestId:crypto.randomUUID(),...body}});
 assert.equal((await add({orderId:'own-order'})).response.status,403);
 f.setSession({user:MANAGER});const first=await add({orderId:'own-order'});assert.equal(first.data.created,true);assert.equal(first.data.order.reference,'Order own-order');assert.equal(first.data.order.totalCents,30000);
 assert.equal((await add({orderId:'own-order'})).data.created,false);
 assert.equal(f.ops.prepare('SELECT count(*) AS n FROM ops_order_flow').get().n,1);
});

test('managers can reassign only to people on the team that holds the order',async t=>{
 const f=fixture(t);await winLead(f);await setTeam(f,OTHER.id,'support');
 const row=(await queue(f,'billing',MANAGER)).data.rows[0];
 const wrong=await flow(f,row.id,'assign',{assignedTo:OTHER.id,expectedRevision:row.revision});assert.equal(wrong.response.status,409);assert.equal(wrong.data.code,'FLOW_WRONG_TEAM');
 await setTeam(f,OTHER.id,'billing');f.setSession({user:MANAGER});
 assert.equal((await flow(f,row.id,'assign',{assignedTo:OTHER.id,expectedRevision:row.revision})).data.order.assignedTo,OTHER.id);
});

test('before the team workspaces update is applied, queues show as not set up',async t=>{
 const f=fixture(t,MANAGER);f.ops.exec('DROP TABLE ops_order_flow');
 const billing=(await f.call('/api/teams/billing/queue')).data;assert.equal(billing.ready,false);assert.deepEqual(billing.rows,[]);
 f.setSession({user:SALES});const won=await f.call('/api/leads/stage',{method:'POST',body:{requestId:crypto.randomUUID(),recordId:'own-lead',stage:'won',lostReason:'',expectedRevision:0}});
 assert.equal(won.response.status,200);assert.deepEqual(won.data.billing,{queued:false});
});

test('an untaken team order goes to the available agent on that team',async t=>{
 const f=fixture(t);await setTeam(f,OTHER.id,'billing');
 const lease=new Date(Date.now()+300000).toISOString();
 f.ops.prepare("INSERT INTO ops_work_availability(user_id,user_role,available,revision,last_request_id,heartbeat_at,lease_expires_at,updated_at) VALUES(?,'staff',1,1,'fixture',?,?,?)").run(OTHER.id,new Date().toISOString(),lease,new Date().toISOString());
 await winLead(f);
 const row=f.ops.prepare('SELECT assigned_to,assigned_name FROM ops_order_flow').get();assert.equal(row.assigned_to,OTHER.id);assert.equal(row.assigned_name,OTHER.name);
 assert.equal(f.ops.prepare("SELECT count(*) AS n FROM events WHERE action='order_auto_assigned'").get().n,1);
 f.setSession({user:MANAGER});const ops=(await f.call('/api/operations')).data;assert.equal(ops.alerts.ordersNotTaken,0);assert.equal(ops.queues[0].stages[0].count,1);
});

test('managers set a work limit, and an agent at their limit is skipped until it is raised',async t=>{
 const f=fixture(t);await setTeam(f,OTHER.id,'billing');
 const limit=(maxOpen,expectedRevision=0,user=MANAGER)=>{f.setSession({user});return f.call('/api/assignment-limits',{method:'POST',body:{requestId:crypto.randomUUID(),userId:OTHER.id,maxOpen,expectedRevision}});};
 assert.equal((await limit(1,0,SALES)).response.status,403);
 f.setSession({user:SALES});assert.equal((await f.call('/api/assignment-limits')).response.status,403);
 assert.equal((await limit(1)).data.maxOpen,1);
 f.setSession({user:MANAGER});const listed=(await f.call('/api/assignment-limits')).data.rows.find(row=>row.id===OTHER.id);
 assert.equal(listed.maxOpen,1);assert.equal(listed.openWork,2);
 const lease=new Date(Date.now()+300000).toISOString();
 f.ops.prepare("INSERT INTO ops_work_availability(user_id,user_role,available,revision,last_request_id,heartbeat_at,lease_expires_at,updated_at) VALUES(?,'staff',1,1,'fixture',?,?,?)").run(OTHER.id,new Date().toISOString(),lease,new Date().toISOString());
 await winLead(f);assert.equal(f.ops.prepare('SELECT assigned_to FROM ops_order_flow').get().assigned_to,'');
 assert.equal((await limit(5,1)).data.maxOpen,5);
 assert.equal(f.ops.prepare('SELECT assigned_to FROM ops_order_flow').get().assigned_to,OTHER.id);
 assert.equal((await limit(3,1)).response.status,409);
 assert.equal((await limit(null,2)).data.maxOpen,null);
 assert.equal(f.ops.prepare("SELECT count(*) AS n FROM events WHERE action='assignment_limit_changed'").get().n,3);
});
