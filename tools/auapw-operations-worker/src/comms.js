// Gmail and JustCall for the people who talk to customers.
//
// Gmail: each teammate connects their own Gmail account (Google sign-in with PKCE). The worker
// keeps only the Google refresh token, encrypted with AES-GCM under a key derived from a worker
// secret, plus the Gmail address. A teammate sees only their own mailbox, and only the messages
// to or from the customer they open. Mail is sent from their own Gmail address.
//
// JustCall: the company API key (secrets JUSTCALL_API_KEY and JUSTCALL_API_SECRET) lists the calls
// and texts with one customer number and sends a text from the teammate's own JustCall line.
// JustCall's API cannot place an ordinary phone call, so calls open the JustCall dialer.
//
// Never stored here: message bodies, call recordings, card numbers. Text that looks like a card
// number is refused before it is sent.
import { rank, eventStatement } from './data.js';
import { containsCardNumber } from './pipeline.js';
import { dialerAllowed, phoneOnOwnRecords } from './access-plan.js';

export const GMAIL_SCOPES=Object.freeze(['https://www.googleapis.com/auth/gmail.send','https://www.googleapis.com/auth/gmail.readonly']);
export const GMAIL_STATE_COOKIE='__Host-auapw_gmail_oauth';
export const GMAIL_CALLBACK_PATH='/oauth/gmail/callback';
const GOOGLE_AUTH='https://accounts.google.com/o/oauth2/v2/auth',GOOGLE_TOKEN='https://oauth2.googleapis.com/token',GOOGLE_REVOKE='https://oauth2.googleapis.com/revoke';
const GMAIL_API='https://gmail.googleapis.com/gmail/v1/users/me';
export const JUSTCALL_API='https://api.justcall.io/v2.1';
export const JUSTCALL_DIALER='https://app.justcall.io/dialer';
export const COMMS_LIMITS=Object.freeze({gmailPerDay:200,smsPerDay:200,subject:200,body:10000,sms:1600,thread:25,calls:50,texts:50,bubble:4000,attachments:3,attachmentBytes:4*1024*1024,downloadBytes:20*1024*1024});
/** File types teammates may attach. Anything else (programs, scripts, archives) is refused. */
export const ATTACHMENT_TYPES=Object.freeze({pdf:'application/pdf',jpg:'image/jpeg',jpeg:'image/jpeg',png:'image/png',gif:'image/gif',webp:'image/webp',heic:'image/heic',txt:'text/plain',csv:'text/csv',doc:'application/msword',docx:'application/vnd.openxmlformats-officedocument.wordprocessingml.document',xls:'application/vnd.ms-excel',xlsx:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'});
const STORAGE='Gmail and JustCall storage is unavailable. Apply comms-schema.sql to the operations database.';
const EMAIL=/^[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,190}\.[A-Za-z]{2,24}$/;

function issue(message,status=400,code='COMMS_INVALID_REQUEST'){const e=new Error(message);e.status=status;e.code=code;e.comms=true;throw e;}
function storage(){issue(STORAGE,503,'COMMS_STORAGE_UNAVAILABLE');}
async function rows(db,sql,params=[]){if(typeof db?.prepare!=='function')storage();try{return (await db.prepare(sql).bind(...params).all()).results||[];}catch{storage();}}
async function first(db,sql,params=[]){return (await rows(db,sql,params))[0]||null;}
async function exec(db,sql,params=[]){if(typeof db?.prepare!=='function')storage();try{return await db.prepare(sql).bind(...params).run();}catch{storage();}}
async function batch(db,statements){try{return await db.batch(statements);}catch{storage();}}
const iso=(ms=Date.now())=>new Date(ms).toISOString();
const clean=(value,max)=>String(value??'').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g,'').trim().slice(0,max);
const oneLine=(value,max)=>clean(value,max).replace(/[\r\n]+/g,' ');
function actor(user){if(!user||typeof user.id!=='string'||!user.id)issue('Sign in to use Gmail and JustCall.',401,'COMMS_UNAUTHORIZED');if(rank(user)<1)issue('Your account cannot use Gmail and JustCall here.',403,'COMMS_FORBIDDEN');}
function fields(input,allowed){if(!input||typeof input!=='object'||Array.isArray(input))issue('Send the message details.');if(Object.keys(input).some(key=>!allowed.includes(key)))issue('This request contains unsupported fields.');}
function requestId(value){if(typeof value!=='string'||!/^[A-Za-z0-9-]{8,80}$/.test(value))issue('Refresh the page and try again.');return value;}
export function validEmail(value){return typeof value==='string'&&value.length<=254&&EMAIL.test(value);}

/** E.164 phone number: +, country code and number. Ten US digits get +1 in front. Returns '' when it is not a phone number. */
export function normalizePhone(value){
 const raw=String(value??'').trim();if(!raw||raw.length>30||/[^0-9+().\s-]/.test(raw))return '';
 const digits=raw.replace(/\D/g,'');
 if(raw.startsWith('+'))return /^[1-9]\d{7,14}$/.test(digits)?'+'+digits:'';
 if(/^\d{10}$/.test(digits))return '+1'+digits;
 if(/^1\d{10}$/.test(digits))return '+'+digits;
 return '';
}

export function gmailConfigured(env){return typeof env?.GOOGLE_CLIENT_ID==='string'&&env.GOOGLE_CLIENT_ID.length>10&&typeof env?.GOOGLE_CLIENT_SECRET==='string'&&env.GOOGLE_CLIENT_SECRET.length>10;}
export function justcallConfigured(env){return typeof env?.JUSTCALL_API_KEY==='string'&&env.JUSTCALL_API_KEY.length>4&&typeof env?.JUSTCALL_API_SECRET==='string'&&env.JUSTCALL_API_SECRET.length>4;}
export function commsMeta(user){return {canRead:!!user?.id&&rank(user)>=1,canMonitor:!!user?.id&&rank(user)>=3,canManageDialer:!!user?.id&&user.role==='admin'};}

/* ---------- small crypto helpers (Web Crypto, available in Workers) ---------- */
const enc=new TextEncoder(),dec=new TextDecoder();
export function b64url(bytes){let s='';const a=bytes instanceof Uint8Array?bytes:new Uint8Array(bytes);for(let i=0;i<a.length;i+=0x8000)s+=String.fromCharCode(...a.subarray(i,i+0x8000));return btoa(s).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');}
function fromB64url(text){let s=String(text).replace(/-/g,'+').replace(/_/g,'/');while(s.length%4)s+='=';return Uint8Array.from(atob(s),c=>c.charCodeAt(0));}
const random=n=>b64url(crypto.getRandomValues(new Uint8Array(n)));
async function sha256(text){return new Uint8Array(await crypto.subtle.digest('SHA-256',enc.encode(text)));}
async function hash(text){return b64url(await sha256(text));}
async function tokenKey(env){
 const secret=typeof env.GMAIL_TOKEN_KEY==='string'&&env.GMAIL_TOKEN_KEY.length>=32?env.GMAIL_TOKEN_KEY:env.GOOGLE_CLIENT_SECRET;
 const base=await crypto.subtle.importKey('raw',enc.encode(secret),'HKDF',false,['deriveKey']);
 return crypto.subtle.deriveKey({name:'HKDF',hash:'SHA-256',salt:enc.encode('auapw-gmail-refresh-token-v1'),info:enc.encode('ops_gmail_accounts')},base,{name:'AES-GCM',length:256},false,['encrypt','decrypt']);
}
async function seal(env,text){const iv=crypto.getRandomValues(new Uint8Array(12));const cipher=await crypto.subtle.encrypt({name:'AES-GCM',iv},await tokenKey(env),enc.encode(text));return {cipher:b64url(cipher),iv:b64url(iv)};}
async function unseal(env,cipher,iv){return dec.decode(await crypto.subtle.decrypt({name:'AES-GCM',iv:fromB64url(iv)},await tokenKey(env),fromB64url(cipher)));}

async function send(url,init={}){
 try{return await fetch(url,{...init,signal:AbortSignal.timeout?AbortSignal.timeout(12000):undefined});}
 catch{return null;}
}
async function readJson(response){try{return await response.json();}catch{return null;}}

/* ---------- status ---------- */
async function savedLine(env,user){
 try{const row=await env.OPS.prepare('SELECT preferences_json FROM ops_communication_preferences WHERE user_id=?').bind(user.id).first();const line=JSON.parse(row?.preferences_json||'{}').justcallLine;return normalizePhone(line);}catch{return '';}
}
export async function commsStatus(env,user,origin){
 actor(user);
 const row=await first(env.OPS,'SELECT email,connected_at,last_used_at,last_error FROM ops_gmail_accounts WHERE user_id=?',[user.id]);
 const today=iso(Date.now()-86400e3);
 const sent=await rows(env.OPS,'SELECT channel,COUNT(*) AS n FROM ops_comms_log WHERE user_id=? AND created_at>? GROUP BY channel',[user.id,today]);
 const count=channel=>Number(sent.find(r=>r.channel===channel)?.n||0);
 const line=await savedLine(env,user),companyLine=normalizePhone(env.JUSTCALL_FROM_NUMBER),dialerOn=await dialerAllowed(env,user);
 return {
  gmail:{configured:gmailConfigured(env),connected:!!row,email:row?.email||'',connectedAt:row?.connected_at||'',lastUsedAt:row?.last_used_at||'',problem:row?.last_error||'',redirectUri:String(origin||'')+GMAIL_CALLBACK_PATH,sentToday:count('gmail')},
  justcall:{configured:justcallConfigured(env),line,companyLineSet:!!companyLine,dialerAllowed:dialerOn,canText:dialerOn&&justcallConfigured(env)&&!!(line||companyLine),dialer:dialerOn?JUSTCALL_DIALER:'',textsToday:count('sms')},
  limits:COMMS_LIMITS
 };
}

/* ---------- Gmail: connect and disconnect ---------- */
/** Starts Google sign-in. Returns the Google URL and a nonce the worker puts in a short-lived cookie. */
export async function gmailConnectStart(env,user,origin){
 actor(user);
 if(!gmailConfigured(env))issue('Gmail is not set up for the CRM yet. An admin needs to add the Google sign-in keys first.',503,'COMMS_GMAIL_NOT_CONFIGURED');
 const state=random(32),nonce=random(32),verifier=random(48),now=Date.now();
 await batch(env.OPS,[
  env.OPS.prepare('DELETE FROM ops_gmail_oauth_states WHERE expires_at<? OR user_id=?').bind(iso(now),user.id),
  env.OPS.prepare('INSERT INTO ops_gmail_oauth_states(state_hash,nonce_hash,verifier,user_id,user_name,user_role,created_at,expires_at) VALUES(?,?,?,?,?,?,?,?)').bind(await hash(state),await hash(nonce),verifier,user.id,String(user.name||'').slice(0,200),String(user.role||'').slice(0,40),iso(now),iso(now+600e3))
 ]);
 const url=new URL(GOOGLE_AUTH);
 for(const [k,v] of Object.entries({client_id:env.GOOGLE_CLIENT_ID,redirect_uri:String(origin)+GMAIL_CALLBACK_PATH,response_type:'code',scope:GMAIL_SCOPES.join(' '),access_type:'offline',prompt:'consent',include_granted_scopes:'true',state,code_challenge:b64url(await sha256(verifier)),code_challenge_method:'S256'}))url.searchParams.set(k,v);
 if(validEmail(user.email))url.searchParams.set('login_hint',user.email);
 return {url:url.href,nonce};
}

/** Finishes Google sign-in. Never throws: returns {ok, reason} for the redirect back to the CRM. */
export async function gmailConnectFinish(env,{origin,code,state,error,nonce}){
 if(!gmailConfigured(env))return {ok:false,reason:'not_configured'};
 if(error)return {ok:false,reason:error==='access_denied'?'declined':'google_error'};
 if(typeof state!=='string'||state.length<20||state.length>200||typeof code!=='string'||!code||code.length>2000)return {ok:false,reason:'invalid'};
 let row;
 try{
  row=await env.OPS.prepare('SELECT * FROM ops_gmail_oauth_states WHERE state_hash=?').bind(await hash(state)).first();
  if(row)await env.OPS.prepare('DELETE FROM ops_gmail_oauth_states WHERE state_hash=?').bind(row.state_hash).run();
 }catch{return {ok:false,reason:'storage'};}
 if(!row||row.expires_at<iso())return {ok:false,reason:'expired'};
 if(typeof nonce!=='string'||!nonce||(await hash(nonce))!==row.nonce_hash)return {ok:false,reason:'browser'};
 const response=await send(GOOGLE_TOKEN,{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({code,client_id:env.GOOGLE_CLIENT_ID,client_secret:env.GOOGLE_CLIENT_SECRET,redirect_uri:String(origin)+GMAIL_CALLBACK_PATH,grant_type:'authorization_code',code_verifier:row.verifier})});
 const token=response?.ok?await readJson(response):null;
 if(!token?.access_token)return {ok:false,reason:'google_error'};
 const granted=String(token.scope||'').split(/\s+/);
 if(!GMAIL_SCOPES.every(scope=>granted.includes(scope))){await send(GOOGLE_REVOKE,{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({token:token.refresh_token||token.access_token})});return {ok:false,reason:'scopes'};}
 if(!token.refresh_token)return {ok:false,reason:'no_refresh'};
 const profile=await send(GMAIL_API+'/profile',{headers:{authorization:'Bearer '+token.access_token}});
 const email=String((profile?.ok?await readJson(profile):null)?.emailAddress||'').toLowerCase();
 if(!validEmail(email))return {ok:false,reason:'google_error'};
 try{
  const sealed=await seal(env,token.refresh_token),now=iso(),who={id:row.user_id,name:row.user_name,role:row.user_role};
  await env.OPS.batch([
   env.OPS.prepare('INSERT INTO ops_gmail_accounts(user_id,email,token_cipher,token_iv,scopes,connected_at,last_used_at,last_error) VALUES(?,?,?,?,?,?,NULL,\'\') ON CONFLICT(user_id) DO UPDATE SET email=excluded.email,token_cipher=excluded.token_cipher,token_iv=excluded.token_iv,scopes=excluded.scopes,connected_at=excluded.connected_at,last_used_at=NULL,last_error=\'\'').bind(row.user_id,email,sealed.cipher,sealed.iv,granted.filter(s=>GMAIL_SCOPES.includes(s)).join(' '),now),
   eventStatement(env,who,'gmail_connected','comms','',email.slice(0,80),'Gmail account connected.').statement
  ]);
 }catch{return {ok:false,reason:'storage'};}
 return {ok:true,email};
}

export async function gmailDisconnect(env,user){
 actor(user);
 const row=await first(env.OPS,'SELECT * FROM ops_gmail_accounts WHERE user_id=?',[user.id]);
 if(!row)return {ok:true,disconnected:false};
 if(gmailConfigured(env)){try{const refresh=await unseal(env,row.token_cipher,row.token_iv);await send(GOOGLE_REVOKE,{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({token:refresh})});}catch{}}
 await batch(env.OPS,[env.OPS.prepare('DELETE FROM ops_gmail_accounts WHERE user_id=?').bind(user.id),eventStatement(env,user,'gmail_disconnected','comms','',row.email.slice(0,80),'Gmail account disconnected.').statement]);
 return {ok:true,disconnected:true};
}

async function gmailAccess(env,user){
 if(!gmailConfigured(env))issue('Gmail is not set up for the CRM yet. An admin needs to add the Google sign-in keys first.',503,'COMMS_GMAIL_NOT_CONFIGURED');
 const row=await first(env.OPS,'SELECT email,token_cipher,token_iv FROM ops_gmail_accounts WHERE user_id=?',[user.id]);
 if(!row)issue('Connect your Gmail account first.',409,'COMMS_GMAIL_NOT_CONNECTED');
 const broken=async message=>{await exec(env.OPS,'UPDATE ops_gmail_accounts SET last_error=? WHERE user_id=?',[message,user.id]);issue(message,409,'COMMS_GMAIL_RECONNECT');};
 let refresh;try{refresh=await unseal(env,row.token_cipher,row.token_iv);}catch{await broken('Reconnect Gmail: the saved sign-in can no longer be read.');}
 const response=await send(GOOGLE_TOKEN,{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({client_id:env.GOOGLE_CLIENT_ID,client_secret:env.GOOGLE_CLIENT_SECRET,refresh_token:refresh,grant_type:'refresh_token'})});
 if(!response)issue('Google could not be reached. Try again in a moment.',502,'COMMS_GMAIL_UNREACHABLE');
 const data=await readJson(response);
 if(!response.ok||!data?.access_token){if(data?.error==='invalid_grant')await broken('Reconnect Gmail: Google no longer accepts the saved sign-in (it was revoked, expired or the password changed).');issue('Google did not accept the request. Try again in a moment.',502,'COMMS_GMAIL_ERROR');}
 await exec(env.OPS,'UPDATE ops_gmail_accounts SET last_used_at=?,last_error=\'\' WHERE user_id=?',[iso(),user.id]);
 return {token:data.access_token,email:row.email};
}
async function gmail(token,path,init={}){
 const response=await send(GMAIL_API+path,{...init,headers:{authorization:'Bearer '+token,accept:'application/json',...(init.headers||{})}});
 if(!response)issue('Gmail could not be reached. Try again in a moment.',502,'COMMS_GMAIL_UNREACHABLE');
 const data=await readJson(response);
 if(response.status===404)issue('That email is no longer in your Gmail.',404,'COMMS_GMAIL_NOT_FOUND');
 if(!response.ok)issue(response.status===429?'Gmail is busy. Wait a minute and try again.':'Gmail did not accept the request.',response.status===429?429:502,'COMMS_GMAIL_ERROR');
 return data||{};
}

/* ---------- Gmail: read ---------- */
const ENTITIES={'&amp;':'&','&lt;':'<','&gt;':'>','&quot;':'"','&#39;':"'",'&nbsp;':' '};
const unentity=text=>String(text||'').replace(/&(amp|lt|gt|quot|#39|nbsp);/g,m=>ENTITIES[m]).replace(/&#(\d{1,6});/g,(m,n)=>{const c=Number(n);return c>31&&c<1114112?String.fromCodePoint(c):'';});
function header(payload,name){return String((payload?.headers||[]).find(h=>String(h.name).toLowerCase()===name.toLowerCase())?.value||'').slice(0,500);}
function addresses(value){return (String(value).match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,24}/g)||[]).map(a=>a.toLowerCase());}
function decodePart(data){try{return dec.decode(fromB64url(data));}catch{return '';}}
export function htmlToText(html){
 return unentity(String(html).replace(/<(script|style|head)[\s\S]*?<\/\1>/gi,' ').replace(/<br\s*\/?>/gi,'\n').replace(/<\/(p|div|tr|li|h[1-6]|blockquote)>/gi,'\n').replace(/<[^>]+>/g,' ')).replace(/[ \t]+/g,' ').replace(/ *\n */g,'\n').replace(/\n{3,}/g,'\n\n').trim();
}
/** The readable text of a Gmail message: its text/plain part, else its HTML turned into text. */
export function messageText(payload){
 const plain=[],html=[];
 const walk=(part,depth)=>{if(!part||depth>8)return;const type=String(part.mimeType||'').toLowerCase();if(part.body?.data&&!part.filename){if(type==='text/plain')plain.push(decodePart(part.body.data));else if(type==='text/html')html.push(decodePart(part.body.data));}for(const child of part.parts||[])walk(child,depth+1);};
 walk(payload,0);
 const text=plain.length?plain.join('\n\n'):html.length?htmlToText(html.join('\n')):'';
 return text.replace(/\r\n/g,'\n').slice(0,20000);
}
/** Drops the quoted earlier conversation ("On Mon ... wrote:" and "> " lines) so a chat bubble shows only the new text. */
export function stripQuoted(text){
 const lines=String(text||'').replace(/\r\n/g,'\n').split('\n');let end=lines.length;
 for(let i=0;i<lines.length;i++){
  const line=lines[i].trim(),joined=(line+' '+String(lines[i+1]||'').trim()).trim();
  if(/^-{2,}\s*(original message|forwarded message)/i.test(line)||/^_{5,}$/.test(line)||/^from:\s.+/i.test(line)&&/^(sent|date):/i.test(String(lines[i+1]||'').trim())){end=i;break;}
  if(/^on\s.{4,200}wrote:$/i.test(line)||/^on\s.{4,300}wrote:$/i.test(joined)&&/^on\s/i.test(line)){end=i;break;}
  if(/^>/.test(line)&&lines.slice(i).every(l=>!l.trim()||/^>/.test(l.trim()))){end=i;break;}
 }
 return lines.slice(0,end).join('\n').replace(/\n{3,}/g,'\n\n').trim();
}
/** Files attached to a Gmail message: name, type, size and Gmail's attachment id. */
export function messageAttachments(payload){
 const out=[];
 const walk=(part,depth)=>{if(!part||depth>8||out.length>=20)return;if(part.filename&&part.body?.attachmentId&&/^[A-Za-z0-9_-]{10,2000}$/.test(part.body.attachmentId))out.push({id:part.body.attachmentId,name:fileName(part.filename)||'attachment',type:oneLine(part.mimeType,100).toLowerCase(),size:Number(part.body.size)||0});for(const child of part.parts||[])walk(child,depth+1);};
 walk(payload,0);return out;
}
function fileName(name){return oneLine(name,160).replace(/[\\/:*?"<>|\u0000-\u001f]/g,'_').replace(/^\.+/,'').slice(0,120);}
function summary(message,me){
 const payload=message.payload||{},from=header(payload,'From'),to=header(payload,'To');
 return {id:String(message.id||''),threadId:String(message.threadId||''),subject:header(payload,'Subject')||'(no subject)',from,to,messageId:header(payload,'Message-ID'),at:message.internalDate?iso(Number(message.internalDate)):'',snippet:unentity(message.snippet||'').slice(0,300),direction:addresses(from).includes(me)?'sent':'received',unread:Array.isArray(message.labelIds)&&message.labelIds.includes('UNREAD')};
}
export async function gmailThread(env,user,params){
 actor(user);
 const contact=String(params.get('email')||'').trim().toLowerCase();
 if(!validEmail(contact))issue('Enter the customer email address.');
 const {token,email:me}=await gmailAccess(env,user);
 const q=`from:${contact} OR to:${contact} OR cc:${contact}`;
 const list=await gmail(token,'/messages?'+new URLSearchParams({q,maxResults:String(COMMS_LIMITS.thread)}));
 const ids=(list.messages||[]).map(m=>m.id).filter(id=>/^[A-Za-z0-9]{6,40}$/.test(id)).slice(0,COMMS_LIMITS.thread);
 // Full messages so the conversation can show each email's own text, without the quoted history below it.
 const messages=(await Promise.all(ids.map(id=>gmail(token,`/messages/${id}?format=full`).catch(()=>null)))).filter(Boolean).map(m=>{
  const full=messageText(m.payload),own=stripQuoted(full)||full;
  return {...summary(m,me),text:own.slice(0,COMMS_LIMITS.bubble),trimmed:own.length>COMMS_LIMITS.bubble||own.length<full.trim().length,attachments:messageAttachments(m.payload)};
 });
 messages.sort((a,b)=>String(b.at).localeCompare(String(a.at)));
 const fromCustomer=messages.find(m=>m.direction==='received');
 const name=(String(fromCustomer?.from||'').match(/^\s*"?([^"<]*?)"?\s*</)?.[1]||'').trim().slice(0,120);
 return {contact,mailbox:me,name,counts:{received:messages.filter(m=>m.direction==='received').length,sent:messages.filter(m=>m.direction==='sent').length},messages};
}
export async function gmailMessage(env,user,id){
 actor(user);
 if(typeof id!=='string'||!/^[A-Za-z0-9]{6,40}$/.test(id))issue('Choose an email.');
 const {token,email:me}=await gmailAccess(env,user);
 const message=await gmail(token,`/messages/${id}?format=full`);
 return {...summary(message,me),text:messageText(message.payload),attachments:messageAttachments(message.payload)};
}
/** Downloads one attachment from the teammate's own Gmail. Returns the bytes with a safe file name. */
export async function gmailAttachment(env,user,params){
 actor(user);
 const message=String(params.get('message')||''),attachment=String(params.get('id')||'');
 if(!/^[A-Za-z0-9]{6,40}$/.test(message)||!/^[A-Za-z0-9_-]{10,2000}$/.test(attachment))issue('Choose an attachment.');
 const {token}=await gmailAccess(env,user);
 const full=await gmail(token,`/messages/${message}?format=full`);
 const meta=messageAttachments(full.payload).find(a=>a.id===attachment);
 if(!meta)issue('That attachment is no longer in your Gmail.',404,'COMMS_GMAIL_NOT_FOUND');
 if(meta.size>COMMS_LIMITS.downloadBytes)issue('That attachment is too large to open here. Open it in Gmail.',413,'COMMS_ATTACHMENT_TOO_LARGE');
 const data=await gmail(token,`/messages/${message}/attachments/${attachment}`);
 let bytes;try{bytes=fromB64url(data.data||'');}catch{issue('That attachment could not be read.',502,'COMMS_GMAIL_ERROR');}
 const ext=(meta.name.match(/\.([A-Za-z0-9]{1,5})$/)?.[1]||'').toLowerCase();
 return {bytes,name:meta.name,type:ATTACHMENT_TYPES[ext]&&ATTACHMENT_TYPES[ext]===meta.type?meta.type:'application/octet-stream'};
}

/* ---------- Gmail: send ---------- */
function encodeHeader(value){return /^[\x20-\x7e]*$/.test(value)?value:`=?UTF-8?B?${btoa(String.fromCharCode(...enc.encode(value)))}?=`;}
function wrap76(text){return text.replace(/.{1,76}/g,'$&\r\n');}
function bytesToB64(bytes){let bin='';for(let i=0;i<bytes.length;i+=0x8000)bin+=String.fromCharCode(...bytes.subarray(i,i+0x8000));return btoa(bin);}
export function buildMime({from,fromName,to,subject,text,inReplyTo,attachments=[]}){
 const name=oneLine(fromName,100).replace(/["\\]/g,'');
 const head=[`From: ${name?`${encodeHeader(name)} <${from}>`:from}`,`To: ${to}`,`Subject: ${encodeHeader(oneLine(subject,COMMS_LIMITS.subject))}`,'MIME-Version: 1.0'];
 if(inReplyTo)head.push(`In-Reply-To: ${inReplyTo}`,`References: ${inReplyTo}`);
 const textPart=['Content-Type: text/plain; charset=UTF-8','Content-Transfer-Encoding: base64','',wrap76(bytesToB64(enc.encode(text.replace(/\r?\n/g,'\r\n'))))].join('\r\n');
 if(!attachments.length)return head.join('\r\n')+'\r\n'+textPart;
 const boundary='auapw-'+random(18).replace(/[^A-Za-z0-9]/g,'x');
 const parts=[textPart,...attachments.map(a=>{const n=encodeHeader(a.name).replace(/"/g,'');return [`Content-Type: ${a.type}; name="${n}"`,`Content-Disposition: attachment; filename="${n}"`,'Content-Transfer-Encoding: base64','',wrap76(bytesToB64(a.bytes))].join('\r\n');})];
 return head.join('\r\n')+`\r\nContent-Type: multipart/mixed; boundary="${boundary}"\r\n\r\n`+parts.map(p=>`--${boundary}\r\n${p}`).join('\r\n')+`\r\n--${boundary}--\r\n`;
}
/** Checks files a teammate attached: at most 3, allowed types only, 4 MB together. */
export function readAttachments(list){
 if(list===undefined)return [];
 if(!Array.isArray(list)||list.length>COMMS_LIMITS.attachments)issue(`Attach up to ${COMMS_LIMITS.attachments} files.`);
 let total=0;
 return list.map(item=>{
  if(!item||typeof item!=='object'||Object.keys(item).some(k=>!['name','data'].includes(k)))issue('An attachment could not be read.');
  const name=fileName(item.name),ext=(name.match(/\.([A-Za-z0-9]{1,5})$/)?.[1]||'').toLowerCase(),type=ATTACHMENT_TYPES[ext];
  if(!name||!type)issue(`${name||'That file'} cannot be attached. Use PDF, photos, Word, Excel, CSV or text files.`,400,'COMMS_ATTACHMENT_TYPE');
  if(typeof item.data!=='string'||!/^[A-Za-z0-9+/]*={0,2}$/.test(item.data))issue(`${name} could not be read.`);
  let bytes;try{bytes=Uint8Array.from(atob(item.data),c=>c.charCodeAt(0));}catch{issue(`${name} could not be read.`);}
  if(!bytes.length)issue(`${name} is empty.`);
  total+=bytes.length;if(total>COMMS_LIMITS.attachmentBytes)issue('Attachments must be 4 MB or less in total. Send large files as a link.',413,'COMMS_ATTACHMENT_TOO_LARGE');
  return {name,type,bytes};
 });
}
async function logged(env,id){return first(env.OPS,'SELECT * FROM ops_comms_log WHERE request_id=?',[id]);}
async function underLimit(env,user,channel,limit,label){
 const row=await first(env.OPS,'SELECT COUNT(*) AS n FROM ops_comms_log WHERE user_id=? AND channel=? AND created_at>?',[user.id,channel,iso(Date.now()-86400e3)]);
 if(Number(row?.n||0)>=limit)issue(`You reached the limit of ${limit} ${label} in 24 hours.`,429,'COMMS_DAILY_LIMIT');
}
export async function gmailSend(env,user,input){
 actor(user);fields(input,['requestId','to','subject','body','threadId','inReplyTo','attachments']);
 const id=requestId(input.requestId),to=String(input.to||'').trim().toLowerCase(),subject=oneLine(input.subject,COMMS_LIMITS.subject),body=clean(input.body,COMMS_LIMITS.body+1);
 if(!validEmail(to))issue('Enter one valid customer email address.');
 if(!subject)issue('Enter a subject.');
 if(!body)issue('Write the message.');
 if(body.length>COMMS_LIMITS.body)issue(`Keep the message under ${COMMS_LIMITS.body.toLocaleString('en-US')} characters.`);
 if(containsCardNumber([subject,body]))issue('Never send card numbers by email. Send the payment link instead.',400,'COMMS_CARD_NUMBER');
 const threadId=input.threadId===undefined||input.threadId===''?'':String(input.threadId);
 if(threadId&&!/^[A-Za-z0-9]{6,40}$/.test(threadId))issue('That conversation could not be found.');
 const inReplyTo=input.inReplyTo===undefined||input.inReplyTo===''?'':String(input.inReplyTo);
 if(inReplyTo&&!/^<[^<>\s]{3,250}>$/.test(inReplyTo))issue('That conversation could not be found.');
 const attachments=readAttachments(input.attachments);
 const prior=await logged(env,id);if(prior)return {ok:true,duplicate:true,id:prior.provider_id};
 await underLimit(env,user,'gmail',COMMS_LIMITS.gmailPerDay,'Gmail messages');
 const {token,email:me}=await gmailAccess(env,user);
 const raw=b64url(enc.encode(buildMime({from:me,fromName:user.name,to,subject,text:body,inReplyTo,attachments})));
 const sent=await gmail(token,'/messages/send',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(threadId?{raw,threadId}:{raw})});
 const providerId=String(sent.id||'').slice(0,200);
 await batch(env.OPS,[env.OPS.prepare('INSERT INTO ops_comms_log(id,request_id,channel,user_id,user_name,contact,subject,provider_id,created_at) VALUES(?,?,?,?,?,?,?,?,?)').bind(crypto.randomUUID(),id,'gmail',user.id,String(user.name||'').slice(0,200),to,subject,providerId,iso()),eventStatement(env,user,'gmail_sent','comms','',to.slice(0,80),`Email sent from Gmail: ${subject.slice(0,120)}${attachments.length?` (${attachments.length} attachment${attachments.length>1?'s':''})`:''}`).statement]);
 return {ok:true,id:providerId,threadId:String(sent.threadId||'')};
}

/* ---------- JustCall ---------- */
function jcHeaders(env){return {authorization:`${env.JUSTCALL_API_KEY}:${env.JUSTCALL_API_SECRET}`,accept:'application/json'};}
function needJustCall(env){if(!justcallConfigured(env))issue('JustCall is not set up for the CRM yet. An admin needs to add the JustCall API key and secret first.',503,'COMMS_JUSTCALL_NOT_CONFIGURED');}
async function justcall(env,path,init={}){
 const response=await send(JUSTCALL_API+path,{...init,headers:{...jcHeaders(env),...(init.headers||{})}});
 if(!response)issue('JustCall could not be reached. Try again in a moment.',502,'COMMS_JUSTCALL_UNREACHABLE');
 const data=await readJson(response);
 if(response.status===401||response.status===403)issue('JustCall refused the company API key. An admin should check the JustCall key and secret.',502,'COMMS_JUSTCALL_AUTH');
 if(!response.ok){const why=oneLine(data?.message||data?.error||'',160);issue(`JustCall did not accept the request${why?': '+why:''}.`,response.status===429?429:502,'COMMS_JUSTCALL_ERROR');}
 return data;
}
const listOf=data=>Array.isArray(data)?data:Array.isArray(data?.data)?data.data:[];
const when=(date,time)=>{const d=String(date||''),t=String(time||'');if(!/^\d{4}-\d{2}-\d{2}$/.test(d))return '';const at=new Date(`${d}T${/^\d{2}:\d{2}(:\d{2})?$/.test(t)?t:'00:00:00'}Z`);return Number.isNaN(at.getTime())?'':at.toISOString();};
const httpsOnly=value=>{try{const u=new URL(String(value||''));return u.protocol==='https:'?u.href:'';}catch{return '';}};
export function mapCall(c){
 const info=c?.call_info||{},length=c?.call_duration||{};
 return {id:String(c?.id??''),direction:oneLine(info.direction,20),type:oneLine(info.type,40),duration:oneLine(length.friendly_duration,20),at:when(c?.call_date,c?.call_time),agent:oneLine(c?.agent_name,120),line:oneLine(c?.justcall_number,30),disposition:oneLine(info.disposition,120),notes:clean(info.notes,1000),recording:httpsOnly(info.recording),summary:clean(c?.justcall_ai?.call_summary,1500)};
}
export function mapText(t){
 return {id:String(t?.id??''),direction:/^in/i.test(String(t?.direction||''))?'incoming':'outgoing',body:clean(t?.sms_info?.body,1600),at:when(t?.sms_date,t?.sms_time),agent:oneLine(t?.agent_name,120),line:oneLine(t?.justcall_number,30),status:oneLine(t?.delivery_status,40)};
}
export async function justcallActivity(env,user,params){
 actor(user);needJustCall(env);
 const phone=normalizePhone(params.get('phone'));if(!phone)issue('Enter the customer phone number with country code, for example +1 555 555 0100.');
 // Limited agents see call and text history only for customers on their own records (access plan).
 if(!await phoneOnOwnRecords(env,user,phone,normalizePhone))issue('This number is not on any of your assigned leads, orders or customers, so its calls and texts are not shown.',403,'COMMS_FORBIDDEN');
 const [calls,texts]=await Promise.allSettled([
  justcall(env,'/calls?'+new URLSearchParams({contact_number:phone.slice(1),per_page:String(COMMS_LIMITS.calls),order:'desc',sort:'datetime'})),
  justcall(env,'/texts?'+new URLSearchParams({contact_number:phone,per_page:String(COMMS_LIMITS.texts),order:'desc',sort:'datetime'}))
 ]);
 const dialerOn=await dialerAllowed(env,user);
 return {phone,
  calls:calls.status==='fulfilled'?listOf(calls.value).map(mapCall):[],texts:texts.status==='fulfilled'?listOf(texts.value).map(mapText):[],
  problems:{calls:calls.status==='rejected'?calls.reason?.message||'Calls could not be loaded.':'',texts:texts.status==='rejected'?texts.reason?.message||'Texts could not be loaded.':''},
  dialer:dialerOn?JUSTCALL_DIALER+'?'+new URLSearchParams({numbers:phone}):''};
}
/* ---------- Call monitoring (managers and admins) ---------- */
const MONITOR_PERIODS=Object.freeze({today:0,'7d':6,'30d':29});
const MISSED=/miss|unanswer|no.?answer|voicemail|abandon|reject|busy/i;
/** Seconds of conversation for one JustCall call, from its numbers or its "4m 12s" text. */
export function callSeconds(c){
 const d=c?.call_duration||{};for(const key of ['conversation_time','total_duration','duration']){const n=Number(d[key]);if(Number.isFinite(n)&&n>=0)return Math.round(n);}
 const text=String(d.friendly_duration||'');let total=0,hit=false;for(const [,n,u] of text.matchAll(/(\d+)\s*([hms])/gi)){hit=true;total+=Number(n)*({h:3600,m:60,s:1}[u.toLowerCase()]);}return hit?total:0;
}
/** Only the last four digits of a customer number are shown on the monitoring board. */
const lastFour=value=>{const digits=String(value||'').replace(/\D/g,'');return digits.length>=4?'•••• '+digits.slice(-4):'';};
export function summarizeCalls(rows){
 const agents=new Map(),total={calls:0,outgoing:0,incoming:0,answered:0,missed:0,talkSeconds:0};
 const calls=rows.map(c=>{const call=mapCall(c),seconds=callSeconds(c),incoming=/^in/i.test(call.direction),missed=MISSED.test(call.type)||(incoming&&seconds===0);return {...call,contact:lastFour(c?.contact_number),seconds,missed,incoming};});
 for(const call of calls){
  const name=call.agent||'Not answered by an agent';
  if(!agents.has(name))agents.set(name,{agent:name,calls:0,outgoing:0,incoming:0,answered:0,missed:0,talkSeconds:0,lastAt:''});
  for(const bucket of [agents.get(name),total]){bucket.calls++;bucket[call.incoming?'incoming':'outgoing']++;bucket[call.missed?'missed':'answered']++;bucket.talkSeconds+=call.seconds;}
  const a=agents.get(name);if(call.at>a.lastAt)a.lastAt=call.at;
 }
 return {total,agents:[...agents.values()].sort((a,b)=>b.calls-a.calls||a.agent.localeCompare(b.agent)),calls};
}
export async function justcallMonitor(env,user,params){
 actor(user);if(rank(user)<3)issue('Only managers and admins can see call monitoring.',403,'COMMS_FORBIDDEN');needJustCall(env);
 const period=Object.hasOwn(MONITOR_PERIODS,params.get('period'))?params.get('period'):'today';
 const now=new Date(),from=new Date(Date.UTC(now.getUTCFullYear(),now.getUTCMonth(),now.getUTCDate()-MONITOR_PERIODS[period]));
 const fmt=d=>d.toISOString().slice(0,19).replace('T',' ');
 const rows=[];let partial=false;
 for(let page=0;page<3;page++){
  const data=await justcall(env,'/calls?'+new URLSearchParams({from_datetime:fmt(from),to_datetime:fmt(now),per_page:'100',page:String(page),order:'desc',sort:'datetime'}));
  const list=listOf(data);rows.push(...list);if(list.length<100)break;if(page===2)partial=true;
 }
 const summary=summarizeCalls(rows);
 return {period,from:from.toISOString(),to:now.toISOString(),partial,...summary,calls:summary.calls.slice(0,100)};
}
export async function justcallSendText(env,user,input){
 actor(user);needJustCall(env);fields(input,['requestId','to','body']);
 if(!await dialerAllowed(env,user))issue('The administrator has switched off your Sales Dialer, so texts can\'t be sent from your account.',403,'COMMS_FORBIDDEN');
 const id=requestId(input.requestId),to=normalizePhone(input.to),body=clean(input.body,COMMS_LIMITS.sms+1);
 if(!to)issue('Enter the customer phone number with country code.');
 if(!await phoneOnOwnRecords(env,user,to,normalizePhone))issue('This number is not on any of your assigned leads, orders or customers, so you can\'t text it from here.',403,'COMMS_FORBIDDEN');
 if(!body)issue('Write the text message.');
 if(body.length>COMMS_LIMITS.sms)issue(`Keep the text under ${COMMS_LIMITS.sms} characters.`);
 if(containsCardNumber([body]))issue('Never send card numbers by text. Send the payment link instead.',400,'COMMS_CARD_NUMBER');
 const from=await savedLine(env,user)||normalizePhone(env.JUSTCALL_FROM_NUMBER);
 if(!from)issue('Save your JustCall line in Calls & email settings first, so texts go out from your number.',409,'COMMS_JUSTCALL_NO_LINE');
 const prior=await logged(env,id);if(prior)return {ok:true,duplicate:true,id:prior.provider_id};
 await underLimit(env,user,'sms',COMMS_LIMITS.smsPerDay,'texts');
 const sent=await justcall(env,'/texts/new',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({justcall_number:from,contact_number:to,body})});
 const providerId=String((sent?.data&&!Array.isArray(sent.data)?sent.data.id:sent?.id)??'').slice(0,200);
 await batch(env.OPS,[env.OPS.prepare('INSERT INTO ops_comms_log(id,request_id,channel,user_id,user_name,contact,subject,provider_id,created_at) VALUES(?,?,?,?,?,?,?,?,?)').bind(crypto.randomUUID(),id,'sms',user.id,String(user.name||'').slice(0,200),to,'',providerId,iso()),eventStatement(env,user,'sms_sent','comms','',to.slice(-4),'Text sent from JustCall.').statement]);
 return {ok:true,id:providerId,from};
}

// The Support reviews queue reads review notification emails from one connected mailbox (read only).
// gmailAccessFor(env, {id}) returns { token, email } for that person's connected Gmail;
// gmailRequest(token, path) sends one Gmail API request and returns its JSON.
export { gmailAccess as gmailAccessFor, gmail as gmailRequest };
