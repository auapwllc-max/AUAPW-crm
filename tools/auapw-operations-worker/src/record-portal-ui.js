/* Record portal: tapping a lead or order, or new work arriving, opens one pop-up with a hero card and four
   portals on a single page: Sales agent, Invoice, Customer & support, Buying & shipping. It reads the record,
   pipeline and collaboration data already loaded for the record view and reuses their actions; the only write
   it adds is the portal-view activity event. The classic record panel stays one click away ("Full record"). */
const RPORT={lastAuto:0,autoGapMs:60000,autoKey:null};
const RPORT_MODULES=['leads','orders'];
const RPORT_TABS=[['sales','Sales agent','sales'],['invoice','Invoice','note'],['customer','Customer & support','support'],['fulfilment','Buying & shipping','buying']];
const RPORT_TEAM_TAB={sales:'sales',support:'customer',buying:'fulfilment',shipping:'fulfilment'};
const RPORT_PREF='auapw.recordPortal.autoOpen';
const RPORT_FIELDS={
 invoice:[['order_number','Order number'],['payment_status','Payment status'],['payment_method','Payment method'],['subtotal_cents','Subtotal'],['shipping_cents','Shipping'],['tax_cents','Tax'],['total_cents','Total'],['refunded_cents','Refunded'],['paid_at','Paid'],['expires_at','Payment link expires'],['created_at','Created']],
 leadContact:[['name','Name'],['email','Email'],['phone','Phone'],['zip','Delivery ZIP'],['source','Source']],
 orderContact:[['customer_name','Customer'],['email','Email'],['phone','Phone'],['ship_name','Ship to'],['ship_city','City'],['ship_region','State / region'],['ship_postal','Postal code'],['ship_country','Country']],
 shipping:[['status','Order status'],['ship_zone','Shipping zone'],['tracking_carrier','Carrier'],['fit_confirmed_at','Fitment confirmed'],['shipped_at','Shipped'],['delivered_at','Delivered']]
};
function recordPortalEligible(state){return !!state&&state.type==='record'&&RPORT_MODULES.includes(state.module);}
function recordPortalBackButton(state){return recordPortalEligible(state)&&state.portal==='full'?`<button type="button" class="btn small rport-back" data-rport-action="portals">${icon('grid')}Back to the 4 portals</button>`:'';}
function rportAutoPref(){try{return localStorage.getItem(RPORT_PREF)==='off'?'off':'on';}catch{return 'on';}}
function rportSetAutoPref(on){try{on?localStorage.removeItem(RPORT_PREF):localStorage.setItem(RPORT_PREF,'off');}catch{}}
function rportPartKind(row){const text=[row.part_description,row.part_type,row.category,row.part_other,row.vehicle_note].filter(Boolean).join(' ').toLowerCase();return /transmission|gearbox|transaxle|transfer case|differential/.test(text)?'transmission':/engine|motor|cylinder|long block|short block/.test(text)?'engine':'part';}
function rportGearPath(cx,cy,r,teeth){let d='';for(let i=0;i<teeth*2;i++){const a=Math.PI*i/teeth,rad=i%2?r:r+5,x=cx+rad*Math.cos(a),y=cy+rad*Math.sin(a);d+=(i?'L':'M')+x.toFixed(1)+' '+y.toFixed(1);}return d+'Z';}
function rportArt(kind){
 const gear=(cx,cy,r,teeth,cls)=>`<g class="rport-art-gear ${cls}"><path class="body" d="${rportGearPath(cx,cy,r,teeth)}"/><circle cx="${cx}" cy="${cy}" r="${(r/3).toFixed(1)}"/></g>`;
 const art={
  engine:`<path class="body" d="M30 40h96v46H30z"/>${[0,1,2,3].map(i=>`<rect class="rport-art-piston p${i%2}" x="${36+i*22}" y="22" width="16" height="20" rx="3"/>`).join('')}<rect class="body" x="32" y="14" width="92" height="8" rx="4"/><circle cx="18" cy="70" r="12"/><circle cx="18" cy="70" r="4"/><path d="M18 58L36 42M18 82L36 84M44 86h68l-6 12H50zM126 50h16M126 61h20M126 72h16"/>`,
  transmission:`<path class="body" d="M18 28L54 20v76l-36-8z"/><rect class="body" x="54" y="34" width="66" height="46" rx="8"/><rect class="body" x="120" y="48" width="22" height="18" rx="4"/><path d="M142 57h14M70 34v46M87 34v46M104 34v46M62 80h50l-4 10H66z"/>${gear(36,58,10,9,'cw')}`,
  part:`${gear(62,56,24,12,'cw')}${gear(112,44,14,9,'ccw')}<path d="M20 96h124"/>`
 };
 return `<svg class="rport-art is-${kind}" viewBox="0 0 160 110" role="img" aria-label="${esc(kind==='part'?'Auto part':human(kind))}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${art[kind]||art.part}</svg>`;
}
function rportValue(state){
 const row=state.data?.record||{},hint=state.pipeline?.view?.suggestion?.priceHint;
 if(state.module==='orders'&&row.total_cents!==undefined&&row.total_cents!==null&&row.total_cents!=='')return {label:'Order total',text:pipeMoney(row.total_cents,row.currency||'USD')};
 if(state.module==='leads'&&hint?.available)return {label:'Price guide',text:`${pipeMoney(hint.lowCents,hint.currency)} – ${pipeMoney(hint.highCents,hint.currency)}`};
 return null;
}
function rportHero(state){
 const row=state.data?.record||{},view=state.pipeline?.view,module=state.module;
 const vehicle=[row.year,row.make,row.model].filter(Boolean).join(' ');
 const part=row.part_description||row.part_type||row.part_other||row.category||'';
 const description=module==='orders'?[row.order_number?'Order '+row.order_number:'',row.vehicle_note||''].filter(Boolean).join(' · '):[part,vehicle?'for '+vehicle:''].filter(Boolean).join(' ');
 const value=rportValue(state),selected=new Set(view?.tags?.selected||[]);
 const chips=[view?`<span class="rport-chip is-stage">${esc(view.stage.label)}</span>`:'',view?`<span class="rport-chip">${icon('users')}${esc(view.ownerTeamLabel)} team</span>`:'',row.status&&String(row.status).toLowerCase()!==String(view?.stage?.label||'').toLowerCase()?badge(row.status):'',module==='orders'&&row.payment_status?badge(row.payment_status):'',...(view?.tags?.options||[]).filter(tag=>selected.has(tag.key)).map(tag=>`<span class="rport-chip is-tag">${icon('check')}${esc(tag.label)}</span>`)].filter(Boolean).join('');
 return `<section class="rport-hero" aria-label="Record summary"><div class="rport-hero-copy"><div class="rport-kicker">${esc(module==='orders'?'Order':'Sales lead')} · <span class="mono">${esc(state.id)}</span>${state.portalAuto?' · new work for you':''}</div><h2 id="rport-title">${esc(recordTitle(row,module))}</h2>${value?`<p class="rport-value"><small>${esc(value.label)}</small>${esc(value.text)}</p>`:''}${description?`<p class="rport-desc">${esc(description)}</p>`:''}${chips?`<div class="rport-chips">${chips}</div>`:''}${rportActions(state,row)}</div><div class="rport-hero-art" aria-hidden="false">${rportArt(rportPartKind(row))}</div></section>`;
}
function rportTabs(state){
 return `<div class="rport-tabs-row"><div class="rport-tabs" role="tablist" aria-label="Record portals">${RPORT_TABS.map(([key,label,glyph])=>`<button type="button" class="rport-tab ${state.portal===key?'active':''}" role="tab" id="rport-tab-${key}" aria-controls="rport-panel" aria-selected="${state.portal===key}" tabindex="${state.portal===key?0:-1}" data-rport-tab="${key}">${icon(glyph)}<span>${esc(label)}</span></button>`).join('')}</div><button type="button" class="btn small rport-full" data-rport-action="full" data-tab="overview">${icon('columns')}Full record</button></div>`;
}
function rportFields(row,fields){
 const shown=fields.filter(([key])=>Object.hasOwn(row,key));
 if(!shown.length)return '';
 const value=key=>/_cents$/.test(key)?(row[key]===null||row[key]===undefined||row[key]===''?'<span class="muted">—</span>':esc(pipeMoney(row[key],row.currency||'USD'))):cell(row,{key});
 return `<dl class="detail-grid rport-fields">${shown.map(([key,label])=>`<div class="detail-field"><dt>${esc(label)}</dt><dd>${value(key)}</dd></div>`).join('')}</dl>`;
}
function rportStep(view,team){
 const step=(view.chain?.steps||[]).find(item=>item.team===team);if(!step)return '';
 const active=view.chain?.active===team,tone=step.status==='done'?'good':['assigned','queued'].includes(step.status)?'warn':'';
 const who=step.assignedName&&step.status!=='waiting'?step.assignedName:active?'Queued for the team':'';
 return `<div class="rport-step is-${esc(step.status)}${active?' is-active':''}"><div><strong>${esc(step.teamLabel||pipeTeam(team))}</strong>${who?`<small>${esc(who)}</small>`:''}</div><span class="badge ${tone}">${esc(PIPE_STATUS[step.status]||human(step.status))}</span>${active&&view.permissions?.canAdvance?`<button type="button" class="btn small primary" data-pipeline-action="advance">${icon('check')}Mark ${esc(pipeTeam(team))} step done</button>`:''}</div>`;
}
function rportChainHint(view){return view.chain?.started?'':`<p class="pipe-muted rport-hint">${view.module==='orders'?'The handoff chain starts when the order is paid.':'The handoff chain starts when the lead is won.'}</p>`;}
function rportCard(title,body,extra=''){return body?`<section class="pipe-card rport-card${extra}"><h3>${esc(title)}</h3>${body}</section>`:'';}
function rportActions(state,row){
 const parts=[typeof crmRecordActions==='function'?crmRecordActions(state.module,row):'',typeof chatRecordAction==='function'?chatRecordAction(state.module,row):'',typeof collaborationRecordButton==='function'?collaborationRecordButton(state.module,row):''].filter(Boolean).join('');
 return parts?`<div class="row wrap pipe-actions rport-actions">${parts}</div>`:'';
}
function rportPanel(state){
 const row=state.data?.record||{},view=state.pipeline?.view,module=state.module,portal=state.portal;
 if(!view)return typeof pipelineRecordHTML==='function'?pipelineRecordHTML(state):'';
 const precheck=state.pipeline?.precheck?pipePrecheckHTML(state.pipeline.precheck):'';
 const selected=new Set(view.tags?.selected||[]);
 if(portal==='sales'){
  const quote=typeof pipelineTabBody==='function'?pipelineTabBody(state,'quote'):'';
  return `${pipeStageBar(view)}${precheck}<div class="pipe-grid">${pipeAssignCard(view,state)}<div class="rport-quote">${quote}</div></div>${pipeTagsHTML(view,state)}${rportWorkTools(state)}`;
 }
 if(portal==='invoice'){
  if(module==='orders'){
   const fields=rportFields(row,RPORT_FIELDS.invoice);
   const cost=typeof orderCostButton==='function'?orderCostButton(module,row):'';
   return `${precheck}${rportCard('Invoice and payment',fields||'<p class="pipe-muted">No invoice fields are recorded on this order.</p>')}<p class="pipe-muted rport-note">${icon('shield')}Payment details are read from the order system and are not changed here.</p>${cost}`;
  }
  const quote=typeof pipelineTabBody==='function'?pipelineTabBody(state,'quote'):'';
  return `${precheck}<div class="rport-status-row"><span class="rport-flag ${selected.has('quote_sent')?'is-on':''}">${icon(selected.has('quote_sent')?'check':'clock')}Quote ${selected.has('quote_sent')?'sent':'not sent yet'}</span><span class="rport-flag ${selected.has('payment_link_sent')?'is-on':''}">${icon(selected.has('payment_link_sent')?'check':'clock')}Payment link ${selected.has('payment_link_sent')?'sent':'not sent yet'}</span></div>${quote}<p class="pipe-muted rport-note">${icon('info')}An invoice is created when this lead becomes a paid order.</p>`;
 }
 if(portal==='customer'){
  const contact=rportFields(row,module==='orders'?RPORT_FIELDS.orderContact:RPORT_FIELDS.leadContact);
  const acts=state.data?.activity?.rows||state.data?.activity||[];
  const related=state.data?.related?.length&&typeof relatedHTML==='function'?relatedHTML(state.data.related):'';
  return `${precheck}<div class="pipe-grid">${rportCard('Customer',contact||'<p class="pipe-muted">No contact details are shown for your access.</p>')}${rportCard('Support step',rportStep(view,'support')+rportChainHint(view))}</div>${related}<section class="detail-section"><h3>Recent activity</h3>${acts.length?timeline(acts.slice(0,6)):empty('No recorded activity','Record openings, notes and handoffs will appear here.','activity')}</section>`;
 }
 const hasTracking=module==='orders'&&(String(row.tracking_number||'').trim()!==''||selected.has('tracking_added'));
 const missing=(view.suggestion?.missing||[]).filter(item=>/tracking|address|zip|postal/i.test(item));
 const tracking=module==='orders'?`<div class="rport-status-row"><span class="rport-flag ${hasTracking?'is-on':''}">${icon(hasTracking?'check':'clock')}Tracking ${hasTracking?'added':'not added yet'}</span>${missing.map(item=>`<span class="rport-flag is-warn">${icon('info')}${esc(item)}</span>`).join('')}</div>${rportFields(row,RPORT_FIELDS.shipping)}`:`<p class="pipe-muted">Buying and shipping begin after the lead is won and the order is paid.</p>`;
 return `${precheck}<div class="pipe-grid">${rportCard('Buying',rportStep(view,'buying'))}${rportCard('Shipping',rportStep(view,'shipping'))}</div>${rportChainHint(view)}${rportCard(module==='orders'?'Delivery and tracking':'Fulfilment',tracking)}${module==='orders'&&typeof logisticsPortalCard==='function'?logisticsPortalCard(row):''}${rportWorkTools(state)}`;
}
/** Call-back reminder and Car-Part.com prices from the pipeline module, on the Sales and Buying tabs. */
function rportWorkTools(state){return typeof pipeReminderHTML==='function'&&typeof pipePricesHTML==='function'?`<div class="pipe-grid rport-tools">${pipeReminderHTML(state)}${pipePricesHTML(state)}</div>`:'';}
function rportAside(state){
 const view=state.pipeline?.view;
 const body=view?pipeSuggestionHTML(view.suggestion):`<div class="loading"><span class="spinner"></span>Preparing suggestions…</div>`;
 return `<aside class="rport-ai" aria-label="AUAPW assistant">${body}<button type="button" class="btn small rport-ask" data-rport-action="full" data-tab="ai">${icon('ai')}Ask the AUAPW assistant</button></aside>`;
}
function rportFoot(state){
 const auto=rportAutoPref()==='on';
 return `<footer class="drawer-footer rport-foot"><span>${icon('shield')}${state.openRecorded?'This record view and the portals you open are recorded in the admin activity report.':'The server did not confirm that this record view was logged.'}</span><button type="button" class="link-button rport-auto" data-rport-action="auto" aria-pressed="${auto}">Auto-open new work: ${auto?'On':'Off'}</button></footer>`;
}
/** Escapes a value for a CSS selector; data values can contain quotes or backslashes. */
function rportCss(value){const text=String(value??'');return typeof CSS!=='undefined'&&typeof CSS.escape==='function'?CSS.escape(text):text.replace(/[^A-Za-z0-9_-]/g,c=>'\\'+c);}
function rportFocusKey(element){
 for(const name of ['rportTab','rportAction','pipelineAction'])if(element.dataset?.[name]){const attr=name.replace(/[A-Z]/g,c=>'-'+c.toLowerCase());const extra=element.dataset.stage?`[data-stage="${rportCss(element.dataset.stage)}"]`:element.dataset.tag?`[data-tag="${rportCss(element.dataset.tag)}"]`:element.dataset.tab?`[data-tab="${rportCss(element.dataset.tab)}"]`:'';return `[data-${attr}="${rportCss(element.dataset[name])}"]${extra}`;}
 return element.id?'#'+rportCss(element.id):null;
}
function rportDraw(state,html){
 const host=document.querySelector('#drawer-host');if(!host)return;
 const active=document.activeElement,key=active&&host.contains(active)?rportFocusKey(active):null;
 const scroll=host.querySelector('.rport-scroll')?.scrollTop||0,first=!state.portalDrawn;
 host.innerHTML=`<div class="overlay rport-overlay" id="drawer-overlay"><section class="drawer record-portal" role="dialog" aria-modal="true" aria-labelledby="rport-title">${html}</section></div>`;
 state.portalDrawn=true;document.body.style.overflow='hidden';
 host.querySelector('#drawer-overlay')?.addEventListener('click',event=>{if(event.target.id==='drawer-overlay')closeDrawer();});
 const dialog=host.querySelector('.record-portal');if(!dialog)return;
 dialog.addEventListener('click',event=>{const tab=event.target.closest('[data-rport-tab]');if(tab){recordPortalSelect(tab.dataset.rportTab,{focus:true});return;}const action=event.target.closest('[data-rport-action]');if(action)recordPortalAction(action);});
 dialog.addEventListener('keydown',event=>{if(!event.target.closest('[data-rport-tab]')||!['ArrowLeft','ArrowRight','Home','End'].includes(event.key))return;event.preventDefault();const keys=RPORT_TABS.map(([k])=>k),at=Math.max(0,keys.indexOf(state.portal));recordPortalSelect(event.key==='Home'?keys[0]:event.key==='End'?keys[keys.length-1]:keys[(at+(event.key==='ArrowRight'?1:keys.length-1))%keys.length],{focus:true});});
 const scroller=host.querySelector('.rport-scroll');if(scroller)scroller.scrollTop=scroll;
 const target=(key&&host.querySelector(key))||(first?host.querySelector('[data-action="close-drawer"]'):null);target?.focus?.();
}
function recordPortalLoading(state){
 if(!recordPortalEligible(state))return false;
 rportDraw(state,`<header class="rport-top"><span class="rport-kicker">${esc(state.module==='orders'?'Order':'Sales lead')} · <span class="mono">${esc(state.id)}</span></span><button class="icon-btn" data-action="close-drawer" aria-label="Close record">${icon('close')}</button></header><div class="rport-scroll"><h2 id="rport-title" class="sr-only">Opening record</h2><div class="loading rport-loading"><span class="spinner"></span>Opening record…</div></div>`);
 return true;
}
function recordPortalRender(state){
 if(!recordPortalEligible(state)||!state.data||state.portal==='full')return false;
 const view=state.pipeline?.view;
 if(!state.portal)state.portal='sales';
 if(!state.portalAutoChecked){state.portalAutoChecked=true;if(RPORT.autoKey===state.module+':'+state.id){state.portalAuto=true;RPORT.autoKey=null;}}
 if(view&&!state.portalChosen&&!state.portalTeamApplied){state.portalTeamApplied=true;state.portal=RPORT_TEAM_TAB[view.ownerTeam]||state.portal;}
 state.tab='overview';
 rportDraw(state,`<header class="rport-top"><span class="rport-kicker">${icon(state.module==='orders'?'orders':'leads')}${esc(state.module==='orders'?'Order record':'Lead record')}</span><div class="row"><button type="button" class="icon-btn" data-action="close-drawer" aria-label="Close record">${icon('close')}</button></div></header><div class="rport-scroll">${rportHero(state)}${rportTabs(state)}<div class="rport-layout"><div class="rport-panel" id="rport-panel" role="tabpanel" aria-labelledby="rport-tab-${esc(state.portal)}" tabindex="0">${rportPanel(state)}</div>${rportAside(state)}</div></div>${rportFoot(state)}`);
 if(view||state.pipeline?.loading===false)rportLogPortal(state);
 return true;
}
function rportLogPortal(state){
 const portal=state.portal;if(!state.viewId||!RPORT_TABS.some(([key])=>key===portal))return;
 state.portalLogged ||= new Set();if(state.portalLogged.has(portal))return;state.portalLogged.add(portal);
 api('/api/activity',{method:'POST',body:{action:'portal',module:state.module,recordId:state.id,viewId:state.viewId,portal},quiet:true}).catch(()=>state.portalLogged?.delete(portal));
}
function recordPortalSelect(portal,{focus=false}={}){
 const state=S.drawer;if(!recordPortalEligible(state)||!RPORT_TABS.some(([key])=>key===portal))return;
 state.portal=portal;state.portalChosen=true;renderRecordDrawer();
 if(focus)document.querySelector(`[data-rport-tab="${portal}"]`)?.focus();
}
function recordPortalAction(element){
 const state=S.drawer;if(!recordPortalEligible(state))return;
 const action=element.dataset.rportAction;
 if(action==='full'){state.portalLast=state.portal==='full'?state.portalLast:state.portal;state.portal='full';state.tab=recordTabList(state.module).some(([key])=>key===element.dataset.tab)?element.dataset.tab:'overview';state.portalDrawn=false;renderRecordDrawer();return;}
 if(action==='portals'){if(typeof captureRecordDrafts==='function')captureRecordDrafts(state);state.portal=state.portalLast||'sales';state.portalDrawn=false;renderRecordDrawer();return;}
 if(action==='auto'){const on=rportAutoPref()!=='on';rportSetAutoPref(on);toast(on?'New leads and orders will open automatically.':'New leads and orders will show a notice instead of opening.');renderRecordDrawer();}
}
/* New-work alerts: open the pop-up straight away only when it cannot interrupt anything. */
function recordPortalAutoOpenAllowed(){
 if(!S.user||document.hidden||S.drawer)return false;
 if(document.querySelector('#modal-host')?.children.length)return false;
 const element=document.activeElement;if(element&&(/^(INPUT|TEXTAREA|SELECT)$/.test(element.tagName)||element.isContentEditable))return false;
 if(rportAutoPref()==='off'||(typeof oversightMuted==='function'&&oversightMuted()))return false;
 return Date.now()-RPORT.lastAuto>=RPORT.autoGapMs;
}
function rportOfferToast(item){
 const host=document.querySelector('#toasts');if(!host)return;
 const el=document.createElement('div');el.className='toast rport-toast';el.setAttribute('role','status');
 const text=document.createElement('span');text.textContent=String(item.title||'New work arrived.').slice(0,120);
 const open=document.createElement('button');open.type='button';open.className='btn small primary';open.textContent='Open';
 open.addEventListener('click',()=>{el.remove();openRecord(item.module,item.recordId);});
 const dismiss=document.createElement('button');dismiss.type='button';dismiss.className='icon-btn';dismiss.setAttribute('aria-label','Dismiss');dismiss.innerHTML=icon('close');dismiss.addEventListener('click',()=>el.remove());
 el.append(text,open,dismiss);host.append(el);setTimeout(()=>el.remove(),15000);
}
function recordPortalAlerts(items){
 const work=(items||[]).filter(item=>item&&RPORT_MODULES.includes(item.module)&&['lead','order','handoff'].includes(item.kind)&&typeof item.recordId==='string'&&item.recordId);
 if(!work.length)return null;
 const item=work[work.length-1];
 if(recordPortalAutoOpenAllowed()){RPORT.lastAuto=Date.now();RPORT.autoKey=item.module+':'+item.recordId;openRecord(item.module,item.recordId);return item.key;}
 rportOfferToast(item);return item.key;
}
/* The classic record drawer (the "full" portal view) is drawn by the shell, outside .record-portal,
 * so its "Back to the 4 portals" button needs a document-level handler. */
if(typeof document!=='undefined'&&typeof document.addEventListener==='function')document.addEventListener('click',event=>{
 const target=typeof event?.target?.closest==='function'?event.target.closest('[data-rport-action]'):null;
 if(!target||target.closest('.record-portal'))return;
 event.preventDefault();recordPortalAction(target);
});
