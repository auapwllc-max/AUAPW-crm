// Leads board (build phases 2 and 5): seven sales stages, kept in OPS, for the leads a
// person can already see. Moving a lead to Won hands the deal to Buying and
// Support through the existing deal-close flow. Lost needs a reason. The source
// lead in the staging database is never changed.
import { rank, moduleFor, listRecords, readRecord, one, rows } from './data.js';
import { mutateRecordCollaboration } from './record-collaboration.js';
import { startFlowForWonLead } from './order-flow.js';

export const LEAD_STAGES = Object.freeze([
 {key:'new',label:'New'},
 {key:'contacted',label:'Contacted'},
 {key:'quote_sent',label:'Quote sent'},
 {key:'negotiating',label:'Negotiating'},
 {key:'payment_pending',label:'Payment pending'},
 {key:'won',label:'Won'},
 {key:'lost',label:'Lost'},
]);
const STAGE_KEYS = LEAD_STAGES.map(stage=>stage.key);
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const BOARD_LIMIT = 100;
// Moves that wait for a manager or the administrator when an agent makes them.
export const APPROVAL_STAGES = Object.freeze(['negotiating']);

function issue(message,status=400,code='LEAD_STAGE_INVALID'){const error=new Error(message);error.status=status;error.code=code;error.leadBoard=true;throw error;}
function missingTable(error){return /no such table/i.test(String(error?.message||''));}
// A lead with no saved stage starts from its source status.
export function defaultStage(record){return record?.status==='quoted'?'quote_sent':'new';}
async function savedStages(env,ids){
 if(!ids.length)return {ready:true,map:new Map()};
 try{const list=await rows(env.OPS,'SELECT record_id,stage,lost_reason,revision,updated_by_name,updated_at FROM ops_lead_stages WHERE record_id IN (SELECT value FROM json_each(?))',[JSON.stringify(ids)]);return {ready:true,map:new Map(list.map(row=>[row.record_id,row]))};}
 catch(error){if(missingTable(error))return {ready:false,map:new Map()};issue('Lead stages could not be read. Refresh after the connection is restored.',503,'LEAD_STAGE_UNAVAILABLE');}
}
function card(record,saved){
 const stage=saved?.stage||defaultStage(record);
 const vehicle=[record.year,record.make,record.model].filter(Boolean).join(' ');
 return {id:String(record.id),name:record.name||'',part:record.part_description||record.part_type||record.category||'',vehicle,vin:record.vin||'',zip:record.zip||'',source:record.source||'',
  owner:record.workflow_assigned_name||'',ownerId:record.workflow_assigned_to||'',createdAt:record.created_at||null,origin:record.origin||'staging',
  stage,lostReason:saved?.lost_reason||'',revision:Number(saved?.revision||0),stageUpdatedAt:saved?.updated_at||null,stageUpdatedBy:saved?.updated_by_name||''};
}

async function pendingFor(env,ids){
 if(!ids.length)return new Map();
 try{const list=await rows(env.OPS,"SELECT id,record_id,to_stage,requested_by_name,created_at FROM ops_lead_stage_requests WHERE status='pending' AND record_id IN (SELECT value FROM json_each(?))",[JSON.stringify(ids)]);return new Map(list.map(row=>[row.record_id,{id:row.id,toStage:row.to_stage,requestedBy:row.requested_by_name,requestedAt:row.created_at}]));}
 catch(error){if(missingTable(error))return new Map();issue('Manager approvals could not be read.',503,'LEAD_STAGE_UNAVAILABLE');}
}
export async function getLeadBoard(env,user,searchParams=new URLSearchParams()){
 moduleFor('leads',user);
 const params=new URLSearchParams();
 params.set('pageSize',String(BOARD_LIMIT));params.set('sort','created_at');params.set('direction','desc');
 if(searchParams.get('scope')==='mine')params.set('scope','mine');
 const search=String(searchParams.get('search')||'').trim().slice(0,160);if(search)params.set('search',search);
 const list=await listRecords(env,user,'leads',params,{insights:false});
 const stages=await savedStages(env,list.rows.map(row=>String(row.id)));
 const pending=await pendingFor(env,list.rows.map(row=>String(row.id)));
 const cards=list.rows.map(row=>({...card(row,stages.map.get(String(row.id))),pendingApproval:pending.get(String(row.id))||null}));
 const owner=String(searchParams.get('owner')||'');
 const shown=owner?cards.filter(item=>item.ownerId===owner):cards;
 return {stages:LEAD_STAGES,columns:LEAD_STAGES.map(stage=>{const items=shown.filter(item=>item.stage===stage.key);return {key:stage.key,label:stage.label,count:items.length,cards:items};}),
  total:list.total,shown:shown.length,limit:BOARD_LIMIT,truncated:list.total>list.rows.length,scope:list.scope,limitedToAssigned:list.limitedToAssigned===true,
  stagesReady:stages.ready,canMove:stages.ready,totalsAvailable:false,totalsNote:'Dollar totals need a quote amount on each lead, which the lead record does not hold yet.',asOf:new Date().toISOString()};
}

function stageInput(input){
 if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(key=>!['requestId','recordId','stage','lostReason','expectedRevision','note'].includes(key)))issue('The stage change contains unsupported fields.');
 if(typeof input.requestId!=='string'||!UUID.test(input.requestId))issue('Use a valid request ID.');
 if(typeof input.recordId!=='string'||!input.recordId.trim()||input.recordId.length>200||/[\u0000-\u001f]/.test(input.recordId)||(/^manual-/.test(input.recordId)&&!input.recordId.startsWith('manual-lead:')))issue('Choose a valid lead.');
 if(!STAGE_KEYS.includes(input.stage))issue('Choose New, Contacted, Quote sent, Negotiating, Payment pending, Won or Lost.');
 const lostReason=typeof input.lostReason==='string'?input.lostReason.trim():'';
 if(input.stage==='lost'&&(lostReason.length<3||lostReason.length>500))issue('Enter why the lead was lost (3 to 500 characters).',400,'LEAD_LOST_REASON_REQUIRED');
 if(!Number.isInteger(input.expectedRevision)||input.expectedRevision<0||input.expectedRevision>2147483646)issue('Refresh the board and try again.');
 const note=typeof input.note==='string'?input.note.trim().slice(0,1000):'';
 return {requestId:input.requestId.toLowerCase(),recordId:input.recordId,stage:input.stage,lostReason:input.stage==='lost'?lostReason:'',expectedRevision:input.expectedRevision,note};
}

export async function moveLeadStage(env,user,input,options={}){
 const {verifySession}=options;
 moduleFor('leads',user);const value=stageInput(input);
 const record=await readRecord(env,user,'leads',value.recordId);
 if(rank(user)<3&&record.workflow_assigned_to!==user.id)issue('Only the lead’s owner or a manager can move it.',403,'LEAD_STAGE_FORBIDDEN');
 let current;
 try{current=await one(env.OPS,'SELECT stage,revision,last_request_id FROM ops_lead_stages WHERE record_id=?',[value.recordId]);}
 catch(error){if(missingTable(error))issue('Lead stages are not set up yet. Ask an administrator to apply the leads board update.',503,'LEAD_STAGE_UNAVAILABLE');issue('Lead stages could not be read.',503,'LEAD_STAGE_UNAVAILABLE');}
 if(current?.last_request_id===value.requestId&&current.stage===value.stage)return {ok:true,duplicate:true,lead:card(record,await one(env.OPS,'SELECT * FROM ops_lead_stages WHERE record_id=?',[value.recordId]))};
 if(Number(current?.revision||0)!==value.expectedRevision)issue('Someone moved this lead while you were working. Refresh the board.',409,'LEAD_STAGE_CONFLICT');
 const from=current?.stage||defaultStage(record);
 if(from===value.stage)return {ok:true,unchanged:true,lead:card(record,current)};
 if(from==='won')issue('A won lead has already gone to Buying and Support and cannot move back.',409,'LEAD_STAGE_FINAL');
 const waiting=(await pendingFor(env,[value.recordId])).get(value.recordId);
 if(waiting&&rank(user)<3)issue('This lead is waiting for a manager to approve '+(LEAD_STAGES.find(stage=>stage.key===waiting.toStage)?.label||'the move')+'.',409,'LEAD_APPROVAL_PENDING');
 if(APPROVAL_STAGES.includes(value.stage)&&rank(user)<3)return requestApproval(env,user,record,value,from,current);
 return applyStage(env,user,record,value,from,options);
}

// An agent's move to a checked stage is saved as a request, not a move.
async function requestApproval(env,user,record,value,from,current){
 const time=new Date().toISOString(),id=crypto.randomUUID(),name=String(user.name||user.email||'Staff member').slice(0,200);
 let result;
 try{result=await env.OPS.batch([
  env.OPS.prepare("INSERT INTO ops_lead_stage_requests(id,record_id,from_stage,to_stage,request_id,requested_by,requested_by_name,created_at) SELECT ?,?,?,?,?,?,?,? WHERE NOT EXISTS(SELECT 1 FROM ops_lead_stage_requests WHERE record_id=? AND status='pending')").bind(id,value.recordId,from,value.stage,value.requestId,user.id,name,time,value.recordId),
  env.OPS.prepare("INSERT INTO events(id,actor_id,actor_name,actor_role,action,module,record_id,outcome,detail) SELECT ?,?,?,?,'lead_stage_approval_requested','leads',?,?,? WHERE changes()=1").bind('lead-approval:'+value.requestId,user.id,name,user.role,value.recordId,value.stage,JSON.stringify({from,to:value.stage})),
 ]);}catch(error){if(missingTable(error))issue('Manager approvals are not set up yet. Ask an administrator to apply the leads board update.',503,'LEAD_STAGE_UNAVAILABLE');if(/UNIQUE/i.test(String(error?.message||'')))issue('This lead is already waiting for a manager.',409,'LEAD_APPROVAL_PENDING');issue('The approval request could not be saved.',503,'LEAD_STAGE_UNAVAILABLE');}
 if(Number(result?.[0]?.meta?.changes)!==1)issue('This lead is already waiting for a manager.',409,'LEAD_APPROVAL_PENDING');
 return {ok:true,pendingApproval:{id,toStage:value.stage,requestedBy:name,requestedAt:time},from,lead:{...card(record,current),pendingApproval:{id,toStage:value.stage,requestedBy:name,requestedAt:time}}};
}

async function applyStage(env,user,record,value,from,{verifySession}={}){
 if(typeof verifySession==='function'){let live;try{live=await verifySession();}catch{live=null;}if(!live||live.id!==user.id||live.role!==user.role)issue('Your account changed. Reload before moving this lead.',403,'LEAD_STAGE_SESSION_CHANGED');}
 // Won uses the existing deal-close handoff so Buying and Support queues pick
 // the deal up exactly as they do today.
 let handoff=null;
 if(value.stage==='won'){
  try{handoff=await mutateRecordCollaboration(env,user,{action:'close_deal',requestId:value.requestId,module:'leads',recordId:value.recordId,expectedUpdatedAt:record.workflow_updated_at??null,note:value.note},{verifySession});}
  catch(error){if(error?.code!=='COLLABORATION_ALREADY_HANDED_OFF')throw error;handoff={alreadyHandedOff:true};}
 }
 const time=new Date().toISOString(),name=String(user.name||user.email||'Staff member').slice(0,200),eventId='lead-stage:'+value.requestId;
 const change=value.expectedRevision===0
  ?env.OPS.prepare('INSERT INTO ops_lead_stages(record_id,stage,lost_reason,revision,last_request_id,updated_by,updated_by_name,updated_at) VALUES(?,?,?,1,?,?,?,?) ON CONFLICT(record_id) DO NOTHING').bind(value.recordId,value.stage,value.lostReason,value.requestId,user.id,name,time)
  :env.OPS.prepare('UPDATE ops_lead_stages SET stage=?,lost_reason=?,revision=revision+1,last_request_id=?,updated_by=?,updated_by_name=?,updated_at=? WHERE record_id=? AND revision=?').bind(value.stage,value.lostReason,value.requestId,user.id,name,time,value.recordId,value.expectedRevision);
 const detail=JSON.stringify({from,to:value.stage,lostReason:value.lostReason||undefined});
 const audit=env.OPS.prepare("INSERT INTO events(id,actor_id,actor_name,actor_role,action,module,record_id,outcome,detail) SELECT ?,?,?,?,'lead_stage_changed','leads',?,?,? WHERE changes()=1").bind(eventId,user.id,name,user.role,value.recordId,value.stage,detail);
 const statements=[change,audit];
 if(rank(user)>=3)statements.push(env.OPS.prepare("UPDATE ops_lead_stage_requests SET status='superseded',decided_by=?,decided_by_name=?,decided_at=? WHERE record_id=? AND status='pending' AND EXISTS(SELECT 1 FROM ops_lead_stages WHERE record_id=? AND last_request_id=?)").bind(user.id,name,time,value.recordId,value.recordId,value.requestId));
 let result;try{result=await env.OPS.batch(statements);}catch(error){if(missingTable(error)&&statements.length>2){try{result=await env.OPS.batch([change,audit]);}catch{issue('The stage change could not be confirmed. Refresh the board to check it.',503,'LEAD_STAGE_UNAVAILABLE');}}else issue('The stage change could not be confirmed. Refresh the board to check it.',503,'LEAD_STAGE_UNAVAILABLE');}
 if(Number(result?.[0]?.meta?.changes)!==1)issue('Someone moved this lead while you were working. Refresh the board.',409,'LEAD_STAGE_CONFLICT');
 const saved=await one(env.OPS,'SELECT record_id,stage,lost_reason,revision,updated_by_name,updated_at FROM ops_lead_stages WHERE record_id=?',[value.recordId]);
 // A won lead becomes an order in the Billing queue (phase 3).
 const billing=value.stage==='won'?await startFlowForWonLead(env,user,value.recordId,value.requestId):false;
 return {ok:true,eventId,from,lead:card(record,saved),handoff:handoff?{created:!handoff.alreadyHandedOff,departments:['buying','support']}:null,billing:value.stage==='won'?{queued:billing}:null};
}

export async function listApprovals(env,user){
 if(rank(user)<3)issue('Only managers and the administrator approve lead moves.',403,'LEAD_STAGE_FORBIDDEN');
 let list;try{list=await rows(env.OPS,"SELECT id,record_id,from_stage,to_stage,requested_by_name,created_at FROM ops_lead_stage_requests WHERE status='pending' ORDER BY created_at,id LIMIT 100");}
 catch(error){if(missingTable(error))return {rows:[],ready:false};issue('Manager approvals could not be read.',503,'LEAD_STAGE_UNAVAILABLE');}
 const leads=list.length?await rows(env.READ,'SELECT id,name,part_description FROM parts_requests WHERE id IN (SELECT value FROM json_each(?))',[JSON.stringify(list.map(row=>row.record_id))]):[];
 const byId=new Map(leads.map(row=>[String(row.id),row]));const label=key=>LEAD_STAGES.find(stage=>stage.key===key)?.label||key;
 return {ready:true,rows:list.map(row=>({id:row.id,recordId:row.record_id,lead:byId.get(row.record_id)?.name||row.record_id,part:byId.get(row.record_id)?.part_description||'',from:label(row.from_stage),to:label(row.to_stage),requestedBy:row.requested_by_name,requestedAt:row.created_at}))};
}

export async function decideApproval(env,user,id,input,options={}){
 if(rank(user)<3)issue('Only managers and the administrator approve lead moves.',403,'LEAD_STAGE_FORBIDDEN');
 if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(key=>!['requestId','decision'].includes(key)))issue('The approval contains unsupported fields.');
 if(typeof input.requestId!=='string'||!UUID.test(input.requestId))issue('Use a valid request ID.');
 if(!['approve','decline'].includes(input.decision))issue('Choose Approve or Decline.');
 if(typeof id!=='string'||!UUID.test(id))issue('Choose a valid approval.');
 let request;try{request=await one(env.OPS,'SELECT * FROM ops_lead_stage_requests WHERE id=?',[id]);}catch(error){if(missingTable(error))issue('Manager approvals are not set up yet.',503,'LEAD_STAGE_UNAVAILABLE');throw error;}
 if(!request)issue('Approval not found.',404,'LEAD_APPROVAL_NOT_FOUND');
 if(request.status!=='pending')issue('This approval was already decided.',409,'LEAD_APPROVAL_DECIDED');
 const time=new Date().toISOString(),name=String(user.name||user.email||'Manager').slice(0,200);
 let moved=null;
 if(input.decision==='approve'){
  const current=await one(env.OPS,'SELECT revision FROM ops_lead_stages WHERE record_id=?',[request.record_id]);
  moved=await moveLeadStage(env,user,{requestId:input.requestId,recordId:request.record_id,stage:request.to_stage,lostReason:'',expectedRevision:Number(current?.revision||0)},options);
 }
 await env.OPS.batch([
  env.OPS.prepare("UPDATE ops_lead_stage_requests SET status=?,decided_by=?,decided_by_name=?,decided_at=? WHERE id=? AND status IN ('pending','superseded')").bind(input.decision==='approve'?'approved':'declined',user.id,name,time,id),
  env.OPS.prepare("INSERT INTO events(id,actor_id,actor_name,actor_role,action,module,record_id,outcome,detail) VALUES(?,?,?,?,'lead_stage_approval_decided','leads',?,?,?)").bind('lead-decision:'+input.requestId.toLowerCase(),user.id,name,user.role,request.record_id,input.decision==='approve'?'approved':'declined',JSON.stringify({to:request.to_stage,requestedBy:request.requested_by})),
 ]);
 return {ok:true,decision:input.decision,lead:moved?.lead||null};
}
