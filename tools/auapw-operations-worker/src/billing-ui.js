/* Quotes & invoices (everyone), Finance books (finance, managers, admins) and Rules & alerts (everyone).
 * Data comes from /api/billing/*, /api/books/* and /api/compliance/*. Money is typed in dollars and sent as whole
 * cents. Card numbers are never typed here: a phone charge opens Authorize.Net's own secure page in a new tab, and
 * only after the customer approved the amount and the ID check passed. */
const BILL={bound:false,epoch:0,meta:null,tab:'quotes',scope:'all',lines:[{description:'',quantity:1,price:''}],booksTab:'daily',match:null,settingsEdit:'',busy:false};
const BILL_ROUTES=['billing','books','rules-alerts'];
const BILL_QUOTE_STATUS={draft:['Draft',''],sent:['Sent','blue'],accepted:['Accepted','good'],declined:['Declined','bad'],converted:['Invoiced','good'],void:['Void','bad']};
const BILL_INV_STATUS={draft:['Draft',''],sent:['Sent','blue'],partial:['Partly paid','warn'],paid:['Paid','good'],void:['Void','bad']};
const BILL_SETTING_FIELDS={
 card_online:[],
 zelle:[['handle','Zelle email or phone'],['recipientName','Name customers see in Zelle'],['note','Note for customers']],
 bank_transfer:[['bankName','Bank name'],['accountName','Account name'],['routingNumber','Routing number'],['accountNumber','Account number'],['note','Note for customers']],
 wire:[['bankName','Bank name'],['bankAddress','Bank address'],['accountName','Account name'],['routingNumber','Routing (ABA) number'],['accountNumber','Account number'],['swift','SWIFT code (international)'],['note','Note for customers']],
 check:[['payTo','Pay to'],['mailingAddress','Mailing address'],['note','Note for customers']],
 pay_later:[['note','Note for customers']],emi:[['note','Note for customers']]};

/* ---------- helpers ---------- */
function billCents(value){const raw=String(value??'').trim().replace(/^\$\s*/,'').replace(/,/g,'');if(raw==='')return 0;if(!/^\d{1,9}(\.\d{0,2})?$/.test(raw))return null;const [w,f='']=raw.split('.');return Number(w)*100+Number((f+'00').slice(0,2));}
function billMoney(cents){return new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format((Number(cents)||0)/100);}
function billDate(v){if(!v)return '—';const d=new Date(/^\d{4}-\d{2}-\d{2}$/.test(v)?v+'T12:00:00Z':v);return Number.isNaN(d.getTime())?'—':d.toLocaleDateString(undefined,{month:'short',day:'numeric',year:'numeric'});}
function billBadge(map,status){const [label,tone]=map[status]||[status,''];return `<span class="badge ${tone?'badge-'+tone:''}">${esc(label)}</span>`;}
function billIsManager(){return ['manager','admin'].includes(S.user?.role);}
function billLive(epoch){return epoch===BILL.epoch&&S.user;}
function billFail(error){toast(error?.message||'That did not work. Try again.',true);}
function billFormData(form){const out={};for(const el of form.elements){if(!el.name)continue;if(el.type==='checkbox'){if(!out[el.name])out[el.name]=[];if(el.checked)out[el.name].push(el.value);}else out[el.name]=el.value;}return out;}
function billNav(route,label,ico){return `<button type="button" class="nav-item" data-route="${route}">${icon(ico)}${esc(label)}</button>`;}
function billInsertNav(){
 const nav=$('#primary-nav');if(!nav||!S.user)return;let inner=String(nav.innerHTML||''),html='';
 if(!inner.includes('data-route="billing"'))html+=billNav('billing','Quotes & invoices','sales');
 if(BILL.meta?.access?.seeAll&&!inner.includes('data-route="books"'))html+=billNav('books','Finance books','activity');
 if(!inner.includes('data-route="rules-alerts"'))html+=billNav('rules-alerts','Rules & alerts','shield');
 if(!html)return;const anchor=inner.includes('data-route="inbox"')?'data-route="inbox"':'data-route="departments"',at=inner.indexOf(anchor),start=at<0?-1:inner.lastIndexOf('<button',at);
 nav.innerHTML=start<0?inner+html:inner.slice(0,start)+html+inner.slice(start);
}
async function billLoadMeta(force=false){if(BILL.meta&&!force)return BILL.meta;try{BILL.meta=await api('/api/billing/meta',{quiet:true});billInsertNav();}catch{BILL.meta=BILL.meta||null;}return BILL.meta;}

/* ---------- quotes & invoices ---------- */
async function renderBilling({params}){
 const epoch=BILL.epoch,meta=await billLoadMeta();if(!billLive(epoch))return;
 const access=meta?.access||{};
 if(params.get('quote'))return renderBillQuote(params.get('quote'),epoch);
 if(params.get('invoice'))return renderBillInvoice(params.get('invoice'),epoch);
 if(params.get('new')==='quote')return renderBillQuoteForm();
 BILL.tab=params.get('tab')==='invoices'?'invoices':'quotes';
 const scope=access.seeAll?(params.get('scope')==='mine'?'mine':'all'):'mine';
 const path=BILL.tab==='quotes'?'/api/billing/quotes':'/api/billing/invoices',result=await api(`${path}?scope=${scope}`);if(!billLive(epoch))return;
 const tabs=`<div class="bill-tabs" role="tablist">${[['quotes','Quotes'],['invoices','Invoices']].map(([k,l])=>`<button type="button" role="tab" class="bill-tab ${BILL.tab===k?'active':''}" aria-selected="${BILL.tab===k}" data-route="billing?tab=${k}&scope=${scope}">${l}</button>`).join('')}
 ${access.seeAll?`<span class="bill-spacer"></span><button type="button" class="btn small" data-route="billing?tab=${BILL.tab}&scope=${scope==='all'?'mine':'all'}">${scope==='all'?'Show only mine':'Show everyone'}</button>`:''}</div>`;
 const rows=result.rows||[];
 const table=!rows.length?empty(BILL.tab==='quotes'?'No quotes yet':'No invoices yet',BILL.tab==='quotes'?'Create a quote, send it to the customer, then turn it into an invoice.':'Invoices appear here when a quote is turned into an invoice or finance creates one.','sales'):
  `<div class="table-wrap"><table class="table bill-table"><thead><tr><th>Number</th><th>Customer</th><th>Total</th><th>Status</th>${BILL.tab==='invoices'?'<th>Approval</th>':''}<th>By</th><th>Created</th></tr></thead><tbody>${rows.map(r=>`<tr class="bill-row" data-route="billing?${BILL.tab==='quotes'?'quote':'invoice'}=${esc(r.id)}" tabindex="0"><th scope="row">${esc(r.number)}</th><td>${esc(r.customerName)}</td><td>${esc(billMoney(r.totalCents))}${BILL.tab==='invoices'&&r.balanceCents&&r.balanceCents!==r.totalCents?`<span class="bill-sub">${esc(billMoney(r.balanceCents))} due</span>`:''}</td><td>${billBadge(BILL.tab==='quotes'?BILL_QUOTE_STATUS:BILL_INV_STATUS,r.status)}</td>${BILL.tab==='invoices'?`<td>${r.approvalStatus==='approved'?billBadge({a:['Approved','good']},'a'):'—'}${r.idStatus==='matched'?' '+billBadge({m:['ID checked','good']},'m'):r.idStatus==='not_matched'?' '+billBadge({n:['ID not matched','bad']},'n'):''}</td>`:''}<td>${esc(r.ownerName||r.createdByName||'')}</td><td>${esc(billDate(r.createdAt))}</td></tr>`).join('')}</tbody></table></div>`;
 $('#page').innerHTML=pageHeader('Quotes & invoices','Branded quotes and invoices with your logo. Customers approve and pay on their own secure page.',`<button type="button" class="btn primary" data-route="billing?new=quote">${icon('plus')}New quote</button>`,'SALES & FINANCE')+billGatewayNotice(meta)+tabs+table;
}
function billGatewayNotice(meta){
 const notes=[];if(meta&&!meta.gateway?.configured)notes.push('Card payments are not connected yet: an administrator must add the Authorize.Net API keys.');
 if(meta&&!meta.email?.configured)notes.push('Server email is not set up, so sending opens the message in your own email app.');
 return notes.length?`<div class="alert warning bill-notice">${icon('info')}<div>${notes.map(n=>`<p>${esc(n)}</p>`).join('')}</div></div>`:'';
}
function renderBillQuoteForm(){
 const line=(l,i)=>`<div class="bill-line"><input name="d${i}" aria-label="Part, line ${i+1}" placeholder="Part, for example Used engine 2.5L, 85k miles" value="${esc(l.description)}" maxlength="200" required><input name="q${i}" aria-label="Quantity, line ${i+1}" type="number" min="1" max="999" value="${esc(l.quantity)}" required><input name="p${i}" aria-label="Price, line ${i+1}" inputmode="decimal" placeholder="$0.00" value="${esc(l.price)}" required>${BILL.lines.length>1?`<button type="button" class="icon-btn" data-bill="remove-line" data-index="${i}" aria-label="Remove line ${i+1}">${icon('close')}</button>`:''}</div>`;
 $('#page').innerHTML=pageHeader('New quote','Fill in the parts and terms. You can send it to the customer on the next screen.','','SALES & FINANCE')+
 `<form class="card bill-form" id="bill-quote-form"><div class="card-body">
 <div class="bill-grid"><label>Customer name<input name="customerName" required maxlength="160"></label><label>Customer email<input name="customerEmail" type="email" maxlength="254"></label><label>Customer phone<input name="customerPhone" maxlength="40"></label><label>Vehicle (year, make, model, VIN)<input name="vehicle" maxlength="200"></label><label>Lead or order reference<input name="leadRef" maxlength="120"></label><label>Valid until<input name="validUntil" type="date"></label></div>
 <h3>Parts</h3><div id="bill-lines">${BILL.lines.map(line).join('')}</div><button type="button" class="btn small" data-bill="add-line">${icon('plus')}Add a line</button>
 <div class="bill-grid"><label>Discount<input name="discount" inputmode="decimal" placeholder="$0.00"></label><label>Shipping<input name="shipping" inputmode="decimal" placeholder="$0.00"></label><label>Tax<input name="tax" inputmode="decimal" placeholder="$0.00"></label></div>
 <label>Warranty (shown on the quote)<input name="warranty" required maxlength="300" placeholder="Your warranty for this part"></label>
 <label>Terms (returns, core charge, delivery)<textarea name="terms" rows="3" maxlength="2000"></textarea></label>
 <p class="bill-help">${icon('shield')}Never type card or bank numbers here. Customers pay on the secure payment page.</p>
 <div class="bill-actions"><button class="btn primary" type="submit">Save quote</button><button type="button" class="btn" data-route="billing">Cancel</button></div></div></form>`;
}
function billKeepLines(){const form=$('#bill-quote-form');if(!form)return;BILL.lines=BILL.lines.map((l,i)=>({description:form.elements['d'+i]?.value??l.description,quantity:form.elements['q'+i]?.value??l.quantity,price:form.elements['p'+i]?.value??l.price}));}
async function billSaveQuote(form){
 billKeepLines();const v=billFormData(form);const items=BILL.lines.map((l,i)=>{const c=billCents(l.price);if(c===null)throw new Error(`Check the price on line ${i+1}.`);return {description:l.description.trim(),quantity:Number(l.quantity),unitCents:c};});
 const money=k=>{const c=billCents(v[k]);if(c===null)throw new Error(`Check the ${k} amount.`);return c;};
 const result=await api('/api/billing/quotes',{method:'POST',body:{requestId:crypto.randomUUID(),customerName:v.customerName,customerEmail:v.customerEmail,customerPhone:v.customerPhone,vehicle:v.vehicle,leadRef:v.leadRef,items,discountCents:money('discount'),shippingCents:money('shipping'),taxCents:money('tax'),warranty:v.warranty,terms:v.terms,validUntil:v.validUntil}});
 BILL.lines=[{description:'',quantity:1,price:''}];toast('Quote saved');navigate('billing?quote='+result.quote.id);
}
function billDocLines(doc){return `<div class="table-wrap"><table class="table"><thead><tr><th>Part</th><th>Qty</th><th>Price</th><th>Amount</th></tr></thead><tbody>${(doc.items||[]).map(i=>`<tr><td>${esc(i.description)}</td><td>${esc(i.quantity)}</td><td>${esc(billMoney(i.unitCents))}</td><td>${esc(billMoney(i.quantity*i.unitCents))}</td></tr>`).join('')}</tbody></table></div>
 <dl class="bill-totals"><dt>Subtotal</dt><dd>${esc(billMoney(doc.subtotalCents))}</dd>${doc.discountCents?`<dt>Discount</dt><dd>-${esc(billMoney(doc.discountCents))}</dd>`:''}${doc.shippingCents?`<dt>Shipping</dt><dd>${esc(billMoney(doc.shippingCents))}</dd>`:''}${doc.taxCents?`<dt>Tax</dt><dd>${esc(billMoney(doc.taxCents))}</dd>`:''}<dt>Total</dt><dd><strong>${esc(billMoney(doc.totalCents))}</strong></dd>${doc.paidCents?`<dt>Paid</dt><dd>${esc(billMoney(doc.paidCents))}</dd><dt>Balance due</dt><dd><strong>${esc(billMoney(doc.balanceCents))}</strong></dd>`:''}</dl>`;}
function billOptionBoxes(selected){return `<fieldset class="bill-options"><legend>Ways the customer can pay</legend>${(BILL.meta?.options||[]).map(o=>`<label class="bill-check"><input type="checkbox" name="options" value="${esc(o.value)}" ${selected.includes(o.value)?'checked':''}>${esc(o.label)}</label>`).join('')}</fieldset>`;}
async function renderBillQuote(quoteId,epoch){
 const {quote:qd}=await api('/api/billing/quotes/'+encodeURIComponent(quoteId));if(!billLive(epoch))return;
 const open=['draft','sent','accepted'].includes(qd.status);
 $('#page').innerHTML=pageHeader(`Quote ${qd.number}`,`${qd.customerName}${qd.vehicle?' · '+qd.vehicle:''}`,`<button type="button" class="btn" data-route="billing">Back to quotes</button>`,'SALES & FINANCE')+
 `<div class="bill-two"><section class="card"><div class="card-body"><p>${billBadge(BILL_QUOTE_STATUS,qd.status)} ${qd.expired?'<span class="badge badge-warn">Expired</span>':''} ${qd.acceptedName?`Accepted by ${esc(qd.acceptedName)} on ${esc(billDate(qd.acceptedAt))}`:''}</p>${billDocLines(qd)}<p><strong>Warranty:</strong> ${esc(qd.warranty)}</p>${qd.terms?`<p class="bill-pre">${esc(qd.terms)}</p>`:''}<p class="bill-sub">Valid until ${esc(billDate(qd.validUntil))} · Prepared by ${esc(qd.ownerName)}</p></div></section>
 <section class="card"><div class="card-body bill-steps">${open&&['draft','sent'].includes(qd.status)?`<h3>Send to the customer</h3><p class="bill-sub">${qd.customerEmail?`Emails a branded quote with your logo to ${esc(qd.customerEmail)}, with a link to accept it.`:'Add the customer email to send this quote.'}</p><button type="button" class="btn primary" data-bill="send-quote" data-id="${esc(qd.id)}" ${qd.customerEmail?'':'disabled'}>${qd.status==='sent'?'Send again':'Send quote'}</button><div id="bill-send-result"></div>`:''}
 ${open?`<h3>Turn into an invoice</h3><form id="bill-convert" data-id="${esc(qd.id)}">${billOptionBoxes(['card_online','card_phone','zelle'])}<label>Due date<input type="date" name="dueDate"></label><button class="btn" type="submit">Create invoice</button></form>`:''}
 ${qd.invoiceId?`<p><button type="button" class="btn" data-route="billing?invoice=${esc(qd.invoiceId)}">Open the invoice</button></p>`:''}
 ${open?`<p><button type="button" class="btn danger small" data-bill="void-quote" data-id="${esc(qd.id)}">Void quote</button></p>`:''}</div></section></div>`;
}
async function renderBillInvoice(invoiceId,epoch){
 const d=await api('/api/billing/invoices/'+encodeURIComponent(invoiceId));if(!billLive(epoch))return;
 const inv=d.invoice,b=d.billing,a=d.access,closed=['paid','void'].includes(inv.status),meta=BILL.meta||{};
 const approval=b.approvalStatus==='approved'?`<div class="alert success">${icon('check')}<p>${esc(b.approvedName)} approved ${esc(billMoney(b.approvedCents))} on ${esc(billDate(b.approvedAt))}.${b.approvedCents!==inv.balanceCents?' The balance has changed since, so they must approve again.':''}</p></div>`:`<p class="bill-sub">Not approved yet. The customer approves on their invoice page (pay by card over the phone).</p>`;
 const idDone=b.idStatus==='matched'?`<div class="alert success">${icon('check')}<p>ID matched: ${esc(b.idNameOnCard)} (${esc((meta.idTypes||[]).find(t=>t.value===b.idType)?.label||'')}, ${esc((meta.idMethods||[]).find(t=>t.value===b.idMethod)?.label||'')}) by ${esc(b.idCheckedByName)}.</p></div>`:b.idStatus==='not_matched'?`<div class="alert error">${icon('info')}<p>ID did not match the cardholder. Do not charge this card. Managers have been alerted.</p></div>`:'';
 const idForm=a.canCheckId&&!closed?`<form id="bill-id-check" data-id="${esc(inv.id)}" class="bill-grid"><label>Result<select name="result"><option value="matched">Name on ID matches the cardholder</option><option value="not_matched">Does not match</option></select></label><label>How you checked<select name="method">${(meta.idMethods||[]).map(m=>`<option value="${esc(m.value)}">${esc(m.label)}</option>`).join('')}</select></label><label>Kind of ID<select name="idType">${(meta.idTypes||[]).map(m=>`<option value="${esc(m.value)}">${esc(m.label)}</option>`).join('')}</select></label><label>Name on the ID<input name="nameOnId" required maxlength="160"></label><p class="bill-help">${icon('shield')}Look at the ID on a video call or in person. Do not save a photo or type the ID number.</p><button class="btn" type="submit">Save ID check</button></form>`:'';
 const charge=a.canCharge&&!closed?`<h3>4. Charge the card by phone</h3><p class="bill-sub">Opens Authorize.Net's secure page in a new tab for ${esc(billMoney(inv.balanceCents))}. Type the card the customer reads to you there, never in notes or email.</p><button type="button" class="btn primary" data-bill="phone-charge" data-id="${esc(inv.id)}" ${d.readyToCharge&&d.gateway?.configured?'':'disabled'}>Charge card</button>${d.readyToCharge?'':'<p class="bill-sub">Unlocks after the customer approves this amount and the ID check matches.</p>'}`:'';
 $('#page').innerHTML=pageHeader(`Invoice ${inv.number}`,inv.customerName,`<button type="button" class="btn" data-route="billing?tab=invoices">Back to invoices</button>`,'SALES & FINANCE')+billGatewayNotice(meta)+
 `<div class="bill-two"><section class="card"><div class="card-body"><p>${billBadge(BILL_INV_STATUS,inv.status)}</p>${billDocLines(inv)}
 ${d.payments.length?`<h3>Payments</h3><ul class="bill-list">${d.payments.map(p=>`<li>${esc(billMoney(p.amountCents))} · ${esc(p.method)} · ${esc(p.reference||'')} · ${esc(billDate(p.receivedAt))} · ${esc(p.recordedByName)}</li>`).join('')}</ul>`:''}
 ${d.transactions.length?`<h3>Card attempts</h3><ul class="bill-list">${d.transactions.map(t=>`<li>${t.approved?billBadge({a:['Approved','good']},'a'):billBadge({d:['Declined','bad']},'d')} ${esc(billMoney(t.amountCents))} · ${esc(t.cardBrand)} ${t.cardLast4?'ending '+esc(t.cardLast4):''} · ${esc(t.billingName)} · ${esc(t.channel==='phone'?'phone':'online')}${t.nameMatchesId===false?' · <strong>name does not match ID</strong>':''}</li>`).join('')}</ul>`:''}</div></section>
 <section class="card"><div class="card-body bill-steps">
 ${!closed?`<h3>1. Payment options</h3><form id="bill-options" data-id="${esc(inv.id)}">${billOptionBoxes(b.options||[])}<label>Pay-later application link (optional)<input name="payLaterUrl" type="url" value="${esc(b.payLaterUrl)}" placeholder="https://"></label><label>EMI / monthly payments link (optional)<input name="emiUrl" type="url" value="${esc(b.emiUrl)}" placeholder="https://"></label><button class="btn small" type="submit">Save options</button></form>
 <h3>2. Send to the customer</h3><p class="bill-sub">${inv.customerEmail?`Emails the branded invoice to ${esc(inv.customerEmail)} with a link to approve and pay.`:'Add the customer email on the finance desk to send it.'}</p><div class="bill-actions"><button type="button" class="btn primary" data-bill="send-invoice" data-id="${esc(inv.id)}" ${inv.customerEmail?'':'disabled'}>${b.sentAt?'Send again':'Send invoice'}</button><button type="button" class="btn" data-bill="new-link" data-id="${esc(inv.id)}">Copy a new customer link</button></div><div id="bill-send-result"></div>`:''}
 <h3>3. Customer approval and ID check</h3>${approval}${idDone}${idForm}
 ${charge}
 ${a.seeAll&&d.gateway?.configured?`<p><button type="button" class="btn small" data-bill="check-payment" data-id="${esc(inv.id)}">Check card payment with Authorize.Net</button></p>`:''}</div></section></div>`;
}
function billShowLink(result){
 const box=$('#bill-send-result');if(!box)return;
 if(result.email?.status==='sent'&&!result.link){box.innerHTML=`<div class="alert success">${icon('check')}<p>Sent.</p></div>`;return;}
 box.innerHTML=`<div class="alert warning">${icon('mail')}<div><p>${result.email?.status==='not_configured'?'Server email is not set up.':result.email?.status==='failed'?'The email was not delivered.':'Share this link with the customer.'} You can copy the customer link below.</p>${result.email?.mailto?`<p><a class="btn small" href="${esc(result.email.mailto)}">Open in my email app</a></p>`:''}${result.link?`<p><input class="bill-link" readonly value="${esc(result.link)}" aria-label="Customer link"> <button type="button" class="btn small" data-bill="copy" data-value="${esc(result.link)}">Copy</button></p>`:''}</div></div>`;
}
/** Posts the one-time token to Authorize.Net's secure page in a new tab. */
function billOpenGateway(result){
 const form=document.createElement('form');form.method='post';form.action=result.pageUrl;form.target='_blank';form.rel='noopener';
 const input=document.createElement('input');input.type='hidden';input.name='token';input.value=result.token;form.appendChild(input);document.body.appendChild(form);form.submit();form.remove();
}

/* ---------- finance books ---------- */
async function renderBooks({params}){
 const epoch=BILL.epoch,meta=await billLoadMeta();if(!billLive(epoch))return;
 if(!meta?.access?.seeAll){$('#page').innerHTML=pageHeader('Finance books','For the finance team, managers and administrators.','','FINANCE')+empty('Not available for your account','Ask an administrator to add you to the finance team.','shield');return;}
 BILL.booksTab=['daily','bank','settings','safety'].includes(params.get('tab'))?params.get('tab'):'daily';
 const tabs=`<div class="bill-tabs" role="tablist">${[['daily','Daily money'],['bank','Bank matching'],['settings','Payment details'],['safety','Safety guide']].map(([k,l])=>`<button type="button" role="tab" class="bill-tab ${BILL.booksTab===k?'active':''}" aria-selected="${BILL.booksTab===k}" data-route="books?tab=${k}">${l}</button>`).join('')}</div>`;
 let body='';
 if(BILL.booksTab==='daily'){
  const from=params.get('from')||'',to=params.get('to')||'',d=await api(`/api/books/daily?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`);if(!billLive(epoch))return;
  const t=d.totals;
  body=`<form class="bill-range" id="bill-range"><label>From<input type="date" name="from" value="${esc(d.from)}"></label><label>To<input type="date" name="to" value="${esc(d.to)}"></label><button class="btn small" type="submit">Show</button></form>
  <div class="bill-kpis"><div><span>Sales</span><strong>${esc(billMoney(t.salesCents))}</strong><small>${esc(t.invoices)} invoices</small></div><div><span>Money in (CRM)</span><strong>${esc(billMoney(t.crmInCents))}</strong></div><div><span>Money in (bank)</span><strong>${esc(billMoney(t.bankInCents))}</strong></div><div><span>Money out (bank)</span><strong>${esc(billMoney(t.bankOutCents))}</strong></div><div class="${t.unmatchedCredits?'bill-flag':''}"><span>Unmatched deposits</span><strong>${esc(t.unmatchedCredits)}</strong></div></div>
  ${d.bankReady?'':`<div class="alert warning">${icon('database')}<p>Bank matching storage is not set up yet. An administrator must apply billing-schema.sql.</p></div>`}
  <div class="table-wrap"><table class="table"><thead><tr><th>Date</th><th>Sales</th><th>Money in (CRM)</th><th>Money in (bank)</th><th>Money out (bank)</th><th>Difference in</th><th>Unmatched</th></tr></thead><tbody>${d.days.map(x=>{const diff=x.bankLines?x.bankInCents-x.crmInCents:null;return `<tr><th scope="row">${esc(billDate(x.date))}</th><td>${esc(billMoney(x.salesCents))}</td><td>${esc(billMoney(x.crmInCents))}</td><td>${x.bankLines?esc(billMoney(x.bankInCents)):'—'}</td><td>${x.bankLines?esc(billMoney(x.bankOutCents)):'—'}</td><td class="${diff?'bill-warn':''}">${diff===null?'—':esc(billMoney(diff))}</td><td>${x.unmatchedCredits?`<a href="#/books?tab=bank&status=unmatched">${esc(x.unmatchedCredits)}</a>`:'0'}</td></tr>`;}).join('')}</tbody></table></div>
  <p class="bill-help">${icon('info')}Card deposits arrive in the bank a day or two after the payment, usually several payments together and less the processor fee, so a single day can differ. Match them on Bank matching.</p>`;
 }else if(BILL.booksTab==='bank'){
  const status=params.get('status')||'',d=await api(`/api/books/lines?status=${encodeURIComponent(status)}`);if(!billLive(epoch))return;
  body=`<form class="card bill-form" id="bill-import"><div class="card-body"><h3>Import a bank statement</h3><p class="bill-sub">Download a CSV from your online banking and choose it here. Lines already imported are skipped. Deposits that match one payment are matched automatically.</p>
  <div class="bill-grid"><label>Bank account name<input name="accountLabel" required maxlength="60" placeholder="For example: Business checking"></label><label>Statement file (CSV)<input name="file" type="file" accept=".csv,text/csv" required></label></div><button class="btn primary" type="submit">Import</button></div></form>
  <div class="bill-tabs">${[['','All'],['unmatched','Unmatched'],['matched','Matched'],['ignored','Ignored']].map(([k,l])=>`<button type="button" class="bill-tab ${status===k?'active':''}" data-route="books?tab=bank${k?'&status='+k:''}">${l}</button>`).join('')}</div>
  ${!d.rows.length?empty('No bank lines','Import a bank statement to start matching.','activity'):`<div class="table-wrap"><table class="table"><thead><tr><th>Date</th><th>Description</th><th>Amount</th><th>Category</th><th>Status</th><th></th></tr></thead><tbody>${d.rows.map(l=>`<tr><th scope="row">${esc(billDate(l.date))}<span class="bill-sub">${esc(l.account)}</span></th><td>${esc(l.description)}${l.note?`<span class="bill-sub">${esc(l.note)}</span>`:''}</td><td class="${l.amountCents<0?'bill-out':'bill-in'}">${esc(billMoney(l.amountCents))}</td><td><select data-bill-category="${esc(l.id)}" aria-label="Category"><option value="">Choose…</option>${Object.entries(d.categories).map(([k,v])=>`<option value="${esc(k)}" ${l.category===k?'selected':''}>${esc(v)}</option>`).join('')}</select></td><td>${esc(l.status==='matched'?`Matched (${l.matchedBy})`:l.status==='ignored'?'Ignored':'Unmatched')}</td><td class="bill-actions">${l.status==='unmatched'&&l.amountCents>0?`<button type="button" class="btn small" data-bill="match" data-id="${esc(l.id)}" data-amount="${esc(l.amountCents)}">Match</button>`:''}${l.status==='unmatched'?`<button type="button" class="btn small" data-bill="ignore" data-id="${esc(l.id)}">Ignore</button>`:`<button type="button" class="btn small" data-bill="unmatch" data-id="${esc(l.id)}">Undo</button>`}</td></tr>${BILL.match?.id===l.id?`<tr><td colspan="6" id="bill-match-panel"></td></tr>`:''}`).join('')}</tbody></table></div>`}
  ${d.imports.length?`<h3>Recent imports</h3><ul class="bill-list">${d.imports.map(i=>`<li>${esc(i.account)} · ${esc(i.fileName)} · ${esc(i.added)} added, ${esc(i.skipped)} skipped · ${esc(i.byName)} · ${esc(billDate(i.at))}</li>`).join('')}</ul>`:''}`;
 }else if(BILL.booksTab==='settings'){
  const d=await api('/api/billing/settings');if(!billLive(epoch))return;
  body=`<p class="bill-help">${icon('shield')}These details are printed on customer invoices. A change shows only after a second manager or administrator approves it, because changed bank details are a common scam. Everyone with access is alerted when a change is asked for.</p>
  ${d.pending.length?`<section class="card"><div class="card-body"><h3>Waiting for approval</h3>${d.pending.map(p=>`<div class="bill-pending"><p><strong>${esc(p.label)}</strong> · asked by ${esc(p.proposedByName)} on ${esc(billDate(p.proposedAt))}</p><pre class="bill-pre">${esc(JSON.stringify(p.value,null,1))}</pre>${d.canManage&&!p.mine?`<button type="button" class="btn small primary" data-bill="approve-setting" data-id="${esc(p.id)}">Approve</button> `:''}${d.canManage?`<button type="button" class="btn small" data-bill="reject-setting" data-id="${esc(p.id)}">Reject</button>`:''}${p.mine?'<span class="bill-sub">Another manager or administrator must approve your change.</span>':''}</div>`).join('')}</div></section>`:''}
  <p class="bill-sub">Card gateway: ${esc(d.gateway.gateway)} · ${d.gateway.configured?'connected':'not connected'}${d.gateway.configured&&!d.gateway.webhooks?' · payment notices not set up (use Check card payment on each invoice)':''}${d.gateway.mode==='sandbox'?' · test mode':''}</p>
  <div class="bill-settings">${(BILL.meta?.settingKeys||[]).map(k=>billSettingCard(k.value,k.label,d.settings[k.value]||{},d.canManage)).join('')}</div>`;
 }else body=billSafetyGuide();
 $('#page').innerHTML=pageHeader('Finance books','Daily sales, money in and money out, matched with the bank and the CRM.','','FINANCE')+tabs+body;
 if(BILL.match&&$('#bill-match-panel'))billRenderMatch();
}
function billSettingCard(key,label,current,canManage){
 const fieldsFor=BILL_SETTING_FIELDS[key]||[],editing=BILL.settingsEdit===key,providers=current.providers||[];
 const view=`<p>${current.enabled?billBadge({on:['On','good']},'on'):billBadge({off:['Off','']},'off')}</p>${fieldsFor.filter(([f])=>current[f]).map(([f,l])=>`<p class="bill-sub">${esc(l)}: <strong>${esc(current[f])}</strong></p>`).join('')}${providers.map(p=>`<p class="bill-sub">${esc(p.name)}: ${esc(p.url)}</p>`).join('')}`;
 const form=`<form data-bill-setting="${esc(key)}"><label class="bill-check"><input type="checkbox" name="enabled" value="yes" ${current.enabled?'checked':''}>Offer this to customers</label>${fieldsFor.map(([f,l])=>`<label>${esc(l)}<input name="${esc(f)}" value="${esc(current[f]||'')}" maxlength="300"></label>`).join('')}
 ${['pay_later','emi'].includes(key)?[0,1,2].map(i=>`<div class="bill-grid"><label>Provider ${i+1} name<input name="pn${i}" value="${esc(providers[i]?.name||'')}" maxlength="60"></label><label>Provider ${i+1} application link<input name="pu${i}" type="url" value="${esc(providers[i]?.url||'')}" placeholder="https://"></label></div>`).join(''):''}
 <button class="btn small primary" type="submit">Ask for approval</button> <button type="button" class="btn small" data-bill="edit-setting" data-key="">Cancel</button></form>`;
 return `<section class="card"><div class="card-body"><h3>${esc(label)}</h3>${editing?form:view}${!editing&&canManage?`<button type="button" class="btn small" data-bill="edit-setting" data-key="${esc(key)}">Change</button>`:''}</div></section>`;
}
function billSafetyGuide(){
 const item=(t,d)=>`<li><strong>${esc(t)}</strong> ${esc(d)}</li>`;
 return `<section class="card"><div class="card-body bill-guide"><h3>Banking safety for the finance team</h3><ol>
 ${item('Never take card numbers by email, text or chat.','Type a card only on the Authorize.Net secure page, while on the phone with the customer, after they approved the invoice and the ID matched.')}
 ${item('Check the ID against the cardholder every time.','The name on a government photo ID must match the name on the card. If it does not, do not charge, and mark it as not matched so managers are alerted.')}
 ${item('Watch for card-testing.','Several declined cards on one order, a new customer in a hurry, or a ship-to address far from the billing address are warning signs. Stop and ask a manager.')}
 ${item('Confirm bank detail changes by phone.','If a yard, supplier or anyone asks you to pay to a new bank account, call them on a number you already have, not one in the email. The portal needs a second approval for our own details.')}
 ${item('Two people for money going out.','Refunds, yard payments and wires above your limit need a manager to approve. Do not send money because of an email alone.')}
 ${item('Match the bank to the CRM every day.',"Import yesterday's bank statement each morning and match every deposit. Anything unmatched after two days goes to a manager.")}
 ${item('Keep chargeback evidence.','Keep the customer approval, the ID check, the invoice, tracking and delivery proof on every order. You need them to win a chargeback.')}
 ${item('Turn on two-step sign-in.','Use two-step sign-in on the bank, Authorize.Net and email. Never share sign-in codes, even with a manager.')}
 ${item('Separate accounts.','Keep an operating account for daily payments and a separate reserve account. Give staff access to the operating account only.')}
 ${item('Ask your bank for positive pay and ACH blocks.','Positive pay stops forged checks; ACH debit blocks stop unknown companies taking money from the account.')}
 </ol></div></section>`;
}
async function billRenderMatch(){
 const panel=$('#bill-match-panel');if(!panel||!BILL.match)return;panel.innerHTML='<span class="spinner"></span> Finding payments…';
 try{const d=await api(`/api/books/lines/${BILL.match.id}/candidates`);if(!$('#bill-match-panel'))return;
  panel.innerHTML=!d.payments.length?'<p class="bill-sub">No unmatched CRM payments near this date. Record the payment on the invoice first, or ignore this line.</p>':
  `<form id="bill-match-form"><p class="bill-sub">Tick the payments this deposit of ${esc(billMoney(BILL.match.amount))} covers.</p>${d.payments.map(p=>`<label class="bill-check"><input type="checkbox" name="paymentIds" value="${esc(p.id)}" ${p.amountCents===BILL.match.amount?'checked':''}>${esc(billMoney(p.amountCents))} · ${esc(p.invoiceNumber)} · ${esc(p.customerName)} · ${esc(p.method)} · ${esc(billDate(p.receivedAt))}</label>`).join('')}<button class="btn small primary" type="submit">Match</button> <button type="button" class="btn small" data-bill="cancel-match">Cancel</button></form>`;}
 catch(e){panel.innerHTML=`<p class="bill-sub">${esc(e.message)}</p>`;}
}

/* ---------- rules & alerts ---------- */
async function renderRules(){
 const epoch=BILL.epoch,[mine,team]=await Promise.all([api('/api/compliance/mine'),billIsManager()?api('/api/compliance/team').catch(()=>null):Promise.resolve(null)]);if(!billLive(epoch))return;
 const my=`<section class="card"><div class="card-body"><h3>My warnings</h3><p class="bill-sub">You have ${esc(mine.count)} ${mine.count===1?'warning':'warnings'} in the last ${esc(mine.windowDays)} days. From warning ${esc(mine.limit)}, your manager and the administrator are told.</p>
 ${mine.warnings.length?`<ul class="bill-list">${mine.warnings.map(w=>`<li>${billBadge({w:[w.strike>=mine.limit?`Warning ${w.strike}`:`Warning ${w.strike} of ${mine.limit}`,w.strike>=mine.limit?'bad':'warn']},'w')} ${esc(w.label)}${w.detail?' · '+esc(w.detail):''} · ${esc(billDate(w.at))}</li>`).join('')}</ul>`:'<p>No warnings. Thank you for following the rules.</p>'}
 <h3>The rules</h3><ul class="bill-list">${mine.rules.filter(r=>r.kind==='warning').map(r=>`<li>${esc(r.label)}</li>`).join('')}<li>Pipeline checks: VIN, ZIP code, tracking, payment confirmed, lead response time and card numbers in notes</li></ul></div></section>`;
 const tm=team?`<section class="card"><div class="card-body"><h3>Team warnings (last ${esc(team.windowDays)} days)</h3>${team.agents.length?`<div class="table-wrap"><table class="table"><thead><tr><th>Agent</th><th>Warnings</th><th>Last</th></tr></thead><tbody>${team.agents.map(a=>`<tr><th scope="row">${esc(a.name||a.userId)}</th><td>${a.escalated?billBadge({x:[`${a.warnings} · manager told`,'bad']},'x'):esc(a.warnings)}</td><td>${esc(billDate(a.lastAt))}</td></tr>`).join('')}</tbody></table></div>`:'<p>No warnings.</p>'}
 <h3>Check this (last ${esc(team.suspiciousWindowDays)} days)</h3>${team.alerts.length?`<ul class="bill-list">${team.alerts.map(s=>`<li>${billBadge({s:[s.reviewed?'Reviewed':'Check',s.reviewed?'':'bad']},'s')} <strong>${esc(s.label)}</strong>${s.detail?' · '+esc(s.detail):''}${s.actorName?' · '+esc(s.actorName):''} · ${esc(billDate(s.at))}${s.recordType==='invoice'&&s.recordId?` <button type="button" class="btn small" data-route="billing?invoice=${esc(s.recordId)}">Open invoice</button>`:''}${s.id&&!s.reviewed?` <button type="button" class="btn small" data-bill="review" data-id="${esc(s.id)}">Mark reviewed</button>`:''}${s.reviewNote?`<span class="bill-sub">${esc(s.reviewedByName)}: ${esc(s.reviewNote)}</span>`:''}</li>`).join('')}</ul>`:'<p>Nothing suspicious found.</p>'}</div></section>`:'';
 $('#page').innerHTML=pageHeader('Rules & alerts','Each rule break is a warning. From the third warning in 30 days, managers and the administrator are told. Suspicious activity goes to them at once.','','TEAM RULES')+`<div class="bill-two">${my}${tm}</div>`;
}

/* ---------- events ---------- */
function billBind(){
 if(BILL.bound)return;BILL.bound=true;
 document.addEventListener('click',async event=>{
  const t=event.target instanceof Element?event.target.closest('[data-bill]'):null;if(!t||BILL.busy)return;
  const action=t.dataset.bill,id=t.dataset.id;
  if(action==='add-line'){billKeepLines();BILL.lines.push({description:'',quantity:1,price:''});renderBillQuoteForm();return;}
  if(action==='remove-line'){billKeepLines();BILL.lines.splice(Number(t.dataset.index),1);renderBillQuoteForm();return;}
  if(action==='copy'){try{await navigator.clipboard.writeText(t.dataset.value);toast('Link copied');}catch{toast('Copy the link from the box.',true);}return;}
  if(action==='edit-setting'){BILL.settingsEdit=t.dataset.key||'';renderRoute({silent:true});return;}
  if(action==='cancel-match'){BILL.match=null;renderRoute({silent:true});return;}
  if(action==='match'){BILL.match={id,amount:Number(t.dataset.amount)};renderRoute({silent:true});return;}
  BILL.busy=true;t.disabled=true;
  try{
   if(action==='send-quote'){const r=await api(`/api/billing/quotes/${id}/send`,{method:'POST',body:{requestId:crypto.randomUUID()}});await renderRoute({silent:true});billShowLink(r);}
   else if(action==='void-quote'){if(!confirm('Void this quote? The customer link stops working.'))return;await api(`/api/billing/quotes/${id}/void`,{method:'POST',body:{}});toast('Quote voided');await renderRoute({silent:true});}
   else if(action==='send-invoice'){const r=await api(`/api/billing/invoices/${id}/send`,{method:'POST',body:{requestId:crypto.randomUUID()}});await renderRoute({silent:true});billShowLink(r);}
   else if(action==='new-link'){if(!confirm('Make a new customer link? The link sent before stops working.'))return;const r=await api(`/api/billing/invoices/${id}/link`,{method:'POST',body:{}});billShowLink({link:r.link});}
   else if(action==='phone-charge'){const r=await api(`/api/billing/invoices/${id}/phone-charge`,{method:'POST',body:{}});billOpenGateway(r);toast('Secure card page opened in a new tab. Press Check card payment when done.');}
   else if(action==='check-payment'){const r=await api(`/api/billing/invoices/${id}/check-payment`,{method:'POST',body:{}});toast(r.recorded?`${r.recorded} card payment${r.recorded===1?'':'s'} recorded`:'No new card payments found');await renderRoute({silent:true});}
   else if(action==='ignore'||action==='unmatch'){await api(`/api/books/lines/${id}`,{method:'POST',body:{action}});await renderRoute({silent:true});}
   else if(action==='approve-setting'||action==='reject-setting'){await api(`/api/billing/settings/${id}/decide`,{method:'POST',body:{decision:action==='approve-setting'?'approve':'reject'}});toast(action==='approve-setting'?'Approved. Customers see the new details now.':'Rejected');await renderRoute({silent:true});}
   else if(action==='review'){const note=prompt('Short note on what you found (optional)')||'';await api('/api/compliance/review',{method:'POST',body:{id,note}});await renderRoute({silent:true});}
  }catch(e){billFail(e);}finally{BILL.busy=false;if(t.isConnected)t.disabled=false;}
 });
 document.addEventListener('change',async event=>{
  const sel=event.target instanceof Element?event.target.closest('[data-bill-category]'):null;if(!sel)return;
  try{await api(`/api/books/lines/${sel.dataset.billCategory}`,{method:'POST',body:{action:'category',category:sel.value}});toast('Category saved');}catch(e){billFail(e);}
 });
 document.addEventListener('submit',async event=>{
  const form=event.target instanceof HTMLFormElement?event.target:null;if(!form)return;
  const known=['bill-quote-form','bill-convert','bill-options','bill-id-check','bill-range','bill-import','bill-match-form'].includes(form.id)||form.dataset.billSetting;if(!known)return;
  event.preventDefault();if(BILL.busy)return;BILL.busy=true;const button=form.querySelector('button[type="submit"]');if(button)button.disabled=true;
  try{
   const v=billFormData(form);
   if(form.id==='bill-quote-form')await billSaveQuote(form);
   else if(form.id==='bill-convert'){const r=await api(`/api/billing/quotes/${form.dataset.id}/convert`,{method:'POST',body:{requestId:crypto.randomUUID(),dueDate:v.dueDate,options:v.options||[]}});toast('Invoice created');navigate('billing?invoice='+r.invoiceId);}
   else if(form.id==='bill-options'){await api(`/api/billing/invoices/${form.dataset.id}/options`,{method:'POST',body:{options:v.options||[],payLaterUrl:v.payLaterUrl,emiUrl:v.emiUrl}});toast('Payment options saved');await renderRoute({silent:true});}
   else if(form.id==='bill-id-check'){await api(`/api/billing/invoices/${form.dataset.id}/id-check`,{method:'POST',body:{result:v.result,method:v.method,idType:v.idType,nameOnId:v.nameOnId}});toast('ID check saved');await renderRoute({silent:true});}
   else if(form.id==='bill-range')navigate(`books?tab=daily&from=${encodeURIComponent(v.from)}&to=${encodeURIComponent(v.to)}`);
   else if(form.id==='bill-import'){const file=form.elements.file.files?.[0];if(!file)throw new Error('Choose the bank statement file.');if(file.size>1500000)throw new Error('The file is too large. Export a shorter date range.');
    const r=await api('/api/books/import',{method:'POST',body:{requestId:crypto.randomUUID(),accountLabel:v.accountLabel,fileName:file.name,csv:await file.text()}});toast(`${r.added} lines added, ${r.skipped} skipped, ${r.matched} matched automatically`);await renderRoute({silent:true});}
   else if(form.id==='bill-match-form'){await api(`/api/books/lines/${BILL.match.id}`,{method:'POST',body:{action:'match',paymentIds:v.paymentIds||[]}});BILL.match=null;toast('Matched');await renderRoute({silent:true});}
   else if(form.dataset.billSetting){const key=form.dataset.billSetting,value={enabled:(v.enabled||[]).includes('yes')};for(const [f] of BILL_SETTING_FIELDS[key]||[])value[f]=v[f]||'';
    if(['pay_later','emi'].includes(key))value.providers=[0,1,2].map(i=>({name:(v['pn'+i]||'').trim(),url:(v['pu'+i]||'').trim()})).filter(p=>p.name||p.url);
    await api('/api/billing/settings',{method:'POST',body:{requestId:crypto.randomUUID(),key,value}});BILL.settingsEdit='';toast('Change saved. Another manager or administrator must approve it.');await renderRoute({silent:true});}
  }catch(e){billFail(e);}finally{BILL.busy=false;if(button?.isConnected)button.disabled=false;}
 });
}
function pauseBillingView(){BILL.epoch++;}

/* ---------- routing hooks (wrap the shell's router without editing it) ---------- */
const billBaseNormalizeRoute=normalizeRoute,billBaseBuildNav=buildNav,billBaseNavigate=navigate,billBaseRenderRoute=renderRoute;
normalizeRoute=function(route){const {path,query}=splitRoute(route);if(BILL_ROUTES.includes(path))return path+(query?'?'+query:'');return billBaseNormalizeRoute(route);};
buildNav=function(){const result=billBaseBuildNav.apply(this,arguments);if(S.user){billInsertNav();if(!BILL.meta)billLoadMeta();}return result;};
navigate=function(route,options){const result=billBaseNavigate.call(this,route,options),{path}=splitRoute(S.route);
 if(BILL_ROUTES.includes(path)){const crumb=$('#breadcrumb-current');if(crumb)crumb.textContent=path==='billing'?'Quotes & invoices':path==='books'?'Finance books':'Rules & alerts';$$('#primary-nav .nav-item').forEach(el=>{const on=el.dataset.route===path;el.classList.toggle('active',on);if(on)el.setAttribute('aria-current','page');else el.removeAttribute('aria-current');});}
 return result;};
renderRoute=async function(options={}){
 const {path,query}=splitRoute(S.route);
 if(!BILL_ROUTES.includes(path)){pauseBillingView();return billBaseRenderRoute.call(this,options);}
 const request=++S.request;BILL.epoch++;
 if(typeof pauseFinanceView==='function')pauseFinanceView();if(typeof pauseChatWorkspaceView==='function')pauseChatWorkspaceView();if(typeof pauseCrmView==='function')pauseCrmView();if(typeof pauseCollaborationView==='function')pauseCollaborationView();if(typeof clearTeamPresenceView==='function')clearTeamPresenceView();if(typeof pauseReviewsWorkspaceView==='function')pauseReviewsWorkspaceView();if(typeof pauseLogisticsView==='function')pauseLogisticsView();if(typeof pauseInventoryView==='function')pauseInventoryView();if(typeof pauseOwnerView==='function')pauseOwnerView();
 if(!options?.silent)$('#page').innerHTML='<div class="loading"><span class="spinner"></span>Loading workspace…</div>';
 billBind();
 try{const params=new URLSearchParams(query);if(path==='billing')await renderBilling({params});else if(path==='books')await renderBooks({params});else await renderRules();}
 catch(error){if(request===S.request&&S.user)$('#page').innerHTML=pageHeader(path==='billing'?'Quotes & invoices':path==='books'?'Finance books':'Rules & alerts','This page did not load.')+errorPanel(companyText(error.message));}
};
