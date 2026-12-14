import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { contactBadgesMeta, listContactBadges, saveContactBadge, getPublicContactBadges, contactBadgeUrl, contactBadgeLogo } from '../src/contact-badges.js';
import { renderPublicContactPage, renderPublicReviewPage, contactBadgesHtml } from '../src/review-links-page.js';

// Synthetic accounts and links only.
const ADMIN={id:'cb-admin',name:'Synthetic Owner',role:'admin',is_active:1};
const STAFF={id:'cb-staff',name:'Synthetic Agent',role:'staff',is_active:1};
const MANAGER={id:'cb-mgr',name:'Synthetic Manager',role:'manager',is_active:1};
const CUSTOMER={id:'cb-customer',name:'Synthetic Customer',role:'customer',is_active:1};
const PNG='data:image/png;base64,'+Buffer.from([137,80,78,71,13,10,26,10,0,0,0,13,73,72,68,82]).toString('base64');
const JPEG='data:image/jpeg;base64,'+Buffer.from([255,216,255,224,0,16,74,70,73,70,0,1]).toString('base64');

function fixture(t,{schema=true}={}){
 const ops=new DatabaseSync(':memory:');t.after(()=>ops.close());
 for(const file of ['schema.sql',...(schema?['contact-badges-schema.sql']:[])])ops.exec(readFileSync(new URL('../'+file,import.meta.url),'utf8'));
 const wrap=database=>({prepare(query){const bound=(params=[])=>({bind:(...next)=>bound(next),async first(){return database.prepare(query).get(...params)||null;},async all(){return {results:database.prepare(query).all(...params)};},async run(){return {meta:{changes:database.prepare(query).run(...params).changes}};},_run(){return {meta:{changes:database.prepare(query).run(...params).changes}};}});return bound();},
  async batch(statements){database.exec('BEGIN IMMEDIATE');try{const result=statements.map(s=>s._run());database.exec('COMMIT');return result;}catch(error){database.exec('ROLLBACK');throw error;}}});
 return {ops,env:{OPS:wrap(ops)}};
}
async function rejects(promise,status,code){await assert.rejects(promise,e=>{assert.equal(e.status,status,e.message);if(code)assert.equal(e.code,code);return true;});}

test('links: https, phone, text and email are accepted; everything else is refused', () => {
 assert.equal(contactBadgeUrl('https://wa.me/15555550100'),'https://wa.me/15555550100');
 assert.equal(contactBadgeUrl('tel:+1 (555) 555-0100'),'tel:+15555550100');
 assert.equal(contactBadgeUrl('SMS:+15555550100'),'sms:+15555550100');
 assert.equal(contactBadgeUrl('mailto:sales@example.invalid'),'mailto:sales@example.invalid');
 for(const bad of ['http://example.com','javascript:alert(1)','data:text/html,hi','https://user:pw@example.com','tel:12','ftp://example.com','https://localhost','mailto:nobody','',null])assert.equal(contactBadgeUrl(bad),'',String(bad));
});

test('logos: only real PNG, JPEG or WebP images are accepted', () => {
 assert.equal(contactBadgeLogo(''),'');
 assert.equal(contactBadgeLogo(PNG),PNG);
 assert.equal(contactBadgeLogo(JPEG),JPEG);
 assert.throws(()=>contactBadgeLogo('data:image/svg+xml;base64,PHN2Zz48L3N2Zz4='),/PNG, JPEG or WebP/);
 assert.throws(()=>contactBadgeLogo('data:image/png;base64,'+Buffer.from('<script>x</script>').toString('base64')),/does not match/);
 assert.throws(()=>contactBadgeLogo('data:image/png;base64,'+'A'.repeat(80000)),/too large/);
});

test('only admins change badges; staff read all of them; customers only public ones', async t => {
 const {env}=fixture(t);
 assert.deepEqual([contactBadgesMeta(ADMIN).canManage,contactBadgesMeta(MANAGER).canManage,contactBadgesMeta(STAFF).canRead,contactBadgesMeta(CUSTOMER).canRead],[true,false,true,false]);
 await rejects(saveContactBadge(env,STAFF,{action:'save',platform:'WhatsApp',url:'https://wa.me/15555550100'}),403,'CONTACT_BADGE_FORBIDDEN');
 await rejects(saveContactBadge(env,MANAGER,{action:'save',platform:'WhatsApp',url:'https://wa.me/15555550100'}),403,'CONTACT_BADGE_FORBIDDEN');
 await saveContactBadge(env,ADMIN,{action:'save',platform:'WhatsApp',url:'https://wa.me/15555550100',logo:PNG});
 const saved=await saveContactBadge(env,ADMIN,{action:'save',platform:'Back office line',url:'tel:+15555550101',isPublic:false});
 assert.deepEqual(saved.badges.map(b=>[b.platform,b.kind,b.isPublic]),[['WhatsApp','web',true],['Back office line','phone',false]]);
 assert.equal((await listContactBadges(env,STAFF)).badges.length,2);
 assert.equal((await listContactBadges(env,STAFF)).canManage,false);
 assert.deepEqual((await listContactBadges(env,CUSTOMER)).badges.map(b=>b.platform),['WhatsApp']);
 const pub=await getPublicContactBadges(env);
 assert.deepEqual(pub.badges.map(b=>b.platform),['WhatsApp']);
 assert.equal(pub.badges[0].logo,PNG);
 assert.equal(pub.storageReady,true);
});

test('save validates input, refuses duplicates and stale edits, and records who changed it', async t => {
 const {env,ops}=fixture(t);
 await rejects(saveContactBadge(env,ADMIN,{action:'save',platform:'X',url:'https://example.com'}),400);
 await rejects(saveContactBadge(env,ADMIN,{action:'save',platform:'Site',url:'http://example.com'}),400);
 await rejects(saveContactBadge(env,ADMIN,{action:'save',platform:'Site',url:'https://example.com',extra:1}),400);
 await rejects(saveContactBadge(env,ADMIN,{action:'save',platform:'Site',url:'https://example.com',isPublic:'yes'}),400);
 const first=(await saveContactBadge(env,ADMIN,{action:'save',platform:'Facebook',url:'https://www.facebook.com/example'})).badges[0];
 await rejects(saveContactBadge(env,ADMIN,{action:'save',platform:'facebook',url:'https://www.facebook.com/other'}),409,'CONTACT_BADGE_DUPLICATE');
 const edited=(await saveContactBadge(env,ADMIN,{action:'save',id:first.id,revision:first.revision,platform:'Facebook page',url:'https://www.facebook.com/example',logo:JPEG,isPublic:false})).badges[0];
 assert.deepEqual([edited.platform,edited.revision,edited.isPublic,edited.logo],['Facebook page',2,false,JPEG]);
 await rejects(saveContactBadge(env,ADMIN,{action:'save',id:first.id,revision:1,platform:'Facebook',url:'https://www.facebook.com/example'}),409,'CONTACT_BADGE_CONFLICT');
 await rejects(saveContactBadge(env,ADMIN,{action:'delete',id:'missing'}),404,'CONTACT_BADGE_NOT_FOUND');
 const events=ops.prepare("SELECT action,outcome,actor_id FROM events WHERE action LIKE 'contact_badge%' ORDER BY rowid").all().map(e=>[e.action,e.outcome,e.actor_id]);
 assert.deepEqual(events,[['contact_badge_saved','created',ADMIN.id],['contact_badge_saved','updated',ADMIN.id]]);
});

test('badges can be reordered and removed, and the count is capped', async t => {
 const {env}=fixture(t);
 for(const name of ['Website','Phone','Email'])await saveContactBadge(env,ADMIN,{action:'save',platform:name,url:name==='Phone'?'tel:+15555550100':name==='Email'?'mailto:sales@example.invalid':'https://example.com'});
 let list=(await listContactBadges(env,ADMIN)).badges;
 list=(await saveContactBadge(env,ADMIN,{action:'move',id:list[2].id,direction:'up'})).badges;
 assert.deepEqual(list.map(b=>b.platform),['Website','Email','Phone']);
 list=(await saveContactBadge(env,ADMIN,{action:'move',id:list[0].id,direction:'up'})).badges;
 assert.deepEqual(list.map(b=>b.platform),['Website','Email','Phone']);
 list=(await saveContactBadge(env,ADMIN,{action:'delete',id:list[1].id})).badges;
 assert.deepEqual(list.map(b=>b.platform),['Website','Phone']);
 for(let i=0;i<10;i++)await saveContactBadge(env,ADMIN,{action:'save',platform:'Store '+i,url:'https://example.com/'+i});
 await rejects(saveContactBadge(env,ADMIN,{action:'save',platform:'One too many',url:'https://example.com/x'}),409,'CONTACT_BADGE_LIMIT');
});

test('missing storage: admin actions report it; the public page just shows no badges', async t => {
 const {env}=fixture(t,{schema:false});
 await rejects(listContactBadges(env,STAFF),503,'CONTACT_BADGE_STORAGE_UNAVAILABLE');
 assert.deepEqual(await getPublicContactBadges(env),{storageReady:false,badges:[]});
 assert.match(renderPublicContactPage({storageReady:false,badges:[]},'','n'),/temporarily unavailable/);
});

test('public pages escape names, drop unsafe links and only show image logos', () => {
 const html=contactBadgesHtml([{platform:'<b>Shop</b>',url:'https://example.com/a?b=1&c=2',kind:'web',logo:PNG},{platform:'Evil',url:'javascript:alert(1)',kind:'web'},{platform:'Call',url:'tel:+15555550100',kind:'phone',logo:'data:image/svg+xml;base64,AAAA'}]);
 assert.ok(html.includes('&lt;b&gt;Shop&lt;/b&gt;'));
 assert.ok(!html.includes('javascript:'));
 assert.ok(!html.includes('svg+xml'));
 assert.ok(html.includes('href="tel:+15555550100"')&&html.includes('Call us'));
 assert.ok(html.includes('rel="noopener noreferrer" target="_blank"'));
 const page=renderPublicContactPage({badges:[{platform:'WhatsApp',url:'https://wa.me/15555550100',kind:'web'}]},'','nonce-1');
 assert.match(page,/Get in touch\./);
 assert.ok(!/<script/i.test(page));
 const reviews=renderPublicReviewPage({links:[]},'','nonce-1',{badges:[{platform:'Email',url:'mailto:sales@example.invalid',kind:'email'}]});
 assert.match(reviews,/Reach the AUAPW team/);
 assert.doesNotMatch(renderPublicReviewPage({links:[]},'','nonce-1'),/Reach the AUAPW team/);
});
