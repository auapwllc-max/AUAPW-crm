import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {SOURCE_COLUMNS} from '../src/schema.js';
import {AUTH_RPC,encodeAuthPayload} from '../src/staging-auth.js';

// HTTP-level checks for the inventory editor: authentication, CSRF/origin/content-type guards,
// server-side edit permission, the per-field audit trail and the disabled website publish step.
// Synthetic staff accounts and sample catalog rows only.
const workerUrl=new URL('../src/worker.js',import.meta.url);
const source=readFileSync(workerUrl,'utf8').replace(/import\s*\{\s*UI_HTML\s*\}\s*from\s*['"]\.\/ui\.js['"];?/,'const UI_HTML="<title>Inventory route fixture</title>";')
 .replace(/from\s*(['"])\.\/([^'"]+)\1/g,(_,quote,file)=>'from '+JSON.stringify(new URL(file,workerUrl).href)).replace(/import\((['"])\.\/([^'"]+)\1\)/g,(_,quote,file)=>'import('+JSON.stringify(new URL(file,workerUrl).href)+')');
const {default:worker}=await import('data:text/javascript;base64,'+Buffer.from(source).toString('base64'));
const ORIGIN='https://portal.example',TOKEN='c'.repeat(64);
const ADMIN={id:'inv-route-admin',name:'Fixture Administrator',email:'admin@example.invalid',role:'admin',is_active:1};
const MANAGER={id:'inv-route-manager',name:'Fixture Manager',email:'manager@example.invalid',role:'manager',is_active:1};
const BUYER={id:'inv-route-buyer',name:'Fixture Buyer',email:'buyer@example.invalid',role:'staff',is_active:1};
const STAFF={id:'inv-route-staff',name:'Fixture Staff',email:'staff@example.invalid',role:'staff',is_active:1};
const SALES={id:'inv-route-sales',name:'Fixture Sales',email:'sales@example.invalid',role:'sales',is_active:1};
const SCHEMAS=['schema.sql','ai-schema.sql','manual-records-schema.sql','knowledge-schema.sql','reviews-schema.sql','chat-schema.sql','dashboard-schema.sql','routing-schema.sql','crm-schema.sql','collaboration-schema.sql','oversight-schema.sql','pipeline-schema.sql','inventory-schema.sql'];
const POSTS=['/api/inventory/edits','/api/inventory/index','/api/inventory/publish'];
const GETS=['/api/inventory/makes','/api/inventory/models?make=acura','/api/inventory/parts?make=acura','/api/inventory/queue','/api/inventory/products/p-cl-97'];

function fixture(t,user=ADMIN){
 const src=new DatabaseSync(':memory:'),ops=new DatabaseSync(':memory:');t.after(()=>{src.close();ops.close();});
 for(const [table,columns] of Object.entries(SOURCE_COLUMNS))src.exec(`CREATE TABLE "${table}" (${columns.map(column=>'"'+column.key+'" '+(column.sqlType||'TEXT')).join(',')})`);
 src.exec('CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY,value TEXT)');
 for(const file of SCHEMAS)ops.exec(readFileSync(new URL('../'+file,import.meta.url),'utf8'));
 const insert=(table,row)=>{const k=Object.keys(row);src.prepare(`INSERT INTO "${table}" (${k.map(x=>'"'+x+'"').join(',')}) VALUES(${k.map(()=>'?').join(',')})`).run(...Object.values(row));};
 for(const person of [ADMIN,MANAGER,BUYER,STAFF,SALES])insert('users',{...person,must_change_password:0,totp_enabled:1});
 ops.prepare("INSERT INTO ops_team_members(user_id,team,is_manager,updated_by,updated_at) VALUES(?,'buying',0,'fixture',?)").run(BUYER.id,new Date().toISOString());
 insert('vehicle_makes',{id:'mk-acura',name:'Acura',slug:'acura'});
 insert('categories',{id:'cat-eng',name:'Engine',slug:'engine',is_active:1,sort_order:1});
 insert('products',{id:'p-cl-97',status:'published',currency:'USD',name:'1997 Acura CL Engine - 2.2L (4 cylinder, VIN 1, 6th digit)',slug:'engine-1997-acura-cl-2-2l',sku:'SAMPLE-CL97',category_id:'cat-eng',price_cents:109812,stock_qty:1,availability:'in stock',condition:'used',cost_cents:50000,created_at:'2026-12-01 10:00:00',updated_at:'2026-12-01 10:00:00'});
 insert('products',{id:'p-integra',status:'published',currency:'USD',name:'2000 Acura Integra Transmission - MT',slug:'transmission-2000-acura-integra',sku:'SAMPLE-INT',price_cents:75000,stock_qty:2,created_at:'2026-12-01 10:00:00',updated_at:'2026-12-01 10:00:00'});
 const queries=[],pending=[];let session={user,mustChangePassword:false,mustEnrolTotp:false};
 function adapter(sql,readOnly=false){return {prepare(query){if(readOnly)assert.match(query,/^SELECT\b/);function bound(params=[]){function record(){queries.push({query,readOnly});assert.ok(params.length<=100);}function run(){record();if(readOnly)throw new Error('Source writes are forbidden');const result=sql.prepare(query).run(...params);return {meta:{changes:result.changes}};}return {bind:(...next)=>bound(next),async first(){record();return sql.prepare(query).get(...params)||null;},async all(){record();return {results:sql.prepare(query).all(...params)};},async run(){return run();},_run:run};}return bound();},async batch(statements){assert.equal(readOnly,false,'The staging source is never written');sql.exec('BEGIN IMMEDIATE');try{const result=statements.map(statement=>statement._run());sql.exec('COMMIT');return result;}catch(error){sql.exec('ROLLBACK');throw error;}}};}
 const env={OPS:adapter(ops),READ:adapter(src,true),STAGING:{async fetch(request){assert.equal(new URL(request.url).pathname.split('/').at(-1),AUTH_RPC.session);return new Response(JSON.stringify(encodeAuthPayload({result:session,error:undefined,context:{}}).t),{headers:{'content-type':'application/json','x-tss-serialized':'true'}});}},AI_QUEUE:{async send(){}}};
 async function call(path,{method='GET',body,origin=ORIGIN,csrf=true,contentType='application/json'}={}){const headers=new Headers({'cookie':`auapw_admin=synthetic-session; __Host-auapw_ops_csrf=${TOKEN}`});if(!['GET','HEAD'].includes(method)){if(origin!==null)headers.set('origin',origin);if(csrf)headers.set('x-csrf-token',TOKEN);headers.set('content-type',contentType);}const response=await worker.fetch(new Request(ORIGIN+path,{method,headers,body:body===undefined?undefined:JSON.stringify(body)}),env,{waitUntil(promise){pending.push(promise);}});const data=await response.json();await Promise.all(pending.splice(0));return {response,data};}
 async function buildIndex(){let restart=true,result;for(let i=0;i<10;i++){result=await call('/api/inventory/index',{method:'POST',body:{requestId:crypto.randomUUID(),restart}});assert.equal(result.response.status,200,JSON.stringify(result.data));restart=false;if(result.data.done)break;}return result;}
 return {src,ops,env,queries,call,buildIndex,setSession(next){session={...session,...next};}};
}

test('inventory routes require a current staff session before any database work',async t=>{
 for(const blocked of [{user:null},{user:{...SALES,role:'customer'}},{user:ADMIN,mustChangePassword:true},{user:ADMIN,mustEnrolTotp:true}]){
  const f=fixture(t);f.setSession(blocked);
  for(const path of GETS)assert.ok([401,403].includes((await f.call(path)).response.status),path);
  for(const path of POSTS)assert.ok([401,403].includes((await f.call(path,{method:'POST',body:{}})).response.status),path);
  assert.equal(f.queries.length,0);
 }
});

test('inventory writes reject foreign origins, missing CSRF tokens, non-JSON bodies and wrong methods without touching storage',async t=>{
 const f=fixture(t,ADMIN);
 for(const path of POSTS){
  assert.equal((await f.call(path,{method:'POST',body:{},origin:'https://foreign.example'})).response.status,403);
  assert.equal((await f.call(path,{method:'POST',body:{},csrf:false})).response.status,403);
  assert.equal((await f.call(path,{method:'POST',body:{},contentType:'text/plain'})).response.status,415);
  assert.equal((await f.call(path)).response.status,405);
 }
 for(const path of ['/api/inventory/makes','/api/inventory/products/p-cl-97'])assert.equal((await f.call(path,{method:'POST',body:{}})).response.status,405);
 assert.equal((await f.call('/api/inventory/unknown')).response.status,404);
 assert.equal(f.queries.length,0);
});

test('Sales has no inventory module; other staff read; only administrators and the buying team edit',async t=>{
 const f=fixture(t,ADMIN);await f.buildIndex();
 f.setSession({user:SALES});
 assert.equal((await f.call('/api/meta')).data.inventory.canRead,false);
 for(const path of GETS)assert.equal((await f.call(path)).response.status,403,path);
 f.setSession({user:STAFF});
 const meta=(await f.call('/api/meta')).data.inventory;assert.equal(meta.canRead,true);assert.equal(meta.canEdit,false);assert.equal(meta.websiteSync.enabled,false);assert.match(meta.websiteSync.notice,/Website sync is off until the owner approves it/);
 const makes=await f.call('/api/inventory/makes');assert.equal(makes.response.status,200);assert.deepEqual(makes.data.makes.map(make=>make.make),['Acura']);
 const models=await f.call('/api/inventory/models?make=acura');assert.deepEqual(models.data.models.map(model=>model.model).sort(),['CL','Integra']);
 const product=await f.call('/api/inventory/products/p-cl-97');assert.equal(product.response.status,200);assert.equal(product.data.canEdit,false);assert.equal(product.data.values.cost_cents,undefined,'Cost stays hidden below manager rank');
 const denied=await f.call('/api/inventory/edits',{method:'POST',body:{requestId:crypto.randomUUID(),productId:'p-cl-97',expectedRevision:0,changes:{price_cents:99900}}});
 assert.equal(denied.response.status,403);assert.equal(denied.data.code,'INVENTORY_FORBIDDEN');
 f.setSession({user:MANAGER});
 assert.equal((await f.call('/api/inventory/products/p-cl-97')).data.values.cost_cents,50000);
 assert.equal((await f.call('/api/inventory/edits',{method:'POST',body:{requestId:crypto.randomUUID(),productId:'p-cl-97',expectedRevision:0,changes:{price_cents:99900}}})).response.status,403);
 assert.equal(f.ops.prepare('SELECT count(*) AS n FROM ops_catalog_product_edits').get().n,0);
 f.setSession({user:BUYER});
 const saved=await f.call('/api/inventory/edits',{method:'POST',body:{requestId:crypto.randomUUID(),productId:'p-cl-97',expectedRevision:0,changes:{price_cents:99900}}});
 assert.equal(saved.response.status,200,JSON.stringify(saved.data));assert.deepEqual(saved.data.changed,['price_cents']);
});

test('an HTTP save records one audit event per field, keeps the staging source untouched and queues a pending website change',async t=>{
 const f=fixture(t,ADMIN);await f.buildIndex();
 const requestId=crypto.randomUUID();
 const saved=await f.call('/api/inventory/edits',{method:'POST',body:{requestId,productId:'p-cl-97',expectedRevision:0,changes:{price_cents:99900,stock_qty:4,warranty:'6 Months'}}});
 assert.equal(saved.response.status,200,JSON.stringify(saved.data));assert.equal(saved.data.view.revision,1);
 const events=f.ops.prepare("SELECT actor_id,actor_role,action,module,record_id,detail FROM events WHERE action='inventory_field_changed' ORDER BY detail").all();
 assert.equal(events.length,3);
 for(const event of events){assert.equal(event.actor_id,ADMIN.id);assert.equal(event.actor_role,'admin');assert.equal(event.module,'parts');assert.equal(event.record_id,'p-cl-97');assert.match(event.detail,/→/);assert.match(event.detail,/the website was not changed/);}
 assert.ok(events.some(event=>/Price: \$1,098\.12 → \$999\.00/.test(event.detail)),events.map(event=>event.detail).join('\n'));
 const history=f.ops.prepare('SELECT field,old_json,new_json,actor_id,created_at FROM ops_catalog_field_history ORDER BY field').all();
 assert.deepEqual(history.map(row=>row.field),['price_cents','stock_qty','warranty']);assert.ok(history.every(row=>row.actor_id===ADMIN.id&&row.created_at));
 assert.equal(f.ops.prepare("SELECT status FROM ops_catalog_publish_queue WHERE request_id=?").get(requestId).status,'pending_publish');
 assert.equal(f.src.prepare('SELECT price_cents FROM products WHERE id=?').get('p-cl-97').price_cents,109812);
 assert.ok(f.queries.filter(entry=>entry.readOnly).every(entry=>/^SELECT\b/.test(entry.query)));
 const stale=await f.call('/api/inventory/edits',{method:'POST',body:{requestId:crypto.randomUUID(),productId:'p-cl-97',expectedRevision:0,changes:{price_cents:88800}}});
 assert.equal(stale.response.status,409);assert.equal(stale.data.code,'INVENTORY_CONFLICT');
 const invalid=await f.call('/api/inventory/edits',{method:'POST',body:{requestId:crypto.randomUUID(),productId:'p-cl-97',expectedRevision:1,changes:{price_cents:-5}}});
 assert.equal(invalid.response.status,400);
 const unknown=await f.call('/api/inventory/edits',{method:'POST',body:{requestId:crypto.randomUUID(),productId:'p-cl-97',expectedRevision:1,changes:{website_secret:'x'}}});
 assert.equal(unknown.response.status,400);
});

test('website publish is disabled by default and is refused over HTTP with the owner-approval notice',async t=>{
 const f=fixture(t,ADMIN);
 assert.equal(f.ops.prepare("SELECT value FROM settings WHERE key='website_sync_enabled'").get().value,'false');
 const queue=await f.call('/api/inventory/queue');assert.equal(queue.response.status,200);assert.equal(queue.data.canPublish,false);assert.equal(queue.data.websiteSync.enabled,false);
 const blocked=await f.call('/api/inventory/publish',{method:'POST',body:{requestId:crypto.randomUUID()}});
 assert.equal(blocked.response.status,409);assert.equal(blocked.data.code,'INVENTORY_SYNC_DISABLED');assert.match(blocked.data.error,/Website sync is off until the owner approves it/);
 assert.equal(f.ops.prepare("SELECT count(*) AS n FROM events WHERE action='inventory_publish_blocked'").get().n,1);
 f.ops.prepare("UPDATE settings SET value='true' WHERE key='website_sync_enabled'").run();
 const unconfigured=await f.call('/api/inventory/publish',{method:'POST',body:{requestId:crypto.randomUUID()}});
 assert.equal(unconfigured.response.status,503);assert.equal(unconfigured.data.code,'INVENTORY_SYNC_NOT_CONFIGURED');
 assert.equal(f.ops.prepare("SELECT count(*) AS n FROM ops_catalog_publish_queue WHERE status='published'").get().n,0);
});
