/** Logistics Control Center: shipments (one per source order), the outstanding task checklist,
 * the logistics supplier list and claims progress. Writes go to OPS only; source orders and
 * suppliers are read, never written. Every change is revisioned, idempotent by request id and
 * audited in events without tracking numbers, notes, addresses or contact details.
 *
 * Access: the Shipping and Buying teams (agents and managers) and administrators can edit.
 * Tracking references are visible to the Shipping team and administrators only. Everyone else
 * sees a read-only summary: shipment reference, order number, status and ETA.
 */
import { rank, readRecord, staffList, sourceDb } from './data.js';
import { teamScope } from './oversight.js';
import { getPipelineRecord, previewPrecheck, mutatePipeline } from './pipeline.js';

const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
export const STORAGE_MESSAGE='Logistics storage is not set up yet. An administrator must apply logistics-schema.sql to the operations database.';
export const SHIPMENT_STATUSES=Object.freeze([
 {key:'awaiting_pickup',label:'Awaiting pickup'},{key:'packaging',label:'Packaging'},{key:'quote_review',label:'Quote review'},
 {key:'in_transit',label:'In transit'},{key:'delivered',label:'Delivered'},{key:'exception',label:'Exception'}]);
export const FREIGHT_QUOTE=Object.freeze([
 {key:'not_requested',label:'Not requested'},{key:'requested',label:'Requested'},{key:'received',label:'Received'},{key:'approved',label:'Approved'},{key:'declined',label:'Declined'}]);
export const INSURANCE=Object.freeze([{key:'pending',label:'Pending'},{key:'recorded',label:'Recorded'}]);
export const CLAIM=Object.freeze([
 {key:'not_opened',label:'Not opened'},{key:'damage_found',label:'Damage found'},{key:'evidence_collection',label:'Evidence collection'},{key:'submitted',label:'Submitted'},
 {key:'under_review',label:'Under review'},{key:'approved',label:'Approved'},{key:'rejected',label:'Rejected'},{key:'closed',label:'Closed'}]);
export const TASKS=Object.freeze([
 {key:'supplier_release',label:'Supplier release confirmed'},{key:'quality_checked',label:'Part quality checked'},{key:'packaging_secured',label:'Packaging secured'},
 {key:'freight_quote_approved',label:'Freight quotation approved'},{key:'insurance_recorded',label:'Insurance recorded'},{key:'pickup_scheduled',label:'Pickup scheduled'},
 {key:'documents_attached',label:'Label and documents attached'},{key:'delivery_inspected',label:'Delivery inspected'},{key:'proof_of_delivery',label:'Proof of delivery recorded'},
 {key:'claim_resolved',label:'Damage claim resolved',claimOnly:true}]);
export const SPECIALTIES=Object.freeze([
 {key:'engine_assemblies',label:'Engine assemblies'},{key:'transmissions',label:'Transmissions'},{key:'axles_body',label:'Axles and body parts'},
 {key:'drivetrain',label:'Transfer cases and drivetrain'},{key:'electrical',label:'Electrical and modules'},{key:'other',label:'Other parts'}]);
export const SUPPLIER_STATUSES=Object.freeze([{key:'active',label:'Active'},{key:'paused',label:'Paused'},{key:'inactive',label:'Inactive'}]);
const SEEDED_TASKS=TASKS.filter(task=>!task.claimOnly);
const LIMIT=500;

function issue(message,status=400,code='LOGISTICS_INVALID_REQUEST'){const error=new Error(message);error.status=status;error.code=code;error.logistics=true;throw error;}
function storage(error){if(error?.logistics||error?.status&&error.status<500)throw error;issue(STORAGE_MESSAGE,503,'LOGISTICS_STORAGE_UNAVAILABLE');}
function actor(user){if(!user||typeof user.id!=='string'||!user.id||user.id.length>200)issue('Sign in to use logistics.',401,'LOGISTICS_UNAUTHORIZED');if(rank(user)<1)issue('Your account cannot use logistics.',403,'LOGISTICS_FORBIDDEN');}
function object(value){return value&&typeof value==='object'&&!Array.isArray(value);}
function fields(value,allowed){if(!object(value)||Object.keys(value).some(key=>!allowed.includes(key)))issue('This request contains unsupported fields.');}
function identifier(value){if(typeof value!=='string'||!UUID.test(value))issue('A valid request reference is required.');return value.toLowerCase();}
function revisionValue(value){if(!Number.isSafeInteger(value)||value<1||value>=2147483647)issue('Reload the current revision before saving.');return value;}
function reference(value,what='record'){if(typeof value!=='string'||!value||value.length>200||/[\u0000-\u001f]/.test(value))issue(`Choose a valid ${what} reference.`);return value;}
function labelOf(list,key){return list.find(item=>item.key===key)?.label||key;}
function choice(list,value,what){if(typeof value!=='string'||!list.some(item=>item.key===value))issue(`Choose a valid ${what}.`);return value;}
function text(value,max,what,{multiline=false}={}){
 if(typeof value!=='string')issue(`Enter a valid ${what}.`);
 const clean=value.replace(/\r\n?/g,'\n').trim();
 if(clean.length>max)issue(`${what[0].toUpperCase()+what.slice(1)} must be ${max} characters or fewer.`);
 if((multiline?/[\u0000-\u0009\u000b-\u001f\u007f]/:/[\u0000-\u001f\u007f]/).test(clean))issue(`Remove control characters from the ${what}.`);
 return clean;
}
function etaValue(value){
 if(value==='')return '';
 if(typeof value!=='string'||!/^\d{4}-\d\d-\d\d$/.test(value))issue('Enter the ETA as a date (YYYY-MM-DD).');
 const date=new Date(value+'T00:00:00Z');if(Number.isNaN(date.getTime())||date.toISOString().slice(0,10)!==value)issue('Enter a real calendar date for the ETA.');
 return value;
}
async function first(env,sql,params=[]){try{if(typeof env?.OPS?.prepare!=='function')throw 0;return await env.OPS.prepare(sql).bind(...params).first();}catch(error){storage(error);}}
async function all(env,sql,params=[]){try{if(typeof env?.OPS?.prepare!=='function')throw 0;return (await env.OPS.prepare(sql).bind(...params).all()).results||[];}catch(error){storage(error);}}
async function batch(env,statements){try{await env.OPS.batch(statements);}catch(error){storage(error);}}
/** Optional sources degrade to null instead of failing the view. */
async function optional(db,sql,params=[]){try{if(typeof db?.prepare!=='function')return null;return (await db.prepare(sql).bind(...params).all()).results||[];}catch{return null;}}
async function verify(user,verifySession){
 if(typeof verifySession!=='function')issue('Your current sign-in must be verified before saving.',401,'LOGISTICS_SESSION_CHANGED');
 const current=await verifySession();actor(current);
 if(current.id!==user.id||current.role!==user.role)issue('Your account or role changed. Reload before saving.',403,'LOGISTICS_SESSION_CHANGED');
}
function audit(env,user,action,module,recordId,outcome,detail,time,guard,params){
 return env.OPS.prepare(`INSERT INTO events(id,actor_id,actor_name,actor_role,action,module,record_id,outcome,detail,created_at) SELECT ?,?,?,?,?,?,?,?,?,? WHERE ${guard}`)
  .bind(crypto.randomUUID(),user.id,String(user.name||'').slice(0,200),user.role,action,module,recordId,outcome,String(detail).slice(0,1000),time,...params);
}

/* ---------- access ---------- */
/** Shipping or Buying membership (or admin) edits; Shipping (or admin) sees tracking; everyone else reads a summary. */
export function logisticsAccess(user,memberRows=[]){
 const scope=teamScope(user,memberRows),shipping=scope.admin||scope.teams.includes('shipping'),buying=scope.admin||scope.teams.includes('buying');
 const isManager=scope.admin||scope.managed.includes('shipping')||scope.managed.includes('buying');
 return {canRead:rank(user)>=1,canEdit:shipping||buying,canSeeTracking:shipping,canManageSuppliers:buying||isManager,canSeeSuppliers:shipping||buying,isManager,teams:scope.teams.filter(team=>team==='shipping'||team==='buying')};
}
async function accessFor(env,user){
 const rows=await optional(env.OPS,'SELECT user_id,team,is_manager FROM ops_team_members WHERE user_id=?',[user.id]);
 return logisticsAccess(user,rows||[]);
}
export function logisticsMeta(user,access=logisticsAccess(user,[])){return {...access,statuses:SHIPMENT_STATUSES,freightQuote:FREIGHT_QUOTE,insurance:INSURANCE,claim:CLAIM,tasks:TASKS,specialties:SPECIALTIES,supplierStatuses:SUPPLIER_STATUSES};}

/* ---------- views ---------- */
function taskView(rows){
 return TASKS.map(def=>{const row=rows.find(item=>item.task_key===def.key);if(!row)return null;return {key:def.key,label:def.label,done:row.status==='completed',completedName:row.completed_name||null,completedAt:row.completed_at||null};}).filter(Boolean);
}
function shipmentView(row,taskRows,access,supplierNames){
 const base={id:row.id,reference:row.reference,orderId:row.order_id,orderNumber:row.order_number||'',status:row.status,statusLabel:labelOf(SHIPMENT_STATUSES,row.status),eta:row.eta||'',revision:Number(row.revision),updatedAt:row.updated_at};
 if(!access.canEdit)return {...base,summary:true};
 const tasks=taskView(taskRows);
 return {...base,summary:false,partDescription:row.part_description,supplierId:row.supplier_id||'',supplierName:supplierNames.get(row.supplier_id)||'',pickupLocation:row.pickup_location,destination:row.destination,carrier:row.carrier,
  trackingPresent:String(row.tracking_reference||'')!=='',tracking:access.canSeeTracking?row.tracking_reference:null,
  freightQuote:row.freight_quote,freightQuoteLabel:labelOf(FREIGHT_QUOTE,row.freight_quote),insurance:row.insurance,insuranceLabel:labelOf(INSURANCE,row.insurance),claim:row.claim,claimLabel:labelOf(CLAIM,row.claim),
  notes:row.notes,podReference:row.pod_reference,coordinatorId:row.coordinator_id||'',coordinatorName:row.coordinator_name||'',createdAt:row.created_at,deliveredAt:row.delivered_at||null,
  tasks,openTasks:tasks.filter(task=>!task.done).length};
}
function supplierView(row,access){
 let specialties=[];try{specialties=JSON.parse(row.specialties_json||'[]');}catch{specialties=[];}
 specialties=Array.isArray(specialties)?specialties.filter(key=>SPECIALTIES.some(item=>item.key===key)):[];
 return {id:row.id,name:row.name,region:row.region,specialties,specialtyLabels:specialties.map(key=>labelOf(SPECIALTIES,key)),status:row.status,statusLabel:labelOf(SUPPLIER_STATUSES,row.status),
  hasContact:Number(row.has_contact)===1,linkedToSource:!!row.source_supplier_id,revision:Number(row.revision),...(access.canManageSuppliers?{sourceSupplierId:row.source_supplier_id||''}:{})};
}
async function tasksFor(env,ids){
 if(!ids.length)return [];
 const out=[];for(let i=0;i<ids.length;i+=90){const part=ids.slice(i,i+90);out.push(...await all(env,`SELECT * FROM ops_shipment_tasks WHERE shipment_id IN (${part.map(()=>'?').join(',')}) ORDER BY position`,part));}
 return out;
}
async function suppliersMap(env){const rows=await all(env,'SELECT id,name FROM ops_suppliers',[]);return new Map(rows.map(row=>[row.id,row.name]));}
async function coordinatorOptions(env){
 const [members,staff]=await Promise.all([optional(env.OPS,"SELECT DISTINCT user_id FROM ops_team_members WHERE team IN ('shipping','buying')",[]),staffList(env).catch(()=>[])]);
 const ids=new Set((members||[]).map(row=>row.user_id));
 return (staff||[]).filter(person=>Number(person.is_active)===1&&(ids.has(person.id)||person.role==='admin')).map(person=>({id:person.id,name:String(person.name||'Team member').slice(0,200)}));
}

const MANUAL_SHIPMENT_SCOPE_SQL="(order_id NOT LIKE 'manual-order:%' OR EXISTS(SELECT 1 FROM record_state manual_scope WHERE manual_scope.module='orders' AND manual_scope.record_id=ops_shipments.order_id AND manual_scope.assigned_to=?))";
/** The whole control center for the signed-in user. Missing tables give a clear "not set up" state. */
export async function getLogisticsOverview(env,user,{scope='all'}={}){
 actor(user);const access=await accessFor(env,user),meta=logisticsMeta(user,access);
 if(!['all','mine'].includes(scope))scope='all';
 try{
  // Below manager level a shipment for a manual order is listed only while that manual order is assigned to the
  // viewer, the same rule readRecord applies to the order itself. Source orders are readable to every staff role.
  const mine=scope==='mine'&&access.canEdit,conditions=[],params=[];
  if(mine){conditions.push('coordinator_id=?');params.push(user.id);}
  if(rank(user)<3){conditions.push(MANUAL_SHIPMENT_SCOPE_SQL);params.push(user.id);}
  const where=conditions.length?' WHERE '+conditions.join(' AND '):'';
  const [rows,supplierRows,names]=await Promise.all([
   all(env,`SELECT * FROM ops_shipments${where} ORDER BY CASE status WHEN 'exception' THEN 0 WHEN 'delivered' THEN 2 ELSE 1 END,updated_at DESC LIMIT ${LIMIT}`,params),
   access.canSeeSuppliers?all(env,'SELECT * FROM ops_suppliers ORDER BY status,name LIMIT 500',[]):[],
   suppliersMap(env)]);
  const taskRows=access.canEdit?await tasksFor(env,rows.map(row=>row.id)):[];
  const shipments=rows.map(row=>shipmentView(row,taskRows.filter(task=>task.shipment_id===row.id),access,names));
  const metrics={total:shipments.length,inTransit:shipments.filter(item=>item.status==='in_transit').length,exceptions:shipments.filter(item=>item.status==='exception').length,
   openTasks:access.canEdit?shipments.reduce((sum,item)=>sum+(item.openTasks||0),0):null,openClaims:access.canEdit?shipments.filter(item=>item.claim&&!['not_opened','closed'].includes(item.claim)).length:null};
  let workload=null;
  if(access.isManager){
   const map=new Map();for(const item of shipments){if(item.status==='delivered')continue;const key=item.coordinatorId||'';const entry=map.get(key)||{coordinatorId:key,coordinatorName:item.coordinatorName||'Unassigned',open:0,exceptions:0,openTasks:0};entry.open++;if(item.status==='exception')entry.exceptions++;entry.openTasks+=item.openTasks||0;map.set(key,entry);}
   workload=[...map.values()].sort((a,b)=>b.open-a.open);
  }
  return {ready:true,scope:mine?'mine':'all',meta,metrics,shipments,suppliers:supplierRows.map(row=>supplierView(row,access)),workload,coordinators:access.canEdit?await coordinatorOptions(env):[]};
 }catch(error){if(error?.code==='LOGISTICS_STORAGE_UNAVAILABLE')return {ready:false,message:STORAGE_MESSAGE,meta,metrics:null,shipments:[],suppliers:[],workload:null,coordinators:[]};throw error;}
}
/** The shipment for one order (for the record pop-up), or null with whether one can be created. */
export async function getOrderShipment(env,user,orderId){
 actor(user);orderId=reference(orderId,'order');const access=await accessFor(env,user),meta=logisticsMeta(user,access);
 const order=await readRecord(env,user,'orders',orderId);
 try{
  const row=await first(env,'SELECT * FROM ops_shipments WHERE order_id=?',[orderId]);
  if(!row)return {ready:true,meta,orderId,orderNumber:String(order?.order_number||''),shipment:null,canCreate:access.canEdit};
  const [taskRows,names]=await Promise.all([access.canEdit?tasksFor(env,[row.id]):[],suppliersMap(env)]);
  return {ready:true,meta,orderId,orderNumber:String(order?.order_number||''),shipment:shipmentView(row,taskRows,access,names),canCreate:false};
 }catch(error){if(error?.code==='LOGISTICS_STORAGE_UNAVAILABLE')return {ready:false,message:STORAGE_MESSAGE,meta,orderId,shipment:null,canCreate:false};throw error;}
}

/* ---------- shipment changes ---------- */
const CHANGE_KEYS=['partDescription','supplierId','pickupLocation','destination','carrier','tracking','eta','status','freightQuote','insurance','claim','notes','podReference','coordinatorId'];
const COLUMN={partDescription:'part_description',supplierId:'supplier_id',pickupLocation:'pickup_location',destination:'destination',carrier:'carrier',tracking:'tracking_reference',eta:'eta',status:'status',freightQuote:'freight_quote',insurance:'insurance',claim:'claim',notes:'notes',podReference:'pod_reference',coordinatorId:'coordinator_id'};
/** Field names that may appear in audit text. Free text (addresses, tracking, notes, proof of delivery) is never copied into events. */
const FIELD_LABEL={partDescription:'part',supplierId:'supplier',pickupLocation:'pickup location',destination:'destination',carrier:'carrier',tracking:'tracking reference',eta:'ETA',status:'status',freightQuote:'freight quote',insurance:'insurance',claim:'claim',notes:'notes',podReference:'proof of delivery',coordinatorId:'coordinator'};
async function normalizeChanges(env,changes,access){
 if(changes===undefined)return {};
 fields(changes,CHANGE_KEYS);const out={};
 for(const [key,value] of Object.entries(changes)){
  if(key==='tracking'&&!access.canSeeTracking)issue('Only the Shipping team can change tracking references.',403,'LOGISTICS_FORBIDDEN');
  if(key==='status')out.status=choice(SHIPMENT_STATUSES,value,'shipment status');
  else if(key==='freightQuote')out.freightQuote=choice(FREIGHT_QUOTE,value,'freight quote status');
  else if(key==='insurance')out.insurance=choice(INSURANCE,value,'insurance status');
  else if(key==='claim')out.claim=choice(CLAIM,value,'claim status');
  else if(key==='eta')out.eta=etaValue(value);
  else if(key==='supplierId'){out.supplierId=value===''?'':reference(value,'supplier');if(out.supplierId&&!await first(env,'SELECT id FROM ops_suppliers WHERE id=?',[out.supplierId]))issue('Choose a supplier from the supplier list.');}
  else if(key==='coordinatorId'){
   out.coordinatorId=value===''?'':reference(value,'coordinator');
   if(out.coordinatorId){const person=(await coordinatorOptions(env)).find(item=>item.id===out.coordinatorId);if(!person)issue('Choose an active member of the Shipping or Buying team as coordinator.');out.coordinatorName=person.name;}else out.coordinatorName='';
  }
  else if(key==='notes')out.notes=text(value,2000,'notes',{multiline:true});
  else {const max={partDescription:300,pickupLocation:200,destination:200,carrier:120,tracking:120,podReference:200}[key];out[key]=text(value,max,FIELD_LABEL[key]);}
 }
 return out;
}
/** Tasks that follow from a field value: approved quote, recorded insurance, an open or closed claim. */
function derivedTasks(row){
 const done=[];if(row.freight_quote==='approved')done.push('freight_quote_approved');if(row.insurance==='recorded')done.push('insurance_recorded');if(row.claim==='closed')done.push('claim_resolved');
 return {done,claimTask:row.claim!=='not_opened'};
}
function taskStatements(env,user,shipmentId,row,time,guard,gp){
 const {done,claimTask}=derivedTasks(row),statements=[];
 if(claimTask)statements.push(env.OPS.prepare(`INSERT OR IGNORE INTO ops_shipment_tasks(shipment_id,task_key,position,status,updated_at) SELECT ?,?,?,'pending',? WHERE ${guard}`).bind(shipmentId,'claim_resolved',TASKS.length,time,...gp));
 for(const key of done)statements.push(env.OPS.prepare(`UPDATE ops_shipment_tasks SET status='completed',completed_by=?,completed_name=?,completed_at=?,updated_at=? WHERE shipment_id=? AND task_key=? AND status='pending' AND ${guard}`).bind(user.id,String(user.name||'').slice(0,200),time,time,shipmentId,key,...gp));
 return statements;
}
function newReference(){return 'SHP-'+crypto.randomUUID().replace(/-/g,'').slice(0,8).toUpperCase();}
function rowAfter(existing,changes){const row={...existing};for(const [key,value] of Object.entries(changes)){if(key==='coordinatorName')row.coordinator_name=value;else row[COLUMN[key]]=value;}return row;}
async function viewById(env,user,access,id){
 const row=await first(env,'SELECT * FROM ops_shipments WHERE id=?',[id]);if(!row)issue('Shipment not found.',404,'LOGISTICS_NOT_FOUND');
 const [taskRows,names]=await Promise.all([tasksFor(env,[id]),suppliersMap(env)]);return {row,view:shipmentView(row,taskRows,access,names)};
}
/** When a shipment is delivered, move the order to Delivered through the record pipeline, but only
 * when its pre-check passes cleanly. Warnings need a person to acknowledge them in the record pop-up,
 * so nothing is attempted (or recorded against the agent) in that case.
 * TODO(logistics): offer the pipeline's warning acknowledgement from the shipment editor so a
 * manager can confirm Delivered here instead of in the order pop-up. Until then the UI links to the order. */
async function advancePipeline(env,user,orderId,verifySession){
 try{
  const view=await getPipelineRecord(env,user,'orders',orderId);
  if(view.stage?.key==='delivered')return {applied:false,reason:'already_delivered'};
  const preview=await previewPrecheck(env,user,'orders',orderId,{stage:'delivered',action:'set_stage'});
  if(!preview.allowed)return {applied:false,reason:'not_permitted',message:preview.reason||'Your account cannot move this order to Delivered.'};
  if(preview.outcome!=='pass')return {applied:false,reason:preview.outcome==='block'?'blocked':'needs_acknowledgement',message:'Open the order to review the pre-check and confirm the Delivered stage.'};
  const result=await mutatePipeline(env,user,{action:'set_stage',requestId:crypto.randomUUID(),module:'orders',recordId:orderId,expectedRevision:view.stage.revision,stage:'delivered'},{verifySession});
  return result.applied?{applied:true}:{applied:false,reason:result.reason||'not_applied',message:'Open the order to confirm the Delivered stage.'};
 }catch(error){return {applied:false,reason:'unavailable',message:'The order stage could not be updated automatically. Open the order to set it to Delivered.'};}
}
export async function mutateShipment(env,user,input,{verifySession}={}){
 actor(user);fields(input,['action','requestId','shipmentId','orderId','expectedRevision','changes','task','done']);
 if(!['create','update','set_task'].includes(input.action))issue('Choose a valid shipment action.');
 const requestId=identifier(input.requestId);
 await verify(user,verifySession);
 const access=await accessFor(env,user);
 if(!access.canEdit)issue('Only the Shipping and Buying teams can change shipments.',403,'LOGISTICS_FORBIDDEN');
 const time=new Date().toISOString();

 if(input.action==='create'){
  if(input.task!==undefined||input.done!==undefined||input.shipmentId!==undefined||input.expectedRevision!==undefined)issue('This request contains unsupported fields.');
  const orderId=reference(input.orderId,'order'),order=await readRecord(env,user,'orders',orderId);
  const existing=await first(env,'SELECT id,last_request_id,created_by,revision FROM ops_shipments WHERE order_id=?',[orderId]);
  if(existing){if(existing.last_request_id===requestId&&existing.created_by===user.id&&Number(existing.revision)===1)return {ok:true,replayed:true,shipment:(await viewById(env,user,access,existing.id)).view};issue('This order already has a shipment. Open it instead of creating another.',409,'LOGISTICS_DUPLICATE');}
  const changes=await normalizeChanges(env,input.changes,access);
  if(changes.partDescription===undefined){const items=await optional(sourceDb(env,'order_items'),'SELECT name FROM order_items WHERE order_id=? ORDER BY rowid LIMIT 1',[orderId]);changes.partDescription=String(items?.[0]?.name||'').slice(0,300);}
  const id=crypto.randomUUID(),ref=newReference();
  const row=rowAfter({id,reference:ref,order_id:orderId,order_number:String(order?.order_number||'').slice(0,120),part_description:'',supplier_id:'',pickup_location:'',destination:'',carrier:'',tracking_reference:'',eta:'',status:'awaiting_pickup',freight_quote:'not_requested',insurance:'pending',claim:'not_opened',notes:'',pod_reference:'',coordinator_id:'',coordinator_name:''},changes);
  if(!changes.coordinatorId&&changes.coordinatorId!==''){row.coordinator_id=user.id;row.coordinator_name=String(user.name||'').slice(0,200);}
  if(row.status==='delivered')row.delivered_at=time;
  const guard='EXISTS(SELECT 1 FROM ops_shipments WHERE id=? AND last_request_id=?)',gp=[id,requestId];
  const statements=[env.OPS.prepare(`INSERT INTO ops_shipments(id,reference,order_id,order_number,part_description,supplier_id,pickup_location,destination,carrier,tracking_reference,eta,status,freight_quote,insurance,claim,notes,pod_reference,coordinator_id,coordinator_name,revision,last_request_id,created_by,updated_by,created_at,updated_at,delivered_at) SELECT ?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,1,?,?,?,?,?,? WHERE NOT EXISTS(SELECT 1 FROM ops_shipments WHERE order_id=?)`)
   .bind(id,ref,orderId,row.order_number,row.part_description,row.supplier_id,row.pickup_location,row.destination,row.carrier,row.tracking_reference,row.eta,row.status,row.freight_quote,row.insurance,row.claim,row.notes,row.pod_reference,row.coordinator_id,row.coordinator_name,requestId,user.id,user.id,time,time,row.delivered_at||null,orderId)];
  SEEDED_TASKS.forEach((task,index)=>statements.push(env.OPS.prepare(`INSERT OR IGNORE INTO ops_shipment_tasks(shipment_id,task_key,position,status,updated_at) SELECT ?,?,?,'pending',? WHERE ${guard}`).bind(id,task.key,index+1,time,...gp)));
  statements.push(...taskStatements(env,user,id,row,time,guard,gp));
  statements.push(audit(env,user,'logistics_shipment_created','orders',orderId,row.status,`Shipment ${ref} created. Status: ${labelOf(SHIPMENT_STATUSES,row.status)}.`,time,guard,gp));
  await batch(env,statements);
  const saved=await first(env,'SELECT id,last_request_id FROM ops_shipments WHERE order_id=?',[orderId]);
  if(!saved||saved.id!==id)issue('This order already has a shipment. Open it instead of creating another.',409,'LOGISTICS_DUPLICATE');
  const shipment=(await viewById(env,user,access,id)).view;
  return {ok:true,shipment,pipeline:row.status==='delivered'?await advancePipeline(env,user,orderId,verifySession):null};
 }

 const id=reference(input.shipmentId,'shipment'),expected=revisionValue(input.expectedRevision);
 const current=await first(env,'SELECT * FROM ops_shipments WHERE id=?',[id]);if(!current)issue('Shipment not found.',404,'LOGISTICS_NOT_FOUND');
 // The order must still be readable to this account (a manual order only while it is assigned to them).
 await readRecord(env,user,'orders',current.order_id);
 if(current.last_request_id===requestId&&Number(current.revision)===expected+1)return {ok:true,replayed:true,shipment:(await viewById(env,user,access,id)).view};
 if(Number(current.revision)!==expected)issue('This shipment changed since you opened it. Reload and try again.',409,'LOGISTICS_CONFLICT');
 const next=expected+1,guard='EXISTS(SELECT 1 FROM ops_shipments WHERE id=? AND revision=? AND last_request_id=?)',gp=[id,next,requestId];

 if(input.action==='set_task'){
  if(input.changes!==undefined||input.orderId!==undefined)issue('This request contains unsupported fields.');
  const key=choice(TASKS,input.task,'task');if(typeof input.done!=='boolean')issue('Choose whether the task is done.');
  const task=await first(env,'SELECT status FROM ops_shipment_tasks WHERE shipment_id=? AND task_key=?',[id,key]);if(!task)issue('This task does not apply to the shipment.',409,'LOGISTICS_CONFLICT');
  if((task.status==='completed')===input.done)issue(input.done?'This task is already complete.':'This task is already outstanding.',409,'LOGISTICS_CONFLICT');
  await batch(env,[
   env.OPS.prepare('UPDATE ops_shipments SET revision=?,last_request_id=?,updated_by=?,updated_at=? WHERE id=? AND revision=?').bind(next,requestId,user.id,time,id,expected),
   env.OPS.prepare(`UPDATE ops_shipment_tasks SET status=?,completed_by=?,completed_name=?,completed_at=?,updated_at=? WHERE shipment_id=? AND task_key=? AND ${guard}`).bind(input.done?'completed':'pending',input.done?user.id:'',input.done?String(user.name||'').slice(0,200):'',input.done?time:null,time,id,key,...gp),
   audit(env,user,input.done?'logistics_task_completed':'logistics_task_reopened','orders',current.order_id,key,`${current.reference}: “${labelOf(TASKS,key)}” ${input.done?'completed':'reopened'}.`,time,guard,gp)]);
 }else{
  if(input.task!==undefined||input.done!==undefined||input.orderId!==undefined)issue('This request contains unsupported fields.');
  const changes=await normalizeChanges(env,input.changes,access),keys=Object.keys(changes).filter(key=>key!=='coordinatorName'&&current[COLUMN[key]]!==changes[key]);
  if(!keys.length)issue('Change at least one field before saving.');
  const row=rowAfter(current,changes),becameDelivered=row.status==='delivered'&&current.status!=='delivered';
  if(becameDelivered)row.delivered_at=time;else if(row.status!=='delivered')row.delivered_at=null;
  const sets=Object.values(COLUMN).map(column=>`${column}=?`).join(',');
  const statusText=row.status!==current.status?` Status: ${labelOf(SHIPMENT_STATUSES,current.status)} → ${labelOf(SHIPMENT_STATUSES,row.status)}.`:'';
  const claimText=row.claim!==current.claim?` Claim: ${labelOf(CLAIM,row.claim)}.`:'';
  await batch(env,[
   env.OPS.prepare(`UPDATE ops_shipments SET ${sets},coordinator_name=?,delivered_at=?,revision=?,last_request_id=?,updated_by=?,updated_at=? WHERE id=? AND revision=?`)
    .bind(...Object.values(COLUMN).map(column=>row[column]),row.coordinator_name,row.delivered_at||null,next,requestId,user.id,time,id,expected),
   ...taskStatements(env,user,id,row,time,guard,gp),
   audit(env,user,'logistics_shipment_updated','orders',current.order_id,row.status,`${current.reference} updated: ${keys.map(key=>FIELD_LABEL[key]).join(', ')}.${statusText}${claimText}`,time,guard,gp)]);
  const saved=await first(env,'SELECT revision,last_request_id FROM ops_shipments WHERE id=?',[id]);
  if(!saved||Number(saved.revision)!==next||saved.last_request_id!==requestId)issue('This shipment changed while saving. Reload and try again.',409,'LOGISTICS_CONFLICT');
  return {ok:true,shipment:(await viewById(env,user,access,id)).view,pipeline:becameDelivered?await advancePipeline(env,user,current.order_id,verifySession):null};
 }
 const saved=await first(env,'SELECT revision,last_request_id FROM ops_shipments WHERE id=?',[id]);
 if(!saved||Number(saved.revision)!==next||saved.last_request_id!==requestId)issue('This shipment changed while saving. Reload and try again.',409,'LOGISTICS_CONFLICT');
 return {ok:true,shipment:(await viewById(env,user,access,id)).view};
}

/* ---------- suppliers ---------- */
async function supplierChanges(env,input){
 if(input===undefined)return {};
 fields(input,['name','region','specialties','status','sourceSupplierId']);const out={};
 if(input.name!==undefined){out.name=text(input.name,120,'supplier name');if(out.name.length<2)issue('Enter the supplier name.');}
 if(input.region!==undefined)out.region=text(input.region,120,'region');
 if(input.status!==undefined)out.status=choice(SUPPLIER_STATUSES,input.status,'supplier status');
 if(input.specialties!==undefined){if(!Array.isArray(input.specialties)||input.specialties.length>SPECIALTIES.length)issue('Choose valid specialties.');out.specialties=[...new Set(input.specialties.map(value=>choice(SPECIALTIES,value,'specialty')))];}
 if(input.sourceSupplierId!==undefined){
  out.sourceSupplierId=input.sourceSupplierId===''?'':reference(input.sourceSupplierId,'source supplier');out.hasContact=0;
  if(out.sourceSupplierId){const rows=await optional(env.READ,'SELECT email,phone FROM suppliers WHERE id=?',[out.sourceSupplierId]);if(rows===null)issue('The source supplier list is unavailable right now.',503,'LOGISTICS_SOURCE_UNAVAILABLE');if(!rows.length)issue('Choose a supplier that exists in the source supplier list.');out.hasContact=String(rows[0].email||'').trim()||String(rows[0].phone||'').trim()?1:0;}
 }
 return out;
}
export async function mutateSupplier(env,user,input,{verifySession}={}){
 actor(user);fields(input,['action','requestId','supplierId','expectedRevision','changes']);
 if(!['create','update'].includes(input.action))issue('Choose a valid supplier action.');
 const requestId=identifier(input.requestId);
 await verify(user,verifySession);
 const access=await accessFor(env,user);if(!access.canManageSuppliers)issue('Only the Buying team and logistics managers can change suppliers.',403,'LOGISTICS_FORBIDDEN');
 const time=new Date().toISOString(),changes=await supplierChanges(env,input.changes);
 const view=async id=>supplierView(await first(env,'SELECT * FROM ops_suppliers WHERE id=?',[id]),access);
 if(input.action==='create'){
  if(input.supplierId!==undefined||input.expectedRevision!==undefined)issue('This request contains unsupported fields.');
  const replay=await first(env,'SELECT id FROM ops_suppliers WHERE last_request_id=? AND created_by=? AND revision=1',[requestId,user.id]);if(replay)return {ok:true,replayed:true,supplier:await view(replay.id)};
  if(!changes.name)issue('Enter the supplier name.');
  if(await first(env,'SELECT id FROM ops_suppliers WHERE name=?',[changes.name]))issue('A supplier with this name already exists.',409,'LOGISTICS_DUPLICATE');
  const id=crypto.randomUUID(),guard='EXISTS(SELECT 1 FROM ops_suppliers WHERE id=? AND last_request_id=?)',gp=[id,requestId];
  await batch(env,[
   env.OPS.prepare("INSERT INTO ops_suppliers(id,name,region,specialties_json,source_supplier_id,has_contact,status,revision,last_request_id,created_by,updated_by,created_at,updated_at) SELECT ?,?,?,?,?,?,?,1,?,?,?,?,? WHERE NOT EXISTS(SELECT 1 FROM ops_suppliers WHERE name=?)")
    .bind(id,changes.name,changes.region||'',JSON.stringify(changes.specialties||[]),changes.sourceSupplierId||'',changes.hasContact||0,changes.status||'active',requestId,user.id,user.id,time,time,changes.name),
   audit(env,user,'logistics_supplier_created','suppliers',id,changes.status||'active',`Supplier added: ${changes.name}.`,time,guard,gp)]);
  const saved=await first(env,'SELECT id FROM ops_suppliers WHERE id=?',[id]);if(!saved)issue('A supplier with this name already exists.',409,'LOGISTICS_DUPLICATE');
  return {ok:true,supplier:await view(id)};
 }
 const id=reference(input.supplierId,'supplier'),expected=revisionValue(input.expectedRevision);
 const current=await first(env,'SELECT * FROM ops_suppliers WHERE id=?',[id]);if(!current)issue('Supplier not found.',404,'LOGISTICS_NOT_FOUND');
 if(current.last_request_id===requestId&&Number(current.revision)===expected+1)return {ok:true,replayed:true,supplier:supplierView(current,access)};
 if(Number(current.revision)!==expected)issue('This supplier changed since you opened it. Reload and try again.',409,'LOGISTICS_CONFLICT');
 if(!Object.keys(changes).length)issue('Change at least one field before saving.');
 if(changes.name&&changes.name.toLowerCase()!==String(current.name).toLowerCase()&&await first(env,'SELECT id FROM ops_suppliers WHERE name=? AND id<>?',[changes.name,id]))issue('A supplier with this name already exists.',409,'LOGISTICS_DUPLICATE');
 const next=expected+1,row={name:changes.name??current.name,region:changes.region??current.region,specialties_json:changes.specialties?JSON.stringify(changes.specialties):current.specialties_json,source_supplier_id:changes.sourceSupplierId??current.source_supplier_id,has_contact:changes.hasContact??current.has_contact,status:changes.status??current.status};
 const guard='EXISTS(SELECT 1 FROM ops_suppliers WHERE id=? AND revision=? AND last_request_id=?)',gp=[id,next,requestId];
 await batch(env,[
  env.OPS.prepare('UPDATE ops_suppliers SET name=?,region=?,specialties_json=?,source_supplier_id=?,has_contact=?,status=?,revision=?,last_request_id=?,updated_by=?,updated_at=? WHERE id=? AND revision=?')
   .bind(row.name,row.region,row.specialties_json,row.source_supplier_id,row.has_contact,row.status,next,requestId,user.id,time,id,expected),
  audit(env,user,'logistics_supplier_updated','suppliers',id,row.status,`Supplier updated: ${row.name} (${Object.keys(changes).filter(key=>key!=='hasContact').join(', ')}).`,time,guard,gp)]);
 const saved=await first(env,'SELECT * FROM ops_suppliers WHERE id=?',[id]);
 if(!saved||Number(saved.revision)!==next||saved.last_request_id!==requestId)issue('This supplier changed while saving. Reload and try again.',409,'LOGISTICS_CONFLICT');
 return {ok:true,supplier:supplierView(saved,access)};
}

/* ---------- HTTP ---------- */
/** Handles /api/logistics/* for a signed-in user. Same-origin and CSRF checks already ran in the worker. */
export async function handleLogisticsApi(request,env,user,url,{json,body,headers,verifySession}){
 const path=url.pathname;if(!path.startsWith('/api/logistics/'))return null;
 const send=(data,status=200)=>json(data,status,headers);
 const post=async(limit,run)=>{
  if(request.method!=='POST')return send({error:'Use the logistics forms to make changes.'},405);
  if(!request.headers.get('content-type')?.toLowerCase().startsWith('application/json'))return send({error:'Send a JSON logistics request.'},415);
  return send(await run(await body(request,limit)));
 };
 try{
  if(path==='/api/logistics/overview'){if(request.method!=='GET')return send({error:'The logistics overview is read-only.'},405);return send(await getLogisticsOverview(env,user,{scope:url.searchParams.get('scope')||'all'}));}
  const order=path.match(/^\/api\/logistics\/orders\/([^/]+)$/);
  if(order){if(request.method!=='GET')return send({error:'Order shipment reads use GET.'},405);let id;try{id=decodeURIComponent(order[1]);}catch{issue('Choose a valid order reference.');}return send(await getOrderShipment(env,user,id));}
  if(path==='/api/logistics/shipments')return await post(8192,input=>mutateShipment(env,user,input,{verifySession}));
  if(path==='/api/logistics/suppliers')return await post(4096,input=>mutateSupplier(env,user,input,{verifySession}));
  return send({error:'Not found.'},404);
 }catch(error){
  if(error?.code==='LOGISTICS_STORAGE_UNAVAILABLE'||error?.code==='LOGISTICS_SOURCE_UNAVAILABLE')return send({error:error.message,code:error.code},503);
  if(error?.logistics)return send({error:error.message,code:error.code},Number(error.status)||400);
  throw error;
 }
}
