/** Agent rule warnings and suspicious-activity alerts.
 *
 * How it works:
 * - A rule break (a card number typed into a quote, a discount over the limit, a phone charge started before the
 *   customer approved, ...) is saved as a warning against the agent who did it. Pipeline pre-check warnings and
 *   blocks already saved in ops_stage_prechecks count as warnings too.
 * - The agent sees each warning as "Warning 1 of 3" and "Warning 2 of 3". From the third warning in 30 days the
 *   agent is escalated: managers and administrators see it in the notifications bell and on the Rules & alerts page.
 * - Suspicious activity (an ID that does not match the cardholder, repeated declined cards on one invoice, a card
 *   payment recorded by hand with no gateway record, many voids) goes to managers and administrators at once.
 *
 * Only work inside the CRM is checked: records, amounts, stages and who did what. Customer card numbers, ID numbers
 * and message text are never read or stored here. OPS only.
 */
import { rank } from './data.js';

export const STRIKE_LIMIT=3;
export const STRIKE_WINDOW_DAYS=30;
export const SUSPICIOUS_WINDOW_DAYS=7;
export const RULES=Object.freeze({
 card_number_typed:{kind:'warning',label:'Typed a card or bank number into a quote or invoice'},
 discount_over_limit:{kind:'warning',label:'Gave a discount over the approved limit'},
 charge_before_approval:{kind:'warning',label:'Tried to charge a card before the customer approved and the ID was checked'},
 invoice_resent_after_payment:{kind:'warning',label:'Tried to resend an invoice that is already paid or void'},
 id_not_matched:{kind:'suspicious',label:'Customer ID did not match the cardholder'},
 card_name_mismatch:{kind:'suspicious',label:'Name on the card payment does not match the checked ID'},
 repeated_declines:{kind:'suspicious',label:'Several declined cards on one invoice'},
 card_payment_without_gateway:{kind:'suspicious',label:'Card payment recorded by hand with no gateway record'},
 many_voids:{kind:'suspicious',label:'Voided several invoices or quotes in a week'},
 payment_details_change:{kind:'suspicious',label:'Bank or payment details change waiting for a second approval'},
});
export const PRECHECK_LABELS=Object.freeze({
 card_number_in_notes:'Card number in notes',lead_response_late:'Late lead response',discount_over_limit:'Discount over limit',
 vin_missing:'VIN missing',zip_missing:'ZIP code missing',tracking_missing:'Tracking missing',payment_not_confirmed:'Payment not confirmed',
});
const DAY=86400000;
const iso=(ms=Date.now())=>new Date(ms).toISOString();

async function rows(db,sql,params=[]){try{return (await db.prepare(sql).bind(...params).all()).results||[];}catch{return null;}}

/** Records one rule warning or suspicious event. Never throws: a missing table must not stop the agent's work. */
export async function recordCompliance(env,user,code,{recordType='',recordId='',detail=''}={}){
 const rule=RULES[code];if(!rule||!user?.id||typeof env?.OPS?.prepare!=='function')return null;
 const row={id:crypto.randomUUID(),code,kind:rule.kind,at:iso()};
 try{
  await env.OPS.prepare('INSERT INTO ops_compliance_events(id,actor_id,actor_name,actor_role,rule_code,kind,record_type,record_id,detail,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)')
   .bind(row.id,String(user.id).slice(0,200),String(user.name||'').slice(0,160),String(user.role||'').slice(0,20),code,rule.kind,String(recordType).slice(0,30),String(recordId).slice(0,200),String(detail).slice(0,300),row.at).run();
 }catch{return null;}
 return row;
}

/** Strike count for one agent: saved warnings plus pipeline pre-check warnings and blocks in the last 30 days. */
export async function strikesFor(env,userId,now=Date.now()){
 const since=iso(now-STRIKE_WINDOW_DAYS*DAY);
 const [own,pre]=await Promise.all([
  rows(env.OPS,"SELECT id,rule_code,record_type,record_id,detail,created_at FROM ops_compliance_events WHERE actor_id=? AND kind='warning' AND created_at>=? ORDER BY created_at",[userId,since]),
  rows(env.OPS,"SELECT id,module,record_id,to_stage,findings_json,created_at FROM ops_stage_prechecks WHERE actor_id=? AND outcome IN ('warning','block') AND created_at>=? ORDER BY created_at",[userId,since])]);
 const list=[];
 for(const r of own||[])list.push({id:r.id,source:'billing',code:r.rule_code,label:RULES[r.rule_code]?.label||r.rule_code,recordType:r.record_type,recordId:r.record_id,detail:r.detail,at:r.created_at});
 for(const r of pre||[]){
  let codes=[];try{codes=(JSON.parse(r.findings_json)||[]).map(f=>f?.code).filter(Boolean);}catch{}
  const label=codes.map(c=>PRECHECK_LABELS[c]).filter(Boolean).join(', ')||'Pipeline stage check';
  list.push({id:r.id,source:'pipeline',code:codes[0]||'precheck',label,recordType:r.module,recordId:r.record_id,detail:r.to_stage?`Moving to ${r.to_stage}`:'',at:r.created_at});
 }
 list.sort((a,b)=>String(a.at).localeCompare(String(b.at)));
 return list.map((item,i)=>({...item,strike:i+1,escalated:i+1>=STRIKE_LIMIT}));
}

/** The agent's own warnings, newest first, with the "n of 3" number. */
export async function myCompliance(env,user){
 if(!user?.id||rank(user)<1){const e=new Error('Sign in to see your warnings.');e.status=401;throw e;}
 const strikes=await strikesFor(env,user.id);
 return {limit:STRIKE_LIMIT,windowDays:STRIKE_WINDOW_DAYS,count:strikes.length,escalated:strikes.length>=STRIKE_LIMIT,warnings:strikes.slice().reverse().slice(0,50),rules:ruleList()};
}
export function ruleList(){return Object.entries(RULES).map(([code,r])=>({code,kind:r.kind,label:r.label}));}

/** Checks computed from records rather than saved events. Returns suspicious items for the window. */
export async function computedSuspicious(env,now=Date.now()){
 const since=iso(now-SUSPICIOUS_WINDOW_DAYS*DAY),sinceDate=since.slice(0,10),out=[];
 const [declines,handCard,voids]=await Promise.all([
  rows(env.OPS,"SELECT invoice_id,invoice_number,count(*) AS n FROM ops_gateway_transactions WHERE approved=0 AND received_at>=? AND invoice_id IS NOT NULL GROUP BY invoice_id HAVING count(*)>=3",[since]),
  rows(env.OPS,`SELECT p.id,p.invoice_id,p.amount_cents,p.recorded_by,p.recorded_by_name,p.created_at,i.number FROM ops_invoice_payments p JOIN ops_invoices i ON i.id=p.invoice_id
   WHERE p.method IN ('card_terminal','payment_link') AND p.received_at>=? AND NOT EXISTS(SELECT 1 FROM ops_gateway_transactions g WHERE g.payment_id=p.id OR (g.transaction_id=p.reference AND g.approved=1))`,[sinceDate]),
  rows(env.OPS,"SELECT actor_id,max(actor_name) AS actor_name,count(*) AS n FROM events WHERE action IN ('invoice_voided','quote_voided') AND created_at>=? GROUP BY actor_id HAVING count(*)>=3",[since])]);
 for(const d of declines||[])out.push({key:'declines:'+d.invoice_id,code:'repeated_declines',label:RULES.repeated_declines.label,recordType:'invoice',recordId:d.invoice_id,detail:`${d.invoice_number}: ${Number(d.n)} declined cards`,actorName:'',at:iso(now)});
 for(const p of handCard||[])out.push({key:'handcard:'+p.id,code:'card_payment_without_gateway',label:RULES.card_payment_without_gateway.label,recordType:'invoice',recordId:p.invoice_id,detail:`${p.number}: card payment recorded by ${p.recorded_by_name||'a team member'}`,actorId:p.recorded_by,actorName:p.recorded_by_name,at:p.created_at});
 for(const v of voids||[])out.push({key:'voids:'+v.actor_id,code:'many_voids',label:RULES.many_voids.label,recordType:'',recordId:'',detail:`${Number(v.n)} voids in ${SUSPICIOUS_WINDOW_DAYS} days`,actorId:v.actor_id,actorName:v.actor_name,at:iso(now)});
 return out;
}

/** Managers and administrators: every agent's warning count, escalations and suspicious activity. */
export async function teamCompliance(env,user,now=Date.now()){
 if(rank(user)<3){const e=new Error('Rules & alerts for the whole team are for managers and administrators.');e.status=403;e.code='COMPLIANCE_FORBIDDEN';throw e;}
 const since=iso(now-STRIKE_WINDOW_DAYS*DAY),suspiciousSince=iso(now-SUSPICIOUS_WINDOW_DAYS*DAY);
 const [own,pre,suspicious,computed]=await Promise.all([
  rows(env.OPS,"SELECT actor_id,max(actor_name) AS actor_name,count(*) AS n,max(created_at) AS last_at FROM ops_compliance_events WHERE kind='warning' AND created_at>=? GROUP BY actor_id",[since]),
  rows(env.OPS,"SELECT actor_id,count(*) AS n,max(created_at) AS last_at FROM ops_stage_prechecks WHERE outcome IN ('warning','block') AND created_at>=? GROUP BY actor_id",[since]),
  rows(env.OPS,"SELECT * FROM ops_compliance_events WHERE kind='suspicious' AND created_at>=? ORDER BY created_at DESC LIMIT 100",[suspiciousSince]),
  computedSuspicious(env,now)]);
 const agents=new Map();
 for(const r of own||[])agents.set(r.actor_id,{userId:r.actor_id,name:r.actor_name||'',warnings:Number(r.n),lastAt:r.last_at});
 for(const r of pre||[]){const a=agents.get(r.actor_id)||{userId:r.actor_id,name:'',warnings:0,lastAt:''};a.warnings+=Number(r.n);if(String(r.last_at)>String(a.lastAt))a.lastAt=r.last_at;agents.set(r.actor_id,a);}
 const list=[...agents.values()].map(a=>({...a,escalated:a.warnings>=STRIKE_LIMIT})).sort((a,b)=>b.warnings-a.warnings||String(b.lastAt).localeCompare(String(a.lastAt)));
 const alerts=[...(suspicious||[]).map(r=>({key:'event:'+r.id,id:r.id,code:r.rule_code,label:RULES[r.rule_code]?.label||r.rule_code,recordType:r.record_type,recordId:r.record_id,detail:r.detail,actorId:r.actor_id,actorName:r.actor_name,at:r.created_at,reviewed:!!r.reviewed_at,reviewedByName:r.reviewed_by_name,reviewNote:r.review_note})),
  ...computed.map(c=>({...c,reviewed:false}))].sort((a,b)=>String(b.at).localeCompare(String(a.at)));
 return {limit:STRIKE_LIMIT,windowDays:STRIKE_WINDOW_DAYS,suspiciousWindowDays:SUSPICIOUS_WINDOW_DAYS,agents:list,escalations:list.filter(a=>a.escalated),alerts,rules:ruleList(),storageReady:own!==null};
}

/** Marks a saved suspicious event as reviewed by a manager or administrator, with a short note. */
export async function reviewCompliance(env,user,input){
 if(rank(user)<3){const e=new Error('Only managers and administrators review alerts.');e.status=403;throw e;}
 if(!input||typeof input!=='object'||Object.keys(input).some(k=>!['id','note'].includes(k))){const e=new Error('This request contains unsupported fields.');e.status=400;throw e;}
 const note=typeof input.note==='string'?input.note.trim().slice(0,300):'';
 if(typeof input.id!=='string'||!/^[a-f0-9-]{36}$/i.test(input.id)){const e=new Error('Alert not found.');e.status=404;throw e;}
 await env.OPS.prepare('UPDATE ops_compliance_events SET reviewed_by=?,reviewed_by_name=?,reviewed_at=?,review_note=? WHERE id=? AND reviewed_at IS NULL').bind(user.id,String(user.name||'').slice(0,160),iso(),note,input.id).run();
 return {ok:true};
}

/** Notification bell items: an agent sees their own new warnings; managers and administrators also see
 * escalated agents and suspicious activity. Returns [] when the tables are missing. */
export async function complianceNotifications(env,user,since,now=Date.now()){
 const items=[];if(!user?.id)return items;
 const mine=await strikesFor(env,user.id,now).catch(()=>[]);
 for(const w of mine.filter(x=>x.source==='billing'&&String(x.at)>=since).slice(-5))
  items.push({id:'warning:'+w.id,kind:'alert',title:w.strike>=STRIKE_LIMIT?`Warning ${w.strike}: your manager has been told`:`Warning ${w.strike} of ${STRIKE_LIMIT}`,detail:w.label,route:'rules-alerts',at:w.at});
 if(rank(user)>=3){
  const team=await teamCompliance(env,user,now).catch(()=>null);
  for(const a of (team?.escalations||[]).filter(x=>x.userId!==user.id&&String(x.lastAt)>=since).slice(0,5))
   items.push({id:'strikes:'+a.userId+':'+a.warnings,kind:'alert',title:`${a.name||'An agent'} has ${a.warnings} rule warnings in ${STRIKE_WINDOW_DAYS} days`,detail:'Review it on Rules & alerts.',route:'rules-alerts',at:a.lastAt});
  for(const s of (team?.alerts||[]).filter(x=>!x.reviewed&&String(x.at)>=since).slice(0,5))
   items.push({id:'suspicious:'+s.key,kind:'alert',title:`Check this: ${s.label}`,detail:s.detail||'',route:'rules-alerts',at:s.at});
 }
 return items;
}

/** Counts for a day report (used by the admin AI day report): warnings, escalations and suspicious items by agent.
 * Names and counts only. */
export async function complianceDigest(env,from,to){
 const [own,pre,sus]=await Promise.all([
  rows(env.OPS,"SELECT actor_id,max(actor_name) AS name,rule_code,count(*) AS n FROM ops_compliance_events WHERE created_at>=? AND created_at<? GROUP BY actor_id,rule_code",[from,to]),
  rows(env.OPS,"SELECT actor_id,count(*) AS n FROM ops_stage_prechecks WHERE outcome IN ('warning','block') AND created_at>=? AND created_at<? GROUP BY actor_id",[from,to]),
  rows(env.OPS,"SELECT count(*) AS n FROM ops_compliance_events WHERE kind='suspicious' AND created_at>=? AND created_at<?",[from,to])]);
 const byAgent=new Map();
 for(const r of own||[]){const a=byAgent.get(r.actor_id)||{userId:r.actor_id,name:r.name||'',warnings:0,suspicious:0,rules:{}};if(RULES[r.rule_code]?.kind==='suspicious')a.suspicious+=Number(r.n);else a.warnings+=Number(r.n);a.rules[r.rule_code]=(a.rules[r.rule_code]||0)+Number(r.n);byAgent.set(r.actor_id,a);}
 for(const r of pre||[]){const a=byAgent.get(r.actor_id)||{userId:r.actor_id,name:'',warnings:0,suspicious:0,rules:{}};a.warnings+=Number(r.n);a.rules.pipeline_check=(a.rules.pipeline_check||0)+Number(r.n);byAgent.set(r.actor_id,a);}
 return {from,to,agents:[...byAgent.values()],suspiciousCount:Number(sus?.[0]?.n||0)};
}
