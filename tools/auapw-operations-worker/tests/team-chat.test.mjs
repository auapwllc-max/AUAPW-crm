import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {SOURCE_COLUMNS} from '../src/schema.js';
import {AUTH_RPC,encodeAuthPayload} from '../src/staging-auth.js';
import {TEAMS} from '../src/ai.js';
import {reportingPeriods} from '../src/periods.js';

const workerUrl=new URL('../src/worker.js',import.meta.url);
const source=readFileSync(workerUrl,'utf8').replace(/import\s*\{\s*UI_HTML\s*\}\s*from\s*['"]\.\/ui\.js['"];?/,'const UI_HTML="<title>Team chat fixture</title>";')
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
 for(const file of ['schema.sql','ai-schema.sql','manual-records-schema.sql','knowledge-schema.sql','reviews-schema.sql','chat-schema.sql','dashboard-schema.sql','routing-schema.sql','crm-schema.sql','collaboration-schema.sql','portal-access-schema.sql','lead-board-schema.sql','order-flow-schema.sql','team-chat-schema.sql'])ops.exec(readFileSync(new URL('../'+file,import.meta.url),'utf8'));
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

const {reportWindow,postDueDayReports,dueDayReport}=await import(new URL('../src/team-chat.js',import.meta.url).href);
const HOUR=3600000;
const indiaHour=ms=>new Date(ms+330*60000).getUTCHours();
const messages=f=>f.ops.prepare('SELECT * FROM ops_team_chat_messages ORDER BY created_at,id').all();
async function reportHourAhead(f){const hour=indiaHour(Date.now()+HOUR);f.setSession({user:MANAGER});const saved=await f.call('/api/day-reports/settings',{method:'POST',body:{enabled:true,hour,expectedRevision:0}});assert.equal(saved.response.status,200);return hour;}

// Build phase 6: team chat and end-of-day reports.
test('the report window is the 24 hours before the latest report time in India',()=>{
 assert.deepEqual(reportWindow(21,Date.parse('2026-12-13T16:00:00Z')),{date:'2026-12-13',from:'2026-12-12T15:30:00.000Z',to:'2026-12-13T15:30:00.000Z'});
 assert.equal(reportWindow(21,Date.parse('2026-12-13T15:00:00Z')).date,'2026-12-12');
 assert.equal(reportWindow(9,Date.parse('2026-12-13T03:31:00Z')).to,'2026-12-13T03:30:00.000Z');
});

test('everyone signed in reads and writes the same team chat, and a resend is not posted twice',async t=>{
 const f=fixture(t);const requestId=crypto.randomUUID();f.setSession({user:SALES});
 const first=await f.call('/api/team-chat',{method:'POST',body:{requestId,body:'Morning team, two new engine leads came in.'}});assert.equal(first.response.status,200);
 assert.equal((await f.call('/api/team-chat',{method:'POST',body:{requestId,body:'Morning team, two new engine leads came in.'}})).response.status,200);
 assert.equal((await f.call('/api/team-chat',{method:'POST',body:{requestId,body:'A different message'}})).data.code,'TEAM_CHAT_CONFLICT');
 assert.equal((await f.call('/api/team-chat',{method:'POST',body:{requestId:crypto.randomUUID(),body:'   '}})).response.status,400);
 f.setSession({user:MANAGER});const feed=(await f.call('/api/team-chat')).data;
 assert.equal(feed.ready,true);assert.equal(feed.rows.length,1);assert.equal(feed.rows[0].author.name,SALES.name);assert.equal(feed.canManage,true);assert.equal(feed.canReport,false);
 f.setSession({user:OTHER});assert.equal((await f.call('/api/team-chat')).data.canReport,true);
});

test('each agent’s day report posts to the team chat once, and quiet agents are listed in one notice',async t=>{
 const f=fixture(t);const hour=await reportHourAhead(f);
 f.setSession({user:SALES});assert.equal((await f.call('/api/leads/stage',{method:'POST',body:{requestId:crypto.randomUUID(),recordId:'own-lead',stage:'quote_sent',lostReason:'',expectedRevision:0}})).response.status,200);
 const later=Date.now()+HOUR+5*60000;assert.ok(await dueDayReport(f.env,later));
 const first=await postDueDayReports(f.env,later);assert.equal(first.posted,2);assert.equal(first.date,reportWindow(hour,later).date);
 const posted=messages(f);const report=posted.find(row=>row.kind==='day_report');
 assert.equal(report.author_id,SALES.id);const numbers=JSON.parse(report.report_json);assert.equal(numbers.leadMoves,1);assert.equal(numbers.quotes,1);assert.equal(numbers.pending,0);assert.equal(numbers.inProgress,1);assert.equal(numbers.calls,null);
 assert.match(report.body,/JustCall is not connected/);
 const notice=posted.find(row=>row.kind==='notice');assert.match(notice.body,/Other Staff/);assert.doesNotMatch(notice.body,/Synthetic Sales/);
 assert.equal(await dueDayReport(f.env,later),null);assert.deepEqual(await postDueDayReports(f.env,later),{posted:0,skipped:true});assert.equal(messages(f).length,2);
 f.setSession({user:OTHER});const feed=(await f.call('/api/team-chat')).data;assert.equal(feed.rows.find(row=>row.kind==='day_report').report.quotes,1);
});

test('an agent can post their own report early, and the automatic report then skips them',async t=>{
 const f=fixture(t);await reportHourAhead(f);f.setSession({user:SALES});
 const preview=await f.call('/api/day-reports/me');assert.equal(preview.response.status,200);assert.equal(preview.data.alreadyPosted,false);assert.equal(preview.data.timezone,'Asia/Kolkata');
 const posted=await f.call('/api/day-reports/me',{method:'POST',body:{requestId:crypto.randomUUID()}});assert.equal(posted.response.status,200);assert.equal(posted.data.duplicate,false);
 assert.equal((await f.call('/api/day-reports/me',{method:'POST',body:{requestId:crypto.randomUUID()}})).data.duplicate,true);
 assert.equal((await f.call('/api/day-reports/me')).data.alreadyPosted,true);
 await postDueDayReports(f.env,Date.now()+HOUR+5*60000);
 assert.equal(messages(f).filter(row=>row.kind==='day_report'&&row.author_id===SALES.id).length,1);
 f.setSession({user:MANAGER});const manager=await f.call('/api/day-reports/me');assert.equal(manager.response.status,404);assert.equal(manager.data.code,'TEAM_CHAT_NOT_AGENT');
});

test('only managers and the administrator change the report time, and turning reports off stops them',async t=>{
 const f=fixture(t);f.setSession({user:SALES});
 const denied=await f.call('/api/day-reports/settings',{method:'POST',body:{enabled:true,hour:20,expectedRevision:0}});assert.equal(denied.response.status,403);assert.equal(denied.data.code,'TEAM_CHAT_FORBIDDEN');
 f.setSession({user:MANAGER});
 assert.equal((await f.call('/api/day-reports/settings',{method:'POST',body:{enabled:true,hour:24,expectedRevision:0}})).response.status,400);
 const saved=await f.call('/api/day-reports/settings',{method:'POST',body:{enabled:false,hour:20,expectedRevision:0}});assert.deepEqual(saved.data,{enabled:false,hour:20,revision:1});
 assert.equal((await f.call('/api/day-reports/settings',{method:'POST',body:{enabled:true,hour:20,expectedRevision:0}})).data.code,'TEAM_CHAT_CONFLICT');
 assert.equal(await dueDayReport(f.env,Date.now()+HOUR),null);
 assert.ok(f.ops.prepare("SELECT 1 FROM events WHERE action='day_report_settings_saved'").get());
});
