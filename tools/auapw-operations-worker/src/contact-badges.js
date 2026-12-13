// Contact badges: the company's own contact channels, each a platform name, a link and a logo.
// Admins add, edit, reorder and remove them. Every signed-in teammate can read them and copy a
// link to send to a customer. Badges marked public are also shown on the public /contact and
// /reviews pages. Only the company's own public links are stored: never customer details.
//
// Links may be https:// web addresses, or tel:, sms: and mailto: for the company's phone and
// email. Logos are small PNG, JPEG or WebP images (checked by their file signature, never SVG),
// kept as data URLs so the public pages need no outside image host.
import { rank, eventStatement } from './data.js';

export const CONTACT_BADGE_LIMITS=Object.freeze({badges:12,platform:40,url:500,logoChars:70000});
const STORAGE='Contact badge storage is unavailable. Apply contact-badges-schema.sql to the operations database.';
const FIELDS=['action','id','platform','url','logo','isPublic','revision','direction','requestId'];

function issue(message,status=400,code='CONTACT_BADGE_INVALID_REQUEST'){const e=new Error(message);e.status=status;e.code=code;e.contactBadges=true;throw e;}
function storage(){issue(STORAGE,503,'CONTACT_BADGE_STORAGE_UNAVAILABLE');}
async function rows(db,sql,params=[]){if(typeof db?.prepare!=='function')storage();try{return (await db.prepare(sql).bind(...params).all()).results||[];}catch{storage();}}
async function soft(db,sql,params=[]){if(typeof db?.prepare!=='function')return null;try{return (await db.prepare(sql).bind(...params).all()).results||[];}catch{return null;}}
async function batch(db,statements){try{return await db.batch(statements);}catch{storage();}}
const iso=()=>new Date().toISOString();
const clean=value=>String(value??'').replace(/[\u0000-\u001f\u007f]/g,' ').replace(/\s+/g,' ').trim();

function signedIn(user){if(!user||typeof user.id!=='string'||!user.id)issue('Sign in to see the contact badges.',401,'CONTACT_BADGE_UNAUTHORIZED');}
function admin(user){signedIn(user);if(rank(user)<4)issue('Only admins can change the contact badges.',403,'CONTACT_BADGE_FORBIDDEN');}

/** Accepts https:// (no user name or password in it), tel:, sms: and mailto:. Returns the cleaned link or ''. */
export function contactBadgeUrl(value){
 const text=clean(value);if(!text||text.length>CONTACT_BADGE_LIMITS.url)return '';
 const phone=/^(tel|sms):(\+?[0-9][0-9 ().-]{5,24})$/i.exec(text);
 if(phone){const digits=phone[2].replace(/\D/g,'');return digits.length>=7&&digits.length<=15?`${phone[1].toLowerCase()}:${phone[2].replace(/[^0-9+]/g,'')}`:'';}
 const mail=/^mailto:([A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,190}\.[A-Za-z]{2,24})$/i.exec(text);
 if(mail)return 'mailto:'+mail[1];
 try{const url=new URL(text);if(url.protocol!=='https:'||url.username||url.password||!url.hostname.includes('.'))return '';return url.href;}catch{return '';}
}

/** Small PNG, JPEG or WebP data URL, checked by the decoded file signature. Returns '' when there is no logo. */
export function contactBadgeLogo(value){
 if(value===undefined||value===null||value==='')return '';
 if(typeof value!=='string'||value.length>CONTACT_BADGE_LIMITS.logoChars)issue('The logo is too large. Use a small PNG, JPEG or WebP image.');
 const m=/^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(value);
 if(!m)issue('Use a PNG, JPEG or WebP image for the logo.');
 let head;try{head=atob(m[2].slice(0,24));}catch{issue('The logo image could not be read.');}
 const bytes=[...head].map(c=>c.charCodeAt(0));
 const ok=m[1]==='png'?bytes.slice(0,4).join()==='137,80,78,71':m[1]==='jpeg'?bytes[0]===255&&bytes[1]===216&&bytes[2]===255:head.slice(0,4)==='RIFF'&&head.slice(8,12)==='WEBP';
 if(!ok)issue('The logo file does not match its image type.');
 return value;
}

function kindOf(url){return url.startsWith('tel:')?'phone':url.startsWith('sms:')?'text':url.startsWith('mailto:')?'email':'web';}
function shape(row,withLogo=true){return {id:row.id,platform:row.platform,url:row.url,kind:kindOf(row.url),logo:withLogo?row.logo||'':undefined,isPublic:row.is_public===1,sort:row.sort,revision:row.revision,updatedAt:row.updated_at,updatedBy:row.updated_name||''};}

export function contactBadgesMeta(user){const canRead=!!user?.id&&rank(user)>=1;return {canRead,canManage:canRead&&rank(user)>=4,publicPath:'/contact',limits:CONTACT_BADGE_LIMITS};}

export async function listContactBadges(env,user){
 signedIn(user);const staff=rank(user)>=1;
 const list=await rows(env.OPS,`SELECT * FROM ops_contact_badges${staff?'':' WHERE is_public=1'} ORDER BY sort,created_at`);
 return {badges:list.map(row=>shape(row)),canManage:rank(user)>=4,publicPath:'/contact',limits:CONTACT_BADGE_LIMITS};
}

/** Public badges for the public pages. Never throws: a storage problem shows no badges. */
export async function getPublicContactBadges(env){
 const list=await soft(env.OPS,'SELECT id,platform,url,logo,is_public,sort,revision,updated_at,updated_name FROM ops_contact_badges WHERE is_public=1 ORDER BY sort,created_at');
 return {storageReady:list!==null,badges:(list||[]).filter(row=>contactBadgeUrl(row.url)).map(row=>{const b=shape(row);return {platform:b.platform,url:b.url,kind:b.kind,logo:b.logo};})};
}

export async function saveContactBadge(env,user,input){
 admin(user);
 if(!input||typeof input!=='object'||Array.isArray(input))issue('Send the badge details.');
 if(Object.keys(input).some(key=>!FIELDS.includes(key)))issue('This request contains unsupported fields.');
 const action=input.action;
 if(!['save','delete','move'].includes(action))issue('Choose save, delete or move.');
 const list=await rows(env.OPS,'SELECT id,platform,sort,revision FROM ops_contact_badges ORDER BY sort,created_at');
 const find=()=>{if(typeof input.id!=='string'||!input.id)issue('Choose a badge.');const row=list.find(item=>item.id===input.id);if(!row)issue('That badge no longer exists. Reload the page.',404,'CONTACT_BADGE_NOT_FOUND');return row;};
 const now=iso(),who=String(user.name||'').slice(0,200);

 if(action==='delete'){
  const row=find();
  await batch(env.OPS,[env.OPS.prepare('DELETE FROM ops_contact_badges WHERE id=?').bind(row.id),eventStatement(env,user,'contact_badge_removed','settings',row.id,'removed',`Contact badge removed: ${row.platform}.`).statement]);
  return listContactBadges(env,user);
 }
 if(action==='move'){
  const row=find(),at=list.indexOf(row),to=input.direction==='up'?at-1:input.direction==='down'?at+1:-2;
  if(to===-2)issue('Choose up or down.');
  if(to<0||to>=list.length)return listContactBadges(env,user);
  const order=[...list];[order[at],order[to]]=[order[to],order[at]];
  await batch(env.OPS,order.map((item,index)=>env.OPS.prepare('UPDATE ops_contact_badges SET sort=? WHERE id=?').bind(index,item.id)));
  return listContactBadges(env,user);
 }

 const platform=clean(input.platform);
 if(platform.length<2||platform.length>CONTACT_BADGE_LIMITS.platform)issue(`Enter the platform name (2–${CONTACT_BADGE_LIMITS.platform} characters).`);
 const url=contactBadgeUrl(input.url);
 if(!url)issue('Enter a full link that starts with https://, or tel:, sms: or mailto: for a phone number or email address.');
 const logo=contactBadgeLogo(input.logo);
 if(input.isPublic!==undefined&&typeof input.isPublic!=='boolean')issue('Choose whether the badge is public.');
 const isPublic=input.isPublic===false?0:1;
 const sameName=list.find(item=>item.platform.toLowerCase()===platform.toLowerCase()&&item.id!==input.id);
 if(sameName)issue(`There is already a ${sameName.platform} badge. Edit that one instead.`,409,'CONTACT_BADGE_DUPLICATE');

 if(input.id){
  const row=find();
  if(!Number.isInteger(input.revision)||input.revision!==row.revision)issue('Someone else changed this badge. Reload to see their version before saving.',409,'CONTACT_BADGE_CONFLICT');
  await batch(env.OPS,[env.OPS.prepare('UPDATE ops_contact_badges SET platform=?,url=?,logo=?,is_public=?,revision=revision+1,updated_by=?,updated_name=?,updated_at=? WHERE id=? AND revision=?').bind(platform,url,logo,isPublic,user.id,who,now,row.id,row.revision),eventStatement(env,user,'contact_badge_saved','settings',row.id,'updated',`Contact badge updated: ${platform}.`).statement]);
  return listContactBadges(env,user);
 }
 if(list.length>=CONTACT_BADGE_LIMITS.badges)issue(`You can have up to ${CONTACT_BADGE_LIMITS.badges} contact badges. Remove one first.`,409,'CONTACT_BADGE_LIMIT');
 const id=crypto.randomUUID(),sort=list.length?Math.min(1000,Math.max(...list.map(item=>item.sort))+1):0;
 await batch(env.OPS,[env.OPS.prepare('INSERT INTO ops_contact_badges(id,platform,url,logo,is_public,sort,revision,created_by,created_name,created_at,updated_by,updated_name,updated_at) VALUES(?,?,?,?,?,?,1,?,?,?,?,?,?)').bind(id,platform,url,logo,isPublic,sort,user.id,who,now,user.id,who,now),eventStatement(env,user,'contact_badge_saved','settings',id,'created',`Contact badge added: ${platform}.`).statement]);
 return listContactBadges(env,user);
}
