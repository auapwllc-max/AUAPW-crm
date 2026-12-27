import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { SOURCE_COLUMNS } from '../src/schema.js';
import { saveOrderWorksheet } from '../src/order-desk.js';
import { planOrderUpdate, statusFromDelivery, syncOrderToWebsite, syncStageMove, customerSyncEnabled, syncMessage } from '../src/customer-sync.js';
import { sourceDb } from '../src/data.js';

// Synthetic accounts and orders only (example.invalid, fake numbers).
const ADMIN={id:'sync-admin',name:'Synthetic Owner',role:'admin',is_active:1};
const SHIPPER={id:'sync-ship',name:'Synthetic Shipper',role:'staff',is_active:1};
const rid=()=>crypto.randomUUID();

const wrap=database=>({prepare(query){const bound=(params=[])=>({bind:(...next)=>bound(next),async first(){return database.prepare(query).get(...params)||null;},async all(){return {results:database.prepare(query).all(...params)};},async run(){return {meta:{changes:database.prepare(query).run(...params).changes}};},_run(){return {meta:{changes:database.prepare(query).run(...params).changes}};}});return bound();},
 async batch(statements){database.exec('BEGIN IMMEDIATE');try{const result=statements.map(s=>s._run());database.exec('COMMIT');return result;}catch(error){database.exec('ROLLBACK');throw error;}}});

/** OPS for the portal, READ for staff accounts (and the old test copy), STORE for the live website. */
function fixture(t,{sync='on',store=true}={}){
 const ops=new DatabaseSync(':memory:'),read=new DatabaseSync(':memory:'),site=new DatabaseSync(':memory:');t.after(()=>{ops.close();read.close();site.close();});
 for(const file of ['schema.sql','manual-records-schema.sql','oversight-schema.sql','pipeline-schema.sql','order-desk-schema.sql'])ops.exec(readFileSync(new URL('../'+file,import.meta.url),'utf8'));
 for(const database of [read,site])for(const [table,columns] of Object.entries(SOURCE_COLUMNS))database.exec(`CREATE TABLE "${table}"(${columns.map(column=>`"${column.key}" ${column.sqlType||'TEXT'}`).join(',')})`);
 site.exec("DROP TABLE IF EXISTS order_events;CREATE TABLE order_events(id TEXT PRIMARY KEY,order_id TEXT,type TEXT,message TEXT,user_name TEXT,created_at TEXT DEFAULT (datetime('now')))");
 const now=new Date().toISOString();
 const add=(database,id,status)=>database.prepare('INSERT INTO orders(id,order_number,customer_name,email,status,payment_status,created_at,paid_at,total_cents) VALUES(?,?,?,?,?,?,?,?,?)').run(id,'AAP-'+id,'Pat Customer','pat@example.invalid',status,'paid',now,now,145000);
 add(site,'live-1','processing');add(site,'live-closed','cancelled');add(read,'live-1','processing');
 for(const u of [ADMIN,SHIPPER])read.prepare('INSERT INTO users(id,name,role,is_active) VALUES(?,?,?,1)').run(u.id,u.name,u.role);
 ops.prepare('INSERT INTO ops_team_members(user_id,team,is_manager,updated_by,updated_at) VALUES(?,?,?,?,?)').run(SHIPPER.id,'shipping',0,ADMIN.id,now);
 const env={OPS:wrap(ops),READ:wrap(read),...(store?{STORE:wrap(site)}:{}),...(sync?{CUSTOMER_SYNC:sync}:{})};
 return {ops,read,site,env};
}
const ship=(env,user,values,revision,orderId='live-1')=>saveOrderWorksheet(env,user,{orderId,section:'shipping',values,revision,requestId:rid()});
const SHIPPED={carrier:'Fixture Freight',pro_number:'PRO-12345',eta:'2026-12-20',tracking_sent:'yes',delivery_status:'in_transit'};

test('the plan only moves an order forward and never touches cancelled or refunded orders',()=>{
 assert.equal(planOrderUpdate({status:'cancelled'},{status:'shipped'}).skip,'order_closed');
 assert.equal(planOrderUpdate(null,{status:'shipped'}).skip,'order_not_on_website');
 assert.equal(planOrderUpdate({status:'delivered'},{status:'shipped'}).skip,'nothing_new');
 const plan=planOrderUpdate({status:'paid'},{status:'shipped',carrier:'Fixture Freight',trackingNumber:'PRO-1'},'Synthetic Shipper');
 assert.deepEqual(plan.changes,['status','tracking']);
 assert.deepEqual(plan.events.map(e=>[e.type,e.message]),[['status','Status changed from paid to shipped'],['tracking','Tracking Fixture Freight PRO-1']]);
 assert.ok(plan.sets.some(s=>s.startsWith('shipped_at')));
 assert.equal(planOrderUpdate({status:'shipped',tracking_number:'PRO-1',tracking_carrier:'Fixture Freight'},{status:'shipped',carrier:'Fixture Freight',trackingNumber:'PRO-1'}).skip,'nothing_new');
 // Text that looks like a card number never goes to the website.
 assert.equal(planOrderUpdate({status:'shipped'},{trackingNumber:'4111 1111 1111 1111'}).skip,'nothing_new');
 assert.equal(statusFromDelivery('delivered'),'delivered');assert.equal(statusFromDelivery('delayed'),'shipped');assert.equal(statusFromDelivery('not_shipped'),null);
});

test('sync stays off until both the live website binding and CUSTOMER_SYNC=on are set',async t=>{
 assert.equal(customerSyncEnabled({}),false);
 const off=fixture(t,{sync:null});
 assert.equal(customerSyncEnabled(off.env),false);
 const view=await ship(off.env,SHIPPER,SHIPPED,0);
 assert.equal(view.websiteSync,undefined);
 assert.equal(off.site.prepare('SELECT status,tracking_number FROM orders WHERE id=?').get('live-1').status,'processing');
 assert.equal(off.site.prepare('SELECT count(*) AS n FROM order_events').get().n,0);
});

test('website records are read from the live database once it is bound, staff accounts stay on READ',async t=>{
 const f=fixture(t);
 assert.equal(sourceDb(f.env,'orders'),f.env.STORE);
 assert.equal(sourceDb(f.env,'users',"role = 'customer'"),f.env.STORE);
 assert.equal(sourceDb(f.env,'users',"role <> 'customer'"),f.env.READ);
 assert.equal(sourceDb(f.env,'products'),f.env.READ);
 assert.equal(sourceDb({READ:f.env.READ},'orders'),f.env.READ);
});

test('saving Shipping puts the status, carrier and tracking on the customer order page, once',async t=>{
 const f=fixture(t);
 let view=await ship(f.env,SHIPPER,SHIPPED,0);
 assert.equal(view.websiteSync.synced,true);
 assert.match(view.websiteSync.message,/order page/);
 const order=f.site.prepare('SELECT status,tracking_carrier,tracking_number,shipped_at FROM orders WHERE id=?').get('live-1');
 assert.equal(order.status,'shipped');assert.equal(order.tracking_carrier,'Fixture Freight');assert.equal(order.tracking_number,'PRO-12345');assert.ok(order.shipped_at);
 const events=f.site.prepare('SELECT type,message,user_name FROM order_events ORDER BY type').all().map(e=>({...e}));
 assert.deepEqual(events,[{type:'status',message:'Status changed from processing to shipped',user_name:'Synthetic Shipper'},{type:'tracking',message:'Tracking Fixture Freight PRO-12345',user_name:'Synthetic Shipper'}]);
 // The old test copy is never written.
 assert.equal(f.read.prepare('SELECT status FROM orders WHERE id=?').get('live-1').status,'processing');
 // Saving an unrelated change adds nothing new to the customer's timeline.
 view=await ship(f.env,SHIPPER,{eta:'2026-12-21'},1);
 assert.equal(view.websiteSync,undefined);
 assert.equal(f.site.prepare('SELECT count(*) AS n FROM order_events').get().n,2);
 // Delivered moves forward; going back to In transit afterwards never moves the website order back.
 await ship(f.env,SHIPPER,{delivery_status:'delivered'},2);
 assert.equal(f.site.prepare('SELECT status FROM orders WHERE id=?').get('live-1').status,'delivered');
 assert.ok(f.site.prepare('SELECT delivered_at FROM orders WHERE id=?').get('live-1').delivered_at);
 await ship(f.env,SHIPPER,{delivery_status:'in_transit'},3);
 assert.equal(f.site.prepare('SELECT status FROM orders WHERE id=?').get('live-1').status,'delivered');
});

test('a change made on the website at the same moment is not overwritten',async t=>{
 const f=fixture(t);
 const store=f.env.STORE,race={...store,batch:async statements=>{f.site.prepare("UPDATE orders SET status='cancelled' WHERE id=?").run('live-1');return store.batch(statements);}};
 const result=await syncOrderToWebsite({...f.env,STORE:race},SHIPPER,'live-1',{status:'shipped',carrier:'Fixture Freight',trackingNumber:'PRO-9'});
 assert.equal(result.synced,false);assert.equal(result.reason,'order_changed_on_website');
 assert.equal(f.site.prepare('SELECT status,tracking_number FROM orders WHERE id=?').get('live-1').tracking_number,null);
 assert.equal(f.site.prepare('SELECT count(*) AS n FROM order_events').get().n,0);
});

test('cancelled website orders, manual orders and a failing website are reported, never thrown',async t=>{
 const f=fixture(t);
 assert.equal((await syncOrderToWebsite(f.env,SHIPPER,'live-closed',{status:'shipped'})).reason,'order_closed');
 assert.equal((await syncOrderToWebsite(f.env,SHIPPER,'manual-order:abc',{status:'shipped'})).reason,'manual_order');
 const broken={...f.env,STORE:{prepare(){throw new Error('down');},batch(){throw new Error('down');}}};
 assert.equal((await syncOrderToWebsite(broken,SHIPPER,'live-1',{status:'shipped'})).reason,'website_unavailable');
 assert.match(syncMessage({synced:false,reason:'website_unavailable'}),/could not be updated/);
 assert.equal(syncMessage({synced:false,reason:'sync_off'}),null);
});

test('a pipeline move to Shipped sends the tracking saved on the order desk',async t=>{
 const f=fixture(t);
 f.ops.prepare('INSERT INTO ops_order_worksheets(order_id,fields_json,revision,last_request_id,updated_by,updated_name,created_at,updated_at) VALUES(?,?,1,?,?,?,?,?)').run('live-1',JSON.stringify({carrier:'Fixture Freight',pro_number:'PRO-777',delivery_status:'not_shipped'}),'r1',SHIPPER.id,SHIPPER.name,'2026-12-15T00:00:00Z','2026-12-15T00:00:00Z');
 const result=await syncStageMove(f.env,SHIPPER,'live-1','shipped');
 assert.equal(result.synced,true);
 const order=f.site.prepare('SELECT status,tracking_number FROM orders WHERE id=?').get('live-1');
 assert.equal(order.status,'shipped');assert.equal(order.tracking_number,'PRO-777');
 assert.equal((await syncStageMove(f.env,SHIPPER,'live-1','ready_to_ship')).reason,'sync_off');
});
