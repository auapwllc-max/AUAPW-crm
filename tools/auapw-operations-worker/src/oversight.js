/** Team oversight: team membership and manager scope, personal and team work summaries,
 * company work rules and lightweight new-work alerts. OPS only; source commerce tables are read, never written.
 */
import { rank, staffList, sourceDb } from './data.js';
import { KNOWLEDGE_STARTERS } from './knowledge-data.js';

const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
export const OVERSIGHT_TEAMS=Object.freeze(['sales','support','buying','shipping']);
export const TEAM_LABELS=Object.freeze({sales:'Sales',support:'Support',buying:'Buying',shipping:'Shipping'});
/** One assignment per staff account. A manager assignment can cover more than one team. */
export const TEAM_ASSIGNMENTS=Object.freeze({
 sales_agent:{label:'Sales agent',teams:[['sales',0]]},
 support_agent:{label:'Support agent',teams:[['support',0]]},
 buying_agent:{label:'Buying agent',teams:[['buying',0]]},
 shipping_agent:{label:'Shipping agent',teams:[['shipping',0]]},
 sales_manager:{label:'Sales Manager',teams:[['sales',1]]},
 support_manager:{label:'Support Manager',teams:[['support',1]]},
 buying_shipping_manager:{label:'Buying & Shipping Manager',teams:[['buying',1],['shipping',1]]}
});
export const RULE_SEVERITIES=Object.freeze(['info','warning','critical']);
export const RULE_TEAMS=Object.freeze(['all',...OVERSIGHT_TEAMS]);
export const RULE_CHECKS=Object.freeze({manual:{label:'Manager review',threshold:null},lead_response_minutes:{label:'Lead response time (minutes)',threshold:[1,1440]},status_before_logout:{label:'Status updated before logout',threshold:null},no_card_numbers:{label:'No payment card numbers',threshold:null},discount_approval_percent:{label:'Discount approval limit (percent)',threshold:[0,100]}});
const POLICY_CATEGORIES=['policies','returns_disputes','payments_quotes','customer_support','shipping_orders'];
const ALERT_LIMIT=20,ALERT_WINDOW_MS=6*60*60*1000;
// Pre-check finding codes that become spoken coaching for the person who moved the record.
export const COACHING_CODES=Object.freeze(['card_number_in_notes','lead_response_late','discount_over_limit','vin_missing','zip_missing','tracking_missing','payment_not_confirmed']);
const COACHING_STAGES=Object.freeze(['new','contacted','quote_sent','follow_up','negotiating','payment_pending','won','lost','paid','support_confirming','buying','ready_to_ship','shipped','delivered']);
/** Coaching alert from one of the user's own warned or blocked stage moves: finding codes,
 * the record id and the target stage only. Messages, notes and customer data are never read. */
export function coachingAlert(row){
 let findings=[];try{findings=JSON.parse(row.findings_json);}catch{findings=[];}
 const codes=[...new Set((Array.isArray(findings)?findings:[]).map(item=>item?.code).filter(code=>COACHING_CODES.includes(code)))].slice(0,7);
 if(!codes.length||!['leads','orders'].includes(row.module))return null;
 return {key:'coaching:'+row.id,kind:'coaching',module:row.module,recordId:String(row.record_id).slice(0,200),toStage:COACHING_STAGES.includes(row.to_stage)?row.to_stage:'',outcome:row.outcome==='block'?'block':'warning',codes,title:(row.outcome==='block'?'Stage move blocked':'Check this stage move')+' on '+(row.module==='orders'?'order':'lead')+' '+String(row.record_id).slice(0,60),at:isoTime(row.created_at)};
}

function issue(message,status=400,code='OVERSIGHT_INVALID_REQUEST'){const error=new Error(message);error.status=status;error.code=code;error.oversight=true;throw error;}
function actor(user){if(!user||typeof user.id!=='string'||!user.id||user.id.length>200)issue('Sign in to use team oversight.',401,'OVERSIGHT_UNAUTHORIZED');if(rank(user)<1)issue('Your account cannot use team oversight.',403,'OVERSIGHT_FORBIDDEN');}
function object(value){return value&&typeof value==='object'&&!Array.isArray(value);}
function fields(value,allowed){if(!object(value)||Object.keys(value).some(key=>!allowed.includes(key)))issue('This request contains unsupported fields.');}
function text(value,max,label,min=0){if(typeof value!=='string'||value.trim().length<min||value.trim().length>max||/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value))issue(`Enter a valid ${label} of ${min}–${max} characters.`);return value.trim();}
function identifier(value){if(typeof value!=='string'||!UUID.test(value))issue('A valid request reference is required.');return value.toLowerCase();}
function revision(value,min=0){if(!Number.isSafeInteger(value)||value<min||value>=2147483647)issue('Reload the current revision before saving.');return value;}
async function one(db,sql,params=[]){try{if(!db)throw 0;return await db.prepare(sql).bind(...params).first();}catch(error){if(error?.oversight)throw error;issue('Team oversight storage is unavailable. Apply the oversight migration to the operations database.',503,'OVERSIGHT_STORAGE_UNAVAILABLE');}}
async function rows(db,sql,params=[]){try{if(!db)throw 0;return (await db.prepare(sql).bind(...params).all()).results||[];}catch(error){if(error?.oversight)throw error;issue('Team oversight storage is unavailable. Apply the oversight migration to the operations database.',503,'OVERSIGHT_STORAGE_UNAVAILABLE');}}
/** Optional sources (other modules' tables) degrade to null instead of failing the whole view. */
async function optional(db,sql,params=[]){try{if(!db)return null;return (await db.prepare(sql).bind(...params).all()).results||[];}catch{return null;}}
async function verify(user,verifySession){if(typeof verifySession!=='function')issue('Your current sign-in must be verified before saving.',401,'OVERSIGHT_SESSION_CHANGED');const current=await verifySession();actor(current);if(current.id!==user.id||current.role!==user.role)issue('Your account or role changed. Reload before saving.',403,'OVERSIGHT_SESSION_CHANGED');}
function audit(env,user,action,recordId,detail,time,guard,params){return env.OPS.prepare(`INSERT INTO events(id,actor_id,actor_name,actor_role,action,module,record_id,outcome,detail,created_at) SELECT ?,?,?,?,?,'oversight',?,'saved',?,? WHERE ${guard}`).bind(crypto.randomUUID(),user.id,String(user.name||'').slice(0,200),user.role,action,recordId,String(detail).slice(0,4000),time,...params);}

/** Start of the current business day (Asia/Kolkata, UTC+05:30) as an ISO timestamp. */
export function businessDayStart(now=Date.now()){const offset=330*60*1000,day=86400000;return new Date(Math.floor((now+offset)/day)*day-offset).toISOString();}
/** Normalises source (`YYYY-MM-DD HH:MM:SS`, UTC) and ISO timestamps to ISO, or '' when unreadable. */
export function isoTime(value){if(typeof value!=='string'||!value)return '';const text=/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d(\.\d+)?$/.test(value)?value.replace(' ','T')+'Z':value;const time=Date.parse(text);return Number.isFinite(time)?new Date(time).toISOString():'';}

/** Resolves a user's teams and managed teams. Admins manage every team. Without saved membership a Sales role falls back to the Sales team. */
export function teamScope(user,memberRows=[]){
 const own=(memberRows||[]).filter(row=>row.user_id===user.id&&OVERSIGHT_TEAMS.includes(row.team));
 const admin=rank(user)>=4,teams=[...new Set(own.map(row=>row.team))];
 const fallback=!own.length&&user.role==='sales';if(fallback)teams.push('sales');
 const managed=admin?[...OVERSIGHT_TEAMS]:[...new Set(own.filter(row=>Number(row.is_manager)===1).map(row=>row.team))];
 return {admin,teams:admin?[...new Set([...teams,...OVERSIGHT_TEAMS])]:teams,memberTeams:teams,managed,isManager:managed.length>0,fallback};
}
export function assignmentFor(memberRows){const pairs=(memberRows||[]).map(row=>row.team+':'+Number(row.is_manager)).sort().join('|');if(!pairs)return '';return Object.keys(TEAM_ASSIGNMENTS).find(key=>TEAM_ASSIGNMENTS[key].teams.map(([team,manager])=>team+':'+manager).sort().join('|')===pairs)||'custom';}
async function membershipRows(env,userId){return userId?rows(env.OPS,'SELECT user_id,team,is_manager FROM ops_team_members WHERE user_id=? ORDER BY team',[userId]):rows(env.OPS,'SELECT user_id,team,is_manager FROM ops_team_members ORDER BY user_id,team');}
async function scopeFor(env,user){let memberRows=[],storageReady=true;try{memberRows=await membershipRows(env,user.id);}catch(error){if(error?.code!=='OVERSIGHT_STORAGE_UNAVAILABLE')throw error;storageReady=false;}return {...teamScope(user,memberRows),storageReady};}

export async function oversightMeta(env,user){
 if(rank(user)<1)return {canRead:false,canViewTeam:false,canManage:false,teams:[],managedTeams:[],storageReady:false,alerts:false};
 const scope=await scopeFor(env,user);
 return {canRead:true,canViewTeam:scope.admin||scope.isManager,canManage:rank(user)>=4,teams:scope.memberTeams,managedTeams:scope.managed,storageReady:scope.storageReady,alerts:true,alertIntervalSeconds:20};
}

const LIST_LIMIT=25;
export async function getMyWork(env,user){
 actor(user);const scope=await scopeFor(env,user),today=businessDayStart(),now=new Date().toISOString();
 const [records,recordList,handoffs,followups,activity,recent,steps]=await Promise.all([
  rows(env.OPS,"SELECT module,COUNT(*) total,SUM(CASE WHEN status='unreviewed' THEN 1 ELSE 0 END) unreviewed,SUM(CASE WHEN status IN ('closed','confirmed','unable') THEN 0 ELSE 1 END) open FROM record_state WHERE assigned_to=? AND module IN ('leads','orders') GROUP BY module",[user.id]),
  rows(env.OPS,"SELECT module,record_id,status,updated_at FROM record_state WHERE assigned_to=? AND module IN ('leads','orders') AND status NOT IN ('closed','confirmed','unable') ORDER BY updated_at DESC LIMIT ?",[user.id,LIST_LIMIT]),
  optional(env.OPS,"SELECT id,module,record_id,department,status,updated_at FROM ops_deal_handoffs WHERE assigned_to=? AND status<>'completed' ORDER BY updated_at DESC LIMIT ?",[user.id,LIST_LIMIT]),
  optional(env.OPS,"SELECT id,module,record_id,kind,title,due_at,CASE WHEN julianday(due_at)<julianday(?) THEN 1 ELSE 0 END overdue FROM ops_crm_followups WHERE created_by=? AND status='open' ORDER BY due_at LIMIT ?",[now,user.id,LIST_LIMIT]),
  rows(env.OPS,'SELECT action,COUNT(*) count FROM events WHERE actor_id=? AND created_at>=? GROUP BY action ORDER BY count DESC LIMIT 30',[user.id,today]),
  rows(env.OPS,'SELECT action,module,record_id,outcome,created_at FROM events WHERE actor_id=? AND created_at>=? ORDER BY created_at DESC LIMIT ?',[user.id,today,LIST_LIMIT]),
  optional(env.OPS,"SELECT id,module,record_id,team,status,assigned_at,updated_at FROM ops_handoff_steps WHERE assigned_to=? AND status='assigned' ORDER BY updated_at DESC LIMIT ?",[user.id,LIST_LIMIT])
 ]);
 const by=key=>records.find(row=>row.module===key)||{};
 const counts={leads:Number(by('leads').total)||0,leadsOpen:Number(by('leads').open)||0,leadsUnreviewed:Number(by('leads').unreviewed)||0,orders:Number(by('orders').total)||0,ordersOpen:Number(by('orders').open)||0,handoffs:handoffs?handoffs.length:null,followups:followups?followups.length:null,overdueFollowups:followups?followups.filter(row=>Number(row.overdue)===1).length:null,todayActions:activity.reduce((sum,row)=>sum+(Number(row.count)||0),0)};
 return {user:{id:user.id,name:user.name||'',role:user.role},teams:scope.memberTeams,managedTeams:scope.managed,teamFallback:scope.fallback,storageReady:scope.storageReady,dayStart:today,counts,records:recordList,handoffs:handoffs||[],followups:(followups||[]).map(row=>({...row,overdue:Number(row.overdue)===1})),activity:{byAction:activity.map(row=>({action:row.action,count:Number(row.count)||0})),recent},sources:{handoffs:!!handoffs,followups:!!followups},handoffSteps:steps||[],handoffStepsReady:!!steps};
}

export async function getTeamOverview(env,user){
 actor(user);const scope=await scopeFor(env,user);if(!scope.admin&&!scope.isManager)issue('Only team managers and administrators can view team work.',403,'OVERSIGHT_FORBIDDEN');
 const [staff,members]=await Promise.all([staffList(env),rows(env.OPS,'SELECT user_id,team,is_manager FROM ops_team_members ORDER BY user_id,team')]);
 const byUser=new Map();for(const row of members){if(!byUser.has(row.user_id))byUser.set(row.user_id,[]);byUser.get(row.user_id).push(row);}
 const active=staff.filter(person=>person.is_active!==0&&person.is_active!==false);
 const visible=active.filter(person=>{if(person.id===user.id&&!scope.admin)return false;const own=byUser.get(person.id)||[];if(scope.admin)return true;return own.some(row=>scope.managed.includes(row.team));});
 const ids=JSON.stringify(visible.map(person=>person.id)),today=businessDayStart(),now=new Date().toISOString();
 const [records,handoffs,followups,activity]=await Promise.all([
  rows(env.OPS,"SELECT assigned_to,module,COUNT(*) total,SUM(CASE WHEN status='unreviewed' THEN 1 ELSE 0 END) unreviewed,SUM(CASE WHEN status IN ('closed','confirmed','unable') THEN 0 ELSE 1 END) open FROM record_state WHERE assigned_to IN (SELECT value FROM json_each(?)) AND module IN ('leads','orders') GROUP BY assigned_to,module",[ids]),
  optional(env.OPS,"SELECT assigned_to,COUNT(*) count FROM ops_deal_handoffs WHERE assigned_to IN (SELECT value FROM json_each(?)) AND status<>'completed' GROUP BY assigned_to",[ids]),
  optional(env.OPS,"SELECT created_by,COUNT(*) count,SUM(CASE WHEN julianday(due_at)<julianday(?) THEN 1 ELSE 0 END) overdue FROM ops_crm_followups WHERE created_by IN (SELECT value FROM json_each(?)) AND status='open' GROUP BY created_by",[now,ids]),
  rows(env.OPS,'SELECT actor_id,COUNT(*) count,MAX(created_at) last_at FROM events WHERE actor_id IN (SELECT value FROM json_each(?)) AND created_at>=? GROUP BY actor_id',[ids,today])
 ]);
 const record=(id,module)=>records.find(row=>row.assigned_to===id&&row.module===module)||{};
 const agents=visible.map(person=>{const own=byUser.get(person.id)||[],lead=record(person.id,'leads'),order=record(person.id,'orders'),handoff=handoffs?.find(row=>row.assigned_to===person.id),followup=followups?.find(row=>row.created_by===person.id),act=activity.find(row=>row.actor_id===person.id);
  return {id:person.id,name:person.name||'',role:person.role,assignment:assignmentFor(own),teams:own.map(row=>({team:row.team,isManager:Number(row.is_manager)===1})),leads:Number(lead.total)||0,leadsOpen:Number(lead.open)||0,leadsUnreviewed:Number(lead.unreviewed)||0,orders:Number(order.total)||0,ordersOpen:Number(order.open)||0,handoffs:handoffs?Number(handoff?.count)||0:null,followups:followups?Number(followup?.count)||0:null,overdueFollowups:followups?Number(followup?.overdue)||0:null,todayActions:Number(act?.count)||0,lastActiveAt:act?.last_at||null};});
 agents.sort((a,b)=>(a.name||a.id).localeCompare(b.name||b.id));
 return {scope:scope.admin?'all':'managed',managedTeams:scope.managed,dayStart:today,agents,totals:{agents:agents.length,leadsOpen:agents.reduce((s,a)=>s+a.leadsOpen,0),ordersOpen:agents.reduce((s,a)=>s+a.ordersOpen,0),todayActions:agents.reduce((s,a)=>s+a.todayActions,0)}};
}

async function teamConfig(env){const row=await one(env.OPS,'SELECT revision,last_request_id,updated_by,updated_at FROM ops_team_config WHERE id=1');if(!row)issue('Team oversight storage is unavailable. Apply the oversight migration to the operations database.',503,'OVERSIGHT_STORAGE_UNAVAILABLE');return row;}
export async function getTeamSettings(env,user){
 actor(user);if(rank(user)<4)issue('Only administrators can assign teams and managers.',403,'OVERSIGHT_FORBIDDEN');
 const [config,members,staff]=await Promise.all([teamConfig(env),membershipRows(env),staffList(env)]);
 const byUser=new Map();for(const row of members){if(!byUser.has(row.user_id))byUser.set(row.user_id,[]);byUser.get(row.user_id).push(row);}
 return {revision:Number(config.revision)||0,updatedAt:config.updated_at||null,assignments:Object.entries(TEAM_ASSIGNMENTS).map(([key,value])=>({key,label:value.label,teams:value.teams.map(([team,manager])=>({team,isManager:manager===1}))})),staff:staff.filter(person=>person.is_active!==0&&person.is_active!==false).map(person=>({id:person.id,name:person.name||'',role:person.role,assignment:assignmentFor(byUser.get(person.id))}))};
}
export async function saveTeamSettings(env,user,input,{verifySession}={}){
 actor(user);if(rank(user)<4)issue('Only administrators can assign teams and managers.',403,'OVERSIGHT_FORBIDDEN');
 fields(input,['requestId','expectedRevision','members']);const requestId=identifier(input.requestId),expected=revision(input.expectedRevision);
 if(!Array.isArray(input.members)||input.members.length>500)issue('Send up to 500 staff team assignments.');
 const seen=new Set(),members=input.members.map(item=>{fields(item,['userId','assignment']);if(typeof item.userId!=='string'||!item.userId||item.userId.length>200||seen.has(item.userId))issue('Each staff account can have one team assignment.');seen.add(item.userId);if(item.assignment!==''&&!Object.hasOwn(TEAM_ASSIGNMENTS,item.assignment))issue('Choose a listed team assignment.');return {userId:item.userId,assignment:item.assignment};});
 const config=await teamConfig(env);if(config.last_request_id===requestId&&Number(config.revision)===expected+1)return {ok:true,requestId,revision:expected+1,replayed:true};
 if(Number(config.revision)!==expected)issue('Team assignments changed. Reload before saving.',409,'OVERSIGHT_REVISION_CONFLICT');
 const eligible=new Set((await staffList(env)).filter(person=>person.is_active!==0&&person.is_active!==false).map(person=>person.id));if(members.some(item=>!eligible.has(item.userId)))issue('Choose active staff accounts only.');
 await verify(user,verifySession);
 const time=new Date().toISOString(),version=expected+1,guard='EXISTS(SELECT 1 FROM ops_team_config WHERE id=1 AND revision=? AND last_request_id=?)',params=[version,requestId];
 const flat=members.flatMap(item=>item.assignment?TEAM_ASSIGNMENTS[item.assignment].teams.map(([team,manager])=>({user_id:item.userId,team,is_manager:manager})):[]);
 const statements=[env.OPS.prepare('UPDATE ops_team_config SET revision=?,last_request_id=?,updated_by=?,updated_at=? WHERE id=1 AND revision=?').bind(version,requestId,user.id,time,expected),
  env.OPS.prepare(`DELETE FROM ops_team_members WHERE user_id IN (SELECT value FROM json_each(?)) AND ${guard}`).bind(JSON.stringify(members.map(item=>item.userId)),...params),
  env.OPS.prepare(`INSERT INTO ops_team_members(user_id,team,is_manager,updated_by,updated_at) SELECT json_extract(value,'$.user_id'),json_extract(value,'$.team'),json_extract(value,'$.is_manager'),?,? FROM json_each(?) WHERE ${guard}`).bind(user.id,time,JSON.stringify(flat),...params),
  audit(env,user,'team_members_changed','teams',JSON.stringify({revision:version,assignments:members.length,managers:members.filter(item=>/_manager$/.test(item.assignment)).length}),time,guard,params)];
 try{await env.OPS.batch(statements);}catch{issue('Team assignments could not be saved. Reload and try again.',503,'OVERSIGHT_STORAGE_UNAVAILABLE');}
 const after=await teamConfig(env);if(Number(after.revision)!==version||after.last_request_id!==requestId)issue('Team assignments changed. Reload before saving.',409,'OVERSIGHT_REVISION_CONFLICT');
 return {ok:true,requestId,revision:version,replayed:false};
}

function ruleRow(row){return {id:row.id,title:row.title,description:row.description,team:row.team,severity:row.severity,checkKind:row.check_kind,threshold:row.threshold===null||row.threshold===undefined?null:Number(row.threshold),enabled:Number(row.enabled)===1,revision:Number(row.revision)||1,updatedAt:row.updated_at,updatedBy:row.updated_by};}
export function policyArticles(){return KNOWLEDGE_STARTERS.filter(item=>POLICY_CATEGORIES.includes(item.category)).map(item=>({id:item.id,title:item.title,category:item.category,summary:item.summary||''}));}
export async function listWorkRules(env,user){
 actor(user);const scope=await scopeFor(env,user),manage=rank(user)>=4;
 const list=(await rows(env.OPS,`SELECT * FROM ops_work_rules ${manage?'':'WHERE enabled=1'} ORDER BY CASE severity WHEN 'critical' THEN 0 WHEN 'warning' THEN 1 ELSE 2 END,title`)).map(ruleRow);
 return {canManage:manage,teams:scope.memberTeams,rules:list.map(rule=>({...rule,appliesToMe:rule.team==='all'||scope.teams.includes(rule.team)})),checks:Object.entries(RULE_CHECKS).map(([key,value])=>({key,label:value.label,threshold:value.threshold})),severities:RULE_SEVERITIES,ruleTeams:RULE_TEAMS,policies:policyArticles(),enforcement:'Rules are visible to the team. Automatic checks, warnings and reports are not active yet.'};
}
/** Validates a rule body; shared by create and update. */
export function validateRule(input){
 fields(input,['title','description','team','severity','checkKind','threshold','enabled']);
 const title=text(input.title,120,'rule title',3),description=text(input.description,1000,'rule description',3);
 if(!RULE_TEAMS.includes(input.team))issue('Choose a listed team for this rule.');if(!RULE_SEVERITIES.includes(input.severity))issue('Choose a listed severity.');
 const kind=input.checkKind===undefined?'manual':input.checkKind;if(!Object.hasOwn(RULE_CHECKS,kind))issue('Choose a listed rule check.');
 const range=RULE_CHECKS[kind].threshold;let threshold=null;if(range){if(!Number.isSafeInteger(input.threshold)||input.threshold<range[0]||input.threshold>range[1])issue(`Enter a whole-number limit from ${range[0]} to ${range[1]}.`);threshold=input.threshold;}else if(input.threshold!==undefined&&input.threshold!==null)issue('This rule check does not use a limit.');
 if(input.enabled!==undefined&&typeof input.enabled!=='boolean')issue('Choose whether the rule is enabled.');
 return {title,description,team:input.team,severity:input.severity,checkKind:kind,threshold,enabled:input.enabled!==false};
}
export async function mutateWorkRule(env,user,input,{verifySession}={}){
 actor(user);if(rank(user)<4)issue('Only administrators can change company work rules.',403,'OVERSIGHT_FORBIDDEN');
 if(!object(input))issue('This request contains unsupported fields.');
 if(input.action==='create'){
  fields(input,['action','requestId','rule']);const requestId=identifier(input.requestId),rule=validateRule(input.rule),id='rule-'+requestId;
  const prior=await one(env.OPS,'SELECT * FROM ops_work_rules WHERE id=?',[id]);if(prior){if(prior.created_by!==user.id)issue('This request reference was already used.',409,'OVERSIGHT_REQUEST_CONFLICT');return {ok:true,replayed:true,rule:ruleRow(prior)};}
  await verify(user,verifySession);const time=new Date().toISOString(),guard='EXISTS(SELECT 1 FROM ops_work_rules WHERE id=? AND last_request_id=? AND revision=1)',params=[id,requestId];
  try{await env.OPS.batch([env.OPS.prepare('INSERT INTO ops_work_rules(id,title,description,team,severity,check_kind,threshold,enabled,revision,last_request_id,created_by,created_at,updated_by,updated_at) VALUES(?,?,?,?,?,?,?,?,1,?,?,?,?,?)').bind(id,rule.title,rule.description,rule.team,rule.severity,rule.checkKind,rule.threshold,rule.enabled?1:0,requestId,user.id,time,user.id,time),audit(env,user,'work_rule_created',id,JSON.stringify({title:rule.title,team:rule.team,severity:rule.severity,checkKind:rule.checkKind}),time,guard,params)]);}catch{issue('The rule could not be saved. Reload and try again.',503,'OVERSIGHT_STORAGE_UNAVAILABLE');}
  return {ok:true,replayed:false,rule:ruleRow(await one(env.OPS,'SELECT * FROM ops_work_rules WHERE id=?',[id]))};
 }
 if(input.action==='update'){
  fields(input,['action','requestId','id','expectedRevision','rule']);const requestId=identifier(input.requestId),expected=revision(input.expectedRevision,1);
  if(typeof input.id!=='string'||!/^[a-z0-9-]{1,80}$/.test(input.id))issue('Choose a listed rule.');const rule=validateRule(input.rule);
  const current=await one(env.OPS,'SELECT * FROM ops_work_rules WHERE id=?',[input.id]);if(!current)issue('This rule no longer exists.',404,'OVERSIGHT_NOT_FOUND');
  if(current.last_request_id===requestId&&Number(current.revision)===expected+1)return {ok:true,replayed:true,rule:ruleRow(current)};
  if(Number(current.revision)!==expected)issue('This rule changed. Reload before saving.',409,'OVERSIGHT_REVISION_CONFLICT');
  await verify(user,verifySession);const time=new Date().toISOString(),version=expected+1,guard='EXISTS(SELECT 1 FROM ops_work_rules WHERE id=? AND revision=? AND last_request_id=?)',params=[input.id,version,requestId];
  try{await env.OPS.batch([env.OPS.prepare('UPDATE ops_work_rules SET title=?,description=?,team=?,severity=?,check_kind=?,threshold=?,enabled=?,revision=?,last_request_id=?,updated_by=?,updated_at=? WHERE id=? AND revision=?').bind(rule.title,rule.description,rule.team,rule.severity,rule.checkKind,rule.threshold,rule.enabled?1:0,version,requestId,user.id,time,input.id,expected),audit(env,user,rule.enabled?'work_rule_updated':'work_rule_disabled',input.id,JSON.stringify({revision:version,enabled:rule.enabled,team:rule.team,severity:rule.severity}),time,guard,params)]);}catch{issue('The rule could not be saved. Reload and try again.',503,'OVERSIGHT_STORAGE_UNAVAILABLE');}
  const after=await one(env.OPS,'SELECT * FROM ops_work_rules WHERE id=?',[input.id]);if(!after||Number(after.revision)!==version||after.last_request_id!==requestId)issue('This rule changed. Reload before saving.',409,'OVERSIGHT_REVISION_CONFLICT');
  return {ok:true,replayed:false,rule:ruleRow(after)};
 }
 issue('Choose whether to create or update a rule.');
}

/** Validates an alert cursor. Missing means "start now"; old cursors are clamped so a long-idle tab does not replay a backlog. */
export function alertCursor(since,now=Date.now()){
 if(since===null||since===undefined||since==='')return {start:true,cursor:new Date(now).toISOString()};
 if(typeof since!=='string'||since.length>40||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d{1,3})?Z$/.test(since)||!Number.isFinite(Date.parse(since)))issue('Send a valid alert cursor.');
 const time=Math.min(Math.max(Date.parse(since),now-ALERT_WINDOW_MS),now);return {start:false,cursor:new Date(time).toISOString()};
}
/** Next cursor: the newest item seen, but never past the newest item of a source that hit its limit (those may have more). */
export function nextAlertCursor(cursor,sources){
 let max=Date.parse(cursor),cap=Infinity;
 for(const source of sources){if(!source?.items?.length)continue;const newest=Math.max(...source.items.map(item=>Date.parse(item.at)).filter(Number.isFinite));if(!Number.isFinite(newest))continue;max=Math.max(max,newest);if(source.items.length>=ALERT_LIMIT)cap=Math.min(cap,newest);}
 return new Date(Math.max(Date.parse(cursor),Math.min(max,cap))).toISOString();
}
/** An ISO-8601 UTC time in the source commerce tables' "YYYY-MM-DD HH:MM:SS" text format (rounded down to the second). */
export function sourceTimeText(iso){return String(iso).replace('T',' ').slice(0,19);}
export async function getAlerts(env,user,since){
 actor(user);const start=alertCursor(since);if(start.start)return {cursor:start.cursor,alerts:[],intervalSeconds:20};
 const scope=await scopeFor(env,user),cursor=start.cursor,teams=new Set(scope.teams);
 const wantLeads=scope.admin||teams.has('sales'),wantOrders=scope.admin||['sales','buying','shipping'].some(team=>teams.has(team)),allMessages=scope.admin||scope.isManager;
 // Raw column comparisons so each poll is an index range scan, never a datetime() full scan. Operations rows store
 // ISO-8601 UTC (the cursor's own format); source commerce rows store "YYYY-MM-DD HH:MM:SS" UTC, so the cursor is
 // given to them in that format. Source rows are re-checked below in case any were stored in another format.
 const sourceCursor=sourceTimeText(cursor);
 const wantEscalations=scope.admin||scope.isManager;
 const nowIso=new Date().toISOString();
 const wantApprovals=scope.admin||scope.managed.includes('sales');
 const [leadRows,orderRows,handoffs,messages,steps,coaching,escalations,reminders,approvals]=await Promise.all([
  wantLeads?optional(sourceDb(env,'parts_requests'),'SELECT id,created_at FROM parts_requests WHERE created_at>=? ORDER BY created_at,id LIMIT ?',[sourceCursor,ALERT_LIMIT]):null,
  wantOrders?optional(sourceDb(env,'orders'),'SELECT id,order_number,created_at FROM orders WHERE created_at>=? ORDER BY created_at,id LIMIT ?',[sourceCursor,ALERT_LIMIT]):null,
  optional(env.OPS,"SELECT id,module,record_id,department,updated_at FROM ops_deal_handoffs WHERE assigned_to=? AND status<>'completed' AND updated_at>=? ORDER BY updated_at,id LIMIT ?",[user.id,cursor,ALERT_LIMIT]),
  optional(env.OPS,`SELECT m.id,m.module,m.record_id,m.actor_name,m.created_at FROM ops_record_messages m WHERE m.created_at>=? AND m.actor_id<>? ${allMessages?'':'AND EXISTS(SELECT 1 FROM record_state s WHERE s.module=m.module AND s.record_id=m.record_id AND s.assigned_to=?)'} ORDER BY m.created_at,m.id LIMIT ?`,allMessages?[cursor,user.id,ALERT_LIMIT]:[cursor,user.id,user.id,ALERT_LIMIT]),
  optional(env.OPS,"SELECT id,module,record_id,team,updated_at FROM ops_handoff_steps WHERE assigned_to=? AND status='assigned' AND updated_at>=? ORDER BY updated_at,id LIMIT ?",[user.id,cursor,ALERT_LIMIT]),
  optional(env.OPS,"SELECT id,module,record_id,to_stage,outcome,findings_json,created_at FROM ops_stage_prechecks WHERE actor_id=? AND outcome IN ('warning','block') AND created_at>=? ORDER BY created_at,id LIMIT ?",[user.id,cursor,ALERT_LIMIT]),
  // 3-warning escalations (owner-alerts-schema.sql) for the agent's team managers and administrators.
  wantEscalations?optional(env.OPS,`SELECT id,agent_name,team,event_count,created_at FROM ops_owner_escalations WHERE created_at>=? AND agent_id<>? ${scope.admin?'':'AND team IN (SELECT value FROM json_each(?))'} ORDER BY created_at,id LIMIT ?`,scope.admin?[cursor,user.id,ALERT_LIMIT]:[cursor,user.id,JSON.stringify(scope.managed),ALERT_LIMIT]):null,
  // Call-back and follow-up reminders the person set, once their time comes (crm-schema.sql).
  optional(env.OPS,"SELECT id,module,record_id,kind,title,due_at FROM ops_crm_followups WHERE created_by=? AND status='open' AND due_at>=? AND due_at<=? ORDER BY due_at,id LIMIT ?",[user.id,cursor,nowIso,ALERT_LIMIT]),
  // Lead moves waiting for a Sales manager's check (dashboards-schema.sql).
  wantApprovals?optional(env.OPS,"SELECT id,module,record_id,requested_name,created_at FROM ops_stage_requests WHERE status='pending' AND created_at>=? AND requested_by<>? ORDER BY created_at,id LIMIT ?",[cursor,user.id,ALERT_LIMIT]):null
 ]);
 const floor=cursor.slice(0,19)+'.000Z',newSince=row=>{const at=isoTime(String(row.created_at||''));return !!at&&at>=floor;};
 const leads=leadRows&&leadRows.filter(newSince),orders=orderRows&&orderRows.filter(newSince);
 const sources=[
  {kind:'lead',items:(leads||[]).map(row=>({key:'lead:'+row.id,kind:'lead',module:'leads',recordId:String(row.id),title:'New lead #'+row.id,at:isoTime(row.created_at)}))},
  {kind:'order',items:(orders||[]).map(row=>({key:'order:'+row.id,kind:'order',module:'orders',recordId:String(row.id),title:'New order '+(row.order_number?String(row.order_number).slice(0,60):'#'+row.id),at:isoTime(row.created_at)}))},
  {kind:'handoff',items:(handoffs||[]).map(row=>({key:'handoff:'+row.id,kind:'handoff',module:row.module,recordId:String(row.record_id),title:(row.department==='buying'?'Buying':'Support')+' handoff assigned to you',at:isoTime(row.updated_at)}))},
  {kind:'handoff',items:(steps||[]).map(row=>({key:'step:'+row.id+':'+row.updated_at,kind:'handoff',module:row.module,recordId:String(row.record_id),title:(TEAM_LABELS[row.team]||'Team')+' step assigned to you',at:isoTime(row.updated_at)}))},
  // Rows without a coaching code still move the cursor but are never shown.
  {kind:'coaching',items:(coaching||[]).map(row=>coachingAlert(row)||{key:'coaching:'+row.id,skip:true,at:isoTime(row.created_at)})},
  {kind:'escalation',items:(escalations||[]).map(row=>({key:'escalation:'+row.id,kind:'escalation',module:'',recordId:'',team:OVERSIGHT_TEAMS.includes(row.team)?row.team:'',title:`Escalation: ${String(row.agent_name||'A team member').split(/\s+/)[0].replace(/[^\p{L}'-]/gu,'').slice(0,40)||'A team member'}${TEAM_LABELS[row.team]?' ('+TEAM_LABELS[row.team]+')':''} had ${Number(row.event_count)||3} stage warnings or blocks in 24 hours`,at:isoTime(row.created_at)}))},
  {kind:'reminder',items:(reminders||[]).map(row=>({key:'reminder:'+row.id+':'+row.due_at,kind:'reminder',module:row.module,recordId:String(row.record_id),title:'Reminder: '+String(row.title||'Follow-up').slice(0,160),at:isoTime(row.due_at)}))},
  {kind:'approval',items:(approvals||[]).map(row=>({key:'approval:'+row.id,kind:'approval',module:row.module,recordId:String(row.record_id),title:`${String(row.requested_name||'An agent').split(/\s+/)[0].slice(0,40)||'An agent'} asks to move lead #${String(row.record_id).slice(0,40)} to Negotiating`,at:isoTime(row.created_at)}))},
  {kind:'message',items:(messages||[]).map(row=>({key:'message:'+row.id,kind:'message',module:row.module,recordId:String(row.record_id),title:'New message from '+(String(row.actor_name||'a team member').slice(0,80)),at:isoTime(row.created_at)}))}
 ].map(source=>({...source,items:source.items.filter(item=>item.at)}));
 const alerts=sources.flatMap(source=>source.items).filter(item=>!item.skip).sort((a,b)=>a.at.localeCompare(b.at)||a.key.localeCompare(b.key));
 return {cursor:nextAlertCursor(cursor,sources),alerts,intervalSeconds:20,unavailable:[[wantLeads,leads,'leads'],[wantOrders,orders,'orders'],[true,handoffs===null&&steps===null?null:true,'handoffs'],[true,messages,'messages']].filter(([want,value])=>want&&value===null).map(([, ,name])=>name)};
}
