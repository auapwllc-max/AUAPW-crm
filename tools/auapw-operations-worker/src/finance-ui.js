/* Finance desk (invoices first, then payments by every method), team invitations on Team & users,
 * and Email & calls for every dashboard. Data comes from /api/finance/*, /api/invites and /api/email/*;
 * nothing is kept in browser storage. Money is entered in dollars and sent as whole cents. Card and bank
 * account numbers are never accepted: a payment reference is a transaction ID, check number or
 * confirmation code. Calls hand off to the existing JustCall dialer link from the CRM module. */
const FIN_MAX_CENTS=100000000;
const FIN_STATUS_FILTERS=[['','All invoices'],['open','Open'],['overdue','Overdue'],['draft','Draft'],['sent','Sent'],['partial','Partly paid'],['paid','Paid'],['void','Void']];
const FIN_INVOICE_STATUS={draft:['Draft',''],sent:['Sent','blue'],partial:['Partly paid','warn'],paid:['Paid','good'],void:['Void','bad']};
const FIN_EMAIL_STATUS={sent:['Sent','good'],not_configured:['Saved · not emailed','warn'],failed:['Not delivered','bad']};
const FIN_INVITE_STATUS={pending:['Pending','warn'],accepted:['Accepted','good'],revoked:['Cancelled',''],expired:['Expired','bad']};
const FIN_INVITE_EMAIL={sent:'Emailed',not_configured:'Not emailed',failed:'Email failed',not_sent:'Not sent'};
const FIN_NO_REFERENCE=['cash','store_credit','other'];
const FIN={owner:null,epoch:0,bound:false,access:null,accessLoading:false,summary:null,rows:[],status:'',q:'',searchTimer:null,
 form:null,invoice:null,payForm:null,sendReq:null,sendResult:null,busy:false,
 invites:null,inviteForm:null,inviteResult:null,inviteBusy:false,inviteConfirm:'',inviteEpoch:0,
 inbox:{contact:'',data:null,thread:[],prefs:null,compose:null,composeResult:null,phone:'',callError:'',busy:false},
 activity:{window:'today',user:'',data:null,timer:null}};
const FIN_ACTIVITY_WINDOWS=[['today','Today'],['7d','7 days'],['30d','30 days']];
const FIN_ACTIVITY_REFRESH_MS=60000;

/* ---------- pure helpers ---------- */
/** Dollars typed by a person ("1,234.5", "$12", ".75") to whole cents. Empty is 0; anything else invalid is null. */
function finParseCents(value){
 const raw=String(value??'').trim().replace(/^\$\s*/,'');
 if(raw==='')return 0;
 if(!/^(?:(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{0,2})?|\.\d{1,2})$/.test(raw))return null;
 const [whole,frac='']=raw.replace(/,/g,'').split('.');
 if(whole.length>9)return null;
 const cents=Number(whole||'0')*100+Number((frac+'00').slice(0,2));
 return Number.isSafeInteger(cents)&&cents<=FIN_MAX_CENTS?cents:null;
}
/** Whole cents to the plain dollar text used as an input value, e.g. 123456 -> "1234.56". */
function finInputDollars(cents){const value=Math.max(0,Math.round(Number(cents)||0));return `${Math.floor(value/100)}.${String(value%100).padStart(2,'0')}`;}
function finDollars(cents){return new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format((Number(cents)||0)/100);}
function finToday(){const d=new Date();return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;}
function finDate(value){if(!value)return '—';const d=new Date(/^\d{4}-\d{2}-\d{2}$/.test(value)?value+'T00:00:00Z':value);return Number.isNaN(d.getTime())?'—':d.toLocaleDateString(undefined,{month:'short',day:'numeric',year:'numeric',...(/^\d{4}-\d{2}-\d{2}$/.test(value)?{timeZone:'UTC'}:{})});}
function finTime(value){if(!value)return '—';const d=new Date(value);return Number.isNaN(d.getTime())?'—':d.toLocaleString(undefined,{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'});}
function finRequestId(){return crypto.randomUUID();}
function finIssue(message,field=''){const error=new Error(message);error.field=field;throw error;}
/** Long digit runs look like card or bank account numbers; the server refuses them and so do we. */
function finHasSensitiveDigits(value){return /\d[\d -]{11,}\d/.test(String(value||''))&&String(value||'').replace(/\D/g,'').length>=12;}
function finEmailValid(value){return /^[^@\s<>"',;]+@[^@\s<>"',;]+\.[^@\s<>"',;]+$/.test(value)&&value.length<=254;}
function finText(value,max,label,field,{required=false}={}){const text=String(value??'').trim();if(required&&!text)finIssue(`Enter the ${label}.`,field);if(text.length>max)finIssue(`Keep the ${label} under ${max} characters.`,field);return text;}
function finSafeMailto(value){return typeof value==='string'&&/^mailto:/i.test(value)?value:'';}
function finPill(map,key,fallback){const [label,kind]=map[key]||[fallback||human(key||'unknown'),''];return `<span class="badge ${kind}"><span class="dot"></span>${esc(label)}</span>`;}
function finInvoicePill(invoice){return finPill(FIN_INVOICE_STATUS,invoice.status)+(invoice.overdue?' <span class="badge bad"><span class="dot"></span>Overdue</span>':'');}
function finEmptyInvoiceValues(){return {customerName:'',customerEmail:'',customerPhone:'',orderRef:'',items:[{description:'',quantity:'1',unitPrice:''}],shipping:'',tax:'',dueDate:'',notes:''};}

/** Totals for the values typed into the invoice form, or null while a number is not valid yet. */
function finInvoiceTotals(values){
 let subtotal=0;
 for(const item of values.items||[]){const quantity=Number(item.quantity),unit=finParseCents(item.unitPrice);if(!/^\d+$/.test(String(item.quantity).trim())||quantity<1||quantity>999||unit===null)return null;subtotal+=quantity*unit;}
 const shipping=finParseCents(values.shipping),tax=finParseCents(values.tax);if(shipping===null||tax===null)return null;
 return {subtotal,shipping,tax,total:subtotal+shipping+tax};
}
/** The exact POST /api/finance/invoices body for the form values, or an Error naming the field to fix. */
function finInvoicePayload(values,requestId){
 const customerName=finText(values.customerName,160,'customer name','customerName',{required:true});
 const customerEmail=finText(values.customerEmail,254,'customer email','customerEmail').toLowerCase();if(customerEmail&&!finEmailValid(customerEmail))finIssue('Enter a valid customer email.','customerEmail');
 const customerPhone=finText(values.customerPhone,40,'customer phone','customerPhone');if(customerPhone&&!/^[+()\d .-]{7,40}$/.test(customerPhone))finIssue('Enter a valid customer phone number.','customerPhone');
 const orderRef=finText(values.orderRef,120,'order reference','orderRef');
 if(!Array.isArray(values.items)||values.items.length<1||values.items.length>30)finIssue('Add between 1 and 30 invoice lines.');
 const items=values.items.map((item,i)=>{
  const description=finText(item.description,200,`line ${i+1} description`,`item-${i}-description`,{required:true});
  if(finHasSensitiveDigits(description))finIssue('Do not enter card or bank account numbers on an invoice line.',`item-${i}-description`);
  const raw=String(item.quantity??'').trim(),quantity=Number(raw);if(!/^\d+$/.test(raw)||quantity<1||quantity>999)finIssue(`Enter a quantity from 1 to 999 on line ${i+1}.`,`item-${i}-quantity`);
  const unitCents=finParseCents(item.unitPrice);if(unitCents===null)finIssue(`Enter the line ${i+1} price in dollars, such as 1250.00.`,`item-${i}-unitPrice`);
  return {description,quantity,unitCents};
 });
 const shippingCents=finParseCents(values.shipping);if(shippingCents===null)finIssue('Enter shipping in dollars, such as 150.00.','shipping');
 const taxCents=finParseCents(values.tax);if(taxCents===null)finIssue('Enter tax in dollars, such as 82.50.','tax');
 const total=items.reduce((sum,item)=>sum+item.quantity*item.unitCents,0)+shippingCents+taxCents;
 if(total<=0)finIssue('The invoice total must be more than $0.00.');if(total>FIN_MAX_CENTS)finIssue('The invoice total is too large.');
 const dueDate=finText(values.dueDate,10,'due date','dueDate');if(dueDate&&!/^\d{4}-\d{2}-\d{2}$/.test(dueDate))finIssue('Enter the due date as YYYY-MM-DD.','dueDate');
 const notes=finText(values.notes,2000,'notes','notes');if(finHasSensitiveDigits(notes))finIssue('Do not enter card or bank account numbers in the notes.','notes');
 return {requestId,customerName,customerEmail,customerPhone,orderRef,items,taxCents,shippingCents,dueDate,notes};
}
/** The exact POST /api/finance/invoices/{id}/payments body, checked against the invoice balance. */
function finPaymentPayload(values,invoice,methods,requestId){
 if(!(methods||[]).some(method=>method.value===values.method))finIssue('Choose how the customer paid.','method');
 const amountCents=finParseCents(values.amount);if(amountCents===null||amountCents<1)finIssue('Enter the amount received in dollars, such as 250.00.','amount');
 if(amountCents>invoice.balanceCents)finIssue(`The payment is more than the balance due (${finDollars(invoice.balanceCents)}).`,'amount');
 const reference=finText(values.reference,120,'payment reference','reference');
 if(finHasSensitiveDigits(reference))finIssue('Never enter card or bank account numbers. Use the transaction ID, check number or confirmation code.','reference');
 if(!reference&&!FIN_NO_REFERENCE.includes(values.method))finIssue('Enter the transaction ID, check number or confirmation code.','reference');
 const receivedAt=finText(values.receivedAt,10,'payment date','receivedAt')||finToday();if(!/^\d{4}-\d{2}-\d{2}$/.test(receivedAt))finIssue('Enter the payment date as YYYY-MM-DD.','receivedAt');
 const note=finText(values.note,500,'note','note');if(finHasSensitiveDigits(note))finIssue('Never enter card or bank account numbers in the note.','note');
 return {requestId,method:values.method,amountCents,reference,receivedAt,note};
}
/** JustCall dialer link for a phone number, built by the CRM module's helper. */
function finDialerLink(phone){
 if(typeof crmDialerLink==='function')return crmDialerLink(phone);
 const value=String(phone||'').trim().replace(/[\s().-]/g,'');if(!/^\+[1-9]\d{7,14}$/.test(value))throw new Error('Enter a full international phone number with + and country code, such as +15551234567.');
 return 'https://app.justcall.io/dialer?numbers='+encodeURIComponent(value);
}

/* ---------- session and access ---------- */
function finOwner(){return S.user?(typeof sessionIdentity==='function'?sessionIdentity():JSON.stringify([S.user.id||'',S.user.role||''])):null;}
function finClaim(){
 const owner=finOwner();
 if(FIN.owner!==owner){
  FIN.owner=owner;FIN.epoch++;FIN.inviteEpoch++;FIN.access=null;FIN.accessLoading=false;FIN.summary=null;FIN.rows=[];FIN.status='';FIN.q='';FIN.form=null;FIN.invoice=null;FIN.payForm=null;FIN.sendReq=null;FIN.sendResult=null;FIN.busy=false;
  FIN.invites=null;FIN.inviteForm=null;FIN.inviteResult=null;FIN.inviteBusy=false;FIN.inviteConfirm='';
  FIN.inbox={contact:'',data:null,thread:[],prefs:null,compose:null,composeResult:null,phone:'',callError:'',busy:false};
  finStopActivityTimer();FIN.activity={window:'today',user:'',data:null,timer:null};
 }
 return owner;
}
function pauseFinanceView(){FIN.epoch++;clearTimeout(FIN.searchTimer);FIN.searchTimer=null;finStopActivityTimer();}
function finStopActivityTimer(){if(FIN.activity?.timer){clearInterval(FIN.activity.timer);FIN.activity.timer=null;}}
function finLoadAccess(){
 const owner=finClaim();if(!owner||FIN.accessLoading)return;
 FIN.accessLoading=true;
 api('/api/finance/access',{quiet:true}).then(result=>{if(owner!==finOwner())return;FIN.access={canUse:result?.canUse===true,canManage:result?.canManage===true};finInsertNav();})
  .catch(()=>{if(owner===finOwner())FIN.access={canUse:false,canManage:false};})
  .finally(()=>{if(owner===finOwner())FIN.accessLoading=false;});
}
function finNavItem(route,label,ico){return `<button type="button" class="nav-item" data-route="${route}">${icon(ico)}${esc(label)}</button>`;}
function finCanSeeActivity(){return ['admin','manager'].includes(S.user?.role);}
/** Adds Team activity (admins, managers), Finance desk (finance team, managers, admins) and Email & calls (everyone) to the sidebar once. */
function finInsertNav(){
 const nav=$('#primary-nav');if(!nav||!S.user)return;
 let inner=String(nav.innerHTML||'');let html='';
 if(finCanSeeActivity()&&!inner.includes('data-route="team-activity"'))html+=finNavItem('team-activity','Team activity','activity');
 if(FIN.access?.canUse===true&&!inner.includes('data-route="finance"'))html+=finNavItem('finance','Finance desk','sales');
 if(!inner.includes('data-route="inbox"'))html+=finNavItem('inbox','Email & calls','mail');
 if(!html)return;
 // Finance desk goes before Email & calls when that is already in the list.
 const anchor=inner.includes('data-route="inbox"')?'data-route="inbox"':'data-route="departments"',at=inner.indexOf(anchor),start=at<0?-1:inner.lastIndexOf('<button',at);
 nav.innerHTML=start<0?inner+html:inner.slice(0,start)+html+inner.slice(start);
 const {path}=splitRoute(S.route||'');
 if(['finance','inbox','team-activity'].includes(path))$$(`#primary-nav [data-route="${path}"]`).forEach(el=>{el.classList.add('active');el.setAttribute('aria-current','page');});
}

/* ---------- Finance desk ---------- */
function finCurrent(epoch,requestId){return epoch===FIN.epoch&&FIN.owner===finOwner()&&(requestId===undefined||requestId===S.request);}
function finMetric(label,value,foot,ico){return `<div class="metric fin-metric"><div class="metric-label">${esc(label)}${icon(ico)}</div><div class="metric-value">${esc(value)}</div><div class="metric-foot">${esc(foot)}</div></div>`;}
function finHeader(){
 return pageHeader('Finance desk','Create the invoice first, send it to the customer, then record each payment by the method the customer used.',
  `<button type="button" class="btn primary fin-new-invoice" data-fin="new-invoice">${icon('plus')}New invoice</button><button type="button" class="btn" data-route="inbox">${icon('mail')}Email &amp; calls</button>`,'FINANCE');
}
function finEmailNotice(){return FIN.summary&&FIN.summary.email?.configured!==true?`<div class="alert warning fin-notice">${icon('mail')}<p>Server email isn't connected yet. When you send an invoice it opens in your own email app, then you mark it as sent.</p></div>`:'';}
function finMetrics(){
 const t=FIN.summary?.totals||{};
 return `<section class="metrics fin-metrics" aria-label="Invoice totals">${finMetric('Outstanding',finDollars(t.outstandingCents),`${Number(t.openCount)||0} open invoice${Number(t.openCount)===1?'':'s'}`,'sales')}${finMetric('Overdue',String(Number(t.overdueCount)||0),'Past the due date','clock')}${finMetric('Paid this month',finDollars(t.paidThisMonthCents),'Payments recorded','check')}${finMetric('Drafts',String(Number(t.draftCount)||0),'Not sent yet','note')}</section>`;
}
function finInvoiceRows(){
 return FIN.rows.map(invoice=>`<tr class="fin-row" data-fin="open-invoice" data-id="${esc(invoice.id)}" tabindex="0" aria-label="Open invoice ${esc(invoice.number)}"><td><strong>${esc(invoice.number)}</strong><small>${esc(invoice.orderRef?'Order '+invoice.orderRef:'No order reference')}</small></td><td>${esc(invoice.customerName)}<small>${esc(invoice.customerEmail||'No email')}</small></td><td class="fin-num">${esc(finDollars(invoice.totalCents))}</td><td class="fin-num"><strong>${esc(finDollars(invoice.balanceCents))}</strong></td><td>${finInvoicePill(invoice)}</td><td>${esc(finDate(invoice.dueDate))}</td><td>${esc(finDate(invoice.createdAt))}<small>${esc(invoice.createdByName||'')}</small></td></tr>`).join('');
}
function finInvoiceTable(){
 if(!FIN.rows.length)return empty(FIN.status||FIN.q?'No invoices match':'No invoices yet',FIN.status||FIN.q?'Change the status filter or search.':'Choose New invoice to bill a customer.','sales');
 return `<div class="table-wrap fin-table"><table><thead><tr><th scope="col">Invoice</th><th scope="col">Customer</th><th scope="col">Total</th><th scope="col">Balance</th><th scope="col">Status</th><th scope="col">Due</th><th scope="col">Created</th></tr></thead><tbody>${finInvoiceRows()}</tbody></table></div>`;
}
function finInvoiceListCard(){
 const options=FIN_STATUS_FILTERS.map(([value,label])=>`<option value="${value}"${FIN.status===value?' selected':''}>${esc(label)}</option>`).join('');
 return `<section class="card fin-card"><div class="card-header"><h2>Invoices</h2><span class="badge">${esc(String(FIN.rows.length))} shown</span></div><div class="table-toolbar"><div class="search-field">${icon('search')}<input type="search" data-fin-search aria-label="Search invoices" placeholder="Search invoice number, customer, email or order" value="${esc(FIN.q)}" maxlength="80" autocomplete="off"></div><label class="fin-filter"><span class="sr-only">Invoice status</span><select data-fin-status>${options}</select></label></div><div data-fin-results>${finInvoiceTable()}</div></section>`;
}
function finDrawDesk(){
 const page=$('#page');if(!page)return;
 page.innerHTML=`<div class="fin">${finHeader()}${finEmailNotice()}${finMetrics()}${finInvoiceListCard()}</div>`;
}
async function finLoadInvoices(){
 const params=new URLSearchParams();if(FIN.status)params.set('status',FIN.status);if(FIN.q)params.set('q',FIN.q);
 const result=await api('/api/finance/invoices'+(params.toString()?'?'+params:''));
 FIN.rows=Array.isArray(result?.rows)?result.rows:[];return FIN.rows;
}
async function renderFinanceDesk({params,requestId}){
 finClaim();pauseFinanceView();const epoch=FIN.epoch;
 const status=params?.get('status')||'';if(FIN_STATUS_FILTERS.some(([value])=>value===status))FIN.status=status;
 let summary;
 try{[summary]=await Promise.all([api('/api/finance/summary'),finLoadInvoices()]);}
 catch(error){
  if(!finCurrent(epoch,requestId))return;
  if(error?.status===403){$('#page').innerHTML=pageHeader('Finance desk','The finance desk is for the finance team, managers and administrators.','','FINANCE')+empty('Not available for your account','Ask an administrator to invite you as a Finance agent.','shield','<button type="button" class="btn" data-route="inbox">Open Email &amp; calls</button>');return;}
  throw error;
 }
 if(!finCurrent(epoch,requestId))return;
 FIN.summary=summary;if(FIN.access===null)FIN.access=summary?.access||null;
 finDrawDesk();
 const open=params?.get('invoice');if(open&&FIN.rows.some(row=>row.id===open))finOpenInvoice(open);
}
async function finRefreshDesk(){
 const epoch=FIN.epoch;
 try{const [summary]=await Promise.all([api('/api/finance/summary',{quiet:true}),finLoadInvoices()]);if(epoch!==FIN.epoch||splitRoute(S.route||'').path!=='finance')return;FIN.summary=summary;finDrawDesk();}catch{}
}
async function finReloadList(){
 const epoch=FIN.epoch;
 try{await finLoadInvoices();}catch(error){toast(error.message,true);return;}
 if(epoch!==FIN.epoch)return;
 const host=$('[data-fin-results]');if(host)host.innerHTML=finInvoiceTable();
 const count=$('.fin-card .card-header .badge');if(count)count.textContent=`${FIN.rows.length} shown`;
}

/* ---------- new invoice form ---------- */
function finField(name,label,value,{type='text',max=200,required=false,help='',wide=false,attrs=''}={}){
 return `<label class="${wide?'full':''}" for="fin-${name}">${esc(label)}${required?' <span class="label-help">Required</span>':''}<input id="fin-${name}" name="${name}" data-fin-field="${name}" type="${type}" maxlength="${max}" value="${esc(value||'')}"${required?' required':''}${attrs}>${help?`<span class="label-help">${esc(help)}</span>`:''}</label>`;
}
function finTotalsMarkup(values){
 const totals=finInvoiceTotals(values),show=key=>totals?esc(finDollars(totals[key])):'—';
 return `<dl class="fin-totals"><div><dt>Subtotal</dt><dd>${show('subtotal')}</dd></div><div><dt>Shipping</dt><dd>${show('shipping')}</dd></div><div><dt>Tax</dt><dd>${show('tax')}</dd></div><div class="fin-total"><dt>Invoice total</dt><dd>${show('total')}</dd></div></dl>`;
}
function finItemsMarkup(values){
 const count=values.items.length;
 return `<section class="fin-items"><div class="row space wrap"><h3>Invoice lines</h3><span class="badge">${count} / 30</span></div>${values.items.map((item,i)=>`<div class="fin-item" data-fin-line="${i}"><label class="fin-item-desc">Description<input data-fin-item="${i}" data-item-field="description" id="fin-item-${i}-description" maxlength="200" value="${esc(item.description)}" required placeholder="Used engine, 2.5L, tested"></label><label>Quantity<input data-fin-item="${i}" data-item-field="quantity" id="fin-item-${i}-quantity" type="number" inputmode="numeric" min="1" max="999" step="1" value="${esc(item.quantity)}" required></label><label>Unit price ($)<input data-fin-item="${i}" data-item-field="unitPrice" id="fin-item-${i}-unitPrice" inputmode="decimal" maxlength="14" placeholder="0.00" value="${esc(item.unitPrice)}" required></label><button type="button" class="btn small ghost fin-remove" data-fin="remove-line" data-index="${i}" ${count<=1?'disabled':''} aria-label="Remove line ${i+1}">${icon('close')}</button></div>`).join('')}<button type="button" class="btn small" data-fin="add-line" ${count>=30?'disabled':''}>${icon('plus')}Add line</button></section>`;
}
function finInvoiceFormBody(){
 const form=FIN.form,v=form.values;
 return `<div class="drawer-body fin-drawer" data-fin-form-host><form id="fin-invoice-form" data-fin-form="invoice" class="stack" novalidate autocomplete="off"><p class="data-summary">Create the invoice now. Send it to the customer from the invoice after it is saved.</p><div class="form-grid">
  ${finField('customerName','Customer name',v.customerName,{max:160,required:true,wide:true})}
  ${finField('customerEmail','Customer email',v.customerEmail,{type:'email',max:254,help:'Needed to send the invoice.'})}
  ${finField('customerPhone','Customer phone',v.customerPhone,{type:'tel',max:40})}
  ${finField('orderRef','Order reference',v.orderRef,{max:120})}
  ${finField('dueDate','Due date',v.dueDate,{type:'date',max:10})}
 </div>${finItemsMarkup(v)}<div class="form-grid">
  ${finField('shipping','Shipping ($)',v.shipping,{max:14,attrs:' inputmode="decimal" placeholder="0.00"'})}
  ${finField('tax','Tax ($)',v.tax,{max:14,attrs:' inputmode="decimal" placeholder="0.00"'})}
  <label class="full" for="fin-notes">Notes for the customer<textarea id="fin-notes" name="notes" data-fin-field="notes" maxlength="2000" rows="3">${esc(v.notes)}</textarea><span class="label-help">Never enter card or bank account numbers.</span></label>
 </div><div data-fin-totals>${finTotalsMarkup(v)}</div><div data-fin-form-error role="alert">${form.error?`<div class="alert error">${icon('info')}<p>${esc(form.error)}</p></div>`:''}</div><div class="fin-form-foot"><span class="label-help">Reference <span class="mono">${esc(form.requestId.slice(0,8))}</span></span><button type="submit" class="btn primary" ${form.saving?'disabled':''}>${form.saving?'<span class="spinner"></span>Saving invoice':icon('check')+'Create invoice'}</button></div></form></div>`;
}
function finOpenInvoiceForm(){
 finClaim();
 FIN.form={owner:FIN.owner,requestId:finRequestId(),values:finEmptyInvoiceValues(),error:'',saving:false};
 S.drawer={type:'finance-new'};
 drawDrawer(finInvoiceFormBody(),'New invoice');
 $('#fin-customerName')?.focus?.();
}
function finRedrawInvoiceForm(focus=''){
 if(S.drawer?.type!=='finance-new'||!FIN.form)return;
 const host=$('.drawer [data-fin-form-host]');if(host)host.outerHTML=finInvoiceFormBody();
 if(focus)$('#'+focus)?.focus?.();
}
function finChangeLine(action,index){
 const form=FIN.form;if(!form||form.saving)return;const items=form.values.items;
 if(action==='add'&&items.length<30){items.push({description:'',quantity:'1',unitPrice:''});finRedrawInvoiceForm(`fin-item-${items.length-1}-description`);}
 else if(action==='remove'&&items.length>1&&index>=0&&index<items.length){items.splice(index,1);finRedrawInvoiceForm(`fin-item-${Math.max(0,index-1)}-description`);}
}
/** Saves the invoice form. The form's requestId is reused when the same form is submitted again. */
async function finSubmitInvoice(){
 const form=FIN.form;if(!form||form.saving||form.owner!==finOwner())return null;
 let payload;
 try{payload=finInvoicePayload(form.values,form.requestId);}
 catch(error){form.error=error.message;finRedrawInvoiceForm(error.field?'fin-'+error.field:'');return null;}
 form.saving=true;form.error='';finRedrawInvoiceForm();
 try{
  const result=await api('/api/finance/invoices',{method:'POST',body:payload});
  if(FIN.form!==form)return result;
  FIN.form=null;
  toast(result.duplicate?`Invoice ${result.invoice?.number||''} was already created.`:`Invoice ${result.invoice?.number||''} created.`);
  if(result.invoice){FIN.rows=[result.invoice,...FIN.rows.filter(row=>row.id!==result.invoice.id)];finOpenInvoice(result.invoice.id,result.invoice);}
  finRefreshDesk();
  return result;
 }catch(error){
  if(FIN.form!==form)return null;
  form.saving=false;form.error=error.message||'The invoice could not be saved.';finRedrawInvoiceForm();toast(form.error,true);return null;
 }
}

/* ---------- invoice detail ---------- */
function finMethodOptions(selected){
 const methods=FIN.summary?.methods||[];
 return `<option value="">Choose a method</option>`+methods.map(method=>`<option value="${esc(method.value)}"${method.value===selected?' selected':''}>${esc(method.label)}</option>`).join('');
}
function finSendNotice(invoice){
 const result=FIN.sendResult;if(!result||result.invoiceId!==invoice.id||result.status==='sent')return '';
 const mailto=finSafeMailto(result.mailto);
 const reason=result.status==='not_configured'?'Server email isn\'t connected yet, so this invoice was not emailed.':'The server could not deliver this email.';
 return `<div class="alert warning fin-send-notice" role="status">${icon('mail')}<div><p><strong>${esc(reason)}</strong> Open it in your own email app, send it to ${esc(invoice.customerEmail)}, then mark the invoice as sent.</p><div class="row wrap fin-actions">${mailto?`<a class="btn" href="${esc(mailto)}" rel="noopener noreferrer">${icon('mail')}Open in my email app</a>`:''}<button type="button" class="btn primary" data-fin="mark-sent" data-id="${esc(invoice.id)}">${icon('check')}Mark as sent</button></div></div></div>`;
}
function finPaymentForm(invoice){
 if(invoice.status==='void'||invoice.status==='paid'||invoice.balanceCents<=0)return '';
 if(!FIN.payForm||FIN.payForm.invoiceId!==invoice.id)FIN.payForm={invoiceId:invoice.id,requestId:finRequestId(),values:{method:'',amount:finInputDollars(invoice.balanceCents),reference:'',receivedAt:finToday(),note:''},error:''};
 const p=FIN.payForm,v=p.values;
 return `<section class="detail-section fin-section"><h3>Record payment</h3><form data-fin-form="payment" data-id="${esc(invoice.id)}" class="stack" novalidate autocomplete="off"><div class="form-grid">
  <label for="fin-pay-method">Payment method<select id="fin-pay-method" name="method" data-fin-pay="method" required>${finMethodOptions(v.method)}</select></label>
  <label for="fin-pay-amount">Amount received ($)<input id="fin-pay-amount" name="amount" data-fin-pay="amount" inputmode="decimal" maxlength="14" value="${esc(v.amount)}" required><span class="label-help">Balance due ${esc(finDollars(invoice.balanceCents))}</span></label>
  <label class="full" for="fin-pay-reference">Transaction ID, check number or confirmation code<input id="fin-pay-reference" name="reference" data-fin-pay="reference" maxlength="120" value="${esc(v.reference)}" aria-describedby="fin-pay-reference-help"><span id="fin-pay-reference-help" class="label-help">Never enter card or bank account numbers.</span></label>
  <label for="fin-pay-date">Payment date<input id="fin-pay-date" name="receivedAt" data-fin-pay="receivedAt" type="date" value="${esc(v.receivedAt)}" max="${esc(finToday())}"></label>
  <label for="fin-pay-note">Note<input id="fin-pay-note" name="note" data-fin-pay="note" maxlength="500" value="${esc(v.note)}"></label>
 </div><div role="alert">${p.error?`<div class="alert error">${icon('info')}<p>${esc(p.error)}</p></div>`:''}</div><div class="fin-form-foot"><span></span><button type="submit" class="btn primary">${icon('check')}Record payment</button></div></form></section>`;
}
function finVoidForm(invoice){
 if(invoice.paidCents!==0||invoice.status==='void')return '';
 return `<section class="detail-section fin-section"><details class="fin-void"><summary>Void this invoice</summary><form data-fin-form="void" data-id="${esc(invoice.id)}" class="stack" novalidate><label for="fin-void-reason">Reason<textarea id="fin-void-reason" name="reason" maxlength="300" rows="2" required placeholder="Created by mistake, customer cancelled…"></textarea></label><div class="fin-form-foot"><span class="label-help">Only invoices with no recorded payments can be voided.</span><button type="submit" class="btn danger">Void invoice</button></div></form></details></section>`;
}
function finPaymentsMarkup(invoice){
 const list=invoice.payments||[];
 return `<section class="detail-section fin-section"><div class="row space"><h3>Payments</h3><span class="badge">${list.length}</span></div>${list.length?`<div class="table-wrap fin-table"><table><thead><tr><th scope="col">Date</th><th scope="col">Method</th><th scope="col">Amount</th><th scope="col">Reference</th><th scope="col">Recorded by</th></tr></thead><tbody>${list.map(payment=>`<tr><td>${esc(finDate(payment.receivedAt))}</td><td>${esc(payment.methodLabel||human(payment.method))}</td><td class="fin-num">${esc(finDollars(payment.amountCents))}</td><td>${esc(payment.reference||'—')}${payment.note?`<small>${esc(payment.note)}</small>`:''}</td><td>${esc(payment.recordedByName||'—')}<small>${esc(finTime(payment.createdAt))}</small></td></tr>`).join('')}</tbody></table></div>`:'<p class="small-text muted">No payments recorded yet.</p>'}</section>`;
}
function finInvoiceBody(invoice){
 const canSend=!['void','paid'].includes(invoice.status),items=invoice.items||[];
 const send=canSend?(invoice.customerEmail?`<button type="button" class="btn primary" data-fin="send" data-id="${esc(invoice.id)}">${icon('mail')}${invoice.sentAt?'Send again':'Send invoice'}</button>`:`<span class="label-help">Add a customer email to send this invoice. Create a new invoice with the email if needed.</span>`):'';
 return `<div class="drawer-body fin-drawer" data-fin-invoice="${esc(invoice.id)}">
  <div class="fin-detail-top"><div>${finInvoicePill(invoice)}<p class="fin-balance"><span>Balance due</span><strong>${esc(finDollars(invoice.balanceCents))}</strong></p><p class="small-text muted">Total ${esc(finDollars(invoice.totalCents))} · Paid ${esc(finDollars(invoice.paidCents))}</p></div><div class="fin-actions">${send}</div></div>
  ${finSendNotice(invoice)}
  ${invoice.status==='void'?`<div class="alert error">${icon('info')}<p>This invoice is void.${invoice.voidReason?' Reason: '+esc(invoice.voidReason):''}</p></div>`:''}
  <dl class="detail-grid fin-detail-grid">${[['Customer',invoice.customerName],['Email',invoice.customerEmail||'—'],['Phone',invoice.customerPhone||'—'],['Order reference',invoice.orderRef||'—'],['Due date',finDate(invoice.dueDate)],['Sent',invoice.sentAt?finTime(invoice.sentAt):'Not sent'],['Created',finTime(invoice.createdAt)],['Created by',invoice.createdByName||'—']].map(([label,value])=>`<div class="detail-field"><dt>${esc(label)}</dt><dd>${esc(value)}</dd></div>`).join('')}</dl>
  <section class="detail-section fin-section"><h3>Invoice lines</h3><div class="table-wrap fin-table"><table><thead><tr><th scope="col">Description</th><th scope="col">Qty</th><th scope="col">Unit price</th><th scope="col">Amount</th></tr></thead><tbody>${items.map(item=>`<tr><td>${esc(item.description)}</td><td>${esc(String(item.quantity))}</td><td class="fin-num">${esc(finDollars(item.unitCents))}</td><td class="fin-num">${esc(finDollars(item.quantity*item.unitCents))}</td></tr>`).join('')}</tbody></table></div>
  <dl class="fin-totals"><div><dt>Subtotal</dt><dd>${esc(finDollars(invoice.subtotalCents))}</dd></div><div><dt>Shipping</dt><dd>${esc(finDollars(invoice.shippingCents))}</dd></div><div><dt>Tax</dt><dd>${esc(finDollars(invoice.taxCents))}</dd></div><div class="fin-total"><dt>Total</dt><dd>${esc(finDollars(invoice.totalCents))}</dd></div></dl>${invoice.notes?`<p class="fin-notes">${esc(invoice.notes)}</p>`:''}</section>
  ${finPaymentForm(invoice)}${finPaymentsMarkup(invoice)}${finVoidForm(invoice)}
 </div>`;
}
function finOpenInvoice(id,invoice=null){
 const item=invoice||FIN.rows.find(row=>row.id===id);if(!item)return;
 FIN.invoice=item;if(FIN.sendResult?.invoiceId!==id)FIN.sendResult=null;
 S.drawer={type:'finance-invoice',id};
 drawDrawer(finInvoiceBody(item),'Invoice '+item.number);
 // Read the latest copy in the background; payments may have been recorded elsewhere.
 const owner=FIN.owner;
 api('/api/finance/invoices/'+encodeURIComponent(id),{quiet:true}).then(result=>{if(owner===finOwner()&&result?.invoice&&S.drawer?.type==='finance-invoice'&&S.drawer.id===id&&!FIN.busy&&JSON.stringify(result.invoice)!==JSON.stringify(FIN.invoice))finApplyInvoice(result.invoice);}).catch(()=>{});
}
function finApplyInvoice(invoice){
 FIN.invoice=invoice;FIN.rows=FIN.rows.map(row=>row.id===invoice.id?invoice:row);
 if(S.drawer?.type==='finance-invoice'&&S.drawer.id===invoice.id){const host=$('.drawer [data-fin-invoice]');if(host)host.outerHTML=finInvoiceBody(invoice);}
}
async function finInvoiceAction(path,body,done){
 if(FIN.busy){toast('Another finance change is still saving. Try again in a moment.',true);return null;}
 FIN.busy=true;const owner=FIN.owner;
 try{const result=await api(path,{method:'POST',body});if(owner!==finOwner())return null;if(result?.invoice)finApplyInvoice(result.invoice);done?.(result);finRefreshDesk();return result;}
 catch(error){if(owner===finOwner())toast(error.message||'The change could not be saved.',true);return error;}
 finally{FIN.busy=false;}
}
async function finSendInvoice(id,{manual=false}={}){
 if(!manual&&(!FIN.sendReq||FIN.sendReq.invoiceId!==id))FIN.sendReq={invoiceId:id,requestId:finRequestId()};
 const body=manual?{requestId:finRequestId(),manual:true}:{requestId:FIN.sendReq.requestId};
 const result=await finInvoiceAction('/api/finance/invoices/'+encodeURIComponent(id)+'/send',body,response=>{
  if(!manual)FIN.sendReq=null;
  const email=response.email||{};
  if(manual){FIN.sendResult=null;toast('Invoice marked as sent.');}
  else if(email.status==='sent'){FIN.sendResult=null;toast('Invoice emailed to '+(response.invoice?.customerEmail||'the customer')+'.');}
  else{FIN.sendResult={invoiceId:id,status:email.status||'failed',mailto:email.mailto};toast(email.status==='not_configured'?'Server email isn\'t connected. Open the invoice in your email app.':'The invoice email was not delivered. Open it in your email app.',true);}
  if(response.invoice)finApplyInvoice(response.invoice);
 });
 return result;
}
async function finRecordPayment(id,values){
 const invoice=FIN.invoice?.id===id?FIN.invoice:FIN.rows.find(row=>row.id===id);if(!invoice)return null;
 if(!FIN.payForm||FIN.payForm.invoiceId!==id)FIN.payForm={invoiceId:id,requestId:finRequestId(),values:{...values},error:''};
 FIN.payForm.values={...FIN.payForm.values,...values};
 let payload;
 try{payload=finPaymentPayload(FIN.payForm.values,invoice,FIN.summary?.methods||[],FIN.payForm.requestId);}
 catch(error){FIN.payForm.error=error.message;finApplyInvoice(invoice);$('#fin-pay-'+(error.field==='receivedAt'?'date':error.field))?.focus?.();return null;}
 FIN.payForm.error='';
 const result=await finInvoiceAction('/api/finance/invoices/'+encodeURIComponent(id)+'/payments',payload,response=>{
  FIN.payForm=null;toast(`Payment of ${finDollars(payload.amountCents)} recorded${response.duplicate?' (already saved)':''}.`);if(response.invoice)finApplyInvoice(response.invoice);
 });
 if(result instanceof Error&&FIN.payForm?.invoiceId===id){FIN.payForm.error=result.message;finApplyInvoice(invoice);}
 return result;
}
async function finVoidInvoice(id,reason){
 const text=String(reason||'').trim();if(!text){toast('Enter the reason for voiding this invoice.',true);$('#fin-void-reason')?.focus?.();return null;}
 return finInvoiceAction('/api/finance/invoices/'+encodeURIComponent(id)+'/void',{requestId:finRequestId(),reason:text.slice(0,300)},()=>toast('Invoice voided.'));
}

/* ---------- team invitations on Team & users (administrators) and My team (managers the administrator allows) ---------- */
function finInviteAllowed(){return (S.user?.role==='admin'&&(typeof getModule!=='function'||!!getModule('users')))||S.user?.role==='manager';}
function finInviteFormState(){
 if(!FIN.inviteForm||FIN.inviteForm.owner!==FIN.owner)FIN.inviteForm={owner:FIN.owner,requestId:finRequestId(),values:{name:'',email:'',phone:'',dashboard:'',jobTitle:'',justcallLine:'',justcallEmail:'',asManager:false,assistant:true,dialer:true},error:'',saving:false,suggestion:null};
 return FIN.inviteForm;
}
function finInviteResultMarkup(){
 const r=FIN.inviteResult;if(!r||r.owner!==FIN.owner)return '';
 const close=`<button type="button" class="btn small ghost" data-fin="invite-dismiss" aria-label="Hide this message">${icon('close')}</button>`;
 if(r.email?.status==='sent')return `<div class="alert fin-invite-result" role="status">${icon('check')}<p>Invitation emailed to ${esc(r.invite?.email||'the new team member')}. The link expires in 7 days.</p>${close}</div>`;
 if(!r.link)return `<div class="alert warning fin-invite-result" role="status">${icon('info')}<p>This invitation was already created from this form. Use Resend in the list below to make a new link.</p>${close}</div>`;
 const mailto=finSafeMailto(r.email?.mailto);
 const why=r.email?.status==='failed'?'The invitation email could not be sent.':'Email sending isn\'t connected yet, so the invitation was not emailed.';
 return `<div class="alert warning fin-invite-result" role="status">${icon('mail')}<div class="fin-grow"><p><strong>${esc(why)}</strong> Send this one-time link to ${esc(r.invite?.name||'the new team member')} yourself. It is shown only now. If it is lost, use Resend to make a new link.</p><div class="fin-link-row"><label class="fin-grow"><span class="sr-only">One-time invitation link</span><input type="text" readonly value="${esc(r.link)}" data-fin-invite-link></label><button type="button" class="btn" data-fin="invite-copy">${icon('copy')}Copy</button>${mailto?`<a class="btn" href="${esc(mailto)}" rel="noopener noreferrer">${icon('mail')}Open in my email app</a>`:''}</div></div>${close}</div>`;
}
function finInviteRows(){
 const rows=FIN.invites?.rows||[];
 if(!rows.length)return `<p class="small-text muted fin-pad">No invitations yet.</p>`;
 return `<div class="table-wrap fin-table"><table><thead><tr><th scope="col">Person</th><th scope="col">Dashboard</th><th scope="col">Status</th><th scope="col">Email</th><th scope="col">Invited</th><th scope="col"><span class="sr-only">Actions</span></th></tr></thead><tbody>${rows.map(row=>{
  const resend=['pending','expired'].includes(row.status)?`<button type="button" class="btn small" data-fin="invite-resend" data-id="${esc(row.id)}">${icon('refresh')}Resend</button>`:'';
  const cancel=row.status==='pending'?`<button type="button" class="btn small ${FIN.inviteConfirm===row.id?'danger':'ghost'}" data-fin="invite-revoke" data-id="${esc(row.id)}">${FIN.inviteConfirm===row.id?'Confirm cancel':'Cancel'}</button>`:'';
  return `<tr><td><strong>${esc(row.name)}</strong><small>${esc(row.email)}${row.phone?' · '+esc(row.phone):''}</small></td><td>${esc(row.dashboardLabel||human(row.dashboard))}</td><td>${finPill(FIN_INVITE_STATUS,row.status)}</td><td>${esc(FIN_INVITE_EMAIL[row.emailStatus]||human(row.emailStatus||''))}</td><td>${esc(finDate(row.createdAt))}<small>${esc(row.status==='accepted'?'Joined '+finDate(row.acceptedAt):row.status==='pending'?'Expires '+finDate(row.expiresAt):row.createdByName||'')}</small></td><td><div class="row fin-row-actions">${resend}${cancel}</div></td></tr>`;}).join('')}</tbody></table></div>`;
}
function finInviteCardInner(){
 if(!FIN.invites)return `<div class="card-header"><h2>Invite by email</h2></div><div class="loading"><span class="spinner"></span>Loading invitations…</div>`;
 if(FIN.invites.forbidden)return '';
 if(FIN.invites.error)return `<div class="card-header"><h2>Invite by email</h2></div><div class="card-body"><div class="alert error">${icon('info')}<p>${esc(FIN.invites.error)}</p></div><button type="button" class="btn small" data-fin="invite-reload">Try again</button></div>`;
 const form=finInviteFormState(),v=form.values,dashboards=FIN.invites.dashboards||[],configured=FIN.invites.email?.configured===true,domains=FIN.invites.emailDomains||[],chosen=dashboards.find(d=>d.value===v.dashboard);
 return `<div class="card-header"><h2>${icon('mail')} Invite by email</h2><span class="badge ${configured?'good':'warn'}"><span class="dot"></span>${configured?'Email connected':'Email not connected'}</span></div><div class="card-body stack">
  <p class="data-summary">Invite a team member to their dashboard. They open the link, choose their own password and sign in. The link works once and expires in 7 days.</p>
  ${finInviteResultMarkup()}
  <form data-fin-form="invite" class="stack" novalidate autocomplete="off"><div class="form-grid">
   <label for="fin-invite-name">Full name<input id="fin-invite-name" name="name" data-fin-invite="name" maxlength="120" required value="${esc(v.name)}"></label>
   <label for="fin-invite-email">${domains.length?'Company email':'Email'}<input id="fin-invite-email" name="email" data-fin-invite="email" type="email" maxlength="254" required value="${esc(v.email)}"${domains.length?` placeholder="name@${esc(domains[0])}"`:''}>${domains.length?`<span class="label-help">Must end in ${esc(domains.map(d=>'@'+d).join(' or '))}. This is how they sign in.</span>`:''}</label>
   <label for="fin-invite-phone">Phone (optional)<input id="fin-invite-phone" name="phone" data-fin-invite="phone" type="tel" maxlength="30" value="${esc(v.phone||'')}" placeholder="+1 555 555 0100"></label>
   <label for="fin-invite-justcallLine">JustCall number (optional)<input id="fin-invite-justcallLine" name="justcallLine" data-fin-invite="justcallLine" type="tel" maxlength="30" value="${esc(v.justcallLine||'')}" placeholder="+1 555 555 0100"><span class="label-help">The line their calls and texts go out from.</span></label>
   <label for="fin-invite-justcallEmail">JustCall login email (optional)<input id="fin-invite-justcallEmail" name="justcallEmail" data-fin-invite="justcallEmail" type="email" maxlength="254" value="${esc(v.justcallEmail||'')}"></label>
  </div><div class="form-grid"><label for="fin-invite-jobTitle">Job title (optional)<input id="fin-invite-jobTitle" name="jobTitle" data-fin-invite="jobTitle" maxlength="120" value="${esc(v.jobTitle||'')}" placeholder="For example: parts sales agent"></label><div class="fin-suggest"><button type="button" class="btn" data-fin="invite-suggest" ${form.suggestion?.busy?'disabled':''}>${form.suggestion?.busy?'<span class="spinner"></span>Suggesting':icon('info')+'Suggest with AI'}</button>${form.suggestion?.text?`<p class="label-help" role="status">${esc(form.suggestion.text)}</p>`:''}</div></div><fieldset class="fin-dashboards"><legend>Dashboard</legend><div class="fin-dash-grid">${dashboards.map(d=>`<label class="fin-dash${v.dashboard===d.value?' is-on':''}"><input type="radio" name="dashboard" value="${esc(d.value)}" data-fin-invite="dashboard"${v.dashboard===d.value?' checked':''} required><span><strong>${esc(d.label)}</strong><small>${esc(d.description)}</small></span></label>`).join('')}</div></fieldset>
  <fieldset class="fin-invite-options"><legend>Access</legend>${chosen?.managerLabel?`<label class="check"><input type="checkbox" name="asManager" data-fin-invite="asManager"${v.asManager?' checked':''}> Join as ${esc(chosen.managerLabel)} (sees the whole team, All access)</label>`:''}<p class="label-help">${S.user?.role==='admin'?'Everyone you invite as an agent starts on Limited access: their own team\'s work and their own results. Only you can give someone All access later.':'Everyone you invite starts on Limited access: their own work and results. Only the administrator can give All access.'}</p><label class="check"><input type="checkbox" name="assistant" data-fin-invite="assistant"${v.assistant!==false?' checked':''}> Popat assistant on</label><label class="check"><input type="checkbox" name="dialer" data-fin-invite="dialer"${v.dialer!==false?' checked':''}> JustCall Sales Dialer on</label></fieldset>
  <div role="alert">${form.error?`<div class="alert error">${icon('info')}<p>${esc(form.error)}</p></div>`:''}</div>
  <div class="fin-form-foot"><span class="label-help">${configured?'The invitation is emailed from the portal.':'Email sending isn\'t connected yet: you will get a link to send yourself.'}</span><button type="submit" class="btn primary" ${form.saving?'disabled':''}>${form.saving?'<span class="spinner"></span>Sending':icon('mail')+'Send invitation'}</button></div></form>
  <div><h3 class="fin-subhead">Invitations</h3>${finInviteRows()}</div>
  ${FIN.invites.canManageInviters?finInvitersMarkup():''}
 </div>`;
}
function finDrawInviteCard(){const host=$('[data-fin-invites]');if(host)host.innerHTML=finInviteCardInner();}
async function finLoadInvites(){
 const owner=finClaim(),epoch=++FIN.inviteEpoch;if(!owner||!finInviteAllowed())return;
 try{const result=await api('/api/invites',{quiet:true});if(owner!==finOwner()||epoch!==FIN.inviteEpoch)return;FIN.invites={rows:Array.isArray(result?.rows)?result.rows:[],dashboards:Array.isArray(result?.dashboards)?result.dashboards:[],email:result?.email||{configured:false},emailDomains:Array.isArray(result?.emailDomains)?result.emailDomains.filter(d=>typeof d==='string'):[],canManageInviters:result?.canManageInviters===true};}
 catch(error){if(owner!==finOwner()||epoch!==FIN.inviteEpoch)return;FIN.invites=error.status===403&&S.user?.role!=='admin'?{forbidden:true,rows:[],dashboards:[]}:{error:error.message||'Invitations could not be loaded.',rows:[],dashboards:[]};}
 finDrawInviteCard();
 if(FIN.invites.canManageInviters)await finLoadInviters(owner);
}
/* The administrator chooses which managers may invite team members. */
function finInvitersMarkup(){
 const d=FIN.inviters;
 if(!d)return `<div><h3 class="fin-subhead">Managers who can invite</h3><p class="small-text muted">Loading managers…</p></div>`;
 if(d.error)return `<div><h3 class="fin-subhead">Managers who can invite</h3><p class="small-text muted">${esc(d.error)}</p></div>`;
 const rows=(d.managers||[]).map(m=>`<li class="row space"><span><strong>${esc(m.name)}</strong><small class="muted"> ${esc(m.email||'')}</small></span><button type="button" class="btn small${m.canInvite?'':' primary'}" data-fin="invite-permission" data-id="${esc(m.userId)}" data-on="${m.canInvite?'0':'1'}" data-rev="${esc(String(m.revision||0))}" ${d.ready===false?'disabled':''}>${m.canInvite?'Stop inviting':'Allow to invite'}</button></li>`).join('');
 return `<div><h3 class="fin-subhead">Managers who can invite</h3><p class="label-help">A manager you allow can invite agents to Sales, Support or Buying & Shipping. They cannot invite managers or finance agents, and the people they invite start on Limited access.${d.ready===false?' Apply user-setup-schema.sql to turn this on.':''}</p>${rows?`<ul class="fin-inviters">${rows}</ul>`:'<p class="small-text muted">No active manager accounts yet. Invite one above with \'Join as manager\'.</p>'}</div>`;
}
async function finLoadInviters(owner){
 try{const r=await api('/api/admin/invite-permissions',{quiet:true});if(owner!==finOwner())return;FIN.inviters={ready:r?.ready!==false,managers:Array.isArray(r?.managers)?r.managers:[]};}
 catch(error){if(owner!==finOwner())return;FIN.inviters={error:error.message||'Managers could not be loaded.'};}
 finDrawInviteCard();
}
async function finSaveInviter(id,on,rev){
 const owner=FIN.owner;
 try{await api('/api/admin/invite-permissions',{method:'POST',body:{userId:id,canInvite:on,expectedRevision:rev}});toast(on?'That manager can now invite agents.':'That manager can no longer invite.');}
 catch(error){toast(error.message||'The setting could not be saved.',true);}
 if(owner===finOwner())await finLoadInviters(owner);
}
/* Managers see the invite card on My team, once the administrator allows it. */
function finInviteCardForTeam(){if(S.user?.role!=='manager')return '';finBind();return finInviteCard();}
function finInviteCard(){
 if(!finInviteAllowed())return '';
 finClaim();setTimeout(finLoadInvites,0);
 return `<section class="card fin-invite-card" data-fin-invites aria-label="Invite by email">${finInviteCardInner()}</section>`;
}
/** Same rule as normalizePhone on the server: + and 8 to 15 digits, or a 10-digit US number. */
function finPhoneValid(phone){
 if(phone.length>30||/[^0-9+().\s-]/.test(phone))return false;
 const digits=phone.replace(/\D/g,'');
 if(phone.startsWith('+'))return /^[1-9]\d{7,14}$/.test(digits);
 return /^1?\d{10}$/.test(digits);
}
function finInviteValues(values){
 const name=String(values.name||'').trim(),email=String(values.email||'').trim().toLowerCase();
 if(name.length<2||name.length>120)finIssue('Enter a name between 2 and 120 characters.','name');
 if(!finEmailValid(email))finIssue('Enter a valid email address.','email');
 if(!(FIN.invites?.dashboards||[]).some(d=>d.value===values.dashboard))finIssue('Choose the dashboard: Sales agent, Support agent, Finance agent or Buying & Shipping.','dashboard');
 const phone=String(values.phone||'').trim();if(phone&&!finPhoneValid(phone))finIssue('Enter the phone number with country code, for example +1 555 555 0100, or leave it empty.','phone');
 const domains=FIN.invites?.emailDomains||[];if(domains.length&&!domains.includes(email.split('@').pop()))finIssue(`Use a company email address ending in ${domains.map(d=>'@'+d).join(' or ')}.`,'email');
 const justcallLine=String(values.justcallLine||'').trim();if(justcallLine&&!finPhoneValid(justcallLine))finIssue('Enter the JustCall number with country code, for example +1 555 555 0100, or leave it empty.','justcallLine');
 const justcallEmail=String(values.justcallEmail||'').trim().toLowerCase();if(justcallEmail&&!finEmailValid(justcallEmail))finIssue('Enter the JustCall login email, or leave it empty.','justcallEmail');
 const asManager=values.asManager===true&&!!(FIN.invites?.dashboards||[]).find(d=>d.value===values.dashboard)?.managerLabel;
 const jobTitle=String(values.jobTitle||'').trim();if(jobTitle.length>120)finIssue('Keep the job title under 120 characters.','jobTitle');
 return {name,email,...(phone?{phone}:{}),dashboard:values.dashboard,jobTitle,...(justcallLine?{justcallLine}:{}),...(justcallEmail?{justcallEmail}:{}),...(asManager?{asManager}:{}),assistant:values.assistant!==false,dialer:values.dialer!==false};
}
async function finSubmitInvite(){
 const form=finInviteFormState();if(form.saving||FIN.inviteBusy)return null;
 let values;
 try{values=finInviteValues(form.values);}catch(error){form.error=error.message;finDrawInviteCard();$('#fin-invite-'+error.field)?.focus?.();return null;}
 form.saving=true;form.error='';FIN.inviteBusy=true;finDrawInviteCard();const owner=FIN.owner;
 try{
  const result=await api('/api/invites',{method:'POST',body:{requestId:form.requestId,...values}});
  if(owner!==finOwner())return null;
  FIN.inviteResult={owner,invite:result.invite,link:result.link||null,email:result.email||{}};
  FIN.inviteForm=null;
  toast(result.email?.status==='sent'?'Invitation emailed to '+values.email+'.':'Invitation created. Send the link yourself.');
  await finLoadInvites();return result;
 }catch(error){
  if(owner!==finOwner())return null;
  if(error?.data?.code==='INVITE_CONFLICT')form.requestId=finRequestId();
  form.error=error.message||'The invitation could not be created.';form.saving=false;finDrawInviteCard();return null;
 }finally{if(owner===finOwner()){FIN.inviteBusy=false;if(FIN.inviteForm===form)form.saving=false;}}
}
async function finSuggestInvite(){
 const form=finInviteFormState(),title=String($('#fin-invite-jobTitle')?.value??form.values.jobTitle??'').trim();form.values.jobTitle=title;
 if(title.length<2){form.suggestion={busy:false,text:'Enter a job title first.'};finDrawInviteCard();$('#fin-invite-jobTitle')?.focus?.();return null;}
 if(form.suggestion?.busy)return null;
 form.suggestion={busy:true,text:''};finDrawInviteCard();const owner=FIN.owner;
 try{
  const r=await api('/api/invites/suggest',{method:'POST',body:{title}});if(owner!==finOwner()||FIN.inviteForm!==form)return null;
  const match=(FIN.invites?.dashboards||[]).find(d=>d.value===r.dashboard);
  if(match)form.values.dashboard=match.value;
  form.suggestion={busy:false,text:match?`Suggested: ${match.label}. ${r.reason||''} Check it before you send; access starts as Limited.`:(r.reason||'No clear match. Pick the dashboard yourself.')};
 }catch(error){if(owner!==finOwner()||FIN.inviteForm!==form)return null;form.suggestion={busy:false,text:error.message||'No suggestion right now. Pick the dashboard yourself.'};}
 finDrawInviteCard();return form.suggestion;
}
async function finInviteAction(kind,id){
 if(FIN.inviteBusy)return null;
 if(kind==='revoke'&&FIN.inviteConfirm!==id){FIN.inviteConfirm=id;finDrawInviteCard();return null;}
 FIN.inviteBusy=true;FIN.inviteConfirm='';const owner=FIN.owner;
 try{
  const result=await api('/api/invites/'+encodeURIComponent(id)+'/'+kind,{method:'POST',body:{}});
  if(owner!==finOwner())return null;
  if(kind==='resend'){FIN.inviteResult={owner,invite:result.invite,link:result.link||null,email:result.email||{}};toast(result.email?.status==='sent'?'A new invitation was emailed to '+(result.invite?.email||'the team member')+'.':'New invitation link created. Send it yourself.');}
  else toast('Invitation cancelled. The link no longer works.');
  await finLoadInvites();return result;
 }catch(error){if(owner===finOwner()){toast(error.message||'The invitation could not be changed.',true);finDrawInviteCard();}return null;}
 finally{if(owner===finOwner())FIN.inviteBusy=false;}
}
async function finCopyInviteLink(){
 const link=FIN.inviteResult?.link;if(!link)return;
 try{await navigator.clipboard.writeText(link);toast('Invitation link copied.');}
 catch{const field=$('[data-fin-invite-link]');field?.select?.();toast('Copy is unavailable. Select the link and copy it.',true);}
}

/* ---------- Email & calls ---------- */
function finComposeState(){
 const box=FIN.inbox;
 if(!box.compose)box.compose={requestId:finRequestId(),values:{to:box.contact||'',subject:'',body:''},error:'',saving:false};
 return box.compose;
}
function finInboxContacts(){
 const contacts=FIN.inbox.data?.contacts||[];
 if(!contacts.length)return `<p class="small-text muted fin-pad">No conversations yet. Messages you send appear here, grouped by contact.</p>`;
 return `<ul class="fin-contacts">${contacts.map(c=>`<li><button type="button" class="fin-contact${c.email===FIN.inbox.contact?' is-on':''}" data-fin="contact" data-email="${esc(c.email)}"${c.email===FIN.inbox.contact?' aria-current="true"':''}><strong>${esc(c.email)}</strong><small>${esc(String(c.count))} message${c.count===1?'':'s'} · ${esc(finTime(c.lastAt))}</small></button></li>`).join('')}</ul>`;
}
function finThreadMarkup(){
 const box=FIN.inbox;
 if(!box.contact)return empty('Choose a conversation','Pick a contact on the left, or write a new email below.','mail');
 if(!box.thread.length)return `<p class="small-text muted fin-pad">No messages with ${esc(box.contact)} yet.</p>`;
 // Oldest first, so the newest message is at the bottom like a conversation.
 return `<ol class="fin-thread">${[...box.thread].reverse().map(m=>`<li class="fin-message"><header><strong>${esc(m.subject)}</strong>${finPill(FIN_EMAIL_STATUS,m.status)}</header><p class="fin-message-body">${esc(m.body)}</p><footer>${esc(m.sentByName||'Team member')} · ${esc(finTime(m.createdAt))}${m.relatedType?` · ${esc(human(m.relatedType))}`:''}</footer></li>`).join('')}</ol>`;
}
function finComposeMarkup(){
 const c=finComposeState(),v=c.values,r=FIN.inbox.composeResult,mailto=finSafeMailto(r?.mailto);
 const fallback=r&&r.status!=='sent'?`<div class="alert warning" role="status">${icon('mail')}<div><p>${r.status==='not_configured'?'Server email isn\'t connected yet. The message was saved here; open it in your own email app to send it.':'The server could not deliver this email. Open it in your own email app to send it.'}</p>${mailto?`<a class="btn" href="${esc(mailto)}" rel="noopener noreferrer">${icon('mail')}Open in my email app</a>`:''}</div></div>`:'';
 return `<section class="card fin-card fin-compose"><div class="card-header"><h2>Write an email</h2></div><form data-fin-form="email" class="card-body stack" novalidate autocomplete="off">${fallback}<label for="fin-mail-to">To<input id="fin-mail-to" type="email" maxlength="254" required data-fin-mail="to" value="${esc(v.to)}" placeholder="customer@example.com"></label><label for="fin-mail-subject">Subject<input id="fin-mail-subject" maxlength="200" required data-fin-mail="subject" value="${esc(v.subject)}"></label><label for="fin-mail-body">Message<textarea id="fin-mail-body" rows="6" maxlength="10000" required data-fin-mail="body">${esc(v.body)}</textarea><span class="label-help">Your name is added as the signature. Never send card numbers by email.</span></label><div role="alert">${c.error?`<div class="alert error">${icon('info')}<p>${esc(c.error)}</p></div>`:''}</div><div class="fin-form-foot"><span></span><button type="submit" class="btn primary" ${c.saving?'disabled':''}>${c.saving?'<span class="spinner"></span>Sending':icon('mail')+'Send email'}</button></div></form></section>`;
}
function finCallMarkup(){
 const box=FIN.inbox,prefs=box.prefs;let href='https://app.justcall.io/dialer';
 try{if(box.phone)href=finDialerLink(box.phone);}catch{}
 const line=prefs?.justcallLine?`<p class="small-text">Your JustCall line: <strong>${esc(prefs.justcallLine)}</strong></p>`:`<p class="small-text muted">No JustCall line saved yet.${S.meta?.crm?.canRead?' <button type="button" class="link-button" data-route="crm/settings">Set it in Calls &amp; email</button>':''}</p>`;
 return `<section class="card fin-card fin-call"><div class="card-header"><h2>${icon('support')} Call</h2><span class="badge">JustCall</span></div><div class="card-body stack">${line}${prefs?.justcallEmail?`<p class="small-text muted">JustCall account: ${esc(prefs.justcallEmail)}</p>`:''}<label for="fin-call-phone">Phone number<input id="fin-call-phone" type="tel" maxlength="30" data-fin-phone value="${esc(box.phone)}" placeholder="+15551234567" autocomplete="off"><span class="label-help">Use the full number with + and country code.</span></label><div role="alert" data-fin-call-error>${box.callError?`<div class="alert error"><p>${esc(box.callError)}</p></div>`:''}</div><a class="btn primary fin-call-btn" data-fin="call" href="${esc(href)}" target="_blank" rel="noopener noreferrer">${icon('support')}Call with JustCall</a><p class="label-help">Opens the official JustCall dialer in a new tab. Check the number there and choose Call. The portal does not start calls by itself.</p></div></section>`;
}
function finDrawInbox(){
 const page=$('#page');if(!page)return;const data=FIN.inbox.data||{};
 page.innerHTML=`<div class="fin">${pageHeader('Email & calls','Email customers from the portal and call them with JustCall. Every message stays with its contact.',`<button type="button" class="btn primary" data-fin="compose-new">${icon('plus')}New email</button>`,'COMMUNICATION')}${data.configured===false?`<div class="alert warning fin-notice">${icon('mail')}<p>Server email isn't connected yet. Messages are saved here and open in your own email app.</p></div>`:''}<div class="fin-inbox"><section class="card fin-card fin-conversations"><div class="card-header"><h2>Conversations</h2><span class="badge">${esc(String((data.contacts||[]).length))}</span></div>${finInboxContacts()}</section><div class="fin-inbox-main"><section class="card fin-card"><div class="card-header"><h2>${esc(FIN.inbox.contact||'Conversation')}</h2>${FIN.inbox.contact?`<button type="button" class="btn small" data-fin="reply" data-email="${esc(FIN.inbox.contact)}">${icon('mail')}Email this contact</button>`:''}</div><div class="card-body">${finThreadMarkup()}</div></section>${finComposeMarkup()}</div>${finCallMarkup()}</div></div>`;
}
async function finLoadThread(contact){
 const result=await api('/api/email/messages?'+new URLSearchParams({contact}));
 return Array.isArray(result?.rows)?result.rows:[];
}
async function renderInboxWorkspace({params,requestId}){
 finClaim();pauseFinanceView();const epoch=FIN.epoch,box=FIN.inbox;
 const contact=String(params?.get('contact')||'').trim().toLowerCase(),to=String(params?.get('to')||'').trim();
 if(contact)box.contact=contact;
 if(to){box.compose=null;finComposeState().values.to=to;}
 const [list,settings]=await Promise.allSettled([api('/api/email/messages'),api('/api/crm/settings',{quiet:true})]);
 if(!finCurrent(epoch,requestId))return;
 if(list.status!=='fulfilled')throw list.reason;
 box.data=list.value||{};
 if(settings.status==='fulfilled'){try{box.prefs=typeof crmSettings==='function'?crmSettings(settings.value).preferences:settings.value?.preferences||null;}catch{box.prefs=null;}}
 box.thread=[];
 if(box.contact){try{box.thread=await finLoadThread(box.contact);}catch(error){toast(error.message,true);}if(!finCurrent(epoch,requestId))return;}
 finDrawInbox();
}
async function finSelectContact(email){
 const box=FIN.inbox,epoch=FIN.epoch;box.contact=email;box.thread=[];
 if(!box.compose?.values.subject&&!box.compose?.values.body){box.compose=null;}
 finComposeState().values.to||=email;
 try{const rows=await finLoadThread(email);if(epoch!==FIN.epoch||box.contact!==email)return;box.thread=rows;}catch(error){toast(error.message,true);}
 finDrawInbox();
}
/** Sends the compose form. Its requestId is reused when the same message is retried. */
async function finSendEmail(){
 const box=FIN.inbox,c=finComposeState();if(c.saving)return null;
 const to=String(c.values.to||'').trim().toLowerCase(),subject=String(c.values.subject||'').trim(),body=String(c.values.body||'');
 const fail=(message,field)=>{c.error=message;finDrawInbox();$('#fin-mail-'+field)?.focus?.();return null;};
 if(!finEmailValid(to))return fail('Enter one valid recipient email.','to');
 if(!subject||subject.length>200)return fail('Enter a subject up to 200 characters.','subject');
 if(!body.trim()||body.length>10000)return fail('Enter a message up to 10,000 characters.','body');
 if(finHasSensitiveDigits(body))return fail('Never send card or bank account numbers by email.','body');
 c.saving=true;c.error='';finDrawInbox();const owner=FIN.owner,epoch=FIN.epoch;
 try{
  const result=await api('/api/email/send',{method:'POST',body:{requestId:c.requestId,to,subject,body}});
  if(owner!==finOwner())return null;
  const status=result.email?.status||result.message?.status||'sent';
  box.composeResult={status,mailto:result.email?.mailto||''};
  box.compose=null;box.contact=to;
  toast(status==='sent'?'Email sent to '+to+'.':'Message saved. Open it in your email app to send it.',status!=='sent');
  if(epoch===FIN.epoch){try{const [list,rows]=await Promise.all([api('/api/email/messages',{quiet:true}),finLoadThread(to)]);if(epoch===FIN.epoch&&owner===finOwner()){box.data=list||box.data;box.thread=rows;}}catch{}}
  if(epoch===FIN.epoch)finDrawInbox();
  return result;
 }catch(error){
  if(owner!==finOwner())return null;
  c.saving=false;c.error=error.message||'The email could not be sent.';if(epoch===FIN.epoch)finDrawInbox();return null;
 }
}
function finPrepareCall(anchor){
 const box=FIN.inbox;
 try{const link=finDialerLink(box.phone);box.callError='';anchor.href=link;const host=$('[data-fin-call-error]');if(host)host.innerHTML='';return link;}
 catch(error){box.callError=error.message;const host=$('[data-fin-call-error]');if(host)host.innerHTML=`<div class="alert error"><p>${esc(error.message)}</p></div>`;return null;}
}

/* ---------- Team activity (administrators and managers) ---------- */
/** "just now", "5 min ago", "3 h ago", "2 days ago" relative to now. */
function finRelative(value,now=Date.now()){
 const at=Date.parse(value);if(!Number.isFinite(at))return 'never';
 const minutes=Math.max(0,Math.round((now-at)/60000));
 if(minutes<1)return 'just now';if(minutes<60)return `${minutes} min ago`;
 const hours=Math.round(minutes/60);if(hours<24)return `${hours} h ago`;
 const days=Math.round(hours/24);return `${days} day${days===1?'':'s'} ago`;
}
function finActivityRoute(windowKey,user){const params=new URLSearchParams({window:windowKey});if(user)params.set('user',user);return 'team-activity?'+params;}
function finActivityTiles(t){
 return `<section class="metrics fin-metrics fin-activity-metrics" aria-label="Team totals">${finMetric('Team members',String(Number(t.people)||0),'Sign-in accounts','users')}${finMetric('Online now',String(Number(t.online)||0),'Signed in and active','check')}${finMetric('Active in period',String(Number(t.activeInWindow)||0),'Took at least one action','activity')}${finMetric('Actions',String(Number(t.actions)||0),'Recorded in the activity log','activity')}${finMetric('Emails',String(Number(t.emails)||0),'Sent from the portal','mail')}${finMetric('Invoices',String(Number(t.invoices)||0),'Created','note')}${finMetric('Payments',String(Number(t.payments)||0),'Recorded','sales')}</section>`;
}
function finPresence(user){return user.online?`<span class="fin-presence is-online"><span class="fin-presence-dot" aria-hidden="true"></span>Online</span>`:`<span class="fin-presence"><span class="fin-presence-dot" aria-hidden="true"></span>${user.lastSeenAt?'Last seen '+esc(finRelative(user.lastSeenAt)):'Not seen yet'}</span>`;}
function finActivityUsers(users,focus){
 if(!users.length)return empty('No team members','Team accounts appear here once they exist.','users');
 const n=v=>esc(String(Number(v)||0));
 return `<div class="table-wrap fin-table fin-activity-table"><table><thead><tr><th scope="col">Person</th><th scope="col">Status</th><th scope="col">Actions</th><th scope="col">Opened</th><th scope="col">Status updates</th><th scope="col">Notes</th><th scope="col">Follow-ups</th><th scope="col">Deals</th><th scope="col">Sign-ins</th><th scope="col">Emails</th><th scope="col">Invoices</th><th scope="col">Payments</th><th scope="col">Last action</th></tr></thead><tbody>${users.map(user=>{const c=user.counts||{},last=user.lastAction;return `<tr class="fin-row${user.id===focus?' is-focus':''}${user.active===false?' is-inactive':''}" data-route="${esc(finActivityRoute(FIN.activity.window,user.id))}" tabindex="0" aria-label="Show activity for ${esc(user.name)}"><td><strong>${esc(user.name)}</strong><small>${esc(human(user.role||''))}${(user.teams||[]).length?' · '+esc(user.teams.map(team=>human(team)).join(', ')):''}${user.active===false?' · inactive':''}</small></td><td>${finPresence(user)}</td><td class="fin-num"><strong>${n(c.total)}</strong></td><td class="fin-num">${n(c.opened)}</td><td class="fin-num">${n(c.statuses)}</td><td class="fin-num">${n(c.notes)}</td><td class="fin-num">${n(c.followups)}</td><td class="fin-num">${n(c.deals)}</td><td class="fin-num">${n(c.signins)}</td><td class="fin-num">${n(c.emails)}</td><td class="fin-num">${n(c.invoices)}<small>${esc(finDollars(c.invoiceCents))}</small></td><td class="fin-num">${n(c.payments)}<small>${esc(finDollars(c.paymentCents))}</small></td><td>${last?`${esc(last.label||human(last.action))}<small>${esc(finRelative(last.at))}${last.module?' · '+esc(human(last.module)):''}</small>`:'<span class="muted">No activity yet</span>'}</td></tr>`;}).join('')}</tbody></table></div>`;
}
function finActivityFeed(feed){
 if(!feed.length)return `<p class="small-text muted fin-pad">No activity in this period.</p>`;
 return `<ol class="fin-feed">${feed.map(item=>`<li><time datetime="${esc(item.at)}">${esc(finTime(item.at))}</time><div><p><strong>${esc(item.actorName||'Team member')}</strong> ${esc(item.label||human(item.action))}${item.module?` <span class="badge">${esc(human(item.module))}</span>`:''}</p>${item.detail?`<small>${esc(item.detail)}</small>`:''}</div></li>`).join('')}</ol>`;
}
function finDrawActivity(){
 const page=$('#page');if(!page)return;const a=FIN.activity,d=a.data||{},users=Array.isArray(d.users)?d.users:[],feed=Array.isArray(d.feed)?d.feed:[];
 const focusUser=a.user?users.find(user=>user.id===a.user):null;
 const switcher=`<div class="fin-window" role="group" aria-label="Period">${FIN_ACTIVITY_WINDOWS.map(([key,label])=>`<button type="button" class="btn ${a.window===key?'primary':''}" data-route="${esc(finActivityRoute(key,a.user))}" aria-pressed="${a.window===key}">${esc(label)}</button>`).join('')}</div>`;
 page.innerHTML=`<div class="fin">${pageHeader('Team activity','What every team member is doing: who is online, their actions, emails, invoices and payments. Refreshes every minute.','','TEAM OVERSIGHT')}<div class="fin-activity-bar">${switcher}<span class="label-help">Updated ${esc(finTime(d.generatedAt))}</span></div>${finActivityTiles(d.totals||{})}<section class="card fin-card"><div class="card-header"><h2>Team members</h2><span class="badge">${esc(String(users.length))}</span></div>${finActivityUsers(users,a.user)}</section><section class="card fin-card"><div class="card-header"><h2>${focusUser?'Activity · '+esc(focusUser.name):'Activity feed'}</h2>${a.user?`<button type="button" class="btn small" data-route="${esc(finActivityRoute(a.window,''))}">${icon('users')}Show everyone</button>`:`<span class="badge">${esc(String(feed.length))}</span>`}</div>${finActivityFeed(feed)}</section></div>`;
}
async function finLoadActivity(){
 const a=FIN.activity,params=new URLSearchParams({window:a.window});if(a.user)params.set('user',a.user);
 a.data=await api('/api/team-activity?'+params,{quiet:true});return a.data;
}
async function renderTeamActivity({params,requestId}){
 finClaim();pauseFinanceView();const epoch=FIN.epoch;
 if(!finCanSeeActivity()){$('#page').innerHTML=pageHeader('Team activity','Team activity is for administrators and managers.','','TEAM OVERSIGHT')+empty('Not available for your role','Ask an administrator if you need this view.','shield');return;}
 const windowKey=params?.get('window')||'today',user=params?.get('user')||'';
 FIN.activity.window=FIN_ACTIVITY_WINDOWS.some(([key])=>key===windowKey)?windowKey:'today';FIN.activity.user=/^[A-Za-z0-9_.:@-]{1,200}$/.test(user)?user:'';
 await finLoadActivity();
 if(!finCurrent(epoch,requestId))return;
 finDrawActivity();finStartActivityTimer(epoch);
}
/** Refreshes every minute while the page is visible and Team activity is the open route; stops when the route changes. */
function finStartActivityTimer(epoch){
 finStopActivityTimer();
 FIN.activity.timer=setInterval(async()=>{
  if(epoch!==FIN.epoch||splitRoute(S.route||'').path!=='team-activity'||!S.user){finStopActivityTimer();return;}
  if(document.hidden||S.drawer||($('#modal-host')?.children?.length))return;
  try{await finLoadActivity();if(epoch===FIN.epoch&&splitRoute(S.route||'').path==='team-activity')finDrawActivity();}catch{}
 },FIN_ACTIVITY_REFRESH_MS);
}

/* ---------- events ---------- */
function finBind(){
 if(FIN.bound)return;FIN.bound=true;
 document.addEventListener('click',async event=>{
  const target=event.target instanceof Element?event.target.closest('[data-fin]'):null;if(!target)return;
  const action=target.dataset.fin,id=target.dataset.id;
  if(action==='call'){if(!finPrepareCall(target)){event.preventDefault();$('#fin-call-phone')?.focus?.();}return;}
  if(action==='new-invoice'){finOpenInvoiceForm();return;}
  if(action==='add-line'){finChangeLine('add');return;}
  if(action==='remove-line'){finChangeLine('remove',Number(target.dataset.index));return;}
  if(action==='open-invoice'){finOpenInvoice(id);return;}
  if(action==='send'||action==='mark-sent'){target.disabled=true;await finSendInvoice(id,{manual:action==='mark-sent'});if(target.isConnected)target.disabled=false;return;}
  if(action==='invite-copy'){await finCopyInviteLink();return;}
  if(action==='invite-suggest'){await finSuggestInvite();return;}
  if(action==='invite-dismiss'){FIN.inviteResult=null;finDrawInviteCard();return;}
  if(action==='invite-permission'){await finSaveInviter(id,target.dataset.on==='1',Number(target.dataset.rev)||0);return;}
  if(action==='invite-reload'){FIN.invites=null;finDrawInviteCard();await finLoadInvites();return;}
  if(action==='invite-resend'||action==='invite-revoke'){await finInviteAction(action==='invite-resend'?'resend':'revoke',id);return;}
  if(action==='contact'){await finSelectContact(target.dataset.email);return;}
  if(action==='reply'||action==='compose-new'){const box=FIN.inbox;box.compose=null;box.composeResult=null;finComposeState().values.to=action==='reply'?target.dataset.email||'':'';finDrawInbox();$(action==='reply'?'#fin-mail-subject':'#fin-mail-to')?.focus?.();return;}
 });
 document.addEventListener('keydown',event=>{
  if(!((event.key==='Enter'||event.key===' ')&&event.target instanceof Element))return;
  if(event.target.matches('tr[data-fin="open-invoice"]')){event.preventDefault();finOpenInvoice(event.target.dataset.id);}
  else if(event.target.matches('tr.fin-row[data-route]')){event.preventDefault();navigate(event.target.dataset.route);}
 });
 document.addEventListener('input',event=>{
  const el=event.target instanceof Element?event.target:null;if(!el)return;
  if(el.matches('[data-fin-search]')){FIN.q=el.value.trim().slice(0,80);clearTimeout(FIN.searchTimer);FIN.searchTimer=setTimeout(finReloadList,350);return;}
  if(FIN.form&&el.closest('[data-fin-form="invoice"]')){
   if(el.dataset.finField&&Object.hasOwn(FIN.form.values,el.dataset.finField))FIN.form.values[el.dataset.finField]=el.value;
   else if(el.dataset.finItem!==undefined){const item=FIN.form.values.items[Number(el.dataset.finItem)];if(item&&Object.hasOwn(item,el.dataset.itemField))item[el.dataset.itemField]=el.value;}
   const totals=$('.drawer [data-fin-totals]');if(totals)totals.innerHTML=finTotalsMarkup(FIN.form.values);return;
  }
  if(el.dataset.finPay&&FIN.payForm){FIN.payForm.values[el.dataset.finPay]=el.value;return;}
  if(el.dataset.finInvite){const form=finInviteFormState();if(el.type==='radio'){if(el.checked)form.values.dashboard=el.value;}else if(el.type==='checkbox')form.values[el.dataset.finInvite]=el.checked;else form.values[el.dataset.finInvite]=el.value;return;}
  if(el.dataset.finMail){finComposeState().values[el.dataset.finMail]=el.value;return;}
  if(el.matches('[data-fin-phone]')){FIN.inbox.phone=el.value;const anchor=$('[data-fin="call"]');if(anchor){try{anchor.href=finDialerLink(el.value);}catch{anchor.href='https://app.justcall.io/dialer';}}}
 });
 document.addEventListener('change',event=>{
  const el=event.target instanceof Element?event.target:null;if(!el)return;
  if(el.matches('[data-fin-status]')){FIN.status=FIN_STATUS_FILTERS.some(([value])=>value===el.value)?el.value:'';finReloadList();return;}
  if(el.dataset.finPay&&FIN.payForm){FIN.payForm.values[el.dataset.finPay]=el.value;return;}
  if(el.dataset.finInvite&&el.type==='checkbox'){finInviteFormState().values[el.dataset.finInvite]=el.checked;return;}
  if(el.dataset.finInvite==='dashboard'&&el.checked){finInviteFormState().values.dashboard=el.value;$$('.fin-dash').forEach(card=>card.classList.toggle('is-on',card.contains(el)));}
 });
 document.addEventListener('submit',async event=>{
  const form=event.target instanceof Element?event.target.closest('[data-fin-form]'):null;if(!form)return;event.preventDefault();
  const kind=form.dataset.finForm;
  if(kind==='invoice')await finSubmitInvoice();
  else if(kind==='payment'){const data=new FormData(form);await finRecordPayment(form.dataset.id,{method:String(data.get('method')||''),amount:String(data.get('amount')||''),reference:String(data.get('reference')||''),receivedAt:String(data.get('receivedAt')||''),note:String(data.get('note')||'')});}
  else if(kind==='void'){const data=new FormData(form);await finVoidInvoice(form.dataset.id,String(data.get('reason')||''));}
  else if(kind==='invite'){const data=new FormData(form),state=finInviteFormState();state.values={name:String(data.get('name')||''),email:String(data.get('email')||''),phone:String(data.get('phone')||''),dashboard:String(data.get('dashboard')||''),jobTitle:String(data.get('jobTitle')||''),justcallLine:String(data.get('justcallLine')||''),justcallEmail:String(data.get('justcallEmail')||''),asManager:data.get('asManager')==='on',assistant:data.get('assistant')==='on',dialer:data.get('dialer')==='on'};await finSubmitInvite();}
  else if(kind==='email'){const c=finComposeState();for(const key of ['to','subject','body']){const field=form.querySelector(`[data-fin-mail="${key}"]`);if(field)c.values[key]=field.value;}await finSendEmail();}
 });
}

/* ---------- routing hooks (wrap the shell's router without editing it) ---------- */
const finBaseNormalizeRoute=normalizeRoute,finBaseBuildNav=buildNav,finBaseNavigate=navigate,finBaseRenderRoute=renderRoute;
normalizeRoute=function(route){const {path,query}=splitRoute(route);if(path==='finance'||path==='admin/finance')return 'finance'+(query?'?'+query:'');if(path==='inbox'||path==='admin/inbox')return 'inbox'+(query?'?'+query:'');if(path==='team-activity'||path==='admin/team-activity')return 'team-activity'+(query?'?'+query:'');return finBaseNormalizeRoute(route);};
buildNav=function(){
 const result=finBaseBuildNav.apply(this,arguments);
 if(S.user){finClaim();finInsertNav();if(FIN.access===null)finLoadAccess();}
 return result;
};
navigate=function(route,options){
 const result=finBaseNavigate.call(this,route,options),{path}=splitRoute(S.route);
 if(['finance','inbox','team-activity'].includes(path)){const crumb=$('#breadcrumb-current');if(crumb)crumb.textContent=path==='finance'?'Finance desk':path==='inbox'?'Email & calls':'Team activity';}
 return result;
};
renderRoute=async function(options={}){
 const {path,query}=splitRoute(S.route);
 if(!['finance','inbox','team-activity'].includes(path)){pauseFinanceView();return finBaseRenderRoute.call(this,options);}
 const request=++S.request;
 // The same pause hooks the shell's router runs for every workspace that is not shown.
 if(typeof pauseChatWorkspaceView==='function')pauseChatWorkspaceView();if(typeof pauseCrmView==='function')pauseCrmView();if(typeof pauseCollaborationView==='function')pauseCollaborationView();if(typeof clearTeamPresenceView==='function')clearTeamPresenceView();if(typeof pauseReviewsWorkspaceView==='function')pauseReviewsWorkspaceView();if(typeof pauseLogisticsView==='function')pauseLogisticsView();if(typeof pauseInventoryView==='function')pauseInventoryView();if(typeof pauseOwnerView==='function')pauseOwnerView();
 if(!options?.silent)$('#page').innerHTML='<div class="loading"><span class="spinner"></span>Loading workspace…</div>';
 finBind();
 try{const params=new URLSearchParams(query);if(path==='finance')await renderFinanceDesk({params,requestId:request});else if(path==='team-activity')await renderTeamActivity({params,requestId:request});else await renderInboxWorkspace({params,requestId:request});}
 catch(error){if(request===S.request&&S.user)$('#page').innerHTML=pageHeader('Workspace unavailable',path==='finance'?'The finance desk did not load.':path==='team-activity'?'Team activity did not load.':'Email & calls did not load.')+errorPanel(companyText(error.message));}
};
if(typeof manualUserDirectoryHelp==='function'){
 const finBaseDirectoryHelp=manualUserDirectoryHelp;
 manualUserDirectoryHelp=function(){finBind();return (S.user?.role==='admin'?finInviteCard():'')+finBaseDirectoryHelp.apply(this,arguments);};
}
if(typeof renderOverview==='function'){
 const finBaseRenderOverview=renderOverview;
 // A compact quick action on the dashboard header for Email & calls.
 renderOverview=async function(request){
  const result=await finBaseRenderOverview.apply(this,arguments);
  if(request===S.request&&S.user){const actions=$('#page .page-header .page-actions');if(actions&&!actions.querySelector?.('[data-route="inbox"]'))actions.insertAdjacentHTML('beforeend',`<button type="button" class="btn fin-quick" data-route="inbox">${icon('mail')}Email &amp; calls</button>`);}
  return result;
 };
}
