/** Quotes & invoices for sales agents and finance: branded documents with the AUAPW logo, customer pages with
 * every payment option, customer approval and an ID check before any phone card charge, and Authorize.Net card
 * payments confirmed with the gateway.
 *
 * Who can do what:
 * - Every signed-in team member creates quotes, turns them into invoices and sends them. Agents see their own;
 *   finance team members, managers and administrators see all.
 * - Only finance team members, managers and administrators record ID checks and start a phone card charge, and
 *   only after the customer approved the exact amount on their invoice page and the ID check passed.
 * - Customer-facing bank, Zelle, wire, pay-later and EMI details change only after a second manager or
 *   administrator approves the change.
 *
 * Never stored or accepted: card numbers, card security codes, customer bank numbers, ID numbers or ID images.
 * Customer links are random tokens kept only as SHA-256 hashes. OPS only.
 */
import { sendEmail, emailConfigured, validEmail } from './mailer.js';
import { financeAccess } from './finance.js';
import { rank } from './data.js';
import { recordCompliance } from './compliance.js';
import { authnetStatus, authnetConfigured, hostedPaymentToken, transactionDetails, findTransactionsForInvoice, verifyWebhookSignature, webhookTransactionId } from './payment-gateways.js';
import { BRAND, OPTION_LABELS, brandContact, documentEmailHtml, documentEmailText, invoicePage, quotePage, gatewayHandoffPage, messagePage, money } from './billing-pages.js';

export const PAYMENT_OPTIONS=Object.freeze(Object.keys(OPTION_LABELS));
export const SETTING_KEYS=Object.freeze(['card_online','zelle','bank_transfer','wire','check','pay_later','emi']);
export const ID_METHODS=Object.freeze({video_call:'Video call',in_person:'In person',verification_service:'ID verification service'});
export const ID_TYPES=Object.freeze({drivers_license:"Driver's license",state_id:'State ID',passport:'Passport',military_id:'Military ID',other_government:'Other government photo ID'});
export const QUOTE_STATUSES=Object.freeze(['draft','sent','accepted','declined','converted','void']);
export const DEFAULT_DISCOUNT_LIMIT_PERCENT=10;
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const MAX_CENTS=100000000;
const PHONE_SESSION_MS=2*3600000;

/* ---------------------------------------------------------------- helpers */
function issue(message,status=400,code='BILLING_INVALID_REQUEST'){const e=new Error(message);e.status=status;e.code=code;e.billing=true;throw e;}
function db(env){if(typeof env?.OPS?.prepare!=='function')issue('Quote and invoice storage is not connected.',503,'BILLING_STORAGE_UNAVAILABLE');return env.OPS;}
async function q(env,sql,params=[],mode='all'){
 try{const s=db(env).prepare(sql).bind(...params);if(mode==='first')return await s.first();if(mode==='run')return await s.run();return (await s.all()).results||[];}
 catch(e){if(e?.billing)throw e;issue('Quote and invoice storage could not be reached. An administrator may need to apply billing-schema.sql.',503,'BILLING_STORAGE_UNAVAILABLE');}
}
const iso=()=>new Date().toISOString();
const today=()=>iso().slice(0,10);
function fields(input,allowed){if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(k=>!allowed.includes(k)))issue('This form contains unsupported fields.');}
function text(value,max,label,{required=false}={}){
 if(value===undefined||value===null)value='';if(typeof value!=='string')issue(`Enter a valid ${label}.`);value=value.trim();
 if(required&&!value)issue(`Enter the ${label}.`);if(value.length>max||/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value))issue(`Keep the ${label} under ${max} characters.`);return value;
}
function cents(value,label,{min=0}={}){if(value===undefined||value===null||value==='')return 0;if(!Number.isSafeInteger(value)||value<min||value>MAX_CENTS)issue(`Enter a valid ${label}.`);return value;}
function reqId(value){if(typeof value!=='string'||!UUID.test(value))issue('Start a new form and try again.');return value.toLowerCase();}
function id(value,label='record'){if(typeof value!=='string'||!UUID.test(value))issue(`That ${label} was not found.`,404,'BILLING_NOT_FOUND');return value.toLowerCase();}
function dateField(value,label){const v=text(value,10,label);if(v&&!/^\d{4}-\d{2}-\d{2}$/.test(v))issue(`Enter the ${label} as YYYY-MM-DD.`);return v;}
function httpsUrl(value,label){
 const v=text(value,500,label);if(!v)return '';
 let u;try{u=new URL(v);}catch{issue(`Enter the full ${label}, starting with https://.`);}
 if(u.protocol!=='https:'||u.username||u.password)issue(`The ${label} must start with https:// and contain no sign-in details.`);return u.toString();
}
const looksLikeAccountNumber=value=>/\d[\d -]{11,}\d/.test(value)&&value.replace(/\D/g,'').length>=12;
/** Refuses card or bank numbers typed into a quote or invoice and counts it as a rule warning for the agent. */
async function noAccountNumbers(env,user,values,recordType){
 for(const [label,value] of values)if(typeof value==='string'&&looksLikeAccountNumber(value)){
  await recordCompliance(env,user,'card_number_typed',{recordType,detail:`In the ${label}`});
  issue(`Do not type card or bank account numbers into the ${label}. Customers pay on the secure payment page.`,400,'BILLING_SENSITIVE_NUMBER');
 }
}
async function sha256(value){return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value))),b=>b.toString(16).padStart(2,'0')).join('');}
function randomToken(){return Array.from(crypto.getRandomValues(new Uint8Array(32)),b=>b.toString(16).padStart(2,'0')).join('');}
function docNumber(prefix){return `${prefix}-${today().replace(/-/g,'')}-${crypto.getRandomValues(new Uint16Array(1))[0].toString(16).toUpperCase().padStart(4,'0')}`;}
async function audit(env,user,action,recordId,detail,module='billing'){
 await q(env,"INSERT INTO events(id,actor_id,actor_name,actor_role,action,module,record_id,outcome,detail,created_at) VALUES(?,?,?,?,?,?,?,'completed',?,?)",[crypto.randomUUID(),String(user.id),String(user.name||'').slice(0,200),String(user.role||''),action,module,recordId,String(detail).slice(0,500),iso()],'run').catch(()=>{});
}
const normalizeName=value=>String(value||'').toLowerCase().normalize('NFKD').replace(/[^a-z\s]/g,' ').split(/\s+/).filter(Boolean);
/** Same last name and same first initial. "John A. Smith" matches "JOHN SMITH" and "J Smith". */
export function namesMatch(a,b){const x=normalizeName(a),y=normalizeName(b);if(!x.length||!y.length)return false;return x[x.length-1]===y[y.length-1]&&x[0][0]===y[0][0];}
export function logoUrl(origin){return `${origin}/brand/logo.jpg`;}

/* ---------------------------------------------------------------- access */
export async function billingAccess(env,user){
 if(!user?.id||rank(user)<1)issue('Sign in to use quotes and invoices.',401,'BILLING_UNAUTHORIZED');
 const finance=await financeAccess(env,user).catch(()=>({canUse:false}));
 const seeAll=finance.canUse===true||rank(user)>=3;
 return {canCreate:true,seeAll,canCharge:seeAll,canCheckId:seeAll,canManageSettings:rank(user)>=3,finance:finance.canUse===true};
}
async function discountLimit(env){
 const row=await q(env,"SELECT min(threshold) AS t FROM ops_work_rules WHERE enabled=1 AND check_kind='discount_approval_percent' AND threshold IS NOT NULL",[],'first').catch(()=>null);
 const t=Number(row?.t);return Number.isFinite(t)&&t>=0&&t<=100?t:DEFAULT_DISCOUNT_LIMIT_PERCENT;
}

/* ---------------------------------------------------------------- payment settings */
const clean=(v,max)=>typeof v==='string'?v.replace(/[\u0000-\u001f\u007f]/g,' ').trim().slice(0,max):'';
export function validateSetting(key,value){
 if(!SETTING_KEYS.includes(key))issue('Choose a payment method to set up.');
 if(!value||typeof value!=='object'||Array.isArray(value))issue('Send the payment details.');
 const enabled=value.enabled===true,out={enabled},note=text(value.note,300,'note');
 const need=(v,label)=>{if(enabled&&!v)issue(`Enter the ${label}.`);return v;};
 if(key==='zelle'){out.handle=need(text(value.handle,120,'Zelle email or phone'),'Zelle email or phone');out.recipientName=need(text(value.recipientName,120,'name customers will see in Zelle'),'name customers will see in Zelle');out.note=note;}
 if(key==='bank_transfer'||key==='wire'){
  out.bankName=need(text(value.bankName,120,'bank name'),'bank name');out.accountName=need(text(value.accountName,120,'account name'),'account name');
  out.routingNumber=text(value.routingNumber,9,'routing number');if(enabled&&!/^\d{9}$/.test(out.routingNumber))issue('The routing number has 9 digits.');
  out.accountNumber=text(value.accountNumber,17,'account number');if(enabled&&!/^\d{4,17}$/.test(out.accountNumber))issue('Enter the account number using digits only.');
  if(key==='wire'){out.bankAddress=text(value.bankAddress,200,'bank address');out.swift=text(value.swift,11,'SWIFT code').toUpperCase();if(out.swift&&!/^[A-Z0-9]{8}([A-Z0-9]{3})?$/.test(out.swift))issue('A SWIFT code has 8 or 11 letters and numbers.');}
  out.note=note;
 }
 if(key==='check'){out.payTo=need(text(value.payTo,120,'name to write on the check'),'name to write on the check');out.mailingAddress=need(text(value.mailingAddress,300,'mailing address'),'mailing address');out.note=note;}
 if(key==='pay_later'||key==='emi'){
  const list=Array.isArray(value.providers)?value.providers:[];if(list.length>5)issue('Add up to 5 providers.');
  out.providers=list.map((p,i)=>({name:text(p?.name,60,`provider ${i+1} name`,{required:true}),url:httpsUrl(p?.url,`provider ${i+1} link`)||issue(`Enter the provider ${i+1} link.`)}));
  if(enabled&&!out.providers.length)issue('Add at least one provider and its application link.');out.note=note;
 }
 return out;
}
export async function paymentSettings(env){
 const list=await q(env,'SELECT key,value_json,approved_by,approved_at FROM ops_payment_settings').catch(()=>[]);
 const out={};for(const r of list){try{out[r.key]={...JSON.parse(r.value_json),approvedAt:r.approved_at};}catch{}}
 return out;
}
export async function listSettings(env,user){
 const access=await billingAccess(env,user);if(!access.seeAll)issue('Payment settings are for finance, managers and administrators.',403,'BILLING_FORBIDDEN');
 const [settings,pending]=await Promise.all([paymentSettings(env),q(env,"SELECT * FROM ops_payment_setting_changes WHERE status='pending' ORDER BY proposed_at DESC LIMIT 50")]);
 return {settings,gateway:authnetStatus(env),canManage:access.canManageSettings,pending:pending.map(p=>{let value={};try{value=JSON.parse(p.value_json);}catch{}return {id:p.id,key:p.key,label:OPTION_LABELS[p.key]||p.key,value,proposedByName:p.proposed_by_name,proposedAt:p.proposed_at,mine:p.proposed_by===user.id};})};
}
export async function proposeSetting(env,user,input){
 fields(input,['requestId','key','value']);if(rank(user)<3)issue('Only managers and administrators change payment details.',403,'BILLING_FORBIDDEN');
 const requestId=reqId(input.requestId),value=validateSetting(input.key,input.value);
 if(await q(env,'SELECT id FROM ops_payment_setting_changes WHERE request_id=?',[requestId],'first'))return {ok:true,duplicate:true};
 const changeId=crypto.randomUUID();
 await q(env,'INSERT INTO ops_payment_setting_changes(id,request_id,key,value_json,proposed_by,proposed_by_name,proposed_at) VALUES(?,?,?,?,?,?,?)',[changeId,requestId,input.key,JSON.stringify(value),user.id,String(user.name||'').slice(0,160),iso()],'run');
 await recordCompliance(env,user,'payment_details_change',{recordType:'payment_settings',recordId:changeId,detail:`${OPTION_LABELS[input.key]} change waiting for a second approval`});
 await audit(env,user,'payment_setting_proposed',changeId,OPTION_LABELS[input.key]);
 return {ok:true,id:changeId,status:'pending'};
}
export async function decideSetting(env,user,changeId,input){
 fields(input,['decision']);if(rank(user)<3)issue('Only managers and administrators approve payment details.',403,'BILLING_FORBIDDEN');
 const row=await q(env,"SELECT * FROM ops_payment_setting_changes WHERE id=?",[id(changeId,'change')],'first');if(!row)issue('That change was not found.',404,'BILLING_NOT_FOUND');
 if(row.status!=='pending')return {ok:true,status:row.status};
 if(!['approve','reject'].includes(input.decision))issue('Choose approve or reject.');
 if(input.decision==='approve'&&row.proposed_by===user.id)issue('A different manager or administrator must approve this change. This protects you if an account is misused.',403,'BILLING_SAME_PERSON');
 const now=iso(),status=input.decision==='approve'?'approved':'rejected';
 await q(env,"UPDATE ops_payment_setting_changes SET status=?,decided_by=?,decided_by_name=?,decided_at=? WHERE id=? AND status='pending'",[status,user.id,String(user.name||'').slice(0,160),now,row.id],'run');
 if(status==='approved')await q(env,'INSERT INTO ops_payment_settings(key,value_json,approved_by,approved_at) VALUES(?,?,?,?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json,approved_by=excluded.approved_by,approved_at=excluded.approved_at',[row.key,row.value_json,user.id,now],'run');
 await audit(env,user,`payment_setting_${status}`,row.id,OPTION_LABELS[row.key]);
 return {ok:true,status};
}

/* ---------------------------------------------------------------- quotes */
function quoteView(r){
 let items=[];try{items=JSON.parse(r.items_json);}catch{}
 return {id:r.id,number:r.number,customerName:r.customer_name,customerEmail:r.customer_email,customerPhone:r.customer_phone,vehicle:r.vehicle,leadRef:r.lead_ref,items,
  subtotalCents:r.subtotal_cents,discountCents:r.discount_cents,taxCents:r.tax_cents,shippingCents:r.shipping_cents,totalCents:r.total_cents,warranty:r.warranty,terms:r.terms,validUntil:r.valid_until,
  status:r.status,acceptedName:r.accepted_name,acceptedAt:r.accepted_at||null,invoiceId:r.invoice_id||null,ownerId:r.created_by,ownerName:r.created_by_name,createdByName:r.created_by_name,createdAt:r.created_at,sentAt:r.sent_at||null,updatedAt:r.updated_at,
  expired:r.status==='sent'&&!!r.valid_until&&r.valid_until<today(),hasLink:!!r.public_token_hash};
}
async function loadQuote(env,user,quoteId,access){
 const row=await q(env,'SELECT * FROM ops_quotes WHERE id=?',[id(quoteId,'quote')],'first');if(!row)issue('That quote was not found.',404,'BILLING_NOT_FOUND');
 if(!access.seeAll&&row.created_by!==user.id)issue('That quote was not found.',404,'BILLING_NOT_FOUND');
 return row;
}
function lineItems(list){
 if(!Array.isArray(list)||list.length<1||list.length>30)issue('Add between 1 and 30 lines.');
 return list.map((item,i)=>{fields(item,['description','quantity','unitCents']);const quantity=item.quantity;if(!Number.isSafeInteger(quantity)||quantity<1||quantity>999)issue(`Enter a quantity from 1 to 999 on line ${i+1}.`);
  return {description:text(item.description,200,`line ${i+1} part`,{required:true}),quantity,unitCents:cents(item.unitCents,`line ${i+1} price`)};});
}
export async function createQuote(env,user,input){
 const access=await billingAccess(env,user);
 fields(input,['requestId','customerName','customerEmail','customerPhone','vehicle','leadRef','items','discountCents','taxCents','shippingCents','warranty','terms','validUntil']);
 const requestId=reqId(input.requestId);
 const repeat=await q(env,'SELECT id FROM ops_quotes WHERE request_id=?',[requestId],'first');if(repeat)return {ok:true,duplicate:true,quote:quoteView(await loadQuote(env,user,repeat.id,access))};
 const v={customerName:text(input.customerName,160,'customer name',{required:true}),customerEmail:text(input.customerEmail,254,'customer email').toLowerCase(),customerPhone:text(input.customerPhone,40,'customer phone'),
  vehicle:text(input.vehicle,200,'vehicle'),leadRef:text(input.leadRef,120,'lead or order reference'),warranty:text(input.warranty,300,'warranty',{required:true}),terms:text(input.terms,2000,'terms'),validUntil:dateField(input.validUntil,'valid-until date')};
 const items=lineItems(input.items);
 await noAccountNumbers(env,user,[['customer name',v.customerName],['vehicle',v.vehicle],['warranty',v.warranty],['terms',v.terms],...items.map((x,i)=>[`line ${i+1}`,x.description])],'quote');
 if(v.customerEmail&&!validEmail(v.customerEmail))issue('Enter a valid customer email.');
 if(v.customerPhone&&!/^[+()\d .-]{7,40}$/.test(v.customerPhone))issue('Enter a valid customer phone number.');
 const subtotal=items.reduce((s,x)=>s+x.quantity*x.unitCents,0),discount=cents(input.discountCents,'discount'),tax=cents(input.taxCents,'tax'),shipping=cents(input.shippingCents,'shipping');
 if(discount>subtotal)issue('The discount cannot be more than the parts subtotal.');
 const limit=await discountLimit(env);
 if(subtotal>0&&discount*100>subtotal*limit&&rank(user)<3){
  await recordCompliance(env,user,'discount_over_limit',{recordType:'quote',detail:`${money(discount)} off ${money(subtotal)} (limit ${limit}%)`});
  issue(`Discounts over ${limit}% need a manager. Ask your manager to create this quote.`,403,'BILLING_DISCOUNT_LIMIT');
 }
 const total=subtotal-discount+tax+shipping;if(total<=0)issue('The quote total must be more than $0.00.');if(total>MAX_CENTS)issue('The quote total is too large.');
 const quoteId=crypto.randomUUID(),now=iso(),number=docNumber('Q');
 await q(env,`INSERT INTO ops_quotes(id,request_id,number,customer_name,customer_email,customer_phone,vehicle,lead_ref,items_json,subtotal_cents,discount_cents,tax_cents,shipping_cents,total_cents,warranty,terms,valid_until,status,created_by,created_by_name,created_at,updated_at)
  VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'draft',?,?,?,?)`,[quoteId,requestId,number,v.customerName,v.customerEmail,v.customerPhone,v.vehicle,v.leadRef,JSON.stringify(items),subtotal,discount,tax,shipping,total,v.warranty,v.terms,v.validUntil,user.id,String(user.name||'').slice(0,160),now,now],'run');
 await audit(env,user,'quote_created',quoteId,`${number} ${money(total)}`);
 return {ok:true,quote:quoteView(await loadQuote(env,user,quoteId,access))};
}
export async function listQuotes(env,user,params){
 const access=await billingAccess(env,user),status=params.get('status')||'',search=(params.get('q')||'').trim().slice(0,80),mine=params.get('scope')==='mine'||!access.seeAll;
 if(status&&!QUOTE_STATUSES.includes(status))issue('Choose a valid quote status.');
 const where=[],values=[];if(mine){where.push('created_by=?');values.push(user.id);}if(status){where.push('status=?');values.push(status);}
 if(search){const like=`%${search.replace(/[%_\\]/g,'\\$&')}%`;where.push("(number LIKE ? ESCAPE '\\' OR customer_name LIKE ? ESCAPE '\\' OR customer_email LIKE ? ESCAPE '\\' OR lead_ref LIKE ? ESCAPE '\\')");values.push(like,like,like,like);}
 const list=await q(env,`SELECT * FROM ops_quotes ${where.length?'WHERE '+where.join(' AND '):''} ORDER BY created_at DESC LIMIT 200`,values);
 return {rows:list.map(quoteView),access};
}
export async function getQuote(env,user,quoteId){const access=await billingAccess(env,user);return {quote:quoteView(await loadQuote(env,user,quoteId,access)),access};}

async function logEmail(env,user,{requestId,to,subject,text:bodyText,relatedType,relatedId,result}){
 await q(env,'INSERT INTO ops_email_messages(id,request_id,to_email,subject,body,related_type,related_id,status,provider_id,sent_by,sent_by_name,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)',
  [crypto.randomUUID(),requestId,to,subject,bodyText.slice(0,10000),relatedType,relatedId,result.status,result.id||'',user.id,String(user.name||'').slice(0,200),iso()],'run');
}
export async function sendQuote(env,user,quoteId,input,{origin}){
 const access=await billingAccess(env,user);fields(input,['requestId','manual']);const requestId=reqId(input.requestId);
 const row=await loadQuote(env,user,quoteId,access),quote=quoteView(row);
 if(!['draft','sent'].includes(quote.status))issue('Only draft or sent quotes can be sent.',409,'BILLING_INVALID_STATE');
 if(!quote.customerEmail)issue('Add the customer email before sending this quote.',409,'BILLING_NO_EMAIL');
 const prior=await q(env,'SELECT status FROM ops_email_messages WHERE request_id=?',[requestId],'first');if(prior)return {ok:true,duplicate:true,quote};
 const token=randomToken(),link=`${origin}/q/${token}`,intro=`Hello ${quote.customerName}, here is your quote from ${BRAND.name}.`,subject=`Your quote ${quote.number} from ${BRAND.name}`;
 const contact=brandContact(env),body=documentEmailText('quote',quote,{link,intro});
 const result=input.manual===true?{status:'sent',manual:true}:await sendEmail(env,{to:quote.customerEmail,subject,text:body,html:documentEmailHtml('quote',quote,{logoUrl:logoUrl(origin),link,contact,intro}),replyTo:validEmail(user.email)?user.email:''});
 await logEmail(env,user,{requestId,to:quote.customerEmail,subject,text:body,relatedType:'quote',relatedId:quote.id,result});
 if(result.status==='sent'||result.status==='not_configured'){
  const now=iso();await q(env,"UPDATE ops_quotes SET public_token_hash=?,status=CASE WHEN status='draft' THEN 'sent' ELSE status END,sent_at=COALESCE(sent_at,?),updated_at=? WHERE id=?",[await sha256(token),now,now,quote.id],'run');
  await audit(env,user,'quote_sent',quote.id,quote.number);
 }
 return {ok:true,quote:quoteView(await loadQuote(env,user,quote.id,access)),email:{status:result.status,manual:result.manual===true,mailto:result.mailto||''},link:result.status==='sent'&&!result.manual?'':link};
}
export async function voidQuote(env,user,quoteId){
 const access=await billingAccess(env,user),row=await loadQuote(env,user,quoteId,access);
 if(['converted','void'].includes(row.status))issue('This quote is already closed.',409,'BILLING_INVALID_STATE');
 await q(env,"UPDATE ops_quotes SET status='void',public_token_hash=NULL,updated_at=? WHERE id=?",[iso(),row.id],'run');
 await audit(env,user,'quote_voided',row.id,row.number);
 return {ok:true,quote:quoteView(await loadQuote(env,user,row.id,access))};
}
/** Turns a quote into a finance desk invoice (discount shown as its own line) with branded billing settings. */
export async function convertQuote(env,user,quoteId,input){
 const access=await billingAccess(env,user);fields(input,['requestId','dueDate','options']);reqId(input.requestId);
 const row=await loadQuote(env,user,quoteId,access),quote=quoteView(row);
 if(quote.status==='converted'&&quote.invoiceId)return {ok:true,invoiceId:quote.invoiceId};
 if(!['draft','sent','accepted'].includes(quote.status))issue('This quote can no longer become an invoice.',409,'BILLING_INVALID_STATE');
 const dueDate=dateField(input.dueDate,'due date'),options=normalizeOptions(input.options??['card_online','card_phone','zelle']);
 const items=quote.discountCents?[...quote.items,{description:'Discount',quantity:1,unitCents:-quote.discountCents}]:quote.items;
 const invoiceId=crypto.randomUUID(),now=iso(),number=docNumber('INV'),subtotal=quote.subtotalCents-quote.discountCents;
 await db(env).batch([
  db(env).prepare("INSERT INTO ops_invoices(id,request_id,number,customer_name,customer_email,customer_phone,order_ref,items_json,subtotal_cents,tax_cents,shipping_cents,total_cents,paid_cents,status,due_date,notes,created_by,created_by_name,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,0,'draft',?,?,?,?,?,?)")
   .bind(invoiceId,crypto.randomUUID(),number,quote.customerName,quote.customerEmail,quote.customerPhone,quote.leadRef,JSON.stringify(items),subtotal,quote.taxCents,quote.shippingCents,quote.totalCents,dueDate,`From quote ${quote.number}. Warranty: ${quote.warranty}`.slice(0,2000),user.id,String(user.name||'').slice(0,200),now,now),
  db(env).prepare('INSERT INTO ops_invoice_billing(invoice_id,quote_id,owner_id,owner_name,options_json,updated_at) VALUES(?,?,?,?,?,?)').bind(invoiceId,quote.id,row.created_by,row.created_by_name,JSON.stringify(options),now),
  db(env).prepare("UPDATE ops_quotes SET status='converted',invoice_id=?,updated_at=? WHERE id=? AND status IN ('draft','sent','accepted')").bind(invoiceId,now,quote.id)]).catch(()=>issue('The invoice could not be saved. Try again.',503,'BILLING_STORAGE_UNAVAILABLE'));
 await audit(env,user,'invoice_created',invoiceId,`${number} ${money(quote.totalCents)} from ${quote.number}`,'finance');
 return {ok:true,invoiceId};
}

/* ---------------------------------------------------------------- invoices */
function normalizeOptions(list){if(!Array.isArray(list)||list.length>PAYMENT_OPTIONS.length)issue('Choose the payment options to offer.');const out=[...new Set(list)];if(out.some(o=>!PAYMENT_OPTIONS.includes(o)))issue('Choose valid payment options.');if(!out.length)issue('Offer at least one way to pay.');return out;}
function billingView(b){
 let options=[];try{options=JSON.parse(b?.options_json||'[]');}catch{}
 return {exists:!!b,quoteId:b?.quote_id||null,ownerId:b?.owner_id||'',ownerName:b?.owner_name||'',options,payLaterUrl:b?.pay_later_url||'',emiUrl:b?.emi_url||'',hasLink:!!b?.public_token_hash,
  approvalStatus:b?.approval_status||'none',approvedName:b?.approved_name||'',approvedCents:Number(b?.approved_cents||0),approvedAt:b?.approved_at||null,
  idStatus:b?.id_status||'none',idMethod:b?.id_method||'',idType:b?.id_type||'',idNameOnCard:b?.id_name_on_card||'',idCheckedByName:b?.id_checked_by_name||'',idCheckedAt:b?.id_checked_at||null,sentAt:b?.sent_at||null};
}
function invoiceDoc(r,b){
 let items=[];try{items=JSON.parse(r.items_json);}catch{}
 return {id:r.id,number:r.number,customerName:r.customer_name,customerEmail:r.customer_email,customerPhone:r.customer_phone,orderRef:r.order_ref,items,subtotalCents:r.subtotal_cents,discountCents:0,taxCents:r.tax_cents,shippingCents:r.shipping_cents,
  totalCents:r.total_cents,paidCents:r.paid_cents,balanceCents:Math.max(0,r.total_cents-r.paid_cents),status:r.status,dueDate:r.due_date,notes:r.notes,createdBy:r.created_by,createdByName:r.created_by_name,ownerName:b?.owner_name||r.created_by_name,createdAt:r.created_at,sentAt:r.sent_at||null};
}
async function loadInvoice(env,user,invoiceId,access){
 const r=await q(env,'SELECT * FROM ops_invoices WHERE id=?',[id(invoiceId,'invoice')],'first');if(!r)issue('That invoice was not found.',404,'BILLING_NOT_FOUND');
 const b=await q(env,'SELECT * FROM ops_invoice_billing WHERE invoice_id=?',[r.id],'first');
 if(!access.seeAll&&r.created_by!==user.id&&b?.owner_id!==user.id)issue('That invoice was not found.',404,'BILLING_NOT_FOUND');
 return {r,b};
}
async function ensureBilling(env,user,r){
 const now=iso();await q(env,"INSERT OR IGNORE INTO ops_invoice_billing(invoice_id,owner_id,owner_name,options_json,updated_at) VALUES(?,?,?,?,?)",[r.id,r.created_by,r.created_by_name||'',JSON.stringify(['card_online','card_phone','zelle']),now],'run');
 return q(env,'SELECT * FROM ops_invoice_billing WHERE invoice_id=?',[r.id],'first');
}
export async function listBillingInvoices(env,user,params){
 const access=await billingAccess(env,user),mine=params.get('scope')==='mine'||!access.seeAll,search=(params.get('q')||'').trim().slice(0,80);
 const where=[],values=[];if(mine){where.push('(i.created_by=? OR b.owner_id=?)');values.push(user.id,user.id);}
 if(search){const like=`%${search.replace(/[%_\\]/g,'\\$&')}%`;where.push("(i.number LIKE ? ESCAPE '\\' OR i.customer_name LIKE ? ESCAPE '\\' OR i.customer_email LIKE ? ESCAPE '\\')");values.push(like,like,like);}
 const list=await q(env,`SELECT i.*,b.owner_id,b.owner_name,b.approval_status,b.id_status FROM ops_invoices i LEFT JOIN ops_invoice_billing b ON b.invoice_id=i.id ${where.length?'WHERE '+where.join(' AND '):''} ORDER BY i.created_at DESC LIMIT 200`,values);
 return {rows:list.map(r=>({...invoiceDoc(r,r),approvalStatus:r.approval_status||'none',idStatus:r.id_status||'none'})),access};
}
export async function getBillingInvoice(env,user,invoiceId){
 const access=await billingAccess(env,user),{r,b}=await loadInvoice(env,user,invoiceId,access);
 const [txns,payments]=await Promise.all([
  q(env,'SELECT transaction_id,channel,amount_cents,status,approved,card_brand,card_last4,billing_name,name_matches_id,received_at FROM ops_gateway_transactions WHERE invoice_id=? ORDER BY received_at DESC LIMIT 20',[r.id]).catch(()=>[]),
  q(env,'SELECT method,amount_cents,reference,received_at,recorded_by_name FROM ops_invoice_payments WHERE invoice_id=? ORDER BY received_at',[r.id])]);
 const billing=billingView(b),doc=invoiceDoc(r,b);
 const readyToCharge=billing.approvalStatus==='approved'&&billing.approvedCents===doc.balanceCents&&billing.idStatus==='matched'&&doc.balanceCents>0&&!['paid','void'].includes(doc.status);
 return {invoice:doc,billing,access,gateway:authnetStatus(env),readyToCharge,
  transactions:txns.map(t=>({transactionId:t.transaction_id,channel:t.channel,amountCents:t.amount_cents,status:t.status,approved:t.approved===1,cardBrand:t.card_brand,cardLast4:t.card_last4,billingName:t.billing_name,nameMatchesId:t.name_matches_id===null?null:t.name_matches_id===1,at:t.received_at})),
  payments:payments.map(p=>({method:p.method,amountCents:p.amount_cents,reference:p.reference,receivedAt:p.received_at,recordedByName:p.recorded_by_name}))};
}
export async function saveInvoiceOptions(env,user,invoiceId,input){
 const access=await billingAccess(env,user);fields(input,['options','payLaterUrl','emiUrl']);
 const {r}=await loadInvoice(env,user,invoiceId,access);if(['paid','void'].includes(r.status))issue('Paid or void invoices cannot change.',409,'BILLING_INVALID_STATE');
 const options=normalizeOptions(input.options),payLater=httpsUrl(input.payLaterUrl,'pay-later link'),emi=httpsUrl(input.emiUrl,'EMI link');
 await ensureBilling(env,user,r);
 await q(env,'UPDATE ops_invoice_billing SET options_json=?,pay_later_url=?,emi_url=?,updated_at=? WHERE invoice_id=?',[JSON.stringify(options),payLater,emi,iso(),r.id],'run');
 return getBillingInvoice(env,user,r.id);
}
export async function sendBrandedInvoice(env,user,invoiceId,input,{origin}){
 const access=await billingAccess(env,user);fields(input,['requestId','manual']);const requestId=reqId(input.requestId);
 const {r}=await loadInvoice(env,user,invoiceId,access);
 if(['paid','void'].includes(r.status)){await recordCompliance(env,user,'invoice_resent_after_payment',{recordType:'invoice',recordId:r.id,detail:r.number});issue('Paid or void invoices cannot be sent.',409,'BILLING_INVALID_STATE');}
 if(!r.customer_email)issue('Add the customer email before sending this invoice.',409,'BILLING_NO_EMAIL');
 if(await q(env,'SELECT id FROM ops_email_messages WHERE request_id=?',[requestId],'first'))return {ok:true,duplicate:true,...await getBillingInvoice(env,user,r.id)};
 const b=await ensureBilling(env,user,r),doc=invoiceDoc(r,b),token=randomToken(),link=`${origin}/i/${token}`;
 const intro=`Hello ${doc.customerName}, here is your invoice from ${BRAND.name}. Open it to see every way you can pay.`,subject=`Invoice ${doc.number} from ${BRAND.name}`,body=documentEmailText('invoice',doc,{link,intro});
 const result=input.manual===true?{status:'sent',manual:true}:await sendEmail(env,{to:doc.customerEmail,subject,text:body,html:documentEmailHtml('invoice',doc,{logoUrl:logoUrl(origin),link,contact:brandContact(env),intro}),replyTo:validEmail(user.email)?user.email:''});
 await logEmail(env,user,{requestId,to:doc.customerEmail,subject,text:body,relatedType:'invoice',relatedId:doc.id,result});
 if(result.status==='sent'||result.status==='not_configured'){
  const now=iso();
  await q(env,'UPDATE ops_invoice_billing SET public_token_hash=?,sent_at=COALESCE(sent_at,?),updated_at=? WHERE invoice_id=?',[await sha256(token),now,now,r.id],'run');
  if(result.status==='sent')await q(env,"UPDATE ops_invoices SET status=CASE WHEN status='draft' THEN 'sent' ELSE status END,sent_at=COALESCE(sent_at,?),updated_at=? WHERE id=?",[now,now,r.id],'run');
  await audit(env,user,'invoice_sent',r.id,`${doc.number} branded`,'finance');
 }
 return {ok:true,email:{status:result.status,manual:result.manual===true,mailto:result.mailto||''},link:result.status==='sent'&&!result.manual?'':link,...await getBillingInvoice(env,user,r.id)};
}
/** A fresh customer link to copy into a text or chat. The earlier link stops working. */
export async function newInvoiceLink(env,user,invoiceId,{origin}){
 const access=await billingAccess(env,user),{r}=await loadInvoice(env,user,invoiceId,access);if(r.status==='void')issue('This invoice is void.',409,'BILLING_INVALID_STATE');
 await ensureBilling(env,user,r);const token=randomToken();
 await q(env,'UPDATE ops_invoice_billing SET public_token_hash=?,updated_at=? WHERE invoice_id=?',[await sha256(token),iso(),r.id],'run');
 await audit(env,user,'invoice_link_created',r.id,r.number,'finance');
 return {ok:true,link:`${origin}/i/${token}`};
}
export async function recordIdCheck(env,user,invoiceId,input){
 const access=await billingAccess(env,user);if(!access.canCheckId)issue('ID checks are done by finance, managers and administrators.',403,'BILLING_FORBIDDEN');
 fields(input,['result','method','idType','nameOnId']);
 const {r}=await loadInvoice(env,user,invoiceId,access);
 if(!['matched','not_matched'].includes(input.result))issue('Choose whether the ID matched the cardholder.');
 if(!Object.hasOwn(ID_METHODS,input.method))issue('Choose how you checked the ID.');if(!Object.hasOwn(ID_TYPES,input.idType))issue('Choose the kind of ID.');
 const nameOnId=text(input.nameOnId,160,'name on the ID',{required:true});if(/\d{4,}/.test(nameOnId))issue('Enter the name only. Do not type the ID number.',400,'BILLING_SENSITIVE_NUMBER');
 const b=await ensureBilling(env,user,r),now=iso();
 if(input.result==='matched'&&b.approval_status==='approved'&&b.approved_name&&!namesMatch(b.approved_name,nameOnId))issue(`The name on the ID does not match the name the customer approved with (${b.approved_name}). Mark it as not matched if they are different people.`,409,'BILLING_NAME_MISMATCH');
 await q(env,'UPDATE ops_invoice_billing SET id_status=?,id_method=?,id_type=?,id_name_on_card=?,id_checked_by=?,id_checked_by_name=?,id_checked_at=?,updated_at=? WHERE invoice_id=?',[input.result,input.method,input.idType,nameOnId,user.id,String(user.name||'').slice(0,160),now,now,r.id],'run');
 if(input.result==='not_matched')await recordCompliance(env,user,'id_not_matched',{recordType:'invoice',recordId:r.id,detail:`${r.number}: ID did not match the cardholder`});
 await audit(env,user,'invoice_id_checked',r.id,`${r.number} ${input.result} ${ID_METHODS[input.method]}`,'finance');
 return getBillingInvoice(env,user,r.id);
}
/** Starts a phone card charge on Authorize.Net's secure page. Allowed only after the customer approved the exact
 * balance and the ID check passed; any other attempt is refused and counted as a rule warning. */
export async function startPhoneCharge(env,user,invoiceId,{origin},fetcher=fetch){
 const access=await billingAccess(env,user);if(!access.canCharge)issue('Card charges are made by finance, managers and administrators.',403,'BILLING_FORBIDDEN');
 const {r,b}=await loadInvoice(env,user,invoiceId,access),doc=invoiceDoc(r,b),billing=billingView(b);
 if(['paid','void'].includes(doc.status)||doc.balanceCents<=0)issue('Nothing is owed on this invoice.',409,'BILLING_INVALID_STATE');
 const missing=[];if(billing.approvalStatus!=='approved')missing.push('the customer has not approved the charge on their invoice page');
 else if(billing.approvedCents!==doc.balanceCents)missing.push(`the customer approved ${money(billing.approvedCents)} but ${money(doc.balanceCents)} is due, so they must approve again`);
 if(billing.idStatus!=='matched')missing.push('the photo ID has not been checked against the cardholder');
 if(missing.length){await recordCompliance(env,user,'charge_before_approval',{recordType:'invoice',recordId:r.id,detail:r.number});issue(`You cannot charge this card yet: ${missing.join(' and ')}.`,409,'BILLING_NOT_APPROVED');}
 if(!authnetConfigured(env))issue('Card payments are not set up yet. An administrator must add the Authorize.Net API keys.',503,'GATEWAY_NOT_CONFIGURED');
 const back=`${origin}/#/billing?invoice=${r.id}`;
 const page=await hostedPaymentToken(env,{amountCents:doc.balanceCents,invoiceNumber:doc.number,description:`AUAPW invoice ${doc.number} (phone order)`,customerEmail:doc.customerEmail,returnUrl:back,cancelUrl:back,channel:'phone'},fetcher);
 await q(env,'INSERT INTO ops_gateway_sessions(id,invoice_id,channel,amount_cents,started_by,started_by_name,created_at) VALUES(?,?,?,?,?,?,?)',[crypto.randomUUID(),r.id,'phone',doc.balanceCents,user.id,String(user.name||'').slice(0,160),iso()],'run');
 await audit(env,user,'phone_charge_started',r.id,`${doc.number} ${money(doc.balanceCents)}`,'finance');
 return {ok:true,pageUrl:page.pageUrl,token:page.token,amountCents:doc.balanceCents};
}
/** Asks Authorize.Net for this invoice's recent transactions and records any that are new. */
export async function checkInvoicePayment(env,user,invoiceId,fetcher=fetch){
 const access=await billingAccess(env,user),{r}=await loadInvoice(env,user,invoiceId,access);
 const ids=await findTransactionsForInvoice(env,r.number,fetcher);let recorded=0;
 for(const transId of ids){const tx=await transactionDetails(env,transId,fetcher);if((await recordGatewayTransaction(env,tx)).created)recorded++;}
 return {ok:true,found:ids.length,recorded,...await getBillingInvoice(env,user,r.id)};
}

/** Saves one gateway transaction and, when approved, the invoice payment. Safe to call twice for the same transaction. */
export async function recordGatewayTransaction(env,tx){
 if(!tx?.transactionId)return {created:false};
 const r=tx.invoiceNumber?await q(env,'SELECT * FROM ops_invoices WHERE number=?',[tx.invoiceNumber],'first'):null;
 const session=r?await q(env,"SELECT * FROM ops_gateway_sessions WHERE invoice_id=? ORDER BY created_at DESC LIMIT 1",[r.id],'first'):null;
 const channel=session&&Date.now()-Date.parse(session.created_at)<PHONE_SESSION_MS?session.channel:r?'online':'unknown';
 const b=r?await q(env,'SELECT * FROM ops_invoice_billing WHERE invoice_id=?',[r.id],'first'):null;
 const nameMatches=b?.id_status==='matched'&&b.id_name_on_card&&tx.billingName?(namesMatch(b.id_name_on_card,tx.billingName)?1:0):null;
 const rowId=crypto.randomUUID(),now=iso();
 const inserted=await q(env,`INSERT OR IGNORE INTO ops_gateway_transactions(id,gateway,transaction_id,invoice_id,invoice_number,channel,amount_cents,status,approved,card_brand,card_last4,billing_name,name_matches_id,received_at) VALUES(?,'authorize_net',?,?,?,?,?,?,?,?,?,?,?,?)`,
  [rowId,tx.transactionId,r?.id||null,tx.invoiceNumber.slice(0,20),channel,tx.amountCents,tx.status,tx.approved?1:0,tx.cardBrand,tx.cardLast4,tx.billingName,nameMatches,now],'run');
 if(!Number(inserted?.meta?.changes))return {created:false};
 if(!r||!tx.approved||r.status==='void'||tx.amountCents<=0)return {created:true,payment:false};
 const paymentId=crypto.randomUUID(),method=channel==='phone'?'card_terminal':'payment_link';
 await db(env).batch([
  db(env).prepare("INSERT INTO ops_invoice_payments(id,request_id,invoice_id,method,amount_cents,reference,received_at,note,recorded_by,recorded_by_name,created_at) VALUES(?,?,?,?,?,?,?,?,'gateway','Authorize.Net',?)")
   .bind(paymentId,crypto.randomUUID(),r.id,method,tx.amountCents,tx.transactionId,now.slice(0,10),`${tx.cardBrand} ending ${tx.cardLast4}`.trim().slice(0,500),now),
  db(env).prepare("UPDATE ops_invoices SET paid_cents=paid_cents+?,status=CASE WHEN paid_cents+?>=total_cents THEN 'paid' ELSE 'partial' END,updated_at=? WHERE id=?").bind(tx.amountCents,tx.amountCents,now,r.id),
  db(env).prepare('UPDATE ops_gateway_transactions SET payment_id=? WHERE id=?').bind(paymentId,rowId)]);
 if(nameMatches===0){
  const actor=session?{id:session.started_by,name:session.started_by_name,role:''}:{id:'gateway',name:'Card gateway',role:''};
  await recordCompliance(env,actor,'card_name_mismatch',{recordType:'invoice',recordId:r.id,detail:`${r.number}: card name "${tx.billingName}" vs ID "${b.id_name_on_card}"`});
 }
 return {created:true,payment:true,paymentId};
}

/* ---------------------------------------------------------------- customer pages (no sign-in) */
async function byToken(env,table,token){
 if(typeof token!=='string'||!/^[a-f0-9]{64}$/.test(token))return null;
 return q(env,`SELECT * FROM ${table} WHERE public_token_hash=?`,[await sha256(token)],'first');
}
function htmlResponse(html,nonce,security,{status=200,formAction="'self'"}={}){
 const h=new Headers(security);h.set('content-type','text/html; charset=utf-8');h.set('cache-control','no-store');h.set('referrer-policy','no-referrer');
 h.set('content-security-policy',`default-src 'none'; style-src 'nonce-${nonce}'; img-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action ${formAction}`);
 return new Response(html,{status,headers:h});
}
async function formBody(request){
 if(Number(request.headers.get('content-length'))>4096)return null;
 const type=(request.headers.get('content-type')||'').toLowerCase();if(!type.startsWith('application/x-www-form-urlencoded'))return null;
 const raw=await request.text();if(raw.length>4096)return null;return new URLSearchParams(raw);
}
function sameOrigin(request,url){return request.headers.get('origin')===url.origin;}
const nonceValue=()=>Array.from(crypto.getRandomValues(new Uint8Array(16)),b=>b.toString(16).padStart(2,'0')).join('');

/** Handles /q/<token>, /i/<token>, /i/<token>/approve, /i/<token>/card and /brand/logo.jpg. Returns null for other paths. */
export async function handleBillingPublic(request,env,url,{security,logo}){
 const path=url.pathname,nonce=nonceValue(),contact=brandContact(env),logoLink=logoUrl(url.origin);
 if(path==='/brand/logo.jpg'&&['GET','HEAD'].includes(request.method)){
  const m=/^data:image\/(jpeg|png);base64,([A-Za-z0-9+/=]+)$/.exec(logo||'');if(!m)return new Response('Not found',{status:404});
  const bytes=Uint8Array.from(atob(m[2]),c=>c.charCodeAt(0)),h=new Headers({'content-type':`image/${m[1]}`,'cache-control':'public, max-age=86400','x-content-type-options':'nosniff'});
  return new Response(request.method==='HEAD'?null:bytes,{headers:h});
 }
 const quoteMatch=/^\/q\/([a-f0-9]{64})$/.exec(path),invoiceMatch=/^\/i\/([a-f0-9]{64})(?:\/(approve|card))?$/.exec(path);
 if(!quoteMatch&&!invoiceMatch)return null;
 const notFound=()=>htmlResponse(messagePage({title:'Link not found',text:'This link is not valid any more. Please contact us for a new one.',nonce}),nonce,security,{status:404});
 try{
  if(quoteMatch){
   const token=quoteMatch[1],row=await byToken(env,'ops_quotes',token);if(!row)return notFound();
   let notice=null;
   if(request.method==='POST'){
    if(!sameOrigin(request,url))return htmlResponse(messagePage({title:'Please try again',text:'Open the quote from the link in your email and try again.',nonce}),nonce,security,{status:403});
    const form=await formBody(request),action=form?.get('action');
    if(row.status==='sent'&&(!row.valid_until||row.valid_until>=today())){
     if(action==='decline'){await q(env,"UPDATE ops_quotes SET status='declined',updated_at=? WHERE id=? AND status='sent'",[iso(),row.id],'run');notice={kind:'warn',text:'You declined this quote. Contact us if you change your mind.'};}
     else{const name=clean(form?.get('name'),160);if(!name||form?.get('agree')!=='yes')notice={kind:'bad',text:'Type your full name and tick the box to accept.'};
      else{await q(env,"UPDATE ops_quotes SET status='accepted',accepted_name=?,accepted_at=?,updated_at=? WHERE id=? AND status='sent'",[name,iso(),iso(),row.id],'run');notice={kind:'ok',text:'Thank you. Your quote is accepted.'};}}
    }
   }else if(!['GET','HEAD'].includes(request.method))return notFound();
   const fresh=await q(env,'SELECT * FROM ops_quotes WHERE id=?',[row.id],'first');
   return htmlResponse(quotePage({doc:quoteView(fresh),token,nonce,logoUrl:logoLink,contact,notice}),nonce,security);
  }
  const token=invoiceMatch[1],action=invoiceMatch[2]||'',b=await byToken(env,'ops_invoice_billing',token);if(!b)return notFound();
  const r=await q(env,'SELECT * FROM ops_invoices WHERE id=?',[b.invoice_id],'first');if(!r)return notFound();
  let notice=null,doc=invoiceDoc(r,b);
  if(request.method==='POST'){
   if(!sameOrigin(request,url))return htmlResponse(messagePage({title:'Please try again',text:'Open the invoice from the link in your email and try again.',nonce}),nonce,security,{status:403});
   if(action==='approve'){
    const form=await formBody(request),name=clean(form?.get('name'),160);
    if(['paid','void'].includes(r.status)||doc.balanceCents<=0)notice={kind:'warn',text:'Nothing is owed on this invoice.'};
    else if(!name||form?.get('agree')!=='yes')notice={kind:'bad',text:'Type your full name and tick the box to approve the charge.'};
    else{
     const from=[`ip ${clean(request.headers.get('cf-connecting-ip'),60)}`,request.cf?.country?`country ${clean(String(request.cf.country),4)}`:'',`browser ${clean(request.headers.get('user-agent'),180)}`].filter(Boolean).join('; ').slice(0,300);
     await q(env,"UPDATE ops_invoice_billing SET approval_status='approved',approved_name=?,approved_cents=?,approved_at=?,approved_from=?,updated_at=? WHERE invoice_id=?",[name,doc.balanceCents,iso(),from,iso(),r.id],'run');
     await q(env,"INSERT INTO events(id,actor_id,actor_name,actor_role,action,module,record_id,outcome,detail,created_at) VALUES(?,'customer',?,'customer','invoice_charge_approved','finance',?,'completed',?,?)",[crypto.randomUUID(),name,r.id,`${r.number} ${money(doc.balanceCents)}`,iso()],'run').catch(()=>{});
     notice={kind:'ok',text:'Thank you. Your approval is saved. Our finance team will call you to check your ID and take the card on the secure page.'};
    }
   }else if(action==='card'){
    let options=[];try{options=JSON.parse(b.options_json);}catch{}
    if(!options.includes('card_online')||!authnetConfigured(env))notice={kind:'warn',text:'Card payment online is not available for this invoice. Please choose another way to pay or call us.'};
    else if(['paid','void'].includes(r.status)||doc.balanceCents<=0)notice={kind:'warn',text:'Nothing is owed on this invoice.'};
    else{
     const back=`${url.origin}/i/${token}`;
     const page=await hostedPaymentToken(env,{amountCents:doc.balanceCents,invoiceNumber:r.number,description:`AUAPW invoice ${r.number}`,customerEmail:r.customer_email,returnUrl:back,cancelUrl:back,channel:'online'});
     await q(env,'INSERT INTO ops_gateway_sessions(id,invoice_id,channel,amount_cents,created_at) VALUES(?,?,?,?,?)',[crypto.randomUUID(),r.id,'online',doc.balanceCents,iso()],'run');
     return htmlResponse(gatewayHandoffPage({pageUrl:page.pageUrl,token:page.token,nonce,amountCents:doc.balanceCents,number:r.number}),nonce,security,{formAction:new URL(page.pageUrl).origin});
    }
   }
  }else if(!['GET','HEAD'].includes(request.method)||action)return notFound();
  const fb=await q(env,'SELECT * FROM ops_invoice_billing WHERE invoice_id=?',[r.id],'first'),fr=await q(env,'SELECT * FROM ops_invoices WHERE id=?',[r.id],'first');
  doc=invoiceDoc(fr,fb);
  return htmlResponse(invoicePage({doc,billing:billingView(fb),settings:await paymentSettings(env),token,nonce,logoUrl:logoLink,contact,notice,gatewayReady:authnetConfigured(env)}),nonce,security);
 }catch(e){
  console.error(JSON.stringify({event:'billing_public_failed',code:String(e?.code||'').slice(0,40)}));
  return htmlResponse(messagePage({title:'Something went wrong',text:e?.code==='GATEWAY_NOT_CONFIGURED'?'Card payment online is not available right now. Please choose another way to pay or call us.':'Please try again in a minute, or call us.',nonce}),nonce,security,{status:503});
 }
}

/** POST /webhooks/authorize-net: a signed Authorize.Net payment notification. */
export async function handleGatewayWebhook(request,env){
 const raw=await request.text();
 if(raw.length>20000)return new Response('Too large',{status:413});
 if(!await verifyWebhookSignature(env,raw,request.headers.get('x-anet-signature')))return new Response('Forbidden',{status:403});
 let payload;try{payload=JSON.parse(raw);}catch{return new Response('Bad request',{status:400});}
 const transId=webhookTransactionId(payload);if(!transId)return new Response('Ignored',{status:200});
 try{await recordGatewayTransaction(env,await transactionDetails(env,transId));}
 catch{console.error(JSON.stringify({event:'authnet_webhook_failed'}));return new Response('Retry',{status:503});}
 return new Response('OK',{status:200});
}

export function billingMeta(env){
 return {options:PAYMENT_OPTIONS.map(value=>({value,label:OPTION_LABELS[value]})),idMethods:Object.entries(ID_METHODS).map(([value,label])=>({value,label})),idTypes:Object.entries(ID_TYPES).map(([value,label])=>({value,label})),
  settingKeys:SETTING_KEYS.map(value=>({value,label:OPTION_LABELS[value]})),gateway:authnetStatus(env),email:{configured:emailConfigured(env)},brand:{...BRAND,...brandContact(env)}};
}
