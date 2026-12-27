// User setup controls: company email domain, JustCall number and login email chosen on an invitation,
// and which managers the administrator allows to invite team members.
import { normalizePhone } from './comms.js';
import { validEmail } from './mailer.js';

function issue(message,status=400,code='USER_SETUP_INVALID'){const error=new Error(message);error.status=status;error.code=code;error.userSetup=true;throw error;}
const missingTable=error=>/no such table/i.test(String(error?.message||error));
const active=user=>!!user?.id&&user.is_active!==0&&user.is_active!==false;

/** Company email domains from the STAFF_EMAIL_DOMAINS setting (comma separated). Empty means any email is accepted, as today. */
export function staffEmailDomains(env){
 return String(env?.STAFF_EMAIL_DOMAINS||'').split(',').map(d=>d.trim().toLowerCase().replace(/^@/,'')).filter(d=>/^[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$/.test(d)).slice(0,10);
}
export function checkStaffEmail(env,email){
 const domains=staffEmailDomains(env);if(!domains.length)return;
 if(!domains.includes(String(email).split('@').pop()))issue(`Use a company email address ending in ${domains.map(d=>'@'+d).join(' or ')}.`,400,'USER_SETUP_EMAIL_DOMAIN');
}

/** Optional JustCall number, JustCall login email and manager choice from the invitation form. */
export function inviteTools(input){
 const out={justcallLine:'',justcallEmail:'',asManager:false};
 if(input.asManager!==undefined){if(typeof input.asManager!=='boolean')issue('Choose whether this person joins as the team manager.');out.asManager=input.asManager;}
 if(input.justcallLine!==undefined&&input.justcallLine!==''){if(typeof input.justcallLine!=='string'||!(out.justcallLine=normalizePhone(input.justcallLine)))issue('Enter the JustCall number with country code, for example +1 555 555 0100, or leave it empty.');}
 if(input.justcallEmail!==undefined&&input.justcallEmail!==''){const email=typeof input.justcallEmail==='string'?input.justcallEmail.trim().toLowerCase():'';if(!validEmail(email))issue('Enter the JustCall login email, or leave it empty.');out.justcallEmail=email;}
 return out;
}
const hasTools=tools=>!!(tools?.justcallLine||tools?.justcallEmail||tools?.asManager);
export async function requireInviteTools(env,tools){
 if(!hasTools(tools))return;
 try{await env.OPS.prepare('SELECT 1 FROM ops_invite_setup LIMIT 1').first();}catch{issue('Apply user-setup-schema.sql before adding a JustCall number, a JustCall login or a manager choice to an invitation.',503,'USER_SETUP_UNAVAILABLE');}
}
export async function saveInviteTools(env,inviteId,tools){
 if(!hasTools(tools))return;
 await env.OPS.prepare('INSERT OR REPLACE INTO ops_invite_setup(invite_id,justcall_line,justcall_email,as_manager,created_at) VALUES(?,?,?,?,?)').bind(inviteId,tools.justcallLine,tools.justcallEmail,tools.asManager?1:0,new Date().toISOString()).run();
}
/** The invitation's setup choices; none when the table is not set up. Other storage errors are thrown. */
export async function readInviteTools(env,inviteId){
 try{const row=await env.OPS.prepare('SELECT justcall_line,justcall_email,as_manager FROM ops_invite_setup WHERE invite_id=?').bind(inviteId).first();return {justcallLine:row?.justcall_line||'',justcallEmail:row?.justcall_email||'',asManager:Number(row?.as_manager)===1};}
 catch(error){if(missingTable(error))return {justcallLine:'',justcallEmail:'',asManager:false};throw error;}
}
/** Statement that saves the JustCall choices as the new person's communication settings, or null when there are none. */
export function inviteToolsStatement(env,userId,tools,requestId,now){
 if(!tools?.justcallLine&&!tools?.justcallEmail)return null;
 const prefs={emailClient:'system',displayName:'',signature:'',justcallEmail:tools.justcallEmail,justcallLine:tools.justcallLine};
 return env.OPS.prepare('INSERT OR IGNORE INTO ops_communication_preferences(user_id,schema_version,preferences_json,revision,last_request_id,updated_at) VALUES(?,1,?,1,?,?)').bind(userId,JSON.stringify(prefs),requestId,now);
}

/** Administrators can always invite. A manager can invite only after the administrator allows it. */
export async function canInvite(env,user){
 if(!active(user))return false;
 if(user.role==='admin')return true;
 if(user.role!=='manager')return false;
 try{return Number((await env.OPS.prepare('SELECT can_invite FROM ops_invite_permissions WHERE user_id=?').bind(user.id).first())?.can_invite)===1;}
 catch{return false;}
}
function adminOnly(user){if(!active(user)||user.role!=='admin')issue('Only the administrator can choose which managers may invite.',403,'USER_SETUP_FORBIDDEN');}

export async function listInvitePermissions(env,user){
 adminOnly(user);
 const managers=(await env.IDENTITY.prepare("SELECT id,name,email FROM users WHERE role='manager' AND is_active=1 ORDER BY name LIMIT 200").all()).results||[];
 let rows=[],ready=true;
 try{rows=(await env.OPS.prepare('SELECT user_id,can_invite,revision FROM ops_invite_permissions').all()).results||[];}
 catch(error){if(!missingTable(error))throw error;ready=false;}
 const byId=new Map(rows.map(r=>[r.user_id,r]));
 return {ready,managers:managers.map(m=>({userId:m.id,name:m.name||m.email,email:m.email,canInvite:Number(byId.get(m.id)?.can_invite)===1,revision:Number(byId.get(m.id)?.revision)||0}))};
}
export async function saveInvitePermission(env,user,input){
 adminOnly(user);
 if(!input||typeof input!=='object'||typeof input.userId!=='string'||typeof input.canInvite!=='boolean'||!Number.isInteger(input.expectedRevision)||input.expectedRevision<0)issue('Choose a manager and whether they may invite.');
 const target=await env.IDENTITY.prepare("SELECT id,name FROM users WHERE id=? AND role='manager' AND is_active=1").bind(input.userId).first();
 if(!target)issue('That person is not an active manager.',404,'USER_SETUP_NOT_FOUND');
 const now=new Date().toISOString(),next=input.expectedRevision+1;
 let result;
 try{
  result=input.expectedRevision===0
   ?await env.OPS.prepare('INSERT OR IGNORE INTO ops_invite_permissions(user_id,can_invite,revision,updated_by,updated_at) VALUES(?,?,1,?,?)').bind(target.id,input.canInvite?1:0,user.id,now).run()
   :await env.OPS.prepare('UPDATE ops_invite_permissions SET can_invite=?,revision=?,updated_by=?,updated_at=? WHERE user_id=? AND revision=?').bind(input.canInvite?1:0,next,user.id,now,target.id,input.expectedRevision).run();
 }catch(error){if(missingTable(error))issue('Apply user-setup-schema.sql before allowing managers to invite.',503,'USER_SETUP_UNAVAILABLE');throw error;}
 if(Number(result?.meta?.changes)!==1)issue('Someone changed this setting. Reload and try again.',409,'USER_SETUP_CONFLICT');
 await env.OPS.prepare("INSERT INTO events(id,actor_id,actor_name,actor_role,action,module,record_id,outcome,detail,created_at) VALUES(?,?,?,?,'invite_permission_changed','users',?,'completed',?,?)").bind(crypto.randomUUID(),user.id,String(user.name||'').slice(0,200),user.role,target.id,input.canInvite?'May invite team members':'May not invite team members',now).run().catch(()=>{});
 return {ok:true,userId:target.id,canInvite:input.canInvite,revision:next};
}
