import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {SOURCE_COLUMNS} from '../src/schema.js';
import {parseReviewEmail,parseGoogle,parseTrustpilot,parseBbb,providerFor,runSupportReviewIntake,assignSupportReviews,listSupportReviews,mutateSupportReviews,supportReviewsMeta} from '../src/support-reviews.js';

const AGENT={id:'sr-agent',name:'Synthetic Support A',email:'a@example.invalid',role:'staff',is_active:1};
const AGENT2={id:'sr-agent-2',name:'Synthetic Support B',email:'b@example.invalid',role:'staff',is_active:1};
const SALES={id:'sr-sales',name:'Synthetic Sales',email:'s@example.invalid',role:'sales',is_active:1};
const MANAGER={id:'sr-manager',name:'Synthetic Manager',email:'m@example.invalid',role:'manager',is_active:1};
const ADMIN={id:'sr-admin',name:'Synthetic Admin',email:'admin@example.invalid',role:'admin',is_active:1};
const SECRET='synthetic-google-client-secret-value';
const PASS='mx.google.com; dkim=pass header.i=@google.com header.i=@trustpilot.com; dkim=pass header.d=bbb.org; dmarc=pass (p=REJECT) header.from=google.com; dmarc=pass header.from=trustpilot.com; dmarc=pass header.from=bbb.org';
const enc=new TextEncoder();
const b64=bytes=>Buffer.from(bytes).toString('base64url');

async function seal(text){
 const base=await crypto.subtle.importKey('raw',enc.encode(SECRET),'HKDF',false,['deriveKey']);
 const key=await crypto.subtle.deriveKey({name:'HKDF',hash:'SHA-256',salt:enc.encode('auapw-gmail-refresh-token-v1'),info:enc.encode('ops_gmail_accounts')},base,{name:'AES-GCM',length:256},false,['encrypt']);
 const iv=crypto.getRandomValues(new Uint8Array(12));return {cipher:b64(await crypto.subtle.encrypt({name:'AES-GCM',iv},key,enc.encode(text))),iv:b64(iv)};
}
function message(id,from,subject,body,{auth=PASS,at=Date.parse('2026-12-13T10:00:00Z')}={}){
 return {id,internalDate:String(at),payload:{mimeType:'text/plain',headers:[{name:'From',value:from},{name:'Subject',value:subject},{name:'Authentication-Results',value:auth}],body:{data:Buffer.from(body).toString('base64url')}}};
}
const GOOGLE_BODY='<https://business.google.com/n/123/reviews/AbCdEfGhIjKl?fid=456&trk=x>\n\nGreat job, you got a new 5-star review\n\nRead review\n<https://business.google.com/n/123/reviews/AbCdEfGhIjKl?fid=456&trk=y>\n\nAUAPW LLC\n\nFast shipping and the engine runs great.\n\nReply to review\n<https://business.google.com/n/123/reviews/AbCdEfGhIjKl?fid=456&trk=z>\n';
const TRUST_BODY='https://www.trustpilot.com/\n\nHI VIJAY,\n\nJane Doe just left a new 1-star review of auapw.com:\n\n⭐ Part never arrived\n\nSee this review and reply\n[https://businessapp.b2b.trustpilot.com/reviews/6b00ea256d7e9c109d06e475/?locale=en-us]\n';
const BBB_BODY='Hello:\n\n *Review date:* 11/24/2026\n *Review ID:* 4709990\n *Customer: *Robert Baker\n\n To read the review and send a response:\n';

function fixture(t){
 const source=new DatabaseSync(':memory:'),ops=new DatabaseSync(':memory:');t.after(()=>{source.close();ops.close();});
 source.exec('CREATE TABLE users ('+SOURCE_COLUMNS.users.map(c=>'"'+c.key+'" '+c.sqlType).join(',')+')');
 for(const p of [AGENT,AGENT2,SALES,MANAGER,ADMIN])source.prepare('INSERT INTO users(id,name,email,role,is_active,must_change_password) VALUES(?,?,?,?,?,0)').run(p.id,p.name,p.email,p.role,p.is_active);
 for(const file of ['schema.sql','routing-schema.sql','collaboration-schema.sql','comms-schema.sql','dashboards-schema.sql','support-reviews-schema.sql'])ops.exec(readFileSync(new URL('../'+file,import.meta.url),'utf8'));
 function adapter(sql,readOnly){return {prepare(query){if(readOnly)assert.match(query,/^SELECT\b/);function bound(params=[]){const run=()=>{const v=sql.prepare(query).run(...params);return {meta:{changes:v.changes}};};return {bind:(...next)=>bound(next),async first(){return sql.prepare(query).get(...params)||null;},async all(){return {results:sql.prepare(query).all(...params)};},async run(){return run();},_run:run};}return bound();},async batch(statements){sql.exec('BEGIN IMMEDIATE');try{const r=statements.map(s=>s._run());sql.exec('COMMIT');return r;}catch(e){sql.exec('ROLLBACK');throw e;}}};}
 const env={OPS:adapter(ops,false),READ:adapter(source,true),GOOGLE_CLIENT_ID:'synthetic-client-id',GOOGLE_CLIENT_SECRET:SECRET};
 const time=new Date().toISOString();
 const support=id=>ops.prepare("INSERT INTO ops_department_members(user_id,department,updated_by,updated_at) VALUES(?,'support','test',?)").run(id,time);
 const available=(id,role='staff')=>{const lease=new Date(Date.now()+300000).toISOString();ops.prepare('INSERT INTO ops_work_availability(user_id,user_role,available,revision,last_request_id,heartbeat_at,lease_expires_at,last_assigned_sequence,updated_at) VALUES(?,?,1,1,?,?,?,0,?) ON CONFLICT(user_id) DO UPDATE SET available=1,lease_expires_at=excluded.lease_expires_at').run(id,role,'r-'+id,time,lease,time);ops.prepare('INSERT INTO ops_staff_presence(user_id,user_role,heartbeat_at,lease_expires_at) VALUES(?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET lease_expires_at=excluded.lease_expires_at').run(id,role,time,lease);};
 const review=(over={})=>{const id=crypto.randomUUID();ops.prepare("INSERT INTO ops_support_reviews(id,provider,source,source_key,reviewer,stars,body,reply_url,received_at,status,assigned_to,assigned_name,created_by,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)").run(id,over.provider||'google','manual',crypto.randomUUID(),over.reviewer||'Customer',over.stars??5,over.body||'Great',over.reply_url||'https://business.google.com/reviews',over.received_at||time,over.status||'new',over.assigned_to||'',over.assigned_name||'','test',time,time);return id;};
 const get=id=>ops.prepare('SELECT * FROM ops_support_reviews WHERE id=?').get(id);
 return {env,ops,support,available,review,get};
}

test('review emails are recognised only from the real senders with passing sender checks',()=>{
 assert.equal(providerFor('Google Business Profile <businessprofile-noreply@google.com>',PASS),'google');
 assert.equal(providerFor('Trustpilot <noreply.notifications@trustpilot.com>',PASS),'trustpilot');
 assert.equal(providerFor('Better Business Bureau <customerreviews@nctx.bbb.org>',PASS),'bbb');
 assert.equal(providerFor('Google Business Profile <attacker@example.com>',PASS),null,'display name alone is not trusted');
 assert.equal(providerFor('<businessprofile-noreply@google.com>','mx.google.com; dkim=fail; spf=fail'),null,'failed sender checks are ignored');
 assert.equal(providerFor('<customerreviews@bbb.org.evil.example>',PASS),null);
 assert.equal(providerFor('<businessprofile-noreply@google.com>','mx.google.com; dkim=pass header.i=@attacker.example; spf=pass smtp.mailfrom=attacker.example; dmarc=fail header.from=google.com'),null,'a DKIM pass for another domain is not enough');
 assert.equal(providerFor('<customerreviews@nctx.bbb.org>','mx.google.com; dkim=pass header.i=@bbb.org'),'bbb','a parent-domain DKIM signature counts');
});

test('Google, Trustpilot and BBB notification emails become queue items',()=>{
 const g=parseGoogle('Jane left a review for AUAPW LLC',GOOGLE_BODY);
 assert.deepEqual({...g},{provider:'google',reviewer:'Jane',stars:5,body:'Fast shipping and the engine runs great.',replyUrl:'https://business.google.com/n/123/reviews/AbCdEfGhIjKl?fid=456',providerReviewId:'AbCdEfGhIjKl'});
 assert.equal(parseGoogle('Jane left a review for AUAPW LLC',GOOGLE_BODY.replace('Fast shipping and the engine runs great.','This user only left a rating')).body,'');
 assert.equal(parseGoogle('Your performance report for November',GOOGLE_BODY),null);
 const tp=parseTrustpilot("You've got a new 1-star review",TRUST_BODY);
 assert.equal(tp.reviewer,'Jane Doe');assert.equal(tp.stars,1);assert.equal(tp.body,'Part never arrived');assert.equal(tp.replyUrl,'https://businessapp.b2b.trustpilot.com/reviews/6b00ea256d7e9c109d06e475');
 assert.equal(parseTrustpilot('Your file is ready to download','Your .csv file is ready'),null);
 const bbb=parseBbb('BBB Customer Review',BBB_BODY);
 assert.equal(bbb.reviewer,'Robert Baker');assert.equal(bbb.providerReviewId,'4709990');assert.equal(bbb.stars,null);assert.equal(bbb.replyUrl,'https://www.bbb.org/account/login');
 assert.equal(parseReviewEmail(message('m1','Trustpilot <noreply.notifications@trustpilot.com>',"You've got a new 1-star review",TRUST_BODY)).provider,'trustpilot');
 assert.equal(parseReviewEmail(message('m1','Trustpilot <noreply.notifications@trustpilot.com>',"You've got a new 1-star review",TRUST_BODY,{auth:'none'})),null);
});

test('intake reads the connected mailbox once, adds each review once and moves the window only after a full read',async t=>{
 const {env,ops}=fixture(t);
 const sealed=await seal('synthetic-refresh-token');
 ops.prepare("INSERT INTO ops_gmail_accounts(user_id,email,token_cipher,token_iv,scopes,connected_at) VALUES(?,?,?,?,'',?)").run(ADMIN.id,'info@example.invalid',sealed.cipher,sealed.iv,new Date().toISOString());
 assert.equal((await runSupportReviewIntake(env)).skipped,'intake_off');
 const revision=ops.prepare('SELECT revision FROM ops_support_review_intake').get().revision;
 await mutateSupportReviews(env,ADMIN,{intent:'intake',enabled:true,expectedRevision:revision});
 const mail={a:message('aaaaaa1','<businessprofile-noreply@google.com>','Jane left a review for AUAPW LLC',GOOGLE_BODY),b:message('bbbbbb2','<noreply.notifications@trustpilot.com>',"You've got a new 1-star review",TRUST_BODY),c:message('cccccc3','<customerreviews@nctx.bbb.org>','BBB Customer Review',BBB_BODY),d:message('dddddd4','<attacker@example.com>','Jane left a review for AUAPW LLC',GOOGLE_BODY)};
 const calls=[];const original=globalThis.fetch;t.after(()=>{globalThis.fetch=original;});
 globalThis.fetch=async(url,init={})=>{url=String(url);calls.push({url,method:init.method||'GET'});
  if(url.startsWith('https://oauth2.googleapis.com/token'))return Response.json({access_token:'synthetic-access'});
  assert.ok(url.startsWith('https://gmail.googleapis.com/gmail/v1/users/me/messages'),'only Gmail reads');assert.equal(init.method||'GET','GET','read only');
  const id=url.match(/\/messages\/([A-Za-z0-9]+)\?format=full/)?.[1];
  if(id)return Response.json({...{aaaaaa1:mail.a,bbbbbb2:mail.b,cccccc3:mail.c,dddddd4:mail.d}[id]});
  return Response.json({messages:Object.values(mail).map(m=>({id:m.id}))});
 };
 const first=await runSupportReviewIntake(env);
 assert.equal(first.added,3);assert.equal(first.skipped,1,'a look-alike sender is skipped');
 const rows=ops.prepare('SELECT provider,status,reviewer FROM ops_support_reviews ORDER BY provider').all();
 assert.deepEqual(rows.map(r=>r.provider),['bbb','google','trustpilot']);assert.ok(rows.every(r=>r.status==='new'));
 assert.ok(ops.prepare('SELECT checked_through FROM ops_support_review_intake').get().checked_through);
 const gets=calls.filter(c=>c.url.includes('format=full')).length;
 const second=await runSupportReviewIntake(env);
 assert.equal(second.added,0);
 assert.equal(calls.filter(c=>c.url.includes('format=full')).length-gets,1,'only the never-parsed email is opened again');
 const list=calls.find(c=>c.url.includes('/messages?'));assert.match(decodeURIComponent(list.url),/after:\d+/);
});

test('waiting reviews go to available Support members only, longest-waiting first',async t=>{
 const {env,support,available,review,get}=fixture(t);
 const r1=review({received_at:'2026-12-13T01:00:00.000Z'}),r2=review({received_at:'2026-12-13T02:00:00.000Z'}),r3=review({received_at:'2026-12-13T03:00:00.000Z'});
 available(SALES.id,'sales');
 assert.equal((await assignSupportReviews(env)).assigned,0,'a non-Support salesperson never gets reviews');
 support(AGENT.id);support(AGENT2.id);
 assert.equal((await assignSupportReviews(env)).assigned,0,'nobody on Support is available');
 available(AGENT.id);available(AGENT2.id);
 assert.equal((await assignSupportReviews(env,{limit:3})).assigned,3);
 const owners=[r1,r2,r3].map(id=>get(id).assigned_to);
 assert.notEqual(owners[0],owners[1],'turns rotate between available members');assert.equal(owners[0],owners[2]);
 assert.ok([r1,r2,r3].every(id=>get(id).status==='assigned'));
});

test('only Support can read and handle the queue; agents see their own and unassigned reviews',async t=>{
 const {env,support,review,get}=fixture(t);
 support(AGENT.id);support(AGENT2.id);
 const mine=review({status:'assigned',assigned_to:AGENT.id,assigned_name:AGENT.name}),theirs=review({status:'assigned',assigned_to:AGENT2.id}),open=review();
 assert.equal((await supportReviewsMeta(env,SALES)).canRead,false);
 await assert.rejects(listSupportReviews(env,SALES,new URLSearchParams()),/Only the Support team/);
 const agentAll=await listSupportReviews(env,AGENT,new URLSearchParams('tab=waiting'));
 assert.deepEqual(new Set(agentAll.rows.map(r=>r.id)),new Set([mine,open]));
 const managerAll=await listSupportReviews(env,MANAGER,new URLSearchParams('tab=all'));
 assert.equal(managerAll.rows.length,3);assert.equal(managerAll.canHandle,false);assert.ok(Array.isArray(managerAll.members));
 const row=get(theirs);
 await assert.rejects(mutateSupportReviews(env,AGENT,{intent:'mark_replied',id:theirs,expectedRevision:row.revision,reply:'Thanks'}),/assigned to can mark/);
 await assert.rejects(mutateSupportReviews(env,MANAGER,{intent:'mark_replied',id:theirs,expectedRevision:row.revision,reply:'Thanks'}),/assigned to can mark/,'managers oversee, Support replies');
 await assert.rejects(mutateSupportReviews(env,MANAGER,{intent:'assign',id:open,expectedRevision:get(open).revision,userId:SALES.id}),/only go to active Support/);
});

test('agent drafts, saves, marks replied; stale edits are refused; nothing is posted anywhere',async t=>{
 const {env,support,review,get}=fixture(t);
 support(AGENT.id);
 const id=review({stars:2,body:'Late delivery'});
 const original=globalThis.fetch;t.after(()=>{globalThis.fetch=original;});globalThis.fetch=async()=>{throw new Error('no network calls expected');};
 let row=get(id);
 const taken=await mutateSupportReviews(env,AGENT,{intent:'take',id,expectedRevision:row.revision});
 assert.equal(taken.review.assignedTo,AGENT.id);
 env.AI={run:async()=>({response:'Thank you for your feedback. Please call us at 555 123 4567.'})};
 const suggested=await mutateSupportReviews(env,AGENT,{intent:'suggest',id});
 assert.equal(suggested.source,'template','an AI draft with a phone number is replaced by the starter reply');
 env.AI={run:async()=>({response:'Thank you for sharing this. We are sorry the delivery was late, and our support team would like to make it right.'})};
 assert.equal((await mutateSupportReviews(env,AGENT,{intent:'suggest',id})).source,'ai');
 row=get(id);
 await mutateSupportReviews(env,AGENT,{intent:'save_draft',id,expectedRevision:row.revision,draft:'Draft one'});
 await assert.rejects(mutateSupportReviews(env,AGENT,{intent:'save_draft',id,expectedRevision:row.revision,draft:'Old tab'}),/changed since you opened/);
 row=get(id);
 const done=await mutateSupportReviews(env,AGENT,{intent:'mark_replied',id,expectedRevision:row.revision,reply:'Thank you, we are sorry.'});
 assert.equal(done.review.status,'replied');assert.equal(done.review.doneName,AGENT.name);
 const reopened=await mutateSupportReviews(env,MANAGER,{intent:'reopen',id,expectedRevision:get(id).revision});
 assert.equal(reopened.review.status,'assigned');
});

test('manual add accepts only review-site links and admin-only intake needs a connected Gmail',async t=>{
 const {env,support}=fixture(t);
 support(AGENT.id);
 await assert.rejects(mutateSupportReviews(env,AGENT,{intent:'add',requestId:crypto.randomUUID(),provider:'google',reviewer:'X',stars:3,body:'ok',replyUrl:'https://evil.example/review'}),/review site itself/);
 const added=await mutateSupportReviews(env,AGENT,{intent:'add',requestId:crypto.randomUUID(),provider:'trustpilot',reviewer:'X',stars:3,body:'ok',replyUrl:''});
 assert.equal(added.review.replyUrl,'https://businessapp.b2b.trustpilot.com/reviews');
 await assert.rejects(mutateSupportReviews(env,AGENT,{intent:'intake',enabled:true,expectedRevision:0}),/Only an admin/);
 await assert.rejects(mutateSupportReviews(env,ADMIN,{intent:'intake',enabled:true,expectedRevision:0}),/Connect the Gmail/);
});
