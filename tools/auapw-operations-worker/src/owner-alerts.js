/** Owner alerts: the owner's "I'm away" switch, the away report (counts and short labels only),
 * JustCall SMS delivery with rate limits, the 3-warning escalation for team managers,
 * end-of-shift summaries and the administrator's system health check. OPS only.
 *
 * Privacy: a report is built from counts. Customer names, emails, phone numbers, addresses,
 * VINs and tracking numbers are never selected. Staff are named by first name only.
 * Secrets: JUSTCALL_API_KEY, JUSTCALL_API_SECRET, JUSTCALL_FROM_NUMBER and OWNER_PHONE are read
 * from worker secrets only, are never returned, stored or logged, and are reported as
 * "configured" or "missing". Each send attempt is recorded with its status only.
 */
import { rank, staffList } from './data.js';
import { teamScope, businessDayStart, isoTime, coachingAlert, OVERSIGHT_TEAMS, TEAM_LABELS } from './oversight.js';
import { chatProviders } from './chat-providers.js';
import { writeDayReports } from './day-report-ai.js';

export const OWNER_SECRETS=Object.freeze(['JUSTCALL_API_KEY','JUSTCALL_API_SECRET','JUSTCALL_FROM_NUMBER','OWNER_PHONE']);
// Confirmed in JustCall's public API reference ("Send SMS/MMS", v2.1): POST /v2.1/texts/new with
// justcall_number, contact_number and body; Authorization: api_key:api_secret.
export const JUSTCALL_SMS_URL='https://api.justcall.io/v2.1/texts/new';
export const LIMITS=Object.freeze({reportIntervalMinutes:120,minGapMinutes:30,maxPerDay:12,maxEscalationsPerDay:6,escalationThreshold:3,escalationWindowHours:24,smsMaxChars:640});
// JustCall's only API for placing an outbound call is the AI Voice Agent endpoint
// (POST /v2.1/voice-agents/calls). It needs a separately configured AI Voice Agent, its agent id
// and a recorded consent flag, which this CRM does not have. Urgent escalations are sent by SMS.
export const CALL_SUPPORT=Object.freeze({available:false,channel:'sms',reason:'Phone calls are not available. JustCall only places API calls through a configured AI Voice Agent (a separate JustCall add-on that needs its own agent ID). Urgent escalations are sent by SMS instead.'});
export const CRON_SCHEDULE='*/15 * * * *';
const SETTINGS_KEY='ownerAlerts',CRON_KEY='ownerAlertsCron';
const STORAGE_MESSAGE='Owner alert storage is not set up yet. An administrator must apply owner-alerts-schema.sql to the operations database.';
const HOUR=3600000,MINUTE=60000;
const STAGE_MOVES=['pipeline_stage_changed','handoff_step_advanced'];

/* ---------------------------------------------------------------- helpers */
function issue(message,status=400,code='OWNER_INVALID_REQUEST'){const error=new Error(message);error.status=status;error.code=code;error.ownerAlerts=true;throw error;}
function actor(user){if(!user||typeof user.id!=='string'||!user.id||user.id.length>200)issue('Sign in to use owner alerts.',401,'OWNER_UNAUTHORIZED');if(rank(user)<1)issue('Your account cannot use owner alerts.',403,'OWNER_FORBIDDEN');}
function admin(user){actor(user);if(rank(user)<4)issue('Only administrators can change owner alerts or open the system health check.',403,'OWNER_FORBIDDEN');}
function object(value){return value&&typeof value==='object'&&!Array.isArray(value);}
function fields(value,allowed){if(!object(value)||Object.keys(value).some(key=>!allowed.includes(key)))issue('This request contains unsupported fields.');}
async function verify(user,verifySession){if(typeof verifySession!=='function')issue('Your current sign-in must be verified before saving.',401,'OWNER_SESSION_CHANGED');const current=await verifySession();actor(current);if(current.id!==user.id||current.role!==user.role)issue('Your account or role changed. Reload before saving.',403,'OWNER_SESSION_CHANGED');}
/** Optional reads degrade to null (unknown) instead of failing the whole view. */
async function optional(db,sql,params=[]){try{if(typeof db?.prepare!=='function')return null;return (await db.prepare(sql).bind(...params).all()).results||[];}catch{return null;}}
async function optionalOne(db,sql,params=[]){const list=await optional(db,sql,params);return list?list[0]||null:null;}
const count=value=>{const n=Number(value);return Number.isSafeInteger(n)&&n>=0?n:0;};
const nullableCount=row=>row?count(row.n):null;
const iso=time=>new Date(time).toISOString();
/** First name only, letters and simple punctuation, for staff labels in reports and alerts. */
export function staffLabel(name){const first=String(name||'').trim().split(/\s+/)[0]||'';return first.replace(/[^\p{L}'-]/gu,'').slice(0,20)||'Agent';}
function teamLabel(team){return TEAM_LABELS[team]||'No team';}
/** Business day (Asia/Kolkata) as YYYY-MM-DD for a time. */
export function businessDay(now=Date.now()){return new Date(Date.parse(businessDayStart(now))+330*MINUTE).toISOString().slice(0,10);}
function dayRange(day){if(typeof day!=='string'||!/^\d{4}-\d\d-\d\d$/.test(day)||!Number.isFinite(Date.parse(day+'T00:00:00Z')))issue('Choose a valid day.');const start=Date.parse(day+'T00:00:00Z')-330*MINUTE;return {start:iso(start),end:iso(start+24*HOUR)};}

/* ---------------------------------------------------------------- secrets */
function secretValue(env,name){const value=env?.[name];if(typeof value!=='string')return null;const text=value.trim();return text&&text.length<=500&&!/[\u0000-\u001f\u007f]/.test(text)?text:null;}
/** E.164 phone number (+ and 7–15 digits); spaces, dashes, dots and brackets are ignored. */
function phoneValue(env,name){const value=secretValue(env,name);if(!value)return null;const compact=value.replace(/[\s().-]/g,'');return /^\+[1-9]\d{6,14}$/.test(compact)?compact:null;}
/** Names with "configured" or "missing" only. Values never leave this module. */
export function secretStatus(env,names=OWNER_SECRETS){return Object.fromEntries(names.map(name=>[name,secretValue(env,name)?'configured':'missing']));}
/** Whether sending is on, and the reason when it is off. Sending needs all four secrets,
 * valid phone numbers and the administrator's "Owner alerts" switch. */
export function sendingReadiness(env,settings){
 const status=secretStatus(env),missing=OWNER_SECRETS.filter(name=>status[name]==='missing');
 if(missing.length)return {ready:false,reason:'secrets_missing',missing,message:`Sending is off: ${missing.join(', ')} ${missing.length===1?'is':'are'} not configured as worker secrets.`};
 const badPhone=['JUSTCALL_FROM_NUMBER','OWNER_PHONE'].filter(name=>!phoneValue(env,name));
 if(badPhone.length)return {ready:false,reason:'phone_format',missing:[],message:`Sending is off: ${badPhone.join(' and ')} must be in international format, for example +15551234567.`};
 if(!settings?.alertsEnabled)return {ready:false,reason:'alerts_off',missing:[],message:'Sending is off: turn on Owner alerts to allow SMS reports.'};
 return {ready:true,reason:'ready',missing:[],message:settings.away?'Sending is on. You are away, so reports are sent on schedule.':'Sending is on. Reports are sent only while you are marked away.'};
}

/** The one place that talks to JustCall. Returns a status only; the response body, the
 * numbers and the credentials are never returned or logged. */
export async function sendJustCallSms(env,text,{fetcher=globalThis.fetch,timeoutMs=10000}={}){
 const key=secretValue(env,'JUSTCALL_API_KEY'),secret=secretValue(env,'JUSTCALL_API_SECRET'),from=phoneValue(env,'JUSTCALL_FROM_NUMBER'),to=phoneValue(env,'OWNER_PHONE');
 if(!key||!secret||!from||!to)return {status:'failed',httpStatus:null,reason:'not_configured'};
 if(typeof fetcher!=='function')return {status:'failed',httpStatus:null,reason:'no_network'};
 let response;
 try{
  response=await fetcher(JUSTCALL_SMS_URL,{method:'POST',headers:{'Authorization':`${key}:${secret}`,'Accept':'application/json','Content-Type':'application/json'},body:JSON.stringify({justcall_number:from,contact_number:to,body:String(text).slice(0,1600)}),redirect:'error',signal:AbortSignal.timeout(timeoutMs)});
 }catch(error){return {status:'failed',httpStatus:null,reason:error?.name==='TimeoutError'||error?.name==='AbortError'?'timeout':'network'};}
 const httpStatus=Number.isInteger(response?.status)&&response.status>=100&&response.status<=599?response.status:null;
 let bodyText='';try{bodyText=typeof response?.text==='function'?(await response.text()).slice(0,4000):'';}catch{bodyText='';}
 if(!response?.ok)return {status:'failed',httpStatus,reason:httpStatus?'http_'+httpStatus:'http_error'};
 // JustCall can report an application error with HTTP 200.
 try{const data=JSON.parse(bodyText||'{}');if(String(data?.status||'').toLowerCase()==='error')return {status:'failed',httpStatus,reason:'provider_error'};}catch{}
 return {status:'sent',httpStatus,reason:''};
}

/* ---------------------------------------------------------------- settings */
const DEFAULT_SETTINGS=Object.freeze({away:false,awaySince:null,alertsEnabled:false,revision:0,updatedAt:null,updatedBy:''});
function cleanSettings(value){
 if(!object(value))return {...DEFAULT_SETTINGS};
 const revision=Number.isSafeInteger(value.revision)&&value.revision>=0?value.revision:0;
 const awaySince=value.away===true&&typeof value.awaySince==='string'&&Number.isFinite(Date.parse(value.awaySince))?iso(Date.parse(value.awaySince)):null;
 return {away:value.away===true,awaySince:value.away===true?awaySince||null:null,alertsEnabled:value.alertsEnabled===true,revision,updatedAt:typeof value.updatedAt==='string'?value.updatedAt.slice(0,40):null,updatedBy:typeof value.updatedBy==='string'?value.updatedBy.slice(0,200):''};
}
/** Owner settings from the core settings table. storageReady is false when the table cannot be read. */
export async function readOwnerSettings(env){
 try{if(typeof env?.OPS?.prepare!=='function')throw 0;const row=await env.OPS.prepare('SELECT value FROM settings WHERE key=?').bind(SETTINGS_KEY).first();let parsed=null;try{parsed=JSON.parse(row?.value||'null');}catch{parsed=null;}return {...cleanSettings(parsed),storageReady:true};}
 catch{return {...DEFAULT_SETTINGS,storageReady:false};}
}
export async function saveOwnerSettings(env,user,input,{verifySession,now=Date.now()}={}){
 admin(user);fields(input,['expectedRevision','away','alertsEnabled']);
 if(!Number.isSafeInteger(input.expectedRevision)||input.expectedRevision<0||input.expectedRevision>=2147483647)issue('Reload the owner alert settings before saving.');
 for(const key of ['away','alertsEnabled'])if(input[key]!==undefined&&typeof input[key]!=='boolean')issue('Choose on or off.');
 if(input.away===undefined&&input.alertsEnabled===undefined)issue('Choose a setting to change.');
 await verify(user,verifySession);
 const current=await readOwnerSettings(env);if(!current.storageReady)issue('Operations storage is unavailable. Owner alert settings could not be read.',503,'OWNER_STORAGE_UNAVAILABLE');
 if(current.revision!==input.expectedRevision)issue('Owner alert settings changed. Reload and try again.',409,'OWNER_REVISION_CONFLICT');
 const time=iso(now),away=input.away===undefined?current.away:input.away;
 const next={away,awaySince:away?(current.away&&current.awaySince?current.awaySince:time):null,alertsEnabled:input.alertsEnabled===undefined?current.alertsEnabled:input.alertsEnabled,revision:current.revision+1,updatedAt:time,updatedBy:user.id};
 const action=input.away!==undefined&&input.away!==current.away?(away?'owner_marked_away':'owner_marked_available'):'owner_alerts_changed';
 const guard="json_extract((SELECT value FROM settings WHERE key='ownerAlerts'),'$.revision')=?";
 try{await env.OPS.batch([
  env.OPS.prepare("INSERT INTO settings(key,value,updated_by,updated_at) VALUES(?,?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_by=excluded.updated_by,updated_at=excluded.updated_at WHERE COALESCE(json_extract(settings.value,'$.revision'),0)=?").bind(SETTINGS_KEY,JSON.stringify(next),user.id,time,current.revision),
  env.OPS.prepare(`INSERT INTO events(id,actor_id,actor_name,actor_role,action,module,record_id,outcome,detail,created_at) SELECT ?,?,?,?,?,'owner','owner-alerts','saved',?,? WHERE ${guard}`).bind(crypto.randomUUID(),user.id,String(user.name||'').slice(0,200),user.role,action,JSON.stringify({away:next.away,alertsEnabled:next.alertsEnabled,revision:next.revision}),time,next.revision)
 ]);}catch{issue('Owner alert settings could not be saved. Reload and try again.',503,'OWNER_STORAGE_UNAVAILABLE');}
 const after=await readOwnerSettings(env);if(after.revision!==next.revision||after.updatedAt!==time)issue('Owner alert settings changed. Reload and try again.',409,'OWNER_REVISION_CONFLICT');
 const {storageReady,...settings}=after;return {ok:true,settings,sending:sendingReadiness(env,after)};
}

/* ---------------------------------------------------------------- report */
/** Counts for the owner report between two ISO times. Every part is independent: a missing
 * table gives null (unknown), never zero. Only counts and staff first names are read. */
export async function buildOwnerReport(env,{since,until,now=Date.now()}={}){
 const to=typeof until==='string'&&Number.isFinite(Date.parse(until))?iso(Date.parse(until)):iso(now);
 const from=typeof since==='string'&&Number.isFinite(Date.parse(since))?iso(Math.min(Date.parse(since),Date.parse(to))):iso(Date.parse(to)-LIMITS.reportIntervalMinutes*MINUTE);
 const nowIso=iso(now);
 const [leads,orders,manual,moves,prechecks,coachingRows,shipments,escalations,online,staff,ai]=await Promise.all([
  optionalOne(env.READ,'SELECT count(*) AS n FROM parts_requests WHERE datetime(created_at)>=datetime(?) AND datetime(created_at)<datetime(?)',[from,to]),
  optionalOne(env.READ,'SELECT count(*) AS n FROM orders WHERE datetime(created_at)>=datetime(?) AND datetime(created_at)<datetime(?)',[from,to]),
  optional(env.OPS,'SELECT module,count(*) AS n FROM ops_manual_records WHERE created_at>=? AND created_at<? GROUP BY module',[from,to]),
  optionalOne(env.OPS,`SELECT count(*) AS n FROM events WHERE action IN (${STAGE_MOVES.map(()=>'?').join(',')}) AND created_at>=? AND created_at<?`,[...STAGE_MOVES,from,to]),
  optional(env.OPS,"SELECT outcome,count(DISTINCT actor_id||':'||module||':'||record_id||':'||to_stage) AS n FROM ops_stage_prechecks WHERE outcome IN ('warning','block') AND created_at>=? AND created_at<? GROUP BY outcome",[from,to]),
  optional(env.OPS,"SELECT id,actor_id,module,record_id,to_stage,outcome,findings_json,created_at FROM ops_stage_prechecks WHERE outcome IN ('warning','block') AND created_at>=? AND created_at<? ORDER BY created_at DESC LIMIT 500",[from,to]),
  optionalOne(env.OPS,"SELECT sum(CASE WHEN status='exception' THEN 1 ELSE 0 END) AS exceptions,sum(CASE WHEN status='exception' AND updated_at>=? THEN 1 ELSE 0 END) AS new_exceptions,sum(CASE WHEN claim NOT IN ('not_opened','approved','rejected','closed') THEN 1 ELSE 0 END) AS open_claims,sum(CASE WHEN claim NOT IN ('not_opened','approved','rejected','closed') AND updated_at>=? THEN 1 ELSE 0 END) AS claim_updates FROM ops_shipments",[from,from]),
  optional(env.OPS,'SELECT id,agent_name,team,event_count,created_at FROM ops_owner_escalations WHERE created_at>=? AND created_at<? ORDER BY created_at DESC LIMIT 10',[from,to]),
  optionalOne(env.OPS,'SELECT count(*) AS n FROM ops_staff_presence WHERE lease_expires_at>?',[nowIso]),
  optionalOne(env.READ,"SELECT count(*) AS n FROM users WHERE is_active=1 AND role IN ('sales','staff','manager','admin') AND id<>'system'"),
  optional(env.OPS,"SELECT status,count(*) AS n FROM ai_jobs WHERE updated_at>=? AND updated_at<? AND status IN ('completed','failed') GROUP BY status",[from,to])
 ]);
 const manualCount=module=>manual?count(manual.find(row=>row.module===module)?.n):0;
 const outcome=key=>prechecks?count(prechecks.find(row=>row.outcome===key)?.n):null;
 let coaching=null;if(coachingRows){const seen=new Set();for(const row of coachingRows){if(!coachingAlert(row))continue;seen.add([row.actor_id,row.module,row.record_id,row.to_stage].join(':'));}coaching=seen.size;}
 const onlineCount=nullableCount(online),staffCount=nullableCount(staff);
 const report={from,to,
  newLeads:leads||manual?(leads?count(leads.n):0)+manualCount('leads'):null,
  newOrders:orders||manual?(orders?count(orders.n):0)+manualCount('orders'):null,
  stageMoves:nullableCount(moves),warnings:outcome('warning'),blocks:outcome('block'),coaching,
  logistics:shipments?{exceptions:count(shipments.exceptions),newExceptions:count(shipments.new_exceptions),openClaims:count(shipments.open_claims),claimUpdates:count(shipments.claim_updates)}:null,
  escalations:escalations?escalations.map(row=>({id:String(row.id),agent:staffLabel(row.agent_name),team:OVERSIGHT_TEAMS.includes(row.team)?row.team:'',count:count(row.event_count),at:isoTime(row.created_at)})):null,
  staff:onlineCount===null&&staffCount===null?null:{online:onlineCount,offline:onlineCount!==null&&staffCount!==null?Math.max(0,staffCount-onlineCount):null,total:staffCount},
  ai:ai?{completed:count(ai.find(row=>row.status==='completed')?.n),failed:count(ai.find(row=>row.status==='failed')?.n)}:null};
 report.unavailable=[['leads',report.newLeads],['orders',report.newOrders],['pipeline',report.stageMoves],['prechecks',report.warnings],['logistics',report.logistics],['escalations',report.escalations],['staff',report.staff],['ai',report.ai]].filter(([,value])=>value===null).map(([name])=>name);
 report.quiet=!report.newLeads&&!report.newOrders&&!report.stageMoves&&!report.warnings&&!report.blocks&&!report.coaching&&!report.logistics?.newExceptions&&!report.logistics?.claimUpdates&&!report.escalations?.length;
 return report;
}
function clock(value){try{return new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Kolkata',hour:'2-digit',minute:'2-digit',hour12:false}).format(new Date(value));}catch{return String(value).slice(11,16);}}
const shown=value=>value===null||value===undefined?'n/a':String(value);
/** SMS text for a report: numbers, fixed labels and staff first names only. */
export function ownerReportText(report){
 const lines=[`AUAPW CRM ${clock(report.from)}-${clock(report.to)} IST`];
 const urgent=report.escalations?.length?report.escalations:[];
 if(urgent.length)lines.push(`URGENT ${urgent.length} escalation${urgent.length===1?'':'s'}: `+urgent.slice(0,3).map(item=>`${item.agent} (${teamLabel(item.team)}) ${item.count} warnings/24h`).join('; '));
 lines.push(`New leads ${shown(report.newLeads)}, orders ${shown(report.newOrders)}`);
 lines.push(`Stage moves ${shown(report.stageMoves)}; warned ${shown(report.warnings)}, blocked ${shown(report.blocks)}`);
 lines.push(`AI coaching ${shown(report.coaching)}${report.ai?`; AI analyses ${report.ai.completed}${report.ai.failed?`, ${report.ai.failed} failed`:''}`:''}`);
 lines.push(report.logistics?`Logistics exceptions ${report.logistics.exceptions} (${report.logistics.newExceptions} new), open claims ${report.logistics.openClaims}`:'Logistics n/a');
 lines.push(report.staff?`Staff online ${shown(report.staff.online)}, offline ${shown(report.staff.offline)}`:'Staff n/a');
 if(!urgent.length)lines.push('No escalations');
 lines.push('Details: CRM > Owner alerts');
 return lines.join('\n').slice(0,LIMITS.smsMaxChars);
}
/** SMS text for one urgent escalation. */
export function escalationText(row){return `AUAPW CRM URGENT: ${staffLabel(row.agent_name)} (${teamLabel(row.team)}) had ${count(row.event_count)} pipeline warnings or blocks in ${LIMITS.escalationWindowHours}h. Their team manager was alerted. Details: CRM > Owner alerts`.slice(0,LIMITS.smsMaxChars);}

/* ---------------------------------------------------------------- escalation */
/** Creates one escalation per staff member who has had 3 or more distinct pipeline pre-check
 * warnings or blocks (one per record and target stage) in the last 24 hours, unless they
 * already had one in that window. Returns the escalations created now. */
export async function checkEscalations(env,{now=Date.now(),agentId}={}){
 const windowStart=iso(now-LIMITS.escalationWindowHours*HOUR),nowIso=iso(now);
 const candidates=await optional(env.OPS,`SELECT actor_id,count(DISTINCT module||':'||record_id||':'||to_stage) AS n,max(team) AS team FROM ops_stage_prechecks WHERE outcome IN ('warning','block') AND created_at>=? AND created_at<=? ${agentId?'AND actor_id=?':''} GROUP BY actor_id HAVING count(DISTINCT module||':'||record_id||':'||to_stage)>=? LIMIT 50`,[windowStart,nowIso,...(agentId?[agentId]:[]),LIMITS.escalationThreshold]);
 if(!candidates?.length)return [];
 // A missing escalation table (schema not applied) gives null: nothing is created.
 const prior=await optional(env.OPS,'SELECT DISTINCT agent_id FROM ops_owner_escalations WHERE created_at>? AND agent_id IN (SELECT value FROM json_each(?))',[windowStart,JSON.stringify(candidates.map(row=>row.actor_id))]);
 if(prior===null)return [];
 const already=new Set(prior.map(row=>row.agent_id)),fresh=candidates.filter(row=>!already.has(row.actor_id));
 if(!fresh.length)return [];
 const people=await staffList(env).catch(()=>[]),members=await optional(env.OPS,'SELECT user_id,team,is_manager FROM ops_team_members WHERE user_id IN (SELECT value FROM json_each(?)) ORDER BY is_manager,team',[JSON.stringify(fresh.map(row=>row.actor_id))])||[];
 const created=[];
 for(const row of fresh){
  const person=people.find(item=>item.id===row.actor_id),own=members.filter(item=>item.user_id===row.actor_id);
  const team=own.find(item=>Number(item.is_manager)===0)?.team||own[0]?.team||(OVERSIGHT_TEAMS.includes(row.team)?row.team:'')||(person?.role==='sales'?'sales':'');
  const id='esc-'+crypto.randomUUID(),name=String(person?.name||'Team member').slice(0,200),n=Math.min(100000,count(row.n));
  try{await env.OPS.batch([
   env.OPS.prepare('INSERT INTO ops_owner_escalations(id,agent_id,agent_name,team,kind,event_count,window_start,window_hours,owner_notified,created_at) SELECT ?,?,?,?,\'precheck_warnings\',?,?,?,0,? WHERE NOT EXISTS(SELECT 1 FROM ops_owner_escalations WHERE agent_id=? AND created_at>?)').bind(id,row.actor_id,name,OVERSIGHT_TEAMS.includes(team)?team:'',n,windowStart,LIMITS.escalationWindowHours,nowIso,row.actor_id,windowStart),
   env.OPS.prepare("INSERT INTO events(id,actor_id,actor_name,actor_role,action,module,record_id,outcome,detail,created_at) SELECT ?,'system','Owner alerts','admin','owner_escalation_created','oversight',?,'escalated',?,? WHERE EXISTS(SELECT 1 FROM ops_owner_escalations WHERE id=?)").bind(crypto.randomUUID(),row.actor_id,JSON.stringify({escalationId:id,team,warnings:n,windowHours:LIMITS.escalationWindowHours}),nowIso,id)
  ]);}catch{console.error(JSON.stringify({event:'owner_escalation_unavailable'}));continue;}
  const saved=await optionalOne(env.OPS,'SELECT id,agent_id,agent_name,team,event_count,created_at FROM ops_owner_escalations WHERE id=?',[id]);if(saved)created.push(saved);
 }
 return created;
}

/* ---------------------------------------------------------------- delivery */
async function sendLog(env,since){return optional(env.OPS,'SELECT kind,status,created_at,report_to FROM ops_owner_alert_sends WHERE created_at>=? ORDER BY created_at DESC LIMIT 200',[since]);}
async function recordAttempt(env,{kind,status,httpStatus=null,reason='',escalationId='',from='',to='',chars=0,actorId=''},now){
 const id=crypto.randomUUID();
 try{await env.OPS.prepare('INSERT INTO ops_owner_alert_sends(id,kind,channel,status,http_status,reason,escalation_id,report_from,report_to,chars,actor_id,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)').bind(id,kind,'sms',status,httpStatus,String(reason).slice(0,60),String(escalationId).slice(0,80),from,to,Math.min(1600,chars),String(actorId).slice(0,200),iso(now)).run();return id;}
 catch{console.error(JSON.stringify({event:'owner_alert_record_unavailable',kind,status}));return null;}
}
/** Rate-limit decision for a new SMS of `kind` from the recent attempt log. */
export function rateDecision(log,kind,now=Date.now()){
 const attempts=(log||[]).filter(row=>['sent','failed'].includes(row.status)&&Date.parse(row.created_at)>now-24*HOUR);
 if(attempts.length>=LIMITS.maxPerDay)return {allowed:false,reason:'daily_limit'};
 if(kind==='escalation'){if(attempts.filter(row=>row.kind==='escalation').length>=LIMITS.maxEscalationsPerDay)return {allowed:false,reason:'escalation_daily_limit'};return {allowed:true,reason:''};}
 if(attempts.some(row=>row.kind!=='escalation'&&Date.parse(row.created_at)>now-LIMITS.minGapMinutes*MINUTE))return {allowed:false,reason:'min_gap'};
 return {allowed:true,reason:''};
}
/** Sends what is due while the owner is away: pending urgent escalations first, then the
 * scheduled report every 2 hours. Quiet periods send nothing. */
export async function deliverOwnerAlerts(env,{now=Date.now(),fetcher=globalThis.fetch,escalationsOnly=false}={}){
 const settings=await readOwnerSettings(env),readiness=sendingReadiness(env,settings);
 if(!readiness.ready)return {sent:0,failed:0,skipped:0,state:readiness.reason};
 if(!settings.away)return {sent:0,failed:0,skipped:0,state:'not_away'};
 const log=await sendLog(env,iso(now-24*HOUR));if(log===null)return {sent:0,failed:0,skipped:0,state:'storage_unavailable'};
 const result={sent:0,failed:0,skipped:0,state:'ready'};const tally=status=>{result[status]=(result[status]||0)+1;};
 const awayFrom=Math.max(Date.parse(settings.awaySince||iso(now)),now-24*HOUR);
 const pending=await optional(env.OPS,'SELECT id,agent_name,team,event_count,created_at FROM ops_owner_escalations WHERE owner_notified=0 AND created_at>=? ORDER BY created_at LIMIT 3',[iso(awayFrom)])||[];
 for(const row of pending){
  const decision=rateDecision(log,'escalation',now);
  if(!decision.allowed){await recordAttempt(env,{kind:'escalation',status:'skipped',reason:decision.reason,escalationId:row.id},now);tally('skipped');}
  else{const text=escalationText(row),outcome=await sendJustCallSms(env,text,{fetcher});await recordAttempt(env,{kind:'escalation',status:outcome.status,httpStatus:outcome.httpStatus,reason:outcome.reason,escalationId:row.id,chars:text.length},now);log.unshift({kind:'escalation',status:outcome.status,created_at:iso(now)});tally(outcome.status);if(outcome.status!=='sent')continue;}
  // Sent, or over the daily limit: either way it is not retried; it is also in the next report.
  try{await env.OPS.prepare('UPDATE ops_owner_escalations SET owner_notified=1,notified_at=? WHERE id=? AND owner_notified=0').bind(iso(now),row.id).run();}catch{}
 }
 if(escalationsOnly)return result;
 const lastReport=log.find(row=>row.kind==='report'&&row.status==='sent');
 const base=Math.max(Date.parse(settings.awaySince||iso(now)),lastReport?Date.parse(lastReport.report_to||lastReport.created_at):0);
 if(now-base<LIMITS.reportIntervalMinutes*MINUTE){result.next=iso(base+LIMITS.reportIntervalMinutes*MINUTE);return result;}
 const decision=rateDecision(log,'report',now);if(!decision.allowed){result.state=decision.reason;return result;}
 const report=await buildOwnerReport(env,{since:iso(base),until:iso(now),now});
 if(report.quiet){result.state='quiet';return result;}
 const text=ownerReportText(report),outcome=await sendJustCallSms(env,text,{fetcher});
 await recordAttempt(env,{kind:'report',status:outcome.status,httpStatus:outcome.httpStatus,reason:outcome.reason,from:report.from,to:report.to,chars:text.length},now);tally(outcome.status);
 return result;
}
/** Administrator's "Send report now": the same report, rate limits and recording as the schedule. */
export async function sendOwnerReportNow(env,user,input,{verifySession,now=Date.now(),fetcher=globalThis.fetch}={}){
 admin(user);fields(input,[]);await verify(user,verifySession);
 const settings=await readOwnerSettings(env),readiness=sendingReadiness(env,settings);
 if(!readiness.ready)issue(readiness.message,409,'OWNER_SENDING_OFF');
 const log=await sendLog(env,iso(now-24*HOUR));if(log===null)issue(STORAGE_MESSAGE,503,'OWNER_STORAGE_UNAVAILABLE');
 const decision=rateDecision(log,'test',now);if(!decision.allowed)issue(decision.reason==='min_gap'?`An SMS was sent in the last ${LIMITS.minGapMinutes} minutes. Try again later.`:`The daily limit of ${LIMITS.maxPerDay} SMS has been reached.`,429,'OWNER_RATE_LIMITED');
 const report=await buildOwnerReport(env,{since:settings.away&&settings.awaySince?settings.awaySince:iso(now-LIMITS.reportIntervalMinutes*MINUTE),until:iso(now),now});
 const text=ownerReportText(report),outcome=await sendJustCallSms(env,text,{fetcher});
 await recordAttempt(env,{kind:'test',status:outcome.status,httpStatus:outcome.httpStatus,reason:outcome.reason,from:report.from,to:report.to,chars:text.length,actorId:user.id},now);
 return {ok:outcome.status==='sent',status:outcome.status,reason:outcome.reason,httpStatus:outcome.httpStatus};
}

/* ---------------------------------------------------------------- shift reports */
const COUNT_KEYS=['actions','recordsOpened','stageMoves','statusUpdates','notes','followups','handoffSteps','logistics','warnings','blocks'];
function bucket(action){
 if(action==='record_opened')return 'recordsOpened';if(STAGE_MOVES.includes(action))return 'stageMoves';
 if(['workflow_status_changed','set_status'].includes(action))return 'statusUpdates';if(['note_added','record_message_added'].includes(action))return 'notes';
 if(/^crm_followup_/.test(action))return 'followups';if(/^handoff_step_/.test(action))return 'handoffSteps';if(/^logistics_/.test(action)||action==='claim_resolved')return 'logistics';return null;
}
/** Per-user counts between two times, for the given user ids (or everyone with activity). */
export async function shiftCounts(env,{start,end,userIds=null}){
 const filter=userIds?' AND actor_id IN (SELECT value FROM json_each(?))':'',params=userIds?[JSON.stringify(userIds)]:[];
 const [events,prechecks]=await Promise.all([
  optional(env.OPS,`SELECT actor_id,max(actor_name) AS actor_name,max(actor_role) AS actor_role,action,count(*) AS n,min(created_at) AS first_at,max(created_at) AS last_at FROM events WHERE created_at>=? AND created_at<? AND actor_id<>'' AND actor_id<>'system' AND actor_role IN ('sales','staff','manager','admin')${filter} GROUP BY actor_id,action LIMIT 5000`,[start,end,...params]),
  optional(env.OPS,`SELECT actor_id,outcome,count(DISTINCT module||':'||record_id||':'||to_stage) AS n FROM ops_stage_prechecks WHERE outcome IN ('warning','block') AND created_at>=? AND created_at<?${filter} GROUP BY actor_id,outcome LIMIT 1000`,[start,end,...params])
 ]);
 if(events===null)return null;
 const people=new Map();const entry=id=>{if(!people.has(id))people.set(id,{userId:id,name:'',role:'',counts:Object.fromEntries(COUNT_KEYS.map(key=>[key,0])),firstAt:null,lastAt:null});return people.get(id);};
 for(const row of events){const person=entry(row.actor_id);person.name=person.name||String(row.actor_name||'').slice(0,200);person.role=person.role||String(row.actor_role||'').slice(0,20);const n=count(row.n);person.counts.actions+=n;const key=bucket(row.action);if(key)person.counts[key]+=n;if(!person.firstAt||row.first_at<person.firstAt)person.firstAt=row.first_at;if(!person.lastAt||row.last_at>person.lastAt)person.lastAt=row.last_at;}
 for(const row of prechecks||[]){if(!people.has(row.actor_id))continue;people.get(row.actor_id).counts[row.outcome==='block'?'blocks':'warnings']+=count(row.n);}
 return [...people.values()];
}
async function upsertShift(env,person,day,source,time){
 await env.OPS.prepare("INSERT INTO ops_shift_reports(user_id,day,user_name,user_role,source,counts_json,first_activity_at,last_activity_at,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?) ON CONFLICT(user_id,day) DO UPDATE SET user_name=excluded.user_name,user_role=excluded.user_role,source=CASE WHEN ops_shift_reports.source='end_of_day' THEN 'end_of_day' ELSE excluded.source END,counts_json=excluded.counts_json,first_activity_at=excluded.first_activity_at,last_activity_at=excluded.last_activity_at,updated_at=excluded.updated_at")
  .bind(person.userId,day,person.name,person.role,source,JSON.stringify(person.counts),person.firstAt,person.lastAt,time,time).run();
}
/** Sign-out summary for one staff member's current business day. Never blocks sign-out. */
export async function recordShiftReport(env,user,{now=Date.now(),source='sign_out'}={}){
 if(!user?.id||rank(user)<1)return null;
 const day=businessDay(now),{start,end}=dayRange(day);
 const list=await shiftCounts(env,{start,end,userIds:[user.id]});if(!list)return null;
 const person=list[0]||{userId:user.id,name:String(user.name||'').slice(0,200),role:user.role,counts:Object.fromEntries(COUNT_KEYS.map(key=>[key,0])),firstAt:null,lastAt:null};
 try{await upsertShift(env,person,day,source,iso(now));return {day,counts:person.counts};}catch{return null;}
}
/** End of day: completes the previous business day's summary for everyone with activity. */
export async function closeBusinessDay(env,{now=Date.now(),cronState={}}={}){
 const yesterday=businessDay(now-24*HOUR);if(cronState.lastClosedDay===yesterday)return {day:yesterday,reports:0,alreadyClosed:true};
 const {start,end}=dayRange(yesterday),list=await shiftCounts(env,{start,end});if(!list)return {day:yesterday,reports:0,unavailable:true};
 const time=iso(now);let reports=0;
 for(const person of list.slice(0,500)){try{await upsertShift(env,person,yesterday,'end_of_day',time);reports++;}catch{return {day:yesterday,reports,unavailable:true};}}
 const posted=await postDayReportsToTeamChat(env,list,yesterday,time,{start,end});
 return {day:yesterday,reports,closed:true,posted};
}
/** Each agent's end-of-day report, posted to the Everyone team channel (the owner's choice: the whole team reads them).
 * One message per agent per day: the request id is fixed, so a rerun never posts twice. Counts only, no customer data.
 * Calls are not counted because the JustCall API does not report them here yet. */
export function dayReportText(person,day,written=null){
 const c=person.counts||{},name=String(person.name||'Team member').slice(0,80),date=new Date(day+'T00:00:00Z').toLocaleDateString('en-US',{month:'short',day:'numeric',timeZone:'UTC'});
 return [`Day report: ${name}, ${date}`+(written?` (written by ${written.assistant})`:''),...(written?[written.text]:[]),
  `Stage moves ${count(c.stageMoves)}, status updates ${count(c.statusUpdates)}, notes ${count(c.notes)}, follow-ups ${count(c.followups)}`,
  `Handoff steps ${count(c.handoffSteps)}, shipping and claims ${count(c.logistics)}, records opened ${count(c.recordsOpened)}`,
  `Warnings ${count(c.warnings)}, blocks ${count(c.blocks)}. Calls are not counted yet.`].join('\n');
}
async function postDayReportsToTeamChat(env,list,day,time,range){
 const agents=(list||[]).filter(person=>['sales','staff'].includes(person.role)&&count(person.counts?.actions)>0).slice(0,200);
 if(!agents.length)return 0;
 const written=await writeDayReports(env,agents,range);
 const rows=agents.map(person=>({id:crypto.randomUUID(),body:dayReportText(person,day,written.get(person.userId)).slice(0,2000),requestId:`dayreport:${day}:${person.userId}`.slice(0,80)}));
 try{
  const result=await env.OPS.prepare("INSERT OR IGNORE INTO ops_team_chat_messages(id,channel,dm_a,dm_b,sender_id,sender_name,sender_role,body,request_id,created_at) SELECT json_extract(value,'$.id'),'general','','','system','AUAPW CRM','system',json_extract(value,'$.body'),json_extract(value,'$.requestId'),? FROM json_each(?)").bind(time,JSON.stringify(rows)).run();
  return Number(result.meta?.changes||0);
 }catch{return 0;}
}
async function viewerScope(env,user){
 const members=await optional(env.OPS,'SELECT user_id,team,is_manager FROM ops_team_members WHERE user_id=?',[user.id]);
 return teamScope(user,members||[]);
}
export async function getShiftReports(env,user,{day,now=Date.now()}={}){
 actor(user);const scope=await viewerScope(env,user);if(!scope.admin&&!scope.isManager)issue('Shift reports are available to team managers and administrators.',403,'OWNER_FORBIDDEN');
 const selected=day||businessDay(now),{start,end}=dayRange(selected),today=businessDay(now);
 if(selected>today)issue('Choose today or an earlier day.');
 let allowed=null;
 if(!scope.admin){const members=await optional(env.OPS,'SELECT user_id FROM ops_team_members WHERE team IN (SELECT value FROM json_each(?))',[JSON.stringify(scope.managed)]);if(members===null)issue('Team assignments are unavailable. Apply the oversight migration to the operations database.',503,'OWNER_STORAGE_UNAVAILABLE');allowed=[...new Set(members.map(row=>row.user_id))].filter(id=>id!==user.id);}
 const stored=await optional(env.OPS,`SELECT user_id,user_name,user_role,source,counts_json,first_activity_at,last_activity_at,updated_at FROM ops_shift_reports WHERE day=?${allowed?' AND user_id IN (SELECT value FROM json_each(?))':''} ORDER BY user_name,user_id LIMIT 500`,[selected,...(allowed?[JSON.stringify(allowed)]:[])]);
 const byUser=new Map();
 for(const row of stored||[]){let counts={};try{counts=JSON.parse(row.counts_json);}catch{counts={};}byUser.set(row.user_id,{userId:row.user_id,name:row.user_name,role:row.user_role,source:row.source,counts:Object.fromEntries(COUNT_KEYS.map(key=>[key,count(counts?.[key])])),firstAt:row.first_activity_at,lastAt:row.last_activity_at,updatedAt:row.updated_at});}
 // Today is shown live so a manager sees agents who have not signed out yet.
 if(selected===today&&(!allowed||allowed.length)){const live=await shiftCounts(env,{start,end,userIds:allowed});for(const person of live||[]){const prior=byUser.get(person.userId);byUser.set(person.userId,{...person,source:prior?.source==='sign_out'?'sign_out':'live',updatedAt:iso(now)});}}
 const agents=[...byUser.values()].sort((a,b)=>(a.name||a.userId).localeCompare(b.name||b.userId));
 return {day:selected,today,scope:scope.admin?'all':'managed',managedTeams:scope.managed,storageReady:stored!==null,notice:stored===null?STORAGE_MESSAGE:undefined,countKeys:COUNT_KEYS,agents,totals:Object.fromEntries(COUNT_KEYS.map(key=>[key,agents.reduce((sum,agent)=>sum+count(agent.counts[key]),0)]))};
}

/* ---------------------------------------------------------------- views */
async function readCronState(env){const row=await optionalOne(env.OPS,'SELECT value,updated_at FROM settings WHERE key=?',[CRON_KEY]);if(!row)return {};try{const value=JSON.parse(row.value);return object(value)?value:{};}catch{return {};}}
async function writeCronState(env,state){try{await env.OPS.prepare("INSERT INTO settings(key,value,updated_by,updated_at) VALUES(?,?,'system:cron',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_by=excluded.updated_by,updated_at=excluded.updated_at").bind(CRON_KEY,JSON.stringify(state),state.lastRunAt).run();return true;}catch{return false;}}
export async function ownerAlertsMeta(env,user){
 if(rank(user)<1)return {canManage:false,canViewShiftReports:false};
 const scope=await viewerScope(env,user),canManage=rank(user)>=4;
 if(!canManage)return {canManage:false,canViewShiftReports:scope.isManager};
 const settings=await readOwnerSettings(env);
 return {canManage:true,canViewShiftReports:true,away:settings.away,awaySince:settings.awaySince,alertsEnabled:settings.alertsEnabled,revision:settings.revision,storageReady:settings.storageReady};
}
export async function getOwnerStatus(env,user,{now=Date.now()}={}){
 admin(user);
 const [settings,cron,sends,escalations]=await Promise.all([readOwnerSettings(env),readCronState(env),
  optional(env.OPS,'SELECT kind,channel,status,http_status,reason,chars,created_at FROM ops_owner_alert_sends ORDER BY created_at DESC LIMIT 20'),
  optional(env.OPS,'SELECT id,agent_name,team,event_count,owner_notified,created_at FROM ops_owner_escalations ORDER BY created_at DESC LIMIT 20')]);
 const {storageReady,...saved}=settings,day=iso(now-24*HOUR);
 const recent=(sends||[]).filter(row=>row.created_at>=day&&['sent','failed'].includes(row.status));
 return {settings:saved,settingsReady:storageReady,storageReady:sends!==null&&escalations!==null,notice:sends===null||escalations===null?STORAGE_MESSAGE:undefined,
  sending:sendingReadiness(env,settings),secrets:OWNER_SECRETS.map(name=>({name,status:secretStatus(env,[name])[name]})),call:CALL_SUPPORT,limits:LIMITS,
  usage:{last24h:recent.length,escalationsLast24h:recent.filter(row=>row.kind==='escalation').length},
  sends:(sends||[]).map(row=>({kind:row.kind,channel:row.channel,status:row.status,httpStatus:row.http_status??null,reason:row.reason||'',chars:count(row.chars),at:row.created_at})),
  escalations:(escalations||[]).map(row=>({id:row.id,agent:staffLabel(row.agent_name),team:row.team||'',count:count(row.event_count),ownerNotified:Number(row.owner_notified)===1,at:row.created_at})),
  cron:{schedule:CRON_SCHEDULE,lastRunAt:typeof cron.lastRunAt==='string'?cron.lastRunAt:null,lastClosedDay:typeof cron.lastClosedDay==='string'?cron.lastClosedDay:null}};
}
export async function getOwnerReportPreview(env,user,{now=Date.now()}={}){
 admin(user);const settings=await readOwnerSettings(env);
 const since=settings.away&&settings.awaySince?settings.awaySince:iso(now-LIMITS.reportIntervalMinutes*MINUTE);
 const report=await buildOwnerReport(env,{since,until:iso(now),now});
 return {report,text:ownerReportText(report),chars:ownerReportText(report).length,basis:settings.away?'since_away':'last_2_hours',notice:'Counts and short labels only. Customer names, contact details, addresses, VINs and tracking numbers are never included.'};
}

/* ---------------------------------------------------------------- health check */
const SCHEMA_TABLES=Object.freeze([
 ['schema.sql','Core activity and settings','OPS',['events','record_state','settings','scans','deploy_checks']],
 ['ai-schema.sql','Assistant jobs','OPS',['ai_jobs','ai_daily_usage']],
 ['manual-records-schema.sql','Manual leads and orders','OPS',['ops_manual_records']],
 ['knowledge-schema.sql','Knowledge library','OPS',['ops_knowledge_articles','ops_knowledge_events']],
 ['reviews-schema.sql','Public reviews','OPS',['ops_review_connections','ops_review_events','ops_review_runs','ops_review_cache']],
 ['chat-schema.sql','Assistant conversations','OPS',['portal_chat_threads','portal_chat_turns']],
 ['assistant-names-schema.sql','Popat AI names','OPS',['ops_assistant_names']],
 ['dashboard-schema.sql','Order costs','OPS',['ops_order_costs','ops_order_cost_events']],
 ['routing-schema.sql','Availability and routing','OPS',['ops_work_routing_config','ops_work_availability','ops_staff_presence','ops_work_availability_requests','ops_work_assignments','ops_work_routing_cursors']],
 ['crm-schema.sql','CRM follow-ups','OPS',['ops_crm_followups','ops_communication_preferences','ops_crm_requests']],
 ['collaboration-schema.sql','Buying and Support handoffs','OPS',['ops_department_config','ops_department_members','ops_deal_handoffs','ops_record_attribution','ops_record_messages','ops_collaboration_requests']],
 ['oversight-schema.sql','Teams and work rules','OPS',['ops_team_config','ops_team_members','ops_work_rules']],
 ['pipeline-schema.sql','Record pipeline','OPS',['ops_pipeline_config','ops_record_stages','ops_record_tags','ops_handoff_steps','ops_record_suggestions','ops_stage_prechecks']],
 ['logistics-schema.sql','Logistics','OPS',['ops_suppliers','ops_shipments','ops_shipment_tasks']],
 ['inventory-schema.sql','Inventory editor','OPS',['ops_catalog_product_edits','ops_catalog_field_history','ops_catalog_publish_queue','ops_catalog_index','ops_catalog_index_state']],
 ['finance-schema.sql','Invitations, finance desk and email','OPS',['ops_user_invites','ops_finance_members','ops_invoices','ops_invoice_payments','ops_email_messages']],
 ['billing-schema.sql','Quotes, payment approvals, bank matching and rule warnings','OPS',['ops_quotes','ops_invoice_billing','ops_gateway_transactions','ops_gateway_sessions','ops_payment_settings','ops_payment_setting_changes','ops_bank_imports','ops_bank_lines','ops_compliance_events']],
 ['access-plan-schema.sql','Sales Dialer switch and invitation choices','OPS',['ops_dialer_access','ops_invite_contacts','ops_invite_options']],
 ['team-chat-schema.sql','Team chat and notifications','OPS',['ops_team_chat_messages','ops_team_chat_reads','ops_notification_reads']],['order-desk-schema.sql','Order desk','OPS',['ops_order_worksheets','ops_order_cases','ops_dnc_yards']],['contact-badges-schema.sql','Contact badges','OPS',['ops_contact_badges']],['comms-schema.sql','Gmail and JustCall','OPS',['ops_gmail_accounts','ops_gmail_oauth_states','ops_comms_log']],['worktools-schema.sql','Call tags and part prices','OPS',['ops_custom_tags','ops_part_prices']],
 ['owner-alerts-schema.sql','Owner alerts','OPS',['ops_owner_alert_sends','ops_owner_escalations','ops_shift_reports']],
 ['owner-daily-schema.sql','Owner daily report and phone report','OPS',['ops_owner_daily_reports','ops_owner_daily_sends','ops_owner_voice_requests']],
 ['dashboards-schema.sql','Manager checks, work limits and access levels','OPS',['ops_stage_requests','ops_assignment_limits','ops_member_access']],
 ['support-reviews-schema.sql','Support reviews queue','OPS',['ops_support_reviews','ops_support_review_intake','ops_support_review_turns']],
 ['users-schema.sql','Team account receipts','IDENTITY',['portal_user_creation_requests']]
]);
export const HEALTH_SCHEMAS=SCHEMA_TABLES;
const OPTIONAL_SECRETS=Object.freeze([
 ['AI providers',['OPENAI_API_KEY','OPENAI_CHAT_MODEL','ANTHROPIC_API_KEY','ANTHROPIC_CHAT_MODEL']],
 ['Sign-in (Clerk)',['CLERK_JWT_KEY','CLERK_ISSUER','CLERK_AUTHORIZED_PARTIES','CLERK_STAFF_IDS']],
 ['Public reviews',['GOOGLE_PLACES_API_KEY','TRUSTPILOT_API_KEY']],
 ['Owner report by phone and email',['OWNER_VOICE_TOKEN','OWNER_VOICE_PIN','OWNER_EMAIL','RESEND_API_KEY','CRM_EMAIL_FROM']],
 ['Gmail and JustCall for the team',['GOOGLE_CLIENT_ID','GOOGLE_CLIENT_SECRET']]
]);
async function tablesIn(db,names){
 if(typeof db?.prepare!=='function')return null;
 const listed=await optional(db,"SELECT name FROM sqlite_master WHERE type='table' AND name IN (SELECT value FROM json_each(?))",[JSON.stringify(names)]);
 if(listed)return new Set(listed.map(row=>row.name));
 const found=new Set();for(const name of names){if(await optional(db,`SELECT 1 FROM "${name.replace(/"/g,'')}" LIMIT 0`)!==null)found.add(name);}return found;
}
/** Names and states only: which bindings and secrets exist (never their values), which schemas are applied, and when the cron last ran. */
export async function getSystemHealth(env,user,{now=Date.now()}={}){
 admin(user);
 const bindings=[['OPS','Operations database (D1)',typeof env?.OPS?.prepare==='function'],['READ','Website database, read only (D1)',typeof env?.READ?.prepare==='function'],['IDENTITY','Sign-in database (D1)',typeof env?.IDENTITY?.prepare==='function'],['AI','Built-in AI (Workers AI)',typeof env?.AI?.run==='function'],['AI_QUEUE','Assistant queue',typeof env?.AI_QUEUE?.send==='function'],['STAGING','Website sign-in service',typeof env?.STAGING?.fetch==='function']].map(([name,label,present])=>({name,label,status:present?'present':'missing'}));
 const allNames=[...new Set(SCHEMA_TABLES.filter(([, ,db])=>db==='OPS').flatMap(([, , ,tables])=>tables))];
 const [ops,identity,settings,cron,scheduler]=await Promise.all([tablesIn(env.OPS,allNames),tablesIn(env.IDENTITY,['portal_user_creation_requests']),readOwnerSettings(env),readCronState(env),optionalOne(env.OPS,"SELECT status,created_at FROM deploy_checks WHERE id='scheduler'")]);
 const schemas=SCHEMA_TABLES.map(([file,label,db,tables])=>{const found=db==='IDENTITY'?identity:ops;const missing=found?tables.filter(name=>!found.has(name)):tables;return {file,label,database:db,status:!found?'unavailable':missing.length===0?'applied':missing.length===tables.length?'not applied':'partly applied',missing:found?missing:[]};});
 const providers=chatProviders(env).map(provider=>({id:provider.id,label:provider.label,status:provider.configured?'configured':'missing'}));
 const readiness=sendingReadiness(env,settings);
 return {checkedAt:iso(now),bindings,
  secrets:[{group:'Owner alerts (required for SMS)',items:OWNER_SECRETS.map(name=>({name,status:secretStatus(env,[name])[name]}))},...OPTIONAL_SECRETS.map(([group,names])=>({group:group+' (optional)',items:names.map(name=>({name,status:secretStatus(env,[name])[name]}))}))],
  schemas,aiProviders:providers,
  ownerAlerts:{alertsEnabled:settings.alertsEnabled,away:settings.away,sending:readiness.ready?'on':'off',reason:readiness.message,call:CALL_SUPPORT.available?'available':'not available'},
  cron:{schedule:CRON_SCHEDULE,ownerAlertsLastRunAt:typeof cron.lastRunAt==='string'?cron.lastRunAt:null,assistantSchedulerLastRunAt:scheduler?.created_at||null,assistantSchedulerStatus:scheduler?.status||null},
  notice:'Only names and states are shown. Secret values and phone numbers are never displayed.'};
}

/* ---------------------------------------------------------------- cron and hooks */
/** Scheduled (every 15 minutes): escalation check, end-of-day summaries and away delivery.
 * Each step is independent; a failure in one never stops the others or the worker's other jobs. */
export async function runOwnerAlertCron(env,{now=Date.now(),fetcher=globalThis.fetch}={}){
 const state=await readCronState(env),result={escalations:0,day:null,delivery:null,errors:[]};
 try{result.escalations=(await checkEscalations(env,{now})).length;}catch{result.errors.push('escalations');}
 let closed=null;try{closed=await closeBusinessDay(env,{now,cronState:state});result.day=closed;}catch{result.errors.push('shift_reports');}
 try{const delivery=await deliverOwnerAlerts(env,{now,fetcher});result.delivery={state:delivery.state,sent:delivery.sent,failed:delivery.failed,skipped:delivery.skipped};}catch{result.errors.push('delivery');}
 await writeCronState(env,{lastRunAt:iso(now),lastClosedDay:closed?.closed||closed?.alreadyClosed?closed.day:state.lastClosedDay||null,escalations:result.escalations,delivery:result.delivery,errors:result.errors});
 return result;
}
/** After a warned or blocked stage move: check that agent right away and send an urgent SMS if the owner is away. */
export async function onPrecheckRecorded(env,user,{now=Date.now(),fetcher=globalThis.fetch}={}){
 const created=await checkEscalations(env,{now,agentId:user?.id});
 if(created.length)await deliverOwnerAlerts(env,{now,fetcher,escalationsOnly:true});
 return created.length;
}

/* ---------------------------------------------------------------- HTTP */
export async function handleOwnerAlertsApi(request,env,user,url,{json,body,headers,verifySession,ctx}){
 const path=url.pathname;if(!path.startsWith('/api/owner/'))return null;
 const send=(data,status=200)=>json(data,status,headers);
 const read=run=>request.method==='GET'?run():send({error:'This owner alerts view is read-only.'},405);
 try{
  if(path==='/api/owner/status')return await read(async()=>send(await getOwnerStatus(env,user)));
  if(path==='/api/owner/report')return await read(async()=>send(await getOwnerReportPreview(env,user)));
  if(path==='/api/owner/health')return await read(async()=>send(await getSystemHealth(env,user)));
  if(path==='/api/owner/shift-reports')return await read(async()=>send(await getShiftReports(env,user,{day:url.searchParams.get('day')||undefined})));
  if(path==='/api/owner/settings'||path==='/api/owner/send-now'){
   admin(user);
   if(request.method!=='POST')return send({error:'Use the owner alerts controls to make changes.'},405);
   if(!request.headers.get('content-type')?.toLowerCase().startsWith('application/json'))return send({error:'Send a JSON owner alerts request.'},415);
   const input=await body(request,1024);
   if(path==='/api/owner/settings'){const result=await saveOwnerSettings(env,user,input,{verifySession});return send(result);}
   const result=await sendOwnerReportNow(env,user,input,{verifySession});return send(result,result.ok?200:502);
  }
  return send({error:'Not found.'},404);
 }catch(error){
  if(error?.ownerAlerts)return send({error:error.message,code:error.code},Number(error.status)||400);
  throw error;
 }
}
