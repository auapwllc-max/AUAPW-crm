/** Branded quote and invoice documents: the email customers receive and the customer pages they open from it.
 * Every value is escaped. Pages have no third-party scripts; the only form that leaves this site posts the
 * one-time token to Authorize.Net's own secure payment page. Business contact lines come from the optional
 * worker variables BRAND_PHONE, BRAND_EMAIL and BRAND_ADDRESS. */
export const BRAND=Object.freeze({legal:'AUAPW LLC',name:'All Used Auto Parts Warehouse',website:'auapw.com'});
export const OPTION_LABELS=Object.freeze({card_online:'Pay by card online',card_phone:'Pay by card over the phone',zelle:'Zelle',bank_transfer:'Bank transfer (ACH)',wire:'Wire transfer',check:'Check or money order',pay_later:'Pay later',emi:'Monthly payments (EMI)'});

export const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
export const money=cents=>'$'+(Number(cents||0)/100).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2});
const date=value=>{if(!value)return '';const d=new Date(/^\d{4}-\d{2}-\d{2}$/.test(value)?value+'T12:00:00Z':value);return Number.isNaN(d.getTime())?'':d.toLocaleDateString('en-US',{month:'long',day:'numeric',year:'numeric',timeZone:'UTC'});};

export function brandContact(env){
 const clean=(v,max)=>typeof v==='string'?v.replace(/[\u0000-\u001f\u007f]/g,' ').trim().slice(0,max):'';
 return {phone:clean(env?.BRAND_PHONE,40),email:clean(env?.BRAND_EMAIL,120),address:clean(env?.BRAND_ADDRESS,200)};
}

/** Line items and totals as an email-safe table (inline styles only). */
function itemsTable(doc){
 const row=(label,value,strong)=>`<tr><td colspan="3" style="padding:6px 12px;text-align:right;color:#4b5563;${strong?'font-weight:700;color:#111827;font-size:16px;':''}">${esc(label)}</td><td style="padding:6px 12px;text-align:right;white-space:nowrap;${strong?'font-weight:700;font-size:16px;':''}">${esc(value)}</td></tr>`;
 const lines=(doc.items||[]).map(item=>`<tr><td style="padding:10px 12px;border-bottom:1px solid #e5e7eb">${esc(item.description)}</td><td style="padding:10px 12px;border-bottom:1px solid #e5e7eb;text-align:center">${esc(item.quantity)}</td><td style="padding:10px 12px;border-bottom:1px solid #e5e7eb;text-align:right;white-space:nowrap">${esc(money(item.unitCents))}</td><td style="padding:10px 12px;border-bottom:1px solid #e5e7eb;text-align:right;white-space:nowrap">${esc(money(item.quantity*item.unitCents))}</td></tr>`).join('');
 return `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border-collapse:collapse;font-size:14px;color:#111827">
<thead><tr style="background:#111827;color:#ffffff"><th align="left" style="padding:10px 12px">Part</th><th style="padding:10px 12px">Qty</th><th align="right" style="padding:10px 12px">Price</th><th align="right" style="padding:10px 12px">Amount</th></tr></thead>
<tbody>${lines}${row('Subtotal',money(doc.subtotalCents))}${doc.discountCents?row('Discount','-'+money(doc.discountCents)):''}${doc.shippingCents?row('Shipping',money(doc.shippingCents)):''}${doc.taxCents?row('Tax',money(doc.taxCents)):''}${row('Total',money(doc.totalCents),true)}${doc.paidCents?row('Paid',money(doc.paidCents)):''}${doc.paidCents?row('Balance due',money(doc.balanceCents),true):''}</tbody></table>`;
}

function header(kind,doc,{logoUrl,contact}){
 const contactLine=[contact.phone,contact.email,BRAND.website].filter(Boolean).map(esc).join(' &middot; ');
 return `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#0b0b0c;color:#ffffff"><tr>
<td style="padding:18px 20px;width:88px"><img src="${esc(logoUrl)}" width="80" height="80" alt="AUAPW logo" style="display:block;border:0;border-radius:6px"></td>
<td style="padding:18px 8px"><div style="font-size:20px;font-weight:700;letter-spacing:.5px">${esc(BRAND.name)}</div><div style="font-size:12px;color:#d1d5db">${esc(BRAND.legal)}${contact.address?' &middot; '+esc(contact.address):''}</div><div style="font-size:12px;color:#d1d5db">${contactLine}</div></td>
<td style="padding:18px 20px;text-align:right;white-space:nowrap"><div style="font-size:22px;font-weight:700;color:#e5e7eb">${kind==='quote'?'QUOTE':'INVOICE'}</div><div style="font-size:13px;color:#d1d5db">${esc(doc.number)}</div></td></tr></table>`;
}

function details(kind,doc){
 const pairs=[[kind==='quote'?'Prepared for':'Bill to',doc.customerName],['Date',date(doc.createdAt)],
  kind==='quote'?['Valid until',date(doc.validUntil)]:['Due date',date(doc.dueDate)],['Vehicle',doc.vehicle],['Order',doc.orderRef],['Prepared by',doc.ownerName||doc.createdByName]].filter(p=>p[1]);
 return `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="font-size:14px;color:#111827;margin:16px 0">${pairs.map(([k,v])=>`<tr><td style="padding:3px 20px;color:#6b7280;width:140px">${esc(k)}</td><td style="padding:3px 20px">${esc(v)}</td></tr>`).join('')}</table>`;
}

function termsBlock(doc){
 const parts=[];
 if(doc.warranty)parts.push(`<p style="margin:0 0 8px"><strong>Warranty:</strong> ${esc(doc.warranty)}</p>`);
 if(doc.terms)parts.push(`<p style="margin:0 0 8px;white-space:pre-line">${esc(doc.terms)}</p>`);
 return parts.length?`<div style="padding:12px 20px;font-size:13px;color:#374151;border-top:1px solid #e5e7eb">${parts.join('')}</div>`:'';
}

/** The HTML email. The button opens the customer's own page; nothing in the email asks for card numbers. */
export function documentEmailHtml(kind,doc,{logoUrl,link,contact,intro}){
 const button=link?`<p style="margin:20px;text-align:center"><a href="${esc(link)}" style="background:#111827;color:#ffffff;text-decoration:none;padding:12px 22px;border-radius:6px;font-weight:700;display:inline-block">${kind==='quote'?'View and accept quote':'View invoice and pay'}</a></p>`:'';
 return `<!doctype html><html><body style="margin:0;background:#f3f4f6;font-family:Arial,Helvetica,sans-serif">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#f3f4f6"><tr><td align="center" style="padding:20px 8px">
<table role="presentation" width="640" cellspacing="0" cellpadding="0" style="max-width:640px;width:100%;background:#ffffff;border-radius:8px;overflow:hidden">
<tr><td>${header(kind,doc,{logoUrl,contact})}</td></tr>
<tr><td style="padding:16px 20px 0;font-size:14px;color:#111827">${esc(intro)}</td></tr>
<tr><td>${details(kind,doc)}</td></tr>
<tr><td style="padding:0 8px">${itemsTable(doc)}</td></tr>
<tr><td>${button}</td></tr>
<tr><td>${termsBlock(doc)}</td></tr>
<tr><td style="padding:12px 20px 20px;font-size:12px;color:#6b7280">For your safety we never ask for card numbers or ID photos by email. Card payments are made only on our payment processor's secure page.</td></tr>
</table></td></tr></table></body></html>`;
}

export function documentEmailText(kind,doc,{link,intro}){
 const lines=(doc.items||[]).map(i=>`- ${i.description} x${i.quantity}: ${money(i.quantity*i.unitCents)}`).join('\n');
 return `${intro}\n\n${kind==='quote'?'Quote':'Invoice'} ${doc.number}\n${lines}\n\nTotal: ${money(doc.totalCents)}${doc.paidCents?`\nBalance due: ${money(doc.balanceCents)}`:''}\n${doc.warranty?`Warranty: ${doc.warranty}\n`:''}\n${link?`${kind==='quote'?'View and accept':'View and pay'}: ${link}\n\n`:''}For your safety we never ask for card numbers or ID photos by email.\n\n${BRAND.name}\n${BRAND.legal}`;
}

const PAGE_CSS=`*{box-sizing:border-box}body{margin:0;background:#f3f4f6;font-family:Arial,Helvetica,sans-serif;color:#111827}.wrap{max-width:720px;margin:0 auto;padding:16px}.card{background:#fff;border-radius:8px;overflow:hidden;margin-bottom:16px;box-shadow:0 1px 3px rgba(0,0,0,.08)}.pad{padding:16px 20px}h2{font-size:18px;margin:0 0 12px}.opt{border:1px solid #e5e7eb;border-radius:6px;padding:12px 14px;margin:0 0 10px}.opt h3{margin:0 0 6px;font-size:15px}.opt p{margin:4px 0;font-size:14px}.btn{display:inline-block;background:#111827;color:#fff;border:0;border-radius:6px;padding:12px 20px;font-size:15px;font-weight:700;cursor:pointer;text-decoration:none}.btn.alt{background:#fff;color:#111827;border:1px solid #111827}label{display:block;font-size:14px;margin:10px 0 4px}input[type=text]{width:100%;padding:10px;font-size:16px;border:1px solid #9ca3af;border-radius:6px}.check{display:flex;gap:8px;align-items:flex-start;font-size:14px;margin:12px 0}.notice{padding:12px 14px;border-radius:6px;margin-bottom:12px;font-size:14px}.ok{background:#ecfdf5;color:#065f46}.warn{background:#fffbeb;color:#92400e}.bad{background:#fef2f2;color:#991b1b}.small{font-size:12px;color:#6b7280}code{background:#f3f4f6;padding:2px 6px;border-radius:4px}`;

function page({title,nonce,body}){
 return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>${esc(title)}</title><style nonce="${esc(nonce)}">${PAGE_CSS}</style></head><body><div class="wrap">${body}</div></body></html>`;
}

function instructions(key,s){
 const line=(label,value)=>value?`<p>${esc(label)}: <strong>${esc(value)}</strong></p>`:'';
 if(key==='zelle')return line('Send to',s.handle)+line('Name',s.recipientName)+(s.note?`<p>${esc(s.note)}</p>`:'');
 if(key==='bank_transfer')return line('Bank',s.bankName)+line('Account name',s.accountName)+line('Routing number',s.routingNumber)+line('Account number',s.accountNumber)+(s.note?`<p>${esc(s.note)}</p>`:'');
 if(key==='wire')return line('Bank',s.bankName)+line('Bank address',s.bankAddress)+line('Account name',s.accountName)+line('Routing (ABA) number',s.routingNumber)+line('Account number',s.accountNumber)+line('SWIFT code',s.swift)+(s.note?`<p>${esc(s.note)}</p>`:'');
 if(key==='check')return line('Pay to',s.payTo)+line('Mail to',s.mailingAddress)+(s.note?`<p>${esc(s.note)}</p>`:'');
 return '';
}

/** The customer's invoice page: the document, approval of a phone charge, and every payment option offered. */
export function invoicePage({doc,billing,settings,token,nonce,logoUrl,contact,notice,gatewayReady}){
 const options=billing.options||[],paid=doc.status==='paid'||doc.balanceCents<=0,voided=doc.status==='void';
 const blocks=[];
 const ref=`Please write <code>${esc(doc.number)}</code> in the payment note so we can match it to your order.`;
 if(!paid&&!voided){
  if(options.includes('card_online')&&gatewayReady)blocks.push(`<div class="opt"><h3>${OPTION_LABELS.card_online}</h3><p>You will type your card on our payment processor's secure page (Authorize.Net). We never see your full card number.</p><form method="post" action="/i/${esc(token)}/card"><button class="btn" type="submit">Pay ${esc(money(doc.balanceCents))} by card</button></form></div>`);
  if(options.includes('card_phone')){
   const approved=billing.approvalStatus==='approved'&&billing.approvedCents===doc.balanceCents;
   blocks.push(`<div class="opt"><h3>${OPTION_LABELS.card_phone}</h3>${approved?`<div class="notice ok">You approved this charge on ${esc(date(billing.approvedAt))} as ${esc(billing.approvedName)}. Our finance team will call you to take the card on the secure page.</div>`:
    `<p>If you prefer to give your card over the phone, please approve the charge first. Our finance team will also check your photo ID on a video call. The name on the ID must match the card.</p>
<form method="post" action="/i/${esc(token)}/approve"><label for="name">Your full name (as on the card)</label><input id="name" name="name" type="text" required maxlength="160" autocomplete="name">
<div class="check"><input id="agree" name="agree" type="checkbox" value="yes" required><label for="agree" style="margin:0">I authorize ${esc(BRAND.legal)} (${esc(BRAND.name)}) to charge ${esc(money(doc.balanceCents))} to my card for invoice ${esc(doc.number)}. I will give the card on a call with the finance team, and I agree to show a government photo ID whose name matches the card.</label></div>
<button class="btn" type="submit">Approve this charge</button></form>`}</div>`);
  }
  for(const key of ['zelle','bank_transfer','wire','check']){const s=settings[key];if(options.includes(key)&&s?.enabled)blocks.push(`<div class="opt"><h3>${OPTION_LABELS[key]}</h3>${instructions(key,s)}<p>${ref}</p></div>`);}
  for(const key of ['pay_later','emi']){
   const s=settings[key]||{},links=[...(billing[key==='pay_later'?'payLaterUrl':'emiUrl']?[{name:key==='pay_later'?'Apply to pay later':'Apply for monthly payments',url:billing[key==='pay_later'?'payLaterUrl':'emiUrl']}]:[]),...(s.enabled?(s.providers||[]):[])];
   if(options.includes(key)&&links.length)blocks.push(`<div class="opt"><h3>${OPTION_LABELS[key]}</h3>${s.note?`<p>${esc(s.note)}</p>`:''}${links.map(l=>`<p><a class="btn alt" rel="noopener noreferrer" href="${esc(l.url)}">${esc(l.name)}</a></p>`).join('')}<p class="small">You apply with the provider. Approval and terms are set by them.</p></div>`);
  }
 }
 const status=voided?'<div class="notice bad">This invoice was cancelled. Please contact us if you have questions.</div>':paid?'<div class="notice ok">Paid in full. Thank you!</div>':'';
 const body=`<div class="card">${header('invoice',doc,{logoUrl,contact})}${details('invoice',doc)}<div style="padding:0 8px 8px">${itemsTable(doc)}</div>${termsBlock(doc)}</div>
${notice?`<div class="notice ${esc(notice.kind)}">${esc(notice.text)}</div>`:''}${status}
${blocks.length?`<div class="card pad"><h2>How would you like to pay?</h2>${blocks.join('')}</div>`:''}
<p class="small">For your safety we never ask for card numbers or ID photos by email or text. If anyone does, please call us.</p>`;
 return page({title:`Invoice ${doc.number}`,nonce,body});
}

export function quotePage({doc,token,nonce,logoUrl,contact,notice}){
 const open=doc.status==='sent'&&(!doc.validUntil||doc.validUntil>=new Date().toISOString().slice(0,10));
 const state=doc.status==='accepted'||doc.status==='converted'?`<div class="notice ok">You accepted this quote${doc.acceptedName?' as '+esc(doc.acceptedName):''}. We will send your invoice.</div>`:
  doc.status==='declined'?'<div class="notice warn">You declined this quote.</div>':doc.status==='void'?'<div class="notice bad">This quote was cancelled.</div>':!open?'<div class="notice warn">This quote has expired. Please contact us for a new one.</div>':'';
 const form=open?`<div class="card pad"><h2>Accept this quote</h2><form method="post" action="/q/${esc(token)}"><label for="name">Your full name</label><input id="name" name="name" type="text" required maxlength="160" autocomplete="name">
<div class="check"><input id="agree" name="agree" type="checkbox" value="yes" required><label for="agree" style="margin:0">I accept this quote of ${esc(money(doc.totalCents))}, including the warranty and terms shown.</label></div>
<button class="btn" type="submit" name="action" value="accept">Accept quote</button> <button class="btn alt" type="submit" name="action" value="decline" formnovalidate>Decline</button></form></div>`:'';
 const body=`<div class="card">${header('quote',doc,{logoUrl,contact})}${details('quote',doc)}<div style="padding:0 8px 8px">${itemsTable(doc)}</div>${termsBlock(doc)}</div>${notice?`<div class="notice ${esc(notice.kind)}">${esc(notice.text)}</div>`:''}${state}${form}`;
 return page({title:`Quote ${doc.number}`,nonce,body});
}

/** Hands the one-time token to Authorize.Net's secure page. The person presses the button; no script runs. */
export function gatewayHandoffPage({pageUrl,token,nonce,amountCents,number}){
 const body=`<div class="card pad"><h2>Secure card payment</h2><p>You are going to Authorize.Net's secure page to pay ${esc(money(amountCents))} for ${esc(number)}. Type your card there, not anywhere else.</p>
<form method="post" action="${esc(pageUrl)}"><input type="hidden" name="token" value="${esc(token)}"><button class="btn" type="submit">Continue to secure payment</button></form></div>`;
 return page({title:'Secure card payment',nonce,body});
}

export function messagePage({title,text,nonce,kind='warn'}){return page({title,nonce,body:`<div class="card pad"><h2>${esc(title)}</h2><div class="notice ${esc(kind)}">${esc(text)}</div></div>`});}
