// Team activity: one admin view of what every portal user is doing. Reads the existing audit events,
// presence heartbeats, team memberships, the CRM email log and the finance desk. Read only.
import { rank } from './data.js';

export const ACTIVITY_WINDOWS=Object.freeze({today:1,'7d':7,'30d':30});
const UUID_OR_ID=/^[A-Za-z0-9_.:@-]{1,200}$/;
const ACTION_LABELS=Object.freeze({
 record_opened:'Opened a record',workflow_status_changed:'Updated a status',note_added:'Added a note',assignment_changed:'Changed an assignment',
 manual_record_created:'Created a record',crm_followup_created:'Scheduled a follow-up',crm_followup_updated:'Updated a follow-up',deal_closed_handoff:'Closed a deal',
 invoice_created:'Created an invoice',invoice_sent:'Sent an invoice',invoice_marked_sent:'Marked an invoice sent',payment_recorded:'Recorded a payment',invoice_voided:'Voided an invoice',
 user_invited:'Invited a team member',user_invite_accepted:'Joined the portal',user_signed_in:'Signed in',user_signed_out:'Signed out',
 inventory_index_refreshed:'Refreshed the inventory index',order_actual_costs_saved:'Saved order costs',
});
export function actionLabel(action){return ACTION_LABELS[action]||String(action||'').replace(/_/g,' ').replace(/^./,c=>c.toUpperCase());}

function issue(message,status=400,code='ACTIVITY_INVALID_REQUEST'){const e=new Error(message);e.status=status;e.code=code;e.activity=true;throw e;}
async function all(db,sql,params=[]){if(typeof db?.prepare!=='function')return [];try{return (await db.prepare(sql).bind(...params).all()).results||[];}catch{return [];}}

/** Admins and managers only. `window` is today, 7d or 30d; `user` narrows the feed to one person. */
export async function getTeamActivity(env,user,params){
 if(!user?.id)issue('Sign in to view team activity.',401,'ACTIVITY_UNAUTHORIZED');
 if(rank(user)<3)issue('Team activity is for administrators and managers.',403,'ACTIVITY_FORBIDDEN');
 const windowKey=params.get('window')||'today';if(!ACTIVITY_WINDOWS[windowKey])issue('Choose today, 7 days or 30 days.');
 const focus=params.get('user')||'';if(focus&&!UUID_OR_ID.test(focus))issue('Choose a valid team member.');
 const now=Date.now(),since=windowKey==='today'?new Date(new Date(now).setUTCHours(0,0,0,0)).toISOString():new Date(now-ACTIVITY_WINDOWS[windowKey]*86400e3).toISOString(),nowIso=new Date(now).toISOString();
 const [people,presence,teams,finance,counts,last,emails,invoices,payments,feed]=await Promise.all([
  all(env.READ,"SELECT id,name,email,role,is_active FROM users WHERE role IN ('sales','staff','manager','admin') ORDER BY is_active DESC,name LIMIT 500"),
  all(env.OPS,'SELECT user_id,heartbeat_at,lease_expires_at FROM ops_staff_presence'),
  all(env.OPS,'SELECT user_id,team,is_manager FROM ops_team_members'),
  all(env.OPS,'SELECT user_id FROM ops_finance_members'),
  all(env.OPS,`SELECT actor_id,count(*) AS total,sum(action='record_opened') AS opened,sum(action='workflow_status_changed') AS statuses,sum(action='note_added') AS notes,
   sum(action IN ('crm_followup_created','crm_followup_updated')) AS followups,sum(action='deal_closed_handoff') AS deals,sum(action='user_signed_in') AS signins,min(created_at) AS first_at,max(created_at) AS last_at
   FROM events WHERE created_at>=? AND actor_id<>'' GROUP BY actor_id`,[since]),
  all(env.OPS,`SELECT e.actor_id,e.action,e.module,e.detail,e.created_at FROM events e JOIN (SELECT actor_id,max(created_at) AS at FROM events WHERE actor_id<>'' GROUP BY actor_id) m ON m.actor_id=e.actor_id AND m.at=e.created_at`),
  all(env.OPS,"SELECT sent_by AS actor_id,count(*) AS n,sum(status='sent') AS delivered FROM ops_email_messages WHERE created_at>=? GROUP BY sent_by",[since]),
  all(env.OPS,'SELECT created_by AS actor_id,count(*) AS n,sum(total_cents) AS cents FROM ops_invoices WHERE created_at>=? GROUP BY created_by',[since]),
  all(env.OPS,'SELECT recorded_by AS actor_id,count(*) AS n,sum(amount_cents) AS cents FROM ops_invoice_payments WHERE created_at>=? GROUP BY recorded_by',[since]),
  all(env.OPS,`SELECT id,actor_id,actor_name,actor_role,action,module,record_id,outcome,detail,created_at FROM events WHERE created_at>=? AND actor_id<>'' ${focus?'AND actor_id=?':''} ORDER BY created_at DESC LIMIT 150`,focus?[since,focus]:[since])]);
 const by=(list,key='actor_id')=>new Map(list.map(row=>[row[key],row]));
 const pres=by(presence,'user_id'),cnt=by(counts),lastBy=by(last),mail=by(emails),inv=by(invoices),pay=by(payments),fin=new Set(finance.map(r=>r.user_id));
 const teamBy=new Map();for(const row of teams){if(!teamBy.has(row.user_id))teamBy.set(row.user_id,[]);teamBy.get(row.user_id).push(row.team+(Number(row.is_manager)?' (manager)':''));}
 const n=v=>Number(v||0);
 const users=people.map(p=>{const c=cnt.get(p.id)||{},pr=pres.get(p.id),l=lastBy.get(p.id);
  const online=!!pr&&String(pr.lease_expires_at)>nowIso;
  return {id:p.id,name:p.name||'Unnamed',role:p.role,active:Number(p.is_active)===1,teams:[...(teamBy.get(p.id)||[]),...(fin.has(p.id)?['finance']:[])],
   online,lastSeenAt:pr?.heartbeat_at||null,lastAction:l?{action:l.action,label:actionLabel(l.action),module:l.module,detail:String(l.detail||'').slice(0,160),at:l.created_at}:null,
   counts:{total:n(c.total),opened:n(c.opened),statuses:n(c.statuses),notes:n(c.notes),followups:n(c.followups),deals:n(c.deals),signins:n(c.signins),
    emails:n(mail.get(p.id)?.n),invoices:n(inv.get(p.id)?.n),invoiceCents:n(inv.get(p.id)?.cents),payments:n(pay.get(p.id)?.n),paymentCents:n(pay.get(p.id)?.cents)},
   firstActionAt:c.first_at||null,lastActionAt:c.last_at||null};});
 users.sort((a,b)=>Number(b.online)-Number(a.online)||b.counts.total-a.counts.total||a.name.localeCompare(b.name));
 const active=users.filter(u=>u.counts.total>0);
 return {window:windowKey,since,generatedAt:nowIso,focus:focus||null,
  totals:{people:users.filter(u=>u.active).length,online:users.filter(u=>u.online).length,activeInWindow:active.length,actions:users.reduce((s,u)=>s+u.counts.total,0),
   emails:users.reduce((s,u)=>s+u.counts.emails,0),invoices:users.reduce((s,u)=>s+u.counts.invoices,0),payments:users.reduce((s,u)=>s+u.counts.payments,0)},
  users,feed:feed.map(e=>({id:e.id,actorId:e.actor_id,actorName:e.actor_name,role:e.actor_role,action:e.action,label:actionLabel(e.action),module:e.module,recordId:e.record_id,outcome:e.outcome,detail:String(e.detail||'').slice(0,240),at:e.created_at}))};
}
