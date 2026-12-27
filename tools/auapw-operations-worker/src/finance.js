// Finance desk: invoices first (create, send by email), then payments recorded by method.
// Money is tracked in whole cents. No card or bank account numbers are accepted or stored: a payment
// reference is the processor transaction ID, check number or confirmation code. No payment provider is
// called from here; online collection (payment links, QuickBooks, PayPal) needs separate approval.
import { sendEmail, emailConfigured, validEmail } from './mailer.js';

export const PAYMENT_METHODS=Object.freeze([
 ['card_terminal','Card (terminal or phone)'],['payment_link','Card payment link'],['paypal','PayPal'],['zelle','Zelle'],['venmo','Venmo'],['cash_app','Cash App'],
 ['apple_pay','Apple Pay'],['google_pay','Google Pay'],['ach','ACH bank transfer'],['wire','Wire transfer'],['check','Business or personal check'],['cashiers_check',"Cashier's check"],
 ['money_order','Money order'],['cash','Cash'],['financing','Financing (Affirm, Klarna, Afterpay)'],['store_credit','Store credit'],['other','Other'],
].map(([value,label])=>Object.freeze({value,label})));
const METHOD=new Map(PAYMENT_METHODS.map(m=>[m.value,m.label]));
export const INVOICE_STATUSES=Object.freeze(['draft','sent','partial','paid','void']);
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const MAX_CENTS=100000000;

function issue(message,status=400,code='FINANCE_INVALID_REQUEST'){const error=new Error(message);error.status=status;error.code=code;error.finance=true;throw error;}
function db(env){if(typeof env?.OPS?.prepare!=='function')issue('Finance storage is not connected.',503,'FINANCE_STORAGE_UNAVAILABLE');return env.OPS;}
async function q(env,sql,params=[],mode='all'){try{const s=db(env).prepare(sql).bind(...params);if(mode==='first')return await s.first();if(mode==='run')return await s.run();return (await s.all()).results||[];}catch(error){if(error?.finance)throw error;issue('Finance storage could not be reached. Try again.',503,'FINANCE_STORAGE_UNAVAILABLE');}}
const text=(value,max,label,{required=false}={})=>{if(value===undefined||value===null)value='';if(typeof value!=='string')issue(`Enter a valid ${label}.`);value=value.trim();if(required&&!value)issue(`Enter the ${label}.`);if(value.length>max||/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value))issue(`Keep the ${label} under ${max} characters.`);return value;};
const cents=(value,label,{min=0}={})=>{if(value===undefined||value===null||value==='')return 0;if(!Number.isSafeInteger(value)||value<min||value>MAX_CENTS)issue(`Enter a valid ${label}.`);return value;};
const reqId=value=>{if(typeof value!=='string'||!UUID.test(value))issue('Start a new form and try again.');return value.toLowerCase();};
const noAccountNumbers=(value,label)=>{if(/\d[\d -]{11,}\d/.test(value)&&value.replace(/\D/g,'').length>=12)issue(`Do not enter card or bank account numbers in the ${label}. Use the transaction ID, check number or confirmation code.`,400,'FINANCE_SENSITIVE_NUMBER');return value;};
export const money=c=>'$'+(Number(c||0)/100).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2});

export async function financeAccess(env,user){
 if(!user?.id)issue('Sign in to use the finance desk.',401,'FINANCE_UNAUTHORIZED');
 if(['admin','manager'].includes(user.role))return {canUse:true,canManage:true};
 const member=await q(env,'SELECT user_id FROM ops_finance_members WHERE user_id=?',[user.id],'first').catch(()=>null);
 return {canUse:!!member,canManage:!!member};
}
async function requireFinance(env,user){const access=await financeAccess(env,user);if(!access.canUse)issue('The finance desk is for the finance team and managers.',403,'FINANCE_FORBIDDEN');return access;}

function invoiceView(row,payments=[]){
 let items=[];try{items=JSON.parse(row.items_json);}catch{}
 return {id:row.id,number:row.number,customerName:row.customer_name,customerEmail:row.customer_email,customerPhone:row.customer_phone,orderRef:row.order_ref,items,
  subtotalCents:row.subtotal_cents,taxCents:row.tax_cents,shippingCents:row.shipping_cents,totalCents:row.total_cents,paidCents:row.paid_cents,balanceCents:Math.max(0,row.total_cents-row.paid_cents),
  status:row.status,dueDate:row.due_date,notes:row.notes,createdByName:row.created_by_name,createdAt:row.created_at,sentAt:row.sent_at||null,updatedAt:row.updated_at,voidReason:row.void_reason||'',
  overdue:['sent','partial'].includes(row.status)&&!!row.due_date&&row.due_date<new Date().toISOString().slice(0,10),
  payments:payments.map(p=>({id:p.id,method:p.method,methodLabel:METHOD.get(p.method)||p.method,amountCents:p.amount_cents,reference:p.reference,receivedAt:p.received_at,note:p.note,recordedByName:p.recorded_by_name,createdAt:p.created_at}))};
}
async function loadInvoice(env,id){
 if(typeof id!=='string'||!UUID.test(id))issue('Invoice not found.',404,'FINANCE_NOT_FOUND');
 const row=await q(env,'SELECT * FROM ops_invoices WHERE id=?',[id],'first');if(!row)issue('Invoice not found.',404,'FINANCE_NOT_FOUND');
 return invoiceView(row,await q(env,'SELECT * FROM ops_invoice_payments WHERE invoice_id=? ORDER BY received_at,created_at',[id]));
}

export async function financeSummary(env,user){
 const access=await requireFinance(env,user),today=new Date().toISOString().slice(0,10),month=today.slice(0,7);
 const [open,paid,overdue,draft]=await Promise.all([
  q(env,"SELECT COALESCE(SUM(total_cents-paid_cents),0) AS v,COUNT(*) AS n FROM ops_invoices WHERE status IN ('sent','partial')",[],'first'),
  q(env,'SELECT COALESCE(SUM(amount_cents),0) AS v FROM ops_invoice_payments WHERE substr(received_at,1,7)=?',[month],'first'),
  q(env,"SELECT COUNT(*) AS n FROM ops_invoices WHERE status IN ('sent','partial') AND due_date<>'' AND due_date<?",[today],'first'),
  q(env,"SELECT COUNT(*) AS n FROM ops_invoices WHERE status='draft'",[],'first')]);
 return {access,methods:PAYMENT_METHODS,statuses:INVOICE_STATUSES,email:{configured:emailConfigured(env)},
  totals:{outstandingCents:Number(open?.v||0),openCount:Number(open?.n||0),paidThisMonthCents:Number(paid?.v||0),overdueCount:Number(overdue?.n||0),draftCount:Number(draft?.n||0)}};
}

export async function listInvoices(env,user,params){
 await requireFinance(env,user);
 const status=params.get('status')||'',search=(params.get('q')||'').trim().slice(0,80);
 if(status&&!INVOICE_STATUSES.includes(status)&&status!=='open'&&status!=='overdue')issue('Choose a valid invoice status.');
 const where=[],values=[];
 if(status==='open')where.push("status IN ('draft','sent','partial')");else if(status==='overdue'){where.push("status IN ('sent','partial') AND due_date<>'' AND due_date<?");values.push(new Date().toISOString().slice(0,10));}else if(status){where.push('status=?');values.push(status);}
 if(search){where.push('(number LIKE ? OR customer_name LIKE ? OR customer_email LIKE ? OR order_ref LIKE ?)');const like=`%${search.replace(/[%_\\]/g,'\\$&')}%`;values.push(like,like,like,like);}
 const rows=await q(env,`SELECT * FROM ops_invoices ${where.length?'WHERE '+where.join(' AND ').replace(/LIKE \?/g,"LIKE ? ESCAPE '\\'"):''} ORDER BY created_at DESC LIMIT 200`,values);
 const ids=JSON.stringify(rows.map(r=>r.id));
 const payments=rows.length?await q(env,'SELECT * FROM ops_invoice_payments WHERE invoice_id IN (SELECT value FROM json_each(?)) ORDER BY received_at,created_at',[ids]):[];
 const by=new Map();for(const p of payments){if(!by.has(p.invoice_id))by.set(p.invoice_id,[]);by.get(p.invoice_id).push(p);}
 return {rows:rows.map(r=>invoiceView(r,by.get(r.id)||[]))};
}

export async function getInvoice(env,user,id){await requireFinance(env,user);return {invoice:await loadInvoice(env,id)};}

export async function createInvoice(env,user,input){
 await requireFinance(env,user);
 const allowed=['requestId','customerName','customerEmail','customerPhone','orderRef','items','taxCents','shippingCents','dueDate','notes'];
 if(!input||typeof input!=='object'||Object.keys(input).some(k=>!allowed.includes(k)))issue('The invoice form contains unsupported fields.');
 const requestId=reqId(input.requestId);
 const repeat=await q(env,'SELECT id FROM ops_invoices WHERE request_id=?',[requestId],'first');if(repeat)return {ok:true,duplicate:true,invoice:await loadInvoice(env,repeat.id)};
 const customerName=text(input.customerName,160,'customer name',{required:true}),customerEmail=text(input.customerEmail,254,'customer email').toLowerCase(),customerPhone=text(input.customerPhone,40,'customer phone'),orderRef=text(input.orderRef,120,'order reference'),notes=noAccountNumbers(text(input.notes,2000,'notes'),'notes');
 if(customerEmail&&!validEmail(customerEmail))issue('Enter a valid customer email.');
 if(customerPhone&&!/^[+()\d .-]{7,40}$/.test(customerPhone))issue('Enter a valid customer phone number.');
 if(!Array.isArray(input.items)||input.items.length<1||input.items.length>30)issue('Add between 1 and 30 invoice lines.');
 const items=input.items.map((item,i)=>{if(!item||typeof item!=='object'||Object.keys(item).some(k=>!['description','quantity','unitCents'].includes(k)))issue(`Line ${i+1} has unsupported fields.`);const quantity=item.quantity;if(!Number.isSafeInteger(quantity)||quantity<1||quantity>999)issue(`Enter a quantity from 1 to 999 on line ${i+1}.`);return {description:noAccountNumbers(text(item.description,200,`line ${i+1} description`,{required:true}),'description'),quantity,unitCents:cents(item.unitCents,`line ${i+1} price`)};});
 const subtotal=items.reduce((sum,item)=>sum+item.quantity*item.unitCents,0),tax=cents(input.taxCents,'tax'),shipping=cents(input.shippingCents,'shipping'),total=subtotal+tax+shipping;
 if(total>MAX_CENTS)issue('The invoice total is too large.');if(total<=0)issue('The invoice total must be more than $0.00.');
 const dueDate=input.dueDate?text(input.dueDate,10,'due date'):'';if(dueDate&&!/^\d{4}-\d{2}-\d{2}$/.test(dueDate))issue('Enter the due date as YYYY-MM-DD.');
 const id=crypto.randomUUID(),now=new Date().toISOString(),number=`INV-${now.slice(0,10).replace(/-/g,'')}-${crypto.getRandomValues(new Uint16Array(1))[0].toString(16).toUpperCase().padStart(4,'0')}`;
 await q(env,"INSERT INTO ops_invoices(id,request_id,number,customer_name,customer_email,customer_phone,order_ref,items_json,subtotal_cents,tax_cents,shipping_cents,total_cents,paid_cents,status,due_date,notes,created_by,created_by_name,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,0,'draft',?,?,?,?,?,?)",
  [id,requestId,number,customerName,customerEmail,customerPhone,orderRef,JSON.stringify(items),subtotal,tax,shipping,total,dueDate,notes,user.id,String(user.name||'').slice(0,200),now,now],'run');
 await audit(env,user,'invoice_created',id,`${number} ${money(total)}`);
 return {ok:true,invoice:await loadInvoice(env,id)};
}

async function audit(env,user,action,id,detail){await q(env,"INSERT INTO events(id,actor_id,actor_name,actor_role,action,module,record_id,outcome,detail,created_at) VALUES(?,?,?,?,?,'finance',?,'completed',?,?)",[crypto.randomUUID(),user.id,String(user.name||'').slice(0,200),user.role,action,id,String(detail).slice(0,500),new Date().toISOString()],'run');}

export function invoiceEmail(invoice,instructions=''){
 const lines=invoice.items.map(item=>`- ${item.description} x${item.quantity}: ${money(item.quantity*item.unitCents)}`).join('\n');
 return `Hello ${invoice.customerName},\n\nPlease find invoice ${invoice.number}${invoice.orderRef?` for order ${invoice.orderRef}`:''} below.\n\n${lines}\n\nSubtotal: ${money(invoice.subtotalCents)}\n${invoice.shippingCents?`Shipping: ${money(invoice.shippingCents)}\n`:''}${invoice.taxCents?`Tax: ${money(invoice.taxCents)}\n`:''}Total: ${money(invoice.totalCents)}\n${invoice.paidCents?`Paid: ${money(invoice.paidCents)}\n`:''}Balance due: ${money(invoice.balanceCents)}\n${invoice.dueDate?`Due date: ${invoice.dueDate}\n`:''}\n${instructions||'We accept card, PayPal, Zelle, ACH, wire transfer, check and other methods. Reply to this email or call us and we will help you pay. Please never send card numbers by email.'}\n\nThank you,\nAll Used Auto Parts Warehouse`;
}

export async function sendInvoice(env,user,id,input){
 await requireFinance(env,user);
 if(!input||typeof input!=='object'||Object.keys(input).some(k=>!['requestId','manual'].includes(k)))issue('The request contains unsupported fields.');
 const requestId=reqId(input.requestId),invoice=await loadInvoice(env,id);
 if(invoice.status==='void'||invoice.status==='paid')issue('Paid or void invoices cannot be sent.',409,'FINANCE_INVALID_STATE');
 if(!invoice.customerEmail)issue('Add the customer email before sending this invoice.',409,'FINANCE_NO_EMAIL');
 const subject=`Invoice ${invoice.number} from All Used Auto Parts Warehouse`,body=invoiceEmail(invoice,typeof env.FINANCE_PAYMENT_INSTRUCTIONS==='string'?env.FINANCE_PAYMENT_INSTRUCTIONS.slice(0,1000):'');
 const prior=await q(env,'SELECT status FROM ops_email_messages WHERE request_id=?',[requestId],'first');
 let result;
 if(prior)result={status:prior.status};
 else if(input.manual===true)result={status:'sent',manual:true};
 else{result=await sendEmail(env,{to:invoice.customerEmail,subject,text:body,replyTo:validEmail(user.email)?user.email:''});
  await q(env,'INSERT INTO ops_email_messages(id,request_id,to_email,subject,body,related_type,related_id,status,provider_id,sent_by,sent_by_name,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)',[crypto.randomUUID(),requestId,invoice.customerEmail,subject,body,'invoice',invoice.id,result.status,result.id||'',user.id,String(user.name||'').slice(0,200),new Date().toISOString()],'run');}
 if(result.status==='sent'){const now=new Date().toISOString();await q(env,"UPDATE ops_invoices SET status=CASE WHEN status='draft' THEN 'sent' ELSE status END,sent_at=COALESCE(sent_at,?),updated_at=? WHERE id=?",[now,now,invoice.id],'run');await audit(env,user,input.manual?'invoice_marked_sent':'invoice_sent',invoice.id,invoice.number);}
 return {ok:true,invoice:await loadInvoice(env,invoice.id),email:{status:result.status,manual:result.manual===true,mailto:`mailto:${encodeURIComponent(invoice.customerEmail)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body.slice(0,1800))}`}};
}

export async function recordPayment(env,user,id,input){
 await requireFinance(env,user);
 if(!input||typeof input!=='object'||Object.keys(input).some(k=>!['requestId','method','amountCents','reference','receivedAt','note'].includes(k)))issue('The payment form contains unsupported fields.');
 const requestId=reqId(input.requestId);
 if(await q(env,'SELECT id FROM ops_invoice_payments WHERE request_id=?',[requestId],'first'))return {ok:true,duplicate:true,invoice:await loadInvoice(env,id)};
 const invoice=await loadInvoice(env,id);if(invoice.status==='void')issue('This invoice is void.',409,'FINANCE_INVALID_STATE');
 if(!METHOD.has(input.method))issue('Choose how the customer paid.');
 const amount=cents(input.amountCents,'payment amount',{min:1});if(amount>invoice.balanceCents)issue(`The payment is more than the balance due (${money(invoice.balanceCents)}).`,409,'FINANCE_OVERPAYMENT');
 const reference=noAccountNumbers(text(input.reference,120,'payment reference'),'payment reference'),note=noAccountNumbers(text(input.note,500,'note'),'note');
 if(!reference&&!['cash','store_credit','other'].includes(input.method))issue('Enter the transaction ID, check number or confirmation code.');
 const receivedAt=input.receivedAt?text(input.receivedAt,10,'payment date'):new Date().toISOString().slice(0,10);if(!/^\d{4}-\d{2}-\d{2}$/.test(receivedAt))issue('Enter the payment date as YYYY-MM-DD.');
 const now=new Date().toISOString(),paymentId=crypto.randomUUID();
 try{await db(env).batch([
  db(env).prepare('INSERT INTO ops_invoice_payments(id,request_id,invoice_id,method,amount_cents,reference,received_at,note,recorded_by,recorded_by_name,created_at) SELECT ?,?,?,?,?,?,?,?,?,?,? WHERE EXISTS (SELECT 1 FROM ops_invoices WHERE id=? AND paid_cents=? AND status<>\'void\')').bind(paymentId,requestId,invoice.id,input.method,amount,reference,receivedAt,note,user.id,String(user.name||'').slice(0,200),now,invoice.id,invoice.paidCents),
  db(env).prepare("UPDATE ops_invoices SET paid_cents=paid_cents+?,status=CASE WHEN paid_cents+?>=total_cents THEN 'paid' ELSE 'partial' END,updated_at=? WHERE id=? AND paid_cents=? AND EXISTS (SELECT 1 FROM ops_invoice_payments WHERE id=?)").bind(amount,amount,now,invoice.id,invoice.paidCents,paymentId)]);}
 catch{issue('The payment could not be saved. Reload the invoice and try again.',503,'FINANCE_STORAGE_UNAVAILABLE');}
 if(!await q(env,'SELECT id FROM ops_invoice_payments WHERE id=?',[paymentId],'first'))issue('Another payment was just recorded on this invoice. Reload it and check the balance.',409,'FINANCE_CHANGED');
 await audit(env,user,'payment_recorded',invoice.id,`${invoice.number} ${money(amount)} ${METHOD.get(input.method)}`);
 return {ok:true,invoice:await loadInvoice(env,invoice.id)};
}

export async function voidInvoice(env,user,id,input){
 await requireFinance(env,user);
 if(!input||typeof input!=='object'||Object.keys(input).some(k=>!['requestId','reason'].includes(k)))issue('The request contains unsupported fields.');
 reqId(input.requestId);const reason=text(input.reason,300,'reason',{required:true}),invoice=await loadInvoice(env,id);
 if(invoice.status==='void')return {ok:true,invoice};
 if(invoice.paidCents>0)issue('Invoices with recorded payments cannot be voided.',409,'FINANCE_INVALID_STATE');
 await q(env,"UPDATE ops_invoices SET status='void',void_reason=?,updated_at=? WHERE id=? AND paid_cents=0",[reason,new Date().toISOString(),invoice.id],'run');
 await audit(env,user,'invoice_voided',invoice.id,invoice.number);
 return {ok:true,invoice:await loadInvoice(env,invoice.id)};
}

// ---- CRM email: send from any dashboard and keep each contact's messages together as a conversation.
const DAILY_EMAILS=150;
export async function listEmail(env,user,params){
 if(!user?.id)issue('Sign in to use email.',401,'FINANCE_UNAUTHORIZED');
 const contact=(params.get('contact')||'').trim().toLowerCase(),mine=['admin','manager'].includes(user.role)?'1=1':'sent_by=?',mineParams=['admin','manager'].includes(user.role)?[]:[user.id];
 const contacts=await q(env,`SELECT to_email AS email,COUNT(*) AS count,MAX(created_at) AS lastAt FROM ops_email_messages WHERE ${mine} GROUP BY to_email ORDER BY lastAt DESC LIMIT 100`,mineParams);
 const rows=contact?await q(env,`SELECT * FROM ops_email_messages WHERE to_email=? AND ${mine} ORDER BY created_at DESC LIMIT 100`,[contact,...mineParams]):[];
 return {configured:emailConfigured(env),contacts:contacts.map(c=>({email:c.email,count:Number(c.count),lastAt:c.lastAt})),
  rows:rows.map(r=>({id:r.id,toEmail:r.to_email,subject:r.subject,body:r.body,status:r.status,relatedType:r.related_type,relatedId:r.related_id,sentByName:r.sent_by_name,createdAt:r.created_at}))};
}
export async function sendCrmEmail(env,user,input){
 if(!user?.id)issue('Sign in to use email.',401,'FINANCE_UNAUTHORIZED');
 if(!input||typeof input!=='object'||Object.keys(input).some(k=>!['requestId','to','subject','body','relatedType','relatedId'].includes(k)))issue('The email form contains unsupported fields.');
 const requestId=reqId(input.requestId),to=text(input.to,254,'recipient email',{required:true}).toLowerCase(),subject=text(input.subject,200,'subject',{required:true}),body=text(input.body,10000,'message',{required:true});
 if(!validEmail(to))issue('Enter a valid recipient email.');
 const relatedType=text(input.relatedType,40,'record type'),relatedId=text(input.relatedId,200,'record');
 const prior=await q(env,'SELECT * FROM ops_email_messages WHERE request_id=?',[requestId],'first');if(prior)return {ok:true,duplicate:true,email:{status:prior.status}};
 const since=new Date(Date.now()-24*3600e3).toISOString(),count=await q(env,'SELECT COUNT(*) AS n FROM ops_email_messages WHERE sent_by=? AND created_at>?',[user.id,since],'first');
 if(Number(count?.n||0)>=DAILY_EMAILS)issue(`You reached today's limit of ${DAILY_EMAILS} emails from the portal.`,429,'FINANCE_EMAIL_LIMIT');
 const signature=typeof user.name==='string'&&user.name?`\n\n${user.name}\nAll Used Auto Parts Warehouse`:'';
 const result=await sendEmail(env,{to,subject,text:body+signature,replyTo:validEmail(user.email)?user.email:''});
 const id=crypto.randomUUID(),now=new Date().toISOString();
 await q(env,'INSERT INTO ops_email_messages(id,request_id,to_email,subject,body,related_type,related_id,status,provider_id,sent_by,sent_by_name,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)',[id,requestId,to,subject,body,relatedType,relatedId,result.status,result.id||'',user.id,String(user.name||'').slice(0,200),now],'run');
 return {ok:true,message:{id,toEmail:to,subject,body,status:result.status,createdAt:now},email:{status:result.status,mailto:result.mailto}};
}
