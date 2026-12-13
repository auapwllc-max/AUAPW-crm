// Team workspaces and access levels for the operations portal (build phase 1).
//
// The staging sign-in role stays the authority for the most a person can ever
// reach (sales < staff < manager < admin). This module only narrows it:
// - Administrators see every workspace.
// - Managers see every workspace except Parts & inventory.
// - A Sales or Staff account with a saved team sees only that team's
//   workspaces. With Limited access it also sees only the leads and orders
//   assigned to it (or handed to its department); with All access it sees
//   every record in its team's workspaces.
// - A Sales or Staff account without a saved team keeps today's behaviour, so
//   applying this migration changes nothing until an administrator assigns
//   teams.
// Only an administrator can save a team, access level or assistant setting.

const ROLE_RANK = Object.freeze({customer:0,sales:1,staff:2,manager:3,admin:4});
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;

export const PORTAL_TEAMS = Object.freeze([
 {key:'sales',label:'Sales',landing:'leads',modules:['leads','orders','customers','chats','contacts'],description:'Leads board, the customer conversation and the orders they won.'},
 {key:'billing',label:'Billing',landing:'team/billing',modules:['orders','disputes','refunds','returns'],description:'Won orders waiting for an invoice or payment, plus disputes and refunds.'},
 {key:'buying_shipping',label:'Buying & Shipping',landing:'team/buying_shipping',modules:['orders','suppliers','parts','returns'],description:'Paid orders to source and ship, suppliers and part details.'},
 {key:'support',label:'Support',landing:'team/support',modules:['tickets','orders','returns','disputes','chats','contacts','customers'],description:'Shipped orders, customer follow-up, disputes and returns.'},
 {key:'marketing',label:'Marketing',landing:'overview',modules:[],description:'Lead sources and reports only. No customer records.'},
 {key:'developer',label:'Developer',landing:'settings',modules:[],description:'System status and integration health. No customer records or money figures.'},
]);
export const ACCESS_LEVELS = Object.freeze([
 {value:'limited',label:'Limited',description:'Only the leads and orders assigned to this person.'},
 {value:'all',label:'All',description:'Every record in this team’s workspaces.'},
]);
// Workspaces a manager does not see. Inventory stays with the administrator.
export const MANAGER_HIDDEN_MODULES = Object.freeze(['parts']);
// Limited access narrows these record lists to assigned work.
export const ASSIGNED_WORK_MODULES = Object.freeze(['leads','orders']);
const TEAM_ROLES = Object.freeze(['sales','staff']);

function roleRank(user){return typeof user?.role==='string'&&Object.hasOwn(ROLE_RANK,user.role)&&user.is_active!==0&&user.is_active!==false?ROLE_RANK[user.role]:0;}
function issue(message,status=400,code='PORTAL_ACCESS_INVALID'){const error=new Error(message);error.status=status;error.code=code;error.portalAccess=true;throw error;}
// Returns the team with this key, or null.
export function portalTeam(key){return PORTAL_TEAMS.find(team=>team.key===key)||null;}

// Attaches the saved team settings to a signed-in user. A missing table means
// the migration is not applied yet, so everyone keeps today's access. Any other
// storage failure stops the request rather than guessing.
export async function withPortalAccess(env,user){
 if(!user||typeof user!=='object')return user;
 const base={...user,portalTeam:null,accessLevel:roleRank(user)>=3?'all':'limited',assistantEnabled:true,portalAccessReady:false};
 if(!TEAM_ROLES.includes(user.role)||typeof user.id!=='string'||!user.id||user.email==='break-glass@local')return {...base,portalAccessReady:true};
 if(typeof env?.OPS?.prepare!=='function')return base;
 let row;
 try{row=await env.OPS.prepare('SELECT team,access_level,assistant_enabled FROM ops_portal_access WHERE user_id=?').bind(user.id).first();}
 catch(error){if(/no such table/i.test(String(error?.message||'')))return base;issue('Your team access could not be verified. Refresh after the connection is restored.',503,'PORTAL_ACCESS_UNAVAILABLE');}
 if(!row)return {...base,portalAccessReady:true};
 if(!portalTeam(row.team)||!ACCESS_LEVELS.some(level=>level.value===row.access_level))issue('Your saved team access needs an administrator review.',503,'PORTAL_ACCESS_INVALID');
 return {...base,portalTeam:row.team,accessLevel:row.access_level,assistantEnabled:Number(row.assistant_enabled)!==0,portalAccessReady:true};
}

// True when the user's saved team (or manager/admin role) includes this workspace.
export function teamAllowsModule(user,key){
 const level=roleRank(user);
 if(level>=4)return true;
 if(level===3)return !MANAGER_HIDDEN_MODULES.includes(key);
 const team=user?.portalTeam?portalTeam(user.portalTeam):null;
 if(!team)return !user?.portalTeam;
 return team.modules.includes(key);
}
// True for a Sales or Staff account with a saved team and Limited access.
export function isLimitedTeamUser(user){return roleRank(user)>0&&roleRank(user)<3&&!!user?.portalTeam&&user.accessLevel!=='all';}
// True when this workspace's records are narrowed to the user's assigned work.
export function limitsToAssignedWork(user,key){return isLimitedTeamUser(user)&&ASSIGNED_WORK_MODULES.includes(key);}
// True unless the administrator turned the assistant off for this user.
export function assistantAllowed(user){return user?.assistantEnabled!==false;}
// Throws ASSISTANT_DISABLED (403) when the assistant is off for this user.
export function requireAssistant(user){if(!assistantAllowed(user))issue('The assistant is turned off for your account. Ask an administrator to turn it on.',403,'ASSISTANT_DISABLED');}
export function landingFor(user){
 const team=user?.portalTeam?portalTeam(user.portalTeam):null;
 return team?team.landing:'overview';
}
export function portalAccessSummary(user){
 const team=user?.portalTeam?portalTeam(user.portalTeam):null;
 return {team:team?.key||null,teamLabel:team?.label||null,accessLevel:user?.accessLevel||'limited',assistantEnabled:assistantAllowed(user),landing:landingFor(user),ready:user?.portalAccessReady===true};
}

function requireAdmin(actor){
 if(!actor||typeof actor.id!=='string'||!actor.id)issue('Sign in as an administrator to manage team access.',401,'UNAUTHORIZED');
 if(actor.role!=='admin'||actor.is_active===false||actor.is_active===0)issue('Only the administrator can change team access.',403,'FORBIDDEN');
}
function ops(env){if(typeof env?.OPS?.prepare!=='function'||typeof env.OPS.batch!=='function')issue('Team access storage is not connected.',503,'PORTAL_ACCESS_UNAVAILABLE');return env.OPS;}
function storage(error){if(error?.code&&String(error.code).startsWith('PORTAL_ACCESS'))throw error;if(error?.status===403||error?.status===401)throw error;issue('Team access storage could not be verified. No change is confirmed.',503,'PORTAL_ACCESS_UNAVAILABLE');}

export async function listPortalAccess(env,actor){
 requireAdmin(actor);const db=ops(env);
 if(typeof env?.READ?.prepare!=='function')issue('Team accounts could not be read.',503,'PORTAL_ACCESS_UNAVAILABLE');
 let staff,saved;
 try{
  staff=(await env.READ.prepare("SELECT id,name,email,role,is_active FROM users WHERE role IN ('sales','staff','manager','admin') ORDER BY name,id").bind().all()).results||[];
  saved=(await db.prepare('SELECT user_id,team,access_level,assistant_enabled,revision,updated_by,updated_at FROM ops_portal_access').bind().all()).results||[];
 }catch(error){storage(error);}
 const byUser=new Map(saved.map(row=>[row.user_id,row]));
 return {teams:PORTAL_TEAMS,accessLevels:ACCESS_LEVELS,managerHidden:MANAGER_HIDDEN_MODULES,
  rows:staff.map(person=>{const row=byUser.get(person.id);const editable=TEAM_ROLES.includes(person.role);
   return {id:person.id,name:person.name,email:person.email,role:person.role,isActive:Number(person.is_active)===1,editable,
    team:editable?row?.team||null:null,accessLevel:editable?row?.access_level||'limited':person.role==='manager'||person.role==='admin'?'all':'limited',
    assistantEnabled:editable?row?Number(row.assistant_enabled)!==0:true:true,revision:editable?Number(row?.revision||0):0,updatedAt:row?.updated_at||null};})};
}

function accessInput(input){
 if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(key=>!['requestId','userId','team','accessLevel','assistantEnabled','expectedRevision'].includes(key)))issue('The team access form contains unsupported fields.');
 if(typeof input.requestId!=='string'||!UUID.test(input.requestId))issue('Use a valid request ID.');
 if(typeof input.userId!=='string'||!input.userId||input.userId.length>200)issue('Choose a team member.');
 if(input.team!==null&&!portalTeam(input.team))issue('Choose Sales, Billing, Buying & Shipping, Support, Marketing or Developer.');
 if(!ACCESS_LEVELS.some(level=>level.value===input.accessLevel))issue('Choose Limited or All access.');
 if(typeof input.assistantEnabled!=='boolean')issue('Choose whether the assistant is on.');
 if(!Number.isInteger(input.expectedRevision)||input.expectedRevision<0||input.expectedRevision>2147483646)issue('Refresh Team & users and try again.');
 return {requestId:input.requestId.toLowerCase(),userId:input.userId,team:input.team,accessLevel:input.accessLevel,assistantEnabled:input.assistantEnabled,expectedRevision:input.expectedRevision};
}

export async function savePortalAccess(env,actor,input,{verifySession}={}){
 requireAdmin(actor);const values=accessInput(input),db=ops(env);
 if(typeof verifySession==='function'){let current;try{current=await verifySession();}catch{current=null;}requireAdmin(current);if(current.id!==actor.id)issue('The signed-in administrator changed. Refresh and try again.',403,'PORTAL_ACCESS_ACTOR_CHANGED');}
 let target;
 try{target=await env.READ.prepare('SELECT id,name,role,is_active FROM users WHERE id=?').bind(values.userId).first();}catch(error){storage(error);}
 if(!target||Number(target.is_active)!==1)issue('Choose an active team member.',404,'PORTAL_ACCESS_USER_NOT_FOUND');
 if(!TEAM_ROLES.includes(target.role))issue('Managers and administrators already see every team. Teams apply to Sales and Staff accounts.',409,'PORTAL_ACCESS_ROLE');
 const now=new Date().toISOString(),eventId='portal-access:'+values.requestId;
 const detail=JSON.stringify({userId:target.id,name:target.name,team:values.team,accessLevel:values.accessLevel,assistantEnabled:values.assistantEnabled,previousRevision:values.expectedRevision});
 const change=values.team===null
  ?db.prepare('DELETE FROM ops_portal_access WHERE user_id=? AND revision=?').bind(target.id,values.expectedRevision)
  :values.expectedRevision===0
   ?db.prepare('INSERT INTO ops_portal_access(user_id,team,access_level,assistant_enabled,revision,updated_by,updated_at) VALUES(?,?,?,?,1,?,?) ON CONFLICT(user_id) DO NOTHING').bind(target.id,values.team,values.accessLevel,values.assistantEnabled?1:0,actor.id,now)
   :db.prepare('UPDATE ops_portal_access SET team=?,access_level=?,assistant_enabled=?,revision=revision+1,updated_by=?,updated_at=? WHERE user_id=? AND revision=?').bind(values.team,values.accessLevel,values.assistantEnabled?1:0,actor.id,now,target.id,values.expectedRevision);
 const audit=db.prepare("INSERT INTO events(id,actor_id,actor_name,actor_role,action,module,record_id,outcome,detail) SELECT ?,?,?,?,'portal_access_changed','users',?,?,? WHERE changes()=1 AND NOT EXISTS(SELECT 1 FROM events WHERE id=?)")
  .bind(eventId,actor.id,String(actor.name||actor.email||'Administrator').slice(0,200),actor.role,target.id,values.team===null?'cleared':values.accessLevel,detail,eventId);
 let result;
 try{result=await db.batch([change,audit]);}catch(error){storage(error);}
 const changed=Number(result?.[0]?.meta?.changes)===1;
 if(!changed&&!(values.team===null&&values.expectedRevision===0))issue('Someone changed this person’s access while you were editing. Refresh Team & users and try again.',409,'PORTAL_ACCESS_CONFLICT');
 let saved;try{saved=await db.prepare('SELECT team,access_level,assistant_enabled,revision,updated_at FROM ops_portal_access WHERE user_id=?').bind(target.id).first();}catch(error){storage(error);}
 return {ok:true,eventId:changed?eventId:null,user:{id:target.id,name:target.name,role:target.role},
  access:saved?{team:saved.team,accessLevel:saved.access_level,assistantEnabled:Number(saved.assistant_enabled)!==0,revision:Number(saved.revision),updatedAt:saved.updated_at}:{team:null,accessLevel:'limited',assistantEnabled:true,revision:0,updatedAt:null}};
}
