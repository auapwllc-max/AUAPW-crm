/** Record pipeline: lead and order stages, staff tags, the Sales -> Support -> Buying -> Shipping
 * handoff chain, deterministic stage pre-checks and cached AI suggestion cards.
 * Writes go to OPS only. Source commerce tables are read, never written. Every change is revisioned
 * and audited in events; pre-check outcomes are kept in ops_stage_prechecks for later reporting.
 */
import { rank, readRecord, policy, staffList, listRecords, sourceDb } from './data.js';
import { TEAMS as AI_TEAMS, enqueueJob, getJob } from './ai.js';
import { brandClean } from './assistant-scope.js';
import { teamScope, isoTime, TEAM_LABELS } from './oversight.js';
import { isManualRecordId } from './manual-records.js';
import { atLimit, assistantAllowed } from './team-controls.js';
import { salesTalkingPoints } from './knowledge.js';
import { syncStageMove, syncMessage } from './customer-sync.js';

const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
export const CHAIN=Object.freeze(['sales','support','buying','shipping']);
export const PIPELINE_MODULES=Object.freeze(['leads','orders']);
export const LEAD_STAGES=Object.freeze([
 {key:'new',label:'New',team:'sales'},{key:'contacted',label:'Contacted',team:'sales'},{key:'quote_sent',label:'Quote sent',team:'sales'},
 {key:'negotiating',label:'Negotiating',team:'sales'},{key:'payment_pending',label:'Payment pending',team:'sales'},{key:'won',label:'Won',team:'sales'},{key:'lost',label:'Lost',team:'sales'}]);
/** Leads saved at the retired Follow-up stage read as Negotiating. */
const LEGACY_STAGES=Object.freeze({follow_up:'negotiating'});
export const ORDER_STAGES=Object.freeze([
 {key:'paid',label:'Paid',team:'support'},{key:'support_confirming',label:'Support confirming',team:'support'},{key:'buying',label:'Buying/sourcing',team:'buying'},
 {key:'ready_to_ship',label:'Ready to ship',team:'shipping'},{key:'shipped',label:'Shipped',team:'shipping'},{key:'delivered',label:'Delivered',team:'shipping'}]);
export const RECORD_TAGS=Object.freeze([
 {key:'called_customer',label:'Called customer'},{key:'payment_link_sent',label:'Payment link sent'},{key:'vin_requested',label:'VIN requested'},
 {key:'quote_sent',label:'Quote sent'},{key:'tracking_added',label:'Tracking added'},
 // Call outcomes, so the team can see at a glance what happened on the last call.
 {key:'voicemail_left',label:'Voicemail left'},{key:'no_answer',label:'No answer'},{key:'call_back_requested',label:'Call back requested'},
 {key:'customer_will_call',label:'Customer will call us'},{key:'price_too_high',label:'Price too high'},{key:'not_interested',label:'Not interested'}]);
/** Built-in tags plus the active tags a manager or admin created (worktools-schema.sql). */
export async function tagOptions(env){
 const custom=await optional(env?.OPS,'SELECT key,label FROM ops_custom_tags WHERE active=1 ORDER BY created_at,key LIMIT 60')||[];
 return [...RECORD_TAGS,...custom.map(row=>({key:String(row.key),label:String(row.label),custom:true}))];
}
const CUSTOM_TAG_LIMIT=40;
/** Managers and admins add their own tags or statuses (for example "Waiting for photos"), or archive them. */
export async function mutateTagOptions(env,user,input,{verifySession}={}){
 actor(user);if(rank(user)<3)issue('Only managers and admins can create tags.',403,'PIPELINE_FORBIDDEN');
 fields(input,['requestId','action','label','key']);identifier(input.requestId);
 await verify(user,verifySession);
 const time=new Date().toISOString();
 if(input.action==='archive'){
  const key=typeof input.key==='string'&&/^c_[a-z0-9_]{1,40}$/.test(input.key)?input.key:issue('Choose a tag you created.');
  try{await env.OPS.batch([env.OPS.prepare('UPDATE ops_custom_tags SET active=0,updated_at=? WHERE key=? AND active=1').bind(time,key),audit(env,user,'pipeline_tag_archived','','',key,`Tag archived: ${key}.`,time,'1=1',[])]);}catch(error){storage(error);}
  return {ok:true,options:await tagOptions(env)};
 }
 if(input.action!=='create')issue('Choose create or archive.');
 const label=typeof input.label==='string'?input.label.replace(/\s+/g,' ').trim():'';
 if(label.length<2||label.length>40||/[<>\u0000-\u001f]/.test(label))issue('Name the tag in 2 to 40 characters.');
 if(containsCardNumber([label]))issue('A tag cannot contain a card number.');
 const options=await tagOptions(env);
 if(options.some(tag=>tag.label.toLowerCase()===label.toLowerCase()))issue('That tag already exists.',409,'PIPELINE_CONFLICT');
 if(options.filter(tag=>tag.custom).length>=CUSTOM_TAG_LIMIT)issue(`You can have up to ${CUSTOM_TAG_LIMIT} of your own tags. Archive one first.`,409,'PIPELINE_CONFLICT');
 const key='c_'+(label.toLowerCase().replace(/[^a-z0-9]+/g,'_').replace(/^_|_$/g,'').slice(0,30)||'tag')+'_'+crypto.randomUUID().slice(0,6);
 try{await env.OPS.batch([env.OPS.prepare('INSERT INTO ops_custom_tags(key,label,active,created_by,created_at,updated_at) VALUES(?,?,1,?,?,?)').bind(key,label,user.id,time,time),audit(env,user,'pipeline_tag_created','','','saved',`Tag created: ${label}.`,time,'1=1',[])]);}catch(error){storage(error);}
 return {ok:true,key,options:await tagOptions(env)};
}
export const SUGGESTION_NOTICE='AI suggestion — review before using';
/** When an order advances out of a team's step, it lands on the next team's first stage. */
const ORDER_ADVANCE={support:'buying',buying:'ready_to_ship',shipping:'delivered'};
const SYSTEM={id:'system',name:'Pipeline automation',role:'admin'};
const STORAGE_MESSAGE='Pipeline storage is unavailable. Apply pipeline-schema.sql to the operations database.';

function issue(message,status=400,code='PIPELINE_INVALID_REQUEST'){const error=new Error(message);error.status=status;error.code=code;error.pipeline=true;throw error;}
function actor(user){if(!user||typeof user.id!=='string'||!user.id||user.id.length>200)issue('Sign in to use the record pipeline.',401,'PIPELINE_UNAUTHORIZED');if(rank(user)<1)issue('Your account cannot use the record pipeline.',403,'PIPELINE_FORBIDDEN');}
function object(value){return value&&typeof value==='object'&&!Array.isArray(value);}
function fields(value,allowed){if(!object(value)||Object.keys(value).some(key=>!allowed.includes(key)))issue('This request contains unsupported fields.');}
function identifier(value){if(typeof value!=='string'||!UUID.test(value))issue('A valid request reference is required.');return value.toLowerCase();}
function revisionValue(value){if(!Number.isSafeInteger(value)||value<0||value>=2147483647)issue('Reload the current revision before saving.');return value;}
export function moduleKey(value){if(!PIPELINE_MODULES.includes(value))issue('The pipeline is available for leads and orders only.',404,'PIPELINE_NOT_FOUND');return value;}
export function recordKey(value){if(typeof value!=='string'||!value||value.length>200||/[\u0000-\u001f]/.test(value))issue('Choose a valid record reference.');return value;}
export function stagesFor(module){return module==='orders'?ORDER_STAGES:LEAD_STAGES;}
export function stageInfo(module,key){return stagesFor(module).find(stage=>stage.key===key)||null;}
function storage(error){if(error?.pipeline)throw error;issue(STORAGE_MESSAGE,503,'PIPELINE_STORAGE_UNAVAILABLE');}
async function first(env,sql,params=[]){try{if(typeof env?.OPS?.prepare!=='function')throw 0;return await env.OPS.prepare(sql).bind(...params).first();}catch(error){storage(error);}}
async function all(env,sql,params=[]){try{if(typeof env?.OPS?.prepare!=='function')throw 0;return (await env.OPS.prepare(sql).bind(...params).all()).results||[];}catch(error){storage(error);}}
/** Optional sources degrade to null instead of failing the view. */
async function optional(db,sql,params=[]){try{if(typeof db?.prepare!=='function')return null;return (await db.prepare(sql).bind(...params).all()).results||[];}catch{return null;}}
async function optionalOne(db,sql,params=[]){const rows=await optional(db,sql,params);return rows?rows[0]||null:null;}
async function verify(user,verifySession){
 if(typeof verifySession!=='function')issue('Your current sign-in must be verified before saving.',401,'PIPELINE_SESSION_CHANGED');
 const current=await verifySession();actor(current);
 if(current.id!==user.id||current.role!==user.role)issue('Your account or role changed. Reload before saving.',403,'PIPELINE_SESSION_CHANGED');
}
function audit(env,user,action,module,recordId,outcome,detail,time,guard,params){
 return env.OPS.prepare(`INSERT INTO events(id,actor_id,actor_name,actor_role,action,module,record_id,outcome,detail,created_at) SELECT ?,?,?,?,?,?,?,?,?,? WHERE ${guard}`)
  .bind(crypto.randomUUID(),user.id,String(user.name||'').slice(0,200),user.role,action,module,recordId,outcome,String(detail).slice(0,4000),time,...params);
}
function present(value){return value!==null&&value!==undefined&&String(value).trim()!=='';}
function label(team){return TEAM_LABELS[team]||team;}

/* ---------- deterministic checks ---------- */
function luhn(digits){let sum=0,double=false;for(let i=digits.length-1;i>=0;i--){let d=digits.charCodeAt(i)-48;if(double){d*=2;if(d>9)d-=9;}sum+=d;double=!double;}return sum%10===0;}
/** True when any text holds a 13–19 digit sequence (spaces or dashes allowed) that passes the Luhn check. */
export function containsCardNumber(texts){
 for(const text of texts||[]){if(typeof text!=='string')continue;for(const match of text.matchAll(/(?:\d[ -]?){12,18}\d/g)){const digits=match[0].replace(/\D/g,'');if(digits.length>=13&&digits.length<=19&&!/^(\d)\1+$/.test(digits)&&luhn(digits))return true;}}
 return false;
}
/** Largest discount percentage mentioned in the texts, or null. */
export function mentionedDiscount(texts){
 let max=null;for(const text of texts||[]){if(typeof text!=='string')continue;for(const match of text.matchAll(/(\d{1,3}(?:\.\d+)?)\s*%\s*(?:off|discount)|discount\D{0,15}?(\d{1,3}(?:\.\d+)?)\s*%/gi)){const value=Number(match[1]??match[2]);if(Number.isFinite(value)&&value<=100)max=max===null?value:Math.max(max,value);}}
 return max;
}
/** Runs enabled work rules that apply to the moving team plus built-in data checks. Findings never contain matched text. */
/** `canOverridePayment` is true only for a manager of the owning team or an administrator. For everyone else an
 * unpaid source order is a hard block: an agent must not move an unpaid order into the paid workflow. */
export function runPrechecks({module,fromStage,toStage,ownerTeam,targetTeam,facts={},rules=[],texts=[],now=Date.now(),canOverridePayment=false}){
 const findings=[],teams=new Set([ownerTeam,targetTeam].filter(Boolean));
 for(const rule of rules){
  if(Number(rule.enabled)!==1||!(rule.team==='all'||teams.has(rule.team)))continue;
  if(rule.check_kind==='no_card_numbers'&&containsCardNumber(texts))findings.push({code:'card_number_in_notes',severity:'block',ruleId:rule.id,message:'A payment card number pattern was found in this record\'s notes, messages or follow-ups. Remove it before moving the record.'});
  if(rule.check_kind==='lead_response_minutes'&&module==='leads'&&fromStage==='new'&&toStage&&toStage!=='new'&&Number(rule.threshold)>0&&facts.createdAt&&now-Date.parse(facts.createdAt)>Number(rule.threshold)*60000)findings.push({code:'lead_response_late',severity:'warning',ruleId:rule.id,message:`The first response came more than ${Number(rule.threshold)} minutes after this lead arrived.`});
  if(rule.check_kind==='discount_approval_percent'&&rule.threshold!==null&&rule.threshold!==undefined){const discount=mentionedDiscount(texts);if(discount!==null&&discount>Number(rule.threshold))findings.push({code:'discount_over_limit',severity:'warning',ruleId:rule.id,message:`A discount above ${Number(rule.threshold)}% is mentioned. Get manager approval before offering it.`});}
 }
 if(module==='leads'&&['quote_sent','won'].includes(toStage)){
  if(!facts.hasVin)findings.push({code:'vin_missing',severity:'warning',ruleId:null,message:'No VIN has been received. Request the VIN to confirm fitment before quoting.'});
  if(!facts.hasZip)findings.push({code:'zip_missing',severity:'warning',ruleId:null,message:'No delivery ZIP code is on the lead. Shipping cost cannot be confirmed.'});
 }
 if(module==='orders'&&['shipped','delivered'].includes(toStage)&&!facts.hasTracking)findings.push({code:'tracking_missing',severity:'warning',ruleId:null,message:'No tracking number is recorded on the order.'});
 if(module==='orders'&&toStage&&!facts.paid)findings.push(canOverridePayment?{code:'payment_not_confirmed',severity:'warning',ruleId:null,message:'The source order is not marked as paid.'}:{code:'payment_not_confirmed',severity:'block',ruleId:null,message:'The source order is not marked as paid. Only a team manager or an administrator can move an unpaid order.'});
 return {outcome:findings.some(item=>item.severity==='block')?'block':findings.length?'warning':'pass',findings};
}
export function missingDetails(module,facts={},stage=null){
 const missing=[];
 if(module==='leads'){
  if(!facts.hasVin)missing.push('VIN not received');
  if(!facts.hasZip)missing.push('No delivery ZIP');
  if(!facts.make||!facts.model||!facts.year)missing.push('Vehicle year, make or model incomplete');
  if(!facts.partType&&!facts.partDescription)missing.push('Part not described');
 }else{
  if(!facts.paid)missing.push('Payment not confirmed on the source order');
  if(!facts.hasPostal)missing.push('No delivery postal code');
  if(['ready_to_ship','shipped','delivered'].includes(stage)&&!facts.hasTracking)missing.push('No tracking number');
 }
 return missing;
}
const NEXT_ACTIONS={
 leads:{new:'Call or email the customer now and confirm the part and vehicle.',contacted:'Confirm the VIN and delivery ZIP, then prepare a quote.',quote_sent:'Follow up on the quote and answer questions.',negotiating:'Agree the price and terms with the customer. Keep any discount within the approved limit.',payment_pending:'Send the payment link and confirm when the customer has paid.',won:'Confirm the order details with the customer, then hand over to Buying.',lost:'Record why the lead was lost and close it.'},
 orders:{none:'Wait for payment confirmation before working this order.',paid:'Confirm fitment and the delivery address with the customer.',support_confirming:'When the customer has confirmed the details, move the order to Buying/sourcing.',buying:'Source the part and confirm supplier cost and lead time.',ready_to_ship:'Book shipping and add the tracking number.',shipped:'Share tracking with the customer and watch the delivery.',delivered:'Confirm the customer received the part and close the order.'}
};
const DRAFTS={
 leads:{new:'Hi, thanks for your request. Could you confirm your VIN so we can check exact fitment?',contacted:'Thanks for confirming. Could you share your delivery ZIP code so we can include shipping in your quote?',quote_sent:'Just checking in on the quote we sent. Happy to answer any questions.',negotiating:'Thanks for getting back to us. Here is what we can do on the price for your part.',payment_pending:'Here is your secure payment link. We will start on your order as soon as payment is confirmed.',won:'Thank you for your order. Our support team will confirm the details with you shortly.',lost:'Thanks for considering us. Let us know if we can help in the future.'},
 orders:{none:'Thank you for your order. We will be in touch once payment is confirmed.',paid:'Thank you for your order. Could you confirm the delivery address and vehicle details?',support_confirming:'Thanks for confirming. We are now sourcing your part.',buying:'Your part is being sourced. We will update you as soon as it is ready to ship.',ready_to_ship:'Your part is ready and will ship shortly. We will send tracking details.',shipped:'Your part has shipped. You can follow it with the tracking number we sent.',delivered:'Your part has been delivered. Please let us know if you need anything else.'}
};
export function nextActionFor(module,stage,missing=[]){
 const base=NEXT_ACTIONS[module][stage||'none']||NEXT_ACTIONS[module][module==='leads'?'new':'none'];
 if(module==='leads'&&missing.includes('VIN not received')&&['new','contacted','quote_sent','negotiating'].includes(stage))return 'Request the VIN before quoting. '+base;
 return base;
}
export function draftFor(module,stage){return DRAFTS[module][stage||'none']||DRAFTS[module][module==='leads'?'new':'none'];}
function keyword(value){const word=String(value||'').toLowerCase().replace(/[^a-z0-9 ]+/g,' ').split(/\s+/).find(part=>part.length>=3);return word||'';}

/* ---------- handoff chain ---------- */
/** Desired step statuses when the work moves to `targetTeam`. `complete` finishes every step; `stop` leaves done steps and parks the rest. */
export function chainPlan(steps,targetTeam,{complete=false,stop=false}={}){
 const target=CHAIN.indexOf(targetTeam)+1;
 return CHAIN.map((team,index)=>{
  const position=index+1,current=(steps||[]).find(step=>step.team===team)||null;let status;
  if(stop)status=current?.status==='done'?'done':'waiting';
  else if(complete||position<target)status='done';
  else if(position===target)status=current&&['queued','assigned'].includes(current.status)?current.status:'queued';
  else status='waiting';
  return {team,position,status,current};
 });
}
function activeStep(steps){return (steps||[]).find(step=>step.status==='queued'||step.status==='assigned')||null;}
function stepId(module,recordId,team){return `${module}:${team}:${recordId}`;}

/** Picks the available, non-manager team member with the fewest assigned steps (then the longest wait). */
async function pickCandidate(env,team,time,staff){
 const rows=await optional(env.OPS,`SELECT m.user_id FROM ops_team_members m JOIN ops_work_availability a ON a.user_id=m.user_id WHERE m.team=? AND m.is_manager=0 AND a.available=1 AND a.lease_expires_at>? AND EXISTS(SELECT 1 FROM ops_work_routing_config c WHERE c.id=1 AND c.enabled=1) ORDER BY (SELECT COUNT(*) FROM ops_handoff_steps s WHERE s.assigned_to=m.user_id AND s.status='assigned') ASC,COALESCE((SELECT MAX(s.assigned_at) FROM ops_handoff_steps s WHERE s.assigned_to=m.user_id),'') ASC,m.user_id ASC LIMIT 20`,[team,time]);
 const full=await atLimit(env,(rows||[]).map(row=>row.user_id));
 for(const row of rows||[]){if(full.has(row.user_id))continue;const person=(staff||[]).find(item=>item.id===row.user_id&&Number(item.is_active)===1);if(person)return {id:person.id,name:String(person.name||'Team member').slice(0,200)};}
 return null;
}
const AVAILABLE_GUARD='EXISTS(SELECT 1 FROM ops_work_availability WHERE user_id=? AND available=1 AND lease_expires_at>?) AND EXISTS(SELECT 1 FROM ops_team_members WHERE user_id=? AND team=?)';

/* ---------- context, permissions and view ---------- */
async function recordFacts(env,module,id,record){
 const manual=isManualRecordId(id);
 if(module==='leads'){
  const row=manual?null:await optionalOne(sourceDb(env,'parts_requests'),"SELECT (vin IS NOT NULL AND trim(vin)<>'') AS has_vin,(zip IS NOT NULL AND trim(zip)<>'') AS has_zip,make,model,year,part_type,category,part_description,created_at FROM parts_requests WHERE id=?",[id]);
  const source=row||record||{};
  return {hasVin:row?Number(row.has_vin)===1:present(record?.vin),hasZip:row?Number(row.has_zip)===1:present(record?.zip||record?.postal_code),make:String(source.make||'').slice(0,60),model:String(source.model||'').slice(0,60),year:String(source.year||'').slice(0,8),partType:String(source.part_type||source.category||'').slice(0,80),partDescription:String(source.part_description||'').slice(0,500),createdAt:isoTime(String(source.created_at||''))};
 }
 const row=manual?null:await optionalOne(sourceDb(env,'orders'),"SELECT (tracking_number IS NOT NULL AND trim(tracking_number)<>'') AS has_tracking,(ship_postal IS NOT NULL AND trim(ship_postal)<>'') AS has_postal,payment_status,paid_at,created_at FROM orders WHERE id=?",[id]);
 const items=manual?[]:(await optional(sourceDb(env,'order_items'),'SELECT name FROM order_items WHERE order_id=? ORDER BY id LIMIT 10',[id])||[]).map(item=>String(item.name||'').slice(0,160)).filter(Boolean);
 const source=row||record||{};
 return {hasTracking:row?Number(row.has_tracking)===1:present(record?.tracking_number),hasPostal:row?Number(row.has_postal)===1:present(record?.ship_postal||record?.postal_code),paid:String(source.payment_status||'').toLowerCase()==='paid'||present(source.paid_at),items,createdAt:isoTime(String(source.created_at||''))};
}
function defaultStage(module,record,facts){
 if(module==='leads')return String(record?.status||'').toLowerCase()==='quoted'?'quote_sent':'new';
 return facts.paid?'paid':null;
}
async function loadContext(env,user,module,id,record){
 const [stageRow,tagRow,steps,memberRows,facts]=await Promise.all([
  first(env,'SELECT * FROM ops_record_stages WHERE module=? AND record_id=?',[module,id]),
  first(env,'SELECT * FROM ops_record_tags WHERE module=? AND record_id=?',[module,id]),
  all(env,'SELECT * FROM ops_handoff_steps WHERE module=? AND record_id=? ORDER BY position',[module,id]),
  user.id==='system'?[]:all(env,'SELECT user_id,team,is_manager FROM ops_team_members WHERE user_id=?',[user.id]),
  recordFacts(env,module,id,record)
 ]);
 const stage=LEGACY_STAGES[stageRow?.stage]||stageRow?.stage||defaultStage(module,record,facts),active=activeStep(steps);
 const ownerTeam=active?.team||(stage?stageInfo(module,stage).team:'sales');
 const ownerId=active?String(active.assigned_to||''):String(record?.workflow_assigned_to||'');
 return {module,id,record,stageRow,tagRow,steps,stage,revision:stageRow?Number(stageRow.revision):0,active,ownerTeam,ownerId,scope:teamScope(user,memberRows),facts,derived:!stageRow};
}
/** Agents act only on their own team's step (and only when it is theirs or unassigned); team managers and admins can override. */
export function permissions(ctx,user){
 const {scope,ownerTeam,ownerId,module,stage,active}=ctx;
 const manager=scope.admin||scope.managed.includes(ownerTeam),member=scope.teams.includes(ownerTeam),mine=!ownerId||ownerId===user.id;
 const canAct=manager||(member&&mine),next=CHAIN[CHAIN.indexOf(ownerTeam)+1]||null;
 const stages=stagesFor(module).map(item=>({...item,allowed:item.key!==stage&&(manager||(canAct&&(item.team===ownerTeam||item.team===next)))}));
 return {manager,member,canAct,stages,canAdvance:!!active&&canAct,canReassign:!!active&&manager,canTag:true,canOverridePayment:manager||rank(user)>=3};
}
async function precheckSources(env,module,id){
 const [rules,notes,messages,followups]=await Promise.all([
  optional(env.OPS,'SELECT id,team,check_kind,threshold,enabled FROM ops_work_rules WHERE enabled=1',[]),
  optional(env.OPS,"SELECT detail FROM events WHERE module=? AND record_id=? AND action IN ('note_added','workflow_status_changed') ORDER BY created_at DESC LIMIT 50",[module,id]),
  optional(env.OPS,'SELECT body FROM ops_record_messages WHERE module=? AND record_id=? ORDER BY created_at DESC LIMIT 50',[module,id]),
  optional(env.OPS,'SELECT title,note FROM ops_crm_followups WHERE module=? AND record_id=? ORDER BY updated_at DESC LIMIT 50',[module,id])
 ]);
 return {rules:rules||[],texts:[...(notes||[]).map(row=>row.detail),...(messages||[]).map(row=>row.body),...(followups||[]).flatMap(row=>[row.title,row.note])]};
}
async function priceHint(env,module,facts){
 if(module!=='leads')return null;
 const part=keyword(facts.partType)||keyword(facts.partDescription);if(!part)return {available:false,reason:'No part type is recorded on this lead.'};
 const make=keyword(facts.make);
 const query=terms=>optional(sourceDb(env,'orders'),`SELECT oi.unit_cents FROM order_items oi JOIN orders o ON o.id=oi.order_id WHERE (o.payment_status='paid' OR o.paid_at IS NOT NULL) AND oi.unit_cents>0 ${terms.map(()=>'AND lower(oi.name) LIKE ?').join(' ')} ORDER BY o.created_at DESC LIMIT 50`,terms.map(term=>'%'+term+'%'));
 let basis=make?`${part} + ${make}`:part,values=make?await query([part,make]):[];
 if(values&&!values.length&&make){basis=part;values=await query([part]);}
 if(values===null)return {available:false,reason:'Past order data is unavailable.'};
 if(!values.length)return {available:false,reason:'No past paid orders with a comparable item were found.'};
 const cents=values.map(row=>Number(row.unit_cents)).filter(Number.isFinite).sort((a,b)=>a-b),middle=Math.floor(cents.length/2);
 return {available:true,count:cents.length,lowCents:cents[0],medianCents:cents.length%2?cents[middle]:Math.round((cents[middle-1]+cents[middle])/2),highCents:cents[cents.length-1],currency:'USD',basis:`${cents.length} past paid order item${cents.length===1?'':'s'} matching “${basis}”`};
}
/** Supplier offers the team saved on this record (from Car-Part.com searches done by hand), lowest first. */
async function savedOffers(env,module,id){
 const rows=await optional(env.OPS,"SELECT seller,price_cents,miles,grade FROM ops_part_prices WHERE module=? AND record_id=? AND status='active' ORDER BY price_cents,created_at LIMIT 50",[module,id]);
 if(rows===null)return null;
 return {count:rows.length,lowCents:rows.length?Number(rows[0].price_cents):null,offers:rows.slice(0,3).map(row=>({seller:String(row.seller).slice(0,120),priceCents:Number(row.price_cents),miles:row.miles===null?null:Number(row.miles),grade:String(row.grade||'').slice(0,40)}))};
}
function firstLine(value){return String(value||'').split(/\r?\n/).map(line=>line.trim()).find(Boolean)?.slice(0,400)||'';}
/** AI teams a suggestion card may use for this record and account: the owning team's assistant, then the module fallback. */
function pipelineAiTeams(module,team,user){
 const preferred={sales:'sales',support:'support',buying:'buying',shipping:'orders'}[team],fallback=module==='leads'?'sales':'orders';
 return [...new Set([preferred,fallback])].filter(key=>{const item=AI_TEAMS.find(entry=>entry.key===key);return !!item&&item.modules.includes(module)&&rank(user)>=item.minRole;});
}
/** The same rule as the assistant job routes: managers and administrators see every analysis; everyone else sees
 * their own requests and automatic analyses only. A card's own pipeline analysis (queued by requestSuggestion from the
 * fixed instruction and presence-flag snapshot, never free text) is shared with everyone who can open the record.
 * Jobs must belong to this record and one of the pipeline's AI teams, and a manual record's analysis is shown below
 * manager level only while the record is assigned to the viewer. */
async function suggestionJobVisible(env,user,ctx,job,{pipelineOwned=false}={}){
 if(!job||job.module!==ctx.module||String(job.record_id??job.recordId)!==String(ctx.id))return false;
 if(!pipelineAiTeams(ctx.module,ctx.ownerTeam,user).includes(job.team))return false;
 if(rank(user)>=3)return true;
 if(!pipelineOwned&&String(job.owner_id??job.ownerId)!==user.id&&!Number(job.automatic))return false;
 if(isManualRecordId(ctx.id)){const state=await optionalOne(env.OPS,'SELECT assigned_to FROM record_state WHERE module=? AND record_id=?',[ctx.module,ctx.id]);if(state?.assigned_to!==user.id)return false;}
 return true;
}
async function suggestionView(env,user,ctx){
 const missing=missingDetails(ctx.module,ctx.facts,ctx.stage),stageKey=ctx.stage||'none';
 const offers=await savedOffers(env,ctx.module,ctx.id);
 const view={notice:SUGGESTION_NOTICE,stage:stageKey,stageRevision:ctx.revision,team:ctx.ownerTeam,missing,nextAction:{text:nextActionFor(ctx.module,ctx.stage,missing),source:'rules'},draft:{text:draftFor(ctx.module,ctx.stage),source:'template'},priceHint:await priceHint(env,ctx.module,ctx.facts),availability:offers,ai:{status:'not_requested',jobId:null}};
 if(offers&&!offers.count)view.nextAction={text:'Search Car-Part.com for this part and save the best offers so the team can see availability. '+view.nextAction.text,source:'rules'};
 const row=await optionalOne(env.OPS,'SELECT status,job_id FROM ops_record_suggestions WHERE module=? AND record_id=? AND stage=? AND stage_revision=?',[ctx.module,ctx.id,stageKey,ctx.revision]);
 if(!row)return view;
 view.ai={status:row.status==='linked'?'queued':row.status,jobId:row.job_id||null};
 if(row.job_id){
  let job=null;try{job=await getJob(env,row.job_id,user);}catch{job=null;}
  // A card linked by someone else (or before an assignment change) never reveals an analysis this account cannot open.
  if(job&&!await suggestionJobVisible(env,user,ctx,job,{pipelineOwned:row.status!=='linked'})){job=null;view.ai.jobId=null;}
  if(job){view.ai.status=job.status;
   // Model output is brand-filtered here as in the assistants: outside company names never reach the card.
   if(job.status==='completed'&&job.result){const result=job.result,clean=value=>brandClean(env,value);view.ai.summary=clean(String(result.summary||'').slice(0,1000));view.ai.suggestions=(Array.isArray(result.suggestions)?result.suggestions:[]).slice(0,3).map(item=>clean(String(item).slice(0,400)));if(view.ai.suggestions[0])view.nextAction={text:view.ai.suggestions[0],source:'ai'};const line=clean(firstLine(result.draft));if(line)view.draft={text:line,source:'ai'};}
   else if(job.status==='completed')view.ai.status='unavailable';
   if(job.status==='failed')view.ai.error='The AI could not produce a suggestion. The rule-based suggestion is shown.';
   if(job.error_code==='AI_DAILY_LIMIT')view.ai.status='budget';
  }else view.ai.status='unavailable';
 }
 return view;
}
async function teamCard(env,ctx,staff){
 const members=await all(env,'SELECT user_id,is_manager FROM ops_team_members WHERE team=? ORDER BY is_manager DESC,user_id',[ctx.ownerTeam]);
 const ids=[...new Set([...members.map(row=>row.user_id),ctx.ownerId].filter(Boolean))];
 const presence=ids.length?await optional(env.OPS,`SELECT user_id,heartbeat_at,lease_expires_at FROM ops_staff_presence WHERE user_id IN (${ids.map(()=>'?').join(',')})`,ids):[];
 const time=new Date().toISOString(),seen=new Map((presence||[]).map(row=>[row.user_id,row]));
 const person=id=>{const user=(staff||[]).find(item=>item.id===id),entry=seen.get(id);return {id,name:String(user?.name||'Team member').slice(0,200),active:Number(user?.is_active)===1,online:presence===null?null:!!entry&&entry.lease_expires_at>time,lastSeenAt:entry?.heartbeat_at||null};};
 return {team:ctx.ownerTeam,teamLabel:label(ctx.ownerTeam),owner:ctx.ownerId?person(ctx.ownerId):null,ownerSource:ctx.active?'handoff':'record',presenceReady:presence!==null,members:members.map(row=>({...person(row.user_id),isManager:Number(row.is_manager)===1})).filter(row=>row.active)};
}
async function buildView(env,user,ctx,{suggestion=true}={}){
 const staff=await staffList(env).catch(()=>[]),perms=permissions(ctx,user);
 let tags=[];try{tags=JSON.parse(ctx.tagRow?.tags_json||'[]');}catch{tags=[];}
 const options=await tagOptions(env);
 return {
  module:ctx.module,recordId:ctx.id,
  stage:{key:ctx.stage,label:stageInfo(ctx.module,ctx.stage)?.label||'Not started',team:ctx.stage?stageInfo(ctx.module,ctx.stage).team:null,revision:ctx.revision,derived:ctx.derived,updatedAt:ctx.stageRow?.updated_at||null,updatedBy:ctx.stageRow?.updated_name||null},
  stages:perms.stages,ownerTeam:ctx.ownerTeam,ownerTeamLabel:label(ctx.ownerTeam),
  permissions:{canAct:perms.canAct,isManager:perms.manager,canAdvance:perms.canAdvance,canReassign:perms.canReassign,canTag:perms.canTag},
  chain:{active:ctx.active?ctx.active.team:null,started:ctx.steps.length>0,steps:CHAIN.map((team,index)=>{const step=ctx.steps.find(row=>row.team===team);return {team,teamLabel:label(team),position:index+1,status:step?.status||'not_started',assignedTo:step?.assigned_to||null,assignedName:step?.assigned_name||null,assignedAt:step?.assigned_at||null,completedAt:step?.completed_at||null};})},
  assignment:await teamCard(env,ctx,staff),
  tags:{selected:Array.isArray(tags)?tags.filter(tag=>options.some(item=>item.key===tag)):[],revision:ctx.tagRow?Number(ctx.tagRow.revision):0,options,canManage:rank(user)>=3},
  vehicle:ctx.module==='leads'?{year:ctx.facts.year||'',make:ctx.facts.make||'',model:ctx.facts.model||'',part:ctx.facts.partType||ctx.facts.partDescription||''}:{items:(ctx.facts.items||[]).slice(0,5)},
  suggestion:suggestion?await suggestionView(env,user,ctx):null,
  approval:ctx.module==='leads'?{pending:approvalView(await pendingRequest(env,ctx.module,ctx.id)),stages:APPROVAL_STAGES,needed:!perms.manager}:null
 };
}
export function pipelineMeta(user){return {canRead:rank(user)>=1,modules:[...PIPELINE_MODULES],leadStages:LEAD_STAGES,orderStages:ORDER_STAGES,tags:RECORD_TAGS,notice:SUGGESTION_NOTICE};}
export async function getPipelineRecord(env,user,module,id){
 actor(user);module=moduleKey(module);id=recordKey(id);
 const record=await readRecord(env,user,module,id);
 return buildView(env,user,await loadContext(env,user,module,id,record));
}

/* ---------- stage changes and the handoff chain ---------- */
function resolveChange(ctx,perms,input){
 const {module,stage,active,steps}=ctx;
 if(input.action==='set_stage'){
  const target=stageInfo(module,input.stage);if(!target)issue('Choose a valid stage.');
  if(target.key===stage)issue('The record is already at this stage.',409,'PIPELINE_CONFLICT');
  if(!perms.stages.find(item=>item.key===target.key)?.allowed)issue('Only your own team\'s step can be advanced. Ask a team manager to override.',403,'PIPELINE_FORBIDDEN');
  let plan=null;
  if(module==='leads'){if(target.key==='won')plan=chainPlan(steps,'support');else if(steps.length)plan=chainPlan(steps,null,{stop:true});}
  else plan=chainPlan(steps,target.team,{complete:target.key==='delivered'});
  return {action:'set_stage',toStage:target.key,targetTeam:module==='leads'&&target.key==='won'?'support':target.team,plan};
 }
 if(input.action==='advance_step'){
  if(!active)issue('There is no active handoff step on this record.',409,'PIPELINE_CONFLICT');
  if(!perms.canAdvance)issue('Only your own team\'s step can be advanced. Ask a team manager to override.',403,'PIPELINE_FORBIDDEN');
  const next=CHAIN[CHAIN.indexOf(active.team)+1]||null;
  if(module==='orders'){const toStage=ORDER_ADVANCE[active.team];if(!toStage)issue('This step cannot be advanced.',409,'PIPELINE_CONFLICT');const target=stageInfo(module,toStage);return {action:'advance_step',toStage,targetTeam:target.team,plan:chainPlan(steps,target.team,{complete:toStage==='delivered'})};}
  return {action:'advance_step',toStage:stage,targetTeam:next||active.team,plan:next?chainPlan(steps,next):chainPlan(steps,null,{complete:true})};
 }
 if(input.action==='reassign_step'){
  if(!active)issue('There is no active handoff step to reassign.',409,'PIPELINE_CONFLICT');
  if(!perms.canReassign)issue('Only a manager of this team or an administrator can reassign this step.',403,'PIPELINE_FORBIDDEN');
  return {action:'reassign_step',toStage:stage,targetTeam:active.team,plan:chainPlan(steps,active.team)};
 }
 issue('Choose a valid pipeline action.');
}
function ownerAfter(module,toStage,plan){const next=(plan||[]).find(step=>step.status==='queued'||step.status==='assigned');return next?.team||(toStage?stageInfo(module,toStage).team:'sales');}
/** Builds one atomic batch. Every statement after the stage write is guarded on that write having happened. */
function changeStatements(env,user,ctx,change,{requestId,expected,time,precheck,acknowledged,candidate,reassignTo}){
 const {module,id}=ctx,next=expected+1,guard='EXISTS(SELECT 1 FROM ops_record_stages WHERE module=? AND record_id=? AND revision=? AND last_request_id=?)',gp=[module,id,next,requestId];
 const owner=ownerAfter(module,change.toStage,change.plan),statements=[];
 statements.push(env.OPS.prepare(`INSERT INTO ops_record_stages(module,record_id,stage,team,revision,last_request_id,updated_by,updated_name,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?) ON CONFLICT(module,record_id) DO UPDATE SET stage=excluded.stage,team=excluded.team,revision=excluded.revision,last_request_id=excluded.last_request_id,updated_by=excluded.updated_by,updated_name=excluded.updated_name,updated_at=excluded.updated_at WHERE ops_record_stages.revision=?`)
  .bind(module,id,change.toStage,owner,next,requestId,user.id,String(user.name||'').slice(0,200),time,time,expected));
 if(precheck)statements.push(env.OPS.prepare(`INSERT OR IGNORE INTO ops_stage_prechecks(id,request_id,module,record_id,actor_id,actor_role,team,action,from_stage,to_stage,outcome,applied,acknowledged,findings_json,created_at) SELECT ?,?,?,?,?,?,?,?,?,?,?,1,?,?,? WHERE ${guard}`)
  .bind(crypto.randomUUID(),requestId,module,id,user.id,user.role,ctx.ownerTeam,change.action,ctx.stage||'',change.toStage||'',precheck.outcome,acknowledged?1:0,JSON.stringify(precheck.findings),time,...gp));
 const from=stageInfo(module,ctx.stage)?.label||'Not started',to=stageInfo(module,change.toStage)?.label||'Not started';
 const summary=change.action==='set_stage'?`Stage: ${from} → ${to}.`:change.action==='advance_step'?`${label(ctx.ownerTeam)} step advanced. Stage: ${to}.`:`${label(ctx.ownerTeam)} step reassigned to ${reassignTo?.name||'a team member'}.`;
 statements.push(audit(env,user,change.action==='set_stage'?'pipeline_stage_changed':change.action==='advance_step'?'handoff_step_advanced':'handoff_step_reassigned',module,id,change.toStage||'none',summary+(precheck?` Pre-check: ${precheck.outcome}${precheck.outcome==='warning'?' (acknowledged)':''}.`:''),time,guard,gp));
 for(const step of change.plan||[]){
  const current=step.current,sid=stepId(module,id,step.team),insert=`INSERT INTO ops_handoff_steps(id,module,record_id,team,position,status,assigned_to,assigned_name,assigned_at,completed_by,completed_at,last_request_id,created_at,updated_at) SELECT ?,?,?,?,?,?,?,?,?,?,?,?,?,? WHERE ${guard} ON CONFLICT(id) DO UPDATE SET status=excluded.status,assigned_to=excluded.assigned_to,assigned_name=excluded.assigned_name,assigned_at=excluded.assigned_at,completed_by=excluded.completed_by,completed_at=excluded.completed_at,last_request_id=excluded.last_request_id,updated_at=excluded.updated_at`;
  if(step.status==='done'&&current?.status!=='done'){
   statements.push(env.OPS.prepare(insert).bind(sid,module,id,step.team,step.position,'done',current?.assigned_to||(step.team===ctx.ownerTeam?user.id:''),current?.assigned_name||(step.team===ctx.ownerTeam?String(user.name||'').slice(0,200):''),current?.assigned_at||null,user.id,time,requestId,time,time,...gp));
   if(current)statements.push(audit(env,user,'handoff_step_completed',module,id,step.team,`${label(step.team)} step marked done.`,time,guard,gp));
  }else if(step.status==='waiting'&&current&&current.status!=='waiting'){
   statements.push(env.OPS.prepare(insert).bind(sid,module,id,step.team,step.position,'waiting','','',null,'',null,requestId,time,time,...gp));
  }else if(step.status==='waiting'&&!current){
   statements.push(env.OPS.prepare(insert).bind(sid,module,id,step.team,step.position,'waiting','','',null,'',null,requestId,time,time,...gp));
  }else if(step.status==='queued'&&!(current&&['queued','assigned'].includes(current.status))){
   // A newly active step: queue it to the team (never overwriting a concurrent assignment), then try one available agent.
   statements.push(env.OPS.prepare(insert+" WHERE ops_handoff_steps.status IN ('waiting','done')").bind(sid,module,id,step.team,step.position,'queued','','',null,'',null,requestId,time,time,...gp));
   statements.push(audit(env,user,'handoff_step_queued',module,id,step.team,`Queued to the ${label(step.team)} team.`,time,`${guard} AND EXISTS(SELECT 1 FROM ops_handoff_steps WHERE id=? AND status='queued' AND last_request_id=?)`,[...gp,sid,requestId]));
   if(candidate&&candidate.team===step.team){
    statements.push(env.OPS.prepare(`UPDATE ops_handoff_steps SET status='assigned',assigned_to=?,assigned_name=?,assigned_at=?,updated_at=? WHERE id=? AND status='queued' AND last_request_id=? AND ${guard} AND ${AVAILABLE_GUARD}`)
     .bind(candidate.id,candidate.name,time,time,sid,requestId,...gp,candidate.id,time,candidate.id,step.team));
    statements.push(audit(env,user,'handoff_step_assigned',module,id,step.team,`Auto-assigned to ${candidate.name} (${label(step.team)} team).`,time,"EXISTS(SELECT 1 FROM ops_handoff_steps WHERE id=? AND status='assigned' AND assigned_to=? AND last_request_id=?)",[sid,candidate.id,requestId]));
   }
  }
 }
 if(reassignTo){
  const sid=stepId(module,id,ctx.active.team);
  statements.push(env.OPS.prepare(`UPDATE ops_handoff_steps SET status='assigned',assigned_to=?,assigned_name=?,assigned_at=?,last_request_id=?,updated_at=? WHERE id=? AND status IN ('queued','assigned') AND ${guard}`).bind(reassignTo.id,reassignTo.name,time,requestId,time,sid,...gp));
 }
 return statements;
}
function changeDetail(ctx,change){return {action:change.action,fromStage:ctx.stage,toStage:change.toStage,team:ctx.ownerTeam,targetTeam:change.targetTeam};}
async function recordRefusedPrecheck(env,user,ctx,change,precheck,requestId,acknowledged){
 const time=new Date().toISOString(),id=crypto.randomUUID();
 try{await env.OPS.batch([
  env.OPS.prepare('INSERT OR IGNORE INTO ops_stage_prechecks(id,request_id,module,record_id,actor_id,actor_role,team,action,from_stage,to_stage,outcome,applied,acknowledged,findings_json,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,0,?,?,?)')
   .bind(id,requestId,ctx.module,ctx.id,user.id,user.role,ctx.ownerTeam,change.action,ctx.stage||'',change.toStage||'',precheck.outcome,acknowledged?1:0,JSON.stringify(precheck.findings),time),
  audit(env,user,precheck.outcome==='block'?'pipeline_precheck_blocked':'pipeline_precheck_warned',ctx.module,ctx.id,precheck.outcome,`Change to ${stageInfo(ctx.module,change.toStage)?.label||'the next step'} was not applied: ${precheck.findings.map(item=>item.code).join(', ')}.`,time,'EXISTS(SELECT 1 FROM ops_stage_prechecks WHERE id=?)',[id])
 ]);}catch(error){storage(error);}
}
/** Pre-check preview for the UI. Read-only: nothing is recorded until the change is attempted. */
export async function previewPrecheck(env,user,module,id,{stage,action='set_stage'}={}){
 actor(user);module=moduleKey(module);id=recordKey(id);
 if(!['set_stage','advance_step'].includes(action))issue('Choose a valid pipeline action.');
 const record=await readRecord(env,user,module,id),ctx=await loadContext(env,user,module,id,record),perms=permissions(ctx,user);
 let change;try{change=resolveChange(ctx,perms,{action,stage});}catch(error){if(error?.pipeline&&[403,409].includes(error.status))return {allowed:false,reason:error.message,outcome:null,findings:[]};throw error;}
 const sources=await precheckSources(env,module,id);
 if(needsApproval(ctx,perms,change))return {allowed:true,needsApproval:true,toStage:change.toStage,targetTeam:change.targetTeam,outcome:'pass',findings:[],pending:approvalView(await pendingRequest(env,module,id))};
 return {allowed:true,...change&&{toStage:change.toStage,targetTeam:change.targetTeam},...runPrechecks({module,fromStage:ctx.stage,toStage:change.toStage,ownerTeam:ctx.ownerTeam,targetTeam:change.targetTeam,facts:ctx.facts,...sources,canOverridePayment:perms.canOverridePayment})};
}
export async function mutatePipeline(env,user,input,{verifySession}={}){
 actor(user);fields(input,['action','requestId','module','recordId','expectedRevision','stage','acknowledgeWarnings','userId']);
 if(!['set_stage','advance_step','reassign_step'].includes(input.action))issue('Choose a valid pipeline action.');
 const requestId=identifier(input.requestId),module=moduleKey(input.module),id=recordKey(input.recordId),expected=revisionValue(input.expectedRevision);
 if(input.acknowledgeWarnings!==undefined&&typeof input.acknowledgeWarnings!=='boolean')issue('Choose whether to acknowledge the warnings.');
 if(input.action==='set_stage'&&typeof input.stage!=='string')issue('Choose a valid stage.');
 if(input.action==='reassign_step'&&(typeof input.userId!=='string'||!input.userId||input.userId.length>200))issue('Choose a team member.');
 await verify(user,verifySession);
 const record=await readRecord(env,user,module,id);let ctx=await loadContext(env,user,module,id,record);
 if(ctx.stageRow&&ctx.stageRow.last_request_id===requestId&&Number(ctx.stageRow.revision)===expected+1)return {ok:true,applied:true,replayed:true,view:await buildView(env,user,ctx)};
 if(ctx.revision!==expected)issue('This record changed since you opened it. Reload and try again.',409,'PIPELINE_CONFLICT');
 const perms=permissions(ctx,user),change=resolveChange(ctx,perms,input);
 if(needsApproval(ctx,perms,change))return requestApproval(env,user,ctx,change,requestId);
 const time=new Date().toISOString(),staff=await staffList(env).catch(()=>[]);
 let reassignTo=null,precheck=null,candidate=null;const acknowledged=input.acknowledgeWarnings===true;
 if(change.action==='reassign_step'){
  const member=await first(env,'SELECT user_id FROM ops_team_members WHERE user_id=? AND team=?',[input.userId,ctx.active.team]),person=staff.find(item=>item.id===input.userId&&Number(item.is_active)===1);
  if(!member||!person)issue(`Choose an active member of the ${label(ctx.active.team)} team.`);
  reassignTo={id:person.id,name:String(person.name||'Team member').slice(0,200)};
 }else{
  const sources=await precheckSources(env,module,id);
  precheck=runPrechecks({module,fromStage:ctx.stage,toStage:change.toStage,ownerTeam:ctx.ownerTeam,targetTeam:change.targetTeam,facts:ctx.facts,...sources,canOverridePayment:perms.canOverridePayment});
  if(precheck.outcome==='block'||(precheck.outcome==='warning'&&!acknowledged)){await recordRefusedPrecheck(env,user,ctx,change,precheck,requestId,acknowledged);return {ok:false,applied:false,reason:precheck.outcome==='block'?'blocked':'needs_acknowledgement',precheck,detail:changeDetail(ctx,change)};}
  const activated=(change.plan||[]).find(step=>step.status==='queued'&&!(step.current&&['queued','assigned'].includes(step.current.status)));
  if(activated){const pick=await pickCandidate(env,activated.team,time,staff);if(pick)candidate={...pick,team:activated.team};}
 }
 try{await env.OPS.batch(changeStatements(env,user,ctx,change,{requestId,expected,time,precheck,acknowledged,candidate,reassignTo}));}catch(error){storage(error);}
 // Any move of the lead replaces a manager check that was still waiting.
 if(change.action==='set_stage')await env.OPS.prepare("UPDATE ops_stage_requests SET status='superseded',decided_at=? WHERE module=? AND record_id=? AND status='pending'").bind(time,module,id).run().catch(()=>{});
 ctx=await loadContext(env,user,module,id,record);
 if(!ctx.stageRow||ctx.stageRow.last_request_id!==requestId||Number(ctx.stageRow.revision)!==expected+1)issue('This record changed while saving. Reload and try again.',409,'PIPELINE_CONFLICT');
 const assigned=ctx.steps.find(step=>step.status==='assigned'&&step.last_request_id===requestId)||null;
 // A move to Shipped or Delivered also updates the customer's order page on auapw.com (customer-sync.js; off unless enabled).
 const sync=module==='orders'&&change.action!=='reassign_step'?await syncStageMove(env,user,id,change.toStage):null,notice=syncMessage(sync);
 return {ok:true,applied:true,precheck,assigned:assigned?{team:assigned.team,userId:assigned.assigned_to,name:assigned.assigned_name}:null,view:await buildView(env,user,ctx),...(notice?{websiteSync:{synced:!!sync?.synced,message:notice}}:{})};
}

/* ---------- leads board ---------- */
/** The newest 100 leads this account may see, in the seven stage columns. Limited agents see only their own. */
export async function getLeadBoard(env,user,{scope='all'}={}){
 actor(user);if(!['all','mine'].includes(scope))issue('Choose all leads or leads assigned to you.');
 const page=await listRecords(env,user,'leads',new URLSearchParams({pageSize:'100',page:'1',sort:'created_at',direction:'desc',scope}),{insights:false});
 const ids=page.rows.map(row=>String(row.id));
 const [stages,pending,members]=await Promise.all([
  optional(env.OPS,"SELECT record_id,stage,revision FROM ops_record_stages WHERE module='leads' AND record_id IN (SELECT value FROM json_each(?))",[JSON.stringify(ids)]),
  optional(env.OPS,"SELECT record_id FROM ops_stage_requests WHERE module='leads' AND status='pending' AND record_id IN (SELECT value FROM json_each(?))",[JSON.stringify(ids)]),
  optional(env.OPS,'SELECT user_id,team,is_manager FROM ops_team_members WHERE user_id=?',[user.id])
 ]);
 const scopeInfo=teamScope(user,members||[]),manager=scopeInfo.admin||scopeInfo.managed.includes('sales');
 const cards=page.rows.map(row=>{const saved=(stages||[]).find(item=>item.record_id===String(row.id)),stage=LEGACY_STAGES[saved?.stage]||saved?.stage||defaultStage('leads',row,{});
  const owner=String(row.workflow_assigned_to||'');
  return {id:String(row.id),name:String(row.name||row.customer_name||'Lead #'+row.id).slice(0,120),part:String(row.part_type||row.category||row.part_description||'').slice(0,120),vehicle:[row.year,row.make,row.model].filter(Boolean).join(' ').slice(0,80),owner:String(row.workflow_assigned_name||'').slice(0,120),ownerId:owner,stage,revision:saved?Number(saved.revision):0,pendingApproval:(pending||[]).some(item=>item.record_id===String(row.id)),canMove:manager||(scopeInfo.teams.includes('sales')&&(!owner||owner===user.id)),createdAt:row.created_at||null};});
 return {stages:LEAD_STAGES,approvalStages:APPROVAL_STAGES,columns:LEAD_STAGES.map(stage=>({key:stage.key,label:stage.label,cards:cards.filter(card=>card.stage===stage.key)})),shown:cards.length,total:Number(page.total)||cards.length,limitedToAssigned:!!page.limitedToAssigned,scope:page.scope||scope,stagesReady:stages!==null,isManager:manager};
}

/* ---------- sales help side panel ---------- */
const CAR_PART_URL='https://www.car-part.com/';
/** Talking points for the customer's question, the Car-Part.com search to run by hand, and the offers the
 * team saved from it grouped by grade. Nothing is fetched from Car-Part.com: its terms forbid automated access. */
export async function getSalesHelp(env,user,module,id,{question=''}={}){
 actor(user);module=moduleKey(module);id=recordKey(id);
 if(typeof question!=='string'||question.length>300)issue('Keep the customer question to 300 characters.');
 const record=await readRecord(env,user,module,id),ctx=await loadContext(env,user,module,id,record),f=ctx.facts;
 const part=f.partType||f.partDescription||(f.items||[])[0]||'';
 const [points,rows]=await Promise.all([
  salesTalkingPoints(env,user,{text:`${question} ${part}`,make:f.make||'',partType:keyword(f.partType)||''}),
  optional(env.OPS,"SELECT seller,price_cents,miles,grade,note,created_name,created_at FROM ops_part_prices WHERE module=? AND record_id=? AND status='active' ORDER BY price_cents,created_at LIMIT 50",[module,id])
 ]);
 const groups=new Map();
 for(const row of rows||[]){const key=String(row.grade||'').trim()||'Not graded';if(!groups.has(key))groups.set(key,[]);groups.get(key).push({seller:String(row.seller).slice(0,120),priceCents:Number(row.price_cents),miles:row.miles===null?null:Number(row.miles),note:String(row.note||'').slice(0,300),savedBy:String(row.created_name||'').slice(0,120),savedAt:row.created_at});}
 const search=[f.year,f.make,f.model,module==='leads'?(f.partType||f.partDescription):(f.items||[])[0]].filter(Boolean).join(' ').slice(0,160);
 return {module,id,question,carPart:{url:CAR_PART_URL,search,note:'Opens Car-Part.com in a new tab. Search by hand and save the offers you find so the whole team sees availability.'},
  availability:{ready:rows!==null,count:(rows||[]).length,lowCents:rows?.length?Number(rows[0].price_cents):null,groups:[...groups.entries()].map(([grade,offers])=>({grade,count:offers.length,lowCents:offers[0].priceCents,highCents:offers[offers.length-1].priceCents,offers:offers.slice(0,5)}))},
  ...points};
}

/* ---------- manager check before Negotiating ---------- */
/** A Sales agent cannot move a lead to these stages alone: a Sales manager or an administrator approves first. */
export const APPROVAL_STAGES=Object.freeze(['negotiating']);
function needsApproval(ctx,perms,change){return ctx.module==='leads'&&change.action==='set_stage'&&APPROVAL_STAGES.includes(change.toStage)&&!perms.manager;}
async function pendingRequest(env,module,id){return optionalOne(env.OPS,"SELECT * FROM ops_stage_requests WHERE module=? AND record_id=? AND status='pending'",[module,id]);}
function approvalView(row){return row?{id:row.id,fromStage:row.from_stage,fromLabel:stageInfo('leads',row.from_stage)?.label||'Not started',toStage:row.to_stage,toLabel:stageInfo('leads',row.to_stage)?.label||row.to_stage,status:row.status,requestedBy:row.requested_by,requestedName:row.requested_name,requestedAt:row.created_at,decidedName:row.decided_name||null,decidedAt:row.decided_at||null}:null;}
const APPROVAL_STORAGE='The manager check is not set up yet. Apply dashboards-schema.sql to the operations database.';
async function requestApproval(env,user,ctx,change,requestId){
 const existing=await pendingRequest(env,ctx.module,ctx.id);
 if(existing)return {ok:false,applied:false,reason:existing.id===requestId?'needs_manager_approval':'approval_pending',approval:approvalView(existing)};
 const time=new Date().toISOString(),to=stageInfo(ctx.module,change.toStage).label;
 try{await env.OPS.batch([
  env.OPS.prepare('INSERT INTO ops_stage_requests(id,module,record_id,from_stage,from_revision,to_stage,status,requested_by,requested_name,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)').bind(requestId,ctx.module,ctx.id,ctx.stage||'',ctx.revision,change.toStage,'pending',user.id,String(user.name||'').slice(0,200),time),
  audit(env,user,'pipeline_stage_approval_requested',ctx.module,ctx.id,change.toStage,`Asked a Sales manager to approve moving this lead to ${to}.`,time,"EXISTS(SELECT 1 FROM ops_stage_requests WHERE id=? AND status='pending')",[requestId])
 ]);}catch(error){
  const again=await pendingRequest(env,ctx.module,ctx.id);if(again)return {ok:false,applied:false,reason:again.id===requestId?'needs_manager_approval':'approval_pending',approval:approvalView(again)};
  issue(APPROVAL_STORAGE,503,'PIPELINE_STORAGE_UNAVAILABLE');
 }
 return {ok:false,applied:false,reason:'needs_manager_approval',approval:approvalView(await pendingRequest(env,ctx.module,ctx.id))};
}
async function approver(env,user){
 actor(user);const rows=await optional(env.OPS,'SELECT user_id,team,is_manager FROM ops_team_members WHERE user_id=?',[user.id])||[],scope=teamScope(user,rows);
 if(!scope.admin&&!scope.managed.includes('sales'))issue('Only a Sales manager or an administrator can approve lead moves.',403,'PIPELINE_FORBIDDEN');
}
/** Waiting lead moves for Sales managers and administrators, oldest first. */
export async function listStageRequests(env,user){
 await approver(env,user);
 const rows=await optional(env.OPS,"SELECT * FROM ops_stage_requests WHERE status='pending' ORDER BY created_at,id LIMIT 100");
 if(rows===null)return {ready:false,rows:[],notice:APPROVAL_STORAGE};
 const ids=rows.map(row=>row.record_id).filter(id=>!isManualRecordId(id));
 const leads=ids.length?await optional(sourceDb(env,'parts_requests'),'SELECT id,make,model,year,part_type,category FROM parts_requests WHERE id IN (SELECT value FROM json_each(?))',[JSON.stringify(ids)])||[]:[];
 return {ready:true,rows:rows.map(row=>{const lead=leads.find(item=>String(item.id)===String(row.record_id));return {...approvalView(row),recordId:row.record_id,part:lead?String(lead.part_type||lead.category||'').slice(0,80):'',vehicle:lead?[lead.year,lead.make,lead.model].filter(Boolean).join(' ').slice(0,80):''};})};
}
/** Approve (the move is applied as the approver, with any pre-check warnings acknowledged) or decline. */
export async function decideStageRequest(env,user,id,input,{verifySession}={}){
 fields(input,['requestId','decision']);const requestId=identifier(input.requestId);
 if(!['approve','decline'].includes(input.decision))issue('Choose approve or decline.');
 if(typeof id!=='string'||!UUID.test(id))issue('Choose a waiting lead move.');
 await approver(env,user);await verify(user,verifySession);
 const row=await optionalOne(env.OPS,'SELECT * FROM ops_stage_requests WHERE id=?',[id.toLowerCase()]);
 if(!row)issue('That lead move was not found.',404,'PIPELINE_NOT_FOUND');
 if(row.status!=='pending')return {ok:true,replayed:true,approval:approvalView(row)};
 const time=new Date().toISOString(),name=String(user.name||'').slice(0,200);
 const close=status=>env.OPS.batch([
  env.OPS.prepare("UPDATE ops_stage_requests SET status=?,decided_by=?,decided_name=?,decided_at=? WHERE id=? AND status IN ('pending','superseded')").bind(status,user.id,name,time,row.id),
  audit(env,user,'pipeline_stage_approval_decided',row.module,row.record_id,status,status==='approved'?'Approved the move to Negotiating.':'Declined the move to Negotiating.',time,'EXISTS(SELECT 1 FROM ops_stage_requests WHERE id=? AND status=?)',[row.id,status])
 ]).catch(storage);
 if(input.decision==='decline'){await close('declined');return {ok:true,applied:false,approval:approvalView(await optionalOne(env.OPS,'SELECT * FROM ops_stage_requests WHERE id=?',[row.id]))};}
 const record=await readRecord(env,user,row.module,row.record_id),ctx=await loadContext(env,user,row.module,row.record_id,record);
 if((ctx.stage||'')!==row.from_stage||ctx.revision!==Number(row.from_revision)){
  await env.OPS.prepare("UPDATE ops_stage_requests SET status='superseded',decided_at=? WHERE id=? AND status='pending'").bind(time,row.id).run().catch(()=>{});
  issue('This lead moved since the request was made, so the request was closed. Ask the agent to send it again if it is still needed.',409,'PIPELINE_CONFLICT');
 }
 const result=await mutatePipeline(env,user,{action:'set_stage',requestId,module:row.module,recordId:row.record_id,expectedRevision:ctx.revision,stage:row.to_stage,acknowledgeWarnings:true},{verifySession});
 if(!result.applied)return {...result,approval:approvalView(row)};
 await close('approved');
 return {...result,approval:approvalView(await optionalOne(env.OPS,'SELECT * FROM ops_stage_requests WHERE id=?',[row.id]))};
}

/* ---------- tags ---------- */
export async function savePipelineTags(env,user,input,{verifySession}={}){
 actor(user);fields(input,['requestId','module','recordId','expectedRevision','tags']);
 const requestId=identifier(input.requestId),module=moduleKey(input.module),id=recordKey(input.recordId),expected=revisionValue(input.expectedRevision);
 const options=await tagOptions(env);
 if(!Array.isArray(input.tags)||input.tags.length>options.length||input.tags.some(tag=>!options.some(item=>item.key===tag))||new Set(input.tags).size!==input.tags.length)issue('Choose tags from the list.');
 await verify(user,verifySession);
 await readRecord(env,user,module,id);
 const tags=options.map(item=>item.key).filter(key=>input.tags.includes(key));
 const current=await first(env,'SELECT * FROM ops_record_tags WHERE module=? AND record_id=?',[module,id]);
 if(current&&current.last_request_id===requestId&&Number(current.revision)===expected+1)return {ok:true,replayed:true,tags:{selected:JSON.parse(current.tags_json),revision:Number(current.revision),options,canManage:rank(user)>=3}};
 if((current?Number(current.revision):0)!==expected)issue('Tags changed since you opened this record. Reload and try again.',409,'PIPELINE_CONFLICT');
 const time=new Date().toISOString(),guard='EXISTS(SELECT 1 FROM ops_record_tags WHERE module=? AND record_id=? AND revision=? AND last_request_id=?)';
 const names=tags.map(key=>options.find(item=>item.key===key).label);
 try{await env.OPS.batch([
  env.OPS.prepare('INSERT INTO ops_record_tags(module,record_id,tags_json,revision,last_request_id,updated_by,updated_at) VALUES(?,?,?,?,?,?,?) ON CONFLICT(module,record_id) DO UPDATE SET tags_json=excluded.tags_json,revision=excluded.revision,last_request_id=excluded.last_request_id,updated_by=excluded.updated_by,updated_at=excluded.updated_at WHERE ops_record_tags.revision=?')
   .bind(module,id,JSON.stringify(tags),expected+1,requestId,user.id,time,expected),
  audit(env,user,'pipeline_tags_changed',module,id,'saved',names.length?`Tags: ${names.join(', ')}.`:'All tags removed.',time,guard,[module,id,expected+1,requestId])
 ]);}catch(error){storage(error);}
 const saved=await first(env,'SELECT * FROM ops_record_tags WHERE module=? AND record_id=?',[module,id]);
 if(!saved||saved.last_request_id!==requestId||Number(saved.revision)!==expected+1)issue('Tags changed while saving. Reload and try again.',409,'PIPELINE_CONFLICT');
 return {ok:true,tags:{selected:tags,revision:expected+1,options,canManage:rank(user)>=3}};
}

/* ---------- AI suggestion cards ---------- */
function aiTeamFor(module,team,user){return pipelineAiTeams(module,team,user)[0]||null;}
function limit(value,fallback,min,max){const n=Number(value);return Number.isFinite(n)?Math.min(max,Math.max(min,Math.floor(n))):fallback;}
async function budgetReached(env,p){
 const cap=limit(env.AI_DAILY_BUDGET,200,1,200),max=Math.min(cap,limit(p.maxPerDay,cap,1,cap));
 const row=await optionalOne(env.OPS,'SELECT attempts FROM ai_daily_usage WHERE day=?',[new Date().toISOString().slice(0,10)]);
 return Number(row?.attempts||0)>=max;
}
/** Payment, contact and address data never enters the snapshot: only presence flags and part/vehicle facts. */
export function suggestionSnapshot(ctx){
 const f=ctx.facts,base={id:ctx.id,current_stage:ctx.stage||'not_started',handoff_status:ctx.active?ctx.active.status:'none',missing_description:missingDetails(ctx.module,f,ctx.stage).join('; ')||'Nothing missing',created_at:f.createdAt||null};
 let tags=[];try{tags=JSON.parse(ctx.tagRow?.tags_json||'[]');}catch{tags=[];}
 base.tag_notes=tags.map(key=>RECORD_TAGS.find(item=>item.key===key)?.label).filter(Boolean).join(', ')||'None';
 if(ctx.module==='leads')return {...base,make:f.make||null,model:f.model||null,year:f.year||null,part_type:f.partType||null,part_description:f.partDescription||null,is_vehicle_id_received:!!f.hasVin,is_delivery_area_known:!!f.hasZip};
 return {...base,is_tracking_added:!!f.hasTracking,is_delivery_area_known:!!f.hasPostal,items:(f.items||[]).map(name=>({name}))};
}
export async function requestSuggestion(env,user,input,{verifySession}={}){
 actor(user);fields(input,['requestId','module','recordId']);identifier(input.requestId);
 const module=moduleKey(input.module),id=recordKey(input.recordId);
 await verify(user,verifySession);
 const record=await readRecord(env,user,module,id),ctx=await loadContext(env,user,module,id,record),stageKey=ctx.stage||'none',time=new Date().toISOString();
 const key=[module,id,stageKey,ctx.revision],existing=await first(env,'SELECT * FROM ops_record_suggestions WHERE module=? AND record_id=? AND stage=? AND stage_revision=?',key);
 const finish=async(extra={})=>({ok:true,...extra,suggestion:await suggestionView(env,user,ctx)});
 if(existing?.job_id)return finish({created:false,cached:true});
 const save=async(status,jobId,aiTeam,detail)=>{if(existing&&existing.status===status&&!jobId)return;const guard='EXISTS(SELECT 1 FROM ops_record_suggestions WHERE module=? AND record_id=? AND stage=? AND stage_revision=? AND status=? AND job_id=?)';return env.OPS.batch([
  env.OPS.prepare("INSERT INTO ops_record_suggestions(module,record_id,stage,stage_revision,team,ai_team,job_id,status,created_by,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(module,record_id,stage,stage_revision) DO UPDATE SET ai_team=excluded.ai_team,job_id=excluded.job_id,status=excluded.status,updated_at=excluded.updated_at WHERE ops_record_suggestions.job_id=''")
   .bind(...key,ctx.ownerTeam,aiTeam||'',jobId||'',status,user.id,time,time),
  audit(env,user,'pipeline_suggestion_requested',module,id,status,detail,time,guard,[...key,status,jobId||''])
 ]).catch(storage);};
 // Reuse an analysis already queued or saved for this record at this stage (for example from the on-open or scheduled scan).
 const since=ctx.stageRow?.updated_at||new Date(Date.now()-86400000).toISOString();
 // Only an analysis this account may open is reused: its own request or an automatic analysis (managers: any), from one of the pipeline's AI teams.
 const teams=pipelineAiTeams(module,ctx.ownerTeam,user),manager=rank(user)>=3?1:0;
 const candidate=teams.length?await optionalOne(env.OPS,`SELECT id,team,module,record_id,owner_id,automatic FROM ai_jobs WHERE module=? AND record_id=? AND created_at>=? AND status IN ('queued','running','completed') AND team IN (${teams.map(()=>'?').join(',')}) AND (?=1 OR owner_id=? OR automatic=1) ORDER BY created_at DESC LIMIT 1`,[module,id,since,...teams,manager,user.id]):null;
 const reuse=candidate&&await suggestionJobVisible(env,user,ctx,candidate)?candidate:null;
 if(reuse){await save('linked',reuse.id,reuse.team,'Linked the current assistant analysis to the suggestion card.');return finish({created:false,linked:true});}
 if(!(await assistantAllowed(user)))return finish({created:false,assistantOff:true});
 const p=await policy(env);
 if(!p.enabled){await save('paused','','','Assistant automation is paused; rule-based suggestion shown.');return finish({created:false,paused:true});}
 if(!env.AI||typeof env.AI.run!=='function'){await save('unavailable','','','Workers AI is not connected; rule-based suggestion shown.');return finish({created:false});}
 if(await budgetReached(env,p)){await save('budget','','','Daily AI limit reached; rule-based suggestion shown.');return finish({created:false,budget:true});}
 const aiTeam=aiTeamFor(module,ctx.ownerTeam,user);if(!aiTeam){await save('unavailable','','','No assistant team is available for this account.');return finish({created:false});}
 const stage=stageInfo(module,ctx.stage)?.label||'not started',missing=missingDetails(module,ctx.facts,ctx.stage);
 const offers=await savedOffers(env,module,id);
 const supply=offers?.count?` Supplier offers saved by the team: ${offers.count}, lowest ${(offers.lowCents/100).toFixed(2)} USD${offers.offers[0].miles!==null?` with ${offers.offers[0].miles} miles`:''}. Use this to judge availability; never quote supplier prices to the customer.`:' No supplier offers have been saved yet: if sourcing is needed, the first step is a supplier search done by the agent.';
 const instruction=`Pipeline stage: ${stage}. Responsible team: ${label(ctx.ownerTeam)}. Missing: ${missing.join('; ')||'nothing recorded'}.${supply} Give the single next best action for the ${label(ctx.ownerTeam)} team first in suggestions, and a one-line customer reply as the draft. Do not quote prices or payment details.`;
 const queued=await enqueueJob(env,{team:aiTeam,module,recordId:id,user,record:suggestionSnapshot(ctx),activity:[],instruction,automatic:false});
 await save('queued',queued.job.id,aiTeam,`Suggestion queued with the ${AI_TEAMS.find(item=>item.key===aiTeam)?.label||aiTeam}.`);
 return {...await finish({created:queued.created}),job:queued.job};
}
/** Links a scheduled-scan analysis of a new lead to its suggestion card. Never throws. */
export async function linkScheduledSuggestion(env,module,id,jobId){
 try{
  if(!PIPELINE_MODULES.includes(module)||!jobId)return false;
  const row=await env.OPS.prepare('SELECT stage,team,revision FROM ops_record_stages WHERE module=? AND record_id=?').bind(module,String(id)).first();
  const time=new Date().toISOString(),stage=row?.stage||(module==='leads'?'new':'none');
  const result=await env.OPS.prepare("INSERT OR IGNORE INTO ops_record_suggestions(module,record_id,stage,stage_revision,team,ai_team,job_id,status,created_by,created_at,updated_at) VALUES(?,?,?,?,?,?,?,'linked','system',?,?)")
   .bind(module,String(id),stage,row?Number(row.revision):0,row?.team||'sales',module==='leads'?'sales':'orders',jobId,time,time).run();
  return Number(result.meta?.changes||0)>0;
 }catch{return false;}
}

/* ---------- scheduled work ---------- */
/** Starts the chain for orders paid after the pipeline was activated (bounded; backlog is never bulk-started). */
export async function startPaidOrderChains(env,{limit:max=5}={}){
 const summary={started:0,skipped:0};
 const config=await optionalOne(env.OPS,'SELECT activated_at,order_cursor_time,order_cursor_id FROM ops_pipeline_config WHERE id=1');if(!config)return {...summary,unavailable:true};
 const cursorTime=config.order_cursor_time||config.activated_at.replace('T',' ').slice(0,19),cursorId=config.order_cursor_id||'';
 const orders=await optional(sourceDb(env,'orders'),"SELECT id,paid_at FROM orders WHERE paid_at IS NOT NULL AND trim(paid_at)<>'' AND (datetime(paid_at)>datetime(?) OR (datetime(paid_at)=datetime(?) AND id>?)) ORDER BY datetime(paid_at),id LIMIT ?",[cursorTime,cursorTime,cursorId,Math.min(Math.max(1,max),10)]);
 if(!orders)return {...summary,unavailable:true};
 const staff=await staffList(env).catch(()=>[]);
 for(const order of orders){
  const id=String(order.id),exists=await optionalOne(env.OPS,'SELECT revision FROM ops_record_stages WHERE module=? AND record_id=?',['orders',id]);
  if(exists){summary.skipped++;continue;}
  try{
   const facts=await recordFacts(env,'orders',id,null),ctx={module:'orders',id,record:null,stageRow:null,tagRow:null,steps:[],stage:null,revision:0,active:null,ownerTeam:'sales',ownerId:'',facts};
   const change={action:'set_stage',toStage:'paid',targetTeam:'support',plan:chainPlan([],'support')},time=new Date().toISOString(),requestId=crypto.randomUUID();
   const pick=await pickCandidate(env,'support',time,staff);
   await env.OPS.batch(changeStatements(env,SYSTEM,ctx,change,{requestId,expected:0,time,precheck:null,acknowledged:false,candidate:pick?{...pick,team:'support'}:null,reassignTo:null}));
   summary.started++;
  }catch{summary.skipped++;}
 }
 if(orders.length){const last=orders[orders.length-1];await env.OPS.prepare('UPDATE ops_pipeline_config SET order_cursor_time=?,order_cursor_id=? WHERE id=1').bind(String(last.paid_at),String(last.id)).run().catch(()=>{});}
 return summary;
}
/** Retries queued chain steps that had no available agent. Does not change the record's stage revision. */
export async function assignQueuedSteps(env,{limit:max=3}={}){
 const summary={assigned:0,waiting:0};
 const queued=await optional(env.OPS,"SELECT id,module,record_id,team,updated_at FROM ops_handoff_steps WHERE status='queued' ORDER BY created_at,id LIMIT ?",[Math.min(Math.max(1,max),10)]);
 if(!queued)return {...summary,unavailable:true};
 const staff=await staffList(env).catch(()=>[]);
 for(const step of queued){
  const time=new Date().toISOString(),pick=await pickCandidate(env,step.team,time,staff);if(!pick){summary.waiting++;continue;}
  const requestId=crypto.randomUUID();
  try{
   await env.OPS.batch([
    env.OPS.prepare(`UPDATE ops_handoff_steps SET status='assigned',assigned_to=?,assigned_name=?,assigned_at=?,last_request_id=?,updated_at=? WHERE id=? AND status='queued' AND updated_at=? AND ${AVAILABLE_GUARD}`).bind(pick.id,pick.name,time,requestId,time,step.id,step.updated_at,pick.id,time,pick.id,step.team),
    audit(env,SYSTEM,'handoff_step_assigned',step.module,step.record_id,step.team,`Auto-assigned to ${pick.name} (${label(step.team)} team).`,time,"EXISTS(SELECT 1 FROM ops_handoff_steps WHERE id=? AND status='assigned' AND last_request_id=?)",[step.id,requestId])
   ]);
   const saved=await optionalOne(env.OPS,'SELECT last_request_id FROM ops_handoff_steps WHERE id=?',[step.id]);
   if(saved?.last_request_id===requestId)summary.assigned++;else summary.waiting++;
  }catch{summary.waiting++;}
 }
 return summary;
}
