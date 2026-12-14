import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { chatMeta, sendChatMessage, getChatThread, listChatThreads } from '../src/chat.js';
import { allowedAssistants, saveAssistantName, cleanAssistantName, brandFilter, brandClean, businessSummary, claimAssistant, assistantSystemPrompt, BRAND_LOCK } from '../src/assistant-scope.js';
import { getAlerts, coachingAlert } from '../src/oversight.js';
import { runChatProvider } from '../src/chat-providers.js';

// Synthetic accounts and customers only (example.invalid, fake numbers).
const ADMIN={id:'scope-admin',name:'Synthetic Owner',email:'owner@example.invalid',role:'admin',is_active:1};
const SALES={id:'scope-sales',name:'Synthetic Seller',email:'seller@example.invalid',role:'sales',is_active:1};
const STAFF={id:'scope-staff',name:'Synthetic Support',email:'support@example.invalid',role:'staff',is_active:1};
const MANAGER={id:'scope-manager',name:'Synthetic Manager',email:'manager@example.invalid',role:'manager',is_active:1};
const PII=['Pat Customer','pat.customer@example.invalid','555-010-4477','1HGCM82633A004352','90210','4111 1111 1111 1111'];
const input=(extra={})=>({requestId:crypto.randomUUID(),message:'Give me today\'s summary.',mode:'chat',tone:'professional',...extra});

function fixture(t,{oversight=true}={}){
 const ops=new DatabaseSync(':memory:'),read=new DatabaseSync(':memory:');t.after(()=>{ops.close();read.close();});
 for(const file of ['schema.sql','ai-schema.sql','knowledge-schema.sql','chat-schema.sql','assistant-names-schema.sql','manual-records-schema.sql','dashboard-schema.sql',...(oversight?['oversight-schema.sql','pipeline-schema.sql']:[])])ops.exec(readFileSync(new URL('../'+file,import.meta.url),'utf8'));
 read.exec(`CREATE TABLE orders(id TEXT PRIMARY KEY,order_number TEXT,customer_name TEXT,email TEXT,phone TEXT,ship_postal TEXT,vehicle_note TEXT,internal_note TEXT,currency TEXT NOT NULL DEFAULT 'USD',status TEXT NOT NULL DEFAULT 'pending',payment_status TEXT NOT NULL DEFAULT 'unpaid',created_at TEXT,paid_at TEXT,subtotal_cents INTEGER NOT NULL DEFAULT 0,shipping_cents INTEGER NOT NULL DEFAULT 0,tax_cents INTEGER NOT NULL DEFAULT 0,total_cents INTEGER NOT NULL DEFAULT 0,assigned_to TEXT);
  CREATE TABLE refunds(id TEXT PRIMARY KEY,order_id TEXT NOT NULL,amount_cents INTEGER NOT NULL,tax_cents INTEGER NOT NULL DEFAULT 0,parts_cents INTEGER NOT NULL DEFAULT 0,shipping_cents INTEGER NOT NULL DEFAULT 0,fee_cents INTEGER NOT NULL DEFAULT 0,return_shipping_cents INTEGER NOT NULL DEFAULT 0,created_at TEXT);
  CREATE TABLE parts_requests(id TEXT PRIMARY KEY,name TEXT,email TEXT,phone TEXT,vin TEXT,zip TEXT,status TEXT,created_at TEXT);`);
 const now=new Date().toISOString();
 const order=read.prepare('INSERT INTO orders(id,order_number,customer_name,email,phone,ship_postal,vehicle_note,internal_note,status,payment_status,created_at,paid_at,subtotal_cents,tax_cents,total_cents) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
 order.run('o-1','A-1',PII[0],PII[1],PII[2],PII[4],'VIN '+PII[3],'card '+PII[5],'processing','paid',now,now,40000,3000,43000);
 order.run('o-2','A-2',PII[0],PII[1],PII[2],PII[4],'VIN '+PII[3],'','pending','unpaid',now,null,25000,0,25000);
 read.prepare('INSERT INTO refunds(id,order_id,amount_cents,created_at) VALUES(?,?,?,?)').run('r-1','o-1',5000,now);
 read.prepare('INSERT INTO parts_requests VALUES(?,?,?,?,?,?,?,?)').run('l-1',PII[0],PII[1],PII[2],PII[3],PII[4],'new',now);
 ops.prepare("INSERT INTO events(id,actor_id,actor_name,actor_role,action,module,record_id,outcome,detail,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)").run(crypto.randomUUID(),SALES.id,SALES.name,'sales','record_update','leads','l-1','saved','Called '+PII[0]+' at '+PII[2],now);
 if(oversight){
  ops.prepare("INSERT INTO ops_record_stages(module,record_id,stage,team,revision,last_request_id,updated_by,created_at,updated_at) VALUES('leads','l-1','quote_sent','sales',1,?,?,?,?)").run(crypto.randomUUID(),SALES.id,now,now);
  ops.prepare("INSERT INTO ops_handoff_steps(id,module,record_id,team,position,status,last_request_id,created_at,updated_at) VALUES(?,'orders','o-1','buying',2,'queued',?,?,?)").run(crypto.randomUUID(),crypto.randomUUID(),now,now);
 }
 const queries=[],prompts=[],systems=[],state={reply:null};
 const wrap=(database,label)=>({prepare(query){const bound=(params=[])=>({bind:(...next)=>bound(next),async first(){queries.push({label,query});return database.prepare(query).get(...params)||null;},async all(){queries.push({label,query});return {results:database.prepare(query).all(...params)};},async run(){queries.push({label,query});return {meta:{changes:database.prepare(query).run(...params).changes}};},_run(){return {meta:{changes:database.prepare(query).run(...params).changes}};}});return bound();},
  async batch(statements){database.exec('BEGIN IMMEDIATE');try{const result=statements.map(statement=>statement._run());database.exec('COMMIT');return result;}catch(error){database.exec('ROLLBACK');throw error;}}});
 const env={OPS:wrap(ops,'OPS'),READ:wrap(read,'READ'),AI:{async run(_model,options){systems.push(options.messages[0].content);const context=JSON.parse(options.messages[1].content);prompts.push(context);return {response:{reply:state.reply||'Here is the AUAPW summary.'}};}}};
 const send=(value,user)=>sendChatMessage(env,user,value,{verifySession:async()=>user});
 const member=(user,team,manager=0)=>ops.prepare("INSERT INTO ops_team_members(user_id,team,is_manager,updated_by,updated_at) VALUES(?,?,?,?,?)").run(user.id,team,manager,ADMIN.id,now);
 return {ops,read,env,queries,prompts,systems,state,send,member,now};
}
const forbidden=code=>error=>error.status===403&&error.code===code;

test('admin and owner accounts get every assistant including the Main AI; others only their own team', async t => {
 const f=fixture(t);
 assert.deepEqual((await allowedAssistants(f.env,ADMIN)).ids,['main','sales','support','buying','shipping','logistics']);
 assert.equal((await allowedAssistants(f.env,ADMIN)).defaultAssistant,'main');
 assert.deepEqual((await allowedAssistants(f.env,SALES)).ids,['sales']);
 assert.deepEqual((await allowedAssistants(f.env,STAFF)).ids,['support']);
 assert.deepEqual((await allowedAssistants(f.env,MANAGER)).ids,['sales','support','buying','shipping','logistics'],'a manager without team rows keeps every team assistant but never Main');
 f.member(STAFF,'buying');assert.deepEqual((await allowedAssistants(f.env,STAFF)).ids,['buying'],'team membership replaces the role default');
 f.member(MANAGER,'shipping',1);assert.deepEqual((await allowedAssistants(f.env,MANAGER)).ids,['shipping','logistics'],'a shipping manager gets Shipping and Logistics only');
 const meta=await chatMeta(f.env,ADMIN);assert.equal(meta.defaultAssistant,'main');assert.equal(meta.assistants[0].label,'Admin Popat');
 assert.deepEqual((await chatMeta(f.env,SALES)).assistants,[{id:'sales',label:'Sales Popat'}]);
});

test('the server refuses another team\'s assistant and the Main AI with 403 before any model call', async t => {
 const f=fixture(t);
 await assert.rejects(f.send(input({assistant:'sales'}),STAFF),forbidden('CHAT_ASSISTANT_FORBIDDEN'));
 await assert.rejects(f.send(input({assistant:'support'}),SALES),error=>error.status===403&&/Sales Popat/.test(error.message));
 await assert.rejects(f.send(input({assistant:'main'}),MANAGER),forbidden('CHAT_ASSISTANT_FORBIDDEN'));
 await assert.rejects(f.send(input({assistant:'main'}),SALES),forbidden('CHAT_ASSISTANT_FORBIDDEN'));
 await assert.rejects(f.send(input({assistant:'finance'}),ADMIN),error=>error.status===400);
 assert.equal(f.prompts.length,0,'no refused request reached the model');
 assert.equal(Number(f.ops.prepare('SELECT count(*) AS n FROM portal_chat_turns').get().n),0,'no refused request was stored');
 // A support member who loses the sales team cannot keep using an old Sales AI thread.
 f.member(STAFF,'sales');const first=await f.send(input({assistant:'sales'}),STAFF);assert.equal(first.status,'completed');assert.equal(first.assistant,'sales');
 await assert.rejects(f.send(input({threadId:first.threadId,assistant:'support'}),STAFF),error=>error.status===409);
 f.ops.prepare("UPDATE ops_team_members SET team='support' WHERE user_id=?").run(STAFF.id);
 await assert.rejects(f.send(input({threadId:first.threadId}),STAFF),forbidden('CHAT_ASSISTANT_FORBIDDEN'));
 const history=await getChatThread(f.env,STAFF,first.threadId);assert.equal(history.thread.assistant,'sales');assert.equal(history.canSend,false,'own history stays readable but closed');
 assert.equal((await listChatThreads(f.env,STAFF)).threads[0].assistantLabel,'Sales Popat');
});

test('each team assistant is brand-locked and scoped to its own team in the system prompt', async t => {
 const f=fixture(t);
 assert.equal((await f.send(input(),SALES)).status,'completed');
 assert.ok(f.systems[0].startsWith(BRAND_LOCK));assert.match(f.systems[0],/AUAPW \(All Used Auto Parts Warehouse\)/);assert.match(f.systems[0],/You are the AUAPW Sales AI/);assert.match(f.systems[0],/rebuttals/);
 assert.match(f.systems[0],/Never name, recommend, compare with or send anyone to another company, competitor, marketplace/);
 assert.equal(f.prompts[0].assistant.id,'sales');assert.equal(Object.hasOwn(f.prompts[0],'businessSummary'),false,'team assistants never receive business-wide figures');
 assert.equal((await f.send(input(),STAFF)).status,'completed');assert.match(f.systems[1],/You are the AUAPW Support AI/);assert.doesNotMatch(f.systems[1],/Sales AI\. You help/);
 for(const id of ['main','sales','support','buying','shipping','logistics'])assert.ok(assistantSystemPrompt(id,'BASE').startsWith(BRAND_LOCK)&&assistantSystemPrompt(id,'BASE').endsWith('BASE'));
 const turn=f.ops.prepare('SELECT claim_token FROM portal_chat_turns ORDER BY created_at LIMIT 1').get();assert.equal(claimAssistant(turn.claim_token),'sales');assert.equal(claimAssistant(crypto.randomUUID()),null,'legacy claims carry no assistant');
});

test('the admin Main AI receives business-wide aggregates only, with no customer data', async t => {
 const f=fixture(t);const result=await f.send(input(),ADMIN);assert.equal(result.status,'completed');assert.equal(result.assistant,'main');
 assert.match(f.systems[0],/You are the AUAPW Main AI/);assert.match(f.systems[0],/finance management/);
 const summary=f.prompts[0].businessSummary;assert.ok(summary,'Main AI context includes the business summary');
 assert.equal(summary.thisMonth.sourceOrders.total,2);assert.equal(summary.thisMonth.sourceOrders.unpaid,1);
 assert.equal(summary.thisMonth.finance.paidOrders,1);assert.equal(summary.thisMonth.finance.paidRevenueCents,40000);assert.equal(summary.thisMonth.finance.refundsCents,5000);
 assert.deepEqual(summary.pipelineStages,[{module:'leads',stage:'quote_sent',count:1}]);assert.deepEqual(summary.handoffQueues,[{team:'buying',status:'queued',count:1}]);
 assert.deepEqual(summary.agentActivityToday,[{agent:'Synthetic Seller',role:'sales',actions:1}]);
 const text=JSON.stringify(f.prompts[0]);for(const value of PII)assert.ok(!text.includes(value),'no customer value in the Main AI context: '+value);
 assert.equal(await businessSummary(f.env,MANAGER),null,'business-wide summary is admin only');
 const missing=fixture(t,{oversight:false});const partial=await businessSummary(missing.env,ADMIN);assert.equal(partial.pipelineStages,null);assert.equal(partial.handoffQueues,null);assert.ok(partial.thisMonth,'unavailable parts are null, never zero');
});

test('outside company names are removed on the server and a count-only policy event is logged', async t => {
 const f=fixture(t);f.state.reply='Try eBay Motors, LKQ or RockAuto. O’Reilly has it too. Napa valley shop? NAPA sells it. Ask AUAPW sales.';
 const result=await f.send(input(),SALES);assert.equal(result.status,'completed');
 assert.equal(result.message.content,'Try [outside company removed] Motors, [outside company removed] or [outside company removed]. [outside company removed] has it too. Napa valley shop? [outside company removed] sells it. Ask AUAPW sales.');
 const stored=JSON.parse(f.ops.prepare('SELECT result_json FROM portal_chat_turns').get().result_json);assert.doesNotMatch(stored.reply,/eBay|LKQ|RockAuto|Reilly|NAPA/,'filtered before storage');
 const event=f.ops.prepare("SELECT * FROM events WHERE action='ai_brand_filter'").get();assert.equal(event.module,'assistant');assert.equal(event.record_id,result.threadId);assert.deepEqual(JSON.parse(event.detail),{removed:5});assert.doesNotMatch(event.detail,/eBay|LKQ/);
 assert.equal(brandFilter({AI_BLOCKED_BRANDS:'Acme Salvage, Example Yard'},{reply:'Call Acme Salvage or example-yard today.'}).result.reply,'Call [outside company removed] or [outside company removed] today.');
 const draft=brandFilter({},{reply:'Draft ready.',emailDraft:{subject:'Cheaper than Amazon',body:'Not on Craigslist.'}});assert.equal(draft.removed,2);assert.equal(draft.result.emailDraft.subject,'Cheaper than [outside company removed]');
 assert.equal(brandFilter({},{reply:'All Used Auto Parts Warehouse ships nationwide.'}).removed,0,'our own brand is never filtered');
});

test('the Claude provider asks for low effort, 8000 output tokens and a 25 second deadline', async t => {
 const env={ANTHROPIC_API_KEY:'synthetic-anthropic-key-0001',ANTHROPIC_CHAT_MODEL:'synthetic-model'};const calls=[];let signal;
 const fetcher=async(url,options)=>{calls.push({url,options});signal=options.signal;return new Response(JSON.stringify({role:'assistant',type:'message',stop_reason:'end_turn',content:[{type:'thinking',thinking:'x'},{type:'text',text:'{"reply":"ok"}'}]}),{headers:{'content-type':'application/json'}});};
 assert.deepEqual(await runChatProvider(env,'anthropic',{system:'S',context:{},mode:'chat'},{fetcher}),{reply:'ok'});
 const body=JSON.parse(calls[0].options.body);assert.equal(body.max_tokens,8000);assert.deepEqual(body.output_config.effort,'low');assert.equal(body.output_config.format.type,'json_schema');assert.equal(body.stream,false);assert.equal(Object.hasOwn(body,'tools'),false);assert.equal(signal.aborted,false);
 await assert.rejects(runChatProvider(env,'anthropic',{system:'S',context:{},mode:'chat'},{fetcher:async()=>new Response(JSON.stringify({role:'assistant',type:'message',stop_reason:'end_turn',content:[{type:'tool_use',id:'x',name:'y',input:{}}]}))}),error=>error.code==='CHAT_INVALID_OUTPUT','undocumented block types are still refused');
 await assert.rejects(runChatProvider(env,'anthropic',{system:'S',context:{},mode:'chat'},{fetcher:async()=>new Response(JSON.stringify({role:'assistant',type:'message',stop_reason:'max_tokens',content:[{type:'text',text:'{"reply":"ok"}'}]}))}),error=>error.code==='CHAT_INVALID_OUTPUT');
 t.mock.timers.enable({apis:['setTimeout']});let hung;
 const pending=runChatProvider(env,'anthropic',{system:'S',context:{},mode:'chat'},{fetcher:async(_url,options)=>{hung=options.signal;return new Promise(()=>{});}});let settled=null;pending.then(()=>{settled='resolved';},error=>{settled=error.code;});
 await new Promise(resolve=>setImmediate(resolve));t.mock.timers.tick(24999);await new Promise(resolve=>setImmediate(resolve));assert.equal(settled,null,'still waiting after the old 12 second limit');assert.equal(hung.aborted,false);
 t.mock.timers.tick(1);await new Promise(resolve=>setImmediate(resolve));assert.equal(settled,'CHAT_TIMEOUT');assert.equal(hung.aborted,true);
});

test('coaching alerts carry only the user\'s own pre-check codes, record id and stage', async t => {
 const f=fixture(t),since=new Date(Date.now()-60000).toISOString(),now=new Date().toISOString();
 const insert=f.ops.prepare("INSERT INTO ops_stage_prechecks(id,request_id,module,record_id,actor_id,actor_role,team,action,from_stage,to_stage,outcome,findings_json,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)");
 insert.run('p-1',crypto.randomUUID(),'leads','l-1',SALES.id,'sales','sales','set_stage','contacted','quote_sent','warning',JSON.stringify([{code:'vin_missing',severity:'warning',message:'Customer '+PII[0]+' has no VIN'}]),now);
 insert.run('p-2',crypto.randomUUID(),'leads','l-2',STAFF.id,'staff','sales','set_stage','new','contacted','warning',JSON.stringify([{code:'zip_missing'}]),now);
 insert.run('p-3',crypto.randomUUID(),'leads','l-3',SALES.id,'sales','sales','set_stage','new','contacted','pass','[]',now);
 insert.run('p-4',crypto.randomUUID(),'leads','l-4',SALES.id,'sales','sales','set_stage','new','contacted','block',JSON.stringify([{code:'card_number_in_notes'},{code:'invented_code'}]),now);
 const result=await getAlerts(f.env,SALES,since),coaching=result.alerts.filter(alert=>alert.kind==='coaching');
 assert.deepEqual(coaching.map(alert=>[alert.recordId,alert.toStage,alert.outcome,alert.codes]),[['l-1','quote_sent','warning',['vin_missing']],['l-4','contacted','block',['card_number_in_notes']]]);
 assert.ok(!JSON.stringify(coaching).includes(PII[0]),'finding messages are never forwarded');
 assert.equal((await getAlerts(f.env,STAFF,since)).alerts.filter(alert=>alert.kind==='coaching').length,1,'each user is coached only on their own moves');
 assert.equal(coachingAlert({id:'x',module:'leads',record_id:'1',to_stage:'won',outcome:'warning',findings_json:'not json',created_at:now}),null);
});

test('the brand filter sees through invisible characters, compatibility letters, look-alike letters and spelled-out names', async t => {
 const clean=text=>brandFilter({},{reply:text}).result.reply,R='[outside company removed]';
 const cases={'Try e​Bay':`Try ${R}`,'Try E-Bay':`Try ${R}`,'Try e bay':`Try ${R}`,'Try e.bay now':`Try ${R} now`,'Try ｅＢａｙ':`Try ${R}`,
  'Try Rock Auto':`Try ${R}`,'Try R­ock⁠Auto':`Try ${R}`,'Try Amazоn':`Try ${R}`,'Try lkq or l.k.q':`Try ${R} or ${R}`,'iaa and IAAI':`${R} and ${R}`,
  'try copart.com':`try ${R}`,'Wal-Mart or w a l m a r t':`${R} or ${R}`,'Napa Auto Parts':R,'please napa':`please ${R}`};
 for(const [input,expected] of Object.entries(cases))assert.equal(clean(input),expected,JSON.stringify(input));
 // Ordinary words, our own brand and a warehouse row number stay intact, and unchanged text keeps its original characters.
 for(const text of ['Napa valley shop','The bay is calm; an amazing part','All Used Auto Parts Warehouse ships nationwide.','The part is on row 52.','Family 👨‍👩‍👧 photo','ﬁtment check'])assert.equal(clean(text),text);
 assert.equal(brandFilter({},{reply:'Try e​Bay and LKQ'}).removed,2);
 assert.equal(brandClean({},'Check Rock Auto first.'),`Check ${R} first.`);assert.equal(brandClean({},'Call the customer.'),'Call the customer.');
 assert.equal(brandClean({AI_BLOCKED_BRANDS:'Example Yard'},'Ask example.yard'),`Ask ${R}`);
 // Pathological input stays fast (no catastrophic backtracking).
 const started=Date.now();clean('e . - _ '.repeat(800)+'x'.repeat(4000));assert.ok(Date.now()-started<500);
});

test('assistant replies redact vehicle identification numbers like other personal identifiers', async t => {
 const f=fixture(t);f.state.reply='The VIN 1HGCM82633A004352 (lower: 1hgcm82633a004352) fits. Part number ABCDEFGHJKLMNPRST and order 12345678901234567 are kept.';
 const result=await f.send(input(),SALES);assert.equal(result.status,'completed');
 assert.equal(result.message.content,'The VIN [VIN redacted] (lower: [VIN redacted]) fits. Part number ABCDEFGHJKLMNPRST and order 12345678901234567 are kept.');
});

test('every team AI is a Popat by default and each user can rename only their own AI', async t => {
 const f=fixture(t);
 assert.deepEqual((await chatMeta(f.env,STAFF)).assistants,[{id:'support',label:'Support Popat'}]);
 const saved=await saveAssistantName(f.env,SALES,{assistant:'sales',name:'  Raju   Popat '});
 assert.equal(saved.name,'Raju Popat');assert.deepEqual(saved.assistants,[{id:'sales',label:'Raju Popat',defaultLabel:'Sales Popat'}]);
 assert.deepEqual((await chatMeta(f.env,SALES)).assistants,[{id:'sales',label:'Raju Popat',defaultLabel:'Sales Popat'}]);
 assert.deepEqual((await chatMeta(f.env,STAFF)).assistants,[{id:'support',label:'Support Popat'}],'one user\'s name never changes another user\'s AI');
 const cleared=await saveAssistantName(f.env,SALES,{assistant:'sales',name:''});assert.deepEqual(cleared.assistants,[{id:'sales',label:'Sales Popat'}],'no default label once the name is back to the default');
 await saveAssistantName(f.env,SALES,{assistant:'sales',name:'Raju Popat'});
 f.state.reply='Hello from your AI.';assert.equal((await f.send(input(),SALES)).status,'completed');
 assert.match(f.systems.at(-1),/Your name is Raju Popat; say it only when someone asks who you are/);assert.match(f.systems.at(-1),/You are the AUAPW Sales AI/);
 await assert.rejects(saveAssistantName(f.env,SALES,{assistant:'support',name:'Other'}),error=>error.status===403);
 await assert.rejects(saveAssistantName(f.env,SALES,{assistant:'main',name:'Boss'}),error=>error.status===403);
 for(const bad of ['<b>x</b>','a','\u{1D400}','x'.repeat(41),'http://x.example',42])assert.throws(()=>cleanAssistantName(bad),error=>error.status===400,String(bad));
 const reset=await saveAssistantName(f.env,SALES,{assistant:'sales',name:''});assert.equal(reset.name,'Sales Popat');
 assert.deepEqual((await chatMeta(f.env,SALES)).assistants,[{id:'sales',label:'Sales Popat'}]);
 assert.deepEqual((await chatMeta(f.env,ADMIN)).assistants.map(item=>item.label),['Admin Popat','Sales Popat','Support Popat','Buying Popat','Shipping Popat','Logistics Popat']);
});
