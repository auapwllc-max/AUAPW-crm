// Email invitations to a team dashboard. An administrator picks the person's dashboard; the invited
// person opens the link, chooses their own password and signs in to the operations portal.
// The link token is random (256 bits), shown once, kept only as a SHA-256 hash, and expires in 7 days.
import { hashTemporaryPassword, validateTemporaryPassword } from './team-users.js';
import { sendEmail, emailConfigured, validEmail } from './mailer.js';
import { inviteOptions, saveInviteOptions, readInviteOptions, saveInvitePhone, readInvitePhone } from './access-plan.js';
import { normalizePhone } from './comms.js';
import { canInvite, checkStaffEmail, staffEmailDomains, inviteTools, requireInviteTools, saveInviteTools, readInviteTools, inviteToolsStatement } from './user-setup.js';

export const INVITE_DASHBOARDS=Object.freeze([
 {value:'sales',label:'Sales agent',role:'sales',teams:['sales'],departments:[],finance:false,managerLabel:'Sales manager',description:'Leads, quotes, customers, email and calls.'},
 {value:'support',label:'Support agent',role:'staff',teams:['support'],departments:['support'],finance:false,managerLabel:'Support manager',description:'Tickets, returns, customer follow-up, email and calls.'},
 {value:'finance',label:'Finance agent',role:'staff',teams:[],departments:[],finance:true,adminOnly:true,description:'Invoices first, then payments by every method, email and calls.'},
 {value:'buying_shipping',label:'Buying & Shipping',role:'staff',teams:['buying','shipping'],departments:['buying'],finance:false,managerLabel:'Buying & Shipping manager',description:'One dashboard for supplier buying, shipments and tracking, email and calls.'},
]);
const DASH=new Map(INVITE_DASHBOARDS.map(item=>[item.value,item]));
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const TTL_MS=7*24*3600e3;

function issue(message,status=400,code='INVITE_INVALID_REQUEST'){const error=new Error(message);error.status=status;error.code=code;error.invite=true;throw error;}
// Administrators invite anyone. A manager invites agents only, once the administrator allows it, and sees only their own invitations.
async function inviter(env,user){if(!(await canInvite(env,user)))issue('Only the administrator, or a manager the administrator allows, can invite team members.',403,'INVITE_FORBIDDEN');return {isAdmin:user.role==='admin'};}
const dashboardsFor=who=>INVITE_DASHBOARDS.filter(d=>who.isAdmin||!d.adminOnly).map(({value,label,description,managerLabel})=>({value,label,description,...(who.isAdmin&&managerLabel?{managerLabel}:{})}));
function ops(env){if(typeof env?.OPS?.prepare!=='function')issue('Invitation storage is not connected.',503,'INVITE_STORAGE_UNAVAILABLE');return env.OPS;}
function identity(env){if(typeof env?.IDENTITY?.prepare!=='function')issue('Team account storage is not connected.',503,'INVITE_STORAGE_UNAVAILABLE');return env.IDENTITY;}
async function q(db,sql,params=[],mode='all'){try{const s=db.prepare(sql).bind(...params);if(mode==='first')return await s.first();if(mode==='run')return await s.run();return (await s.all()).results||[];}catch(error){if(error?.invite)throw error;issue('Invitation storage could not be reached. Try again.',503,'INVITE_STORAGE_UNAVAILABLE');}}
const hex=bytes=>Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('');
async function sha256(text){return hex(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text))));}
function tokenValue(value){if(typeof value!=='string'||!/^[a-f0-9]{64}$/.test(value))issue('This invitation link is not valid. Ask your administrator for a new one.',404,'INVITE_NOT_FOUND');return value;}
function view(row){const d=DASH.get(row.dashboard);const expired=row.status==='pending'&&Date.parse(row.expires_at)<Date.now();return {id:row.id,name:row.name,email:row.email,phone:row.phone||'',dashboard:row.dashboard,dashboardLabel:(Number(row.as_manager)===1&&d?.managerLabel)||d?.label||row.dashboard,asManager:Number(row.as_manager)===1,status:expired?'expired':row.status,emailStatus:row.email_status,createdAt:row.created_at,createdByName:row.created_by_name,expiresAt:row.expires_at,acceptedAt:row.accepted_at||null};}

export function inviteLink(origin,token){return `${String(origin).replace(/\/+$/,'')}/invite#${token}`;}
function inviteMessage(name,label,link,expiresAt){
 return `Hello ${name},\n\nYou have been invited to the AUAPW operations portal as ${label}.\n\nOpen this link to choose your password and sign in:\n${link}\n\nThe link works once and expires on ${expiresAt.slice(0,10)}. If you did not expect this invitation, you can ignore this email.\n\nAll Used Auto Parts Warehouse`;
}

export async function listInvites(env,user){
 const who=await inviter(env,user);let rows;
 const mine=who.isAdmin?'':' WHERE i.created_by=?',params=who.isAdmin?[]:[user.id];
 try{rows=await ops(env).prepare('SELECT i.*,c.phone,s.as_manager FROM ops_user_invites i LEFT JOIN ops_invite_contacts c ON c.invite_id=i.id LEFT JOIN ops_invite_setup s ON s.invite_id=i.id'+mine+' ORDER BY i.created_at DESC LIMIT 200').bind(...params).all().then(r=>r.results||[]);}
 catch{try{rows=await ops(env).prepare('SELECT i.*,c.phone FROM ops_user_invites i LEFT JOIN ops_invite_contacts c ON c.invite_id=i.id'+mine+' ORDER BY i.created_at DESC LIMIT 200').bind(...params).all().then(r=>r.results||[]);}
 catch{rows=await q(ops(env),'SELECT * FROM ops_user_invites i'+mine+' ORDER BY i.created_at DESC LIMIT 200',params);}}
 return {rows:rows.map(view),dashboards:dashboardsFor(who),email:{configured:emailConfigured(env)},emailDomains:staffEmailDomains(env),canManageInviters:who.isAdmin};
}

// The label shown to the person: the manager label when the administrator invited them as the team's manager.
async function inviteLabel(env,row){const d=DASH.get(row.dashboard);if(!d?.managerLabel)return d?.label||row.dashboard;const setup=await readInviteTools(env,row.id).catch(()=>({}));return setup.asManager?d.managerLabel:d.label;}
async function issueToken(env,user,row,origin){
 const token=hex(crypto.getRandomValues(new Uint8Array(32))),hash=await sha256(token),expiresAt=new Date(Date.now()+TTL_MS).toISOString(),link=inviteLink(origin,token);
 const sent=await sendEmail(env,{to:row.email,subject:'Your AUAPW operations portal invitation',text:inviteMessage(row.name,await inviteLabel(env,row),link,expiresAt)});
 await q(ops(env),"UPDATE ops_user_invites SET token_hash=?,expires_at=?,email_status=? WHERE id=? AND status='pending'",[hash,expiresAt,sent.status,row.id],'run');
 return {link,email:{status:sent.status,mailto:sent.mailto},expiresAt};
}

export async function createInvite(env,user,input,{origin}){
 const who=await inviter(env,user);
 if(!input||typeof input!=='object'||Object.keys(input).some(k=>!['requestId','name','email','phone','dashboard','assistant','dialer','jobTitle','justcallLine','justcallEmail','asManager'].includes(k)))issue('The invitation form contains unsupported fields.');
 const options=inviteOptions(input),tools=inviteTools(input);
 // An optional phone number is saved to the person's account. The email stays required: it is how they sign in and where the link goes.
 const phone=input.phone===undefined||input.phone===''?'':normalizePhone(input.phone);
 if(input.phone!==undefined&&input.phone!==''&&(typeof input.phone!=='string'||!phone))issue('Enter the phone number with country code, for example +1 555 555 0100, or leave it empty.');
 if(typeof input.requestId!=='string'||!UUID.test(input.requestId))issue('Start a new invitation form.');
 const name=typeof input.name==='string'?input.name.trim():'',email=typeof input.email==='string'?input.email.trim().toLowerCase():'';
 if(name.length<2||name.length>120||/[\u0000-\u001f\u007f<>]/.test(name))issue('Enter a name between 2 and 120 characters.');
 if(!validEmail(email)||email==='break-glass@local')issue('Enter a valid email address.');
 if(!DASH.has(input.dashboard))issue('Choose Sales agent, Support agent, Finance agent or Buying & Shipping.');
 if(!who.isAdmin&&(DASH.get(input.dashboard).adminOnly||tools.asManager))issue('Only the administrator can invite managers and finance agents.',403,'INVITE_FORBIDDEN');
 if(tools.asManager&&!DASH.get(input.dashboard).managerLabel)issue('Choose Sales, Support or Buying & Shipping for a manager.');
 checkStaffEmail(env,email);
 const db=ops(env),requestId=input.requestId.toLowerCase();
 const repeat=await q(db,'SELECT * FROM ops_user_invites WHERE request_id=?',[requestId],'first');
 if(repeat){if(repeat.email!==email||repeat.dashboard!==input.dashboard)issue('This form was already used for a different invitation. Start a new form.',409,'INVITE_CONFLICT');return {ok:true,duplicate:true,invite:view(repeat),link:null,email:{status:repeat.email_status}};}
 if(await q(identity(env),'SELECT id FROM users WHERE lower(trim(email))=? LIMIT 1',[email],'first'))issue('An account already uses this email. That person can sign in now; no invitation was sent.',409,'INVITE_EMAIL_EXISTS');
 const open=await q(db,"SELECT id FROM ops_user_invites WHERE email=? AND status='pending' AND expires_at>?",[email,new Date().toISOString()],'first');
 if(open)issue('This person already has an open invitation. Use Resend to send a new link.',409,'INVITE_ALREADY_OPEN');
 if(phone){try{await db.prepare('SELECT 1 FROM ops_invite_contacts LIMIT 1').first();}catch{issue('Apply access-plan-schema.sql again before adding a phone number to an invitation.',503,'INVITE_STORAGE_UNAVAILABLE');}}
 await requireInviteTools(env,tools);
 if(!options.assistant||!options.dialer){try{await db.prepare('SELECT 1 FROM ops_invite_options LIMIT 1').first();}catch{issue('Apply access-plan-schema.sql before switching the assistant or dialer off on an invitation.',503,'INVITE_STORAGE_UNAVAILABLE');}}
 const id=crypto.randomUUID(),now=new Date().toISOString(),placeholder=await sha256('pending:'+id);
 await q(db,"INSERT INTO ops_user_invites(id,request_id,token_hash,email,name,dashboard,status,email_status,created_by,created_by_name,created_at,expires_at) VALUES(?,?,?,?,?,?,'pending','not_sent',?,?,?,?)",[id,requestId,placeholder,email,name,input.dashboard,user.id,String(user.name||'').slice(0,200),now,now],'run');
 // The choices and phone must be saved with the invitation. If either fails, remove the invitation so the same form can be sent again.
 try{await saveInviteOptions(env,id,options);await saveInvitePhone(env,id,phone);await saveInviteTools(env,id,tools);}
 catch(error){
  for(const sql of ['DELETE FROM ops_invite_setup WHERE invite_id=?','DELETE FROM ops_invite_contacts WHERE invite_id=?','DELETE FROM ops_invite_options WHERE invite_id=?','DELETE FROM ops_user_invites WHERE id=?'])await db.prepare(sql).bind(id).run().catch(()=>{});
  if(error?.invite||error?.accessPlan||error?.userSetup)throw error;
  issue('The invitation could not be saved. Try again.',503,'INVITE_STORAGE_UNAVAILABLE');
 }
 const row=await q(db,'SELECT * FROM ops_user_invites WHERE id=?',[id],'first');
 const sent=await issueToken(env,user,row,origin);
 await q(db,"INSERT INTO events(id,actor_id,actor_name,actor_role,action,module,record_id,outcome,detail,created_at) VALUES(?,?,?,?,'user_invited','users',?,?,?,?)",[crypto.randomUUID(),user.id,String(user.name||'').slice(0,200),user.role,id,sent.email.status,`Invited ${DASH.get(input.dashboard).label}`,now],'run');
 return {ok:true,invite:view(await q(db,'SELECT * FROM ops_user_invites WHERE id=?',[id],'first')),link:sent.link,email:sent.email};
}

export async function resendInvite(env,user,id,{origin}){
 const who=await inviter(env,user);if(typeof id!=='string'||!UUID.test(id))issue('Invitation not found.',404,'INVITE_NOT_FOUND');
 const row=await q(ops(env),"SELECT * FROM ops_user_invites WHERE id=? AND status='pending'"+(who.isAdmin?'':' AND created_by=?'),who.isAdmin?[id]:[id,user.id],'first');if(!row)issue('Only open invitations can be resent.',404,'INVITE_NOT_FOUND');
 const sent=await issueToken(env,user,row,origin);
 return {ok:true,invite:view(await q(ops(env),'SELECT * FROM ops_user_invites WHERE id=?',[id],'first')),link:sent.link,email:sent.email};
}

export async function revokeInvite(env,user,id){
 const who=await inviter(env,user);if(typeof id!=='string'||!UUID.test(id))issue('Invitation not found.',404,'INVITE_NOT_FOUND');
 const own=who.isAdmin?'':' AND created_by=?',params=who.isAdmin?[id]:[id,user.id];
 await q(ops(env),"UPDATE ops_user_invites SET status='revoked',revoked_at=? WHERE id=? AND status='pending'"+own,[new Date().toISOString(),...params],'run');
 const row=await q(ops(env),'SELECT * FROM ops_user_invites WHERE id=?'+own,params,'first');if(!row)issue('Invitation not found.',404,'INVITE_NOT_FOUND');
 return {ok:true,invite:view(row)};
}

async function openInvite(env,token){
 const row=await q(ops(env),'SELECT * FROM ops_user_invites WHERE token_hash=?',[await sha256(tokenValue(token))],'first');
 if(!row||row.status!=='pending')issue('This invitation was already used or cancelled. Sign in, or ask your administrator for a new link.',404,'INVITE_NOT_FOUND');
 if(Date.parse(row.expires_at)<Date.now())issue('This invitation has expired. Ask your administrator to resend it.',410,'INVITE_EXPIRED');
 return row;
}
/** Public: what the invitation page shows before the password is chosen. */
export async function checkInvite(env,input){
 const row=await openInvite(env,input?.token);
 return {ok:true,name:row.name,email:row.email,dashboard:await inviteLabel(env,row)};
}

/** Public: the invited person chooses a password. Creates their sign-in account and dashboard access. */
export async function acceptInvite(env,input){
 if(!input||typeof input!=='object'||Object.keys(input).some(k=>!['token','password'].includes(k)))issue('The form contains unsupported fields.');
 const row=await openInvite(env,input.token),dashboard=DASH.get(row.dashboard),db=identity(env);
 try{validateTemporaryPassword(input.password,row.email);}catch(error){issue(String(error.message||'Choose a stronger password.').replace(/temporary password/gi,'password'),400,'INVITE_PASSWORD_INVALID');}
 if(await q(db,'SELECT id FROM users WHERE lower(trim(email))=? LIMIT 1',[row.email],'first'))issue('An account already uses this email. Sign in instead.',409,'INVITE_EMAIL_EXISTS');
 // Read the saved phone before claiming, so a storage error leaves the link usable and the phone kept.
 let invitePhone='';
 let inviteTools_={justcallLine:'',justcallEmail:''};
 try{invitePhone=await readInvitePhone(env,row.id);inviteTools_=await readInviteTools(env,row.id);}catch{issue('Your account could not be created right now. Try the link again in a minute.',503,'INVITE_STORAGE_UNAVAILABLE');}
 // A manager invitation (administrator only) makes the person the manager of that dashboard's teams.
 const asManager=inviteTools_.asManager&&!!dashboard.managerLabel,role=asManager?'manager':dashboard.role,joinedAs=asManager?dashboard.managerLabel:dashboard.label;
 // Claim the invitation first so the same link cannot create two accounts.
 const now=new Date().toISOString(),userId=crypto.randomUUID();
 const claim=await q(ops(env),"UPDATE ops_user_invites SET status='accepted',accepted_at=?,user_id=? WHERE id=? AND status='pending' AND token_hash=?",[now,userId,row.id,row.token_hash],'run');
 if(Number(claim?.meta?.changes)===0)issue('This invitation was already used. Sign in instead.',409,'INVITE_NOT_FOUND');
 const passwordHash=await hashTemporaryPassword(input.password),sourceTime=now.replace('T',' ').slice(0,19);
 try{
  await db.batch([
   db.prepare("INSERT INTO users (id,email,password_hash,name,phone,role,password_changed_at,phone_verified_at,is_active,must_change_password,totp_enabled) SELECT ?,?,?,?,?,?,?,NULL,1,0,0 WHERE NOT EXISTS (SELECT 1 FROM users WHERE lower(trim(email))=?)").bind(userId,row.email,passwordHash,row.name,invitePhone,role,sourceTime,row.email),
   db.prepare("INSERT INTO audit_log (id,user_id,user_name,action,entity,entity_id,detail) SELECT ?,?,?,'create','user',?,? FROM users WHERE id=? AND changes()=1").bind(crypto.randomUUID(),row.created_by,String(row.created_by_name||'Administrator').slice(0,200),userId,`${row.email} ${role} (invitation)`,userId),
  ]);
 }catch{
  await q(ops(env),"UPDATE ops_user_invites SET status='pending',accepted_at=NULL,user_id=NULL WHERE id=? AND user_id=?",[row.id,userId],'run').catch(()=>{});
  issue('Your account could not be created right now. Try the link again in a minute.',503,'INVITE_STORAGE_UNAVAILABLE');
 }
 const created=await q(db,'SELECT id FROM users WHERE id=?',[userId],'first');
 if(!created){await q(ops(env),"UPDATE ops_user_invites SET status='pending',accepted_at=NULL,user_id=NULL WHERE id=? AND user_id=?",[row.id,userId],'run');issue('An account already uses this email. Sign in instead.',409,'INVITE_EMAIL_EXISTS');}
 const o=ops(env),stmts=[];
 for(const team of dashboard.teams)stmts.push(o.prepare('INSERT OR IGNORE INTO ops_team_members(user_id,team,is_manager,updated_by,updated_at) VALUES(?,?,?,?,?)').bind(userId,team,asManager?1:0,row.created_by,now));
 for(const department of dashboard.departments)stmts.push(o.prepare('INSERT OR IGNORE INTO ops_department_members(user_id,department,updated_by,updated_at) VALUES(?,?,?,?)').bind(userId,department,row.created_by,now));
 if(dashboard.finance)stmts.push(o.prepare('INSERT OR IGNORE INTO ops_finance_members(user_id,updated_by,updated_at) VALUES(?,?,?)').bind(userId,row.created_by,now));
 // Choices from the invitation form. Only a switched-off dialer needs a row: no row means on.
 const options=await readInviteOptions(env,row.id).catch(()=>({assistant:true,dialer:true}));
 if(!options.dialer)stmts.push(o.prepare('INSERT OR IGNORE INTO ops_dialer_access(user_id,dialer_enabled,revision,updated_by,updated_at) VALUES(?,0,1,?,?)').bind(userId,row.created_by,now));
 // The JustCall number and login chosen on the invitation become the person's communication settings.
 {const toolsStmt=inviteToolsStatement(env,userId,inviteTools_,'invite:'+row.id,now);if(toolsStmt)stmts.push(toolsStmt);}
 stmts.push(o.prepare("INSERT INTO events(id,actor_id,actor_name,actor_role,action,module,record_id,outcome,detail,created_at) VALUES(?,?,?,?,'user_invite_accepted','users',?,'completed',?,?)").bind(crypto.randomUUID(),userId,row.name,role,row.id,`Joined as ${joinedAs}`,now));
 try{await o.batch(stmts);}catch{console.error(JSON.stringify({event:'invite_membership_failed'}));}
 // Everyone invited starts on Limited access (dashboards-schema.sql), with the assistant as chosen on the form.
 // Only the administrator can give All access later. Before that schema is applied, the account keeps today's default.
 try{await o.prepare("INSERT OR IGNORE INTO ops_member_access(user_id,access_level,assistant_enabled,revision,updated_by,updated_at) VALUES(?,?,?,1,?,?)").bind(userId,asManager?'all':'limited',options.assistant?1:0,row.created_by,now).run();}
 catch{console.error(JSON.stringify({event:'invite_member_access_failed'}));}
 return {ok:true,email:row.email,dashboard:joinedAs,message:'Your account is ready. Sign in with your email and the password you just chose.'};
}
