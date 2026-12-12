// Order desk: the step-by-step order worksheet for the people who work each order.
// Sales records the sale, Support the payment and pictures, Buying the yard purchase and
// Shipping the freight. After-sale cases (returns, replacements, refunds, chargebacks)
// and the do-not-call yard list live here too. It replaces the old monthly order sheet.
//
// Every read and write first opens the order through readRecord, so a person only sees
// the orders their role already allows. Card numbers, CVV codes and customer contact
// details are never stored: text that looks like a card number is refused.
import { rank, readRecord, eventStatement } from './data.js';
import { teamScope } from './oversight.js';
import { containsCardNumber } from './pipeline.js';

export const DESK_TEAMS=Object.freeze(['sales','support','buying','shipping']);
const TEAM_LABELS={sales:'Sales',support:'Support & payment',buying:'Buying',shipping:'Shipping'};
const opts=(...pairs)=>pairs.map(([value,label])=>({value,label}));

/** The worksheet, section by section. `required` fields count toward a section's progress. */
export const DESK_SECTIONS=Object.freeze([
 {key:'sale',team:'sales',label:'Sale',hint:'What was sold and what was promised.',fields:[
  {key:'lead_source',label:'Lead source',type:'select',required:true,options:opts(['website','Website'],['inbound_call','Inbound call'],['apl','APL'],['uaps','UAPS'],['a2z','A2Z'],['referral','Referral / repeat'],['other','Other'])},
  {key:'part',label:'Part sold',type:'text',max:200,required:true,placeholder:'e.g. 2015 Camry 2.5L engine'},
  {key:'selling_price',label:'Selling price',type:'money',required:true},
  {key:'warranty',label:'Warranty',type:'select',required:true,options:opts(['as_is','Sold as is'],['30d','30 days'],['60d','60 days'],['90d','90 days / 3 months'],['6m','6 months'],['1y','1 year'])},
  {key:'miles_promised',label:'Miles promised',type:'int',max:500000},
  {key:'delivery_type',label:'Delivery address',type:'select',required:true,options:opts(['commercial','Commercial'],['residential','Residential'])},
  {key:'unloading',label:'Unloading equipment',type:'select',options:opts(['forklift','Forklift / has equipment'],['liftgate','Needs liftgate'],['unknown','Not known'])}]},
 {key:'payment',team:'support',label:'Payment & pictures',hint:'Charge, authorization, invoice and part pictures.',fields:[
  {key:'charge_status',label:'Card charge',type:'select',required:true,options:opts(['not_charged','Not charged yet'],['payment_link','Payment link sent'],['charged','Charged'],['declined','Declined'],['cancelled','Cancelled'])},
  {key:'charged_on',label:'Charged on',type:'date'},
  {key:'cc_auth',label:'CC authorization form',type:'select',required:true,options:opts(['not_needed','Not needed'],['sent','Sent'],['received','Signed and received'])},
  {key:'invoice',label:'Invoice',type:'select',required:true,options:opts(['not_sent','Not sent'],['sent','Sent'],['confirmed','Confirmed by customer'])},
  {key:'pictures',label:'Part pictures',type:'select',required:true,options:opts(['waiting_yard','Waiting for yard'],['received','Received'],['sent','Sent to customer'],['approved','Customer approved'],['rejected','Customer rejected'])}]},
 {key:'buying',team:'buying',label:'Yard & purchase',hint:'Where the part comes from and what it cost.',fields:[
  {key:'yard_name',label:'Yard name',type:'text',max:160,required:true,placeholder:'Yard business name'},
  {key:'yard_location',label:'Yard city / state',type:'text',max:120,placeholder:'e.g. Tulsa, OK'},
  {key:'yard_price',label:'Yard part price',type:'money',required:true},
  {key:'yard_shipping',label:'Yard / freight shipping',type:'money'},
  {key:'other_costs',label:'Other costs and tax',type:'money'},
  {key:'po_status',label:'PO status',type:'select',required:true,options:opts(['not_sent','Not sent'],['sent','PO sent'],['confirmed','Yard confirmed'],['paid','Yard paid'],['cancelled','Cancelled with yard'])},
  {key:'yard_paid_on',label:'Yard charged on',type:'date'},
  {key:'yard_warranty',label:'Yard warranty',type:'text',max:80,placeholder:'e.g. 40 days'},
  {key:'yards_tried',label:'Other yards tried',type:'textarea',max:600,placeholder:'Yard names only — no phone numbers or emails'}]},
 {key:'shipping',team:'shipping',label:'Shipping',hint:'Freight booking and tracking.',fields:[
  {key:'dimensions',label:'Dimensions & weight',type:'text',max:120,placeholder:'e.g. 48×40×36 in, 450 lb'},
  {key:'carrier',label:'Carrier',type:'text',max:80,required:true,placeholder:'e.g. R&L, XPO, Estes'},
  {key:'bol_number',label:'BOL number',type:'text',max:80},
  {key:'pro_number',label:'PRO / tracking number',type:'text',max:80,required:true},
  {key:'eta',label:'Estimated delivery',type:'date',required:true},
  {key:'tracking_sent',label:'Tracking sent to customer',type:'select',required:true,options:opts(['no','Not yet'],['yes','Sent'])},
  {key:'delivery_status',label:'Delivery status',type:'select',required:true,options:opts(['not_shipped','Not shipped'],['picked_up','Picked up'],['in_transit','In transit'],['delayed','Delayed'],['delivered','Delivered'])}]}
]);
export const CASE_KINDS=Object.freeze(opts(['return','Return'],['replacement','Replacement'],['refund','Refund request'],['chargeback','Chargeback / dispute'],['damage','Damaged in transit'],['wrong_part','Wrong part'],['other','Other problem']));
export const CASE_STATUSES=Object.freeze(opts(['open','Open'],['waiting_customer','Waiting on customer'],['waiting_yard','Waiting on yard'],['resolved','Resolved'],['won','Dispute won'],['lost','Dispute lost']));
const CLOSED=new Set(['resolved','won','lost']);
const CASE_MONEY=['customer_refund','return_shipping','replacement_cost','replacement_shipping','yard_refund'];
const PART_BACK=['unknown','yes','no','received'];
const FIELD_INDEX=new Map(DESK_SECTIONS.flatMap(section=>section.fields.map(field=>[field.key,{...field,section:section.key}])));
const REQUEST_ID=/^[A-Za-z0-9-]{8,80}$/;
const STORAGE='Order desk storage is unavailable. Apply order-desk-schema.sql to the operations database.';

function issue(message,status=400,code='ORDER_DESK_INVALID_REQUEST',extra={}){const e=new Error(message);e.status=status;e.code=code;e.orderDesk=true;Object.assign(e,extra);throw e;}
function storage(){issue(STORAGE,503,'ORDER_DESK_STORAGE_UNAVAILABLE');}
async function rows(db,sql,params=[]){if(typeof db?.prepare!=='function')storage();try{return (await db.prepare(sql).bind(...params).all()).results||[];}catch{storage();}}
async function first(db,sql,params=[]){return (await rows(db,sql,params))[0]||null;}
async function soft(db,sql,params=[]){if(typeof db?.prepare!=='function')return [];try{return (await db.prepare(sql).bind(...params).all()).results||[];}catch{return [];}}
async function batch(db,statements){try{return await db.batch(statements);}catch{storage();}}
const iso=()=>new Date().toISOString();
const cleanText=value=>String(value??'').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g,'').trim();
const normName=value=>cleanText(value).toLowerCase().replace(/[^a-z0-9]+/g,' ').trim();

function actor(user){if(!user||typeof user.id!=='string'||!user.id)issue('Sign in to use the order desk.',401,'ORDER_DESK_UNAUTHORIZED');if(rank(user)<1)issue('Your account cannot use the order desk.',403,'ORDER_DESK_FORBIDDEN');}
function requestId(value){if(typeof value!=='string'||!REQUEST_ID.test(value))issue('A valid request reference is required.');return value;}
function orderKey(value){if(typeof value!=='string'||!value||value.length>200||/[\u0000-\u001f]/.test(value))issue('Choose a valid order.');return value;}
async function scopeFor(env,user){return teamScope(user,await soft(env.OPS,'SELECT user_id,team,is_manager FROM ops_team_members WHERE user_id=?',[user.id]));}
/** A section is editable by its team's members and managers, and by every manager and admin. */
function canEditSection(scope,user,team){return scope.admin||rank(user)>=3||scope.teams.includes(team)||scope.managed.includes(team);}
function canManageYards(scope,user){return scope.admin||rank(user)>=3||scope.teams.includes('buying');}
function myTeams(scope,user){const teams=DESK_TEAMS.filter(team=>scope.teams.includes(team));if(!teams.length)teams.push(user.role==='sales'?'sales':'support');return teams;}

function parseFields(json){try{const value=JSON.parse(json||'{}');return value&&typeof value==='object'&&!Array.isArray(value)?value:{};}catch{return {};}}
function money(value,label){
 if(value===''||value===null||value===undefined)return null;
 const number=typeof value==='number'?value:Number(String(value).replace(/[$,\s]/g,''));
 if(!Number.isFinite(number)||number<0||number>1000000)issue(`${label} must be an amount between $0 and $1,000,000.`);
 return Math.round(number*100);
}
function normalizeValue(field,value){
 if(value===null||value===undefined||value==='')return null;
 if(field.type==='money')return money(value,field.label);
 if(field.type==='int'){const number=Number(value);if(!Number.isInteger(number)||number<0||number>(field.max||1e9))issue(`${field.label} must be a whole number.`);return number;}
 if(field.type==='date'){if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value)||Number.isNaN(Date.parse(value+'T00:00:00Z')))issue(`${field.label} must be a date.`);return value;}
 if(field.type==='select'){if(!field.options.some(option=>option.value===value))issue(`Choose a valid ${field.label.toLowerCase()}.`);return value;}
 if(typeof value!=='string')issue(`${field.label} must be text.`);
 const text=cleanText(value);if(text.length>(field.max||200))issue(`${field.label} is too long (${field.max||200} characters at most).`);
 return text||null;
}
/** Money in cents → dollars for the browser; null stays null. */
function viewFields(fields){const out={};for(const [key,value] of Object.entries(fields)){const field=FIELD_INDEX.get(key);if(!field)continue;out[key]=field.type==='money'&&value!==null?value/100:value;}return out;}
function sectionProgress(fields){
 return Object.fromEntries(DESK_SECTIONS.map(section=>{const required=section.fields.filter(field=>field.required);const done=required.filter(field=>fields[field.key]!==null&&fields[field.key]!==undefined&&fields[field.key]!=='').length;return [section.key,{done,total:required.length,complete:done===required.length}];}));
}
function profitFor(fields,cases){
 const c=key=>Number.isFinite(fields[key])?fields[key]:0;
 const sale=Number.isFinite(fields.selling_price)?fields.selling_price:null;
 const cost=c('yard_price')+c('yard_shipping')+c('other_costs');
 const after=(cases||[]).reduce((sum,row)=>sum-Number(row.customer_refund_cents||0)-Number(row.return_shipping_cents||0)-Number(row.replacement_cost_cents||0)-Number(row.replacement_shipping_cents||0)+Number(row.yard_refund_cents||0),0);
 const gross=sale===null?null:sale-cost;
 return {sale:sale===null?null:sale/100,cost:cost/100,gross:gross===null?null:gross/100,afterSale:after/100,final:gross===null?null:(gross+after)/100,margin:sale&&gross!==null?Math.round(gross/sale*1000)/10:null};
}
function caseView(row){return {id:row.id,kind:row.kind,status:row.status,open:!CLOSED.has(row.status),issue:row.issue,resolution:row.resolution,partBack:row.part_back,customerRefund:row.customer_refund_cents/100,returnShipping:row.return_shipping_cents/100,replacementCost:row.replacement_cost_cents/100,replacementShipping:row.replacement_shipping_cents/100,yardRefund:row.yard_refund_cents/100,revision:Number(row.revision),openedName:row.opened_name,updatedName:row.updated_name,createdAt:row.created_at,updatedAt:row.updated_at,closedAt:row.closed_at||null};}
async function dncMatch(env,name){
 const wanted=normName(name);if(wanted.length<3)return null;
 const list=await soft(env.OPS,'SELECT name,reason FROM ops_dnc_yards ORDER BY name LIMIT 2000');
 return list.find(row=>{const n=normName(row.name);return n&&(n===wanted||(n.length>=6&&wanted.includes(n))||(wanted.length>=6&&n.includes(wanted)));})||null;
}
function orderSummary(record,id){
 const items=Array.isArray(record?.items)?record.items:[];
 return {id,orderNumber:String(record?.order_number||record?.manual_reference||id).slice(0,120),status:String(record?.status||'').slice(0,40),paymentStatus:String(record?.payment_status||'').slice(0,40),totalCents:Number.isFinite(Number(record?.total_cents))?Number(record.total_cents):null,createdAt:record?.created_at||null,customerFirstName:String(record?.customer_name||'').trim().split(/\s+/)[0]?.slice(0,40)||'',items};
}

export function orderDeskMeta(user){return {canRead:rank(user)>=1,teams:DESK_TEAMS.map(key=>({key,label:TEAM_LABELS[key]})),sections:DESK_SECTIONS,caseKinds:CASE_KINDS,caseStatuses:CASE_STATUSES};}

/** The desk list: the orders waiting at a team's step, or the ones assigned to me. */
export async function listOrderDesk(env,user,params){
 actor(user);const scope=await scopeFor(env,user);
 const teams=myTeams(scope,user),view=params.get('view')||'mine';
 const team=DESK_TEAMS.includes(params.get('team'))?params.get('team'):teams[0];
 const query=cleanText(params.get('q')).toLowerCase().slice(0,80);
 await rows(env.OPS,'SELECT 1 FROM ops_order_worksheets LIMIT 1');
 let ids=[];
 if(view==='cases'){
  ids=(await rows(env.OPS,"SELECT DISTINCT order_id AS id FROM ops_order_cases WHERE status NOT IN ('resolved','won','lost') ORDER BY updated_at DESC LIMIT 60")).map(row=>row.id);
 }else if(view==='mine'){
  ids=(await soft(env.OPS,"SELECT record_id AS id FROM ops_handoff_steps WHERE module='orders' AND assigned_to=? AND status='assigned' ORDER BY updated_at DESC LIMIT 60",[user.id])).map(row=>row.id);
 }else{
  ids=(await soft(env.OPS,"SELECT record_id AS id FROM ops_record_stages WHERE module='orders' AND team=? AND stage<>'delivered' ORDER BY updated_at DESC LIMIT 60",[team])).map(row=>row.id);
 }
 ids=[...new Set(ids)].slice(0,40);
 const [sheets,cases,stages,steps]=ids.length?await Promise.all([
  soft(env.OPS,'SELECT order_id,fields_json,updated_at,updated_name FROM ops_order_worksheets WHERE order_id IN (SELECT value FROM json_each(?))',[JSON.stringify(ids)]),
  soft(env.OPS,'SELECT * FROM ops_order_cases WHERE order_id IN (SELECT value FROM json_each(?))',[JSON.stringify(ids)]),
  soft(env.OPS,"SELECT record_id,stage,team,updated_at FROM ops_record_stages WHERE module='orders' AND record_id IN (SELECT value FROM json_each(?))",[JSON.stringify(ids)]),
  soft(env.OPS,"SELECT record_id,team,status,assigned_name FROM ops_handoff_steps WHERE module='orders' AND status='assigned' AND record_id IN (SELECT value FROM json_each(?))",[JSON.stringify(ids)])
 ]):[[],[],[],[]];
 const sheetBy=new Map(sheets.map(row=>[row.order_id,row])),stageBy=new Map(stages.map(row=>[row.record_id,row])),stepBy=new Map(steps.map(row=>[row.record_id,row]));
 const records=await Promise.all(ids.map(id=>readRecord(env,user,'orders',id).catch(()=>null)));
 const items=[];
 ids.forEach((id,index)=>{
  const record=records[index];if(!record)return;
  const sheet=sheetBy.get(id),fields=parseFields(sheet?.fields_json),orderCases=cases.filter(row=>row.order_id===id);
  const summary=orderSummary(record,id);
  const haystack=[summary.orderNumber,fields.part,fields.yard_name,fields.carrier,fields.pro_number].filter(Boolean).join(' ').toLowerCase();
  if(query&&!haystack.includes(query))return;
  items.push({...summary,part:fields.part||summary.items[0]||'',yardName:fields.yard_name||'',stage:stageBy.get(id)?.stage||null,stageTeam:stageBy.get(id)?.team||null,assignedName:stepBy.get(id)?.assigned_name||'',progress:sectionProgress(fields),profit:profitFor(fields,orderCases),openCases:orderCases.filter(row=>!CLOSED.has(row.status)).length,updatedAt:sheet?.updated_at||stageBy.get(id)?.updated_at||summary.createdAt});
 });
 return {view,team,teams:teams.map(key=>({key,label:TEAM_LABELS[key]})),allTeams:DESK_TEAMS.map(key=>({key,label:TEAM_LABELS[key]})),items,generatedAt:iso()};
}

async function loadSheet(env,id){return first(env.OPS,'SELECT * FROM ops_order_worksheets WHERE order_id=?',[id]);}
async function loadCases(env,id){return rows(env.OPS,'SELECT * FROM ops_order_cases WHERE order_id=? ORDER BY created_at DESC LIMIT 50',[id]);}

/** One order's worksheet with what this person may edit. */
export async function getOrderDeskOrder(env,user,id){
 actor(user);id=orderKey(id);
 const record=await readRecord(env,user,'orders',id);
 const [scope,sheet,cases,stage,dncCount]=await Promise.all([scopeFor(env,user),loadSheet(env,id),loadCases(env,id),soft(env.OPS,"SELECT stage,team,revision FROM ops_record_stages WHERE module='orders' AND record_id=?",[id]),soft(env.OPS,'SELECT count(*) AS n FROM ops_dnc_yards')]);
 const fields=parseFields(sheet?.fields_json);
 const dnc=fields.yard_name?await dncMatch(env,fields.yard_name):null;
 return {
  order:orderSummary(record,id),
  stage:stage[0]?{key:stage[0].stage,team:stage[0].team,revision:Number(stage[0].revision)}:null,
  worksheet:{fields:viewFields(fields),revision:sheet?Number(sheet.revision):0,updatedAt:sheet?.updated_at||null,updatedName:sheet?.updated_name||''},
  sections:DESK_SECTIONS.map(section=>({key:section.key,team:section.team,teamLabel:TEAM_LABELS[section.team],canEdit:canEditSection(scope,user,section.team)})),
  progress:sectionProgress(fields),profit:profitFor(fields,cases),
  cases:cases.map(caseView),canEditCases:true,
  dnc:dnc?{name:dnc.name,reason:dnc.reason}:null,dncListSize:Number(dncCount[0]?.n||0),
  myTeams:myTeams(scope,user)
 };
}

/** Save one section of the worksheet. Fields of other sections are kept as they are. */
export async function saveOrderWorksheet(env,user,input){
 actor(user);
 if(!input||typeof input!=='object'||Array.isArray(input))issue('Send the worksheet changes.');
 const allowed=['orderId','section','values','revision','requestId','confirmDoNotCall'];
 if(Object.keys(input).some(key=>!allowed.includes(key)))issue('This request contains unsupported fields.');
 const id=orderKey(input.orderId),rid=requestId(input.requestId);
 const section=DESK_SECTIONS.find(item=>item.key===input.section);if(!section)issue('Choose a worksheet section.');
 if(!input.values||typeof input.values!=='object'||Array.isArray(input.values))issue('Send the section values.');
 if(!Number.isSafeInteger(input.revision)||input.revision<0)issue('Reload the order before saving.');
 await readRecord(env,user,'orders',id);
 const scope=await scopeFor(env,user);
 if(!canEditSection(scope,user,section.team))issue(`Only the ${TEAM_LABELS[section.team]} team, managers and admins can change ${section.label.toLowerCase()}.`,403,'ORDER_DESK_FORBIDDEN');
 const sheet=await loadSheet(env,id);
 if(sheet&&sheet.last_request_id===rid)return getOrderDeskOrder(env,user,id);
 const current=sheet?Number(sheet.revision):0;
 if(current!==input.revision)issue('Someone saved this order since you opened it. Reload to see their changes, then save again.',409,'ORDER_DESK_CONFLICT');
 const keys=Object.keys(input.values);
 if(keys.some(key=>FIELD_INDEX.get(key)?.section!==section.key))issue('This request contains fields from another section.');
 const fields=parseFields(sheet?.fields_json),changes=[];
 for(const key of keys){const value=normalizeValue(FIELD_INDEX.get(key),input.values[key]);if(fields[key]!==value){changes.push(FIELD_INDEX.get(key).label);}if(value===null)delete fields[key];else fields[key]=value;}
 if(containsCardNumber(Object.values(fields).filter(value=>typeof value==='string')))issue('Card numbers are never stored on the order desk. Remove the card number and save again.',400,'ORDER_DESK_CARD_DATA');
 if(section.key==='buying'&&fields.yard_name&&input.values.yard_name!==undefined){
  const blocked=await dncMatch(env,fields.yard_name);
  if(blocked&&!(input.confirmDoNotCall===true&&(scope.admin||rank(user)>=3||scope.managed.includes('buying'))))issue(`${blocked.name} is on the do-not-call yard list${blocked.reason?` (${blocked.reason})`:''}. Choose another yard${scope.managed.includes('buying')||rank(user)>=3?' or confirm to use it anyway':', or ask a buying manager'}.`,409,'ORDER_DESK_DNC_YARD',{doNotCall:{name:blocked.name,reason:blocked.reason,canOverride:scope.admin||rank(user)>=3||scope.managed.includes('buying')}});
 }
 if(!changes.length)return getOrderDeskOrder(env,user,id);
 const time=iso(),json=JSON.stringify(fields);
 if(json.length>20000)issue('This worksheet is too large to save.');
 const write=sheet
  ?env.OPS.prepare('UPDATE ops_order_worksheets SET fields_json=?,revision=revision+1,last_request_id=?,updated_by=?,updated_name=?,updated_at=? WHERE order_id=? AND revision=?').bind(json,rid,user.id,String(user.name||'').slice(0,200),time,id,current)
  :env.OPS.prepare('INSERT INTO ops_order_worksheets(order_id,fields_json,revision,last_request_id,updated_by,updated_name,created_at,updated_at) VALUES(?,?,1,?,?,?,?,?)').bind(id,json,rid,user.id,String(user.name||'').slice(0,200),time,time);
 const audit=eventStatement(env,user,'order_desk_saved','orders',id,section.key,`${section.label} updated: ${changes.slice(0,8).join(', ')}.`);
 const result=await batch(env.OPS,[write,audit.statement]);
 if(sheet&&!result?.[0]?.meta?.changes)issue('Someone saved this order since you opened it. Reload to see their changes, then save again.',409,'ORDER_DESK_CONFLICT');
 return getOrderDeskOrder(env,user,id);
}

/** Open or update an after-sale case on an order. */
export async function saveOrderCase(env,user,input){
 actor(user);
 if(!input||typeof input!=='object'||Array.isArray(input))issue('Send the case details.');
 const allowed=['orderId','caseId','revision','requestId','kind','status','issue','resolution','partBack',...CASE_MONEY.map(key=>key.replace(/_(\w)/g,(_,c)=>c.toUpperCase()))];
 if(Object.keys(input).some(key=>!allowed.includes(key)))issue('This request contains unsupported fields.');
 const id=orderKey(input.orderId),rid=requestId(input.requestId);
 await readRecord(env,user,'orders',id);
 const replay=await first(env.OPS,'SELECT id FROM ops_order_cases WHERE last_request_id=?',[rid]);
 if(replay)return getOrderDeskOrder(env,user,id);
 let row=null;
 if(input.caseId!==undefined){
  if(typeof input.caseId!=='string'||!input.caseId)issue('Choose a case.');
  row=await first(env.OPS,'SELECT * FROM ops_order_cases WHERE id=? AND order_id=?',[input.caseId,id]);if(!row)issue('That case was not found on this order.',404,'ORDER_DESK_NOT_FOUND');
  if(!Number.isSafeInteger(input.revision)||Number(row.revision)!==input.revision)issue('Someone changed this case since you opened it. Reload and try again.',409,'ORDER_DESK_CONFLICT');
 }
 const pick=(key,fallback)=>input[key]===undefined?fallback:input[key];
 const kind=pick('kind',row?.kind),status=pick('status',row?.status||'open');
 if(!CASE_KINDS.some(item=>item.value===kind))issue('Choose what kind of problem this is.');
 if(!CASE_STATUSES.some(item=>item.value===status))issue('Choose a valid case status.');
 const issueText=cleanText(pick('issue',row?.issue));if(!issueText||issueText.length>1000)issue('Describe the problem (1,000 characters at most).');
 const resolution=cleanText(pick('resolution',row?.resolution||''));if(resolution.length>1000)issue('The resolution is too long (1,000 characters at most).');
 const partBack=pick('partBack',row?.part_back||'unknown');if(!PART_BACK.includes(partBack))issue('Choose whether the part must come back.');
 if(containsCardNumber([issueText,resolution]))issue('Card numbers are never stored on the order desk. Remove the card number and save again.',400,'ORDER_DESK_CARD_DATA');
 const amounts={};for(const key of CASE_MONEY){const camel=key.replace(/_(\w)/g,(_,c)=>c.toUpperCase());const value=input[camel]===undefined?(row?Number(row[key+'_cents']):0):money(input[camel],'Amount')??0;amounts[key]=value;}
 const time=iso(),name=String(user.name||'').slice(0,200),closedAt=CLOSED.has(status)?(row?.closed_at||time):null;
 const statement=row
  ?env.OPS.prepare('UPDATE ops_order_cases SET kind=?,status=?,issue=?,resolution=?,part_back=?,customer_refund_cents=?,return_shipping_cents=?,replacement_cost_cents=?,replacement_shipping_cents=?,yard_refund_cents=?,revision=revision+1,last_request_id=?,updated_by=?,updated_name=?,updated_at=?,closed_at=? WHERE id=? AND revision=?').bind(kind,status,issueText,resolution,partBack,amounts.customer_refund,amounts.return_shipping,amounts.replacement_cost,amounts.replacement_shipping,amounts.yard_refund,rid,user.id,name,time,closedAt,row.id,Number(row.revision))
  :env.OPS.prepare('INSERT INTO ops_order_cases(id,order_id,kind,status,issue,resolution,part_back,customer_refund_cents,return_shipping_cents,replacement_cost_cents,replacement_shipping_cents,yard_refund_cents,revision,last_request_id,opened_by,opened_name,updated_by,updated_name,created_at,updated_at,closed_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,1,?,?,?,?,?,?,?,?)').bind(crypto.randomUUID(),id,kind,status,issueText,resolution,partBack,amounts.customer_refund,amounts.return_shipping,amounts.replacement_cost,amounts.replacement_shipping,amounts.yard_refund,rid,user.id,name,user.id,name,time,time,closedAt);
 const label=CASE_KINDS.find(item=>item.value===kind).label,statusLabel=CASE_STATUSES.find(item=>item.value===status).label;
 const audit=eventStatement(env,user,row?'order_case_updated':'order_case_opened','orders',id,status,`${label} case ${row?'updated':'opened'}: ${statusLabel}.`);
 const result=await batch(env.OPS,[statement,audit.statement]);
 if(row&&!result?.[0]?.meta?.changes)issue('Someone changed this case since you opened it. Reload and try again.',409,'ORDER_DESK_CONFLICT');
 return getOrderDeskOrder(env,user,id);
}

/** The do-not-call yard list: everyone can read it; buying members, managers and admins change it. */
export async function listDncYards(env,user){
 actor(user);const scope=await scopeFor(env,user);
 const list=await rows(env.OPS,'SELECT id,name,reason,created_name,created_at FROM ops_dnc_yards ORDER BY name LIMIT 2000');
 return {canManage:canManageYards(scope,user),yards:list.map(row=>({id:row.id,name:row.name,reason:row.reason,addedBy:row.created_name,addedAt:row.created_at}))};
}
export async function saveDncYard(env,user,input){
 actor(user);const scope=await scopeFor(env,user);
 if(!canManageYards(scope,user))issue('Only the buying team, managers and admins can change the do-not-call yard list.',403,'ORDER_DESK_FORBIDDEN');
 if(!input||typeof input!=='object'||!['add','remove'].includes(input.action))issue('Choose add or remove.');
 if(Object.keys(input).some(key=>!['action','name','reason','id'].includes(key)))issue('This request contains unsupported fields.');
 if(input.action==='remove'){
  if(rank(user)<3&&!scope.managed.includes('buying')&&!scope.admin)issue('Only buying managers and admins can take a yard off the list.',403,'ORDER_DESK_FORBIDDEN');
  if(typeof input.id!=='string'||!input.id)issue('Choose a yard.');
  const row=await first(env.OPS,'SELECT name FROM ops_dnc_yards WHERE id=?',[input.id]);if(!row)issue('That yard is not on the list.',404,'ORDER_DESK_NOT_FOUND');
  await batch(env.OPS,[env.OPS.prepare('DELETE FROM ops_dnc_yards WHERE id=?').bind(input.id),eventStatement(env,user,'dnc_yard_removed','orders','',row.name.slice(0,80),`Yard removed from the do-not-call list: ${row.name}.`).statement]);
  return listDncYards(env,user);
 }
 const name=cleanText(input.name),reason=cleanText(input.reason||'');
 if(name.length<2||name.length>160)issue('Enter the yard name (2–160 characters).');
 if(reason.length>500)issue('The reason is too long (500 characters at most).');
 if(/@|\d{3}[\s.-]?\d{3}[\s.-]?\d{4}/.test(name+' '+reason))issue('Keep emails and phone numbers out of the do-not-call list: the yard name and the reason are enough.');
 if(await first(env.OPS,'SELECT id FROM ops_dnc_yards WHERE name=?',[name]))issue('That yard is already on the list.',409,'ORDER_DESK_DUPLICATE');
 await batch(env.OPS,[env.OPS.prepare('INSERT INTO ops_dnc_yards(id,name,reason,created_by,created_name,created_at) VALUES(?,?,?,?,?,?)').bind(crypto.randomUUID(),name,reason,user.id,String(user.name||'').slice(0,200),iso()),eventStatement(env,user,'dnc_yard_added','orders','',name.slice(0,80),`Yard added to the do-not-call list: ${name}.`).statement]);
 return listDncYards(env,user);
}
