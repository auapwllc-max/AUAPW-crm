// Team chat and the notifications bell. Team chat is internal only: AUAPW team members talk in
// team channels and direct messages. Nothing here contacts a customer or sends email/SMS.
// Notifications are read-only summaries of work already recorded for the signed-in person.
import { rank, staffList } from './data.js';
import { complianceNotifications } from './compliance.js';

export const TEAM_CHANNELS=Object.freeze([
 {id:'general',label:'Everyone',description:'Every AUAPW team member'},
 {id:'sales',label:'Sales team',description:'Sales members and managers'},
 {id:'support',label:'Support team',description:'Support members and managers'},
 {id:'buying',label:'Buying team',description:'Buying members and managers'},
 {id:'shipping',label:'Shipping team',description:'Shipping members and managers'},
 {id:'finance',label:'Finance',description:'Finance members and managers'},
 {id:'managers',label:'Managers & admins',description:'Managers and administrators only'},
]);
const CHANNEL_IDS=new Set(TEAM_CHANNELS.map(c=>c.id));
const USER_ID=/^[A-Za-z0-9_.:@-]{1,200}$/;
const REQUEST_ID=/^[A-Za-z0-9-]{8,80}$/;
const MAX_BODY=2000,PAGE=100,SEND_LIMIT_PER_MINUTE=20,NOTIFY_DAYS=7;

function issue(message,status=400,code='TEAM_CHAT_INVALID_REQUEST'){const e=new Error(message);e.status=status;e.code=code;e.teamChat=true;throw e;}
function storageError(){issue('Team chat storage is unavailable. Apply team-chat-schema.sql to the operations database.',503,'TEAM_CHAT_STORAGE_UNAVAILABLE');}
// Required reads: a missing table is a storage problem the person must see.
async function rows(db,sql,params=[]){if(typeof db?.prepare!=='function')storageError();try{return (await db.prepare(sql).bind(...params).all()).results||[];}catch{storageError();}}
async function run(db,sql,params=[]){if(typeof db?.prepare!=='function')storageError();try{return await db.prepare(sql).bind(...params).run();}catch{storageError();}}
// Optional reads (other workspaces' tables): a missing table simply contributes nothing.
async function soft(db,sql,params=[]){if(typeof db?.prepare!=='function')return [];try{return (await db.prepare(sql).bind(...params).all()).results||[];}catch{return [];}}
const iso=(ms=Date.now())=>new Date(ms).toISOString();
const n=v=>Number(v||0);
const recordWord=module=>module==='orders'?'order':'lead';
const recordRoute=(module,id)=>`records/${module==='orders'?'orders':'leads'}?period=all&scope=all&recordId=${encodeURIComponent(id)}`;

function requireMember(user){
 if(!user?.id)issue('Sign in to use team chat.',401,'TEAM_CHAT_UNAUTHORIZED');
 if(rank(user)<1)issue('Team chat is for AUAPW team members.',403,'TEAM_CHAT_FORBIDDEN');
}
/** The direct-message channel for two people: their ids sorted, so both sides share one key. */
export function dmChannel(a,b){const [x,y]=[String(a),String(b)].sort();return `dm:${x}|${y}`;}
export function parseDm(channel){
 const m=/^dm:([^|]{1,200})\|([^|]{1,200})$/.exec(String(channel||''));
 if(!m||!USER_ID.test(m[1])||!USER_ID.test(m[2])||!(m[1]<m[2]))return null;return [m[1],m[2]];
}
/** Team channels this person may read and write. Managers and admins see every channel. */
export async function allowedChannels(env,user){
 if(rank(user)>=3)return new Set(CHANNEL_IDS);
 const allowed=new Set(['general']);if(user.role==='sales')allowed.add('sales');
 const [teams,departments,finance]=await Promise.all([
  soft(env.OPS,'SELECT team FROM ops_team_members WHERE user_id=?',[user.id]),
  soft(env.OPS,'SELECT department FROM ops_department_members WHERE user_id=?',[user.id]),
  soft(env.OPS,'SELECT user_id FROM ops_finance_members WHERE user_id=?',[user.id])]);
 for(const row of teams)if(CHANNEL_IDS.has(row.team))allowed.add(row.team);
 for(const row of departments)if(CHANNEL_IDS.has(row.department))allowed.add(row.department);
 if(finance.length)allowed.add('finance');
 return allowed;
}
async function directory(env){
 let people=[];try{people=await staffList(env);}catch{people=[];}
 return people.filter(p=>p&&USER_ID.test(String(p.id||''))&&Number(p.is_active)===1).map(p=>({id:String(p.id),name:String(p.name||'Team member').slice(0,120),role:String(p.role||'')}));
}
async function channelAccess(env,user,channel){
 const value=String(channel||'');
 if(CHANNEL_IDS.has(value)){if(!(await allowedChannels(env,user)).has(value))issue('This team channel is not open to your account.',403,'TEAM_CHAT_CHANNEL_FORBIDDEN');return {kind:'team',channel:value};}
 const pair=parseDm(value);if(!pair)issue('Choose a team channel or a colleague.',400,'TEAM_CHAT_INVALID_CHANNEL');
 if(!pair.includes(String(user.id)))issue('You can only read your own direct messages.',403,'TEAM_CHAT_CHANNEL_FORBIDDEN');
 const otherId=pair[0]===String(user.id)?pair[1]:pair[0];
 const other=(await directory(env)).find(p=>p.id===otherId);if(!other)issue('That colleague is not an active portal user.',404,'TEAM_CHAT_PERSON_NOT_FOUND');
 return {kind:'dm',channel:value,other};
}
function message(row,user){return {id:row.id,channel:row.channel,senderId:row.sender_id,senderName:row.sender_name||'Team member',senderRole:row.sender_role||'',body:row.body,createdAt:row.created_at,mine:row.sender_id===String(user.id)};}

/** Channels, colleagues and unread counts for the signed-in person. */
export async function listTeamChat(env,user){
 requireMember(user);
 const me=String(user.id),allowed=[...await allowedChannels(env,user)],people=(await directory(env)).filter(p=>p.id!==me);
 const presence=new Map((await soft(env.OPS,'SELECT user_id,lease_expires_at FROM ops_staff_presence')).map(r=>[r.user_id,r.lease_expires_at]));
 const now=iso(),marks=allowed.map(()=>'?').join(',');
 let storageReady=true,teamUnread=[],teamLast=[],dmUnread=[],dmLast=[];
 try{
  [teamUnread,teamLast,dmUnread,dmLast]=await Promise.all([
   rows(env.OPS,`SELECT m.channel,count(*) AS n FROM ops_team_chat_messages m WHERE m.channel IN (${marks}) AND m.sender_id<>? AND m.created_at>coalesce((SELECT r.seen_at FROM ops_team_chat_reads r WHERE r.user_id=? AND r.channel=m.channel),'') GROUP BY m.channel`,[...allowed,me,me]),
   rows(env.OPS,`SELECT channel,max(created_at) AS last FROM ops_team_chat_messages WHERE channel IN (${marks}) GROUP BY channel`,allowed),
   rows(env.OPS,`SELECT m.channel,count(*) AS n FROM ops_team_chat_messages m WHERE (m.dm_a=? OR m.dm_b=?) AND m.sender_id<>? AND m.created_at>coalesce((SELECT r.seen_at FROM ops_team_chat_reads r WHERE r.user_id=? AND r.channel=m.channel),'') GROUP BY m.channel`,[me,me,me,me]),
   rows(env.OPS,'SELECT channel,max(created_at) AS last FROM ops_team_chat_messages WHERE dm_a=? OR dm_b=? GROUP BY channel',[me,me])]);
 }catch(e){if(e?.code!=='TEAM_CHAT_STORAGE_UNAVAILABLE')throw e;storageReady=false;}
 const map=(list,key)=>new Map(list.map(r=>[r.channel,r[key]]));
 const tu=map(teamUnread,'n'),tl=map(teamLast,'last'),du=map(dmUnread,'n'),dl=map(dmLast,'last');
 const channels=TEAM_CHANNELS.filter(c=>allowed.includes(c.id)).map(c=>({...c,unread:n(tu.get(c.id)),lastAt:tl.get(c.id)||null}));
 const colleagues=people.map(p=>{const channel=dmChannel(me,p.id);return {...p,online:String(presence.get(p.id)||'')>now,channel,unread:n(du.get(channel)),lastAt:dl.get(channel)||null};})
  .sort((a,b)=>String(b.lastAt||'').localeCompare(String(a.lastAt||''))||Number(b.online)-Number(a.online)||a.name.localeCompare(b.name));
 return {storageReady,me:{id:me,name:String(user.name||'')},channels,people:colleagues,
  totalUnread:channels.reduce((s,c)=>s+c.unread,0)+colleagues.reduce((s,p)=>s+p.unread,0),generatedAt:now};
}

/** The latest messages in one channel, or only those after `after` (for live updates). */
export async function listTeamMessages(env,user,params){
 requireMember(user);
 const access=await channelAccess(env,user,params.get('channel'));
 const after=params.get('after')||'';if(after&&!Number.isFinite(Date.parse(after)))issue('Choose a valid time.');
 const list=after
  ?await rows(env.OPS,'SELECT * FROM ops_team_chat_messages WHERE channel=? AND created_at>? ORDER BY created_at,id LIMIT 200',[access.channel,after])
  :(await rows(env.OPS,`SELECT * FROM ops_team_chat_messages WHERE channel=? ORDER BY created_at DESC,id DESC LIMIT ${PAGE}`,[access.channel])).reverse();
 return {channel:access.channel,kind:access.kind,with:access.kind==='dm'?access.other:null,messages:list.map(row=>message(row,user))};
}

/** Posts one internal message. Repeating the same requestId returns the saved message. */
export async function postTeamMessage(env,user,input){
 requireMember(user);
 const body=typeof input?.body==='string'?input.body.replace(/\r\n?/g,'\n').trim():'';
 if(!body)issue('Write a message first.');if(body.length>MAX_BODY)issue(`Messages can be up to ${MAX_BODY.toLocaleString('en-US')} characters.`);
 if(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(body))issue('The message contains characters that cannot be saved.');
 const requestId=String(input?.requestId||'');if(!REQUEST_ID.test(requestId))issue('Refresh the page and send the message again.');
 const access=await channelAccess(env,user,input?.channel),me=String(user.id);
 const existing=(await rows(env.OPS,'SELECT * FROM ops_team_chat_messages WHERE request_id=?',[requestId]))[0];
 if(existing){if(existing.sender_id!==me||existing.channel!==access.channel)issue('This message request was already used.',409,'TEAM_CHAT_REQUEST_REUSED');return {message:message(existing,user),duplicate:true};}
 const recent=await rows(env.OPS,'SELECT count(*) AS n FROM ops_team_chat_messages WHERE sender_id=? AND created_at>?',[me,iso(Date.now()-60000)]);
 if(n(recent[0]?.n)>=SEND_LIMIT_PER_MINUTE)issue('You are sending messages very quickly. Wait a moment and try again.',429,'TEAM_CHAT_RATE_LIMITED');
 const pair=access.kind==='dm'?parseDm(access.channel):['',''],now=iso(),id=crypto.randomUUID();
 await run(env.OPS,'INSERT OR IGNORE INTO ops_team_chat_messages(id,channel,dm_a,dm_b,sender_id,sender_name,sender_role,body,request_id,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)',
  [id,access.channel,pair[0],pair[1],me,String(user.name||'Team member').slice(0,200),String(user.role||'').slice(0,40),body,requestId,now]);
 const saved=(await rows(env.OPS,'SELECT * FROM ops_team_chat_messages WHERE request_id=?',[requestId]))[0];
 if(!saved||saved.sender_id!==me)issue('The message could not be confirmed. Refresh to check whether it was saved.',503,'TEAM_CHAT_SAVE_UNCERTAIN');
 await markSeen(env,me,access.channel,saved.created_at);
 return {message:message(saved,user),duplicate:false};
}
async function markSeen(env,userId,channel,at){
 await run(env.OPS,'INSERT INTO ops_team_chat_reads(user_id,channel,seen_at) VALUES(?,?,?) ON CONFLICT(user_id,channel) DO UPDATE SET seen_at=max(seen_at,excluded.seen_at)',[userId,channel,at]);
}
/** Marks a channel read up to now. */
export async function markTeamChannelRead(env,user,input){
 requireMember(user);const access=await channelAccess(env,user,input?.channel),at=iso();
 await markSeen(env,String(user.id),access.channel,at);return {channel:access.channel,seenAt:at};
}

/** The notifications bell: recent work for this person, newest first. */
export async function getNotifications(env,user){
 requireMember(user);
 const me=String(user.id),now=Date.now(),since=iso(now-NOTIFY_DAYS*86400e3);
 const seenAt=(await soft(env.OPS,'SELECT seen_at FROM ops_notification_reads WHERE user_id=?',[me]))[0]?.seen_at||'';
 const items=[];
 // Unread team chat, one entry per channel or colleague.
 let chat=null;try{chat=await listTeamChat(env,user);}catch{chat=null;}
 if(chat?.storageReady){
  const unread=[...chat.channels.filter(c=>c.unread).map(c=>({channel:c.id,count:c.unread,at:c.lastAt,title:`${c.unread} new message${c.unread===1?'':'s'} in ${c.label}`})),
   ...chat.people.filter(p=>p.unread).map(p=>({channel:p.channel,count:p.unread,at:p.lastAt,title:`${p.unread===1?'New message':p.unread+' new messages'} from ${p.name}`}))].slice(0,10);
  const latest=await Promise.all(unread.map(u=>soft(env.OPS,'SELECT sender_name,body FROM ops_team_chat_messages WHERE channel=? AND sender_id<>? ORDER BY created_at DESC LIMIT 1',[u.channel,me])));
  unread.forEach((u,i)=>{const last=latest[i][0];items.push({id:'chat:'+u.channel,kind:'chat',title:u.title,detail:last?`${last.sender_name||'Team member'}: ${String(last.body).replace(/\s+/g,' ').slice(0,140)}`:'',route:'team-chat?channel='+encodeURIComponent(u.channel),at:u.at||iso(now),unread:true});});
 }
 const [handoffs,assignments,followups,messages,escalations]=await Promise.all([
  soft(env.OPS,"SELECT id,module,record_id,department,status,updated_at FROM ops_deal_handoffs WHERE assigned_to=? AND status IN ('queued','in_progress') AND updated_at>=? ORDER BY updated_at DESC LIMIT 10",[me,since]),
  soft(env.OPS,'SELECT id,module,record_id,created_at FROM ops_work_assignments WHERE assigned_to=? AND created_at>=? ORDER BY created_at DESC LIMIT 10',[me,since]),
  soft(env.OPS,"SELECT id,module,record_id,title,due_at FROM ops_crm_followups WHERE created_by=? AND status='open' AND due_at<=? AND due_at>=? ORDER BY due_at DESC LIMIT 10",[me,iso(now+30*60000),since]),
  soft(env.OPS,`SELECT m.id,m.module,m.record_id,m.actor_name,m.body,m.created_at FROM ops_record_messages m WHERE m.actor_id<>? AND m.created_at>=?
   AND (EXISTS(SELECT 1 FROM ops_work_assignments a WHERE a.module=m.module AND a.record_id=m.record_id AND a.assigned_to=?)
    OR EXISTS(SELECT 1 FROM ops_deal_handoffs h WHERE h.module=m.module AND h.record_id=m.record_id AND h.assigned_to=?)) ORDER BY m.created_at DESC LIMIT 10`,[me,since,me,me]),
  rank(user)>=4?soft(env.OPS,'SELECT id,agent_name,event_count,created_at FROM ops_owner_escalations WHERE created_at>=? ORDER BY created_at DESC LIMIT 5',[since]):Promise.resolve([])]);
 for(const h of handoffs)items.push({id:'handoff:'+h.id,kind:'task',title:`${h.department==='buying'?'Buying':'Support'} task ${h.status==='in_progress'?'in progress':'assigned to you'}`,detail:`${recordWord(h.module)==='order'?'Order':'Lead'} ${h.record_id}`,route:'collaboration/queues',at:h.updated_at});
 for(const a of assignments)items.push({id:'assign:'+a.id,kind:'assignment',title:`New ${recordWord(a.module)} assigned to you`,detail:`${recordWord(a.module)==='order'?'Order':'Lead'} ${a.record_id}`,route:recordRoute(a.module,a.record_id),at:a.created_at});
 for(const f of followups)items.push({id:'followup:'+f.id,kind:'followup',title:`Follow-up due: ${String(f.title).slice(0,120)}`,detail:`${recordWord(f.module)==='order'?'Order':'Lead'} ${f.record_id}`,route:'crm/home',at:f.due_at});
 for(const m of messages)items.push({id:'note:'+m.id,kind:'message',title:`${m.actor_name||'A colleague'} wrote on ${recordWord(m.module)} ${m.record_id}`,detail:String(m.body).replace(/\s+/g,' ').slice(0,140),route:recordRoute(m.module,m.record_id),at:m.created_at});
 for(const e of escalations)items.push({id:'escalation:'+e.id,kind:'alert',title:`${e.agent_name||'A team member'} had ${n(e.event_count)} pre-check warnings`,detail:'Review it in owner alerts.',route:'owner/alerts',at:e.created_at});
 // Rule warnings for the agent; escalations and suspicious activity for managers and administrators.
 for(const c of await complianceNotifications(env,user,since).catch(()=>[]))items.push(c);
 for(const item of items)if(item.unread===undefined)item.unread=String(item.at||'')>seenAt;
 items.sort((a,b)=>Number(b.unread)-Number(a.unread)||String(b.at).localeCompare(String(a.at)));
 const list=items.slice(0,30);
 return {seenAt:seenAt||null,unread:list.filter(i=>i.unread).length,chatUnread:chat?.totalUnread||0,items:list,generatedAt:iso(now)};
}
/** Opening the bell marks everything except unread chat as seen. */
export async function markNotificationsSeen(env,user){
 requireMember(user);const at=iso();
 await run(env.OPS,'INSERT INTO ops_notification_reads(user_id,seen_at) VALUES(?,?) ON CONFLICT(user_id) DO UPDATE SET seen_at=max(seen_at,excluded.seen_at)',[String(user.id),at]);
 return {seenAt:at};
}
