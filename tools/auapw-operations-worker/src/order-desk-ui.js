/* Order desk: the order workflow for the people who work the orders (not an admin report).
   Each person sees the orders assigned to them and their team's queue, opens an order and fills
   in their own step: Sales the sale, Support the payment and pictures, Buying the yard purchase,
   Shipping the freight. Profit is worked out as they go, problems become cases, and yards on the
   do-not-call list are refused before a PO goes out. Replaces the old monthly order sheet. */
const DESK={owner:null,epoch:0,view:null,meta:null};
const DESK_VIEWS=[['mine','Assigned to me'],['team','Team queue'],['cases','Problem cases'],['yards','Do-not-call yards']];
const DESK_ICON={desk:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 9h18M8 13h4M8 16h7"/></svg>',
 ok:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12 4 4 10-10"/></svg>',
 warn:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3 2 21h20z"/><path d="M12 10v5M12 18h.01"/></svg>'};

function deskOwner(){return S.user?JSON.stringify([S.user.id||'',S.user.role||'']):null;}
function deskCurrent(view){return !!view&&DESK.view===view&&view.epoch===DESK.epoch&&view.owner===deskOwner()&&view.requestId===S.request&&splitRoute(S.route||'').path==='order-desk';}
function pauseOrderDeskView(){DESK.epoch++;DESK.view=null;}
function deskRid(){try{return crypto.randomUUID();}catch{return 'r-'+Date.now().toString(36)+'-'+Math.random().toString(36).slice(2,12);}}
function deskMoney(value){if(value===null||value===undefined||value==='')return '—';const n=Number(value);if(!Number.isFinite(n))return '—';return (n<0?'−$':'$')+Math.abs(n).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2});}
function deskDate(value){if(!value)return '';const d=new Date(value);if(!Number.isFinite(d.getTime()))return '';try{return new Intl.DateTimeFormat(undefined,{month:'short',day:'numeric'}).format(d);}catch{return d.toISOString().slice(0,10);}}
function deskRoute(params){const q=new URLSearchParams();for(const [k,v] of Object.entries(params))if(v)q.set(k,v);const s=q.toString();return 'order-desk'+(s?'?'+s:'');}
function deskOption(field,value){return (field.options||[]).find(o=>o.value===value)?.label||value||'—';}
function deskStageLabel(key){return ({paid:'Paid',support_confirming:'Support confirming',buying:'Buying / sourcing',ready_to_ship:'Ready to ship',shipped:'Shipped',delivered:'Delivered'})[key]||'Not started';}
async function deskMeta(){if(!DESK.meta)DESK.meta=S.meta?.orderDesk||(await api('/api/meta',{quiet:true}).catch(()=>null))?.orderDesk||null;return DESK.meta;}

/* ---------- page ---------- */
async function renderOrderDesk({params,requestId}){
 const owner=deskOwner();if(DESK.owner!==owner){DESK.owner=owner;DESK.meta=null;}
 const view={owner,epoch:++DESK.epoch,requestId,mode:params.get('view')||'mine',team:params.get('team')||'',order:params.get('order')||'',q:params.get('q')||''};
 if(!DESK_VIEWS.some(([k])=>k===view.mode))view.mode='mine';
 DESK.view=view;
 $('#page').innerHTML=pageHeader('Order desk','Your orders, step by step. Fill in your part, the order moves to the next team, and profit is worked out as you go.','','YOUR WORK')+'<div id="desk-body"><div class="desk-loading"><span class="spinner"></span> Loading orders…</div></div>';
 try{
  if(view.order){view.data=await api('/api/order-desk/order?id='+encodeURIComponent(view.order));if(!deskCurrent(view))return;deskDrawOrder(view);}
  else if(view.mode==='yards'){view.yards=await api('/api/order-desk/yards');if(!deskCurrent(view))return;deskDrawYards(view);}
  else{const q=new URLSearchParams({view:view.mode});if(view.team)q.set('team',view.team);if(view.q)q.set('q',view.q);view.list=await api('/api/order-desk?'+q);if(!deskCurrent(view))return;deskDrawList(view);}
 }catch(error){if(!deskCurrent(view))return;$('#desk-body').innerHTML=errorPanel(error?.message||'The order desk did not load.');}
}
function deskTabs(view){
 return `<nav class="desk-tabs" aria-label="Order desk views">${DESK_VIEWS.map(([key,label])=>`<button type="button" class="desk-tab ${view.mode===key&&!view.order?'active':''}" data-route="${esc(deskRoute({view:key}))}" ${view.mode===key&&!view.order?'aria-current="page"':''}>${esc(label)}</button>`).join('')}</nav>`;
}
function deskPills(progress){
 const sections=[['sale','Sale'],['payment','Payment'],['buying','Yard'],['shipping','Ship']];
 return `<span class="desk-pills">${sections.map(([key,label])=>{const p=progress?.[key]||{done:0,total:0};const state=p.complete?'done':p.done?'part':'todo';return `<span class="desk-pill ${state}" title="${esc(label)}: ${p.done} of ${p.total}">${state==='done'?DESK_ICON.ok:''}${esc(label)}</span>`;}).join('')}</span>`;
}
function deskDrawList(view){
 const data=view.list,items=data.items||[];
 const teams=view.mode==='team'?`<div class="desk-team-pick" role="group" aria-label="Team">${(data.allTeams||[]).map(t=>`<button type="button" class="btn small ${data.team===t.key?'primary':''}" data-route="${esc(deskRoute({view:'team',team:t.key}))}">${esc(t.label)}</button>`).join('')}</div>`:'';
 const empty=view.mode==='mine'?'No orders are assigned to you right now. Turn on “I’m available” to receive new orders, or open your team queue.':view.mode==='cases'?'No open problem cases. When a customer reports a problem, open a case from the order.':'No orders are waiting at this step.';
 const rows=items.map(item=>`<button type="button" class="desk-row" data-route="${esc(deskRoute({view:view.mode,team:view.team,order:item.id}))}">
  <span class="desk-row-main"><strong>${esc(item.orderNumber)}</strong><span class="desk-row-part">${esc(item.part||'Part not recorded yet')}</span><span class="desk-row-meta">${esc(deskStageLabel(item.stage))}${item.assignedName?' · '+esc(item.assignedName):''}${item.yardName?' · Yard: '+esc(item.yardName):''}${item.openCases?` · <span class="desk-case-flag">${item.openCases} open case${item.openCases===1?'':'s'}</span>`:''}</span></span>
  ${deskPills(item.progress)}
  <span class="desk-row-profit"><small>Profit</small><b class="${Number(item.profit?.final)<0?'neg':''}">${deskMoney(item.profit?.final)}</b></span>
 </button>`).join('');
 $('#desk-body').innerHTML=deskTabs(view)+teams+`<form class="desk-search" data-desk-form="search"><label class="sr-only" for="desk-q">Search orders</label><input id="desk-q" name="q" type="search" maxlength="80" placeholder="Search order number, part, yard, carrier or PRO" value="${esc(view.q)}"><button type="submit" class="btn">${icon('search')}Search</button></form>`
  +(items.length?`<div class="desk-list" role="list">${rows}</div>`:`<div class="desk-empty">${esc(empty)}</div>`)
  +`<p class="desk-foot">Never type card numbers or CVV codes into the order desk. Payments go through the payment link.</p>`;
}

/* ---------- one order ---------- */
function deskField(field,value,canEdit){
 const id='desk-f-'+field.key,label=`<label for="${id}">${esc(field.label)}${field.required?'<span class="desk-req" aria-hidden="true">*</span>':''}</label>`;
 if(!canEdit){const shown=field.type==='money'?deskMoney(value):field.type==='select'?deskOption(field,value):(value??'—');return `<div class="desk-field read"><span class="desk-label">${esc(field.label)}</span><span class="desk-value">${esc(String(shown===''?'—':shown))}</span></div>`;}
 const v=value===null||value===undefined?'':value;
 if(field.type==='select')return `<div class="desk-field">${label}<select id="${id}" name="${esc(field.key)}"><option value="">Choose…</option>${field.options.map(o=>`<option value="${esc(o.value)}" ${o.value===v?'selected':''}>${esc(o.label)}</option>`).join('')}</select></div>`;
 if(field.type==='textarea')return `<div class="desk-field wide">${label}<textarea id="${id}" name="${esc(field.key)}" rows="2" maxlength="${field.max||600}" placeholder="${esc(field.placeholder||'')}">${esc(String(v))}</textarea></div>`;
 const type=field.type==='money'?'number" step="0.01" min="0" inputmode="decimal':field.type==='int'?'number" step="1" min="0" inputmode="numeric':field.type==='date'?'date':'text';
 return `<div class="desk-field ${field.type==='money'?'money':''}">${label}<input id="${id}" name="${esc(field.key)}" type="${type}" ${field.max&&field.type==='text'?`maxlength="${field.max}"`:''} placeholder="${esc(field.placeholder||'')}" value="${esc(String(v))}" autocomplete="off"></div>`;
}
function deskDrawOrder(view){
 const d=view.data,meta=DESK.meta,sections=(meta?.sections)||[],fields=d.worksheet.fields||{},p=d.profit||{};
 const back=deskRoute({view:view.mode,team:view.team});
 const steps=sections.map((s,i)=>{const pr=d.progress?.[s.key]||{};return `<li class="desk-step ${pr.complete?'done':pr.done?'part':''}"><span class="desk-step-n">${pr.complete?DESK_ICON.ok:i+1}</span><span><b>${esc(s.label)}</b><small>${pr.done||0} of ${pr.total||0}</small></span></li>`;}).join('');
 const tiles=[['Selling price',p.sale],['Yard + shipping cost',p.cost],['Gross profit',p.gross],['After-sale',p.afterSale],['Final profit',p.final]].map(([l,v],i)=>`<div class="desk-tile ${i===4?'key':''} ${Number(v)<0?'neg':''}"><small>${esc(l)}</small><b>${deskMoney(v)}</b></div>`).join('')+`<div class="desk-tile"><small>Margin</small><b>${p.margin===null||p.margin===undefined?'—':esc(String(p.margin))+'%'}</b></div>`;
 const cards=sections.map(s=>{const perm=(d.sections||[]).find(x=>x.key===s.key)||{},can=!!perm.canEdit,mine=(d.myTeams||[]).includes(s.team);
  const dnc=s.key==='buying'&&d.dnc?`<div class="alert warning desk-dnc">${DESK_ICON.warn}<div><p><b>${esc(d.dnc.name)}</b> is on the do-not-call yard list.${d.dnc.reason?' '+esc(d.dnc.reason):''}</p></div></div>`:'';
  return `<section class="card desk-section ${mine?'mine':''}" aria-labelledby="desk-h-${esc(s.key)}"><div class="card-header"><div><h2 id="desk-h-${esc(s.key)}">${esc(s.label)}</h2><p>${esc(s.hint)}</p></div><span class="badge">${esc(perm.teamLabel||s.team)}${mine?' · your step':''}</span></div>
  <form class="card-body desk-form" data-desk-form="${esc(s.key)}">${dnc}<div class="desk-grid">${s.fields.map(f=>deskField(f,fields[f.key],can)).join('')}</div>
  ${can?`<div class="desk-actions"><span class="desk-status" id="desk-status-${esc(s.key)}" role="status"></span><button type="submit" class="btn primary">${icon('check')}Save ${esc(s.label.toLowerCase())}</button></div>`:`<p class="desk-note">Only the ${esc(perm.teamLabel||s.team)} team, managers and admins change this step.</p>`}</form></section>`;}).join('');
 const cases=(d.cases||[]).map(c=>deskCaseHTML(c,meta)).join('');
 $('#desk-body').innerHTML=`<div class="desk-order-head"><button type="button" class="btn" data-route="${esc(back)}">${icon('arrow')}Back to list</button>
  <div><h2>${esc(d.order.orderNumber)}</h2><p>${esc(deskStageLabel(d.stage?.key))}${d.order.createdAt?' · ordered '+esc(deskDate(d.order.createdAt)):''}${d.worksheet.updatedName?' · last saved by '+esc(d.worksheet.updatedName):''}</p></div>
  <button type="button" class="btn" data-route="records/orders?period=all&scope=all&recordId=${encodeURIComponent(d.order.id)}">${icon('link')}Full record & hand-off</button></div>
  <ol class="desk-steps" aria-label="Order steps">${steps}</ol>
  <div class="desk-tiles">${tiles}</div>
  <p class="desk-note">When your step is complete, open <b>Full record & hand-off</b> and send the order to the next team.</p>
  ${cards}
  <section class="card desk-section" aria-labelledby="desk-h-cases"><div class="card-header"><div><h2 id="desk-h-cases">Problems after the sale</h2><p>Returns, replacements, refunds and chargebacks. Their amounts come off the final profit.</p></div></div>
  <div class="card-body">${cases||'<p class="desk-note">No problems on this order.</p>'}
  <details class="desk-new-case"><summary>${icon('plus')}Open a problem case</summary>${deskCaseForm(null,meta)}</details></div></section>`;
}
function deskCaseHTML(c,meta){
 const kind=(meta?.caseKinds||[]).find(k=>k.value===c.kind)?.label||c.kind,status=(meta?.caseStatuses||[]).find(k=>k.value===c.status)?.label||c.status;
 return `<details class="desk-case ${c.open?'open-case':''}"><summary><b>${esc(kind)}</b><span class="badge">${esc(status)}</span><span class="desk-case-issue">${esc(c.issue)}</span></summary>${deskCaseForm(c,meta)}</details>`;
}
function deskCaseForm(c,meta){
 const sel=(name,list,value)=>`<select name="${name}">${list.map(o=>`<option value="${esc(o.value)}" ${o.value===value?'selected':''}>${esc(o.label)}</option>`).join('')}</select>`;
 const num=(name,label,value)=>`<div class="desk-field money"><label>${esc(label)}<input name="${name}" type="number" step="0.01" min="0" inputmode="decimal" value="${value?esc(String(value)):''}"></label></div>`;
 return `<form class="desk-case-form" data-desk-form="case" ${c?`data-case-id="${esc(c.id)}" data-case-revision="${c.revision}"`:''}><div class="desk-grid">
  <div class="desk-field"><label>Problem${sel('kind',meta?.caseKinds||[],c?.kind||'return')}</label></div>
  <div class="desk-field"><label>Status${sel('status',meta?.caseStatuses||[],c?.status||'open')}</label></div>
  <div class="desk-field"><label>Part must come back?${sel('partBack',[{value:'unknown',label:'Not decided'},{value:'yes',label:'Yes'},{value:'no',label:'No'},{value:'received',label:'Received back'}],c?.partBack||'unknown')}</label></div>
  <div class="desk-field wide"><label>What happened<textarea name="issue" rows="2" maxlength="1000" required>${esc(c?.issue||'')}</textarea></label></div>
  <div class="desk-field wide"><label>Resolution / next step<textarea name="resolution" rows="2" maxlength="1000">${esc(c?.resolution||'')}</textarea></label></div>
  ${num('customerRefund','Refunded to customer',c?.customerRefund)}${num('returnShipping','Return shipping',c?.returnShipping)}${num('replacementCost','Replacement part cost',c?.replacementCost)}${num('replacementShipping','Replacement shipping',c?.replacementShipping)}${num('yardRefund','Refund from yard',c?.yardRefund)}
 </div><div class="desk-actions"><span class="desk-status" role="status"></span><button type="submit" class="btn primary">${icon('check')}${c?'Save case':'Open case'}</button></div></form>`;
}

/* ---------- do-not-call yards ---------- */
function deskDrawYards(view){
 const y=view.yards||{yards:[]};
 const list=y.yards.length?`<ul class="desk-yards">${y.yards.map(row=>`<li><div><b>${esc(row.name)}</b>${row.reason?`<p>${esc(row.reason)}</p>`:''}<small>Added by ${esc(row.addedBy||'a team member')} · ${esc(deskDate(row.addedAt))}</small></div>${y.canManage?`<button type="button" class="btn small" data-desk-action="remove-yard" data-id="${esc(row.id)}" aria-label="Remove ${esc(row.name)} from the list">${icon('close')}Remove</button>`:''}</li>`).join('')}</ul>`:'<div class="desk-empty">No yards are on the do-not-call list yet.</div>';
 const form=y.canManage?`<form class="card desk-yard-form" data-desk-form="yard"><div class="desk-grid"><div class="desk-field"><label for="desk-yard-name">Yard name</label><input id="desk-yard-name" name="name" maxlength="160" required placeholder="Yard business name and city"></div><div class="desk-field wide"><label for="desk-yard-reason">Why</label><input id="desk-yard-reason" name="reason" maxlength="500" placeholder="e.g. Sent wrong parts twice, refused refund"></div></div><div class="desk-actions"><span class="desk-status" role="status"></span><button type="submit" class="btn primary">${icon('plus')}Add to list</button></div></form>`:'<p class="desk-note">The buying team, managers and admins keep this list.</p>';
 $('#desk-body').innerHTML=deskTabs(view)+`<p class="desk-note">Buyers are stopped before they record a PO with a yard on this list. Keep phone numbers and emails out of it.</p>`+form+list;
}

/* ---------- saving ---------- */
function deskValues(form){const out={};for(const el of form.querySelectorAll('input[name],select[name],textarea[name]'))out[el.name]=el.value;return out;}
function deskBusy(form,busy,text=''){const button=form.querySelector('button[type="submit"]');if(button)button.disabled=busy;const status=form.querySelector('.desk-status');if(status)status.textContent=text;}
async function deskSubmit(form){
 const view=DESK.view;if(!view)return;const kind=form.dataset.deskForm;
 if(kind==='search'){navigate(deskRoute({view:view.mode,team:view.team,q:form.querySelector('[name="q"]').value.trim()}));return;}
 if(kind==='yard'){const v=deskValues(form);deskBusy(form,true,'Saving…');try{view.yards=await api('/api/order-desk/yards',{method:'POST',body:{action:'add',name:v.name,reason:v.reason}});if(deskCurrent(view)){deskDrawYards(view);toast('Yard added to the do-not-call list.');}}catch(e){deskBusy(form,false,e.message);}return;}
 if(!view.data)return;
 if(kind==='case'){
  const v=deskValues(form),body={orderId:view.data.order.id,requestId:deskRid(),kind:v.kind,status:v.status,partBack:v.partBack,issue:v.issue,resolution:v.resolution};
  for(const k of ['customerRefund','returnShipping','replacementCost','replacementShipping','yardRefund'])body[k]=v[k]===''?0:Number(v[k]);
  if(form.dataset.caseId){body.caseId=form.dataset.caseId;body.revision=Number(form.dataset.caseRevision);}
  deskBusy(form,true,'Saving…');
  try{view.data=await api('/api/order-desk/cases',{method:'POST',body});if(deskCurrent(view)){deskDrawOrder(view);toast(form.dataset.caseId?'Case saved.':'Problem case opened.');}}catch(e){deskBusy(form,false,e.message);}
  return;
 }
 const section=(DESK.meta?.sections||[]).find(s=>s.key===kind);if(!section)return;
 const raw=deskValues(form),values={};
 for(const f of section.fields){if(!(f.key in raw))continue;const val=raw[f.key].trim();values[f.key]=val===''?null:(f.type==='money'||f.type==='int')?Number(val):val;}
 const send=async(confirm)=>api('/api/order-desk/worksheet',{method:'POST',body:{orderId:view.data.order.id,section:kind,values,revision:view.data.worksheet.revision,requestId:deskRid(),...(confirm?{confirmDoNotCall:true}:{})}});
 deskBusy(form,true,'Saving…');
 try{view.data=await send(false);}
 catch(e){
  const dnc=e?.data?.doNotCall;
  if(dnc?.canOverride&&confirm(`${dnc.name} is on the do-not-call yard list${dnc.reason?': '+dnc.reason:''}.\n\nUse this yard anyway?`)){try{view.data=await send(true);}catch(e2){deskBusy(form,false,e2.message);return;}}
  else{deskBusy(form,false,e.message);return;}
 }
 if(deskCurrent(view)){deskDrawOrder(view);toast(`${section.label} saved.`);}
}
if(typeof document!=='undefined'&&document.addEventListener){
 document.addEventListener('submit',event=>{const form=event.target?.closest?.('[data-desk-form]');if(!form)return;event.preventDefault();void deskSubmit(form);});
 document.addEventListener('click',event=>{const el=event.target?.closest?.('[data-desk-action]');if(!el||!DESK.view)return;const action=el.dataset.deskAction,view=DESK.view;
  if(action==='refresh'){void renderRoute();}
  else if(action==='remove-yard'&&confirm('Take this yard off the do-not-call list?')){el.disabled=true;api('/api/order-desk/yards',{method:'POST',body:{action:'remove',id:el.dataset.id}}).then(data=>{if(deskCurrent(view)){view.yards=data;deskDrawYards(view);toast('Yard removed from the list.');}}).catch(e=>{el.disabled=false;toast(e.message,'error');});}
 });
}

/* ---------- routing hooks (wrap the shell's router without editing it) ---------- */
function deskInsertNav(){
 const nav=$('#primary-nav');if(!nav||!S.user)return;const inner=String(nav.innerHTML||'');if(inner.includes('data-route="order-desk"'))return;
 const html=`<button type="button" class="nav-item" data-route="order-desk">${DESK_ICON.desk}Order desk</button>`;
 const at=inner.indexOf('data-route="oversight/me"'),end=at<0?-1:inner.indexOf('</button>',at);
 nav.innerHTML=end<0?html+inner:inner.slice(0,end+9)+html+inner.slice(end+9);
 if(splitRoute(S.route||'').path==='order-desk')$$('#primary-nav [data-route="order-desk"]').forEach(el=>{el.classList.add('active');el.setAttribute('aria-current','page');});
}
const deskBaseNormalizeRoute=normalizeRoute,deskBaseBuildNav=buildNav,deskBaseNavigate=navigate,deskBaseRenderRoute=renderRoute;
normalizeRoute=function(route){const {path,query}=splitRoute(route);if(path==='order-desk'||path==='orders/desk')return 'order-desk'+(query?'?'+query:'');return deskBaseNormalizeRoute(route);};
buildNav=function(){const result=deskBaseBuildNav.apply(this,arguments);if(S.user)deskInsertNav();return result;};
navigate=function(route,options){const result=deskBaseNavigate.call(this,route,options);if(splitRoute(S.route||'').path==='order-desk'){const crumb=$('#breadcrumb-current');if(crumb)crumb.textContent='Order desk';}return result;};
renderRoute=async function(options={}){
 const {path,query}=splitRoute(S.route||'');
 if(path!=='order-desk'){pauseOrderDeskView();return deskBaseRenderRoute.call(this,options);}
 const request=++S.request;
 for(const pause of ['pauseTeamChatView','pauseChatWorkspaceView','pauseCrmView','pauseCollaborationView','clearTeamPresenceView','pauseReviewsWorkspaceView','pauseLogisticsView','pauseInventoryView','pauseOwnerView','pauseFinanceView'])if(typeof globalThis[pause]==='function')globalThis[pause]();
 $$('#primary-nav .nav-item').forEach(el=>{const on=el.dataset.route==='order-desk';el.classList.toggle('active',on);if(on)el.setAttribute('aria-current','page');else el.removeAttribute('aria-current');});
 const crumb=$('#breadcrumb-current');if(crumb)crumb.textContent='Order desk';
 try{await deskMeta();await renderOrderDesk({params:new URLSearchParams(query),requestId:request});}
 catch(error){if(request===S.request&&S.user)$('#page').innerHTML=pageHeader('Order desk unavailable','The order desk did not load.')+errorPanel(companyText(error?.message||'Try again.'));}
};
