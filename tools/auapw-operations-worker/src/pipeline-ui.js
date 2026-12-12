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
 const tone=check.outcome==='block'?'danger':check.outcome==='warning'?'warning':'';
 const title=check.allowed===false?'This change is not available':check.outcome==='block'?'Blocked by a work rule':check.outcome==='warning'?'Check before continuing':'Pre-check passed';
 const findings=(check.findings||[]).map(item=>`<li class="pipe-finding is-${esc(item.severity)}"><span class="badge ${item.severity==='block'?'danger':'warn'}">${item.severity==='block'?'Block':'Warning'}</span>${esc(item.message)}</li>`).join('');
 const target=check.toStage?` · ${esc(check.label||human(check.toStage))}`:'';
 return `<div class="alert ${tone} pipe-precheck" role="status">${icon(check.outcome==='block'?'shield':'info')}<div><p><strong>${esc(title)}</strong>${target}</p>${check.reason?`<p>${esc(check.reason)}</p>`:''}${findings?`<ul class="pipe-findings">${findings}</ul>`:''}<div class="row wrap pipe-actions">${check.allowed!==false&&check.outcome!=='block'?`<button type="button" class="btn small primary" data-pipeline-action="confirm">${check.outcome==='warning'?'Acknowledge and continue':'Confirm change'}</button>`:''}<button type="button" class="btn small" data-pipeline-action="cancel-precheck">Cancel</button></div></div></div>`;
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
function pipeTagsHTML(view){
 const selected=new Set(view.tags?.selected||[]);
 return `<div class="pipe-tags" role="group" aria-label="Record tags">${(view.tags?.options||[]).map(tag=>`<button type="button" class="pipe-tag ${selected.has(tag.key)?'is-on':''}" data-pipeline-action="tag" data-tag="${esc(tag.key)}" aria-pressed="${selected.has(tag.key)}">${selected.has(tag.key)?icon('check'):''}${esc(tag.label)}</button>`).join('')}</div>`;
}
function pipePriceHint(hint){
 if(!hint)return '';
 if(!hint.available)return `<p class="pipe-muted">Price hint: ${esc(hint.reason||'Not available.')}</p>`;
 return `<p><strong>Price hint</strong> ${esc(pipeMoney(hint.lowCents,hint.currency))} – ${esc(pipeMoney(hint.highCents,hint.currency))} (median ${esc(pipeMoney(hint.medianCents,hint.currency))}) <span class="pipe-muted">from ${esc(hint.basis)}</span></p>`;
}
function pipeSuggestionHTML(suggestion){
 if(!suggestion)return '';
 const ai=suggestion.ai||{},status=PIPE_AI_STATUS[ai.status]||human(ai.status||'');
 return `<section class="pipe-card pipe-suggestion" aria-label="${esc(suggestion.notice)}"><div class="pipe-suggestion-head"><h3>${icon('ai')}${esc(suggestion.notice)}</h3><span class="badge">${esc(status)}</span></div>${suggestion.missing?.length?`<p><strong>Missing</strong></p><ul class="pipe-missing">${suggestion.missing.map(item=>`<li>${esc(item)}</li>`).join('')}</ul>`:'<p class="pipe-muted">Nothing obvious is missing.</p>'}<p><strong>Next best action</strong> ${esc(suggestion.nextAction?.text||'')}</p><p><strong>Draft reply</strong> <q>${esc(suggestion.draft?.text||'')}</q></p>${pipePriceHint(suggestion.priceHint)}${ai.error?`<p class="pipe-muted">${esc(ai.error)}</p>`:''}<p class="pipe-muted">${suggestion.nextAction?.source==='ai'?'Generated by the AUAPW assistant from this record. ':'Rule-based until the AI suggestion is ready. '}Review before using. Nothing is sent to the customer automatically.</p></section>`;
}
function pipelineRecordHTML(state){
 if(!state||!PIPE_MODULES.includes(state.module))return '';
 const p=state.pipeline;
 if(!p||(!p.view&&p.loading!==false))return `<section class="pipe-panel" aria-busy="true"><div class="loading"><span class="spinner"></span>Loading stage, handoffs and suggestions…</div></section>`;
 if(!p.view)return `<section class="pipe-panel"><div class="alert warning">${icon('info')}<p>${esc(p.error||'The record pipeline could not be loaded.')}</p></div><button type="button" class="btn small" data-pipeline-action="reload">Retry</button></section>`;
 const view=p.view;
 return `<section class="pipe-panel" aria-label="Record pipeline">${pipeStageBar(view)}${p.precheck?pipePrecheckHTML(p.precheck):''}<div class="pipe-grid">${pipeAssignCard(view,state)}${pipeChainHTML(view)}</div>${pipeTagsHTML(view)}${pipeSuggestionHTML(view.suggestion)}</section>`;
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
  try{const result=await api('/api/pipeline/actions',{method:'POST',body,quiet:true});if(epoch!==PIPE.epoch||!pipeCurrent(state))return;state.pipeline={view:result.view,loading:false,error:null,precheck:null};toast(result.assigned?`Saved. Assigned to ${result.assigned.name} (${pipeTeam(result.assigned.team)}).`:'Stage saved.');pipeRender(state);await requestPipelineSuggestion(state,epoch);}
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
 if(action==='tag')return pipeToggleTag(state,element.dataset.tag);
 if(action==='reassign'||action==='assign-record')return pipeReassign(state,action);
}
if(typeof document!=='undefined'&&typeof document.addEventListener==='function')document.addEventListener('change',event=>{
 const target=event.target;if(target?.id!=='pipe-reassign'||S.drawer?.type!=='record')return;S.drawer.pipeReassign=target.value;
});
