// Team workspaces (build phase 3). An order moves through three teams in a
// fixed order: Billing (To invoice, Invoiced, Paid), Buying & Shipping (To
// source, Ready to ship, Shipped) and Support (To follow up, In progress,
// Closed). The last stage of a team hands the order to the next team. Only
// the team that holds the order can move it, and only within its own stages.
// Rows live in OPS and point at a won lead or an existing order.
import { rank, rows, one, readRecord } from './data.js';
import { underLimitSql } from './assignment-limits.js';

export const FLOW_TEAMS = Object.freeze([
 {key:'billing',label:'Billing',stages:[{key:'to_invoice',label:'To invoice'},{key:'invoiced',label:'Invoiced'},{key:'paid',label:'Paid',handoff:true}],next:'buying_shipping'},
 {key:'buying_shipping',label:'Buying & Shipping',stages:[{key:'to_source',label:'To source'},{key:'ready_to_ship',label:'Ready to ship'},{key:'shipped',label:'Shipped',handoff:true}],next:'support'},
 {key:'support',label:'Support',stages:[{key:'to_follow_up',label:'To follow up'},{key:'in_progress',label:'In progress'},{key:'closed',label:'Closed',handoff:true}],next:'done'},
]);
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const PAGE_SIZE = 50;
function issue(message,status=400,code='FLOW_INVALID'){const error=new Error(message);error.status=status;error.code=code;error.orderFlow=true;throw error;}
function missingTable(error){return /no such table/i.test(String(error?.message||''));}
export function flowTeam(key){return FLOW_TEAMS.find(team=>team.key===key)||null;}
function firstStage(team){return flowTeam(team)?.stages[0].key||'closed';}

// Who may open a team's workspace. Administrators and managers see every team;
// Sales and Staff only the team saved for them in Team & users.
export function canOpenTeam(user,team){
 if(!flowTeam(team))return false;
 if(rank(user)>=3)return true;
 return rank(user)>=1&&user?.portalTeam===team;
}
export function openableTeams(user){return FLOW_TEAMS.filter(team=>canOpenTeam(user,team.key)).map(team=>({key:team.key,label:team.label}));}
function seesWholeTeam(user){return rank(user)>=3||user?.accessLevel==='all';}
function requireTeam(user,team){if(!flowTeam(team))issue('Team workspace not found.',404,'FLOW_TEAM_NOT_FOUND');if(!canOpenTeam(user,team))issue('Your account is not on this team.',403,'FLOW_FORBIDDEN');}

async function sourceDetails(env,items){
 const byModule={leads:[],orders:[]},manual=[];
 for(const item of items){(/^manual-/.test(item.source_id)?manual:byModule[item.source_module]).push(item.source_id);}
 const found=new Map();
 if(byModule.leads.length)for(const row of await rows(env.READ,'SELECT id,name,part_description,year,make,model,created_at FROM parts_requests WHERE id IN (SELECT value FROM json_each(?))',[JSON.stringify(byModule.leads)]))
  found.set('leads:'+row.id,{reference:'Lead '+row.id,customer:row.name||'',detail:[row.part_description,[row.year,row.make,row.model].filter(Boolean).join(' ')].filter(Boolean).join(' · '),totalCents:null,currency:'USD'});
 if(byModule.orders.length)for(const row of await rows(env.READ,'SELECT id,order_number,customer_name,total_cents,currency,created_at FROM orders WHERE id IN (SELECT value FROM json_each(?))',[JSON.stringify(byModule.orders)]))
  found.set('orders:'+row.id,{reference:'Order '+(row.order_number||row.id),customer:row.customer_name||'',detail:'',totalCents:Number.isFinite(Number(row.total_cents))?Number(row.total_cents):null,currency:row.currency||'USD'});
 if(manual.length)for(const row of await rows(env.OPS,'SELECT id,module,record_json FROM ops_manual_records WHERE id IN (SELECT value FROM json_each(?))',[JSON.stringify(manual)])){
  let record={};try{record=JSON.parse(row.record_json);}catch{}
  found.set(row.module+':'+row.id,{reference:(row.module==='orders'?'Manual order ':'Manual lead ')+(record.manual_reference||row.id),customer:record.customer_name||record.name||'',detail:record.part_description||'',totalCents:Number.isFinite(Number(record.total_cents))?Number(record.total_cents):null,currency:record.currency||'USD'});
 }
 return found;
}
function present(item,details,user){
 const team=flowTeam(item.team),source=details.get(item.source_module+':'+item.source_id)||{reference:item.source_module==='leads'?'Lead '+item.source_id:'Order '+item.source_id,customer:'',detail:'',totalCents:null,currency:'USD'};
 const mine=item.assigned_to===user.id,inTeam=canOpenTeam(user,item.team);
 return {id:item.id,sourceModule:item.source_module,sourceId:item.source_id,...source,team:item.team,teamLabel:team?.label||'Done',stage:item.stage,
  stageLabel:team?.stages.find(stage=>stage.key===item.stage)?.label||'Closed',assignedTo:item.assigned_to,assignedName:item.assigned_name,
  trackingCarrier:item.tracking_carrier,trackingNumber:item.tracking_number,dispute:item.dispute,revision:item.revision,createdAt:item.created_at,updatedAt:item.updated_at,
  canMove:inTeam&&item.team!=='done'&&(seesWholeTeam(user)||mine),canTake:inTeam&&item.team!=='done'&&!item.assigned_to};
}

export async function getTeamQueue(env,user,team,{page=1,assigned='all'}={}){
 requireTeam(user,team);const spec=flowTeam(team);
 if(!Number.isSafeInteger(page)||page<1||page>10000)issue('Choose a valid page.');
 if(!['all','mine'].includes(assigned))issue('Choose all orders or orders assigned to you.');
 const clauses=['team=?'],params=[team];
 // Limited access sees orders assigned to them plus unassigned ones to take.
 if(!seesWholeTeam(user)){clauses.push("assigned_to IN ('',?)");params.push(user.id);}
 if(assigned==='mine'){clauses.push('assigned_to=?');params.push(user.id);}
 const where=clauses.join(' AND ');let list,counts,handedOn;
 try{
  [list,counts,handedOn]=await Promise.all([
   rows(env.OPS,`SELECT * FROM ops_order_flow WHERE ${where} ORDER BY created_at,id LIMIT ? OFFSET ?`,[...params,PAGE_SIZE,(page-1)*PAGE_SIZE]),
   rows(env.OPS,`SELECT stage,count(*) AS n FROM ops_order_flow WHERE ${where} GROUP BY stage`,params),
   one(env.OPS,`SELECT count(*) AS n FROM ops_order_flow WHERE team IN (SELECT value FROM json_each(?))${seesWholeTeam(user)?'':" AND updated_by=?"}`,[JSON.stringify(FLOW_TEAMS.slice(FLOW_TEAMS.indexOf(spec)+1).map(item=>item.key).concat('done')),...(seesWholeTeam(user)?[]:[user.id])]),
  ]);
 }catch(error){if(missingTable(error))return {team:spec.key,label:spec.label,stages:spec.stages,tiles:spec.stages.map(stage=>({key:stage.key,label:stage.label,count:0})),rows:[],total:0,page,pageSize:PAGE_SIZE,ready:false};issue('The team queue could not be read.',503,'FLOW_UNAVAILABLE');}
 const countMap=new Map(counts.map(row=>[row.stage,Number(row.n)]));
 const details=await sourceDetails(env,list);
 return {team:spec.key,label:spec.label,stages:spec.stages,
  tiles:spec.stages.map(stage=>({key:stage.key,label:stage.handoff?stage.label+' (handed on)':stage.label,count:stage.handoff?Number(handedOn?.n||0):countMap.get(stage.key)||0})),
  rows:list.map(item=>present(item,details,user)),total:[...countMap.values()].reduce((sum,n)=>sum+n,0),page,pageSize:PAGE_SIZE,limitedToAssigned:!seesWholeTeam(user),ready:true};
}

// Creates the Billing entry for a lead that was just marked Won. Safe to call
// more than once: a lead has at most one order in the flow.
export async function startFlowForWonLead(env,user,leadId,requestId){
 const time=new Date().toISOString();
 try{await env.OPS.prepare("INSERT INTO ops_order_flow(id,source_module,source_id,team,stage,revision,last_request_id,created_by,created_at,updated_by,updated_at) VALUES(?,'leads',?,'billing','to_invoice',1,?,?,?,?,?) ON CONFLICT(source_module,source_id) DO NOTHING").bind(crypto.randomUUID(),leadId,requestId,user.id,time,user.id,time).run();return true;}
 catch(error){if(missingTable(error))return false;throw error;}
}

function input(raw,allowed){if(!raw||typeof raw!=='object'||Array.isArray(raw)||Object.keys(raw).some(key=>!allowed.includes(key)))issue('The request contains unsupported fields.');if(typeof raw.requestId!=='string'||!UUID.test(raw.requestId))issue('Use a valid request ID.');return raw;}
async function current(env,id){
 if(typeof id!=='string'||!UUID.test(id))issue('Choose a valid order.');
 try{const row=await one(env.OPS,'SELECT * FROM ops_order_flow WHERE id=?',[id]);if(!row)issue('Order not found.',404,'FLOW_NOT_FOUND');return row;}
 catch(error){if(error?.orderFlow)throw error;if(missingTable(error))issue('Team workspaces are not set up yet.',503,'FLOW_UNAVAILABLE');issue('The order could not be read.',503,'FLOW_UNAVAILABLE');}
}
async function save(env,user,before,changes,action,detail,requestId){
 const time=new Date().toISOString(),fields=Object.keys(changes);
 const update=env.OPS.prepare(`UPDATE ops_order_flow SET ${fields.map(field=>field+'=?').join(',')},revision=revision+1,last_request_id=?,updated_by=?,updated_at=? WHERE id=? AND revision=?`).bind(...fields.map(field=>changes[field]),requestId,user.id,time,before.id,before.revision);
 const audit=env.OPS.prepare("INSERT INTO events(id,actor_id,actor_name,actor_role,action,module,record_id,outcome,detail) SELECT ?,?,?,?,?,?,?,?,? WHERE changes()=1").bind('order-flow:'+requestId,user.id,String(user.name||user.email||'Staff member').slice(0,200),user.role,action,before.source_module,before.source_id,changes.stage||before.stage,JSON.stringify(detail));
 let result;try{result=await env.OPS.batch([update,audit]);}catch{issue('The change could not be confirmed. Refresh the queue to check it.',503,'FLOW_UNAVAILABLE');}
 if(Number(result?.[0]?.meta?.changes)!==1)issue('Someone changed this order while you were working. Refresh the queue.',409,'FLOW_CONFLICT');
 const after=await one(env.OPS,'SELECT * FROM ops_order_flow WHERE id=?',[before.id]);
 return {ok:true,order:present(after,await sourceDetails(env,[after]),user)};
}
async function verify(user,verifySession){if(typeof verifySession!=='function')return;let live;try{live=await verifySession();}catch{live=null;}if(!live||live.id!==user.id||live.role!==user.role||live.portalTeam!==user.portalTeam)issue('Your account changed. Reload before saving.',403,'FLOW_SESSION_CHANGED');}

export async function moveFlowStage(env,user,id,raw,{verifySession}={}){
 const value=input(raw,['requestId','stage','expectedRevision','trackingCarrier','trackingNumber','dispute']);const before=await current(env,id);
 if(before.last_request_id===value.requestId.toLowerCase())return {ok:true,duplicate:true,order:present(before,await sourceDetails(env,[before]),user)};
 if(before.team==='done')issue('This order is closed.',409,'FLOW_FINAL');
 requireTeam(user,before.team);const spec=flowTeam(before.team);
 if(!seesWholeTeam(user)&&before.assigned_to!==user.id)issue('Take this order before you move it.',403,'FLOW_FORBIDDEN');
 if(value.expectedRevision!==before.revision)issue('Someone changed this order while you were working. Refresh the queue.',409,'FLOW_CONFLICT');
 const target=spec.stages.find(stage=>stage.key===value.stage);if(!target)issue('Choose one of this team’s stages.',400,'FLOW_STAGE_INVALID');
 const changes={};
 if(before.team==='buying_shipping'&&target.key==='shipped'){
  const carrier=typeof value.trackingCarrier==='string'?value.trackingCarrier.trim():'',number=typeof value.trackingNumber==='string'?value.trackingNumber.trim():'';
  if(!carrier||carrier.length>60||!number||number.length>80||/[\u0000-\u001f]/.test(carrier+number))issue('Add the carrier and tracking number before marking it shipped.',400,'FLOW_TRACKING_REQUIRED');
  changes.tracking_carrier=carrier;changes.tracking_number=number;
 }
 if(value.dispute!==undefined){if(before.team!=='support')issue('Only Support records disputes.',403,'FLOW_FORBIDDEN');if(!['none','dispute','chargeback'].includes(value.dispute))issue('Choose no dispute, dispute or chargeback.');changes.dispute=value.dispute;}
 if(target.key===before.stage){if(changes.dispute===undefined||changes.dispute===before.dispute)return {ok:true,unchanged:true,order:present(before,await sourceDetails(env,[before]),user)};}
 else if(target.handoff){changes.team=spec.next;changes.stage=spec.next==='done'?'closed':firstStage(spec.next);changes.assigned_to='';changes.assigned_name='';}
 else changes.stage=target.key;
 const handoff=target.handoff&&target.key!==before.stage;
 await verify(user,verifySession);
 return save(env,user,before,changes,handoff?'order_handed_on':changes.stage?'order_stage_changed':'order_dispute_recorded',{team:before.team,from:before.stage,to:target.key,nextTeam:handoff?spec.next:undefined,dispute:changes.dispute},value.requestId.toLowerCase());
}

export async function assignFlowOrder(env,user,id,raw,{verifySession}={}){
 const value=input(raw,['requestId','assignedTo','expectedRevision']);const before=await current(env,id);
 if(before.team==='done')issue('This order is closed.',409,'FLOW_FINAL');requireTeam(user,before.team);
 if(value.expectedRevision!==before.revision)issue('Someone changed this order while you were working. Refresh the queue.',409,'FLOW_CONFLICT');
 const target=typeof value.assignedTo==='string'?value.assignedTo:'';
 let name='';
 if(rank(user)<3){
  if(target!==user.id||before.assigned_to)issue('You can take an unassigned order for yourself. A manager can reassign it.',403,'FLOW_FORBIDDEN');
  name=String(user.name||user.email||'Staff member').slice(0,200);
 }else if(target){
  const person=await one(env.READ,"SELECT id,name,role,is_active FROM users WHERE id=? AND role IN ('sales','staff','manager','admin')",[target]);
  if(!person||Number(person.is_active)!==1)issue('Choose an active team member.',404,'FLOW_USER_NOT_FOUND');
  if(rank(person)<3){let team=null;try{team=(await one(env.OPS,'SELECT team FROM ops_portal_access WHERE user_id=?',[target]))?.team;}catch{}if(team!==before.team)issue('Choose someone on this team.',409,'FLOW_WRONG_TEAM');}
  name=person.name;
 }
 await verify(user,verifySession);
 return save(env,user,before,{assigned_to:target,assigned_name:name},'order_assignment_changed',{team:before.team,assignedTo:target},value.requestId.toLowerCase());
}

// A manager, administrator or Billing team member can start an existing order
// in Billing, for orders that did not come from a won lead.
export async function addOrderToFlow(env,user,raw,{verifySession}={}){
 const value=input(raw,['requestId','orderId']);
 if(!(rank(user)>=3||user?.portalTeam==='billing'))issue('Only Billing or a manager can start an order in Billing.',403,'FLOW_FORBIDDEN');
 if(typeof value.orderId!=='string'||!value.orderId||value.orderId.length>200||(/^manual-/.test(value.orderId)&&!value.orderId.startsWith('manual-order:')))issue('Choose a valid order.');
 await readRecord(env,user,'orders',value.orderId);
 await verify(user,verifySession);
 const time=new Date().toISOString(),id=crypto.randomUUID();
 let result;
 try{result=await env.OPS.batch([
  env.OPS.prepare("INSERT INTO ops_order_flow(id,source_module,source_id,team,stage,revision,last_request_id,created_by,created_at,updated_by,updated_at) VALUES(?,'orders',?,'billing','to_invoice',1,?,?,?,?,?) ON CONFLICT(source_module,source_id) DO NOTHING").bind(id,value.orderId,value.requestId.toLowerCase(),user.id,time,user.id,time),
  env.OPS.prepare("INSERT INTO events(id,actor_id,actor_name,actor_role,action,module,record_id,outcome,detail) SELECT ?,?,?,?,'order_flow_started','orders',?,'to_invoice','Order started in Billing.' WHERE changes()=1").bind('order-flow:'+value.requestId.toLowerCase(),user.id,String(user.name||user.email||'Staff member').slice(0,200),user.role,value.orderId),
 ]);}catch(error){if(missingTable(error))issue('Team workspaces are not set up yet.',503,'FLOW_UNAVAILABLE');issue('The order could not be started in Billing.',503,'FLOW_UNAVAILABLE');}
 const row=await one(env.OPS,"SELECT * FROM ops_order_flow WHERE source_module='orders' AND source_id=?",[value.orderId]);
 return {ok:true,created:Number(result?.[0]?.meta?.changes)===1,order:present(row,await sourceDetails(env,[row]),user)};
}

// Read-only history for the order side panel: where the order stands in each team.
export async function flowForRecord(env,user,module,recordId){
 let row;try{row=await one(env.OPS,'SELECT * FROM ops_order_flow WHERE source_module=? AND source_id=?',[module,recordId]);}catch(error){if(missingTable(error))return null;throw error;}
 if(!row)return null;const index=row.team==='done'?FLOW_TEAMS.length:FLOW_TEAMS.findIndex(team=>team.key===row.team);
 return {id:row.id,team:row.team,stage:row.stage,teams:FLOW_TEAMS.map((team,position)=>({key:team.key,label:team.label,state:position<index?'done':position===index?'current':'waiting',stage:position===index?row.stage:null})),trackingCarrier:row.tracking_carrier,trackingNumber:row.tracking_number,dispute:row.dispute,revision:row.revision};
}

// Automatic assignment for the team queues: each untaken order goes to an
// available agent on the team that holds it (the person who switched on
// Available, with a live presence lease), the least busy first. Managers and
// the administrator are never picked. Runs with the existing routing passes.
export async function assignAvailableFlowOrders(env,{limit=5}={}){
 const summary={assigned:0,ready:true};
 let open;
 try{open=await rows(env.OPS,"SELECT id,team,revision FROM ops_order_flow WHERE team IN ('billing','buying_shipping','support') AND assigned_to='' ORDER BY created_at,id LIMIT ?",[Math.max(1,Math.min(20,limit))]);}
 catch(error){if(/no such table/i.test(String(error?.message||'')))return {...summary,ready:false};throw error;}
 for(const item of open){
  if(summary.assigned>=limit)break;
  let person;
  const pick=extra=>one(env.OPS,`SELECT a.user_id,(SELECT count(*) FROM ops_order_flow f WHERE f.assigned_to=a.user_id AND f.team<>'done') AS load
   FROM ops_work_availability a JOIN ops_portal_access p ON p.user_id=a.user_id JOIN ops_work_routing_config c ON c.id=1
   WHERE c.enabled=1 AND a.available=1 AND a.lease_expires_at>? AND p.team=?${extra} ORDER BY load,a.last_assigned_sequence,a.user_id LIMIT 1`,[new Date().toISOString(),item.team]);
  try{person=await pick(' AND '+underLimitSql('a.user_id'));}
  catch(error){if(!/no such table/i.test(String(error?.message||'')))throw error;try{person=await pick('');}catch(again){if(/no such table/i.test(String(again?.message||'')))return {...summary,ready:false};throw again;}}
  if(!person)continue;
  const staff=await one(env.READ,"SELECT id,name,role,is_active FROM users WHERE id=? AND role IN ('sales','staff')",[person.user_id]);
  if(!staff||Number(staff.is_active)!==1)continue;
  const time=new Date().toISOString(),requestId=crypto.randomUUID();
  const result=await env.OPS.batch([
   env.OPS.prepare("UPDATE ops_order_flow SET assigned_to=?,assigned_name=?,revision=revision+1,last_request_id=?,updated_by='system',updated_at=? WHERE id=? AND revision=? AND assigned_to=''").bind(staff.id,staff.name||'',requestId,time,item.id,item.revision),
   env.OPS.prepare("INSERT INTO events(id,actor_id,actor_name,actor_role,action,module,record_id,outcome,detail) SELECT ?,'system','Automatic assignment','system','order_auto_assigned',source_module,source_id,'assigned',? FROM ops_order_flow WHERE id=? AND changes()=1").bind('order-flow:'+requestId,JSON.stringify({team:item.team,assignedTo:staff.id}),item.id),
  ]);
  if(Number(result?.[0]?.meta?.changes)===1)summary.assigned++;
 }
 return summary;
}
