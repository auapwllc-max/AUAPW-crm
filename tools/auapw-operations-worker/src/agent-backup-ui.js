/* AI backup: each agent's JustCall number and Gmail are linked to an AI that answers customers while the agent
   is away. Admins switch it on, choose each agent's cover and see the setup steps. Managers see every agent and
   can test what the AI would say (nothing is sent). Agents see the customers the AI talked to for them, to follow
   up. Data: GET /api/agent-backup; POST /api/agent-backup/{settings,agent,followed-up,preview}. */
const ABK={epoch:0,data:null,preview:null,busy:false,showAll:false};
function pauseAgentBackupView(){ABK.epoch++;}
function abkCanRead(){return S.meta?.agentBackup?.canRead===true;}
const ABK_CHANNEL=Object.freeze({sms:'Text',missed_call:'Missed call',email:'Email',voice:'Phone (AI voice)'});
const ABK_OUTCOME=Object.freeze({replied:['AI answered','good'],handed_off:['Waiting for agent','warn'],skipped:['Not answered','muted'],refused:['Customer opted out','muted']});
const ABK_COVER=Object.freeze([['off','Off'],['away','When away'],['always','Always']]);
function abkWhen(at){if(!at)return '';const d=new Date(at);return Number.isNaN(d.getTime())?'':d.toLocaleString('en-US',{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'});}
function abkTick(ok,label,hint){return `<li class="${ok?'ok':'todo'}"><span aria-hidden="true">${ok?'✓':'○'}</span><span><b>${esc(label)}</b>${hint?`<small>${esc(hint)}</small>`:''}</span></li>`;}
function abkSwitch(key,label,on,disabled){return `<label class="abk-switch"><input type="checkbox" data-abk-setting="${esc(key)}" ${on?'checked':''} ${disabled?'disabled':''}><span>${esc(label)}</span></label>`;}
function abkSettingsCard(d){
 const s=d.settings||{};if(!d.canManage)return `<section class="card abk-card"><h2>Company switch</h2><p class="abk-big ${s.enabled?'good':'muted'}">${s.enabled?'On':'Off'}</p><p class="abk-muted">Only administrators can change it.</p></section>`;
 return `<section class="card abk-card"><h2>Company switch</h2><p class="abk-muted">Nothing is answered until this is on and an agent's cover is set below.</p>
 <div class="abk-switches">${abkSwitch('enabled','AI backup is on',s.enabled)}${abkSwitch('textsEnabled','Answer texts',s.textsEnabled)}${abkSwitch('missedCallsEnabled','Text back after a missed call',s.missedCallsEnabled)}${abkSwitch('emailEnabled','Answer emails',s.emailEnabled)}</div>
 <div class="abk-limits"><label>AI replies per customer per day<input type="number" min="1" max="20" data-abk-limit="maxRepliesPerConversation" value="${esc(s.maxRepliesPerConversation)}"></label><label>AI replies per day for the company<input type="number" min="1" max="1000" data-abk-limit="maxRepliesPerDay" value="${esc(s.maxRepliesPerDay)}"></label></div>
 ${s.storageReady?'':'<p class="abk-warn">Storage is not set up. Apply agent-backup-schema.sql to the operations database first.</p>'}
 <button type="button" class="btn primary" data-abk-save-settings="1">Save</button>${s.updatedAt?`<p class="abk-muted">Last changed by ${esc(s.updatedBy)} on ${esc(abkWhen(s.updatedAt))}.</p>`:''}</section>`;
}
function abkSetupCard(d){
 const x=d.setup;if(!x)return '';
 return `<section class="card abk-card"><h2>Setup</h2><ul class="abk-checks">
 ${abkTick(x.ai,'Workers AI connected','Writes the replies.')}
 ${abkTick(x.justcall,'JustCall API key and secret added','Needed for texts and missed calls.')}
 ${abkTick(false,'JustCall webhook added','In JustCall: Settings, APIs and Webhooks. Add the address below for SMS received, Missed call and Voicemail.')}
 ${abkTick(x.gmail,'Google sign-in keys added','Needed for email. Each agent connects their own Gmail on the Calls & email page.')}
 ${abkTick(x.voiceToken,'Phone answering token added (optional)','Only for JustCall\'s paid AI Voice Agent, which answers calls.')}
 </ul><label class="abk-copy">Webhook address<input readonly value="${esc(x.webhookUrl)}"></label></section>`;
}
function abkAgentRow(a,d){
 const status=a.cover==='off'?['Off','muted']:a.coveredNow?['AI covering now','good']:['Agent available','muted'];
 const cover=d.canManage?`<select data-abk-cover="${esc(a.id)}" aria-label="AI cover for ${esc(a.name)}">${ABK_COVER.map(([k,l])=>`<option value="${k}" ${a.cover===k?'selected':''}>${l}</option>`).join('')}</select>`:esc((ABK_COVER.find(c=>c[0]===a.cover)||[,'Off'])[1]);
 const line=d.canManage?`<input data-abk-line="${esc(a.id)}" value="${a.lineSource==='backup'?esc(a.line):''}" placeholder="${esc(a.line||'+1 555 555 0100')}" aria-label="JustCall number for ${esc(a.name)}">`:esc(a.line||'Not set');
 const voice=d.canManage&&d.setup?.voiceToken&&a.voiceKey&&a.cover!=='off'?`<details class="abk-voice"><summary>Phone answering link</summary><input readonly value="${esc(d.setup.voiceUrl+'?agent='+a.voiceKey+'&phone={{CallerNumber}}')}"></details>`:'';
 return `<tr><th scope="row">${esc(a.name)}<small>${esc(a.role)}</small></th><td>${line}${!a.line?'<small class="abk-warn">No number linked</small>':''}</td><td>${a.gmail?esc(a.gmail):'<small class="abk-muted">Gmail not connected</small>'}${a.gmailProblem?`<small class="abk-warn">${esc(a.gmailProblem)}</small>`:''}</td><td>${a.away?'Away':'Available'}</td><td>${cover}${voice}</td><td><span class="abk-pill ${status[1]}">${status[0]}</span>${d.canManage?` <button type="button" class="btn small" data-abk-save-agent="${esc(a.id)}">Save</button>`:''}</td></tr>`;
}
function abkAgentsCard(d){
 const agents=d.agents||[];if(!agents.length)return '<section class="card abk-card"><h2>Agents</h2><p class="abk-muted">No team members found.</p></section>';
 return `<section class="card abk-card abk-wide"><h2>${d.canSeeTeam?'Agents':'Your AI backup'}</h2><p class="abk-muted">"When away" means the AI answers when the agent is not marked available for work or has not been signed in for a few minutes. A missed call is texted back whenever cover is on.</p>
 <div class="abk-table"><table><thead><tr><th>Agent</th><th>JustCall number</th><th>Gmail</th><th>Right now</th><th>AI cover</th><th>Status</th></tr></thead><tbody>${agents.map(a=>abkAgentRow(a,d)).join('')}</tbody></table></div></section>`;
}
function abkPreviewCard(d){
 if(!d.canSeeTeam)return '';
 const p=ABK.preview;
 return `<section class="card abk-card"><h2>Try it</h2><p class="abk-muted">See what the AI would answer. Nothing is sent to anyone.</p>
 <label>Agent<select data-abk-preview-agent>${(d.agents||[]).map(a=>`<option value="${esc(a.id)}">${esc(a.name)}</option>`).join('')}</select></label>
 <label>As<select data-abk-preview-channel><option value="sms">Text message</option><option value="email">Email</option></select></label>
 <label>Customer writes<textarea data-abk-preview-message rows="3" maxlength="2000" placeholder="Do you have a transmission for a 2014 Honda Accord?"></textarea></label>
 <button type="button" class="btn" data-abk-preview="1" ${ABK.busy?'disabled':''}>${ABK.busy?'Writing…':'Show the AI reply'}</button>
 ${p?`<div class="abk-reply"><p class="abk-muted">${p.handoff?'This would be handed to the agent.':'AI answer'}${p.problem?` (safe reply used: ${esc(p.problem)})`:''}. Not sent.</p><pre>${esc(p.reply||'(no reply: the customer asked to stop)')}</pre></div>`:''}</section>`;
}
function abkEventsCard(d){
 const all=d.events||[],list=ABK.showAll?all:all.filter(e=>e.needsFollowUp&&!e.followedUpAt);
 const rows=list.map(e=>{const [label,tone]=ABK_OUTCOME[e.outcome]||[e.outcome,'muted'];return `<li class="abk-event"><div class="abk-event-head"><span class="abk-pill ${tone}">${esc(label)}</span><b>${esc(ABK_CHANNEL[e.channel]||e.channel)}</b><span>${esc(e.contact||'Customer')}</span>${d.canSeeTeam?`<span class="abk-muted">for ${esc(e.agentName||'agent')}</span>`:''}<span class="abk-muted">${esc(abkWhen(e.at))}</span></div><p class="abk-muted">${esc(e.reason)}</p>${e.reply?`<details><summary>What the AI said</summary><pre>${esc(e.reply)}</pre></details>`:''}${e.needsFollowUp&&!e.followedUpAt?`<button type="button" class="btn small" data-abk-done="${esc(e.id)}">I followed up</button>`:e.followedUpAt?`<small class="abk-muted">Followed up ${esc(abkWhen(e.followedUpAt))}</small>`:''}</li>`;}).join('');
 return `<section class="card abk-card abk-wide"><div class="abk-head"><h2>${ABK.showAll?'Everything the AI handled':'Customers to follow up'}</h2><button type="button" class="btn small" data-abk-toggle-all="1">${ABK.showAll?'Show only follow-ups':'Show everything'}</button></div>${rows?`<ul class="abk-events">${rows}</ul>`:`<p class="abk-muted">${ABK.showAll?'Nothing yet.':'No customers waiting for a follow-up.'}</p>`}</section>`;
}
function abkPaint(){
 const d=ABK.data,body=$('#abk-body');if(!d||!body)return;
 const t=d.today||{};
 body.innerHTML=`<div class="abk-stats"><div><b>${esc(t.replied??0)}</b><span>AI answered today</span></div><div><b>${esc(t.handedOff??0)}</b><span>Handed to an agent today</span></div><div class="${t.toFollowUp?'warn':''}"><b>${esc(t.toFollowUp??0)}</b><span>Waiting for a follow-up</span></div></div>
 <div class="abk-grid">${abkSettingsCard(d)}${abkSetupCard(d)}${abkPreviewCard(d)}</div>${abkAgentsCard(d)}${abkEventsCard(d)}
 <p class="abk-muted abk-note">The AI says it is an AI assistant, never asks for or takes card, bank or ID details, never gives prices or delivery dates, and hands the customer to the agent after a few replies or when they ask for a person. Customers who text STOP are not texted again.</p>`;
}
async function renderAgentBackup({requestId}){
 pauseAgentBackupView();const epoch=ABK.epoch,current=()=>epoch===ABK.epoch&&requestId===S.request;
 if(!abkCanRead()){$('#page').innerHTML=pageHeader('AI backup','AI backup is for staff accounts.','','CALLS, TEXTS & EMAIL');return;}
 $('#page').innerHTML=pageHeader('AI backup','When an agent is away, an AI answers the customers who text, call or email them, and lists every conversation for the agent to follow up.',`<button type="button" class="btn" data-abk-refresh="1">${icon('refresh')}Refresh</button>`,'CALLS, TEXTS & EMAIL')+'<div id="abk-body"><div class="loading"><span class="spinner"></span>Loading AI backup…</div></div>';
 const data=await api('/api/agent-backup');if(!current())return;ABK.data=data;abkPaint();
}
async function abkPost(path,payload,done){
 try{const result=await api(path,{method:'POST',body:payload});if(done)toast(done);return result;}catch(error){toast(companyText(error?.message||'That did not work. Try again.'),true);return null;}
}
function abkBind(){
 if(ABK.bound||typeof document==='undefined')return;ABK.bound=true;
 document.addEventListener('click',async event=>{
  const t=event.target;if(!t?.closest||splitRoute(S.route||'').path!=='ai-backup')return;
  if(t.closest('[data-abk-refresh]')){void renderRoute();return;}
  if(t.closest('[data-abk-toggle-all]')){ABK.showAll=!ABK.showAll;abkPaint();return;}
  if(t.closest('[data-abk-save-settings]')){const payload={};$$('[data-abk-setting]').forEach(el=>{payload[el.dataset.abkSetting]=el.checked;});$$('[data-abk-limit]').forEach(el=>{const n=Number(el.value);if(Number.isInteger(n))payload[el.dataset.abkLimit]=n;});if(await abkPost('/api/agent-backup/settings',payload,'AI backup settings saved.'))void renderRoute();return;}
  const save=t.closest('[data-abk-save-agent]');if(save){const id=save.dataset.abkSaveAgent,cover=$(`[data-abk-cover="${CSS.escape(id)}"]`)?.value,line=$(`[data-abk-line="${CSS.escape(id)}"]`)?.value||'';if(await abkPost('/api/agent-backup/agent',{userId:id,cover,line},'Saved.'))void renderRoute();return;}
  const done=t.closest('[data-abk-done]');if(done){if(await abkPost('/api/agent-backup/followed-up',{eventId:done.dataset.abkDone},'Marked as followed up.'))void renderRoute();return;}
  if(t.closest('[data-abk-preview]')&&!ABK.busy){const message=$('[data-abk-preview-message]')?.value||'';if(!message.trim()){toast('Write a sample customer message first.',true);return;}ABK.busy=true;abkPaint();const result=await abkPost('/api/agent-backup/preview',{userId:$('[data-abk-preview-agent]')?.value||'',channel:$('[data-abk-preview-channel]')?.value||'sms',message});ABK.busy=false;if(result)ABK.preview=result;abkPaint();}
 });
}
function abkInsertNav(){
 const nav=$('#primary-nav');if(!nav||!S.user||!abkCanRead())return;const inner=String(nav.innerHTML||'');if(inner.includes('data-route="ai-backup"'))return;
 const html=`<button type="button" class="nav-item" data-route="ai-backup">${icon('users')}AI backup</button>`;
 const anchor=['data-route="comms"','data-route="teams"','data-route="overview"'].map(a=>inner.indexOf(a)).find(i=>i>=0);
 const end=anchor===undefined?-1:inner.indexOf('</button>',anchor);
 nav.innerHTML=end<0?inner+html:inner.slice(0,end+9)+html+inner.slice(end+9);
 abkMarkNav();
}
function abkMarkNav(){
 if(splitRoute(S.route||'').path!=='ai-backup')return;
 $$('#primary-nav .nav-item').forEach(el=>{const on=el.dataset.route==='ai-backup';el.classList.toggle('active',on);if(on)el.setAttribute('aria-current','page');else el.removeAttribute('aria-current');});
}
const abkBaseNormalizeRoute=normalizeRoute,abkBaseBuildNav=buildNav,abkBaseNavigate=navigate,abkBaseRenderRoute=renderRoute;
normalizeRoute=function(route){const {path,query}=splitRoute(route);if(path==='ai-backup'||path==='agent-backup')return 'ai-backup'+(query?'?'+query:'');return abkBaseNormalizeRoute(route);};
buildNav=function(){const result=abkBaseBuildNav.apply(this,arguments);if(S.user)abkInsertNav();return result;};
navigate=function(route,options){const result=abkBaseNavigate.call(this,route,options);if(splitRoute(S.route||'').path==='ai-backup'){const crumb=$('#breadcrumb-current');if(crumb)crumb.textContent='AI backup';abkMarkNav();}return result;};
renderRoute=async function(options={}){
 if(splitRoute(S.route||'').path!=='ai-backup'){pauseAgentBackupView();return abkBaseRenderRoute.call(this,options);}
 const request=++S.request;
 for(const pause of ['pauseOrderDeskView','pauseTeamChatView','pauseChatWorkspaceView','pauseCrmView','pauseCollaborationView','clearTeamPresenceView','pauseReviewsWorkspaceView','pauseLogisticsView','pauseInventoryView','pauseOwnerView','pauseFinanceView','pauseTeamDashboardsView'])if(typeof globalThis[pause]==='function')globalThis[pause]();
 abkBind();abkMarkNav();
 const crumb=$('#breadcrumb-current');if(crumb)crumb.textContent='AI backup';
 try{await renderAgentBackup({requestId:request});}
 catch(error){if(request===S.request&&S.user)$('#page').innerHTML=pageHeader('AI backup unavailable','The AI backup page did not load.')+errorPanel(companyText(error?.message||'Try again.'));}
};
