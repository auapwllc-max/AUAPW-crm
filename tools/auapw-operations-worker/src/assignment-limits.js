// Per-agent limit on open work for automatic assignment (requested with build
// phase 5). Managers and the administrator set how many open leads and orders
// one agent can hold; automatic assignment skips an agent at their limit.
// Manual assignment by a manager is not limited.
import { rank, rows, one } from './data.js';

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
function issue(message,status=400,code='LIMIT_INVALID'){const error=new Error(message);error.status=status;error.code=code;error.assignmentLimit=true;throw error;}
function missingTable(error){return /no such table/i.test(String(error?.message||''));}

// Open work for the agent whose id is in `column`: assigned leads and orders
// that are not won, lost or finished, plus orders they hold in a team queue.
export function openWorkSql(column){
 return `((SELECT count(*) FROM record_state ow WHERE ow.assigned_to=${column} AND ow.status IN ('unreviewed','in_progress','follow_up') AND NOT EXISTS(SELECT 1 FROM ops_lead_stages ol WHERE ow.module='leads' AND ol.record_id=ow.record_id AND ol.stage IN ('won','lost')))+(SELECT count(*) FROM ops_order_flow owf WHERE owf.assigned_to=${column} AND owf.team<>'done'))`;
}
// SQL condition: the agent in `column` is below their limit, or has none.
export function underLimitSql(column){return `NOT EXISTS(SELECT 1 FROM ops_assignment_limits al WHERE al.user_id=${column} AND al.max_open<=${openWorkSql(column)})`;}

function requireManager(user){if(rank(user)<3)issue('Only managers and the administrator can set work limits.',403,'LIMIT_FORBIDDEN');}

export async function listAssignmentLimits(env,user){
 requireManager(user);
 const people=await rows(env.READ,"SELECT id,name,email,role,is_active FROM users WHERE role IN ('sales','staff') ORDER BY name,id");
 let saved=[],ready=true;
 try{saved=await rows(env.OPS,`SELECT p.value AS user_id,l.max_open,l.revision,${openWorkSql('p.value')} AS open_work FROM json_each(?) p LEFT JOIN ops_assignment_limits l ON l.user_id=p.value`,[JSON.stringify(people.map(person=>person.id))]);}
 catch(error){if(!missingTable(error))throw error;ready=false;}
 const byUser=new Map(saved.map(row=>[row.user_id,row]));
 return {ready,rows:people.map(person=>{const row=byUser.get(person.id);return {id:person.id,name:person.name||person.email,role:person.role,isActive:Number(person.is_active)===1,maxOpen:row?.max_open??null,revision:Number(row?.revision||0),openWork:row?Number(row.open_work):null};})};
}

export async function saveAssignmentLimit(env,user,input,{verifySession}={}){
 requireManager(user);
 if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(key=>!['requestId','userId','maxOpen','expectedRevision'].includes(key)))issue('The limit form contains unsupported fields.');
 if(typeof input.requestId!=='string'||!UUID.test(input.requestId))issue('Use a valid request ID.');
 if(typeof input.userId!=='string'||!input.userId||input.userId.length>200)issue('Choose an agent.');
 if(input.maxOpen!==null&&(!Number.isInteger(input.maxOpen)||input.maxOpen<1||input.maxOpen>500))issue('Enter a limit from 1 to 500, or clear it for no limit.');
 if(!Number.isInteger(input.expectedRevision)||input.expectedRevision<0||input.expectedRevision>2147483646)issue('Refresh the page and try again.');
 const agent=await one(env.READ,"SELECT id,name,role,is_active FROM users WHERE id=?",[input.userId]);
 if(!agent||!['sales','staff'].includes(agent.role))issue('Limits apply to Sales and Staff agents.',404,'LIMIT_AGENT_NOT_FOUND');
 if(typeof verifySession==='function'){let live;try{live=await verifySession();}catch{live=null;}if(!live||live.id!==user.id||rank(live)<3)issue('Your account changed. Reload before saving.',403,'LIMIT_SESSION_CHANGED');}
 const time=new Date().toISOString(),name=String(user.name||user.email||'Manager').slice(0,200);
 const change=input.maxOpen===null
  ?env.OPS.prepare('DELETE FROM ops_assignment_limits WHERE user_id=? AND revision=?').bind(agent.id,input.expectedRevision)
  :input.expectedRevision===0
   ?env.OPS.prepare('INSERT INTO ops_assignment_limits(user_id,max_open,revision,updated_by,updated_at) VALUES(?,?,1,?,?) ON CONFLICT(user_id) DO NOTHING').bind(agent.id,input.maxOpen,user.id,time)
   :env.OPS.prepare('UPDATE ops_assignment_limits SET max_open=?,revision=revision+1,updated_by=?,updated_at=? WHERE user_id=? AND revision=?').bind(input.maxOpen,user.id,time,agent.id,input.expectedRevision);
 const audit=env.OPS.prepare("INSERT INTO events(id,actor_id,actor_name,actor_role,action,module,record_id,outcome,detail) SELECT ?,?,?,?,'assignment_limit_changed','users',?,?,? WHERE changes()=1").bind('assignment-limit:'+input.requestId.toLowerCase(),user.id,name,user.role,agent.id,input.maxOpen===null?'cleared':String(input.maxOpen),JSON.stringify({agent:agent.name,maxOpen:input.maxOpen}));
 let result;try{result=await env.OPS.batch([change,audit]);}catch(error){if(missingTable(error))issue('Work limits are not set up yet.',503,'LIMIT_UNAVAILABLE');issue('The limit could not be saved.',503,'LIMIT_UNAVAILABLE');}
 if(Number(result?.[0]?.meta?.changes)!==1&&!(input.maxOpen===null&&input.expectedRevision===0))issue('Someone changed this limit while you were editing. Refresh and try again.',409,'LIMIT_CONFLICT');
 const saved=await one(env.OPS,'SELECT max_open,revision FROM ops_assignment_limits WHERE user_id=?',[agent.id]);
 return {ok:true,userId:agent.id,maxOpen:saved?.max_open??null,revision:Number(saved?.revision||0)};
}
