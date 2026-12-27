import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { SOURCE_COLUMNS } from '../src/schema.js';
import { listOrderDesk, getOrderDeskOrder, saveOrderWorksheet, saveOrderCase, listDncYards, saveDncYard, DESK_SECTIONS, orderDeskMeta, orderPortalState, leadPortalState, getOrderPortal, orderPortalSummary } from '../src/order-desk.js';

// Synthetic accounts and orders only (example.invalid, fake numbers).
const ADMIN={id:'desk-admin',name:'Synthetic Owner',role:'admin',is_active:1};
const SALES={id:'desk-sales',name:'Synthetic Seller',role:'sales',is_active:1};
const BUYER={id:'desk-buyer',name:'Synthetic Buyer',role:'staff',is_active:1};
const SHIPPER={id:'desk-ship',name:'Synthetic Shipper',role:'staff',is_active:1};
const BUY_MGR={id:'desk-buymgr',name:'Synthetic Buying Lead',role:'staff',is_active:1};
const rid=()=>crypto.randomUUID();

function fixture(t,{schema=true}={}){
 const ops=new DatabaseSync(':memory:'),read=new DatabaseSync(':memory:');t.after(()=>{ops.close();read.close();});
 for(const file of ['schema.sql','manual-records-schema.sql','oversight-schema.sql','pipeline-schema.sql',...(schema?['order-desk-schema.sql']:[])])ops.exec(readFileSync(new URL('../'+file,import.meta.url),'utf8'));
 for(const [table,columns] of Object.entries(SOURCE_COLUMNS))read.exec(`CREATE TABLE "${table}"(${columns.map(column=>`"${column.key}" ${column.sqlType||'TEXT'}`).join(',')})`);
 const now=new Date().toISOString();
 const order=read.prepare('INSERT INTO orders(id,order_number,customer_name,email,phone,status,payment_status,created_at,paid_at,total_cents) VALUES(?,?,?,?,?,?,?,?,?,?)');
 order.run('o-1','AAP-1001','Pat Customer','pat@example.invalid','555-010-0000','processing','paid',now,now,145000);
 order.run('o-2','AAP-1002','Sam Customer','sam@example.invalid','555-010-0001','processing','paid',now,now,99000);
 for(const u of [ADMIN,SALES,BUYER,SHIPPER,BUY_MGR])read.prepare('INSERT INTO users(id,name,role,is_active) VALUES(?,?,?,1)').run(u.id,u.name,u.role);
 const member=(user,team,manager=0)=>ops.prepare('INSERT INTO ops_team_members(user_id,team,is_manager,updated_by,updated_at) VALUES(?,?,?,?,?)').run(user.id,team,manager,ADMIN.id,now);
 member(BUYER,'buying');member(SHIPPER,'shipping');member(BUY_MGR,'buying',1);
 const wrap=database=>({prepare(query){const bound=(params=[])=>({bind:(...next)=>bound(next),async first(){return database.prepare(query).get(...params)||null;},async all(){return {results:database.prepare(query).all(...params)};},async run(){return {meta:{changes:database.prepare(query).run(...params).changes}};},_run(){return {meta:{changes:database.prepare(query).run(...params).changes}};}});return bound();},
  async batch(statements){database.exec('BEGIN IMMEDIATE');try{const result=statements.map(s=>s._run());database.exec('COMMIT');return result;}catch(error){database.exec('ROLLBACK');throw error;}}});
 return {ops,read,now,env:{OPS:wrap(ops),READ:wrap(read)}};
}
async function rejects(promise,status,code){await assert.rejects(promise,e=>{assert.equal(e.status,status,e.message);if(code)assert.equal(e.code,code);return true;});}
const save=(env,user,section,values,revision,extra={})=>saveOrderWorksheet(env,user,{orderId:'o-1',section,values,revision,requestId:rid(),...extra});

test('every worksheet field belongs to exactly one section and the meta lists them for staff', () => {
 const keys=DESK_SECTIONS.flatMap(s=>s.fields.map(f=>f.key));
 assert.equal(new Set(keys).size,keys.length);
 assert.deepEqual(DESK_SECTIONS.map(s=>s.team),['sales','support','buying','shipping']);
 assert.equal(orderDeskMeta(SALES).canRead,true);
 assert.equal(orderDeskMeta({id:'c',role:'customer'}).canRead,false);
});

test('each team saves only its own step; managers and admins can save any step', async t => {
 const f=fixture(t);
 let view=await save(f.env,SALES,'sale',{lead_source:'website',part:'2015 sedan 2.5L engine',selling_price:1450,warranty:'90d',delivery_type:'commercial'},0);
 assert.equal(view.worksheet.revision,1);assert.equal(view.worksheet.fields.selling_price,1450);assert.equal(view.progress.sale.complete,true);
 assert.equal(view.sections.find(s=>s.key==='sale').canEdit,true);
 await rejects(save(f.env,SALES,'buying',{yard_name:'Fixture Yard'},1),403,'ORDER_DESK_FORBIDDEN');
 await rejects(save(f.env,SHIPPER,'buying',{yard_name:'Fixture Yard'},1),403,'ORDER_DESK_FORBIDDEN');
 view=await save(f.env,BUYER,'buying',{yard_name:'Fixture Yard',yard_price:450,yard_shipping:250,po_status:'sent'},1);
 assert.deepEqual(view.profit,{sale:1450,cost:700,gross:750,afterSale:0,final:750,margin:51.7});
 assert.equal(view.worksheet.fields.lead_source,'website','other sections are kept');
 view=await save(f.env,ADMIN,'shipping',{carrier:'Fixture Freight',pro_number:'PRO-1',eta:'2026-12-20',tracking_sent:'yes',delivery_status:'in_transit'},2);
 assert.equal(view.progress.shipping.complete,true);
 const audit=f.ops.prepare("SELECT count(*) AS n FROM events WHERE action='order_desk_saved'").get().n;assert.equal(audit,3);
});

test('stale revisions, foreign fields, bad values and card numbers are refused', async t => {
 const f=fixture(t);
 await save(f.env,SALES,'sale',{part:'Engine'},0);
 await rejects(save(f.env,SALES,'sale',{part:'Engine 2'},0),409,'ORDER_DESK_CONFLICT');
 await rejects(save(f.env,SALES,'sale',{yard_name:'X'},1),400);
 await rejects(save(f.env,SALES,'sale',{warranty:'forever'},1),400);
 await rejects(save(f.env,SALES,'sale',{selling_price:-5},1),400);
 await rejects(save(f.env,SALES,'sale',{part:'card 4111 1111 1111 1111'},1),400,'ORDER_DESK_CARD_DATA');
 await rejects(saveOrderWorksheet(f.env,SALES,{orderId:'o-1',section:'sale',values:{part:'x'},revision:1,requestId:rid(),cvv:'123'}),400);
 await rejects(saveOrderWorksheet(f.env,SALES,{orderId:'missing',section:'sale',values:{part:'x'},revision:0,requestId:rid()}),404);
 const stored=f.ops.prepare('SELECT fields_json FROM ops_order_worksheets').get().fields_json;
 assert.equal(stored.includes('4111'),false);
 // The same request replayed is answered from the saved state, not applied twice.
 const requestId=rid();
 const once=await saveOrderWorksheet(f.env,SALES,{orderId:'o-1',section:'sale',values:{part:'Engine 3'},revision:1,requestId});
 const twice=await saveOrderWorksheet(f.env,SALES,{orderId:'o-1',section:'sale',values:{part:'Engine 3'},revision:1,requestId});
 assert.equal(once.worksheet.revision,2);assert.equal(twice.worksheet.revision,2);
});

test('do-not-call yards stop buyers; only buying managers and admins may override', async t => {
 const f=fixture(t);
 await rejects(saveDncYard(f.env,SALES,{action:'add',name:'Bad Yard Salvage',reason:'Wrong parts'}),403,'ORDER_DESK_FORBIDDEN');
 await rejects(saveDncYard(f.env,BUYER,{action:'add',name:'Bad Yard',reason:'call 555-010-1234'}),400);
 let list=await saveDncYard(f.env,BUYER,{action:'add',name:'Bad Yard Salvage',reason:'Wrong parts twice'});
 assert.equal(list.yards.length,1);assert.equal(list.canManage,true);
 await rejects(saveDncYard(f.env,BUYER,{action:'add',name:'bad yard salvage'}),409,'ORDER_DESK_DUPLICATE');
 await assert.rejects(save(f.env,BUYER,'buying',{yard_name:'BAD YARD SALVAGE (Tulsa)'},0),e=>{assert.equal(e.code,'ORDER_DESK_DNC_YARD');assert.equal(e.doNotCall.canOverride,false);return true;});
 await rejects(save(f.env,BUYER,'buying',{yard_name:'Bad Yard Salvage'},0,{confirmDoNotCall:true}),409,'ORDER_DESK_DNC_YARD');
 const view=await save(f.env,BUY_MGR,'buying',{yard_name:'Bad Yard Salvage'},0,{confirmDoNotCall:true});
 assert.equal(view.dnc.name,'Bad Yard Salvage');
 await rejects(saveDncYard(f.env,BUYER,{action:'remove',id:list.yards[0].id}),403,'ORDER_DESK_FORBIDDEN');
 list=await saveDncYard(f.env,BUY_MGR,{action:'remove',id:list.yards[0].id});assert.equal(list.yards.length,0);
 assert.equal((await listDncYards(f.env,SALES)).canManage,false);
});

test('problem cases reduce the final profit and keep their history', async t => {
 const f=fixture(t);
 await save(f.env,SALES,'sale',{selling_price:1000},0);
 await save(f.env,BUYER,'buying',{yard_price:400},1);
 let view=await saveOrderCase(f.env,SALES,{orderId:'o-1',requestId:rid(),kind:'return',status:'open',issue:'Customer says the engine knocks',customerRefund:200,returnShipping:150});
 assert.equal(view.cases.length,1);assert.equal(view.cases[0].open,true);
 assert.equal(view.profit.gross,600);assert.equal(view.profit.afterSale,-350);assert.equal(view.profit.final,250);
 const c=view.cases[0];
 view=await saveOrderCase(f.env,BUYER,{orderId:'o-1',caseId:c.id,revision:c.revision,requestId:rid(),status:'resolved',yardRefund:300});
 assert.equal(view.cases[0].open,false);assert.ok(view.cases[0].closedAt);assert.equal(view.profit.final,550);
 await rejects(saveOrderCase(f.env,BUYER,{orderId:'o-1',caseId:c.id,revision:c.revision,requestId:rid(),status:'open'}),409,'ORDER_DESK_CONFLICT');
 await rejects(saveOrderCase(f.env,SALES,{orderId:'o-1',requestId:rid(),kind:'other',issue:'card 4111111111111111'}),400,'ORDER_DESK_CARD_DATA');
 await rejects(saveOrderCase(f.env,SALES,{orderId:'o-1',requestId:rid(),kind:'nonsense',issue:'x'}),400);
 const list=await listOrderDesk(f.env,ADMIN,new URLSearchParams({view:'cases'}));
 assert.equal(list.items.length,0,'closed cases leave the problem list');
});

test('the desk lists my assigned orders and my team queue without customer contact details', async t => {
 const f=fixture(t);
 f.ops.prepare("INSERT INTO ops_handoff_steps(id,module,record_id,team,position,status,assigned_to,assigned_name,last_request_id,created_at,updated_at) VALUES(?,'orders','o-1','buying',3,'assigned',?,?,?,?,?)").run(rid(),BUYER.id,BUYER.name,rid(),f.now,f.now);
 f.ops.prepare("INSERT INTO ops_record_stages(module,record_id,stage,team,revision,last_request_id,updated_by,created_at,updated_at) VALUES('orders','o-1','buying','buying',1,?,?,?,?),('orders','o-2','buying','buying',1,?,?,?,?)").run(rid(),ADMIN.id,f.now,f.now,rid(),ADMIN.id,f.now,f.now);
 await save(f.env,SALES,'sale',{part:'Transmission 6-speed',selling_price:1200},0);
 const mine=await listOrderDesk(f.env,BUYER,new URLSearchParams({view:'mine'}));
 assert.deepEqual(mine.items.map(i=>i.orderNumber),['AAP-1001']);assert.equal(mine.items[0].part,'Transmission 6-speed');assert.equal(mine.team,'buying');
 const queue=await listOrderDesk(f.env,BUYER,new URLSearchParams({view:'team',team:'buying'}));
 assert.equal(queue.items.length,2);
 const text=JSON.stringify(queue);
 for(const secret of ['pat@example.invalid','555-010-0000','Customer'])assert.equal(text.includes(secret),false,secret);
 const found=await listOrderDesk(f.env,BUYER,new URLSearchParams({view:'team',team:'buying',q:'transmission'}));
 assert.deepEqual(found.items.map(i=>i.id),['o-1']);
 const order=await getOrderDeskOrder(f.env,BUYER,'o-1');
 assert.equal(order.order.orderNumber,'AAP-1001');assert.deepEqual(order.myTeams,['buying']);
 assert.equal(JSON.stringify(order).includes('pat@example.invalid'),false);
});

test('missing storage is reported clearly and sign-in is required', async t => {
 const f=fixture(t,{schema:false});
 await rejects(listOrderDesk(f.env,ADMIN,new URLSearchParams()),503,'ORDER_DESK_STORAGE_UNAVAILABLE');
 await rejects(getOrderDeskOrder(f.env,ADMIN,'o-1'),503,'ORDER_DESK_STORAGE_UNAVAILABLE');
 await rejects(listOrderDesk(f.env,null,new URLSearchParams()),401,'ORDER_DESK_UNAUTHORIZED');
 await rejects(listOrderDesk(f.env,{id:'c1',role:'customer'},new URLSearchParams()),403,'ORDER_DESK_FORBIDDEN');
});

test('portal states follow the order through billing, buying and shipping, and support', () => {
 const st=(portal,x)=>orderPortalState(portal,x);
 assert.equal(st('billing',{stage:'paid',stageTeam:'support',fields:{}}),'to_invoice');
 assert.equal(st('billing',{stage:'support_confirming',stageTeam:'support',fields:{invoice:'sent'}}),'invoiced');
 assert.equal(st('billing',{stage:'support_confirming',stageTeam:'support',fields:{charge_status:'payment_link'}}),'invoiced');
 assert.equal(st('billing',{stage:'buying',stageTeam:'buying',fields:{charge_status:'charged'},recent:true}),'paid');
 assert.equal(st('billing',{stage:'buying',stageTeam:'buying',fields:{}}),null,'not billing work once it left support unpaid');
 assert.equal(st('shipping',{stage:'buying'}),'to_source');
 assert.equal(st('shipping',{stage:'ready_to_ship'}),'ready');
 assert.equal(st('shipping',{stage:'shipped'}),'shipped');
 assert.equal(st('shipping',{stage:'delivered',recent:false}),null);
 assert.equal(st('support',{stage:'shipped',fields:{}}),'follow_up');
 assert.equal(st('support',{stage:'buying',cases:[{status:'open'}]}),'in_progress');
 assert.equal(st('support',{stage:'delivered',cases:[{status:'resolved'}],recent:true}),'closed');
 assert.equal(st('support',{stage:'paid',fields:{}}),null);
 assert.deepEqual(['new','contacted','quote_sent','follow_up','won','lost',undefined].map(leadPortalState),['new','quoted','quoted','quoted','won',null,'new']);
});

test('team portals list each team queue with counts, filters and search, without contact details', async t => {
 const f=fixture(t);
 const stage=(id,stageKey,team)=>f.ops.prepare("INSERT INTO ops_record_stages(module,record_id,stage,team,revision,last_request_id,updated_by,created_at,updated_at) VALUES('orders',?,?,?,1,?,?,?,?)").run(id,stageKey,team,rid(),ADMIN.id,f.now,f.now);
 stage('o-1','buying','buying');stage('o-2','paid','support');
 await save(f.env,SALES,'sale',{part:'Transmission 6-speed',selling_price:1200},0);
 await save(f.env,BUYER,'buying',{yard_name:'Fixture Yard'},1);
 let shipping=await getOrderPortal(f.env,BUYER,new URLSearchParams({portal:'shipping'}));
 assert.equal(shipping.portal.title,'Buying & Shipping');assert.equal(shipping.myPortal,true);
 assert.deepEqual(shipping.states.map(s=>[s.key,s.count]),[['to_source',1],['ready',0],['shipped',0]]);
 assert.equal(shipping.items[0].reference,'AAP-1001');assert.equal(shipping.items[0].title,'Transmission 6-speed');assert.equal(shipping.items[0].yardName,'Fixture Yard');
 const billing=await getOrderPortal(f.env,BUYER,new URLSearchParams({portal:'billing'}));
 assert.deepEqual(billing.states.map(s=>s.count),[1,0,0]);assert.equal(billing.myPortal,false);assert.equal(billing.items[0].id,'o-2');
 const filtered=await getOrderPortal(f.env,ADMIN,new URLSearchParams({portal:'shipping',state:'ready'}));
 assert.equal(filtered.items.length,0);assert.equal(filtered.states[0].count,1,'counts stay for every state while filtered');
 const searched=await getOrderPortal(f.env,ADMIN,new URLSearchParams({portal:'shipping',q:'nothing-matches'}));
 assert.equal(searched.items.length,0);
 await saveOrderCase(f.env,SALES,{orderId:'o-1',requestId:rid(),kind:'chargeback',issue:'Bank dispute opened'});
 const support=await getOrderPortal(f.env,ADMIN,new URLSearchParams({portal:'support'}));
 assert.deepEqual(support.states.map(s=>s.count),[0,1,0]);assert.equal(support.items[0].dispute,true);
 const text=JSON.stringify([shipping,billing,support]);
 for(const secret of ['pat@example.invalid','555-010-0000','sam@example.invalid'])assert.equal(text.includes(secret),false,secret);
 await rejects(getOrderPortal(f.env,ADMIN,new URLSearchParams({portal:'admin'})),404,'ORDER_DESK_NOT_FOUND');
 const summary=await orderPortalSummary(f.env,BUYER);
 assert.deepEqual(summary.portals.map(p=>p.key),['sales','billing','shipping','support']);
 assert.equal(summary.portals.find(p=>p.key==='shipping').mine,true);assert.equal(summary.portals.find(p=>p.key==='billing').mine,false);
});
