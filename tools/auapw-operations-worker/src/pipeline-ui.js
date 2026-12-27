/* Record pipeline: clickable stage bar, assigned-to card with presence, tags, the handoff chain,
   stage pre-checks and the AI suggestion card inside the lead and order record view. */
const PIPE={epoch:0,pending:new Set(),timers:new Set()};
const PIPE_MODULES=['leads','orders'];
const PIPE_TABS=[['overview','Overview'],['activity','Activity'],['emails','Emails'],['quote','Quote'],['ai','AUAPW assistant']];
const PIPE_STATUS={not_started:'Not started',waiting:'Waiting',queued:'Queued for team',assigned:'Assigned',done:'Done'};
const PIPE_AI_STATUS={not_requested:'Requesting a suggestion…',queued:'AI suggestion queued',running:'AI suggestion in progress',completed:'AI suggestion ready',failed:'AI suggestion failed',paused:'AI assistance is paused by an administrator',budget:'Daily AI limit reached',unavailable:'AI assistance is unavailable'};
const PIPE_QUOTE_FIELDS={leads:[['part_description','Part requested'],['part_type','Part type'],['part_other','Other part'],['part_number','Part number'],['category','Category'],['options','Options'],['year','Year'],['make','Make'],['model','Model']],orders:[['subtotal_cents','Subtotal'],['shipping_cents','Shipping'],['tax_cents','Tax'],['total_cents','Total'],['refunded_cents','Refunded'],['currency','Currency']]};
function pipelineTabs(module){return PIPE_MODULES.includes(module)?PIPE_TABS:[['overview','Details'],['activity','Activity'],['ai','AUAPW assistant']];}
function clearPipelineSession(){PIPE.epoch++;PIPE.pending.clear();for(const timer of PIPE.timers)clearTimeout(timer);PIPE.timers.clear();}
function pipeCurrent(state){return !!state&&S.drawer===state&&state.type==='record';}
function pipeKey(state){return state.module+':'+state.id;}
function pipePath(state,suffix=''){return `/api/pipeline/records/${encodeURIComponent(state.module)}/${encodeURIComponent(state.id)}${suffix}`;}
function pipeRender(state){if(!pipeCurrent(state)||!['overview','emails','quote'].includes(state.tab))return;if(typeof captureRecordDrafts==='function')captureRecordDrafts(state);renderRecordDrawer();}
function pipeMoney(cents,currency='USD'){const n=Number(cents);if(!Number.isFinite(n))return '—';try{return new Intl.NumberFormat('en-US',{style:'currency',currency}).format(n/100);}catch{return '$'+(n/100).toFixed(2);}}
function pipeTeam(team){return {sales:'Sales',support:'Support',buying:'Buying',shipping:'Shipping'}[team]||human(team||'');}
async function loadPipelineRecord(state,{suggest=true}={}){
 if(!state||!PIPE_MODULES.includes(state.module))return;
 const epoch=PIPE.epoch;state.pipeline={...(state.pipeline||{}),loading:true,error:null};
 let view;
 try{view=await api(pipePath(state),{quiet:true});}
 catch(error){if(epoch!==PIPE.epoch||!pipeCurrent(state))return;state.pipeline={view:null,loading:false,error:error?.message||'The record pipeline could not be loaded.',precheck:null};pipeRender(state);return;}
 if(epoch!==PIPE.epoch||!pipeCurrent(state))return;
 state.pipeline={view,loading:false,error:null,precheck:state.pipeline?.precheck||null};pipeRender(state);
 if(!state.partPrices)void loadPartPrices(state);
 if(!state.salesHelp)void loadSalesHelp(state);
 if(suggest)await requestPipelineSuggestion(state,epoch);
}
async function requestPipelineSuggestion(state,epoch=PIPE.epoch){
 const view=state.pipeline?.view;if(!view)return;
 const status=view.suggestion?.ai?.status;
 if(status==='not_requested'||(!view.suggestion?.ai?.jobId&&['paused','budget','unavailable'].includes(status)&&!state.pipeline.suggestionTried)){
  state.pipeline.suggestionTried=true;
  try{const result=await api('/api/pipeline/suggestions',{method:'POST',body:{requestId:crypto.randomUUID(),module:state.module,recordId:state.id},quiet:true});if(epoch!==PIPE.epoch||!pipeCurrent(state)||!state.pipeline?.view)return;state.pipeline.view.suggestion=result.suggestion;pipeRender(state);}
  catch{return;}
 }
 pipeWatchSuggestion(state,epoch,0);
}
function pipeWatchSuggestion(state,epoch,attempt){
 const status=state.pipeline?.view?.suggestion?.ai?.status;if(!['queued','running'].includes(status)||attempt>=4)return;
 const timer=setTimeout(async()=>{PIPE.timers.delete(timer);if(epoch!==PIPE.epoch||!pipeCurrent(state))return;try{const view=await api(pipePath(state),{quiet:true});if(epoch!==PIPE.epoch||!pipeCurrent(state)||!state.pipeline)return;state.pipeline.view=view;pipeRender(state);pipeWatchSuggestion(state,epoch,attempt+1);}catch{}},8000);
 PIPE.timers.add(timer);
}
function pipeStageBar(view){
 const stages=view.stages||[],current=stages.findIndex(stage=>stage.key===view.stage.key);
 return `<div class="pipe-head"><div><span class="pipe-kicker">${esc(view.module==='orders'?'Fulfilment stage':'Sales stage')}</span><strong>${esc(view.stage.label)}</strong>${view.stage.derived?'<span class="pipe-muted"> · from the source record</span>':''}</div><span class="pipe-head-actions">${typeof voiceRecordMicHTML==='function'?voiceRecordMicHTML():''}<span class="badge">${icon('users')}${esc(view.ownerTeamLabel)} team</span></span></div><ol class="pipe-stages" aria-label="${esc(view.module==='orders'?'Fulfilment stages':'Sales stages')}">${stages.map((stage,index)=>{const state=index===current?'is-current':current>=0&&index<current&&!(view.stage.key==='lost')?'is-done':'';return `<li><button type="button" class="pipe-stage ${state}" data-pipeline-action="stage" data-stage="${esc(stage.key)}" ${stage.allowed?'':'disabled'} ${index===current?'aria-current="step"':''} title="${esc(stage.allowed?'Move to '+stage.label:'Only your own team’s step can be changed')}"><span>${esc(stage.label)}</span><small>${esc(pipeTeam(stage.team))}</small></button></li>`;}).join('')}</ol>`;
}
function pipePrecheckHTML(check){
 if(check.needsApproval){const pending=check.pending;return `<div class="alert pipe-precheck" role="status">${icon('shield')}<div><p><strong>A Sales manager checks this move first</strong> · ${esc(check.label||human(check.toStage))}</p><p>${pending?esc(`Already waiting for a manager since ${dateShort(pending.requestedAt)} (asked by ${pending.requestedName||'a teammate'}).`):'Your request goes to the Sales managers. The lead moves as soon as one approves.'}</p><div class="row wrap pipe-actions">${pending?'':'<button type="button" class="btn small primary" data-pipeline-action="confirm">Ask a manager</button>'}<button type="button" class="btn small" data-pipeline-action="cancel-precheck">Cancel</button></div></div></div>`;}
 const tone=check.outcome==='block'?'danger':check.outcome==='warning'?'warning':'';
 const title=check.allowed===false?'This change is not available':check.outcome==='block'?'Blocked by a work rule':check.outcome==='warning'?'Check before continuing':'Pre-check passed';
 const findings=(check.findings||[]).map(item=>`<li class="pipe-finding is-${esc(item.severity)}"><span class="badge ${item.severity==='block'?'danger':'warn'}">${item.severity==='block'?'Block':'Warning'}</span>${esc(item.message)}</li>`).join('');
 const target=check.toStage?` · ${esc(check.label||human(check.toStage))}`:'';
 return `<div class="alert ${tone} pipe-precheck" role="status">${icon(check.outcome==='block'?'shield':'info')}<div><p><strong>${esc(title)}</strong>${target}</p>${check.reason?`<p>${esc(check.reason)}</p>`:''}${findings?`<ul class="pipe-findings">${findings}</ul>`:''}<div class="row wrap pipe-actions">${check.allowed!==false&&check.outcome!=='block'?`<button type="button" class="btn small primary" data-pipeline-action="confirm">${check.outcome==='warning'?'Acknowledge and continue':'Confirm change'}</button>`:''}<button type="button" class="btn small" data-pipeline-action="cancel-precheck">Cancel</button></div></div></div>`;
}
function pipeApprovalHTML(view){
 const pending=view.approval?.pending;if(!pending)return '';
 const manager=view.permissions?.isManager;
 return `<div class="alert warning pipe-approval" role="status">${icon('shield')}<div><p><strong>Waiting for a Sales manager</strong> · ${esc(pending.fromLabel)} to ${esc(pending.toLabel)}</p><p>${esc(`Asked by ${pending.requestedName||'a teammate'} on ${dateShort(pending.requestedAt)}.`)}</p>${manager?`<div class="row wrap pipe-actions"><button type="button" class="btn small primary" data-pipeline-action="approve-move" data-approval="${esc(pending.id)}">Approve</button><button type="button" class="btn small" data-pipeline-action="decline-move" data-approval="${esc(pending.id)}">Decline</button></div>`:''}</div></div>`;
}
async function pipeDecide(state,id,decision){
 return pipeSend(state,'approval:'+pipeKey(state),async epoch=>{
  try{const result=await api('/api/pipeline/approvals/'+encodeURIComponent(id),{method:'POST',body:{requestId:crypto.randomUUID(),decision},quiet:true});if(epoch!==PIPE.epoch||!pipeCurrent(state))return;
   if(decision==='approve'&&result.applied===false&&result.precheck){toast('A work rule blocked the move, so it was not applied.',true);}
   else toast(decision==='approve'?'Approved. The lead moved to Negotiating.':'Declined. The lead stays where it was.');
   await loadPipelineRecord(state,{suggest:false});}
  catch(error){if(epoch!==PIPE.epoch||!pipeCurrent(state))return;toast(error.message||'The decision was not saved.',true);await loadPipelineRecord(state,{suggest:false});}
 });
}
function pipePresence(person){if(!person)return '';const state=person.online===null?'unknown':person.online?'online':'offline';return `<span class="pipe-dot is-${state}" aria-hidden="true"></span><span class="sr-only">${state==='unknown'?'Presence unknown':state==='online'?'Online':'Offline'}</span>`;}
function pipeAssignCard(view,state){
 const card=view.assignment||{},owner=card.owner,members=card.members||[];
 const reassign=view.permissions.canReassign||(!view.chain.active&&view.permissions.isManager);
 const choices=members.filter(member=>!member.isManager||view.permissions.canReassign);
 // Keep the person the user picked across re-renders (presence, refreshes); default to the current owner.
 const picked=choices.some(member=>member.id===state?.pipeReassign)?state.pipeReassign:owner?.id;
 const options=choices.map(member=>`<option value="${esc(member.id)}" ${picked===member.id?'selected':''}>${esc(member.name)}${member.online?' · online':''}</option>`).join('');
 return `<section class="pipe-card" aria-label="Assigned to"><h3>Assigned to</h3><p class="pipe-owner">${owner?`${pipePresence(owner)}<strong>${esc(owner.name)}</strong>`:`<span class="pipe-muted">${view.chain.active?'Queued for the '+esc(card.teamLabel)+' team':'Not assigned'}</span>`}</p><p class="pipe-muted">${esc(card.teamLabel||'')} team${card.presenceReady===false?' · presence unavailable':''}</p>${members.length?`<ul class="pipe-members">${members.map(member=>`<li>${pipePresence(member)}${esc(member.name)}${member.isManager?' <small>manager</small>':''}</li>`).join('')}</ul>`:'<p class="pipe-muted">No members are assigned to this team yet.</p>'}${reassign&&options?`<div class="pipe-reassign"><label class="sr-only" for="pipe-reassign">Reassign to</label><select id="pipe-reassign">${options}</select><button type="button" class="btn small" data-pipeline-action="${view.chain.active?'reassign':'assign-record'}">Reassign</button></div>`:''}</section>`;
}
function pipeChainHTML(view){
 const chain=view.chain||{steps:[]};
 return `<section class="pipe-card" aria-label="Handoff chain"><h3>Handoff chain</h3>${chain.started?'':`<p class="pipe-muted">${view.module==='orders'?'Starts when the order is paid.':'Starts when the lead is won.'}</p>`}<ol class="pipe-chain">${chain.steps.map(step=>`<li class="is-${esc(step.status)}"><span>${esc(step.teamLabel)}</span><span class="badge ${step.status==='done'?'good':step.status==='assigned'||step.status==='queued'?'warn':''}">${esc(PIPE_STATUS[step.status]||human(step.status))}</span>${step.assignedName&&step.status!=='waiting'?`<small>${esc(step.assignedName)}</small>`:''}</li>`).join('')}</ol>${view.permissions.canAdvance?`<button type="button" class="btn small primary" data-pipeline-action="advance">${icon('check')}Mark ${esc(pipeTeam(chain.active))} step done</button>`:''}</section>`;
}
function pipeTagsHTML(view,state){
 const selected=new Set(view.tags?.selected||[]),w=pipeWork(state);
 const manage=view.tags?.canManage?`<span class="pipe-newtag"><label class="sr-only" for="pipe-new-tag">New tag name</label><input id="pipe-new-tag" maxlength="40" placeholder="New tag or status…" value="${esc(w.newTag||'')}"><button type="button" class="pipe-tag" data-pipeline-action="new-tag">+ Add tag</button></span>`:'';
 return `<div class="pipe-tags" role="group" aria-label="Record tags">${(view.tags?.options||[]).map(tag=>`<button type="button" class="pipe-tag ${selected.has(tag.key)?'is-on':''}${tag.custom?' is-custom':''}" data-pipeline-action="tag" data-tag="${esc(tag.key)}" aria-pressed="${selected.has(tag.key)}">${selected.has(tag.key)?icon('check'):''}${esc(tag.label)}</button>`).join('')}${manage}</div>`;
}
/* Call-back reminder, car-part.com price check: small work tools under the tags. Typed values live in
   S.drawer.pipeWork so a re-render of the drawer never loses them. */
function pipeWork(state){if(!state)return {};state.pipeWork=state.pipeWork||{};return state.pipeWork;}
function pipeLocalInput(date){const p=n=>String(n).padStart(2,'0');return `${date.getFullYear()}-${p(date.getMonth()+1)}-${p(date.getDate())}T${p(date.getHours())}:${p(date.getMinutes())}`;}
function pipeReminderHTML(state){
 const w=pipeWork(state),min=pipeLocalInput(new Date(Date.now()+60000));
 return `<section class="pipe-card pipe-remind" aria-label="Call back reminder"><h3>${icon('clock')}Call back reminder</h3><p class="pipe-muted">Customer said “call me tomorrow at this time”? Set it here. At that time a bell rings and Popat tells you.</p>
  <div class="pipe-remind-quick"><button type="button" class="btn small" data-pipeline-action="remind" data-when="1h">In 1 hour</button><button type="button" class="btn small" data-pipeline-action="remind" data-when="3h">In 3 hours</button><button type="button" class="btn small" data-pipeline-action="remind" data-when="tomorrow">Tomorrow, same time</button></div>
  <div class="pipe-remind-custom"><label>At<input type="datetime-local" id="pipe-remind-at" min="${esc(min)}" value="${esc(w.remindAt||'')}"></label><label>Note<input id="pipe-remind-note" maxlength="200" placeholder="e.g. wants price on 2018 Camry engine" value="${esc(w.remindNote||'')}"></label><button type="button" class="btn small primary" data-pipeline-action="remind" data-when="custom">Set reminder</button></div>
  ${w.remindDone?`<p class="pipe-ok">${icon('check')}${esc(w.remindDone)}</p>`:''}</section>`;
}
function pipeSearchText(view){const v=view.vehicle||{};return (v.items?.length?v.items.join(', '):[v.year,v.make,v.model,v.part].filter(Boolean).join(' ')).slice(0,200);}
function pipePricesHTML(state){
 const view=state.pipeline?.view,w=pipeWork(state),p=state.partPrices||{},search=pipeSearchText(view);
 const list=(p.prices||[]).map((x,i)=>`<li class="${i===0?'is-best':''}"><strong>${esc(pipeMoney(x.priceCents))}</strong><span>${esc(x.seller)}${x.miles!==null?` · ${esc(Number(x.miles).toLocaleString('en-US'))} mi`:''}${x.grade?` · ${esc(x.grade)}`:''}</span>${x.note?`<small>${esc(x.note)}</small>`:''}<small>${esc(x.source)} · ${esc(x.by)}</small><button type="button" class="pipe-x" aria-label="Remove price from ${esc(x.seller)}" data-pipeline-action="price-remove" data-id="${esc(x.id)}">×</button></li>`).join('');
 return `<section class="pipe-card pipe-prices" aria-label="Part prices"><h3>${icon('search')}Part prices${p.prices?.[0]?` <span class="badge good">Best ${esc(pipeMoney(p.prices[0].priceCents))}</span>`:''}</h3>
  <p class="pipe-muted">Search Car-Part.com for ${search?`<q>${esc(search)}</q>`:'this part'}, then save the best offers here so the whole team sees them.</p>
  <div class="pipe-remind-quick"><a class="btn small primary" href="https://www.car-part.com/" target="_blank" rel="noopener noreferrer">Open Car-Part.com</a>${search?`<button type="button" class="btn small" data-pipeline-action="copy-search">Copy “${esc(search.slice(0,40))}${search.length>40?'…':''}”</button>`:''}</div>
  ${p.error?`<p class="pipe-muted">${esc(p.error)}</p>`:''}${list?`<ol class="pipe-price-list">${list}</ol>`:p.loading?'<p class="pipe-muted">Loading saved prices…</p>':''}
  <div class="pipe-price-form"><input id="pipe-price-seller" maxlength="120" placeholder="Yard / seller" value="${esc(w.seller||'')}" aria-label="Yard or seller"><input id="pipe-price-amount" inputmode="decimal" placeholder="Price $" value="${esc(w.price||'')}" aria-label="Price in dollars"><input id="pipe-price-miles" inputmode="numeric" placeholder="Miles" value="${esc(w.miles||'')}" aria-label="Miles"><input id="pipe-price-grade" maxlength="40" placeholder="Grade / warranty" value="${esc(w.grade||'')}" aria-label="Grade or warranty"><button type="button" class="btn small primary" data-pipeline-action="price-save">Save price</button></div></section>`;
}
/* Sales help side panel: FAQs, rebuttals and part history for the customer's question, the Car-Part.com
   button and the saved offers grouped by grade. Nothing is fetched from Car-Part.com. */
async function loadSalesHelp(state,question=''){
 if(!state||!PIPE_MODULES.includes(state.module))return;const epoch=PIPE.epoch;state.salesHelp={...(state.salesHelp||{}),loading:true,error:''};pipeRender(state);
 try{const d=await api(pipePath(state,'/help?'+new URLSearchParams({q:String(question).slice(0,300)})),{quiet:true});if(epoch!==PIPE.epoch||!pipeCurrent(state))return;state.salesHelp={data:d,loading:false,error:''};}
 catch(error){if(epoch!==PIPE.epoch||!pipeCurrent(state))return;state.salesHelp={data:state.salesHelp?.data||null,loading:false,error:error.message||'Sales help could not be loaded.'};}
 pipeRender(state);
}
function pipeHelpList(title,items){
 if(!items?.length)return '';
 return `<h4>${esc(title)}</h4><ul class="pipe-help-list">${items.map(item=>`<li><strong>${esc(item.title)}</strong>${item.say?`<q>${esc(item.say)}</q>`:''}${item.summary?`<small>${esc(item.summary)}</small>`:''}<button type="button" class="btn small" data-pipeline-action="help-copy" data-text="${esc(item.say||item.summary||item.title)}">Copy</button></li>`).join('')}</ul>`;
}
function pipeSalesHelpHTML(state){
 const h=state.salesHelp||{},d=h.data,w=pipeWork(state);
 const a=d?.availability,carPart=d?.carPart||{url:'https://www.car-part.com/',search:''};
 const availability=!a?'':!a.ready?'<p class="pipe-muted">Saved offers are not available yet.</p>':!a.count?'<p class="pipe-muted">No offers saved yet. Open Car-Part.com, search for this part and save what you find under Part prices.</p>'
  :`<ul class="pipe-help-list">${a.groups.map(g=>`<li><strong>Grade ${esc(g.grade)}: ${g.count} offer${g.count===1?'':'s'}</strong><span>${esc(pipeMoney(g.lowCents))}${g.highCents!==g.lowCents?' to '+esc(pipeMoney(g.highCents)):''}</span><small>${g.offers.map(o=>`${esc(o.seller)} ${esc(pipeMoney(o.priceCents))}${o.miles!==null?`, ${esc(Number(o.miles).toLocaleString('en-US'))} mi`:''}`).join(' · ')}</small></li>`).join('')}</ul>`;
 return `<section class="pipe-card pipe-help" aria-label="Sales help"><h3>${icon('ai')}Sales help</h3>
  <div class="pipe-remind-quick"><a class="btn small primary" href="${esc(carPart.url)}" target="_blank" rel="noopener noreferrer">Open Car-Part.com</a>${carPart.search?`<button type="button" class="btn small" data-pipeline-action="help-copy" data-text="${esc(carPart.search)}">Copy search “${esc(carPart.search.slice(0,40))}”</button>`:''}</div>
  <h4>Availability and prices</h4>${h.loading&&!d?'<p class="pipe-muted">Loading…</p>':availability}
  <div class="pipe-remind-custom"><label>Customer's question<input id="pipe-help-question" maxlength="300" placeholder="e.g. Is this engine tested? Why is it more than the junkyard?" value="${esc(w.helpQuestion||'')}"></label><button type="button" class="btn small" data-pipeline-action="help-search">Find answers</button></div>
  ${h.error?`<p class="pipe-muted">${esc(h.error)}</p>`:''}
  ${d?pipeHelpList('FAQs to answer the customer',d.faqs)+pipeHelpList('Sales rebuttals',d.rebuttals)+pipeHelpList('Part history',d.history)+(d.faqs?.length||d.rebuttals?.length||d.history?.length?`<p class="pipe-muted">${esc(d.notice)}</p>`:'<p class="pipe-muted">No matching guidance yet.</p>'):''}
 </section>`;
}
async function loadPartPrices(state){
 if(!state||!PIPE_MODULES.includes(state.module))return;const epoch=PIPE.epoch;state.partPrices={...(state.partPrices||{}),loading:true,error:''};
 try{const d=await api('/api/part-prices?'+new URLSearchParams({module:state.module,recordId:state.id}),{quiet:true});if(epoch!==PIPE.epoch||!pipeCurrent(state))return;state.partPrices={prices:d.prices||[],loading:false,error:''};}
 catch(error){if(epoch!==PIPE.epoch||!pipeCurrent(state))return;state.partPrices={prices:[],loading:false,error:error.status===503?'Saved prices are not available yet.':error.message||'Saved prices could not be loaded.'};}
 pipeRender(state);
}
async function pipeRemind(state,when){
 const w=pipeWork(state),now=new Date();let due;
 if(when==='1h')due=new Date(now.getTime()+3600e3);else if(when==='3h')due=new Date(now.getTime()+3*3600e3);else if(when==='tomorrow')due=new Date(now.getTime()+24*3600e3);
 else{const value=$('#pipe-remind-at')?.value||w.remindAt;due=value?new Date(value):null;if(!due||!Number.isFinite(due.getTime())||due.getTime()<Date.now()){toast('Choose a date and time in the future.',true);return;}}
 const note=String($('#pipe-remind-note')?.value||w.remindNote||'').trim().slice(0,200),label=state.module==='orders'?'order':'lead';
 return pipeSend(state,'remind:'+pipeKey(state),async epoch=>{
  try{await api('/api/crm/followups',{method:'POST',quiet:true,body:{action:'create',requestId:crypto.randomUUID(),module:state.module,recordId:state.id,expectedRevision:0,kind:'call',title:`Call back ${label} ${state.id}`.slice(0,160),note,dueAt:due.toISOString()}});
   if(epoch!==PIPE.epoch||!pipeCurrent(state))return;
   w.remindAt='';w.remindNote='';w.remindDone='Reminder set for '+due.toLocaleString('en-US',{timeZone:S.timezone||undefined,weekday:'short',month:'short',day:'numeric',hour:'numeric',minute:'2-digit'})+'. Keep the CRM open to hear it.';
   toast('Reminder set.');pipeRender(state);}
  catch(error){toast(error.message||'The reminder could not be saved.',true);}
 });
}
async function pipeSavePrice(state){
 const w=pipeWork(state),read=id=>String($(id)?.value||w[PIPE_WORK_FIELDS[id.slice(1)]]||'').trim();
 const body={action:'create',requestId:crypto.randomUUID(),module:state.module,recordId:state.id,source:'car-part.com',seller:read('#pipe-price-seller'),price:read('#pipe-price-amount'),miles:read('#pipe-price-miles'),grade:read('#pipe-price-grade')};
 if(!body.seller||!body.price){toast('Enter the yard or seller and the price.',true);return;}
 return pipeSend(state,'price:'+pipeKey(state),async epoch=>{
  try{const d=await api('/api/part-prices',{method:'POST',quiet:true,body});if(epoch!==PIPE.epoch||!pipeCurrent(state))return;state.partPrices={prices:d.prices||[],loading:false,error:''};Object.assign(w,{seller:'',price:'',miles:'',grade:''});toast('Price saved.');pipeRender(state);}
  catch(error){toast(error.message||'The price could not be saved.',true);}
 });
}
async function pipeRemovePrice(state,id){
 return pipeSend(state,'price:'+pipeKey(state),async epoch=>{
  try{const d=await api('/api/part-prices',{method:'POST',quiet:true,body:{action:'remove',requestId:crypto.randomUUID(),module:state.module,recordId:state.id,id}});if(epoch!==PIPE.epoch||!pipeCurrent(state))return;state.partPrices={prices:d.prices||[],loading:false,error:''};pipeRender(state);}
  catch(error){toast(error.message||'The price could not be removed.',true);}
 });
}
async function pipeNewTag(state){
 const label=String($('#pipe-new-tag')?.value||'').trim();if(label.length<2){toast('Type a tag name first.',true);return;}
 return pipeSend(state,'newtag',async epoch=>{
  try{const d=await api('/api/pipeline/tag-options',{method:'POST',quiet:true,body:{requestId:crypto.randomUUID(),action:'create',label}});if(epoch!==PIPE.epoch||!pipeCurrent(state)||!state.pipeline?.view)return;state.pipeline.view.tags.options=d.options;pipeWork(state).newTag='';toast(`Tag “${label}” added for everyone.`);pipeRender(state);}
  catch(error){toast(error.message||'The tag could not be added.',true);}
 });
}
function pipePriceHint(hint){
 if(!hint)return '';
 if(!hint.available)return `<p class="pipe-muted">Price hint: ${esc(hint.reason||'Not available.')}</p>`;
 return `<p><strong>Price hint</strong> ${esc(pipeMoney(hint.lowCents,hint.currency))} – ${esc(pipeMoney(hint.highCents,hint.currency))} (median ${esc(pipeMoney(hint.medianCents,hint.currency))}) <span class="pipe-muted">from ${esc(hint.basis)}</span></p>`;
}
function pipeAvailability(a){
 if(!a)return '';
 if(!a.count)return '<p><strong>Availability</strong> No supplier offers saved yet. Search Car-Part.com and save what you find below.</p>';
 const money=c=>new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(c/100),best=a.offers[0];
 return `<p><strong>Availability</strong> ${a.count} saved offer${a.count===1?'':'s'}. Lowest ${esc(money(best.priceCents))} from ${esc(best.seller)}${best.miles!==null?`, ${esc(String(best.miles))} miles`:''}${best.grade?`, grade ${esc(best.grade)}`:''}.</p>`;
}
function pipeSuggestionHTML(suggestion){
 if(!suggestion)return '';
 const ai=suggestion.ai||{},status=PIPE_AI_STATUS[ai.status]||human(ai.status||'');
 return `<section class="pipe-card pipe-suggestion" aria-label="${esc(suggestion.notice)}"><div class="pipe-suggestion-head"><h3>${icon('ai')}${esc(suggestion.notice)}</h3><span class="badge">${esc(status)}</span></div>${suggestion.missing?.length?`<p><strong>Missing</strong></p><ul class="pipe-missing">${suggestion.missing.map(item=>`<li>${esc(item)}</li>`).join('')}</ul>`:'<p class="pipe-muted">Nothing obvious is missing.</p>'}<p><strong>Next best action</strong> ${esc(suggestion.nextAction?.text||'')}</p><p><strong>Draft reply</strong> <q>${esc(suggestion.draft?.text||'')}</q></p>${pipePriceHint(suggestion.priceHint)}${pipeAvailability(suggestion.availability)}${ai.error?`<p class="pipe-muted">${esc(ai.error)}</p>`:''}<p class="pipe-muted">${suggestion.nextAction?.source==='ai'?'Generated by the AUAPW assistant from this record. ':'Rule-based until the AI suggestion is ready. '}Review before using. Nothing is sent to the customer automatically.</p></section>`;
}
function pipelineRecordHTML(state){
 if(!state||!PIPE_MODULES.includes(state.module))return '';
 const p=state.pipeline;
 if(!p||(!p.view&&p.loading!==false))return `<section class="pipe-panel" aria-busy="true"><div class="loading"><span class="spinner"></span>Loading stage, handoffs and suggestions…</div></section>`;
 if(!p.view)return `<section class="pipe-panel"><div class="alert warning">${icon('info')}<p>${esc(p.error||'The record pipeline could not be loaded.')}</p></div><button type="button" class="btn small" data-pipeline-action="reload">Retry</button></section>`;
 const view=p.view;
 return `<section class="pipe-panel" aria-label="Record pipeline">${pipeStageBar(view)}${pipeApprovalHTML(view)}${p.precheck?pipePrecheckHTML(p.precheck):''}<div class="pipe-grid">${pipeAssignCard(view,state)}${pipeChainHTML(view)}</div>${pipeTagsHTML(view,state)}${pipeSuggestionHTML(view.suggestion)}${pipeSalesHelpHTML(state)}<div class="pipe-grid">${pipeReminderHTML(state)}${pipePricesHTML(state)}</div></section>`;
}
function pipelineActivityExtras(state){
 if(!PIPE_MODULES.includes(state?.module))return '';
 const row=state.data?.record||{};
 const button=typeof collaborationRecordButton==='function'?collaborationRecordButton(state.module,row):'';
 return button?`<section class="detail-section"><h3>Team messages</h3><p class="pipe-muted">Internal messages and handoff notes for this ${state.module==='orders'?'order':'lead'}.</p><div class="row wrap">${button}</div></section>`:'';
}
function pipelineTabBody(state,tab){
 const row=state.data?.record||{},module=state.module,view=state.pipeline?.view;
 if(tab==='emails'){
  const acts=(state.data?.activity?.rows||state.data?.activity||[]).filter(event=>/email/i.test(String(event.action||''))||(/^crm_followup/.test(String(event.action||''))&&/email/i.test(String(event.detail||''))));
  const actions=(typeof crmRecordActions==='function'?crmRecordActions(module,row):'')+(typeof chatRecordAction==='function'?chatRecordAction(module,row):'');
  const draft=view?.suggestion?.draft?.text;
  return `<section class="detail-section"><h3>Email drafts</h3><p class="pipe-muted">Drafts open in your own email app for review. Nothing is sent from this workspace.</p>${actions?`<div class="row wrap pipe-actions">${actions}</div>`:''}${draft?`<div class="pipe-card"><p><strong>${esc(view.suggestion.notice)}</strong></p><p><q>${esc(draft)}</q></p></div>`:''}</section><section class="detail-section"><h3>Email activity</h3>${acts.length?timeline(acts):empty('No email activity yet','Email follow-ups recorded for this record will appear here.','mail')}</section>`;
 }
 if(tab==='quote'){
  const fields=PIPE_QUOTE_FIELDS[module]||[];
  const shown=fields.filter(([key])=>row[key]!==undefined&&row[key]!==null&&row[key]!=='');
  const value=(key)=>/_cents$/.test(key)?esc(pipeMoney(row[key],row.currency||'USD')):cell(row,{key});
  const quoted=view?.tags?.selected?.includes('quote_sent');
  return `<section class="detail-section"><h3>${module==='orders'?'Order amounts':'Quote details'}</h3>${shown.length?`<dl class="detail-grid">${shown.map(([key,label])=>`<div class="detail-field"><dt>${esc(label)}</dt><dd>${value(key)}</dd></div>`).join('')}</dl>`:empty('No quote fields recorded','The source record has no quote details yet.','note')}${module==='leads'?`<p class="pipe-muted">${quoted?'Tagged as Quote sent.':'Not yet tagged as Quote sent.'}</p>`:''}${view?pipePriceHint(view.suggestion?.priceHint):''}</section>`;
 }
 return '';
}
async function pipeSend(state,key,run){
 if(PIPE.pending.has(key))return;PIPE.pending.add(key);const epoch=PIPE.epoch;
 try{return await run(epoch);}finally{PIPE.pending.delete(key);}
}
async function pipePreview(state,action,stage){
 const query=new URLSearchParams({action});if(stage)query.set('stage',stage);
 return pipeSend(state,'preview:'+pipeKey(state),async epoch=>{
  try{const result=await api(pipePath(state,'/precheck?'+query),{quiet:true});if(epoch!==PIPE.epoch||!pipeCurrent(state)||!state.pipeline)return;const label=(state.pipeline.view?.stages||[]).find(item=>item.key===(result.toStage||stage))?.label;state.pipeline.precheck={...result,action,stage:stage||result.toStage,label};pipeRender(state);}
  catch(error){toast(error.message||'The pre-check could not run.',true);}
 });
}
async function pipeConfirm(state){
 const check=state.pipeline?.precheck,view=state.pipeline?.view;if(!check||!view)return;
 const body={action:check.action,requestId:crypto.randomUUID(),module:state.module,recordId:state.id,expectedRevision:view.stage.revision,acknowledgeWarnings:check.outcome==='warning'};
 if(check.action==='set_stage')body.stage=check.stage;
 return pipeSend(state,'change:'+pipeKey(state),async epoch=>{
  try{const result=await api('/api/pipeline/actions',{method:'POST',body,quiet:true});if(epoch!==PIPE.epoch||!pipeCurrent(state))return;if(result.approval){state.pipeline.precheck=null;toast(result.reason==='approval_pending'?'A manager check for this lead is already waiting.':'Sent to the Sales managers. The lead moves when one approves.');await loadPipelineRecord(state,{suggest:false});return;}state.pipeline={view:result.view,loading:false,error:null,precheck:null};toast((result.assigned?`Saved. Assigned to ${result.assigned.name} (${pipeTeam(result.assigned.team)}).`:'Stage saved.')+(result.websiteSync?.message?' '+result.websiteSync.message:''),!!result.websiteSync&&!result.websiteSync.synced);pipeRender(state);await requestPipelineSuggestion(state,epoch);}
  catch(error){if(epoch!==PIPE.epoch||!pipeCurrent(state))return;if(error.data?.precheck){state.pipeline.precheck={...error.data.precheck,action:check.action,stage:check.stage,label:check.label,allowed:true};pipeRender(state);return;}toast(error.message||'The stage could not be saved.',true);if(error.status===409)await loadPipelineRecord(state,{suggest:false});}
 });
}
async function pipeToggleTag(state,tag){
 const view=state.pipeline?.view;if(!view)return;const selected=new Set(view.tags.selected);selected.has(tag)?selected.delete(tag):selected.add(tag);
 return pipeSend(state,'tags:'+pipeKey(state),async epoch=>{
  try{const result=await api('/api/pipeline/tags',{method:'POST',body:{requestId:crypto.randomUUID(),module:state.module,recordId:state.id,expectedRevision:view.tags.revision,tags:[...selected]},quiet:true});if(epoch!==PIPE.epoch||!pipeCurrent(state)||!state.pipeline?.view)return;state.pipeline.view.tags=result.tags;pipeRender(state);}
  catch(error){toast(error.message||'Tags could not be saved.',true);if(error.status===409)await loadPipelineRecord(state,{suggest:false});}
 });
}
async function pipeReassign(state,mode){
 const view=state.pipeline?.view,userId=$('#pipe-reassign')?.value;if(!view||!userId)return;
 return pipeSend(state,'assign:'+pipeKey(state),async epoch=>{
  try{
   if(mode==='reassign'){const result=await api('/api/pipeline/actions',{method:'POST',body:{action:'reassign_step',requestId:crypto.randomUUID(),module:state.module,recordId:state.id,expectedRevision:view.stage.revision,userId},quiet:true});if(epoch!==PIPE.epoch||!pipeCurrent(state))return;state.pipeline={view:result.view,loading:false,error:null,precheck:null};}
   else{const result=await api(`/api/records/${encodeURIComponent(state.module)}/${encodeURIComponent(state.id)}/action`,{method:'POST',body:{action:'assign',assignedTo:userId},quiet:true});if(epoch!==PIPE.epoch||!pipeCurrent(state))return;if(result.record&&state.data)state.data.record=result.record;await loadPipelineRecord(state,{suggest:false});}
   state.pipeReassign=null;toast('Assignment saved.');pipeRender(state);
  }catch(error){toast(error.message||'The assignment could not be saved.',true);}
 });
}
async function handlePipelineAction(element){
 const state=S.drawer;if(!state||state.type!=='record'||!PIPE_MODULES.includes(state.module))return;
 const action=element.dataset.pipelineAction;
 if(action==='reload')return loadPipelineRecord(state);
 if(!state.pipeline?.view)return;
 if(action==='stage'&&!element.disabled)return pipePreview(state,'set_stage',element.dataset.stage);
 if(action==='advance')return pipePreview(state,'advance_step');
 if(action==='cancel-precheck'){state.pipeline.precheck=null;pipeRender(state);return;}
 if(action==='confirm')return pipeConfirm(state);
 if(action==='approve-move'||action==='decline-move')return pipeDecide(state,element.dataset.approval,action==='approve-move'?'approve':'decline');
 if(action==='tag')return pipeToggleTag(state,element.dataset.tag);
 if(action==='new-tag')return pipeNewTag(state);
 if(action==='remind')return pipeRemind(state,element.dataset.when);
 if(action==='price-save')return pipeSavePrice(state);
 if(action==='price-remove')return pipeRemovePrice(state,element.dataset.id);
 if(action==='help-search')return loadSalesHelp(state,pipeWork(state).helpQuestion||'');
 if(action==='help-copy'){const text=element.dataset.text||'';navigator.clipboard?.writeText(text).then(()=>toast('Copied.'),()=>toast(text));return;}
 if(action==='copy-search'){const text=pipeSearchText(state.pipeline.view);navigator.clipboard?.writeText(text).then(()=>toast('Copied. Paste it into the Car-Part.com search.'),()=>toast(text));return;}
 if(action==='reassign'||action==='assign-record')return pipeReassign(state,action);
}
const PIPE_WORK_FIELDS={'pipe-help-question':'helpQuestion','pipe-new-tag':'newTag','pipe-remind-at':'remindAt','pipe-remind-note':'remindNote','pipe-price-seller':'seller','pipe-price-amount':'price','pipe-price-miles':'miles','pipe-price-grade':'grade'};
if(typeof document!=='undefined'&&typeof document.addEventListener==='function')document.addEventListener('input',event=>{const key=PIPE_WORK_FIELDS[event.target?.id];if(key&&S.drawer?.type==='record')pipeWork(S.drawer)[key]=event.target.value;});
if(typeof document!=='undefined'&&typeof document.addEventListener==='function')document.addEventListener('change',event=>{
 const target=event.target;if(target?.id!=='pipe-reassign'||S.drawer?.type!=='record')return;S.drawer.pipeReassign=target.value;
});
