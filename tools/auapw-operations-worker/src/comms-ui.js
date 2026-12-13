/* Gmail & JustCall: one screen per customer. Each teammate connects their own Gmail; the CRM then shows the
   emails to and from the customer, opens a message, and sends or replies from the teammate's own Gmail address.
   JustCall (company API key) shows the calls and texts with the customer's number, sends a text from the
   teammate's JustCall line, and opens the JustCall dialer for a call. Nothing here is sent to the AI assistant. */
const CM={epoch:0,view:null,status:null,email:'',phone:'',gmail:null,gmailError:'',open:null,openError:'',jc:null,jcError:'',compose:null,sms:'',busy:'',notice:null};
const CM_ICON='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="5" width="13" height="10" rx="2"/><path d="m3.5 6 6 4.5 6-4.5"/><path d="M15.5 14.5c1.6 2.3 3.2 3.4 4.8 3.6l.7-1.9-2.2-1.2-1.1 1c-.9-.4-1.6-1.1-2-2"/></svg>';
const CM_REASON={declined:'You chose not to allow Gmail access. Nothing was connected.',expired:'The Gmail sign-in took too long. Click Connect Gmail again.',browser:'The Gmail sign-in finished in a different browser or tab. Click Connect Gmail again here.',scopes:'Google did not grant both "send" and "read" access. Click Connect Gmail again and tick both boxes.',no_refresh:'Google did not give a lasting sign-in. Remove "AUAPW" from your Google account\'s third-party access, then connect again.',not_configured:'Gmail is not set up for the CRM yet.',storage:'The connection could not be saved. Try again in a minute.',google_error:'Google did not finish the sign-in. Try again.',invalid:'The Gmail sign-in link was not valid. Click Connect Gmail again.'};

function cmOwner(){return S.user?JSON.stringify([S.user.id||'',S.user.role||'']):null;}
function cmCurrent(view){return !!view&&CM.view===view&&view.epoch===CM.epoch&&view.owner===cmOwner()&&view.requestId===S.request&&splitRoute(S.route||'').path==='comms';}
function pauseCommsView(){CM.epoch++;CM.view=null;}
function cmId(){return (crypto.randomUUID?crypto.randomUUID():String(Date.now())+Math.random().toString(16).slice(2)).replace(/[^A-Za-z0-9-]/g,'');}
function cmValidEmail(v){return /^[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,190}\.[A-Za-z]{2,24}$/.test(String(v||'').trim());}
function cmPhone(v){const raw=String(v||'').trim();if(!raw||/[^0-9+().\s-]/.test(raw))return '';const d=raw.replace(/\D/g,'');if(raw.startsWith('+'))return /^[1-9]\d{7,14}$/.test(d)?'+'+d:'';if(/^\d{10}$/.test(d))return '+1'+d;if(/^1\d{10}$/.test(d))return '+'+d;return '';}
function cmWhen(at){if(!at)return '';const d=new Date(at);if(Number.isNaN(d.getTime()))return '';try{return d.toLocaleString('en-US',{timeZone:S.timezone||undefined,month:'short',day:'numeric',hour:'numeric',minute:'2-digit'});}catch{return d.toLocaleString();}}
function cmName(from){const m=String(from||'').match(/^\s*"?([^"<]*?)"?\s*<[^>]+>\s*$/);return (m&&m[1].trim())||String(from||'').replace(/[<>]/g,'');}
function cmAlert(kind,text){return `<div class="alert ${kind}" role="${kind==='error'?'alert':'status'}">${icon('info')}<span>${esc(text)}</span></div>`;}
function cmRoute(){const q=new URLSearchParams();if(CM.email)q.set('email',CM.email);if(CM.phone)q.set('phone',CM.phone);const s=q.toString();return 'comms'+(s?'?'+s:'');}

/* ---------- connection cards ---------- */
function cmGmailCard(){
 const g=CM.status?.gmail;if(!g)return '';
 let body;
 if(!g.configured)body=`<p>Gmail is not switched on for the CRM yet.</p>${S.user?.role==='admin'?`<details class="cm-setup"><summary>How an admin switches it on</summary><ol><li>In Google Cloud, create an OAuth client of type <b>Web application</b> and enable the <b>Gmail API</b>.</li><li>Add this exact <b>Authorized redirect URI</b>:<code>${esc(g.redirectUri)}</code></li><li>In Cloudflare, open the worker's <b>Settings → Variables and secrets</b> and add the secrets <code>GOOGLE_CLIENT_ID</code> and <code>GOOGLE_CLIENT_SECRET</code>. Optional: <code>GMAIL_TOKEN_KEY</code> (a long random value) to encrypt saved sign-ins.</li><li>Until Google verifies the app, add each teammate's Gmail address as a <b>test user</b> on the OAuth consent screen.</li></ol></details>`:'<p class="cm-muted">Ask an administrator to add the Google sign-in keys.</p>'}`;
 else if(g.connected)body=`<p class="cm-ok">${icon('check')}Connected as <strong>${esc(g.email)}</strong></p>${g.problem?cmAlert('warning',g.problem):''}<p class="cm-muted">${esc(String(g.sentToday||0))} sent from the CRM in the last 24 hours.</p><div class="cm-row-actions"><button type="button" class="btn" data-cm="gmail-connect">Reconnect</button><button type="button" class="btn" data-cm="gmail-disconnect">Disconnect</button></div>`;
 else body=`<p>Connect your own Gmail to read and send customer email here. You will sign in with Google; the CRM never sees your password.</p><div class="cm-row-actions"><button type="button" class="btn primary" data-cm="gmail-connect" ${CM.busy?'disabled':''}>${icon('mail')}Connect Gmail</button></div>`;
 return `<section class="cm-card"><div class="cm-card-head"><h2>Gmail</h2><span class="cm-pill ${g.connected?'on':''}">${g.connected?'Connected':g.configured?'Not connected':'Not set up'}</span></div>${body}</section>`;
}
function cmJustCallCard(){
 const j=CM.status?.justcall;if(!j)return '';
 let body;
 if(!j.configured)body=`<p>Call history and texts need the company JustCall API key. Calls still open in the JustCall dialer.</p>${S.user?.role==='admin'?`<details class="cm-setup"><summary>How an admin switches it on</summary><ol><li>In JustCall, open <b>Settings → Developers → API credentials</b> and create an API key and secret.</li><li>In Cloudflare, add the worker secrets <code>JUSTCALL_API_KEY</code> and <code>JUSTCALL_API_SECRET</code>. Optional: <code>JUSTCALL_FROM_NUMBER</code>, the company number texts go out from when a teammate has no line saved.</li></ol></details>`:'<p class="cm-muted">Ask an administrator to add the JustCall API key.</p>'}`;
 else body=`<p class="cm-ok">${icon('check')}Company JustCall account connected</p><p class="cm-muted">${j.line?`Your texts go out from <strong>${esc(j.line)}</strong>.`:j.companyLineSet?'Your texts go out from the company JustCall number.':'Save your JustCall line to send texts.'} <button type="button" class="cm-link" data-route="crm/settings">Change in Calls &amp; email</button></p>`;
 return `<section class="cm-card"><div class="cm-card-head"><h2>JustCall</h2><span class="cm-pill ${j.configured?'on':''}">${j.configured?'Connected':'Not set up'}</span></div>${body}</section>`;
}

/* ---------- customer lookup ---------- */
function cmLookupHtml(){
 return `<form class="cm-lookup" id="cm-lookup" novalidate><label class="cm-field"><span>Customer email</span><input id="cm-email" type="email" autocomplete="off" inputmode="email" placeholder="customer@example.com" value="${esc(CM.email)}"></label><label class="cm-field"><span>Customer phone</span><input id="cm-phone" type="tel" autocomplete="off" placeholder="+1 555 555 0100" value="${esc(CM.phone)}"></label><button class="btn primary" type="submit">${icon('filter')}Show conversations</button></form>`;
}

/* ---------- Gmail column ---------- */
function cmComposeHtml(){
 const c=CM.compose;if(!c)return '';
 return `<form class="cm-compose" id="cm-compose" novalidate><h3>${c.threadId?'Reply in Gmail':'New email from Gmail'}</h3><label class="cm-field"><span>To</span><input id="cm-to" type="email" value="${esc(c.to)}" ${c.threadId?'readonly':''}></label><label class="cm-field"><span>Subject</span><input id="cm-subject" type="text" maxlength="200" value="${esc(c.subject)}"></label><label class="cm-field"><span>Message</span><textarea id="cm-body" rows="8" maxlength="10000">${esc(c.body)}</textarea></label>${c.error?cmAlert('error',c.error):''}<p class="cm-muted">Sent from ${esc(CM.status?.gmail?.email||'your Gmail')}. It also appears in your Gmail Sent folder. Never send card numbers.</p><div class="cm-row-actions"><button class="btn primary" type="submit" ${CM.busy==='gmail-send'?'disabled':''}>${CM.busy==='gmail-send'?'Sending…':'Send'}</button><button class="btn" type="button" data-cm="compose-cancel">Cancel</button></div></form>`;
}
function cmGmailColumn(){
 const g=CM.status?.gmail;
 const head=`<div class="cm-col-head"><h2>${icon('mail')}Email</h2>${g?.connected&&cmValidEmail(CM.email)&&!CM.compose?`<button type="button" class="btn small primary" data-cm="compose-new">${icon('plus')}New email</button>`:''}</div>`;
 if(!g?.configured||!g?.connected)return `<section class="cm-col">${head}<p class="cm-empty">${g?.configured?'Connect your Gmail above to see email with this customer.':'Gmail is not set up yet.'}</p></section>`;
 if(!cmValidEmail(CM.email))return `<section class="cm-col">${head}<p class="cm-empty">Enter the customer's email address to see your emails with them.</p></section>`;
 let list='';
 if(CM.busy==='gmail-load')list='<p class="cm-empty">Loading emails…</p>';
 else if(CM.gmailError)list=cmAlert('error',CM.gmailError);
 else if(!CM.gmail?.messages?.length)list=`<p class="cm-empty">No emails with ${esc(CM.email)} in your Gmail.</p>`;
 else list=`<ul class="cm-mail">${CM.gmail.messages.map(m=>{const open=CM.open?.id===m.id;return `<li class="${m.direction} ${m.unread?'unread':''} ${open?'open':''}"><button type="button" class="cm-mail-row" data-cm-open="${esc(m.id)}" aria-expanded="${open}"><span class="cm-dir">${m.direction==='sent'?'You':esc(cmName(m.from))}</span><span class="cm-subj">${esc(m.subject)}</span><span class="cm-snip">${esc(m.snippet)}</span><time>${esc(cmWhen(m.at))}</time></button>${open?cmOpenHtml(m):''}</li>`;}).join('')}</ul>`;
 return `<section class="cm-col">${head}${cmComposeHtml()}${list}</section>`;
}
function cmOpenHtml(m){
 if(CM.busy==='gmail-open')return '<div class="cm-open"><p class="cm-empty">Opening…</p></div>';
 if(CM.openError)return `<div class="cm-open">${cmAlert('error',CM.openError)}</div>`;
 const o=CM.open;if(!o?.text&&o?.text!=='')return '';
 return `<div class="cm-open"><dl><dt>From</dt><dd>${esc(o.from)}</dd><dt>To</dt><dd>${esc(o.to)}</dd></dl><pre class="cm-text">${esc(o.text||'(This email has no text.)')}</pre><div class="cm-row-actions"><button type="button" class="btn small" data-cm="reply" data-cm-id="${esc(m.id)}">${icon('mail')}Reply</button></div></div>`;
}

/* ---------- JustCall column ---------- */
function cmCallsHtml(){
 const calls=CM.jc?.calls||[];
 if(CM.jc?.problems?.calls)return cmAlert('error',CM.jc.problems.calls);
 if(!calls.length)return '<p class="cm-empty">No calls with this number in the last 3 months.</p>';
 return `<ul class="cm-calls">${calls.map(c=>`<li><div class="cm-call-top"><strong>${esc(c.direction||'Call')}${c.type?' · '+esc(c.type):''}</strong><time>${esc(cmWhen(c.at))}</time></div><div class="cm-call-meta">${[c.duration,c.agent,c.disposition].filter(Boolean).map(esc).join(' · ')}</div>${c.summary?`<p class="cm-call-note"><b>AI summary:</b> ${esc(c.summary)}</p>`:''}${c.notes?`<p class="cm-call-note"><b>Notes:</b> ${esc(c.notes)}</p>`:''}${c.recording?`<a class="cm-link" href="${esc(c.recording)}" target="_blank" rel="noopener noreferrer">${icon('link')}Play recording</a>`:''}</li>`).join('')}</ul>`;
}
function cmTextsHtml(){
 const texts=[...(CM.jc?.texts||[])].reverse();
 if(CM.jc?.problems?.texts)return cmAlert('error',CM.jc.problems.texts);
 if(!texts.length)return '<p class="cm-empty">No texts with this number in the last 3 months.</p>';
 return `<ul class="cm-texts">${texts.map(t=>`<li class="${t.direction}"><p>${esc(t.body)}</p><small>${esc(cmWhen(t.at))}${t.agent?' · '+esc(t.agent):''}${t.status?' · '+esc(t.status):''}</small></li>`).join('')}</ul>`;
}
function cmJustCallColumn(){
 const j=CM.status?.justcall,phone=cmPhone(CM.phone);
 const dial=phone?`<a class="btn small primary" href="${esc((j?.dialer||'https://app.justcall.io/dialer')+'?numbers='+encodeURIComponent(phone))}" target="_blank" rel="noopener noreferrer">${icon('arrow')}Call ${esc(phone)}</a>`:'';
 const head=`<div class="cm-col-head"><h2>${CM_ICON}Calls &amp; texts</h2>${dial}</div>`;
 if(!phone)return `<section class="cm-col">${head}<p class="cm-empty">Enter the customer's phone number to see calls and texts.</p></section>`;
 if(!j?.configured)return `<section class="cm-col">${head}<p class="cm-empty">JustCall history is not set up yet. You can still call with the button above.</p></section>`;
 let inner;
 if(CM.busy==='jc-load')inner='<p class="cm-empty">Loading JustCall history…</p>';
 else if(CM.jcError)inner=cmAlert('error',CM.jcError);
 else inner=`<h3>Texts</h3>${cmTextsHtml()}${j.canText?`<form class="cm-sms" id="cm-sms" novalidate><label class="cm-field"><span>Text ${esc(phone)}</span><textarea id="cm-sms-body" rows="3" maxlength="1600" placeholder="Write a text message">${esc(CM.sms)}</textarea></label><div class="cm-sms-foot"><small id="cm-sms-count">${CM.sms.length}/1600</small><button class="btn primary" type="submit" ${CM.busy==='sms-send'?'disabled':''}>${CM.busy==='sms-send'?'Sending…':'Send text'}</button></div></form>`:`<p class="cm-muted">Save your JustCall line in Calls &amp; email to send texts.</p>`}<h3>Calls</h3>${cmCallsHtml()}`;
 return `<section class="cm-col">${head}${inner}</section>`;
}

/* ---------- drawing and actions ---------- */
function cmDraw(view){
 if(!cmCurrent(view))return;const body=$('#cm-body-wrap');if(!body)return;
 body.innerHTML=`${CM.notice?cmAlert(CM.notice.kind,CM.notice.text):''}<div class="cm-cards">${cmGmailCard()}${cmJustCallCard()}</div>${cmLookupHtml()}<div class="cm-cols">${cmGmailColumn()}${cmJustCallColumn()}</div>`;
 cmBind(view);
}
async function cmLoadGmail(view){
 CM.gmail=null;CM.gmailError='';CM.open=null;
 if(!CM.status?.gmail?.connected||!cmValidEmail(CM.email))return;
 CM.busy='gmail-load';cmDraw(view);
 try{const data=await api('/api/gmail/thread?'+new URLSearchParams({email:CM.email}),{quiet:true});if(!cmCurrent(view))return;CM.gmail=data;}
 catch(error){if(!cmCurrent(view))return;CM.gmailError=companyText(error?.message||'Your emails could not be loaded.');if(error?.data?.code==='COMMS_GMAIL_RECONNECT'||error?.data?.code==='COMMS_GMAIL_NOT_CONNECTED')void cmLoadStatus(view);}
 finally{if(cmCurrent(view)&&CM.busy==='gmail-load'){CM.busy='';cmDraw(view);}}
}
async function cmLoadJustCall(view){
 CM.jc=null;CM.jcError='';
 if(!CM.status?.justcall?.configured||!cmPhone(CM.phone))return;
 CM.busy='jc-load';cmDraw(view);
 try{const data=await api('/api/justcall/activity?'+new URLSearchParams({phone:cmPhone(CM.phone)}),{quiet:true});if(!cmCurrent(view))return;CM.jc=data;}
 catch(error){if(!cmCurrent(view))return;CM.jcError=companyText(error?.message||'JustCall history could not be loaded.');}
 finally{if(cmCurrent(view)&&CM.busy==='jc-load'){CM.busy='';cmDraw(view);}}
}
async function cmLoadStatus(view){
 const status=await api('/api/comms/status',{quiet:true});if(!cmCurrent(view))return;CM.status=status;cmDraw(view);
}
async function cmLoadAll(view){await cmLoadGmail(view);await cmLoadJustCall(view);}
function cmBind(view){
 const lookup=$('#cm-lookup');
 if(lookup)lookup.addEventListener('submit',event=>{event.preventDefault();const email=String($('#cm-email')?.value||'').trim().toLowerCase(),phone=String($('#cm-phone')?.value||'').trim();
  if(email&&!cmValidEmail(email)){CM.notice={kind:'error',text:'Enter a full email address, like name@example.com.'};cmDraw(view);$('#cm-email')?.focus();return;}
  if(phone&&!cmPhone(phone)){CM.notice={kind:'error',text:'Enter the phone number with country code, for example +1 555 555 0100.'};cmDraw(view);$('#cm-phone')?.focus();return;}
  CM.notice=null;CM.email=email;CM.phone=phone?cmPhone(phone):'';CM.compose=null;CM.sms='';
  const route=cmRoute();S.route=route;const hash=routeHref(route);if(location.hash!==hash)history.replaceState(null,'',hash);
  CM.gmail=null;CM.jc=null;CM.gmailError='';CM.jcError='';CM.open=null;cmDraw(view);void cmLoadAll(view);});
 for(const el of $$('[data-cm]'))el.onclick=()=>cmAction(view,el.dataset.cm,el);
 for(const el of $$('[data-cm-open]'))el.onclick=()=>cmOpen(view,el.dataset.cmOpen);
 const compose=$('#cm-compose');
 if(compose){
  const keep=()=>{if(!CM.compose)return;CM.compose.to=String($('#cm-to')?.value||'').trim();CM.compose.subject=String($('#cm-subject')?.value||'');CM.compose.body=String($('#cm-body')?.value||'');};
  for(const id of ['#cm-to','#cm-subject','#cm-body'])$(id)?.addEventListener('input',keep);
  compose.addEventListener('submit',event=>{event.preventDefault();keep();void cmSendEmail(view);});
 }
 const sms=$('#cm-sms');
 if(sms){const area=$('#cm-sms-body');area?.addEventListener('input',()=>{CM.sms=area.value;const c=$('#cm-sms-count');if(c)c.textContent=`${CM.sms.length}/1600`;});sms.addEventListener('submit',event=>{event.preventDefault();CM.sms=area?.value||'';void cmSendText(view);});}
}
async function cmOpen(view,id){
 if(CM.open?.id===id&&!CM.openError){CM.open=null;cmDraw(view);return;}
 CM.open={id};CM.openError='';CM.busy='gmail-open';cmDraw(view);
 try{const data=await api('/api/gmail/message?'+new URLSearchParams({id}),{quiet:true});if(!cmCurrent(view)||CM.open?.id!==id)return;CM.open=data;const row=CM.gmail?.messages?.find(m=>m.id===id);if(row)row.unread=false;}
 catch(error){if(cmCurrent(view))CM.openError=companyText(error?.message||'That email could not be opened.');}
 finally{if(cmCurrent(view)){CM.busy='';cmDraw(view);}}
}
async function cmAction(view,action,el){
 if(action==='gmail-connect'){
  if(CM.busy)return;CM.busy='connect';
  try{const {url}=await api('/api/gmail/connect',{method:'POST',body:{}});if(typeof url==='string'&&url.startsWith('https://accounts.google.com/'))location.assign(url);}
  catch(error){toast(error?.message||'Gmail could not be connected.',true);}
  finally{CM.busy='';}
  return;
 }
 if(action==='gmail-disconnect'){
  if(!confirm('Disconnect your Gmail from the CRM? Your email stays in Gmail.'))return;
  try{await api('/api/gmail/disconnect',{method:'POST',body:{}});toast('Gmail disconnected.');CM.gmail=null;CM.compose=null;await cmLoadStatus(view);}
  catch(error){toast(error?.message||'Gmail could not be disconnected.',true);}
  return;
 }
 if(action==='compose-new'){CM.compose={to:CM.email,subject:'',body:'',threadId:'',inReplyTo:'',requestId:cmId(),error:''};cmDraw(view);$('#cm-subject')?.focus();return;}
 if(action==='compose-cancel'){CM.compose=null;cmDraw(view);return;}
 if(action==='reply'){
  const m=CM.gmail?.messages?.find(x=>x.id===el.dataset.cmId)||CM.open;if(!m)return;
  const subject=/^re:/i.test(m.subject||'')?m.subject:'Re: '+(m.subject||'');
  CM.compose={to:CM.email,subject,body:'',threadId:m.threadId||'',inReplyTo:CM.open?.messageId||m.messageId||'',requestId:cmId(),error:''};cmDraw(view);$('#cm-body')?.focus();return;
 }
}
async function cmSendEmail(view){
 const c=CM.compose;if(!c||CM.busy)return;
 const problem=!cmValidEmail(c.to)?'Enter one valid customer email address.':!c.subject.trim()?'Enter a subject.':!c.body.trim()?'Write the message.':'';
 if(problem){c.error=problem;cmDraw(view);return;}
 c.error='';CM.busy='gmail-send';cmDraw(view);
 const payload={requestId:c.requestId,to:c.to,subject:c.subject,body:c.body};if(c.threadId)payload.threadId=c.threadId;if(/^<[^<>\s]{3,250}>$/.test(c.inReplyTo||''))payload.inReplyTo=c.inReplyTo;
 try{await api('/api/gmail/send',{method:'POST',body:payload});if(!cmCurrent(view))return;CM.compose=null;CM.busy='';if(CM.status?.gmail)CM.status.gmail.sentToday=(CM.status.gmail.sentToday||0)+1;toast('Email sent from your Gmail.');await cmLoadGmail(view);}
 catch(error){if(cmCurrent(view)&&CM.compose){CM.compose.error=companyText(error?.message||'The email was not sent.');if(error?.status&&error.status<500)CM.compose.requestId=cmId();}}
 finally{if(cmCurrent(view)&&CM.busy==='gmail-send'){CM.busy='';cmDraw(view);}}
}
async function cmSendText(view){
 const body=CM.sms.trim(),phone=cmPhone(CM.phone);if(!body||!phone||CM.busy)return;
 CM.busy='sms-send';cmDraw(view);
 const requestId=CM.smsRequest||(CM.smsRequest=cmId());
 try{await api('/api/justcall/text',{method:'POST',body:{requestId,to:phone,body}});if(!cmCurrent(view))return;CM.sms='';CM.smsRequest='';CM.busy='';if(CM.status?.justcall)CM.status.justcall.textsToday=(CM.status.justcall.textsToday||0)+1;toast('Text sent from JustCall.');await cmLoadJustCall(view);}
 catch(error){if(cmCurrent(view)){toast(error?.message||'The text was not sent.',true);if(error?.status&&error.status<500)CM.smsRequest='';}}
 finally{if(cmCurrent(view)&&CM.busy==='sms-send'){CM.busy='';cmDraw(view);}}
}
async function renderComms({requestId}){
 CM.epoch++;const view={epoch:CM.epoch,owner:cmOwner(),requestId};CM.view=view;CM.busy='';
 const params=new URLSearchParams(splitRoute(S.route||'').query);
 const email=String(params.get('email')||'').trim().toLowerCase(),phone=cmPhone(params.get('phone'));
 if(email!==CM.email||phone!==CM.phone){CM.compose=null;CM.sms='';}
 CM.email=cmValidEmail(email)?email:'';CM.phone=phone;CM.notice=null;
 const result=params.get('gmail');
 if(result==='connected')CM.notice={kind:'success',text:'Gmail connected. Your emails with customers now show here.'};
 else if(result==='failed')CM.notice={kind:'error',text:CM_REASON[params.get('reason')]||'Gmail was not connected. Try again.'};
 if(result){const route=cmRoute();S.route=route;history.replaceState(null,'',routeHref(route));}
 $('#page').innerHTML=pageHeader('Gmail & JustCall','Email a customer from your own Gmail and see every call and text with them in JustCall.','','COMMUNICATION')+'<div class="cm-space" id="cm-body-wrap"><p class="cm-empty">Loading…</p></div>';
 await cmLoadStatus(view);
 await cmLoadAll(view);
}

/* ---------- routing hooks (wrap the shell's router without editing it) ---------- */
function cmInsertNav(){
 const nav=$('#primary-nav');if(!nav||!S.user||S.meta?.comms?.canRead!==true)return;
 let item=nav.querySelector('[data-route="comms"]');
 if(!item){nav.insertAdjacentHTML('beforeend',`<button type="button" class="nav-item" data-route="comms">${CM_ICON}Gmail &amp; JustCall</button>`);item=nav.querySelector('[data-route="comms"]');}
 // Sits right after Email & calls, which another module may add a moment later.
 const inbox=nav.querySelector('[data-route="inbox"]'),departments=nav.querySelector('[data-route="departments"]');
 if(inbox){if(inbox.nextElementSibling!==item)inbox.after(item);}else if(departments&&item.nextElementSibling!==departments)departments.before(item);
 cmMarkNav();
}
function cmMarkNav(){if(splitRoute(S.route||'').path!=='comms')return;$$('.nav-item').forEach(el=>{const on=el.dataset.route==='comms';el.classList.toggle('active',on);if(on)el.setAttribute('aria-current','page');else el.removeAttribute('aria-current');});}
const cmBaseNormalizeRoute=normalizeRoute,cmBaseBuildNav=buildNav,cmBaseNavigate=navigate,cmBaseRenderRoute=renderRoute;
normalizeRoute=function(route){const {path,query}=splitRoute(route);if(path==='comms'||path==='gmail'||path==='justcall')return 'comms'+(query?'?'+query:'');return cmBaseNormalizeRoute(route);};
buildNav=function(){const result=cmBaseBuildNav.apply(this,arguments);if(S.user)cmInsertNav();return result;};
navigate=function(route,options){const result=cmBaseNavigate.call(this,route,options);if(S.user)cmInsertNav();if(splitRoute(S.route||'').path==='comms'){const crumb=$('#breadcrumb-current');if(crumb)crumb.textContent='Gmail & JustCall';}return result;};
renderRoute=async function(options={}){
 const {path}=splitRoute(S.route||'');
 if(path!=='comms'){pauseCommsView();return cmBaseRenderRoute.call(this,options);}
 const request=++S.request;
 for(const pause of ['pauseContactBadgesView','pauseOrderDeskView','pauseTeamChatView','pauseChatWorkspaceView','pauseCrmView','pauseCollaborationView','clearTeamPresenceView','pauseReviewsWorkspaceView','pauseLogisticsView','pauseInventoryView','pauseOwnerView','pauseFinanceView'])if(typeof globalThis[pause]==='function')globalThis[pause]();
 cmMarkNav();const crumb=$('#breadcrumb-current');if(crumb)crumb.textContent='Gmail & JustCall';
 try{if(S.meta?.comms?.canRead!==true)throw new Error('Your account cannot open Gmail & JustCall.');await renderComms({requestId:request});}
 catch(error){if(request===S.request&&S.user)$('#page').innerHTML=pageHeader('Gmail & JustCall unavailable','This page did not load.')+errorPanel(companyText(error?.message||'Try again.'));}
};
