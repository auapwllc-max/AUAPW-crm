/* Logistics Control Center: shipments, outstanding tasks, suppliers, claims progress and the
 * logistics manager view. Data comes from /api/logistics/*; nothing is kept in the browser.
 * The Shipping and Buying teams (and administrators) edit; everyone else sees status and ETA. */
const LGC_VIEWS=[['shipments','Shipments'],['tasks','Outstanding tasks'],['suppliers','Suppliers'],['claims','Claims progress'],['manager','Logistics manager']];
const LGC_CLAIM_FLOW=['damage_found','evidence_collection','submitted','under_review','approved','closed'];
const LGC={epoch:0,data:null,view:'shipments',filter:'all',search:'',scope:'all',busy:false,portal:new Map(),bound:false};
function pauseLogisticsView(){LGC.epoch++;}
function lgcLabel(list,key){return (list||[]).find(item=>item.key===key)?.label||human(String(key||''));}
function lgcMeta(){return LGC.data?.meta||{};}
function lgcToday(){const d=new Date();return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;}
function lgcDate(value){if(!value)return '—';const d=new Date(value+'T00:00:00Z');return Number.isNaN(d.getTime())?'—':d.toLocaleDateString(undefined,{month:'short',day:'numeric',year:'numeric',timeZone:'UTC'});}
function lgcTime(value){if(!value)return '';const d=new Date(value);return Number.isNaN(d.getTime())?'':d.toLocaleString(undefined,{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'});}
function lgcOverdue(item){return !!item.eta&&item.status!=='delivered'&&item.eta<lgcToday();}
function lgcStatus(item){return `<span class="lgc-status lgc-s-${esc(item.status)}">${esc(item.statusLabel||lgcLabel(lgcMeta().statuses,item.status))}</span>`;}
function lgcEta(item){return `<span class="lgc-eta${lgcOverdue(item)?' is-late':''}">${esc(lgcDate(item.eta))}${lgcOverdue(item)?' · overdue':''}</span>`;}
function lgcTracking(item){if(item.summary)return '';if(item.tracking)return `<span class="lgc-mono">${esc(item.tracking)}</span>`;return item.trackingPresent?`<span class="lgc-muted">${icon('shield')}On file</span>`:'<span class="lgc-muted">Not added</span>';}
function lgcMetric(label,value,foot,ico){return `<div class="metric lgc-metric"><div class="metric-label">${esc(label)}${icon(ico)}</div><div class="metric-value">${value===null||value===undefined?'—':esc(String(value))}</div><div class="metric-foot">${esc(foot)}</div></div>`;}
function lgcTabs(active){
 const meta=lgcMeta(),tabs=LGC_VIEWS.filter(([key])=>key==='shipments'||(key==='manager'?meta.isManager:meta.canEdit||key==='suppliers'&&meta.canSeeSuppliers));
 return `<nav class="lgc-tabs" aria-label="Logistics views">${tabs.map(([key,label])=>`<button type="button" class="btn ${key===active?'primary':''}" data-route="logistics/${key}"${key===active?' aria-current="page"':''}>${esc(label)}</button>`).join('')}</nav>`;
}
function lgcHeader(active){
 const meta=lgcMeta(),actions=meta.canEdit?`<button type="button" class="btn primary" data-lgc="new-shipment">${icon('plus')}New shipment</button>`:'';
 return pageHeader('Logistics Control Center','Shipments, outstanding tasks, suppliers and claims for every order in transit.',actions,'LOGISTICS')+lgcTabs(active);
}
function lgcNotice(){
 const meta=lgcMeta();
 if(LGC.data&&LGC.data.ready===false)return `<div class="alert warning lgc-notice">${icon('database')}<p>${esc(LGC.data.message||'Logistics storage is not set up yet.')}</p></div>`;
 if(!meta.canEdit)return `<div class="alert lgc-notice">${icon('info')}<p>You can see each shipment's status and ETA. The Shipping and Buying teams manage carriers, tracking, tasks and claims.</p></div>`;
 return '';
}
async function lgcLoad(){const scope=LGC.scope==='mine'?'mine':'all';LGC.data=await api('/api/logistics/overview?scope='+scope);return LGC.data;}
function lgcFindShipment(id){return (LGC.data?.shipments||[]).find(item=>item.id===id)||null;}
function lgcFiltered(){
 const term=LGC.search.trim().toLowerCase();
 return (LGC.data?.shipments||[]).filter(item=>{
  if(LGC.filter!=='all'&&item.status!==LGC.filter)return false;
  if(!term)return true;
  return [item.reference,item.orderNumber,item.partDescription,item.supplierName,item.carrier,item.pickupLocation,item.destination,item.coordinatorName].some(value=>String(value||'').toLowerCase().includes(term));
 });
}

/* ---------- workspace ---------- */
async function renderLogisticsWorkspace({view,params,requestId}){
 pauseLogisticsView();const epoch=LGC.epoch,current=()=>epoch===LGC.epoch&&requestId===S.request;
 LGC.view=LGC_VIEWS.some(([key])=>key===view)?view:'shipments';
 lgcBind();
 await lgcLoad();if(!current())return;
 lgcDraw();
 const open=params?.get('shipment');if(open&&lgcFindShipment(open)&&lgcMeta().canEdit)lgcOpenEditor(open);
}
function lgcDraw(){
 const page=$('#page');if(!page)return;const meta=lgcMeta(),view=LGC.view;
 let body;
 if(LGC.data?.ready===false)body=empty('Logistics is not set up yet','Shipments will appear here once an administrator applies the logistics storage migration.','database');
 else if(view==='tasks')body=meta.canEdit?lgcTasksView():lgcDenied();
 else if(view==='suppliers')body=meta.canSeeSuppliers?lgcSuppliersView():lgcDenied();
 else if(view==='claims')body=meta.canEdit?lgcClaimsView():lgcDenied();
 else if(view==='manager')body=meta.isManager?lgcManagerView():lgcDenied();
 else body=lgcShipmentsView();
 page.innerHTML=`<div class="lgc">${lgcHeader(view)}${lgcNotice()}${body}</div>`;
}
function lgcDenied(){return empty('Not available for your role','The Shipping and Buying teams and logistics managers use this view. You can still see shipment status and ETA.','shield','<button type="button" class="btn" data-route="logistics/shipments">Open shipments</button>');}
function lgcMetrics(){
 const m=LGC.data?.metrics||{},meta=lgcMeta(),delivered=(LGC.data?.shipments||[]).filter(item=>item.status==='delivered').length;
 return `<section class="metrics lgc-metrics">${lgcMetric('Total shipments',m.total,'Linked to one order each','orders')}${lgcMetric('In transit',m.inTransit,'On the road now','arrow')}${lgcMetric('Exceptions',m.exceptions,'Need attention','info')}${meta.canEdit?lgcMetric('Outstanding tasks',m.openTasks,'Across all checklists','check'):lgcMetric('Delivered',delivered,'Completed shipments','check')}</section>`;
}
function lgcChips(){
 const all=LGC.data?.shipments||[],statuses=lgcMeta().statuses||[];
 const chip=(key,label,count)=>`<button type="button" class="lgc-chip${LGC.filter===key?' is-on':''}" data-lgc="filter" data-key="${esc(key)}" aria-pressed="${LGC.filter===key}">${esc(label)}<span>${count}</span></button>`;
 return `<div class="lgc-chips" role="group" aria-label="Filter by status">${chip('all','All',all.length)}${statuses.map(item=>chip(item.key,item.label,all.filter(row=>row.status===item.key).length)).join('')}</div>`;
}
function lgcToolbar(){
 const meta=lgcMeta();
 return `<div class="lgc-toolbar"><label class="search-field lgc-search"><span class="sr-only">Search shipments</span><input type="search" data-lgc-search placeholder="Search shipment, order, part, supplier or carrier" value="${esc(LGC.search)}" autocomplete="off"></label>${meta.canEdit?`<label class="lgc-scope"><span class="sr-only">Shipments shown</span><select data-lgc-scope><option value="all"${LGC.scope==='all'?' selected':''}>All shipments</option><option value="mine"${LGC.scope==='mine'?' selected':''}>My shipments</option></select></label>`:''}</div>`;
}
function lgcShipmentRows(list){
 const meta=lgcMeta();
 if(!list.length)return '';
 if(!meta.canEdit)return list.map(item=>`<tr><td><strong>${esc(item.reference)}</strong></td><td>${esc(item.orderNumber||'—')}</td><td>${lgcStatus(item)}</td><td>${lgcEta(item)}</td></tr>`).join('');
 return list.map(item=>`<tr class="lgc-row" data-lgc="open" data-id="${esc(item.id)}" tabindex="0" aria-label="Open shipment ${esc(item.reference)}"><td><strong>${esc(item.reference)}</strong><small>${esc(item.orderNumber?'Order '+item.orderNumber:'Order linked')}</small></td><td title="${esc(item.partDescription)}">${esc(item.partDescription||'—')}<small>${esc(item.supplierName||'No supplier')}</small></td><td>${esc(item.pickupLocation||'—')}<small>→ ${esc(item.destination||'—')}</small></td><td>${esc(item.carrier||'—')}<small>${lgcTracking(item)}</small></td><td>${lgcEta(item)}</td><td>${lgcStatus(item)}${item.claim&&item.claim!=='not_opened'?`<small class="lgc-claim-tag">${icon('disputes')}Claim: ${esc(item.claimLabel)}</small>`:''}</td><td><span class="lgc-count${item.openTasks?'':' is-done'}">${item.openTasks?esc(String(item.openTasks))+' open':'Complete'}</span></td></tr>`).join('');
}
function lgcShipmentTable(list){
 const meta=lgcMeta();
 const head=meta.canEdit?'<th scope="col">Shipment</th><th scope="col">Part / supplier</th><th scope="col">Route</th><th scope="col">Carrier / tracking</th><th scope="col">ETA</th><th scope="col">Status</th><th scope="col">Tasks</th>':'<th scope="col">Shipment</th><th scope="col">Order</th><th scope="col">Status</th><th scope="col">ETA</th>';
 if(!list.length)return `<section class="card lgc-card">${empty(LGC.data?.shipments?.length?'No shipments match':'No shipments yet',LGC.data?.shipments?.length?'Change the status filter or search.':'Open an order and choose Create shipment in Buying & shipping.','orders')}</section>`;
 return `<section class="card lgc-card"><div class="table-wrap lgc-table lgc-stack"><table><thead><tr>${head}</tr></thead><tbody>${lgcShipmentRows(list)}</tbody></table></div></section>`;
}
function lgcShipmentsView(){return `${lgcMetrics()}${lgcChips()}${lgcToolbar()}<div data-lgc-results>${lgcShipmentTable(lgcFiltered())}</div>`;}
function lgcTasksView(){
 const open=(LGC.data?.shipments||[]).filter(item=>item.openTasks>0);
 if(!open.length)return `${lgcMetrics()}<section class="card lgc-card">${empty('No outstanding tasks','Every shipment checklist is complete.','check')}</section>`;
 return `${lgcMetrics()}<div class="lgc-task-grid">${open.map(item=>`<section class="card lgc-task-card"><header class="lgc-task-head"><div><strong>${esc(item.reference)}</strong><small>${esc(item.partDescription||'Part not described')}</small></div>${lgcStatus(item)}</header>${lgcChecklist(item)}<footer class="lgc-task-foot"><span>${esc(String(item.openTasks))} of ${esc(String(item.tasks.length))} open · ETA ${esc(lgcDate(item.eta))}</span><button type="button" class="btn small" data-lgc="open" data-id="${esc(item.id)}">Open shipment</button></footer></section>`).join('')}</div>`;
}
function lgcChecklist(item){
 return `<ul class="lgc-checklist">${(item.tasks||[]).map(task=>`<li class="${task.done?'is-done':''}"><button type="button" class="lgc-check" data-lgc="task" data-id="${esc(item.id)}" data-task="${esc(task.key)}" data-done="${task.done?'0':'1'}" aria-pressed="${task.done}" aria-label="${esc(task.label)}: ${task.done?'mark as outstanding':'mark as done'}">${icon(task.done?'check':'clock')}</button><span>${esc(task.label)}${task.done&&task.completedName?`<small>${esc(task.completedName)} · ${esc(lgcTime(task.completedAt))}</small>`:''}</span></li>`).join('')}</ul>`;
}
function lgcSuppliersView(){
 const list=LGC.data?.suppliers||[],meta=lgcMeta();
 const add=meta.canManageSuppliers?`<div class="lgc-toolbar"><span class="toolbar-spacer"></span><button type="button" class="btn primary" data-lgc="new-supplier">${icon('plus')}Add supplier</button></div>`:'';
 if(!list.length)return `${add}<section class="card lgc-card">${empty('No logistics suppliers yet','Add the yards and suppliers you ship from. Contact details stay in the supplier records.','buying')}</section>`;
 return `${add}<section class="card lgc-card"><div class="table-wrap lgc-table"><table><thead><tr><th scope="col">Supplier</th><th scope="col">Region</th><th scope="col">Specialties</th><th scope="col">Contact on file</th><th scope="col">Status</th>${meta.canManageSuppliers?'<th scope="col"><span class="sr-only">Actions</span></th>':''}</tr></thead><tbody>${list.map(item=>`<tr><td><strong>${esc(item.name)}</strong>${item.linkedToSource?`<small>${icon('link')}Linked to supplier record</small>`:''}</td><td>${esc(item.region||'—')}</td><td><div class="lgc-tags">${item.specialtyLabels.map(label=>`<span class="badge">${esc(label)}</span>`).join('')||'—'}</div></td><td>${item.hasContact?`<span class="lgc-yes">${icon('check')}Yes</span>`:'<span class="lgc-muted">No</span>'}</td><td><span class="lgc-sup lgc-sup-${esc(item.status)}">${esc(item.statusLabel)}</span></td>${meta.canManageSuppliers?`<td><button type="button" class="btn small" data-lgc="edit-supplier" data-id="${esc(item.id)}">Edit</button></td>`:''}</tr>`).join('')}</tbody></table></div></section>`;
}
function lgcClaimSteps(claim){
 const finalKey=claim==='rejected'?'rejected':'approved',flow=LGC_CLAIM_FLOW.map(key=>key==='approved'?finalKey:key),index=flow.indexOf(claim);
 return `<ol class="lgc-steps">${flow.map((key,i)=>`<li class="${i<index||claim==='closed'?'is-done':i===index?'is-now':''}${key==='rejected'?' is-bad':''}"><span>${esc(lgcLabel(lgcMeta().claim,key))}</span></li>`).join('')}</ol>`;
}
function lgcClaimsView(){
 const list=(LGC.data?.shipments||[]).filter(item=>item.claim&&item.claim!=='not_opened');
 if(!list.length)return `<section class="card lgc-card">${empty('No open claims','When damage is found on delivery, open a claim from the shipment editor.','disputes')}</section>`;
 return `<div class="lgc-claims">${list.map(item=>`<section class="card lgc-claim-card"><header class="lgc-task-head"><div><strong>${esc(item.reference)}</strong><small>${esc(item.partDescription||'Part not described')} · ${esc(item.carrier||'Carrier not set')}</small></div><span class="lgc-status lgc-c-${esc(item.claim)}">${esc(item.claimLabel)}</span></header>${lgcClaimSteps(item.claim)}<footer class="lgc-task-foot"><span>Insurance: ${esc(item.insuranceLabel)}</span><button type="button" class="btn small" data-lgc="open" data-id="${esc(item.id)}">Update claim</button></footer></section>`).join('')}</div>`;
}
function lgcManagerView(){
 const work=LGC.data?.workload||[],list=LGC.data?.shipments||[],exceptions=list.filter(item=>item.status==='exception'||lgcOverdue(item));
 const table=work.length?`<div class="table-wrap lgc-table"><table><thead><tr><th scope="col">Coordinator</th><th scope="col">Open shipments</th><th scope="col">Exceptions</th><th scope="col">Outstanding tasks</th></tr></thead><tbody>${work.map(row=>`<tr><td><strong>${esc(row.coordinatorName||'Unassigned')}</strong></td><td>${esc(String(row.open))}</td><td>${row.exceptions?`<span class="lgc-status lgc-s-exception">${esc(String(row.exceptions))}</span>`:'0'}</td><td>${esc(String(row.openTasks))}</td></tr>`).join('')}</tbody></table></div>`:empty('No open shipments','Workload appears here once shipments are in progress.','users');
 return `${lgcMetrics()}<div class="lgc-manager"><section class="card lgc-card"><div class="card-header"><h2>Team workload</h2><span class="badge">All coordinators</span></div>${table}</section><section class="card lgc-card"><div class="card-header"><h2>Needs attention</h2><span class="badge">${esc(String(exceptions.length))}</span></div>${exceptions.length?`<ul class="lgc-attention">${exceptions.map(item=>`<li><button type="button" class="lgc-link" data-lgc="open" data-id="${esc(item.id)}">${esc(item.reference)}</button><span>${lgcStatus(item)} ${lgcEta(item)}</span><small>${esc(item.coordinatorName||'Unassigned')}</small></li>`).join('')}</ul>`:`<div class="card-body"><p class="lgc-muted">No exceptions or overdue shipments.</p></div>`}</section></div>${lgcShipmentTable(list)}`;
}

/* ---------- editors ---------- */
function lgcOptions(list,selected){return (list||[]).map(item=>`<option value="${esc(item.key)}"${item.key===selected?' selected':''}>${esc(item.label)}</option>`).join('');}
function lgcInput(name,label,value,{max=200,type='text',wide=false,hint=''}={}){return `<label class="${wide?'lgc-wide':''}">${esc(label)}<input name="${esc(name)}" type="${type}" maxlength="${max}" value="${esc(value||'')}">${hint?`<small>${esc(hint)}</small>`:''}</label>`;}
function lgcShipmentForm(item){
 const meta=lgcMeta(),suppliers=LGC.data?.suppliers||[],coordinators=LGC.data?.coordinators||[];
 const supplierOptions=`<option value="">No supplier</option>${suppliers.map(row=>`<option value="${esc(row.id)}"${row.id===item.supplierId?' selected':''}>${esc(row.name)}</option>`).join('')}`;
 const known=coordinators.some(row=>row.id===item.coordinatorId);
 const coordinatorOptions=`<option value="">Unassigned</option>${coordinators.map(row=>`<option value="${esc(row.id)}"${row.id===item.coordinatorId?' selected':''}>${esc(row.name)}</option>`).join('')}${item.coordinatorId&&!known?`<option value="${esc(item.coordinatorId)}" selected>${esc(item.coordinatorName||'Current coordinator')}</option>`:''}`;
 const tracking=meta.canSeeTracking?lgcInput('tracking','Tracking reference',item.tracking,{max:120}):`<div class="lgc-field-note"><span>Tracking reference</span><p>${item.trackingPresent?`${icon('shield')}On file. Visible to the Shipping team.`:'Not added yet. The Shipping team adds tracking.'}</p></div>`;
 return `<form class="lgc-form" data-lgc-form="shipment" data-id="${esc(item.id)}"><div class="form-grid">
  ${lgcInput('partDescription','Part description',item.partDescription,{max:300,wide:true})}
  <label>Supplier<select name="supplierId">${supplierOptions}</select></label>
  <label>Coordinator<select name="coordinatorId">${coordinatorOptions}</select></label>
  ${lgcInput('pickupLocation','Pickup location',item.pickupLocation)}${lgcInput('destination','Destination',item.destination)}
  ${lgcInput('carrier','Carrier',item.carrier,{max:120})}${tracking}
  ${lgcInput('eta','ETA',item.eta,{type:'date',max:10})}
  <label>Shipment status<select name="status">${lgcOptions(meta.statuses,item.status)}</select></label>
  <label>Freight quote<select name="freightQuote">${lgcOptions(meta.freightQuote,item.freightQuote)}</select></label>
  <label>Insurance<select name="insurance">${lgcOptions(meta.insurance,item.insurance)}</select></label>
  <label>Damage claim<select name="claim">${lgcOptions(meta.claim,item.claim)}</select></label>
  ${lgcInput('podReference','Proof of delivery reference',item.podReference)}
  <label class="lgc-wide">Notes<textarea name="notes" maxlength="2000" rows="3">${esc(item.notes||'')}</textarea></label>
 </div><div class="lgc-form-foot"><span class="lgc-muted">Revision ${esc(String(item.revision))} · updated ${esc(lgcTime(item.updatedAt))}</span><button type="submit" class="btn primary">${icon('check')}Save shipment</button></div></form>`;
}
function lgcEditorBody(item,notice=''){
 return `<div class="drawer-body lgc-drawer">${notice}<div class="lgc-drawer-top">${lgcStatus(item)}${lgcEta(item)}<button type="button" class="btn small" data-route="records/orders?recordId=${esc(encodeURIComponent(item.orderId))}">${icon('orders')}Open order${item.orderNumber?' '+esc(item.orderNumber):''}</button></div>${lgcShipmentForm(item)}<section class="lgc-drawer-tasks"><h3>Outstanding tasks</h3>${lgcChecklist(item)}</section></div>`;
}
function lgcOpenEditor(id,notice=''){
 const item=lgcFindShipment(id);if(!item||item.summary)return;
 S.drawer={type:'logistics',id};
 drawDrawer(lgcEditorBody(item,notice),'Shipment '+item.reference);
}
function lgcRefreshEditor(id,notice=''){if(S.drawer?.type==='logistics'&&S.drawer.id===id){const item=lgcFindShipment(id);const host=$('.drawer .lgc-drawer');if(item&&host)host.outerHTML=lgcEditorBody(item,notice);}}
function lgcNewShipment(){
 S.drawer={type:'logistics-new'};
 drawDrawer(`<div class="drawer-body lgc-drawer"><p class="lgc-muted">Each shipment is linked to one existing order. The easiest way is to open the order and choose <strong>Create shipment</strong> in Buying &amp; shipping.</p><form class="lgc-form" data-lgc-form="create"><div class="form-grid">${lgcInput('orderId','Order record ID','',{wide:true,hint:'The record ID shown on the order pop-up.'})}${lgcInput('carrier','Carrier','',{max:120})}${lgcInput('eta','ETA','',{type:'date',max:10})}</div><div class="lgc-form-foot"><span></span><button type="submit" class="btn primary">${icon('plus')}Create shipment</button></div></form></div>`,'New shipment');
}
function lgcSupplierForm(item){
 const meta=lgcMeta(),chosen=new Set(item?.specialties||[]);
 return `<div class="drawer-body lgc-drawer"><form class="lgc-form" data-lgc-form="supplier" data-id="${esc(item?.id||'')}"><div class="form-grid">${lgcInput('name','Supplier name',item?.name,{max:120})}${lgcInput('region','Region',item?.region,{max:120})}<label>Status<select name="status">${lgcOptions(meta.supplierStatuses,item?.status||'active')}</select></label>${lgcInput('sourceSupplierId','Supplier record ID (optional)',item?.sourceSupplierId,{hint:'Links to the Buying & suppliers record. Contact details stay there.'})}<fieldset class="lgc-wide lgc-specialties"><legend>Specialties</legend>${(meta.specialties||[]).map(spec=>`<label class="lgc-checkbox"><input type="checkbox" name="specialties" value="${esc(spec.key)}"${chosen.has(spec.key)?' checked':''}>${esc(spec.label)}</label>`).join('')}</fieldset></div><div class="lgc-form-foot"><span class="lgc-muted">${item?'Revision '+esc(String(item.revision)):'New supplier'}</span><button type="submit" class="btn primary">${icon('check')}Save supplier</button></div></form></div>`;
}
function lgcPipelineNotice(result){
 const p=result?.pipeline;if(!p)return '';
 if(p.applied)return `<div class="alert lgc-notice">${icon('check')}<p>The order moved to Delivered and the shipping handoff step was completed.</p></div>`;
 if(p.reason==='already_delivered')return '';
 return `<div class="alert warning lgc-notice">${icon('info')}<p>${esc(p.message||'Open the order to confirm the Delivered stage.')}</p></div>`;
}

/* ---------- writes ---------- */
function lgcRequestId(){return crypto.randomUUID();}
function lgcFormChanges(form,item){
 const data=new FormData(form),changes={};
 for(const key of ['partDescription','supplierId','coordinatorId','pickupLocation','destination','carrier','tracking','eta','status','freightQuote','insurance','claim','podReference','notes']){
  if(!data.has(key))continue;const value=String(data.get(key)??'');
  const before=key==='tracking'?String(item.tracking??''):String(item[key]??'');
  if(value.trim()!==before.trim())changes[key]=value;
 }
 return changes;
}
function lgcShown(epoch){return epoch===LGC.epoch&&typeof S==='object'&&typeof S.route==='string'&&S.route.startsWith('logistics/');}
async function lgcSend(path,body){
 // One logistics write at a time. A second one is refused out loud, never dropped silently.
 if(LGC.busy){toast('Another logistics change is still saving. Try again in a moment.',true);return null;}
 LGC.busy=true;const epoch=LGC.epoch;
 try{return await api(path,{method:'POST',body});}
 catch(error){
  toast(error.message||'The change could not be saved.',true);
  // Reload the latest shipments only while the Control Center is still the page on screen.
  if(/changed|Reload/i.test(error.message||'')&&lgcShown(epoch)){const edits=lgcCaptureEdits();await lgcLoad().catch(()=>null);if(lgcShown(epoch)){lgcDraw();lgcRestoreEditor(edits);}}
  return null;
 }
 finally{LGC.busy=false;}
}
/** Unsaved values in an open shipment editor: only the fields the user changed from the shipment as loaded. */
function lgcCaptureEdits(){
 if(S.drawer?.type!=='logistics')return null;const id=S.drawer.id,form=document.querySelector('.drawer form[data-lgc-form="shipment"]'),item=lgcFindShipment(id);
 if(!form||!item||form.dataset.id!==id)return null;
 const active=document.activeElement,focus=active&&form.closest('.drawer')?.contains(active)?(active.name?`[name="${active.name}"]`:active.dataset?.task?`[data-lgc="task"][data-task="${active.dataset.task}"]`:null):null;
 return {id,changes:lgcFormChanges(form,item),focus};
}
/** Redraws the open editor from the latest shipment and puts the user's unsaved field values back. */
function lgcRestoreEditor(edits,notice=''){
 if(!edits||S.drawer?.type!=='logistics'||S.drawer.id!==edits.id)return;
 lgcRefreshEditor(edits.id,notice);
 const form=document.querySelector('.drawer form[data-lgc-form="shipment"]');if(!form)return;
 for(const [name,value] of Object.entries(edits.changes||{})){const field=form.elements?.namedItem?.(name);if(field&&'value' in field)field.value=value;}
 if(edits.focus)document.querySelector('.drawer '+edits.focus)?.focus?.();
}
async function lgcSaveShipment(form){
 const id=form.dataset.id,item=lgcFindShipment(id);if(!item)return;
 const changes=lgcFormChanges(form,item);if(!Object.keys(changes).length){toast('Nothing changed.');return;}
 const button=form.querySelector('[type="submit"]');if(button)button.disabled=true;
 const result=await lgcSend('/api/logistics/shipments',{action:'update',requestId:lgcRequestId(),shipmentId:id,expectedRevision:item.revision,changes});
 if(button)button.disabled=false;if(!result)return;
 await lgcAfterWrite(result,id);
 toast('Shipment '+item.reference+' saved.');
}
async function lgcAfterWrite(result,id,{keepEdits=false}={}){
 const epoch=LGC.epoch,edits=keepEdits?lgcCaptureEdits():null;
 try{await lgcLoad();}catch{}
 if(result?.shipment?.orderId)LGC.portal.delete(result.shipment.orderId);
 if(!lgcShown(epoch))return;
 lgcDraw();
 if(id&&S.drawer?.type==='logistics'&&S.drawer.id===id){if(edits&&edits.id===id)lgcRestoreEditor(edits,lgcPipelineNotice(result));else lgcRefreshEditor(id,lgcPipelineNotice(result));}
}
async function lgcToggleTask(button){
 const id=button.dataset.id,item=lgcFindShipment(id);if(!item)return;
 button.disabled=true;
 const result=await lgcSend('/api/logistics/shipments',{action:'set_task',requestId:lgcRequestId(),shipmentId:id,expectedRevision:item.revision,task:button.dataset.task,done:button.dataset.done==='1'});
 button.disabled=false;if(result)await lgcAfterWrite(result,id,{keepEdits:true});
}
async function lgcCreateShipment(orderId,extra={}){
 const result=await lgcSend('/api/logistics/shipments',{action:'create',requestId:lgcRequestId(),orderId,...(Object.keys(extra).length?{changes:extra}:{})});
 if(!result?.shipment)return null;
 LGC.portal.delete(orderId);toast('Shipment '+result.shipment.reference+' created.');
 navigate('logistics/shipments?shipment='+encodeURIComponent(result.shipment.id));
 return result;
}
async function lgcSaveSupplier(form){
 const id=form.dataset.id,item=(LGC.data?.suppliers||[]).find(row=>row.id===id)||null,data=new FormData(form);
 const changes={name:String(data.get('name')||''),region:String(data.get('region')||''),status:String(data.get('status')||'active'),specialties:data.getAll('specialties').map(String)};
 const source=String(data.get('sourceSupplierId')||'').trim();if(!item&&source||item&&source!==(item.sourceSupplierId||''))changes.sourceSupplierId=source;
 if(item){for(const key of ['name','region','status'])if(changes[key]===item[key])delete changes[key];if(JSON.stringify([...changes.specialties].sort())===JSON.stringify([...item.specialties].sort()))delete changes.specialties;if(!Object.keys(changes).length){toast('Nothing changed.');return;}}
 const result=await lgcSend('/api/logistics/suppliers',item?{action:'update',requestId:lgcRequestId(),supplierId:id,expectedRevision:item.revision,changes}:{action:'create',requestId:lgcRequestId(),changes});
 if(!result)return;closeDrawer();toast('Supplier '+result.supplier.name+' saved.');await lgcAfterWrite(result,null);
}

/* ---------- record pop-up card ---------- */
function lgcPortalBody(data){
 if(!data)return `<div class="loading"><span class="spinner"></span>Checking shipment…</div>`;
 if(data.error)return `<p class="lgc-muted">${esc(data.error)}</p>`;
 if(data.ready===false)return `<p class="lgc-muted">${icon('database')}Logistics storage is not set up yet.</p>`;
 const item=data.shipment;
 if(item){
  const detail=item.summary?'':`<span>${esc(item.carrier||'Carrier not set')}</span><span>${esc(String(item.openTasks))} task${item.openTasks===1?'':'s'} open</span>`;
  const open=data.meta?.canEdit?`<button type="button" class="btn small" data-lgc="portal-open" data-id="${esc(item.id)}">${icon('arrow')}Open shipment</button>`:'';
  return `<div class="lgc-portal-row"><strong>${esc(item.reference)}</strong>${lgcStatus(item)}<span>ETA ${esc(lgcDate(item.eta))}</span>${detail}${open}</div>`;
 }
 return data.canCreate?`<div class="lgc-portal-row"><span class="lgc-muted">No shipment yet for this order.</span><button type="button" class="btn small primary" data-lgc="portal-create" data-order="${esc(data.orderId)}">${icon('plus')}Create shipment</button></div>`:'<p class="lgc-muted">No shipment yet for this order.</p>';
}
async function lgcFillPortal(orderId){
 const cached=LGC.portal.get(orderId);if(cached?.pending)return;
 LGC.portal.set(orderId,{pending:true,at:Date.now(),data:cached?.data||null});
 let data;try{data=await api('/api/logistics/orders/'+encodeURIComponent(orderId),{quiet:true});}catch(error){data={error:'Shipment details could not be loaded.'};}
 LGC.portal.set(orderId,{pending:false,at:Date.now(),data});
 document.querySelectorAll('.lgc-portal[data-lgc-order]').forEach(el=>{if(el.dataset.lgcOrder===orderId)el.querySelector('.lgc-portal-body').innerHTML=lgcPortalBody(data);});
}
/** Shipment card for an order's Buying & shipping portal. */
function logisticsPortalCard(row){
 const orderId=row&&typeof row.id==='string'?row.id:row&&row.id!=null?String(row.id):'';if(!orderId||!S.user)return '';
 lgcBind();
 const cached=LGC.portal.get(orderId),fresh=cached&&!cached.pending&&Date.now()-cached.at<20000;
 if(!fresh)setTimeout(()=>lgcFillPortal(orderId),0);
 return `<section class="lgc-portal" data-lgc-order="${esc(orderId)}"><h3>${icon('orders')}Shipment</h3><div class="lgc-portal-body">${lgcPortalBody(cached?.data)}</div></section>`;
}

/* ---------- events ---------- */
function lgcBind(){
 if(LGC.bound)return;LGC.bound=true;
 document.addEventListener('click',async event=>{
  const target=event.target instanceof Element?event.target.closest('[data-lgc]'):null;if(!target)return;
  const action=target.dataset.lgc;
  if(action==='filter'){LGC.filter=target.dataset.key||'all';lgcDraw();return;}
  if(action==='open'){lgcOpenEditor(target.dataset.id);return;}
  if(action==='task'){await lgcToggleTask(target);return;}
  if(action==='new-shipment'){lgcNewShipment();return;}
  if(action==='new-supplier'){S.drawer={type:'logistics-supplier'};drawDrawer(lgcSupplierForm(null),'Add supplier');return;}
  if(action==='edit-supplier'){const item=(LGC.data?.suppliers||[]).find(row=>row.id===target.dataset.id);if(item){S.drawer={type:'logistics-supplier',id:item.id};drawDrawer(lgcSupplierForm(item),'Edit supplier');}return;}
  if(action==='portal-open'){navigate('logistics/shipments?shipment='+encodeURIComponent(target.dataset.id));return;}
  if(action==='portal-create'){target.disabled=true;const done=await lgcCreateShipment(target.dataset.order);if(!done)target.disabled=false;}
 });
 document.addEventListener('keydown',event=>{if((event.key==='Enter'||event.key===' ')&&event.target instanceof Element&&event.target.matches('tr[data-lgc="open"]')){event.preventDefault();lgcOpenEditor(event.target.dataset.id);}});
 document.addEventListener('input',event=>{if(event.target instanceof Element&&event.target.matches('[data-lgc-search]')){LGC.search=event.target.value;const host=$('[data-lgc-results]');if(host)host.innerHTML=lgcShipmentTable(lgcFiltered());}});
 document.addEventListener('change',async event=>{if(event.target instanceof Element&&event.target.matches('[data-lgc-scope]')){LGC.scope=event.target.value==='mine'?'mine':'all';try{await lgcLoad();lgcDraw();}catch(error){toast(error.message,true);}}});
 document.addEventListener('submit',async event=>{
  const form=event.target instanceof Element?event.target.closest('[data-lgc-form]'):null;if(!form)return;event.preventDefault();
  const kind=form.dataset.lgcForm;
  if(kind==='shipment')await lgcSaveShipment(form);
  else if(kind==='supplier')await lgcSaveSupplier(form);
  else if(kind==='create'){const data=new FormData(form),orderId=String(data.get('orderId')||'').trim();if(!orderId){toast('Enter the order record ID.',true);return;}const extra={};for(const key of ['carrier','eta']){const value=String(data.get(key)||'').trim();if(value)extra[key]=value;}await lgcCreateShipment(orderId,extra);}
 });
}

/* ---------- routing hooks (wrap the shell's router without editing it) ---------- */
const lgcBaseNormalizeRoute=normalizeRoute,lgcBaseBuildNav=buildNav,lgcBaseNavigate=navigate,lgcBaseRenderRoute=renderRoute;
normalizeRoute=function(route){const {path,query}=splitRoute(route);if(path==='logistics')return 'logistics/shipments'+(query?'?'+query:'');if(/^logistics\/(shipments|tasks|suppliers|claims|manager)$/.test(path))return path+(query?'?'+query:'');return lgcBaseNormalizeRoute(route);};
buildNav=function(){
 const result=lgcBaseBuildNav.apply(this,arguments);const nav=$('#primary-nav');
 const inner=String(nav?.innerHTML||'');
 if(nav&&S.user&&!inner.includes('data-route="logistics/shipments"')){
  // Place Logistics right after Buying & Support when it is shown, otherwise at the end of the list.
  const html=`<button type="button" class="nav-item" data-route="logistics/shipments">${icon('orders')}Logistics</button>`,at=inner.indexOf('data-route="collaboration/queues"'),end=at<0?-1:inner.indexOf('</button>',at);
  nav.innerHTML=end<0?inner+html:inner.slice(0,end+9)+html+inner.slice(end+9);
 }
 return result;
};
navigate=function(route,options){
 const result=lgcBaseNavigate.call(this,route,options),{path}=splitRoute(S.route);
 if(path.startsWith('logistics/')){const key=path.split('/')[1],crumb=$('#breadcrumb-current');if(crumb)crumb.textContent='Logistics · '+(LGC_VIEWS.find(([view])=>view===key)?.[1]||'Shipments');$$('#primary-nav [data-route="logistics/shipments"]').forEach(el=>{el.classList.add('active');el.setAttribute('aria-current','page');});}
 return result;
};
renderRoute=async function(options={}){
 const {path,query}=splitRoute(S.route),[type,key]=path.split('/');
 if(type!=='logistics'){pauseLogisticsView();return lgcBaseRenderRoute.call(this,options);}
 const request=++S.request;

 // The same pause hooks the shell's router runs for every workspace that is not shown.
 if(typeof pauseChatWorkspaceView==='function')pauseChatWorkspaceView();if(typeof pauseCrmView==='function')pauseCrmView();if(typeof pauseCollaborationView==='function')pauseCollaborationView();if(typeof clearTeamPresenceView==='function')clearTeamPresenceView();if(typeof pauseReviewsWorkspaceView==='function')pauseReviewsWorkspaceView();if(typeof pauseInventoryView==='function')pauseInventoryView();
 if(!options?.silent)$('#page').innerHTML='<div class="loading"><span class="spinner"></span>Loading workspace…</div>';
 try{await renderLogisticsWorkspace({view:key,params:new URLSearchParams(query),requestId:request});}
 catch(error){if(request===S.request&&S.user)$('#page').innerHTML=pageHeader('Workspace unavailable','The logistics view did not load.')+errorPanel(companyText(error.message));}
};
