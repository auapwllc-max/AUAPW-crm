import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { SOURCE_COLUMNS } from '../src/schema.js';
import { getCustomerPortal, carBodyType, vehicleFromText } from '../src/customer-portal.js';

// Synthetic accounts and orders only (example.invalid, fake numbers).
const ADMIN={id:'cp-admin',name:'Synthetic Owner',role:'admin',is_active:1};
const wrap=database=>({prepare(query){const bound=(params=[])=>({bind:(...next)=>bound(next),async first(){return database.prepare(query).get(...params)||null;},async all(){return {results:database.prepare(query).all(...params)};},async run(){return {meta:{changes:database.prepare(query).run(...params).changes}};},_run(){return {meta:{changes:database.prepare(query).run(...params).changes}};}});return bound();},
 async batch(statements){return statements.map(s=>s._run());}});

function fixture(t){
 const ops=new DatabaseSync(':memory:'),read=new DatabaseSync(':memory:'),site=new DatabaseSync(':memory:');t.after(()=>{ops.close();read.close();site.close();});
 for(const file of ['schema.sql','manual-records-schema.sql','oversight-schema.sql','pipeline-schema.sql'])ops.exec(readFileSync(new URL('../'+file,import.meta.url),'utf8'));
 for(const database of [read,site])for(const [table,columns] of Object.entries(SOURCE_COLUMNS))database.exec(`CREATE TABLE IF NOT EXISTS "${table}"(${columns.map(column=>`"${column.key}" ${column.sqlType||'TEXT'}`).join(',')})`);
 for(const database of [site])database.exec("DROP TABLE IF EXISTS order_events;CREATE TABLE order_events(id TEXT,order_id TEXT,type TEXT,message TEXT,user_name TEXT,created_at TEXT)");
 read.prepare('INSERT INTO users(id,name,role,is_active) VALUES(?,?,?,1)').run(ADMIN.id,ADMIN.name,ADMIN.role);
 site.prepare("INSERT INTO users(id,name,email,role,is_active,created_at) VALUES('cust-1','Pat Customer','pat@example.invalid','customer',1,'2026-12-01 10:00:00')").run();
 site.prepare("INSERT INTO users(id,name,email,role,is_active) VALUES('cust-2','Sam Other','sam@example.invalid','customer',1)").run();
 site.prepare("INSERT INTO user_vehicles(id,user_id,year,make_name,model_name,is_current,created_at) VALUES('v1','cust-1','2009','Ford','F-150',1,'2026-12-01')").run();
 const order=site.prepare('INSERT INTO orders(id,order_number,user_id,email,status,tracking_carrier,tracking_number,total_cents,currency,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)');
 order.run('o-1','AAP-1','cust-1','pat@example.invalid','shipped','Fixture Freight','PRO-1',145000,'USD','2026-12-10');
 order.run('o-2','AAP-2',null,'pat@example.invalid','paid','','',99000,'USD','2026-12-11');
 order.run('o-3','AAP-3','cust-2','sam@example.invalid','paid','','',5000,'USD','2026-12-12');
 site.prepare("INSERT INTO order_items(id,order_id,name,qty) VALUES('i1','o-1','Used 5.4L engine',1)").run();
 const event=site.prepare('INSERT INTO order_events(id,order_id,type,message,user_name,created_at) VALUES(?,?,?,?,?,?)');
 event.run('e1','o-1','status','Status changed from processing to shipped','Staff','2026-12-12 10:00:00');
 event.run('e2','o-1','tracking','Tracking Fixture Freight PRO-1','Staff','2026-12-12 10:00:01');
 event.run('e3','o-1','note','Internal: yard called twice','Staff','2026-12-12 11:00:00');
 return {env:{OPS:wrap(ops),READ:wrap(read),STORE:wrap(site)}};
}

test('the customer view shows only that customer\'s own orders, tracking and customer-facing timeline',async t=>{
 const f=fixture(t);
 const view=await getCustomerPortal(f.env,ADMIN,'cust-1');
 assert.equal(view.source,'live');
 assert.equal(view.customer.email,'pat@example.invalid');
 assert.deepEqual(view.orders.map(o=>o.orderNumber),['AAP-1']);
 assert.equal(view.orders[0].trackingNumber,'PRO-1');assert.equal(view.orders[0].carrier,'Fixture Freight');
 assert.deepEqual(view.orders[0].items,[{name:'Used 5.4L engine',qty:1}]);
 // Staff notes never appear in what the customer sees.
 assert.deepEqual(view.orders[0].timeline.map(e=>e.type),['status','tracking']);
 assert.equal(view.unlinkedOrders,1);
 assert.equal(view.vehicle.title,'2009 Ford F-150');assert.equal(view.vehicle.body,'pickup');assert.equal(view.vehicle.source,'garage');
 await assert.rejects(getCustomerPortal(f.env,ADMIN,'o-1'),e=>e.status===404);
});

test('car body styles follow the model, and the order note fills in when the garage is empty',()=>{
 assert.equal(carBodyType('Toyota','Camry'),'sedan');
 assert.equal(carBodyType('Honda','Odyssey'),'van');
 assert.equal(carBodyType('Jeep','Grand Cherokee'),'suv');
 assert.equal(carBodyType('Chevrolet','Corvette'),'coupe');
 assert.equal(carBodyType('Honda','Civic LX'),'sedan');
 assert.deepEqual(vehicleFromText('2011 Jeep Grand Cherokee transmission'),{year:'2011',make:'Jeep',model:'Grand Cherokee'});
 assert.equal(vehicleFromText('engine, no year'),null);
});

test('the staff page carries the customer account panel and its route',()=>{
 const html=readFileSync(new URL('../src/ui.html',import.meta.url),'utf8'),worker=readFileSync(new URL('../src/worker.js',import.meta.url),'utf8');
 assert.match(html,/__CUSTOMER_PORTAL_UI_CODE__/);assert.match(html,/customerPortalHTML\(state\)/);
 assert.match(worker,/path==='\/api\/customer-portal'/);
 const ui=readFileSync(new URL('../src/customer-portal-ui.js',import.meta.url),'utf8');
 assert.match(ui,/prefers-reduced-motion|cport-wheel/);assert.doesNotMatch(ui,/innerHTML\s*=/);
});
