/* Gmail & JustCall: one screen per customer, laid out as a conversation.
   Left: the emails with the customer from the teammate's own Gmail, as chat bubbles, with quick replies,
   attachments and a composer that replies in the same Gmail thread.
   Right: JustCall's own dialer embedded in the page (the teammate signs in to JustCall inside it), the call log
   and the text messages with the customer's number (company API key).
   Nothing on this page is sent to the AI assistant. */
const CM={epoch:0,view:null,status:null,email:'',phone:'',gmail:null,gmailError:'',full:{},jc:null,jcError:'',compose:null,sms:'',smsRequest:'',busy:'',notice:null,dial:{open:false,ready:false,loggedIn:false,agent:'',frame:null,call:null}};
const CM_ICON='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="5" width="13" height="10" rx="2"/><path d="m3.5 6 6 4.5 6-4.5"/><path d="M15.5 14.5c1.6 2.3 3.2 3.4 4.8 3.6l.7-1.9-2.2-1.2-1.1 1c-.9-.4-1.6-1.1-2-2"/></svg>';
const CM_REASON={declined:'You chose not to allow Gmail access. Nothing was connected.',expired:'The Gmail sign-in took too long. Click Connect Gmail again.',browser:'The Gmail sign-in finished in a different browser or tab. Click Connect Gmail again here.',scopes:'Google did not grant both "send" and "read" access. Click Connect Gmail again and tick both boxes.',no_refresh:'Google did not give a lasting sign-in. Remove "AUAPW" from your Google account\'s third-party access, then connect again.',not_configured:'Gmail is not set up for the CRM yet.',storage:'The connection could not be saved. Try again in a minute.',google_error:'Google did not finish the sign-in. Try again.',invalid:'The Gmail sign-in link was not valid. Click Connect Gmail again.'};

function cmOwner(){return S.user?JSON.stringify([S.user.id||'',S.user.role||'']):null;}
function cmCurrent(view){return !!view&&CM.view===view&&view.epoch===CM.epoch&&view.owner===cmOwner()&&view.requestId===S.request&&splitRoute(S.route||'').path==='comms';}
function pauseCommsView(){CM.epoch++;CM.view=null;if(typeof cmStopTimer==='function')cmStopTimer();if(CM.dial)CM.dial.frame=null;}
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
 return `<form class="cm-lookup" id="cm-lookup" novalidate><label class="cm-field"><span>Customer email</span><input id="cm-email" type="email" autocomplete="off" inputmode="email" placeholder="customer@example.com" value="${esc(CM.email)}"></label><label class="cm-field"><span>Customer phone</span><input id="cm-phone" type="tel" autocomplete="off" placeholder="+1 555 555 0100" value="${esc(CM.phone)}"></label><button class="btn primary" type="submit">${icon('filter')}Show conversation</button></form>`;
}

/* ---------- conversation (Gmail) ---------- */
const CM_QUICK=[
 ['Ask for VIN','Could you send me your vehicle\'s VIN? It is the 17-character number on your registration card or at the bottom of the windshield on the driver\'s side. I will use it to double-check the fitment before we ship.'],
 ['Send quote','Here is your quote:\nPart: \nPrice: $\nShipping: \nWarranty: \n\nReply to this email or call me to confirm the order.'],
 ['Follow up','Just checking in on the part you asked about. Are you still looking for it? I am happy to answer any questions.'],
 ['Payment link','You can pay securely with this link: \n\nPlease do not send card details by email or text.'],
 ['Shipped','Good news: your order has shipped.\nCarrier: \nTracking number: \n\nLet me know if you need anything else.']
];
const CM_SEND_ICON='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 3 10.5 13.5"/><path d="m21 3-6.5 18-4-7.5L3 9.5z"/></svg>';
const CM_CLIP_ICON='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m20.5 11.5-8.2 8.2a5 5 0 0 1-7.1-7.1l8.6-8.6a3.4 3.4 0 0 1 4.8 4.8l-8.6 8.6a1.7 1.7 0 0 1-2.4-2.4l7.9-7.9"/></svg>';
const CM_PHONE_ICON='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 3.5h3.2l1.6 4.2-2.1 1.4a11.5 11.5 0 0 0 7.2 7.2l1.4-2.1 4.2 1.6V19a2 2 0 0 1-2.2 2A17 17 0 0 1 3 5.7 2 2 0 0 1 5 3.5z"/></svg>';
const CM_TYPES='.pdf,.jpg,.jpeg,.png,.gif,.webp,.heic,.txt,.csv,.doc,.docx,.xls,.xlsx';
function cmInitials(name,email){const words=String(name||'').replace(/[^A-Za-z\s'-]/g,' ').trim().split(/\s+/).filter(Boolean);if(words.length)return (words[0][0]+(words.length>1?words[words.length-1][0]:'')).toUpperCase();return String(email||'?').slice(0,2).toUpperCase();}
function cmDayKey(at){const d=new Date(at);if(Number.isNaN(d.getTime()))return '';try{return d.toLocaleDateString('en-CA',{timeZone:S.timezone||undefined});}catch{return d.toISOString().slice(0,10);}}
function cmDayLabel(at){const key=cmDayKey(at),today=cmDayKey(Date.now()),yesterday=cmDayKey(Date.now()-86400e3);if(key===today)return 'Today';if(key===yesterday)return 'Yesterday';try{return new Date(at).toLocaleDateString('en-US',{timeZone:S.timezone||undefined,weekday:'short',month:'short',day:'numeric'});}catch{return key;}}
function cmTime(at){try{return new Date(at).toLocaleTimeString('en-US',{timeZone:S.timezone||undefined,hour:'numeric',minute:'2-digit'});}catch{return '';}}
function cmAgo(at){const ms=Date.now()-new Date(at).getTime();if(!Number.isFinite(ms)||ms<0)return '';const m=Math.round(ms/60000);if(m<1)return 'just now';if(m<60)return m+'m ago';const h=Math.round(m/60);if(h<24)return h+'h ago';const d=Math.round(h/24);return d<30?d+'d ago':cmWhen(at);}
function cmSize(n){return n>=1048576?(n/1048576).toFixed(1)+' MB':n>=1024?Math.round(n/1024)+' KB':n+' B';}
function cmBaseSubject(s){return String(s||'').replace(/^\s*((re|fwd?|aw)\s*:\s*)+/i,'').trim().toLowerCase();}
function cmLastMessage(){return (CM.gmail?.messages||[])[0]||null;}
function cmDefaultSubject(){const last=cmLastMessage();if(!last)return '';return /^re:/i.test(last.subject)?last.subject:'Re: '+last.subject;}

function cmBubbles(){
 const list=[...(CM.gmail?.messages||[])].reverse();let html='',day='',subject='';
 for(const m of list){
  const key=cmDayKey(m.at);if(key&&key!==day){day=key;html+=`<div class="cm-day"><span>${esc(cmDayLabel(m.at))}</span></div>`;}
  const showSubject=cmBaseSubject(m.subject)!==subject;subject=cmBaseSubject(m.subject);
  const full=CM.full[m.id],text=full?.text??m.text,sent=m.direction==='sent';
  const files=(full?.attachments||m.attachments||[]).map(a=>`<a class="cm-file" href="/api/gmail/attachment?${esc(new URLSearchParams({message:m.id,id:a.id}).toString())}" download>${CM_CLIP_ICON}<span>${esc(a.name)}</span><small>${esc(cmSize(a.size))}</small></a>`).join('');
  html+=`<div class="cm-bubble ${sent?'out':'in'}${m.unread?' unread':''}">${showSubject?`<div class="cm-bubble-subj">${icon('mail')}<span>${esc(m.subject)}</span></div>`:''}<div class="cm-bubble-text">${esc(text||m.snippet||'(This email has no text.)')}</div>${files?`<div class="cm-files">${files}</div>`:''}${m.trimmed&&!full?`<button type="button" class="cm-more" data-cm-full="${esc(m.id)}">${CM.busy==='full:'+m.id?'Opening…':'Show the full email'}</button>`:''}<div class="cm-bubble-meta">${sent?esc(cmName(m.from)||'You')+' · ':''}${esc(cmTime(m.at))}</div></div>`;
 }
 return html;
}
function cmComposerHtml(){
 const c=CM.compose,busy=CM.busy==='gmail-send';
 const files=c.files.map((f,i)=>`<span class="cm-chip-file">${CM_CLIP_ICON}${esc(f.name)} <small>${esc(cmSize(f.size))}</small><button type="button" aria-label="Remove ${esc(f.name)}" data-cm-unattach="${i}">×</button></span>`).join('');
 return `<form class="cm-composer" id="cm-compose" novalidate>
  <div class="cm-quick" role="group" aria-label="Quick replies">${CM_QUICK.map(([label],i)=>`<button type="button" class="cm-chip" data-cm-quick="${i}">${esc(label)}</button>`).join('')}</div>
  <label class="cm-visually-hidden" for="cm-subject">Subject</label><input id="cm-subject" class="cm-subject" type="text" maxlength="200" placeholder="Subject" value="${esc(c.subject)}">
  ${files?`<div class="cm-pending">${files}</div>`:''}
  ${c.error?cmAlert('error',c.error):''}
  <div class="cm-write"><label class="cm-attach" title="Attach files (PDF, photos, Word, Excel; up to 4 MB)"><input id="cm-files" type="file" multiple accept="${CM_TYPES}" ${c.files.length>=3?'disabled':''}>${CM_CLIP_ICON}<span class="cm-visually-hidden">Attach files</span></label>
   <label class="cm-visually-hidden" for="cm-body">Message</label><textarea id="cm-body" rows="1" maxlength="10000" placeholder="Write an email to ${esc(cmFirstName())}…">${esc(c.body)}</textarea>
   <button class="cm-send" type="submit" aria-label="Send email" ${busy?'disabled':''}>${busy?'<span class="cm-spin" aria-hidden="true"></span>':CM_SEND_ICON}</button></div>
  <p class="cm-from"><span class="cm-dot" aria-hidden="true"></span>Sent from ${esc(CM.status?.gmail?.email||'your Gmail')} through Gmail · replies land here and in your Gmail inbox</p>
 </form>`;
}
function cmFirstName(){const n=String(CM.gmail?.name||'').trim().split(/\s+/)[0];return n||CM.email||'the customer';}
function cmConversation(){
 const g=CM.status?.gmail;
 const name=CM.gmail?.name||'',counts=CM.gmail?.counts;
 const head=`<header class="cm-convo-head"><span class="cm-avatar" aria-hidden="true">${esc(cmInitials(name,CM.email))}</span><div class="cm-who"><strong>${esc(name||CM.email||'Customer')}</strong>${name&&CM.email?`<span>${esc(CM.email)}</span>`:''}</div>${counts?`<span class="cm-counts">${counts.received} received · ${counts.sent} sent</span>`:''}</header>`;
 let body;
 if(!g?.configured)body=`<div class="cm-convo-empty"><p>Gmail is not set up for the CRM yet.</p></div>`;
 else if(!g.connected)body=`<div class="cm-convo-empty"><p>Connect your Gmail to see and send email here.</p><button type="button" class="btn primary" data-cm="gmail-connect">${icon('mail')}Connect Gmail</button></div>`;
 else if(!cmValidEmail(CM.email))body=`<div class="cm-convo-empty"><p>Enter the customer's email address above to open the conversation.</p></div>`;
 else if(CM.busy==='gmail-load')body=`<div class="cm-convo-empty"><p>Loading the conversation…</p></div>`;
 else if(CM.gmailError)body=`<div class="cm-convo-empty">${cmAlert('error',CM.gmailError)}</div>`;
 else body=`<div class="cm-thread" id="cm-thread" tabindex="0" aria-label="Email conversation">${CM.gmail?.messages?.length?cmBubbles():`<p class="cm-thread-empty">No emails with ${esc(CM.email)} yet. Write the first one below.</p>`}</div>${cmComposerHtml()}`;
 return `<section class="cm-convo">${head}${body}</section>`;
}

/* ---------- dialer, calls and texts (JustCall) ---------- */
function cmCallResult(c){return [c.direction,c.type].filter(Boolean).join(' · ')||'Call';}
const JC_ORIGIN='https://app.justcall.io',JC_PREF='auapw-jc-dialer';
function cmDialTop(){
 const phone=cmPhone(CM.phone),name=CM.gmail?.name||'',last=(CM.jc?.calls||[])[0],d=CM.dial;
 const href=phone?JC_ORIGIN+'/dialer?numbers='+encodeURIComponent(phone):'';
 let status='';
 if(d.call){const c=d.call;status=c.state==='ringing'?`<span class="cm-live ring">${c.direction==='inbound'?'Incoming call'+(c.from?' from '+esc(c.from):''):'Ringing…'}</span>`:c.state==='answered'?`<span class="cm-live on">In call · <span id="cm-call-timer">${esc(cmClock((Date.now()-c.started)/1000))}</span></span>`:`<span class="cm-live">Call ended${c.duration!=null?' · '+esc(cmClock(c.duration)):''}</span>`;}
 const head=`<div class="cm-side-head"><h2>Dialer</h2>${last?`<span>Last call ${esc(cmAgo(last.at))}</span>`:''}</div>`;
 const face=`<div class="cm-dial-face"><span class="cm-dial-ring${d.call?.state==='answered'?' live':''}" aria-hidden="true">${CM_PHONE_ICON}</span><strong>${esc(name||(phone||'No number'))}</strong><span class="cm-dial-num">${phone?esc(phone):'Enter the customer phone above'}</span>${status}</div>`;
 let actions;
 if(CM.status?.justcall?.dialerAllowed===false)return head+face+`<p class="cm-muted cm-center">The administrator has switched off your Sales Dialer. Ask them to switch it on to call or text customers from here.</p>`;
 if(!d.open)actions=`<div class="cm-dial-actions"><button type="button" class="cm-call-btn" data-cm="dialer-open">${CM_PHONE_ICON}Open dialer here</button>${phone?`<a class="btn small" href="${esc(href)}" target="_blank" rel="noopener noreferrer">Open in new window</a>`:''}</div><p class="cm-muted cm-center">Sign in to JustCall once inside the dialer. Calls use your own JustCall line, microphone and headset.</p>`;
 else actions=`<div class="cm-dial-actions">${phone?`<button type="button" class="cm-call-btn" data-cm="dial" ${d.ready?'':'disabled'}>${CM_PHONE_ICON}${d.ready?'Put number in dialer':'Loading dialer…'}</button>`:''}<button type="button" class="btn small" data-cm="dialer-close">Hide dialer</button></div><p class="cm-muted cm-center">${d.loggedIn?`Signed in to JustCall${d.agent?' as '+esc(d.agent):''}. `:'Sign in inside the dialer below. '}Press the green button in the dialer to call; mute and end the call there. Keep this page open during a call.</p>`;
 return head+face+actions;
}
function cmClock(sec){sec=Math.max(0,Math.round(Number(sec)||0));const h=Math.floor(sec/3600),m=Math.floor(sec%3600/60),s=sec%60;return (h?h+':'+String(m).padStart(2,'0'):m)+':'+String(s).padStart(2,'0');}
function cmDialLog(){
 const j=CM.status?.justcall,phone=cmPhone(CM.phone),calls=CM.jc?.calls||[],last=calls[0];
 if(!phone)return '';
 if(!j?.configured)return '<p class="cm-muted">Call history shows here once the company JustCall API key is added.</p>';
 if(CM.busy==='jc-load')return '<p class="cm-empty">Loading calls…</p>';
 if(CM.jcError)return cmAlert('error',CM.jcError);
 if(CM.jc?.problems?.calls)return cmAlert('error',CM.jc.problems.calls);
 if(!CM.jc)return '';
 const stats=`<div class="cm-stats"><div><span>Calls</span><strong>${calls.length}</strong></div><div><span>Last result</span><strong>${esc(last?cmCap(last.type||last.direction||'—'):'—')}</strong></div></div>`;
 return stats+(calls.length?`<h3>Call log</h3><ul class="cm-calllog">${calls.map(c=>`<li><span class="cm-call-ico ${/miss|no.?answer|voicemail|abandon/i.test(c.type)?'missed':''}" aria-hidden="true">${CM_PHONE_ICON}</span><div><strong>${esc(cmCap(c.type||cmCallResult(c)))}${c.duration?' · '+esc(c.duration):''}</strong><small>${esc([c.agent,c.direction,cmAgo(c.at)].filter(Boolean).join(' · '))}</small>${c.summary||c.notes||c.recording||c.disposition?`<details><summary>Details</summary>${c.summary?`<p><b>AI summary:</b> ${esc(c.summary)}</p>`:''}${c.notes?`<p><b>Notes:</b> ${esc(c.notes)}</p>`:''}${c.disposition?`<p><b>Disposition:</b> ${esc(c.disposition)}</p>`:''}${c.recording?`<a class="cm-link" href="${esc(c.recording)}" target="_blank" rel="noopener noreferrer">${icon('link')}Play recording</a>`:''}</details>`:''}</div></li>`).join('')}</ul>`:'<p class="cm-empty">No calls with this number in the last 3 months.</p>');
}
function cmCap(t){t=String(t||'');return t.charAt(0).toUpperCase()+t.slice(1);}

/* The JustCall dialer runs in JustCall's own frame. The page only puts a number in it and listens for call events;
   messages are accepted only from that frame on app.justcall.io, and are shown as status, never saved. */
function cmDialerOpen(){
 const host=$('#cm-jc-host');if(!host)return;
 if(!CM.dial.frame||!host.contains(CM.dial.frame)){
  const f=document.createElement('iframe');f.src=JC_ORIGIN+'/dialer'+(cmPhone(CM.phone)?'?numbers='+encodeURIComponent(cmPhone(CM.phone)):'');f.title='JustCall dialer';f.allow='microphone; autoplay; clipboard-read; clipboard-write';f.className='cm-jc-frame';f.referrerPolicy='no-referrer';
  f.addEventListener('load',()=>{if(CM.dial.frame!==f)return;CM.dial.ready=true;try{f.contentWindow.postMessage({type:'is-logged-in'},JC_ORIGIN);}catch{}cmDrawDial();});
  host.replaceChildren(f);CM.dial.frame=f;CM.dial.ready=false;
 }
 host.hidden=false;CM.dial.open=true;try{localStorage.setItem(JC_PREF,'1');}catch{}
 cmDrawDial();
}
function cmDialerClose(){const host=$('#cm-jc-host');if(CM.dial.call?.state==='answered'&&!confirm('A call is in progress. Hiding the dialer ends it. Hide anyway?'))return;if(host)host.replaceChildren();if(host)host.hidden=true;CM.dial={open:false,ready:false,loggedIn:false,agent:'',frame:null,call:null};try{localStorage.removeItem(JC_PREF);}catch{}cmStopTimer();cmDrawDial();}
function cmDial(){const phone=cmPhone(CM.phone),f=CM.dial.frame;if(!phone||!f?.contentWindow||!CM.dial.ready)return;f.contentWindow.postMessage({type:'dial-number',phoneNumber:phone},JC_ORIGIN);toast('Number placed in the JustCall dialer. Press its green call button.');}
function cmStopTimer(){if(CM.dial.timer){clearInterval(CM.dial.timer);CM.dial.timer=null;}}
function cmOnDialerMessage(event){
 const f=CM.dial.frame;if(event.origin!==JC_ORIGIN||!f||event.source!==f.contentWindow)return;
 const msg=event.data;if(!msg||typeof msg!=='object'||typeof msg.name!=='string')return;
 const data=msg.data&&typeof msg.data==='object'?msg.data:{},text=v=>typeof v==='string'?v.slice(0,40):'';
 if(msg.name==='logged-in-status'){CM.dial.loggedIn=data.logged_in===true;CM.dial.agent=CM.dial.loggedIn?String(data.user_info?.name||'').slice(0,80):'';}
 else if(msg.name==='is-logged-in'){CM.dial.loggedIn=msg.data===true||msg.data==='true';}
 else if(msg.name==='call-ringing'){CM.dial.call={state:'ringing',direction:data.direction==='inbound'?'inbound':'outbound',from:text(data.from),started:0};}
 else if(msg.name==='call-answered'){CM.dial.call={...(CM.dial.call||{}),state:'answered',started:Date.now()};cmStopTimer();CM.dial.timer=setInterval(()=>{const t=$('#cm-call-timer');if(!t||CM.dial.call?.state!=='answered'){cmStopTimer();return;}t.textContent=cmClock((Date.now()-CM.dial.call.started)/1000);},1000);}
 else if(msg.name==='call-ended'){const sec=Number(data.duration);CM.dial.call={...(CM.dial.call||{}),state:'ended',duration:Number.isFinite(sec)&&sec>=0&&sec<86400?sec:(CM.dial.call?.started?(Date.now()-CM.dial.call.started)/1000:null)};cmStopTimer();const view=CM.view;setTimeout(()=>{if(cmCurrent(view))void cmLoadJustCall(view);},6000);}
 else return;
 cmDrawDial();
}
window.addEventListener('message',cmOnDialerMessage);
function cmTextsCard(){
 const j=CM.status?.justcall,phone=cmPhone(CM.phone);
 if(!phone||!j?.configured)return '';
 const texts=[...(CM.jc?.texts||[])].reverse();
 let list;
 if(CM.busy==='jc-load')list='<p class="cm-empty">Loading texts…</p>';
 else if(CM.jcError)list='';
 else if(CM.jc?.problems?.texts)list=cmAlert('error',CM.jc.problems.texts);
 else list=texts.length?`<ul class="cm-texts">${texts.map(t=>`<li class="${t.direction}"><p>${esc(t.body)}</p><small>${esc(cmWhen(t.at))}${t.agent?' · '+esc(t.agent):''}${t.status?' · '+esc(t.status):''}</small></li>`).join('')}</ul>`:'<p class="cm-empty">No texts with this number in the last 3 months.</p>';
 const form=j.canText?`<form class="cm-sms" id="cm-sms" novalidate><label class="cm-visually-hidden" for="cm-sms-body">Text message</label><textarea id="cm-sms-body" rows="2" maxlength="1600" placeholder="Text ${esc(phone)}…">${esc(CM.sms)}</textarea><div class="cm-sms-foot"><small id="cm-sms-count">${CM.sms.length}/1600 · from ${esc(j.line||'the company line')}</small><button class="btn small primary" type="submit" ${CM.busy==='sms-send'?'disabled':''}>${CM.busy==='sms-send'?'Sending…':'Send text'}</button></div></form>`:'<p class="cm-muted">Save your JustCall line in Calls &amp; email to send texts.</p>';
 return `<section class="cm-side"><div class="cm-side-head"><h2>Text messages</h2><span>${texts.length} in 3 months</span></div>${list}${form}</section>`;
}

/* ---------- drawing ---------- */
function cmBlankCompose(){return {subject:cmDefaultSubject(),body:'',files:[],requestId:cmId(),error:''};}
function cmDrawTop(view){if(!cmCurrent(view))return;const el=$('#cm-top');if(!el)return;el.innerHTML=`${CM.notice?cmAlert(CM.notice.kind,CM.notice.text):''}<div class="cm-cards">${cmGmailCard()}${cmJustCallCard()}</div>${cmLookupHtml()}`;cmBindTop(view);}
function cmDrawConvo(view,{keepScroll=false}={}){
 if(!cmCurrent(view))return;const el=$('#cm-left');if(!el)return;
 const before=$('#cm-thread')?.scrollTop,focus=document.activeElement?.id,caret=document.activeElement?.selectionStart;
 if(!CM.compose)CM.compose=cmBlankCompose();
 el.innerHTML=cmConversation();
 const thread=$('#cm-thread');if(thread)thread.scrollTop=keepScroll&&before!=null?before:thread.scrollHeight;
 cmBindConvo(view);
 if(focus&&['cm-body','cm-subject'].includes(focus)){const f=$('#'+focus);if(f){f.focus();if(caret!=null)try{f.setSelectionRange(caret,caret);}catch{}}}
 cmGrow();
}
function cmDrawDial(){
 const top=$('#cm-dial-top');if(top){top.innerHTML=cmDialTop();for(const el of top.querySelectorAll('[data-cm]'))el.onclick=()=>cmAction(CM.view,el.dataset.cm,el);}
 const log=$('#cm-dial-log');if(log)log.innerHTML=cmDialLog();
 const host=$('#cm-jc-host');if(host)host.hidden=!CM.dial.open;
}
function cmDrawTexts(view){if(!cmCurrent(view))return;const el=$('#cm-texts');if(!el)return;el.innerHTML=cmTextsCard();el.hidden=!el.innerHTML;cmBindTexts(view);const list=el.querySelector('.cm-texts');if(list)list.scrollTop=list.scrollHeight;}
function cmDraw(view){cmDrawTop(view);cmDrawConvo(view);cmDrawDial();cmDrawTexts(view);}
function cmGrow(){const t=$('#cm-body');if(!t)return;t.style.height='auto';t.style.height=Math.min(t.scrollHeight,220)+'px';}

/* ---------- loading ---------- */
async function cmLoadGmail(view){
 CM.gmail=null;CM.gmailError='';CM.full={};
 if(!CM.status?.gmail?.connected||!cmValidEmail(CM.email)){cmDrawConvo(view);return;}
 CM.busy='gmail-load';cmDrawConvo(view);
 try{const data=await api('/api/gmail/thread?'+new URLSearchParams({email:CM.email}),{quiet:true});if(!cmCurrent(view))return;CM.gmail=data;if(CM.compose&&!CM.compose.body&&!CM.compose.files.length)CM.compose.subject=cmDefaultSubject();else if(CM.compose&&!CM.compose.subject)CM.compose.subject=cmDefaultSubject();}
 catch(error){if(!cmCurrent(view))return;CM.gmailError=companyText(error?.message||'Your emails could not be loaded.');const code=error?.data?.code;if(code==='COMMS_GMAIL_RECONNECT'||code==='COMMS_GMAIL_NOT_CONNECTED')void cmLoadStatus(view);}
 finally{if(cmCurrent(view)&&CM.busy==='gmail-load'){CM.busy='';cmDrawConvo(view);cmDrawDial();}}
}
async function cmLoadJustCall(view){
 CM.jc=null;CM.jcError='';
 if(!CM.status?.justcall?.configured||!cmPhone(CM.phone)){cmDrawDial();cmDrawTexts(view);return;}
 CM.busy=CM.busy||'jc-load';const mine=CM.busy==='jc-load';cmDrawDial();cmDrawTexts(view);
 try{const data=await api('/api/justcall/activity?'+new URLSearchParams({phone:cmPhone(CM.phone)}),{quiet:true});if(!cmCurrent(view))return;CM.jc=data;}
 catch(error){if(!cmCurrent(view))return;CM.jcError=companyText(error?.message||'JustCall history could not be loaded.');}
 finally{if(cmCurrent(view)){if(mine&&CM.busy==='jc-load')CM.busy='';cmDrawDial();cmDrawTexts(view);}}
}
async function cmLoadStatus(view){const status=await api('/api/comms/status',{quiet:true});if(!cmCurrent(view))return;CM.status=status;cmDrawTop(view);cmDrawConvo(view);cmDrawDial();cmDrawTexts(view);}
async function cmLoadAll(view){await Promise.all([cmLoadGmail(view),cmLoadJustCall(view)]);}

/* ---------- events ---------- */
function cmBindTop(view){
 const lookup=$('#cm-lookup');
 if(lookup)lookup.addEventListener('submit',event=>{event.preventDefault();const email=String($('#cm-email')?.value||'').trim().toLowerCase(),phone=String($('#cm-phone')?.value||'').trim();
  if(email&&!cmValidEmail(email)){CM.notice={kind:'error',text:'Enter a full email address, like name@example.com.'};cmDrawTop(view);$('#cm-email')?.focus();return;}
  if(phone&&!cmPhone(phone)){CM.notice={kind:'error',text:'Enter the phone number with country code, for example +1 555 555 0100.'};cmDrawTop(view);$('#cm-phone')?.focus();return;}
  const changedEmail=email!==CM.email;CM.notice=null;CM.email=email;CM.phone=phone?cmPhone(phone):'';CM.sms='';if(changedEmail)CM.compose=null;
  const route=cmRoute();S.route=route;const hash=routeHref(route);if(location.hash!==hash)history.replaceState(null,'',hash);
  cmDrawTop(view);void cmLoadAll(view);});
 for(const el of $$('#cm-top [data-cm]'))el.onclick=()=>cmAction(view,el.dataset.cm,el);
}
function cmBindConvo(view){
 for(const el of $$('#cm-left [data-cm]'))el.onclick=()=>cmAction(view,el.dataset.cm,el);
 for(const el of $$('[data-cm-full]'))el.onclick=()=>cmFull(view,el.dataset.cmFull);
 const form=$('#cm-compose');if(!form)return;
 const c=CM.compose;
 $('#cm-subject')?.addEventListener('input',e=>{c.subject=e.target.value;});
 const body=$('#cm-body');
 body?.addEventListener('input',e=>{c.body=e.target.value;cmGrow();});
 body?.addEventListener('keydown',e=>{if(e.key==='Enter'&&(e.ctrlKey||e.metaKey)){e.preventDefault();form.requestSubmit();}});
 for(const el of $$('[data-cm-quick]'))el.onclick=()=>{const text=CM_QUICK[Number(el.dataset.cmQuick)]?.[1]||'';c.body=c.body.trim()?c.body.replace(/\s*$/,'')+'\n\n'+text:text;c.error='';cmDrawConvo(view,{keepScroll:true});const b=$('#cm-body');if(b){b.focus();b.setSelectionRange(b.value.length,b.value.length);}};
 for(const el of $$('[data-cm-unattach]'))el.onclick=()=>{c.files.splice(Number(el.dataset.cmUnattach),1);cmDrawConvo(view,{keepScroll:true});};
 $('#cm-files')?.addEventListener('change',async e=>{const picked=[...(e.target.files||[])];e.target.value='';await cmAddFiles(view,picked);});
 form.addEventListener('submit',e=>{e.preventDefault();void cmSendEmail(view);});
}
function cmBindTexts(view){
 const sms=$('#cm-sms');if(!sms)return;const area=$('#cm-sms-body');
 area?.addEventListener('input',()=>{CM.sms=area.value;const c=$('#cm-sms-count');if(c)c.textContent=`${CM.sms.length}/1600 · from ${CM.status?.justcall?.line||'the company line'}`;});
 sms.addEventListener('submit',e=>{e.preventDefault();CM.sms=area?.value||'';void cmSendText(view);});
}
async function cmAddFiles(view,picked){
 const c=CM.compose;if(!c)return;
 for(const file of picked){
  const ext=(file.name.match(/\.([A-Za-z0-9]{1,5})$/)?.[1]||'').toLowerCase();
  if(c.files.length>=3){c.error='Attach up to 3 files.';break;}
  if(!CM_TYPES.split(',').includes('.'+ext)){c.error=`${file.name} cannot be attached. Use PDF, photos, Word, Excel, CSV or text files.`;continue;}
  const total=c.files.reduce((n,f)=>n+f.size,0)+file.size;if(total>4*1024*1024){c.error='Attachments must be 4 MB or less in total. Send large files as a link.';continue;}
  try{const data=await new Promise((resolve,reject)=>{const r=new FileReader();r.onerror=()=>reject(new Error('read'));r.onload=()=>resolve(String(r.result).split(',')[1]||'');r.readAsDataURL(file);});c.files.push({name:file.name,size:file.size,data});c.error='';}
  catch{c.error=`${file.name} could not be read.`;}
 }
 if(cmCurrent(view))cmDrawConvo(view,{keepScroll:true});
}
async function cmFull(view,id){
 CM.busy='full:'+id;cmDrawConvo(view,{keepScroll:true});
 try{const data=await api('/api/gmail/message?'+new URLSearchParams({id}),{quiet:true});if(!cmCurrent(view))return;CM.full[id]=data;}
 catch(error){if(cmCurrent(view))toast(error?.message||'That email could not be opened.',true);}
 finally{if(cmCurrent(view)){CM.busy='';cmDrawConvo(view,{keepScroll:true});}}
}
async function cmAction(view,action){
 if(action==='gmail-connect'){
  if(CM.busy==='connect')return;CM.busy='connect';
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
 if(action==='dialer-open')return cmDialerOpen();
 if(action==='dialer-close')return cmDialerClose();
 if(action==='dial')return cmDial();
}
async function cmSendEmail(view){
 const c=CM.compose;if(!c||CM.busy==='gmail-send')return;
 c.subject=String($('#cm-subject')?.value??c.subject);c.body=String($('#cm-body')?.value??c.body);
 const problem=!cmValidEmail(CM.email)?'Enter the customer email address above.':!c.subject.trim()?'Enter a subject.':!c.body.trim()?'Write the message.':'';
 if(problem){c.error=problem;cmDrawConvo(view,{keepScroll:true});return;}
 const last=cmLastMessage(),same=last&&cmBaseSubject(last.subject)===cmBaseSubject(c.subject);
 const payload={requestId:c.requestId,to:CM.email,subject:c.subject.trim(),body:c.body};
 if(same&&/^[A-Za-z0-9]{6,40}$/.test(last.threadId||''))payload.threadId=last.threadId;
 if(same&&/^<[^<>\s]{3,250}>$/.test(last.messageId||''))payload.inReplyTo=last.messageId;
 if(c.files.length)payload.attachments=c.files.map(f=>({name:f.name,data:f.data}));
 c.error='';CM.busy='gmail-send';cmDrawConvo(view,{keepScroll:true});
 try{await api('/api/gmail/send',{method:'POST',body:payload});if(!cmCurrent(view))return;CM.busy='';if(CM.status?.gmail)CM.status.gmail.sentToday=(CM.status.gmail.sentToday||0)+1;toast('Email sent from your Gmail.');CM.compose=null;await cmLoadGmail(view);}
 catch(error){if(cmCurrent(view)&&CM.compose){CM.compose.error=companyText(error?.message||'The email was not sent.');if(error?.status&&error.status<500)CM.compose.requestId=cmId();}}
 finally{if(cmCurrent(view)&&CM.busy==='gmail-send'){CM.busy='';cmDrawConvo(view,{keepScroll:true});}}
}
async function cmSendText(view){
 const body=CM.sms.trim(),phone=cmPhone(CM.phone);if(!body||!phone||CM.busy==='sms-send')return;
 CM.busy='sms-send';cmDrawTexts(view);
 const requestId=CM.smsRequest||(CM.smsRequest=cmId());
 try{await api('/api/justcall/text',{method:'POST',body:{requestId,to:phone,body}});if(!cmCurrent(view))return;CM.sms='';CM.smsRequest='';CM.busy='';if(CM.status?.justcall)CM.status.justcall.textsToday=(CM.status.justcall.textsToday||0)+1;toast('Text sent from JustCall.');await cmLoadJustCall(view);}
 catch(error){if(cmCurrent(view)){toast(error?.message||'The text was not sent.',true);if(error?.status&&error.status<500)CM.smsRequest='';}}
 finally{if(cmCurrent(view)&&CM.busy==='sms-send'){CM.busy='';cmDrawTexts(view);}}
}
async function renderComms({requestId}){
 CM.epoch++;const view={epoch:CM.epoch,owner:cmOwner(),requestId};CM.view=view;CM.busy='';cmStopTimer();
 CM.dial={open:false,ready:false,loggedIn:false,agent:'',frame:null,call:null};
 const params=new URLSearchParams(splitRoute(S.route||'').query);
 const email=String(params.get('email')||'').trim().toLowerCase(),phone=cmPhone(params.get('phone'));
 if(email!==CM.email)CM.compose=null;
 if(phone!==CM.phone)CM.sms='';
 CM.email=cmValidEmail(email)?email:'';CM.phone=phone;CM.notice=null;CM.full={};
 const result=params.get('gmail');
 if(result==='connected')CM.notice={kind:'success',text:'Gmail connected. Your emails with customers now show here.'};
 else if(result==='failed')CM.notice={kind:'error',text:CM_REASON[params.get('reason')]||'Gmail was not connected. Try again.'};
 if(result){const route=cmRoute();S.route=route;history.replaceState(null,'',routeHref(route));}
 $('#page').innerHTML=pageHeader('Gmail & JustCall','Email a customer from your own Gmail and call or text them with JustCall, all in one place.',S.meta?.comms?.canMonitor===true?`<button type="button" class="btn" data-cm-go="comms?view=calls">${CM_PHONE_ICON}Call monitoring</button>`:'','COMMUNICATION')+
  `<div class="cm-space"><div id="cm-top"><p class="cm-empty">Loading…</p></div><div class="cm-main"><div id="cm-left"></div><aside class="cm-right" aria-label="Calls and texts"><section class="cm-side cm-dialer"><div id="cm-dial-top"></div><div id="cm-jc-host" class="cm-jc-host" hidden></div><div id="cm-dial-log"></div></section><div id="cm-texts"></div></aside></div></div>`;
 $('#page').querySelector('[data-cm-go]')?.addEventListener('click',e=>navigate(e.currentTarget.dataset.cmGo));
 await cmLoadStatus(view);
 let auto=false;try{auto=localStorage.getItem(JC_PREF)==='1';}catch{}
 if(auto&&cmCurrent(view))cmDialerOpen();
 await cmLoadAll(view);
}

/* ---------- Call monitoring (managers and admins): #/comms?view=calls ---------- */
const CM_PERIODS=[['today','Today'],['7d','Last 7 days'],['30d','Last 30 days']];
function cmMonitorHtml(){
 const m=CM.monitor||{},data=m.data;
 const tabs=`<div class="cm-mon-periods" role="group" aria-label="Period">${CM_PERIODS.map(([k,l])=>`<button type="button" class="btn ${m.period===k?'primary':''}" data-cm-period="${k}" aria-pressed="${m.period===k}">${esc(l)}</button>`).join('')}</div>`;
 if(m.busy&&!data)return tabs+'<p class="cm-empty">Loading calls…</p>';
 if(m.error)return tabs+cmAlert('error',m.error);
 if(!data)return tabs;
 const t=data.total||{},rate=t.calls?Math.round(t.answered/t.calls*100):0;
 const tiles=[['Calls',t.calls],['Outgoing',t.outgoing],['Incoming',t.incoming],['Answered',t.answered+' · '+rate+'%'],['Missed',t.missed],['Talk time',cmClock(t.talkSeconds)]];
 const agents=data.agents||[],calls=data.calls||[];
 return tabs+(data.partial?cmAlert('warning','Showing the newest 300 calls for this period. Pick a shorter period to see everything.'):'')+
  `<div class="cm-mon-tiles">${tiles.map(([l,v])=>`<div class="card cm-mon-tile"><span>${esc(l)}</span><strong>${esc(String(v??0))}</strong></div>`).join('')}</div>`+
  `<section class="card cm-mon-card"><h2 class="section-title">Calls by agent</h2>${agents.length?`<div class="table-wrap"><table class="cm-mon-table"><thead><tr><th>Agent</th><th>Calls</th><th>Outgoing</th><th>Incoming</th><th>Answered</th><th>Missed</th><th>Talk time</th><th>Last call</th></tr></thead><tbody>${agents.map(a=>`<tr><td><strong>${esc(a.agent)}</strong></td><td>${a.calls}</td><td>${a.outgoing}</td><td>${a.incoming}</td><td>${a.answered}</td><td class="${a.missed?'cm-mon-missed':''}">${a.missed}</td><td>${cmClock(a.talkSeconds)}</td><td>${esc(cmAgo(a.lastAt)||'—')}</td></tr>`).join('')}</tbody></table></div>`:'<p class="cm-empty">No calls in this period.</p>'}</section>`+
  `<section class="card cm-mon-card"><h2 class="section-title">Recent calls</h2>${calls.length?`<ul class="cm-calllog cm-mon-log">${calls.map(c=>`<li><span class="cm-call-ico ${c.missed?'missed':''}" aria-hidden="true">${CM_PHONE_ICON}</span><div><strong>${esc(cmCap(c.type||cmCallResult(c)))}${c.duration?' · '+esc(c.duration):''}</strong><small>${esc([c.agent||'No agent',c.incoming?'Incoming':'Outgoing',c.contact,cmWhen(c.at)].filter(Boolean).join(' · '))}</small>${c.summary||c.notes||c.recording||c.disposition?`<details><summary>Details</summary>${c.summary?`<p><b>AI summary:</b> ${esc(c.summary)}</p>`:''}${c.notes?`<p><b>Notes:</b> ${esc(c.notes)}</p>`:''}${c.disposition?`<p><b>Disposition:</b> ${esc(c.disposition)}</p>`:''}${c.recording?`<a class="cm-link" href="${esc(c.recording)}" target="_blank" rel="noopener noreferrer">${icon('link')}Play recording</a>`:''}</details>`:''}</div></li>`).join('')}</ul>`:'<p class="cm-empty">No calls in this period.</p>'}</section>`;
}
function cmDrawMonitor(view){if(!cmCurrent(view))return;const el=$('#cm-monitor');if(!el)return;el.innerHTML=cmMonitorHtml();el.querySelectorAll('[data-cm-period]').forEach(b=>b.addEventListener('click',()=>{if(CM.monitor.period===b.dataset.cmPeriod)return;CM.monitor.period=b.dataset.cmPeriod;CM.monitor.data=null;void cmLoadMonitor(view);}));}
async function cmLoadMonitor(view){
 const m=CM.monitor,period=m.period;m.busy=true;m.error='';cmDrawMonitor(view);
 try{const data=await api('/api/justcall/monitor?period='+encodeURIComponent(period),{quiet:true});if(!cmCurrent(view)||CM.monitor.period!==period)return;m.data=data;}
 catch(error){if(cmCurrent(view)&&CM.monitor.period===period)m.error=error?.message||'Calls could not be loaded.';}
 finally{if(cmCurrent(view)&&CM.monitor.period===period){m.busy=false;cmDrawMonitor(view);}}
}
async function renderCallMonitor({requestId}){
 CM.epoch++;const view={epoch:CM.epoch,owner:cmOwner(),requestId};CM.view=view;cmStopTimer();
 CM.monitor={period:CM.monitor?.period||'today',data:null,busy:false,error:''};
 $('#page').innerHTML=pageHeader('Call monitoring','Every JustCall call your team made or took: totals, each agent’s calls and talk time, and recordings.',`<button type="button" class="btn" data-cm-go="comms">${CM_PHONE_ICON}Back to dialer</button>`,'SUPPORT DASHBOARD')+'<div class="cm-space"><div id="cm-monitor"></div>'+(S.meta?.comms?.canManageDialer===true?'<section class="card cm-mon-card" id="cm-dialer-access" aria-label="Sales Dialer access"></section>':'')+'</div>';
 $('#page').querySelector('[data-cm-go]')?.addEventListener('click',()=>navigate('comms'));
 const status=await api('/api/comms/status',{quiet:true}).catch(()=>null);if(!cmCurrent(view))return;
 if(status&&!status.justcall?.configured){$('#cm-monitor').innerHTML=cmAlert('info','Call monitoring starts once the company JustCall API key and secret are added in Cloudflare.');return;}
 if(S.meta?.comms?.canManageDialer===true)void cmLoadDialerAccess(view);
 await cmLoadMonitor(view);
}
/* ---------- Sales Dialer access (administrator only) ---------- */
function cmDialerAccessHtml(){
 const a=CM.dialerAccess||{},rows=a.rows||[];
 const head='<h2 class="section-title">Sales Dialer access</h2><p class="cm-muted">Switch the JustCall dialer and texting on or off for each person. New people are on unless you switched it off on their invitation. You always keep the dialer.</p>';
 if(a.busy&&!a.loaded)return head+'<p class="cm-empty">Loading team…</p>';
 if(a.error)return head+cmAlert('error',a.error);
 if(a.ready===false)return head+cmAlert('info','Apply access-plan-schema.sql to the operations database to switch the dialer per person.');
 if(!rows.length)return head+'<p class="cm-empty">No active team members yet.</p>';
 return head+`<div class="table-wrap"><table class="cm-mon-table"><thead><tr><th>Person</th><th>Role</th><th>Sales Dialer</th></tr></thead><tbody>${rows.map(r=>`<tr><td><strong>${esc(r.name||r.email||r.id)}</strong></td><td>${esc(cmCap(r.role||''))}</td><td><button type="button" class="btn small ${r.dialerEnabled?'primary':''}" data-cm-dialer="${esc(r.id)}" aria-pressed="${r.dialerEnabled}" ${a.saving===r.id?'disabled':''}>${r.dialerEnabled?'On':'Off'}</button></td></tr>`).join('')}</tbody></table></div>`;
}
function cmDrawDialerAccess(view){
 if(!cmCurrent(view))return;const el=$('#cm-dialer-access');if(!el)return;el.innerHTML=cmDialerAccessHtml();
 el.querySelectorAll('[data-cm-dialer]').forEach(b=>b.addEventListener('click',()=>void cmToggleDialer(view,b.dataset.cmDialer)));
}
async function cmLoadDialerAccess(view){
 CM.dialerAccess={busy:true,loaded:false,rows:[],error:'',saving:''};cmDrawDialerAccess(view);
 try{const data=await api('/api/admin/dialer-access',{quiet:true});if(!cmCurrent(view))return;CM.dialerAccess={busy:false,loaded:true,ready:data?.ready!==false,rows:Array.isArray(data?.rows)?data.rows:[],error:'',saving:''};}
 catch(error){if(!cmCurrent(view))return;CM.dialerAccess={busy:false,loaded:true,rows:[],error:error?.message||'The team could not be loaded.',saving:''};}
 cmDrawDialerAccess(view);
}
async function cmToggleDialer(view,id){
 const a=CM.dialerAccess;if(!a||a.saving)return;const row=(a.rows||[]).find(r=>r.id===id);if(!row)return;
 a.saving=id;cmDrawDialerAccess(view);
 try{const result=await api('/api/admin/dialer-access',{method:'POST',body:{userId:id,enabled:!row.dialerEnabled,expectedRevision:row.revision}});if(!cmCurrent(view))return;row.dialerEnabled=result.dialerEnabled;row.revision=result.revision;toast('Sales Dialer '+(result.dialerEnabled?'on':'off')+' for '+(row.name||'this person')+'.');}
 catch(error){if(cmCurrent(view))toast(error?.message||'The switch could not be saved.',true);if(error?.status===409&&cmCurrent(view)){a.saving='';return cmLoadDialerAccess(view);}}
 finally{if(cmCurrent(view)&&CM.dialerAccess===a){a.saving='';cmDrawDialerAccess(view);}}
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
 try{if(S.meta?.comms?.canRead!==true)throw new Error('Your account cannot open Gmail & JustCall.');if(new URLSearchParams(splitRoute(S.route||'').query).get('view')==='calls'){if(S.meta?.comms?.canMonitor!==true)throw new Error('Only managers and admins can see call monitoring.');await renderCallMonitor({requestId:request});}else await renderComms({requestId:request});}
 catch(error){if(request===S.request&&S.user)$('#page').innerHTML=pageHeader('Gmail & JustCall unavailable','This page did not load.')+errorPanel(companyText(error?.message||'Try again.'));}
};
