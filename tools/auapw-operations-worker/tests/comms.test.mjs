import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { normalizePhone, validEmail, messageText, htmlToText, buildMime, stripQuoted, messageAttachments, readAttachments, gmailAttachment, mapCall, mapText, commsMeta, commsStatus, gmailConnectStart, gmailConnectFinish, gmailDisconnect, gmailThread, gmailMessage, gmailSend, justcallActivity, justcallSendText, justcallMonitor, summarizeCalls, callSeconds, GMAIL_SCOPES, b64url } from '../src/comms.js';

// Synthetic accounts, addresses and numbers only.
const AGENT={id:'cm-agent',name:'Synthetic Agent',role:'sales',is_active:1,email:'agent@example.invalid'};
const OTHER={id:'cm-other',name:'Other Agent',role:'sales',is_active:1};
const CUSTOMER={id:'cm-customer',name:'Synthetic Customer',role:'customer',is_active:1};
const ORIGIN='https://crm.example.invalid';
const SECRETS={GOOGLE_CLIENT_ID:'synthetic-client-id.apps.example',GOOGLE_CLIENT_SECRET:'synthetic-client-secret-value',JUSTCALL_API_KEY:'jc-key-synthetic',JUSTCALL_API_SECRET:'jc-secret-synthetic'};
const enc=s=>b64url(new TextEncoder().encode(s));

function fixture(t,secrets=SECRETS){
 const ops=new DatabaseSync(':memory:');t.after(()=>ops.close());
 for(const file of ['schema.sql','crm-schema.sql','comms-schema.sql'])ops.exec(readFileSync(new URL('../'+file,import.meta.url),'utf8'));
 const wrap=database=>({prepare(query){const bound=(params=[])=>({bind:(...next)=>bound(next),async first(){return database.prepare(query).get(...params)||null;},async all(){return {results:database.prepare(query).all(...params)};},async run(){return {meta:{changes:database.prepare(query).run(...params).changes}};},_run(){return {meta:{changes:database.prepare(query).run(...params).changes}};}});return bound();},
  async batch(statements){database.exec('BEGIN IMMEDIATE');try{const result=statements.map(s=>s._run());database.exec('COMMIT');return result;}catch(error){database.exec('ROLLBACK');throw error;}}});
 return {ops,env:{OPS:wrap(ops),...secrets}};
}
/** Replaces fetch with a router of [test(url,init) => response]. Records every call. */
function fakeFetch(t,routes){
 const calls=[],original=globalThis.fetch;
 globalThis.fetch=async(url,init={})=>{const u=String(url);calls.push({url:u,init});for(const [match,reply] of routes){if(match(u,init)){const r=await reply(u,init);return new Response(JSON.stringify(r.body??{}),{status:r.status||200,headers:{'content-type':'application/json'}});}}return new Response('{}',{status:404});};
 t.after(()=>{globalThis.fetch=original;});
 return calls;
}
async function rejects(promise,status,code){await assert.rejects(promise,e=>{assert.equal(e.status,status,e.message);if(code)assert.equal(e.code,code);return true;});}
const googleToken=(u)=>u==='https://oauth2.googleapis.com/token';
async function connect(env,t,user=AGENT,extra=[]){
 const started=await gmailConnectStart(env,user,ORIGIN);const state=new URL(started.url).searchParams.get('state');
 fakeFetch(t,[[googleToken,()=>({body:{access_token:'at-1',refresh_token:'rt-secret-1',scope:GMAIL_SCOPES.join(' ')}})],[u=>u.endsWith('/users/me/profile'),()=>({body:{emailAddress:'Agent@Example.invalid'}})],...extra]);
 return gmailConnectFinish(env,{origin:ORIGIN,code:'code-1',state,nonce:started.nonce});
}

test('phone numbers, emails and message text are cleaned the same way every time', () => {
 assert.equal(normalizePhone('(555) 555-0100'),'+15555550100');
 assert.equal(normalizePhone('1 555 555 0100'),'+15555550100');
 assert.equal(normalizePhone('+44 20 7946 0000'),'+442079460000');
 for(const bad of ['555-0100','+0123456789','call me','',null,'+1 555 555 0100 ext 9'])assert.equal(normalizePhone(bad),'',String(bad));
 assert.equal(validEmail('a.b+c@example.invalid'),true);assert.equal(validEmail('nope'),false);
 assert.equal(htmlToText('<p>Hi&nbsp;there</p><script>alert(1)</script><p>Line&amp;two</p>'),'Hi there\nLine&two');
 const payload={mimeType:'multipart/alternative',parts:[{mimeType:'text/html',body:{data:enc('<b>Bold</b>')}},{mimeType:'text/plain',body:{data:enc('Plain body')}}]};
 assert.equal(messageText(payload),'Plain body');
 assert.equal(messageText({mimeType:'text/html',body:{data:enc('<div>Only <i>html</i></div>')}}),'Only html');
 const mime=buildMime({from:'agent@example.invalid',fromName:'Agent "X"',to:'c@example.invalid',subject:'Quote ✓',text:'Hello\nThere',inReplyTo:'<abc@mail.example>'});
 assert.match(mime,/^From: Agent X <agent@example.invalid>\r\n/);
 assert.match(mime,/Subject: =\?UTF-8\?B\?[A-Za-z0-9+/=]+\?=\r\n/);
 assert.match(mime,/In-Reply-To: <abc@mail.example>\r\nReferences: <abc@mail.example>/);
 assert.equal(Buffer.from(mime.split('\r\n\r\n')[1].replace(/\r\n/g,''),'base64').toString(),'Hello\r\nThere');
 assert.doesNotMatch(buildMime({from:'a@example.invalid',to:'b@example.invalid',subject:'x\r\nBcc: evil@example.invalid',text:'t'}),/\r\nBcc:/);
});

test('JustCall calls and texts are mapped to plain, safe fields', () => {
 const call=mapCall({id:7,agent_name:'Agent',call_date:'2026-12-01',call_time:'15:04:05',call_duration:{friendly_duration:'2m 3s'},call_info:{direction:'Incoming',type:'answered',disposition:'Quote sent',notes:'n',recording:'javascript:alert(1)'},justcall_ai:{call_summary:'Asked about an engine.'}});
 assert.deepEqual({at:call.at,recording:call.recording,summary:call.summary,duration:call.duration},{at:'2026-12-01T15:04:05.000Z',recording:'',summary:'Asked about an engine.',duration:'2m 3s'});
 assert.equal(mapCall({call_info:{recording:'https://files.example.invalid/r.mp3'}}).recording,'https://files.example.invalid/r.mp3');
 const text=mapText({id:1,direction:'Incoming',sms_info:{body:'Hi'},sms_date:'2026-12-01',sms_time:'01:02:03'});
 assert.equal(text.direction,'incoming');assert.equal(text.body,'Hi');
});

test('only signed-in teammates can use it; status says what is set up without revealing secrets', async t => {
 const {env}=fixture(t,{});
 assert.equal(commsMeta(AGENT).canRead,true);assert.equal(commsMeta(CUSTOMER).canRead,false);
 await rejects(commsStatus(env,CUSTOMER,ORIGIN),403,'COMMS_FORBIDDEN');
 await rejects(commsStatus(env,null,ORIGIN),401,'COMMS_UNAUTHORIZED');
 const status=await commsStatus(env,AGENT,ORIGIN);
 assert.equal(status.gmail.configured,false);assert.equal(status.justcall.configured,false);
 assert.equal(status.gmail.redirectUri,ORIGIN+'/oauth/gmail/callback');
 assert.doesNotMatch(JSON.stringify(await commsStatus(fixture(t).env,AGENT,ORIGIN)),/synthetic-client-secret|jc-secret/);
 await rejects(gmailConnectStart(env,AGENT,ORIGIN),503,'COMMS_GMAIL_NOT_CONFIGURED');
 await rejects(justcallActivity(env,AGENT,new URLSearchParams({phone:'5555550100'})),503,'COMMS_JUSTCALL_NOT_CONFIGURED');
});

test('Gmail connect: PKCE sign-in, one-time state tied to this browser, token stored encrypted', async t => {
 const {env,ops}=fixture(t);
 const started=await gmailConnectStart(env,AGENT,ORIGIN),url=new URL(started.url);
 assert.equal(url.origin+url.pathname,'https://accounts.google.com/o/oauth2/v2/auth');
 assert.equal(url.searchParams.get('code_challenge_method'),'S256');assert.equal(url.searchParams.get('access_type'),'offline');
 assert.equal(url.searchParams.get('redirect_uri'),ORIGIN+'/oauth/gmail/callback');assert.equal(url.searchParams.get('scope'),GMAIL_SCOPES.join(' '));
 const state=url.searchParams.get('state');
 assert.equal(ops.prepare('SELECT COUNT(*) n FROM ops_gmail_oauth_states WHERE state_hash=?').get(state).n,0,'state is stored hashed');
 // A different browser (wrong nonce) is refused and the state is used up.
 assert.deepEqual(await gmailConnectFinish(env,{origin:ORIGIN,code:'c',state,nonce:'other'}),{ok:false,reason:'browser'});
 assert.deepEqual(await gmailConnectFinish(env,{origin:ORIGIN,code:'c',state,nonce:started.nonce}),{ok:false,reason:'expired'});
 assert.deepEqual(await gmailConnectFinish(env,{origin:ORIGIN,error:'access_denied',state,nonce:started.nonce}),{ok:false,reason:'declined'});
 // Missing a scope: refused and the grant revoked.
 const again=await gmailConnectStart(env,AGENT,ORIGIN),state2=new URL(again.url).searchParams.get('state');
 const calls=fakeFetch(t,[[googleToken,()=>({body:{access_token:'a',refresh_token:'r',scope:GMAIL_SCOPES[0]}})],[u=>u.includes('/revoke'),()=>({body:{}})]]);
 assert.deepEqual(await gmailConnectFinish(env,{origin:ORIGIN,code:'c',state:state2,nonce:again.nonce}),{ok:false,reason:'scopes'});
 assert.ok(calls.some(c=>c.url.includes('/revoke')));
 // Success.
 const result=await connect(env,t);
 assert.deepEqual(result,{ok:true,email:'agent@example.invalid'});
 const row=ops.prepare('SELECT * FROM ops_gmail_accounts WHERE user_id=?').get(AGENT.id);
 assert.equal(row.email,'agent@example.invalid');assert.doesNotMatch(row.token_cipher+row.token_iv,/rt-secret/);
 assert.equal(ops.prepare("SELECT COUNT(*) n FROM events WHERE action='gmail_connected'").get().n,1);
 assert.equal((await commsStatus(env,AGENT,ORIGIN)).gmail.connected,true);
 assert.equal((await commsStatus(env,OTHER,ORIGIN)).gmail.connected,false,'each teammate has their own mailbox');
});

test('Gmail read and send use only the signed-in teammate\'s mailbox; sends are idempotent and card numbers are refused', async t => {
 const {env,ops}=fixture(t);
 await connect(env,t);
 const sent=[];
 const calls=fakeFetch(t,[
  [googleToken,(u,init)=>{assert.match(String(init.body),/refresh_token=rt-secret-1/);return {body:{access_token:'at-2'}};}],
  [u=>u.includes('/users/me/messages?'),u=>{assert.equal(new URL(u).searchParams.get('q'),'from:c@example.invalid OR to:c@example.invalid OR cc:c@example.invalid');return {body:{messages:[{id:'msg00001'},{id:'msg00002'},{id:'bad id!'}]}};}],
  [u=>/\/messages\/msg0000[12]\?format=full/.test(u),u=>{const id=u.match(/msg0000\d/)[0];return {body:{id,threadId:'thr00001',internalDate:id==='msg00001'?'1765000000000':'1765100000000',labelIds:id==='msg00002'?['UNREAD']:[],snippet:'Hello &amp; welcome',payload:{mimeType:'multipart/mixed',parts:[{mimeType:'text/plain',body:{data:enc(id==='msg00002'?'What warranty?\n\nOn Mon, Dec 1, 2026 at 9:00 AM Agent <agent@example.invalid> wrote:\n> Quote attached':'Your quote is ready.')}},...(id==='msg00002'?[{mimeType:'application/pdf',filename:'photo/../../x.pdf',body:{attachmentId:'ATTACH_ID_0001',size:12}}]:[])],headers:[{name:'Subject',value:'Engine quote'},{name:'From',value:id==='msg00001'?'Agent <agent@example.invalid>':'Customer <c@example.invalid>'},{name:'To',value:'x@example.invalid'},{name:'Message-ID',value:'<m1@mail.example>'}]}}};}],
  [u=>u.includes('/attachments/ATTACH_ID_0001'),()=>({body:{data:enc('%PDF-1.4 test'),size:12}})],
  [u=>u.includes('/messages/msg00001?format=full'),()=>({body:{id:'msg00001',threadId:'thr00001',payload:{mimeType:'text/plain',headers:[{name:'Subject',value:'Engine quote'}],body:{data:enc('Your quote is ready.')}}}})],
  [u=>u.endsWith('/messages/send'),(u,init)=>{sent.push(JSON.parse(init.body));return {body:{id:'sent0001',threadId:'thr00001'}};}]
 ]);
 const thread=await gmailThread(env,AGENT,new URLSearchParams({email:'C@example.invalid'}));
 assert.equal(thread.messages.length,2);assert.equal(thread.messages[0].id,'msg00002','newest first');
 assert.equal(thread.messages[0].unread,true);assert.equal(thread.messages[0].text,'What warranty?','quoted history is dropped');assert.equal(thread.messages[0].trimmed,true);
 assert.deepEqual(thread.counts,{received:1,sent:1});assert.equal(thread.name,'Customer');
 assert.deepEqual(thread.messages[0].attachments,[{id:'ATTACH_ID_0001',name:'photo_.._.._x.pdf',type:'application/pdf',size:12}]);
 const file=await gmailAttachment(env,AGENT,new URLSearchParams({message:'msg00002',id:'ATTACH_ID_0001'}));
 assert.equal(file.type,'application/pdf');assert.equal(new TextDecoder().decode(file.bytes),'%PDF-1.4 test');
 await rejects(gmailAttachment(env,AGENT,new URLSearchParams({message:'msg00002',id:'OTHER_ID_00001'})),404);assert.equal(thread.messages[1].direction,'sent');assert.equal(thread.messages[0].snippet,'Hello & welcome');
 assert.ok(calls.every(c=>!c.url.includes('bad')),'invalid ids are never requested');
 assert.equal((await gmailMessage(env,AGENT,'msg00001')).text,'Your quote is ready.');
 await rejects(gmailMessage(env,AGENT,'../etc'),400);
 await rejects(gmailThread(env,OTHER,new URLSearchParams({email:'c@example.invalid'})),409,'COMMS_GMAIL_NOT_CONNECTED');
 const input={requestId:'req-00000001',to:'c@example.invalid',subject:'Re: Engine quote',body:'Thanks!',threadId:'thr00001',inReplyTo:'<m1@mail.example>'};
 assert.equal((await gmailSend(env,AGENT,input)).id,'sent0001');
 assert.deepEqual(await gmailSend(env,AGENT,input),{ok:true,duplicate:true,id:'sent0001'});
 assert.equal(sent.length,1);assert.equal(sent[0].threadId,'thr00001');
 assert.match(Buffer.from(sent[0].raw.replace(/-/g,'+').replace(/_/g,'/'),'base64').toString(),/^From: Synthetic Agent <agent@example.invalid>/);
 await rejects(gmailSend(env,AGENT,{...input,requestId:'req-00000002',body:'Card 4111 1111 1111 1111'}),400,'COMMS_CARD_NUMBER');
 await rejects(gmailSend(env,AGENT,{...input,requestId:'req-00000003',to:'a@example.invalid, b@example.invalid'}),400);
 await rejects(gmailSend(env,AGENT,{...input,requestId:'req-00000004',bcc:'x@example.invalid'}),400);
 assert.equal(ops.prepare("SELECT COUNT(*) n FROM ops_comms_log WHERE channel='gmail'").get().n,1);
 assert.equal(ops.prepare("SELECT COUNT(*) n FROM events WHERE action='gmail_sent'").get().n,1);
});

test('Gmail: a revoked sign-in asks the teammate to reconnect; disconnect revokes and forgets the token', async t => {
 const {env,ops}=fixture(t);
 await connect(env,t);
 fakeFetch(t,[[googleToken,()=>({status:400,body:{error:'invalid_grant'}})]]);
 await rejects(gmailThread(env,AGENT,new URLSearchParams({email:'c@example.invalid'})),409,'COMMS_GMAIL_RECONNECT');
 assert.match((await commsStatus(env,AGENT,ORIGIN)).gmail.problem,/Reconnect Gmail/);
 const calls=fakeFetch(t,[[u=>u.includes('/revoke'),(u,init)=>{assert.match(String(init.body),/token=rt-secret-1/);return {body:{}};}]]);
 assert.deepEqual(await gmailDisconnect(env,AGENT),{ok:true,disconnected:true});
 assert.equal(calls.length,1);
 assert.equal(ops.prepare('SELECT COUNT(*) n FROM ops_gmail_accounts').get().n,0);
 assert.deepEqual(await gmailDisconnect(env,AGENT),{ok:true,disconnected:false});
});

test('JustCall: history for one number with the company key; texts go out from the teammate\'s own line', async t => {
 const {env,ops}=fixture(t);
 const texts=[];
 const calls=fakeFetch(t,[
  [u=>u.startsWith('https://api.justcall.io/v2.1/calls?'),(u,init)=>{assert.equal(init.headers.authorization,'jc-key-synthetic:jc-secret-synthetic');assert.equal(new URL(u).searchParams.get('contact_number'),'15555550100');return {body:{data:[{id:1,call_info:{direction:'Outgoing',type:'answered'},call_date:'2026-12-01',call_time:'10:00:00'}]}};}],
  [u=>u.startsWith('https://api.justcall.io/v2.1/texts?'),()=>({status:500,body:{message:'down'}})],
  [u=>u==='https://api.justcall.io/v2.1/texts/new',(u,init)=>{texts.push(JSON.parse(init.body));return {body:{data:{id:99}}};}]
 ]);
 const activity=await justcallActivity(env,AGENT,new URLSearchParams({phone:'(555) 555-0100'}));
 assert.equal(activity.phone,'+15555550100');assert.equal(activity.calls.length,1);assert.equal(activity.texts.length,0);
 assert.match(activity.problems.texts,/JustCall did not accept/);assert.equal(activity.problems.calls,'');
 assert.equal(activity.dialer,'https://app.justcall.io/dialer?numbers=%2B15555550100');
 const input={requestId:'sms-00000001',to:'5555550100',body:'Your engine shipped today.'};
 await rejects(justcallSendText(env,AGENT,input),409,'COMMS_JUSTCALL_NO_LINE');
 ops.prepare("INSERT INTO ops_communication_preferences(user_id,schema_version,preferences_json,revision,last_request_id,updated_at) VALUES(?,1,?,1,'r','2026-12-01T00:00:00Z')").run(AGENT.id,JSON.stringify({emailClient:'system',displayName:'',signature:'',justcallEmail:'',justcallLine:'+1 555 555 0199'}));
 assert.deepEqual(await justcallSendText(env,AGENT,input),{ok:true,id:'99',from:'+15555550199'});
 assert.deepEqual(await justcallSendText(env,AGENT,input),{ok:true,duplicate:true,id:'99'});
 assert.deepEqual(texts,[{justcall_number:'+15555550199',contact_number:'+15555550100',body:'Your engine shipped today.'}]);
 await rejects(justcallSendText(env,AGENT,{...input,requestId:'sms-00000002',body:'4111-1111-1111-1111'}),400,'COMMS_CARD_NUMBER');
 await rejects(justcallSendText(env,AGENT,{...input,requestId:'sms-00000003',body:'x'.repeat(1601)}),400);
 assert.equal(ops.prepare("SELECT contact FROM ops_comms_log WHERE channel='sms'").get().contact,'+15555550100');
 assert.ok(calls.length>=3);
 fakeFetch(t,[[u=>u.includes('justcall'),()=>({status:401,body:{}})]]);
 await rejects(justcallSendText(env,AGENT,{...input,requestId:'sms-00000004'}),502,'COMMS_JUSTCALL_AUTH');
});

test('daily send limits stop runaway sending', async t => {
 const {env,ops}=fixture(t);
 ops.prepare("INSERT INTO ops_communication_preferences(user_id,schema_version,preferences_json,revision,last_request_id,updated_at) VALUES(?,1,?,1,'r','2026-12-01T00:00:00Z')").run(AGENT.id,JSON.stringify({justcallLine:'+15555550199'}));
 const insert=ops.prepare("INSERT INTO ops_comms_log(id,request_id,channel,user_id,contact,created_at) VALUES(?,?,'sms',?,'+15555550100',?)");
 for(let i=0;i<200;i++)insert.run('id'+i,'req'+i,AGENT.id,new Date().toISOString());
 fakeFetch(t,[]);
 await rejects(justcallSendText(env,AGENT,{requestId:'sms-limit-001',to:'+15555550100',body:'hi'}),429,'COMMS_DAILY_LIMIT');
});

test('quoted history, attachments and multipart email are handled safely', () => {
 assert.equal(stripQuoted('Thanks!\n\nOn Tue, Dec 2, 2026 at 10:00 AM Sales <s@example.invalid>\nwrote:\n> old'),'Thanks!');
 assert.equal(stripQuoted('Yes\n-----Original Message-----\nFrom: x'),'Yes');
 assert.equal(stripQuoted('> only quoted'),'');
 assert.equal(stripQuoted('Line one\nOn the truck now.'),'Line one\nOn the truck now.');
 assert.deepEqual(messageAttachments({parts:[{filename:'a.pdf',mimeType:'application/pdf',body:{attachmentId:'bad id'}}]}),[]);
 const files=readAttachments([{name:'quote.pdf',data:Buffer.from('%PDF').toString('base64')}]);
 assert.equal(files[0].type,'application/pdf');
 assert.throws(()=>readAttachments([{name:'run.exe',data:'AAAA'}]),/cannot be attached/);
 assert.throws(()=>readAttachments([{name:'a.pdf',data:Buffer.alloc(4*1024*1024+1).toString('base64')}]),/4 MB/);
 assert.throws(()=>readAttachments([1,2,3,4]),/up to 3/);
 const mime=buildMime({from:'a@example.invalid',to:'b@example.invalid',subject:'Quote',text:'See attached',attachments:files});
 const boundary=mime.match(/boundary="([^"]+)"/)[1];
 assert.match(mime,new RegExp(`--${boundary}\\r\\nContent-Type: application/pdf; name="quote.pdf"\\r\\nContent-Disposition: attachment; filename="quote.pdf"`));
 assert.ok(mime.trimEnd().endsWith(`--${boundary}--`));
});

test('only the CRM page may hand the microphone and a frame to JustCall\'s dialer; API responses stay locked down', async t => {
  const { default: worker } = await import('../src/worker.js');
  const f = fixture(t);
  const page = await worker.fetch(new Request(ORIGIN + '/'), f.env, {});
  assert.equal(page.status, 200);
  const csp = page.headers.get('content-security-policy');
  assert.match(csp, /frame-src https:\/\/app\.justcall\.io;/);
  assert.match(csp, /frame-ancestors 'none'/); assert.doesNotMatch(csp, /script-src[^;]*unsafe/);
  assert.equal(page.headers.get('permissions-policy'), 'camera=(),microphone=(self "https://app.justcall.io"),geolocation=()');
  const api = await worker.fetch(new Request(ORIGIN + '/api/comms/status'), f.env, {});
  assert.equal(api.headers.get('permissions-policy'), 'camera=(),microphone=(self),geolocation=()');
  const ui = readFileSync(new URL('../src/comms-ui.js', import.meta.url), 'utf8');
  assert.match(ui, /JC_ORIGIN='https:\/\/app\.justcall\.io'/);
  assert.match(ui, /event\.origin!==JC_ORIGIN/, 'dialer messages are only trusted from JustCall');
  assert.match(ui, /event\.source!==/, 'and only from our own dialer frame');
});

test('managers and admins see every JustCall call by agent with customer numbers masked; agents cannot', async t => {
 const {env}=fixture(t);
 const MANAGER={id:'cm-manager',name:'Synthetic Manager',role:'manager',is_active:1};
 const row=(id,agent,direction,type,seconds,number)=>({id,agent_name:agent,contact_number:number,justcall_number:'+15555550199',call_date:'2026-01-02',call_time:'10:0'+id+':00',call_info:{direction,type,recording:'https://example.invalid/r'+id+'.mp3'},call_duration:{conversation_time:seconds,friendly_duration:seconds+'s'}});
 const rows=[row(1,'Agent One','Outgoing','answered',120,'+15555550101'),row(2,'Agent One','Incoming','missed',0,'+15555550102'),row(3,'Agent Two','Outgoing','answered',30,'+15555550103'),row(4,'','Incoming','voicemail',0,'+15555550104')];
 const calls=fakeFetch(t,[[u=>u.startsWith('https://api.justcall.io/v2.1/calls?'),()=>({body:{data:rows}})]]);
 await rejects(justcallMonitor(env,AGENT,new URLSearchParams({period:'today'})),403,'COMMS_FORBIDDEN');
 assert.equal(calls.length,0,'agents never reach JustCall for the team board');
 const board=await justcallMonitor(env,MANAGER,new URLSearchParams({period:'7d'}));
 assert.equal(board.period,'7d');
 assert.deepEqual(board.total,{calls:4,outgoing:2,incoming:2,answered:2,missed:2,talkSeconds:150});
 assert.deepEqual(board.agents.map(a=>[a.agent,a.calls,a.missed,a.talkSeconds]),[['Agent One',2,1,120],['Agent Two',1,0,30],['Not answered by an agent',1,1,0]]);
 assert.deepEqual(board.calls.map(c=>c.contact),['•••• 0101','•••• 0102','•••• 0103','•••• 0104']);
 assert.ok(!JSON.stringify(board).includes('5555550101'),'full customer numbers never reach the board');
 const url=new URL(calls[0].url);assert.equal(url.searchParams.get('per_page'),'100');assert.ok(url.searchParams.get('from_datetime'));
 assert.equal((await justcallMonitor(env,MANAGER,new URLSearchParams({period:'forever'}))).period,'today');
 assert.equal(callSeconds({call_duration:{friendly_duration:'4m 12s'}}),252);
 assert.equal(summarizeCalls([]).total.calls,0);
 assert.equal(commsMeta(MANAGER).canMonitor,true);assert.equal(commsMeta(AGENT).canMonitor,false);
});
