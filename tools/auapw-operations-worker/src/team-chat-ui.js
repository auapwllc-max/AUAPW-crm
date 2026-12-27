/* Team chat and the notifications bell.
   Popat's page has two tabs: "Ask Popat (AI)" and "Team chat", where AUAPW team members talk in
   team channels and direct messages. Internal only: nothing here contacts a customer.
   The bell in the top bar lists new team messages, assigned work, due follow-ups and colleague
   notes on your records. Polling pauses while the tab is hidden and stops at sign-out. */
const TEAM={owner:null,epoch:0,view:null,list:null,listError:'',bell:{items:[],unread:0,chatUnread:0,open:false,timer:null,loaded:false,lastChat:null,error:''},msgTimer:null,listTimer:null,drafts:new Map(),pending:null};
const TEAM_ICONS={
 bell:'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 16v-5a6 6 0 0 1 12 0v5l1.6 2.2H4.4z"/><path d="M10 20.5a2.1 2.1 0 0 0 4 0"/></svg>',
 chat:'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5h12a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2H9l-4 3v-3H4a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2z"/><path d="M20 9h0a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2h-1v3l-4-3h-3"/></svg>',
 robot:'<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="7" width="16" height="12" rx="3"/><path d="M12 3v4M9 12h.01M15 12h.01M9 16h6"/></svg>',
 hash:'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 9h15M4 15h15M10 3 8 21M16 3l-2 18"/></svg>',
};
const TEAM_KIND_LABELS={chat:'Team chat',task:'Department task',assignment:'Assigned to you',followup:'Follow-up',message:'Record note',alert:'Owner alert'};

function teamOwner(){return S.user?JSON.stringify([S.user.id||'',S.user.role||'',S.meta?.identityMode||'']):null;}
function teamClaim(){const owner=teamOwner();if(TEAM.owner!==owner){teamReset();TEAM.owner=owner;}return owner;}
function teamReset(){teamStopPage();clearInterval(TEAM.bell.timer);TEAM.bell={items:[],unread:0,chatUnread:0,open:false,timer:null,loaded:false,lastChat:null,error:''};TEAM.list=null;TEAM.listError='';TEAM.drafts=new Map();TEAM.pending=null;TEAM.view=null;}
function teamStopPage(){clearInterval(TEAM.msgTimer);clearInterval(TEAM.listTimer);TEAM.msgTimer=null;TEAM.listTimer=null;}
function pauseTeamChatView(){TEAM.epoch++;TEAM.view=null;teamStopPage();}
function teamCurrent(view){return !!view&&TEAM.view===view&&view.epoch===TEAM.epoch&&view.owner===teamOwner()&&view.owner===TEAM.owner&&view.requestId===S.request&&splitRoute(S.route||'').path==='team-chat';}
function teamTime(value){const d=new Date(value);if(!Number.isFinite(d.getTime()))return '';const today=new Date().toDateString()===d.toDateString();try{return new Intl.DateTimeFormat(undefined,today?{hour:'numeric',minute:'2-digit'}:{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'}).format(d);}catch{return d.toISOString().slice(0,16).replace('T',' ');}}
function teamBadge(count,cls='team-badge'){const n=Number(count)||0;return n?`<span class="${cls}" aria-label="${n} unread">${n>99?'99+':n}</span>`:'';}
function teamRequestId(){try{return crypto.randomUUID();}catch{return 'r-'+Date.now().toString(36)+'-'+Math.random().toString(36).slice(2,12);}}
function teamHidden(){return typeof document!=='undefined'&&document.visibilityState==='hidden';}

/* ---------- Popat page tabs ---------- */
/** The two ways to talk on Popat's page: the AI assistant, or your colleagues. */
function popatChannelTabs(active){
 const unread=TEAM.bell.chatUnread;
 return `<nav class="popat-tabs" aria-label="Who to talk to"><button type="button" class="popat-tab ${active==='ai'?'active':''}" data-route="assistant/chat" ${active==='ai'?'aria-current="page"':''}>${TEAM_ICONS.robot}<span>Ask ${esc(typeof popatName==='function'?popatName():'Popat')} (AI)</span></button><button type="button" class="popat-tab ${active==='team'?'active':''}" data-route="team-chat" ${active==='team'?'aria-current="page"':''}>${TEAM_ICONS.chat}<span>Team chat</span><span id="popat-tab-unread">${teamBadge(unread)}</span></button></nav>`;
}

/* ---------- Notifications bell ---------- */
function renderNotificationBell(){
 const host=typeof $==='function'?$('.topbar-right'):null;if(!host||typeof host.insertBefore!=='function'||typeof document?.createElement!=='function')return;
 let wrap=$('#notif-wrap');
 if(!S.user){if(wrap&&typeof wrap.remove==='function')wrap.remove();return;}
 if(!wrap){wrap=document.createElement('div');wrap.id='notif-wrap';wrap.className='notif-wrap';wrap.innerHTML=`<button type="button" class="icon-btn notif-bell" id="notif-bell" data-team-action="bell" aria-haspopup="dialog" aria-expanded="false" aria-controls="notif-panel" aria-label="Notifications" title="Notifications">${TEAM_ICONS.bell}<span class="notif-count" id="notif-count" hidden></span></button><div class="notif-panel" id="notif-panel" role="dialog" aria-label="Notifications" hidden></div>`;host.insertBefore(wrap,host.firstChild);}
 teamDrawBell();
}
function teamDrawBell(){
 const count=$('#notif-count'),bell=$('#notif-bell'),n=TEAM.bell.unread;
 if(count){count.textContent=n>99?'99+':String(n);count.hidden=!n;}
 if(bell){bell.setAttribute('aria-label',n?`Notifications, ${n} unread`:'Notifications');bell.setAttribute('aria-expanded',String(TEAM.bell.open));bell.classList?.toggle('has-unread',!!n);}
 const panel=$('#notif-panel');if(panel){panel.hidden=!TEAM.bell.open;if(TEAM.bell.open)panel.innerHTML=teamPanelHTML();}
 const tab=$('#popat-tab-unread');if(tab)tab.innerHTML=teamBadge(TEAM.bell.chatUnread);
 const nav=$('#team-nav-unread');if(nav)nav.innerHTML=teamBadge(TEAM.bell.chatUnread,'team-badge nav-badge');
}
function teamPanelHTML(){
 const items=TEAM.bell.items;
 const list=!TEAM.bell.loaded?'<div class="notif-empty"><span class="spinner"></span> Checking for updates…</div>'
  :TEAM.bell.error&&!items.length?`<div class="notif-empty">${esc(TEAM.bell.error)}</div>`
  :items.length?items.map(item=>`<button type="button" class="notif-item ${item.unread?'is-unread':''} notif-${esc(item.kind)}" data-route="${esc(item.route)}"><span class="notif-kind">${esc(TEAM_KIND_LABELS[item.kind]||'Update')}<time>${esc(teamTime(item.at))}</time></span><strong>${esc(item.title)}</strong>${item.detail?`<small>${esc(item.detail)}</small>`:''}</button>`).join('')
  :'<div class="notif-empty">You are all caught up. New team messages and work assigned to you will appear here.</div>';
 return `<div class="notif-head"><strong>Notifications</strong>${TEAM.bell.unread?`<button type="button" class="link-button" data-team-action="mark-seen">Mark all read</button>`:''}</div><div class="notif-list">${list}</div><div class="notif-foot"><button type="button" class="btn small" data-route="team-chat">${TEAM_ICONS.chat}Open team chat</button></div>`;
}
async function teamLoadBell(){
 const owner=teamOwner();if(!owner||owner!==TEAM.owner)return;
 try{
  const data=await api('/api/notifications',{quiet:true});if(owner!==teamOwner()||owner!==TEAM.owner)return;
  const items=Array.isArray(data?.items)?data.items.filter(item=>item&&typeof item.title==='string'&&typeof item.route==='string'):[];
  const before=TEAM.bell.lastChat,chat=Number(data?.chatUnread)||0;
  TEAM.bell.items=items;TEAM.bell.unread=Number(data?.unread)||0;TEAM.bell.chatUnread=chat;TEAM.bell.loaded=true;TEAM.bell.error='';TEAM.bell.lastChat=chat;
  // Popat says it out loud when a new team message arrives and "Read replies aloud" is on.
  if(before!==null&&chat>before&&splitRoute(S.route||'').path!=='team-chat'&&typeof voiceReadAloud==='function'&&voiceReadAloud()&&typeof voiceSpeak==='function'){const first=items.find(item=>item.kind==='chat');voiceSpeak(first?first.title+'.':'You have a new team message.');}
 }catch{TEAM.bell.loaded=true;TEAM.bell.error='Notifications could not be checked. They will refresh shortly.';}
 teamDrawBell();
}
function teamStartBell(){clearInterval(TEAM.bell.timer);void teamLoadBell();TEAM.bell.timer=setInterval(()=>{if(!S.user){clearInterval(TEAM.bell.timer);return;}if(!teamHidden())void teamLoadBell();},30000);}
async function teamOpenBell(open){
 TEAM.bell.open=open;teamDrawBell();
 if(!open)return;
 await teamLoadBell();
 if(!TEAM.bell.open||!TEAM.bell.unread)return;
 await teamMarkSeen();
}
async function teamMarkSeen(){
 try{await api('/api/notifications/seen',{method:'POST',body:{},quiet:true});}catch{return;}
 // Everything except unread team chat is now read; chat clears when you open it.
 for(const item of TEAM.bell.items)if(item.kind!=='chat')item.unread=false;
 TEAM.bell.unread=TEAM.bell.items.filter(item=>item.unread).length;teamDrawBell();
}

/* ---------- Team chat page ---------- */
function teamChannelInfo(view){
 const list=TEAM.list;if(!list)return null;
 const team=list.channels.find(c=>c.id===view.channel);if(team)return {kind:'team',label:team.label,description:team.description};
 const person=list.people.find(p=>p.channel===view.channel);if(person)return {kind:'dm',label:person.name,description:`${person.role?person.role[0].toUpperCase()+person.role.slice(1):'Team member'} · ${person.online?'Online now':'Offline'}`,person};
 return null;
}
function teamListHTML(view){
 if(TEAM.listError&&!TEAM.list)return `<div class="team-notice is-error" role="alert">${esc(TEAM.listError)}</div><button type="button" class="btn small" data-team-action="retry">Try again</button>`;
 if(!TEAM.list)return '<div class="loading"><span class="spinner"></span>Loading channels</div>';
 const {channels,people}=TEAM.list;
 return `<h3>Team channels</h3><div class="team-list">${channels.map(c=>`<button type="button" class="team-item ${c.id===view.channel?'active':''}" data-route="team-chat?channel=${esc(encodeURIComponent(c.id))}" ${c.id===view.channel?'aria-current="page"':''} title="${esc(c.description)}">${TEAM_ICONS.hash}<span>${esc(c.label)}</span>${teamBadge(c.unread)}</button>`).join('')}</div>
<h3>Direct messages</h3>${people.length>8?'<input type="search" class="team-filter" id="team-filter" placeholder="Find a colleague" aria-label="Find a colleague">':''}<div class="team-list" id="team-people">${people.map(p=>`<button type="button" class="team-item team-person ${p.channel===view.channel?'active':''}" data-name="${esc(p.name.toLowerCase())}" data-route="team-chat?channel=${esc(encodeURIComponent(p.channel))}" ${p.channel===view.channel?'aria-current="page"':''}><span class="team-dot ${p.online?'is-online':''}" aria-label="${p.online?'Online':'Offline'}"></span><span>${esc(p.name)}<small>${esc(p.role)}</small></span>${teamBadge(p.unread)}</button>`).join('')||'<p class="team-empty">No other active team members yet.</p>'}</div>`;
}
function teamMessagesHTML(view){
 if(view.error)return `<div class="team-notice is-error" role="alert">${esc(view.error)}</div><button type="button" class="btn small" data-team-action="retry">Try again</button>`;
 if(view.loading)return '<div class="loading"><span class="spinner"></span>Loading messages</div>';
 if(!view.messages.length){const info=teamChannelInfo(view);return `<div class="team-start">${TEAM_ICONS.chat}<strong>${info?.kind==='dm'?'Start a conversation with '+esc(info.label):'No messages in '+esc(info?.label||'this channel')+' yet'}</strong><p>Say hello, share an update or ask a question. Only ${info?.kind==='dm'?'the two of you':'members of this channel'} can read it.</p></div>`;}
 let lastDay='';
 return view.messages.map(m=>{const day=new Date(m.createdAt).toDateString(),divider=day!==lastDay?`<div class="team-day"><span>${esc(new Date(m.createdAt).toDateString()===new Date().toDateString()?'Today':new Intl.DateTimeFormat(undefined,{weekday:'short',month:'short',day:'numeric'}).format(new Date(m.createdAt)))}</span></div>`:'';lastDay=day;
  return divider+`<article class="team-msg ${m.mine?'is-mine':''}"><div class="team-msg-meta"><strong>${esc(m.mine?'You':m.senderName)}</strong>${m.senderRole&&!m.mine?`<span>${esc(m.senderRole)}</span>`:''}<time datetime="${esc(m.createdAt)}">${esc(teamTime(m.createdAt))}</time></div><p>${esc(m.body)}</p></article>`;}).join('');
}
function teamPageHTML(view){
 const info=teamChannelInfo(view),draft=TEAM.drafts.get(view.channel)||'';
 const storage=TEAM.list&&TEAM.list.storageReady===false?'<div class="team-notice is-error" role="alert">Team chat storage is not set up yet. An administrator needs to apply team-chat-schema.sql to the operations database.</div>':'';
 return pageHeader('Team chat','Talk with your AUAPW colleagues in team channels or one-to-one. Internal only: customers never see these messages.','','AUAPW WORKSPACE')+popatChannelTabs('team')+storage+
 `<div class="team-layout"><aside class="team-side" id="team-side" aria-label="Channels and colleagues">${teamListHTML(view)}</aside><section class="team-main" aria-label="Team conversation"><div class="team-heading" id="team-heading">${teamHeadingHTML(info)}</div><div class="team-messages" id="team-messages" role="log" aria-label="Team messages" aria-live="polite" aria-relevant="additions">${teamMessagesHTML(view)}</div>
<form class="team-composer" id="team-chat-form"><label class="sr-only" for="team-chat-input">Message</label><textarea id="team-chat-input" maxlength="2000" rows="3" placeholder="Message ${esc(info?.label||'your team')}… (Enter to send, Shift+Enter for a new line)">${esc(draft)}</textarea><div class="team-composer-foot"><span class="chat-composer-tools">${typeof voiceComposerHTML==='function'?voiceComposerHTML():''}<span id="team-chat-count">${draft.length} / 2,000</span></span><button type="submit" class="btn primary" id="team-chat-send">${icon('arrow')}Send</button></div></form>
<p class="team-note">Internal only. Messages are saved and visible to the people in this channel. Never type card numbers or passwords here.</p></section></div>`;
}
function teamHeadingHTML(info){return info?`<div><strong>${info.kind==='team'?'# ':''}${esc(info.label)}</strong><span>${esc(info.description||'')}</span></div><span class="badge">Internal only</span>`:'<div><strong>Team chat</strong><span>Choose a channel or a colleague</span></div>';}
function teamDraw(view){if(!teamCurrent(view))return;$('#page').innerHTML=teamPageHTML(view);teamScroll(true);const input=$('#team-chat-input');if(input&&view.focus)input.focus();}
function teamDrawParts(view,{list=false,messages=false}={}){
 if(!teamCurrent(view))return;
 if(list){const side=$('#team-side'),filter=$('#team-filter')?.value||'';if(side){side.innerHTML=teamListHTML(view);const box=$('#team-filter');if(box&&filter){box.value=filter;teamFilter(filter);}}const head=$('#team-heading');if(head)head.innerHTML=teamHeadingHTML(teamChannelInfo(view));}
 if(messages){const log=$('#team-messages');if(log){const near=log.scrollHeight-log.scrollTop-log.clientHeight<120;log.innerHTML=teamMessagesHTML(view);teamScroll(near);}}
}
function teamScroll(force){const log=$('#team-messages');if(log&&force)log.scrollTop=log.scrollHeight;}
function teamFilter(value){const text=String(value||'').trim().toLowerCase();for(const item of $$('#team-people .team-person'))item.hidden=!!text&&!String(item.dataset.name||'').includes(text);}
async function teamLoadList(view){
 try{const data=await api('/api/team-chat',{quiet:true});if(view&&!teamCurrent(view))return;
  TEAM.list={storageReady:data?.storageReady!==false,channels:Array.isArray(data?.channels)?data.channels:[],people:Array.isArray(data?.people)?data.people:[]};TEAM.listError='';
  TEAM.bell.chatUnread=Number(data?.totalUnread)||0;teamDrawBell();
 }catch(error){TEAM.listError=error?.message?companyText(error.message):'Team chat could not be loaded.';}
}
async function teamLoadMessages(view,{after=false}={}){
 const last=view.messages[view.messages.length-1]?.createdAt;
 const params=new URLSearchParams({channel:view.channel});if(after&&last)params.set('after',last);
 const data=await api('/api/team-chat/messages?'+params,{quiet:true});if(!teamCurrent(view))return [];
 const incoming=(Array.isArray(data?.messages)?data.messages:[]).filter(m=>m&&typeof m.id==='string'&&typeof m.body==='string');
 if(!after){view.messages=incoming;return incoming;}
 const known=new Set(view.messages.map(m=>m.id)),fresh=incoming.filter(m=>!known.has(m.id));view.messages.push(...fresh);if(view.messages.length>300)view.messages=view.messages.slice(-300);return fresh;
}
async function teamMarkRead(view){if(!teamCurrent(view)||teamHidden())return;try{await api('/api/team-chat/read',{method:'POST',body:{channel:view.channel},quiet:true});}catch{return;}const item=TEAM.list?.channels.find(c=>c.id===view.channel)||TEAM.list?.people.find(p=>p.channel===view.channel);if(item&&item.unread){item.unread=0;teamDrawParts(view,{list:true});}void teamLoadBell();}
async function teamPoll(view){
 if(!teamCurrent(view)||teamHidden()||view.loading||view.error)return;
 try{const fresh=await teamLoadMessages(view,{after:true});if(!fresh.length||!teamCurrent(view))return;teamDrawParts(view,{messages:true});
  const theirs=fresh.filter(m=>!m.mine);if(theirs.length){void teamMarkRead(view);if(typeof voiceReadAloud==='function'&&voiceReadAloud()&&typeof voiceSpeak==='function'){const m=theirs[theirs.length-1];voiceSpeak(`${m.senderName} says: ${m.body}`);}}
 }catch{}
}
async function renderTeamChat({params,requestId}){
 const owner=teamClaim();teamStopPage();
 const channel=String(params.get('channel')||'general').slice(0,420);
 const view={owner,epoch:++TEAM.epoch,requestId,channel,messages:[],loading:true,error:'',focus:false};TEAM.view=view;
 teamDraw(view);
 if(!TEAM.list)await teamLoadList(view);else void teamLoadList(view).then(()=>teamDrawParts(view,{list:true}));
 if(!teamCurrent(view))return;
 teamDrawParts(view,{list:true});
 try{await teamLoadMessages(view);view.loading=false;}catch(error){if(!teamCurrent(view))return;view.loading=false;view.error=error?.message?companyText(error.message):'Messages could not be loaded.';}
 if(!teamCurrent(view))return;
 teamDraw(view);
 if(!view.error)void teamMarkRead(view);
 TEAM.msgTimer=setInterval(()=>void teamPoll(view),4000);
 TEAM.listTimer=setInterval(()=>{if(teamCurrent(view)&&!teamHidden())void teamLoadList(view).then(()=>teamDrawParts(view,{list:true}));else if(!teamCurrent(view))teamStopPage();},20000);
}
async function teamSend(view){
 if(!teamCurrent(view))return;
 const input=$('#team-chat-input'),button=$('#team-chat-send'),body=String(input?.value||'').trim();
 if(!body){toast('Write a message first.',true);return;}
 if(TEAM.pending?.busy)return;
 // Retrying the same text reuses its request id, so a lost reply never posts the message twice.
 const pending=TEAM.pending&&TEAM.pending.channel===view.channel&&TEAM.pending.body===body?TEAM.pending:{channel:view.channel,body,requestId:teamRequestId()};
 pending.busy=true;TEAM.pending=pending;if(button)button.disabled=true;
 try{
  const result=await api('/api/team-chat/messages',{method:'POST',body:{channel:pending.channel,body:pending.body,requestId:pending.requestId}});
  TEAM.pending=null;TEAM.drafts.delete(view.channel);
  if(!teamCurrent(view))return;
  if(result?.message&&!view.messages.some(m=>m.id===result.message.id))view.messages.push(result.message);
  const box=$('#team-chat-input');if(box){box.value='';box.focus?.();}const count=$('#team-chat-count');if(count)count.textContent='0 / 2,000';
  teamDrawParts(view,{messages:true});teamScroll(true);
 }catch(error){pending.busy=false;toast(error?.message?companyText(error.message):'The message was not sent. Try again.',true);}
 finally{if(button)button.disabled=false;}
}

/* ---------- events ---------- */
function teamHandleClick(event){
 const target=event?.target;if(!target?.closest)return;
 const wrap=$('#notif-wrap');
 if(TEAM.bell.open&&wrap&&!wrap.contains(target)){void teamOpenBell(false);}
 const action=target.closest('[data-team-action]');
 if(action){const kind=action.dataset.teamAction;event.preventDefault?.();
  if(kind==='bell')void teamOpenBell(!TEAM.bell.open);
  else if(kind==='mark-seen')void teamMarkSeen();
  else if(kind==='retry'){TEAM.list=null;TEAM.listError='';if(splitRoute(S.route||'').path==='team-chat')renderRoute({silent:true});}
  return;}
 // A notification opens its page and closes the panel.
 if(TEAM.bell.open&&target.closest('#notif-panel [data-route]')){TEAM.bell.open=false;teamDrawBell();}
}
function teamHandleKey(event){
 if(event.key==='Escape'&&TEAM.bell.open){TEAM.bell.open=false;teamDrawBell();$('#notif-bell')?.focus?.();return;}
 if(event.target?.id==='team-chat-input'&&event.key==='Enter'&&!event.shiftKey&&!event.isComposing){event.preventDefault();const view=TEAM.view;if(view)void teamSend(view);}
}
if(typeof document!=='undefined'&&typeof document.addEventListener==='function'){
 document.addEventListener('click',teamHandleClick);
 document.addEventListener('keydown',teamHandleKey);
 document.addEventListener('submit',event=>{if(event?.target?.id==='team-chat-form'){event.preventDefault();const view=TEAM.view;if(view)void teamSend(view);}});
 document.addEventListener('input',event=>{const t=event?.target;if(t?.id==='team-chat-input'&&TEAM.view){TEAM.drafts.set(TEAM.view.channel,t.value);const count=$('#team-chat-count');if(count)count.textContent=`${t.value.length.toLocaleString('en-US')} / 2,000`;}else if(t?.id==='team-filter')teamFilter(t.value);});
 document.addEventListener('visibilitychange',()=>{if(!teamHidden()&&S.user){void teamLoadBell();if(TEAM.view)void teamPoll(TEAM.view);}});
}

/* ---------- routing hooks (wrap the shell's router without editing it) ---------- */
function teamInsertNav(){
 const nav=$('#primary-nav');if(!nav||!S.user)return;const inner=String(nav.innerHTML||'');if(inner.includes('data-route="team-chat"'))return;
 const html=`<button type="button" class="nav-item" data-route="team-chat">${icon('users')}Team chat<span id="team-nav-unread">${teamBadge(TEAM.bell.chatUnread,'team-badge nav-badge')}</span></button>`;
 const at=inner.indexOf('data-route="assistant/chat"'),end=at<0?-1:inner.indexOf('</button>',at);
 nav.innerHTML=end<0?inner+html:inner.slice(0,end+9)+html+inner.slice(end+9);
 if(splitRoute(S.route||'').path==='team-chat')$$('#primary-nav [data-route="team-chat"]').forEach(el=>{el.classList.add('active');el.setAttribute('aria-current','page');});
}
const teamBaseNormalizeRoute=normalizeRoute,teamBaseBuildNav=buildNav,teamBaseNavigate=navigate,teamBaseRenderRoute=renderRoute;
normalizeRoute=function(route){const {path,query}=splitRoute(route);if(path==='team-chat'||path==='admin/team-chat')return 'team-chat'+(query?'?'+query:'');return teamBaseNormalizeRoute(route);};
buildNav=function(){
 const result=teamBaseBuildNav.apply(this,arguments);
 if(S.user){const fresh=TEAM.owner!==teamOwner();teamClaim();teamInsertNav();renderNotificationBell();if(fresh||!TEAM.bell.timer)teamStartBell();}
 return result;
};
navigate=function(route,options){
 const result=teamBaseNavigate.call(this,route,options);
 if(splitRoute(S.route||'').path==='team-chat'){const crumb=$('#breadcrumb-current');if(crumb)crumb.textContent='Team chat';}
 return result;
};
renderRoute=async function(options={}){
 const {path,query}=splitRoute(S.route||'');
 if(TEAM.bell.open){TEAM.bell.open=false;teamDrawBell();}
 if(path!=='team-chat'){pauseTeamChatView();return teamBaseRenderRoute.call(this,options);}
 const request=++S.request;
 // The same pause hooks the shell's router runs for every workspace that is not shown.
 for(const pause of ['pauseChatWorkspaceView','pauseCrmView','pauseCollaborationView','clearTeamPresenceView','pauseReviewsWorkspaceView','pauseLogisticsView','pauseInventoryView','pauseOwnerView','pauseFinanceView'])if(typeof globalThis[pause]==='function')globalThis[pause]();
 $$('#primary-nav .nav-item').forEach(el=>{const on=el.dataset.route==='team-chat';el.classList.toggle('active',on);if(on)el.setAttribute('aria-current','page');else el.removeAttribute('aria-current');});
 const crumb=$('#breadcrumb-current');if(crumb)crumb.textContent='Team chat';
 try{await renderTeamChat({params:new URLSearchParams(query),requestId:request});}
 catch(error){if(request===S.request&&S.user)$('#page').innerHTML=pageHeader('Team chat unavailable','Team chat did not load.')+errorPanel(companyText(error?.message||'Try again.'));}
};
if(typeof showAuth==='function'){const teamBaseShowAuth=showAuth;showAuth=function(){teamReset();TEAM.owner=null;const wrap=typeof $==='function'?$('#notif-wrap'):null;if(wrap&&typeof wrap.remove==='function')wrap.remove();return teamBaseShowAuth.apply(this,arguments);};}
