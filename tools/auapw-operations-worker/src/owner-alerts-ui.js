/* Owner alerts: the admin's "I'm away / I'm available" switch in the top bar, the Owner alerts page
   (SMS delivery state, report preview, escalations and send history), the System health check and
   the per-agent Shift reports for managers. Values of secrets and phone numbers never reach the page. */
const OWN={epoch:0,busy:false};
const OWN_VIEWS=[['daily','Daily report'],['alerts','Owner alerts'],['health','System health'],['shifts','Shift reports']];
const OWN_TEAMS={sales:'Sales',support:'Support',buying:'Buying',shipping:'Shipping'};
const OWN_KINDS={report:'Scheduled report',escalation:'Urgent escalation',test:'Sent by you'};
const OWN_REASONS={'':'',not_configured:'Secrets missing',timeout:'Timed out',network:'Network error',provider_error:'JustCall error',daily_limit:'Daily limit reached',escalation_daily_limit:'Escalation limit reached',min_gap:'Too soon after the last SMS'};
const OWN_COUNTS=[['actions','Actions'],['recordsOpened','Records opened'],['stageMoves','Stage moves'],['statusUpdates','Status updates'],['notes','Notes & messages'],['followups','Follow-ups'],['handoffSteps','Handoff steps'],['logistics','Logistics'],['warnings','Warnings'],['blocks','Blocks']];
function ownerCanManage(){return !!S.user&&S.user.role==='admin'&&S.meta.ownerAlerts?.canManage===true;}
function ownerCanViewShifts(){return !!S.user&&S.meta.ownerAlerts?.canViewShiftReports===true;}
function pauseOwnerView(){OWN.epoch++;}
function ownTime(value){if(!value)return '—';const d=new Date(value);return Number.isNaN(d.getTime())?'—':d.toLocaleString(undefined,{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'});}
function ownCount(value){return value===null||value===undefined?'—':esc(String(value));}
function ownState(text,kind){return `<span class="badge ${kind}"><span class="dot"></span>${esc(text)}</span>`;}
function ownTabs(active){const tabs=OWN_VIEWS.filter(([key])=>key==='shifts'?ownerCanViewShifts():ownerCanManage());return tabs.length>1?`<nav class="own-tabs" aria-label="Owner tools">${tabs.map(([key,label])=>`<button type="button" class="btn ${key===active?'primary':''}" data-route="owner/${key}"${key===active?' aria-current="page"':''}>${esc(label)}</button>`).join('')}</nav>`:'';}
function ownMetric(label,value,foot,ico){return `<div class="metric own-metric"><div class="metric-label">${esc(label)}${icon(ico)}</div><div class="metric-value">${ownCount(value)}</div><div class="metric-foot">${esc(foot)}</div></div>`;}
function ownNotice(text,kind='warning'){return text?`<div class="alert ${kind} own-notice">${icon(kind==='warning'?'database':'info')}<p>${esc(text)}</p></div>`:'';}

/* ---------- top bar: I'm away / I'm available ---------- */
function renderOwnerAwayToggle(){
 const host=typeof $==='function'?$('.topbar-right'):null;if(!host||typeof host.insertBefore!=='function'||typeof document?.createElement!=='function')return;
 let button=$('#owner-away-toggle');
 if(!ownerCanManage()){if(button&&typeof button.remove==='function')button.remove();return;}
 if(!button){button=document.createElement('button');button.type='button';button.id='owner-away-toggle';button.onclick=()=>setOwnerAway(!S.meta.ownerAlerts?.away);host.insertBefore(button,host.firstChild);}
 const away=S.meta.ownerAlerts?.away===true;
 button.className='own-away-toggle '+(away?'away':'available');
 button.setAttribute('aria-pressed',away?'true':'false');
 button.setAttribute('aria-label',away?'You are marked away. Switch to available':'You are marked available. Switch to away');
 button.title=away?'Away: SMS reports go to your phone. Click when you are back.':'Available. Click when you leave to get SMS reports.';
 button.innerHTML=`<span class="own-away-dot" aria-hidden="true"></span><span>${away?'I’m away':'I’m available'}</span>`;
}
async function setOwnerAway(away,{alertsEnabled}={}){
 if(OWN.busy||!ownerCanManage())return false;OWN.busy=true;
 const button=$('#owner-away-toggle');if(button)button.disabled=true;
 try{
  const body={expectedRevision:Number(S.meta.ownerAlerts?.revision)||0};if(away!==undefined)body.away=away;if(alertsEnabled!==undefined)body.alertsEnabled=alertsEnabled;
  const result=await api('/api/owner/settings',{method:'POST',body});
  S.meta.ownerAlerts={...S.meta.ownerAlerts,...result.settings};
  toast(away===undefined?(result.settings.alertsEnabled?'Owner alerts turned on.':'Owner alerts turned off.'):result.settings.away?(result.sending?.ready?'Marked away. SMS reports will be sent to your phone.':'Marked away. '+(result.sending?.message||'')):'Welcome back. Marked available.');
  return true;
 }catch(e){toast(e.message,true);try{S.meta.ownerAlerts=(await api('/api/meta',{quiet:true})).ownerAlerts||S.meta.ownerAlerts;}catch{}return false;}
 finally{OWN.busy=false;if(button)button.disabled=false;renderOwnerAwayToggle();const {path}=splitRoute(S.route||'');if(path==='owner/alerts')renderRoute({silent:true});}
}

/* ---------- pages ---------- */
async function renderOwnerWorkspace({view,params,requestId}){
 pauseOwnerView();const epoch=OWN.epoch,current=()=>epoch===OWN.epoch&&requestId===S.request;
 if(view==='shifts')return renderOwnerShifts(current,params);
 if(!ownerCanManage()){$('#page').innerHTML=pageHeader('Not available','Owner alerts and the system health check are for administrators.','','OWNER TOOLS');return;}
 if(view==='health')return renderOwnerHealth(current);
 if(view==='daily')return renderOwnerDaily(current,params);
 return renderOwnerAlerts(current);
}
function ownReportTiles(r){
 const l=r.logistics,st=r.staff;
 return `<div class="own-metrics">${ownMetric('New leads',r.newLeads,'Website and manual','leads')}${ownMetric('New orders',r.newOrders,'Website and manual','orders')}${ownMetric('Stage moves',r.stageMoves,'Pipeline changes','activity')}${ownMetric('Warned / blocked',r.warnings===null?null:`${r.warnings} / ${r.blocks}`,'Pre-check results','shield')}${ownMetric('AI coaching',r.coaching,'Coaching events','ai')}${ownMetric('Logistics exceptions',l?l.exceptions:null,l?`${l.newExceptions} new · ${l.openClaims} open claims`:'Logistics unavailable','orders')}${ownMetric('Escalations',r.escalations?r.escalations.length:null,'3 warnings in 24 h','info')}${ownMetric('Staff online',st?st.online:null,st&&st.offline!==null?`${st.offline} offline`:'Presence unavailable','users')}</div>`;
}
async function renderOwnerAlerts(current){
 const [d,preview]=await Promise.all([api('/api/owner/status'),api('/api/owner/report').catch(error=>({error:error.message}))]);if(!current())return;
 const s=d.settings||{},sending=d.sending||{},away=s.away===true;
 S.meta.ownerAlerts={...S.meta.ownerAlerts,away,awaySince:s.awaySince,alertsEnabled:s.alertsEnabled,revision:s.revision};renderOwnerAwayToggle();
 const secrets=(d.secrets||[]).map(x=>`<li><code>${esc(x.name)}</code>${ownState(x.status==='configured'?'Configured':'Missing',x.status==='configured'?'good':'warn')}</li>`).join('');
 const limits=d.limits||{};
 const sends=(d.sends||[]).map(x=>`<tr><td>${esc(OWN_KINDS[x.kind]||human(x.kind))}</td><td>${ownState(human(x.status),x.status==='sent'?'good':x.status==='failed'?'bad':'warn')}</td><td>${esc(OWN_REASONS[x.reason]??(x.httpStatus?'HTTP '+x.httpStatus:human(x.reason)))}</td><td>${esc(String(x.chars||0))}</td><td>${esc(ownTime(x.at))}</td></tr>`).join('');
 const escalations=(d.escalations||[]).map(x=>`<tr><th scope="row">${esc(x.agent)}<span>${esc(OWN_TEAMS[x.team]||'No team')}</span></th><td>${esc(String(x.count))} warnings in 24 h</td><td>${x.ownerNotified?ownState('SMS sent','good'):ownState('In CRM alerts','blue')}</td><td>${esc(ownTime(x.at))}</td></tr>`).join('');
 const report=preview&&!preview.error?preview:null;
 $('#page').innerHTML=pageHeader('Owner alerts','When you are away, the CRM texts you a short report every 2 hours and an urgent text when an agent is escalated.','','OWNER TOOLS')+ownTabs('alerts')+ownNotice(d.notice)
 +`<section class="card own-hero ${away?'is-away':''}"><div class="own-hero-state"><span class="own-hero-light" aria-hidden="true"></span><div><div class="eyebrow">Your availability</div><h2>${away?'You are away':'You are available'}</h2><p>${away?`Since ${esc(ownTime(s.awaySince))}. Activity is collected and sent to your phone.`:'Nothing is sent. Switch to away when you leave.'}</p></div></div><div class="own-hero-actions"><button type="button" class="btn ${away?'':'primary'} own-big" data-own-action="away">${away?'I’m available':'I’m away'}</button><label class="own-switch-row"><span class="switch"><input type="checkbox" data-own-action="alerts" ${s.alertsEnabled?'checked':''} aria-label="Owner alerts by SMS"><span></span></span><span><strong>Owner alerts</strong><small>${s.alertsEnabled?'On':'Off'} · SMS by JustCall</small></span></label></div><div class="own-hero-status">${ownState(sending.ready?'Sending on':'Sending off',sending.ready?'good':'warn')}<p>${esc(sending.message||'')}</p></div></section>`
 +`<div class="own-grid"><section class="card own-card"><h2>Delivery</h2><ul class="own-list own-secrets">${secrets}</ul><p class="own-help">Add these as Cloudflare worker secrets. Values and the phone number are never shown here.</p><ul class="own-facts"><li>${icon('clock')}Scheduled report every ${esc(String((limits.reportIntervalMinutes||120)/60))} hours while away; quiet periods send nothing.</li><li>${icon('info')}Urgent text when an agent reaches ${esc(String(limits.escalationThreshold||3))} warnings in ${esc(String(limits.escalationWindowHours||24))} hours.</li><li>${icon('shield')}At most 1 report every ${esc(String(limits.minGapMinutes||30))} minutes and ${esc(String(limits.maxPerDay||12))} texts a day (${esc(String(d.usage?.last24h??0))} in the last 24 hours).</li><li>${icon('support')}${esc(d.call?.reason||'Phone calls are not available.')}</li></ul></section>`
 +`<section class="card own-card own-preview"><div class="own-card-head"><h2>Report preview</h2><button type="button" class="btn" data-own-action="send" ${sending.ready?'':'disabled'} title="${sending.ready?'Send this report to your phone now':esc(sending.message||'Sending is off')}">${icon('mail')}Send report now</button></div>${report?`<p class="own-help">${report.basis==='since_away'?'Since you went away':'Last 2 hours'} · ${esc(ownTime(report.report.from))} – ${esc(ownTime(report.report.to))}</p>${ownReportTiles(report.report)}<figure class="own-sms"><figcaption>SMS text · ${esc(String(report.chars))} characters</figcaption><pre>${esc(report.text)}</pre></figure><p class="own-help">${esc(report.notice)}</p>`:ownNotice(preview?.error||'The report preview is unavailable.')}</section></div>`
 +`<div class="own-grid"><section class="card own-card"><h2>Escalations</h2><p class="own-help">An agent with 3 pipeline warnings or blocks in 24 hours. Their team manager sees it in CRM alerts.</p>${escalations?`<div class="own-table"><table><thead><tr><th>Agent</th><th>Warnings</th><th>Owner</th><th>When</th></tr></thead><tbody>${escalations}</tbody></table></div>`:empty('No escalations','No agent has reached 3 warnings in 24 hours.','shield')}</section>`
 +`<section class="card own-card"><h2>Send history</h2><p class="own-help">Status only. Message text and phone numbers are not stored.</p>${sends?`<div class="own-table"><table><thead><tr><th>Type</th><th>Status</th><th>Detail</th><th>Chars</th><th>When</th></tr></thead><tbody>${sends}</tbody></table></div>`:empty('Nothing sent yet','Texts appear here once Owner alerts send one.','mail')}</section></div>`;
 $('[data-own-action="away"]')?.addEventListener('click',()=>setOwnerAway(!away));
 $('[data-own-action="alerts"]')?.addEventListener('change',event=>setOwnerAway(undefined,{alertsEnabled:event.target.checked}));
 $('[data-own-action="send"]')?.addEventListener('click',async event=>{const button=event.currentTarget;if(button.disabled)return;button.disabled=true;try{const result=await api('/api/owner/send-now',{method:'POST',body:{}});toast(result.ok?'Report sent to your phone.':'The report could not be sent.',!result.ok);}catch(e){toast(e.message,true);}finally{if(current())renderOwnerAlerts(current);}});
}
async function renderOwnerHealth(current){
 const d=await api('/api/owner/health');if(!current())return;
 const row=(name,label,state,kind)=>`<li><span><code>${esc(name)}</code>${label?`<small>${esc(label)}</small>`:''}</span>${ownState(state,kind)}</li>`;
 const bindings=(d.bindings||[]).map(b=>row(b.name,b.label,b.status==='present'?'Present':'Missing',b.status==='present'?'good':'bad')).join('');
 const secrets=(d.secrets||[]).map(g=>`<h3>${esc(g.group)}</h3><ul class="own-list">${g.items.map(x=>row(x.name,'',x.status==='configured'?'Configured':'Missing',x.status==='configured'?'good':/required/.test(g.group)?'warn':'')).join('')}</ul>`).join('');
 const schemas=(d.schemas||[]).map(x=>`<tr><th scope="row"><code>${esc(x.file)}</code><span>${esc(x.label)} · ${esc(x.database)}</span></th><td>${ownState(human(x.status),x.status==='applied'?'good':x.status==='unavailable'?'bad':'warn')}</td><td>${x.missing?.length?esc(x.missing.join(', ')):'—'}</td></tr>`).join('');
 const providers=(d.aiProviders||[]).map(p=>row(p.id,p.label,p.status==='configured'?'Configured':'Missing',p.status==='configured'?'good':'')).join('');
 const o=d.ownerAlerts||{},c=d.cron||{};
 const applied=(d.schemas||[]).filter(x=>x.status==='applied').length,total=(d.schemas||[]).length;
 $('#page').innerHTML=pageHeader('System health','Which connections, secrets and database tables this CRM can see right now. Names and states only.','','OWNER TOOLS')+ownTabs('health')+ownNotice(d.notice,'source-note')
 +`<div class="own-metrics own-metrics-4">${ownMetric('Bindings',`${(d.bindings||[]).filter(b=>b.status==='present').length}/${(d.bindings||[]).length}`,'Databases, AI and queue','database')}${ownMetric('Schemas applied',`${applied}/${total}`,'Tables found in the database','database')}${ownMetric('Owner alerts',o.alertsEnabled?'On':'Off',o.sending==='on'?'Sending on':'Sending off','mail')}${ownMetric('Last cron run',c.ownerAlertsLastRunAt?ownTime(c.ownerAlertsLastRunAt):'Never',`Schedule ${c.schedule||''}`,'clock')}</div>`
 +`<div class="own-grid"><section class="card own-card"><h2>Bindings</h2><ul class="own-list">${bindings}</ul></section><section class="card own-card"><h2>Secrets</h2>${secrets}</section></div>`
 +`<section class="card own-card"><h2>Database schemas</h2><div class="own-table"><table><thead><tr><th>Schema file</th><th>Status</th><th>Missing tables</th></tr></thead><tbody>${schemas}</tbody></table></div><p class="own-help">Apply a missing file to the named D1 database with Wrangler. Every schema file is additive and safe to re-apply.</p></section>`
 +`<div class="own-grid"><section class="card own-card"><h2>AI providers</h2><ul class="own-list">${providers}</ul></section><section class="card own-card"><h2>Owner alerts & schedule</h2><ul class="own-list">${row('Owner alerts','',o.alertsEnabled?'On':'Off',o.alertsEnabled?'good':'warn')}${row('Availability','',o.away?'Away':'Available',o.away?'blue':'good')}${row('SMS sending','',o.sending==='on'?'On':'Off',o.sending==='on'?'good':'warn')}${row('Phone call','',human(o.call||'not available'),'')}${row('Owner alerts cron','',c.ownerAlertsLastRunAt?ownTime(c.ownerAlertsLastRunAt):'Not run yet',c.ownerAlertsLastRunAt?'good':'warn')}${row('Assistant scheduler','',c.assistantSchedulerLastRunAt?ownTime(c.assistantSchedulerLastRunAt):'Not run yet',c.assistantSchedulerLastRunAt?'good':'')}</ul>${o.reason?`<p class="own-help">${esc(o.reason)}</p>`:''}</section></div>`;
}
async function renderOwnerShifts(current,params){
 if(!ownerCanViewShifts()){$('#page').innerHTML=pageHeader('Shift reports','Shift reports are available to team managers and administrators.','','TEAM OVERSIGHT')+empty('Not a team manager','Ask an administrator to assign you as a team manager.','users');return;}
 const day=params?.get('day')||'';const d=await api('/api/owner/shift-reports'+(day?'?day='+encodeURIComponent(day):''));if(!current())return;
 const keys=OWN_COUNTS.filter(([key])=>(d.countKeys||[]).includes(key));
 const rows=(d.agents||[]).map(a=>`<tr><th scope="row"><strong>${esc(a.name||a.userId)}</strong><span>${esc(human(a.role||''))} · ${esc(a.source==='end_of_day'?'End of day':a.source==='sign_out'?'At sign-out':'Live today')}</span></th>${keys.map(([key])=>`<td class="${(key==='warnings'||key==='blocks')&&a.counts[key]?'own-warn':''}">${esc(String(a.counts?.[key]??0))}</td>`).join('')}<td>${esc(a.firstAt?ownTime(a.firstAt):'—')}<small>${esc(a.lastAt?'to '+ownTime(a.lastAt):'')}</small></td></tr>`).join('');
 const totals=`<tr class="own-total"><th scope="row">Total</th>${keys.map(([key])=>`<td>${esc(String(d.totals?.[key]??0))}</td>`).join('')}<td></td></tr>`;
 $('#page').innerHTML=pageHeader('Shift reports',d.scope==='all'?'Per-agent counts for the business day, saved at sign-out and completed at the end of the day.':'Per-agent counts for your team, saved at sign-out and completed at the end of the day.','','TEAM OVERSIGHT')+ownTabs('shifts')+ownNotice(d.notice)
 +`<form class="own-day" data-own-day><label>Business day<input type="date" name="day" value="${esc(d.day)}" max="${esc(d.today)}" required></label><button type="submit" class="btn">${icon('filter')}Show</button><span class="own-help">Counts only. No customer details are included.</span></form>`
 +`<section class="card own-card">${rows?`<div class="own-table"><table><caption class="sr-only">Per-agent shift counts</caption><thead><tr><th>Agent</th>${keys.map(([,label])=>`<th>${esc(label)}</th>`).join('')}<th>Active</th></tr></thead><tbody>${rows}${totals}</tbody></table></div>`:empty('No activity','No recorded activity for this day.','activity')}</section>`;
 $('[data-own-day]')?.addEventListener('submit',event=>{event.preventDefault();const value=event.target.elements.day.value;if(value)navigate('owner/shifts?day='+encodeURIComponent(value));});
}


/* ---------- Daily report: Admin Popat's morning report to the owner, and the phone report setup ---------- */
const OWN_SEND={sent:['Sent','good'],failed:['Failed','bad'],skipped:['Not sent','warn'],pending:['Waiting','blue']};
const OWN_SEND_REASON={'':'',not_configured:'Not set up',late:'Too late in the day',timeout:'Timed out',network:'Network error',provider_error:'Provider error'};
function ownSendState(value,reason){const [label,kind]=OWN_SEND[value]||[human(value||''),''];return ownState(label+(reason&&OWN_SEND_REASON[reason]!==undefined&&OWN_SEND_REASON[reason]?' · '+OWN_SEND_REASON[reason]:''),kind);}
function ownHourLabel(hour){const h=Number(hour)||0;return `${h%12||12}:00 ${h<12?'AM':'PM'}`;}
function ownDayLabel(day){try{return new Date(day+'T00:00:00Z').toLocaleDateString(undefined,{weekday:'short',month:'short',day:'numeric',timeZone:'UTC'});}catch{return day;}}
function ownSecretList(secrets){return Object.entries(secrets||{}).map(([name,state])=>`<li><code>${esc(name)}</code>${ownState(state==='configured'?'Configured':'Missing',state==='configured'?'good':'warn')}</li>`).join('');}
async function renderOwnerDaily(current,params){
 const day=params?.get('day')||'';
 const [d,shown]=await Promise.all([api('/api/owner/daily'),day?api('/api/owner/daily/report?day='+encodeURIComponent(day)).catch(error=>({error:error.message})):api('/api/owner/daily/preview').catch(error=>({error:error.message}))]);if(!current())return;
 const s=d.settings||{},dl=d.delivery||{};
 const hours=Array.from({length:24},(_,h)=>`<option value="${h}" ${h===s.hour?'selected':''}>${esc(ownHourLabel(h))}</option>`).join('');
 const history=(d.reports||[]).map(r=>`<tr><th scope="row"><button type="button" class="btn link" data-route="owner/daily?day=${esc(r.day)}">${esc(ownDayLabel(r.day))}</button><span>${esc(r.writtenBy||'')}</span></th><td>${ownSendState(r.sms,r.smsReason)}</td><td>${ownSendState(r.email,'')}</td><td>${esc(ownTime(r.at))}</td></tr>`).join('');
 const report=shown&&!shown.error?shown:null;
 const title=day?`Report for ${ownDayLabel(day)}`:'Yesterday, built just now';
 $('#page').innerHTML=pageHeader('Daily report','Every morning Admin Popat sends you yesterday’s money, sales, team results, calls, problems and CRM changes. Call Popat’s line for a spoken report of today.','','OWNER TOOLS')+ownTabs('daily')+ownNotice(d.notice)
 +`<section class="card own-hero"><div class="own-hero-state"><span class="own-hero-light" aria-hidden="true"></span><div><div class="eyebrow">Morning report</div><h2>${s.enabled?`Every day at ${esc(ownHourLabel(s.hour))} India time`:'Turned off'}</h2><p>${s.enabled?'Covers the business day before. Kept here, texted to you and emailed when those are set up.':'No daily report is built or sent.'}</p></div></div><div class="own-hero-actions"><label class="own-switch-row"><span class="switch"><input type="checkbox" data-own-daily="enabled" ${s.enabled?'checked':''} aria-label="Daily report"><span></span></span><span><strong>Daily report</strong><small>${s.enabled?'On':'Off'}</small></span></label><label class="own-hour">Send at<select data-own-daily="hour" aria-label="Send time, India time">${hours}</select></label><button type="button" class="btn" data-own-daily="send">${icon('mail')}Send yesterday’s report now</button></div></section>`
 +`<div class="own-grid"><section class="card own-card own-preview"><div class="own-card-head"><h2>${esc(title)}</h2></div>${report?`<p class="own-help">${esc(report.notice||('Written by '+(report.report?.writtenBy||'Admin Popat')))}</p><figure class="own-sms"><figcaption>Text to your phone · ${esc(String((report.sms||'').length))} characters</figcaption><pre>${esc(report.sms||'')}</pre></figure><figure class="own-sms"><figcaption>Full report</figcaption><pre>${esc(report.text||'')}</pre></figure>`:ownNotice(shown?.error||'The report is unavailable.')}</section>`
 +`<section class="card own-card"><h2>How it reaches you</h2><h3>Text (JustCall) ${ownState(dl.sms?.ready?'Ready':'Not set up',dl.sms?.ready?'good':'warn')}</h3><ul class="own-list">${ownSecretList(dl.sms?.secrets)}</ul><h3>Email (optional) ${ownState(dl.email?.ready?'Ready':'Not set up',dl.email?.ready?'good':'')}</h3><ul class="own-list">${ownSecretList(dl.email?.secrets)}</ul><h3>Phone report ${ownState(dl.voice?.ready?'Ready':'Not set up',dl.voice?.ready?'good':'warn')}</h3><ul class="own-list">${ownSecretList(dl.voice?.secrets)}</ul><p class="own-help">Phone reports need JustCall’s AI Voice Agent on Popat’s line, with a “before call” custom action that calls <code>${esc(location.origin+(dl.voice?.path||'/voice/owner-briefing'))}?phone={CallerNumber}</code> with the header <code>Authorization: Bearer</code> and the OWNER_VOICE_TOKEN value. Only your number gets a report${dl.voice?.pinRequired?', and only after your PIN':''}. Values are never shown here.</p></section></div>`
 +`<section class="card own-card"><h2>Past reports</h2>${history?`<div class="own-table"><table><thead><tr><th>Day</th><th>Text</th><th>Email</th><th>Built</th></tr></thead><tbody>${history}</tbody></table></div>`:empty('No reports yet','The first report is built at the time you chose.','activity')}</section>`;
 const save=async change=>{try{const result=await api('/api/owner/daily/settings',{method:'POST',body:{expectedRevision:Number(s.revision)||0,...change}});toast(result.settings.enabled?`Daily report on, at ${ownHourLabel(result.settings.hour)} India time.`:'Daily report turned off.');}catch(e){toast(e.message,true);}finally{if(current())renderOwnerDaily(current,params);}};
 $('[data-own-daily="enabled"]')?.addEventListener('change',event=>save({enabled:event.target.checked}));
 $('[data-own-daily="hour"]')?.addEventListener('change',event=>save({hour:Number(event.target.value)}));
 $('[data-own-daily="send"]')?.addEventListener('click',async event=>{const button=event.currentTarget;if(button.disabled)return;button.disabled=true;try{const r=await api('/api/owner/daily/send-now',{method:'POST',body:{}});toast(r.sms==='sent'?'Report sent to your phone.':r.email==='sent'?'Report emailed to you.':'Report saved here. Text and email are not set up yet.');}catch(e){toast(e.message,true);}finally{if(current())renderOwnerDaily(current,params);}});
}

/* ---------- routing hooks (wrap the shell's router without editing it) ---------- */
const ownBaseNormalizeRoute=normalizeRoute,ownBaseBuildNav=buildNav,ownBaseNavigate=navigate,ownBaseRenderRoute=renderRoute;
normalizeRoute=function(route){const {path,query}=splitRoute(route);if(path==='owner')return 'owner/alerts'+(query?'?'+query:'');if(/^owner\/(daily|alerts|health|shifts)$/.test(path))return path+(query?'?'+query:'');if(path==='admin/owner-alerts')return 'owner/alerts';if(path==='admin/owner-report')return 'owner/daily'+(query?'?'+query:'');if(path==='admin/health')return 'owner/health';if(path==='admin/shift-reports')return 'owner/shifts'+(query?'?'+query:'');return ownBaseNormalizeRoute(route);};
buildNav=function(){
 const result=ownBaseBuildNav.apply(this,arguments),nav=$('#primary-nav');
 if(nav&&S.user){
  let inner=String(nav.innerHTML||'');const item=(route,label,ico)=>`<button type="button" class="nav-item" data-route="${route}">${icon(ico)}${label}</button>`;
  let html='';if(ownerCanViewShifts()&&!inner.includes('data-route="owner/shifts"'))html+=item('owner/shifts','Shift reports','activity');
  if(ownerCanManage()&&!inner.includes('data-route="owner/alerts"'))html+=item('owner/daily','Daily report','activity')+item('owner/alerts','Owner alerts','mail')+item('owner/health','System health','shield');
  if(html){const at=inner.indexOf('data-route="settings"'),start=at<0?-1:inner.lastIndexOf('<button',at);nav.innerHTML=start<0?inner+html:inner.slice(0,start)+html+inner.slice(start);}
 }
 renderOwnerAwayToggle();return result;
};
navigate=function(route,options){
 const result=ownBaseNavigate.call(this,route,options),{path}=splitRoute(S.route);
 if(path.startsWith('owner/')){const key=path.split('/')[1],crumb=$('#breadcrumb-current');if(crumb)crumb.textContent=OWN_VIEWS.find(([view])=>view===key)?.[1]||'Owner alerts';}
 return result;
};
renderRoute=async function(options={}){
 const {path,query}=splitRoute(S.route),[type,key]=path.split('/');
 if(type!=='owner'){pauseOwnerView();return ownBaseRenderRoute.call(this,options);}
 const request=++S.request;
 if(typeof pauseChatWorkspaceView==='function')pauseChatWorkspaceView();if(typeof pauseCrmView==='function')pauseCrmView();if(typeof pauseCollaborationView==='function')pauseCollaborationView();if(typeof clearTeamPresenceView==='function')clearTeamPresenceView();if(typeof pauseReviewsWorkspaceView==='function')pauseReviewsWorkspaceView();if(typeof pauseLogisticsView==='function')pauseLogisticsView();if(typeof pauseInventoryView==='function')pauseInventoryView();
 if(!options?.silent)$('#page').innerHTML='<div class="loading"><span class="spinner"></span>Loading workspace…</div>';
 try{await renderOwnerWorkspace({view:key,params:new URLSearchParams(query),requestId:request});}
 catch(error){if(request===S.request&&S.user)$('#page').innerHTML=pageHeader('Workspace unavailable','This owner view did not load.')+errorPanel(companyText(error.message));}
};
