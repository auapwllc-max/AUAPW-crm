/* Team dashboards: one page for the owner and team managers with a card per working team (Sales, Billing,
   Buying & Shipping, Support). Each card shows the team's queue (the same counts its portal shows), a few key
   numbers, its members, and "Open as this team", which opens the team's own portal as its agents see it.
   Read only. Data: GET /api/team-dashboards, plus GET /api/oversight/team for each agent's workload. */
const TDB={epoch:0,data:null,agents:null,open:new Set()};
const TDB_LOOK=Object.freeze({sales:{color:'#3fa37a',icon:'leads'},billing:{color:'#d39b2a',icon:'orders'},buying_shipping:{color:'#2f8fdc',icon:'orders'},support:{color:'#9b6ad6',icon:'users'}});
function pauseTeamDashboardsView(){TDB.epoch++;}
function tdbCanRead(){return S.meta?.teamDashboards?.canRead===true;}
function tdbMoney(value){if(value===null||value===undefined)return '—';const n=Number(value);if(!Number.isFinite(n))return '—';return '$'+n.toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2});}
function tdbNum(value){return value===null||value===undefined?'—':String(value);}
/** The key numbers each card shows, in plain words. [label, value, warn?] */
function tdbFacts(key,n){
 if(!n||!n.ready)return [];
 if(key==='sales')return [['Open leads',tdbNum(n.openLeads)],['Won this month',tdbNum(n.wonThisMonth)],['Lost this month',tdbNum(n.lostThisMonth)],['Win rate this month',n.winRate===null?'—':n.winRate+'%'],['Waiting for manager check',tdbNum(n.managerChecks),n.managerChecks>0]];
 if(key==='billing')return [['Draft invoices',tdbNum(n.draftInvoices)],['Unpaid invoices',tdbNum(n.unpaidInvoices)],['Unpaid balance',tdbMoney(n.unpaidBalance)],['Overdue invoices',tdbNum(n.overdueInvoices),n.overdueInvoices>0],['Payments today',n.paymentsToday===null?'—':`${n.paymentsToday} · ${tdbMoney(n.receivedToday)}`],['Orders not charged yet',tdbNum(n.ordersNotCharged)]];
 if(key==='buying_shipping')return [['To source',tdbNum(n.toSource)],['Ready to ship',tdbNum(n.readyToShip)],['In transit',tdbNum(n.inTransit)],['Delayed',tdbNum(n.delayed),n.delayed>0],['Shipment problems',tdbNum(n.shipmentProblems),n.shipmentProblems>0],['Delivered this month',tdbNum(n.deliveredThisMonth)]];
 if(key==='support')return [['Orders to confirm',tdbNum(n.toConfirm)],['Open tickets',tdbNum(n.openTickets)],['Waiting on customer',tdbNum(n.waitingOnCustomer)],['Open after-sale cases',tdbNum(n.openCases)],['Open chargebacks',tdbNum(n.openChargebacks),n.openChargebacks>0]];
 return [];
}
/** Agents for one card, from the My team data: team members, or finance members for Billing. */
function tdbAgentsFor(team){
 const agents=TDB.agents?.agents;if(!Array.isArray(agents))return null;
 const ids=new Set((team.members||[]).map(m=>m.id));
 return agents.filter(a=>ids.has(a.id));
}
function tdbAgentTable(team){
 const agents=tdbAgentsFor(team);
 if(agents===null)return '<p class="tdb-muted">Agent workload is shown to team managers and administrators.</p>';
 if(!agents.length)return '<p class="tdb-muted">No agents with workload in this team yet.</p>';
 return `<div class="tdb-table"><table><caption class="sr-only">${esc(team.label)} agents and their work</caption><thead><tr><th>Agent</th><th>Open leads</th><th>Open orders</th><th>Follow-ups</th><th>Today</th></tr></thead><tbody>${agents.map(a=>`<tr><th scope="row">${esc(a.name||'Team member')}</th><td>${esc(String(a.leadsOpen??0))}</td><td>${esc(String(a.ordersOpen??0))}</td><td>${a.followups===null||a.followups===undefined?'—':esc(String(a.followups))}${a.overdueFollowups?`<small class="tdb-warn"> ${esc(String(a.overdueFollowups))} overdue</small>`:''}</td><td>${esc(String(a.todayActions??0))}</td></tr>`).join('')}</tbody></table></div>`;
}
function tdbCard(team){
 const look=TDB_LOOK[team.key]||{},n=team.numbers||{},open=TDB.open.has(team.key);
 const queue=Array.isArray(team.queue)?`<div class="tdb-queue" aria-label="${esc(team.label)} queue">${team.queue.map(st=>`<span class="tdb-pill"><b>${esc(tdbNum(st.count))}</b>${esc(st.label)}</span>`).join('')}</div>`:'';
 const facts=tdbFacts(team.key,n);
 const factsHtml=n.ready===false?'<p class="tdb-muted">This team\'s numbers are not set up yet.</p>':`<dl class="tdb-facts">${facts.map(([label,value,warn])=>`<div class="${warn?'warn':''}"><dt>${esc(label)}</dt><dd>${esc(value)}</dd></div>`).join('')}</dl>`;
 const people=team.members||[];
 const membersHtml=people.length?`<p class="tdb-members">${people.map(m=>esc(m.name)+(m.manager?' <small>manager</small>':'')).join(', ')}</p>`:`<p class="tdb-muted">${team.key==='billing'?'No finance desk members yet. Add them on the finance desk.':'No members yet. Assign them under Team managers.'}</p>`;
 const views=team.views||[],main=views.find(v=>v.main),rest=views.filter(v=>!v.main);
 return `<section class="card tdb-card" style="--tdb:${look.color||'#5aa9e6'}" aria-labelledby="tdb-h-${esc(team.key)}">
  <header class="tdb-card-head"><span class="tdb-dot">${icon(look.icon||'users')}</span><div><h2 id="tdb-h-${esc(team.key)}">${esc(team.label)}</h2><span class="tdb-muted">${people.length} ${people.length===1?'member':'members'}</span></div></header>
  ${queue}${factsHtml}${membersHtml}
  <div class="tdb-actions">${main?`<button type="button" class="btn primary" data-route="${esc(main.route)}">${icon('arrow')}Open as this team</button>`:''}${rest.map(v=>`<button type="button" class="btn" data-route="${esc(v.route)}">${esc(v.label)}</button>`).join('')}<button type="button" class="btn" data-tdb-toggle="${esc(team.key)}" aria-expanded="${open?'true':'false'}">${open?'Hide agents':'Show agents'}</button></div>
  <div class="tdb-agents" id="tdb-agents-${esc(team.key)}"${open?'':' hidden'}>${open?tdbAgentTable(team):''}</div>
 </section>`;
}
function tdbPaint(){
 const d=TDB.data;if(!d)return;
 const body=$('#tdb-body');if(!body)return;
 body.innerHTML=d.teams.length?`<div class="tdb-grid">${d.teams.map(tdbCard).join('')}</div><p class="tdb-muted tdb-note">Queues use the same counts as each team portal. "This month" starts on the 1st, India time. Numbers are counts only; open a portal to see the records.</p>`:empty('No team dashboards','You do not manage a team yet.','users');
}
async function renderTeamDashboards({requestId}){
 pauseTeamDashboardsView();const epoch=TDB.epoch,current=()=>epoch===TDB.epoch&&requestId===S.request;
 if(!tdbCanRead()){$('#page').innerHTML=pageHeader('Team dashboards','Team dashboards are for team managers and administrators.','','TEAM OVERSIGHT');return;}
 $('#page').innerHTML=pageHeader('Team dashboards','Every working team in one place: its queue, key numbers and people. Open a team to see its portal as its agents do.',`<button type="button" class="btn" data-tdb-refresh="1">${icon('refresh')}Refresh</button>`,'TEAM OVERSIGHT')+'<div id="tdb-body"><div class="loading"><span class="spinner"></span>Loading team dashboards…</div></div>';
 const [data,agents]=await Promise.all([api('/api/team-dashboards'),S.meta?.oversight?.canViewTeam?api('/api/oversight/team',{quiet:true}).catch(()=>null):Promise.resolve(null)]);
 if(!current())return;
 TDB.data=data;TDB.agents=agents;tdbPaint();
}
function tdbBind(){
 if(TDB.bound||typeof document==='undefined')return;TDB.bound=true;
 document.addEventListener('click',event=>{
  const toggle=event.target?.closest?.('[data-tdb-toggle]');
  if(toggle){const key=toggle.dataset.tdbToggle;if(TDB.open.has(key))TDB.open.delete(key);else TDB.open.add(key);tdbPaint();return;}
  if(event.target?.closest?.('[data-tdb-refresh]'))void renderRoute();
 });
}
function tdbInsertNav(){
 const nav=$('#primary-nav');if(!nav||!S.user||!tdbCanRead())return;const inner=String(nav.innerHTML||'');if(inner.includes('data-route="teams"'))return;
 const html=`<button type="button" class="nav-item" data-route="teams">${icon('grid')}Team dashboards</button>`;
 const anchor=['data-route="oversight/team"','data-route="oversight/me"','data-route="overview"'].map(a=>inner.indexOf(a)).find(i=>i>=0);
 const end=anchor===undefined?-1:inner.indexOf('</button>',anchor);
 nav.innerHTML=end<0?html+inner:inner.slice(0,end+9)+html+inner.slice(end+9);
 tdbMarkNav();
}
function tdbMarkNav(){
 if(splitRoute(S.route||'').path!=='teams')return;
 $$('#primary-nav .nav-item').forEach(el=>{const on=el.dataset.route==='teams';el.classList.toggle('active',on);if(on)el.setAttribute('aria-current','page');else el.removeAttribute('aria-current');});
}
const tdbBaseNormalizeRoute=normalizeRoute,tdbBaseBuildNav=buildNav,tdbBaseNavigate=navigate,tdbBaseRenderRoute=renderRoute;
normalizeRoute=function(route){const {path,query}=splitRoute(route);if(path==='teams'||path==='team-dashboards')return 'teams'+(query?'?'+query:'');return tdbBaseNormalizeRoute(route);};
buildNav=function(){const result=tdbBaseBuildNav.apply(this,arguments);if(S.user)tdbInsertNav();return result;};
navigate=function(route,options){const result=tdbBaseNavigate.call(this,route,options);if(splitRoute(S.route||'').path==='teams'){const crumb=$('#breadcrumb-current');if(crumb)crumb.textContent='Team dashboards';tdbMarkNav();}return result;};
renderRoute=async function(options={}){
 if(splitRoute(S.route||'').path!=='teams'){pauseTeamDashboardsView();return tdbBaseRenderRoute.call(this,options);}
 const request=++S.request;
 for(const pause of ['pauseOrderDeskView','pauseTeamChatView','pauseChatWorkspaceView','pauseCrmView','pauseCollaborationView','clearTeamPresenceView','pauseReviewsWorkspaceView','pauseLogisticsView','pauseInventoryView','pauseOwnerView','pauseFinanceView'])if(typeof globalThis[pause]==='function')globalThis[pause]();
 tdbBind();tdbMarkNav();
 const crumb=$('#breadcrumb-current');if(crumb)crumb.textContent='Team dashboards';
 try{await renderTeamDashboards({requestId:request});}
 catch(error){if(request===S.request&&S.user)$('#page').innerHTML=pageHeader('Team dashboards unavailable','The team dashboards did not load.')+errorPanel(companyText(error?.message||'Try again.'));}
};
