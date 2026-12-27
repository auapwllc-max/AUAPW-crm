/* Customer reviews queue for the Support team.
   New Google, Trustpilot and BBB reviews arrive here from the review emails and are assigned to an
   available Support team member. The agent writes the reply here (optionally from an AI draft),
   posts it on the review site, then marks it replied. Nothing here posts to a review site. */
const SR={owner:null,epoch:0,data:null,openId:null,busy:false,showAdd:false};
const SR_STATUS={new:'Waiting',assigned:'Assigned',replied:'Replied',closed:'No reply needed'};
const SR_TABS=[['mine','My reviews'],['waiting','Waiting for a reply'],['done','Done'],['all','All']];
function srOwner(){return S.user?JSON.stringify([S.user.id,S.user.role]):null;}
function srClaim(){const owner=srOwner();if(SR.owner!==owner){SR.owner=owner;SR.epoch++;SR.data=null;SR.openId=null;SR.showAdd=false;}return {owner,epoch:SR.epoch};}
function srCurrent(claim,requestId){return claim.owner===srOwner()&&claim.epoch===SR.epoch&&requestId===S.request&&splitRoute(S.route||'').path.startsWith('support-reviews/');}
function srId(){try{return crypto.randomUUID();}catch{return '00000000-0000-4000-8000-'+Date.now().toString(16).padStart(12,'0').slice(-12);}}
function srStars(n){const v=Number(n);return Number.isInteger(v)&&v>=1&&v<=5?`<span class="sr-stars" aria-label="${v} out of 5 stars">${'★'.repeat(v)}<span class="sr-stars-off">${'★'.repeat(5-v)}</span></span>`:'<span class="sr-muted">No stars in the email</span>';}
function srSafeLink(url){try{const u=new URL(url);return u.protocol==='https:'&&['business.google.com','www.google.com','maps.google.com','g.page','businessapp.b2b.trustpilot.com','www.trustpilot.com','www.bbb.org'].includes(u.hostname)?u.href:'';}catch{return '';}}
function srTabFrom(params){const tab=params?.get?.('tab');return SR_TABS.some(([k])=>k===tab)?tab:'';}

async function renderSupportReviewsWorkspace({view='queue',params=new URLSearchParams(),requestId=S.request}={}){
 const claim=srClaim();
 if(!S.meta?.supportReviews?.canRead){$('#page').innerHTML=pageHeader('Customer reviews','Only the Support team can open the reviews queue.')+'<div class="alert warning">Ask an admin to add you to the Support team in Department routing.</div>';return;}
 const tab=srTabFrom(params),provider=params?.get?.('provider')||'';
 const query=new URLSearchParams();if(tab)query.set('tab',tab);if(provider)query.set('provider',provider);
 let data;
 try{data=await api('/api/support-reviews'+(query.toString()?'?'+query:''));}
 catch(error){if(!srCurrent(claim,requestId))return;$('#page').innerHTML=pageHeader('Customer reviews','Google, Trustpilot and BBB reviews for the Support team.')+`<div class="alert error">${esc(error?.message||'The reviews queue could not be loaded.')}</div>`;return;}
 if(!srCurrent(claim,requestId))return;
 SR.data=data;if(SR.openId&&!data.rows.some(r=>r.id===SR.openId))SR.openId=null;
 srPaint();
}
function srPaint(){
 const d=SR.data;if(!d)return;
 const tabs=SR_TABS.filter(([k])=>k!=='mine'||d.canHandle).filter(([k])=>k!=='all'||d.canManage);
 const counts=`<div class="sr-counts"><div><b>${d.counts.mine}</b><span>Mine to answer</span></div><div><b>${d.counts.waiting}</b><span>Not assigned yet</span></div><div><b>${d.counts.assigned}</b><span>Assigned, not answered</span></div><div><b>${d.counts.doneThisWeek}</b><span>Done in 7 days</span></div></div>`;
 const tabBar=`<nav class="sr-tabs" aria-label="Review lists">${tabs.map(([k,l])=>`<button type="button" class="btn small ${k===d.tab?'primary':''}" data-sr-tab="${k}">${esc(l)}</button>`).join('')}<select class="sr-filter" data-sr-provider aria-label="Review site"><option value="">All sites</option>${Object.entries(d.providers).map(([k,l])=>`<option value="${esc(k)}" ${k===d.provider?'selected':''}>${esc(l)}</option>`).join('')}</select>${d.canHandle||d.canManage?'<button type="button" class="btn small" data-sr-add>Add a review by hand</button>':''}</nav>`;
 const rows=d.rows.length?`<div class="sr-list" role="list">${d.rows.map(r=>`<button type="button" role="listitem" class="sr-row ${r.id===SR.openId?'open':''}" data-sr-open="${esc(r.id)}"><span class="sr-site sr-${esc(r.provider)}">${esc(r.providerLabel)}</span>${srStars(r.stars)}<span class="sr-who">${esc(r.reviewer||'Customer')}</span><span class="sr-snippet">${esc((r.body||'Rating only, or open the review site to read it').slice(0,120))}</span><span class="sr-meta">${esc(datetime(r.receivedAt))} · ${esc(SR_STATUS[r.status]||r.status)}${r.assignedName?' · '+esc(r.assignedName):''}</span></button>${r.id===SR.openId?srDetail(r,d):''}`).join('')}</div>`:`<div class="sr-empty">${d.tab==='mine'?'No reviews are waiting for you.':'No reviews in this list.'}</div>`;
 $('#page').innerHTML=`<section id="sr-workspace">${pageHeader('Customer reviews','New Google, Trustpilot and BBB reviews go to whoever on the Support team is available. Write the reply here, post it on the review site, then mark it replied.')}${counts}${SR.showAdd?srAddForm(d):''}${tabBar}${rows}${d.intake?srIntake(d.intake):''}</section>`;
 srBind();
}
function srDetail(r,d){
 const mine=r.assignedTo===S.user?.id,open=['new','assigned'].includes(r.status),canWork=open&&(d.canManage||(d.canHandle&&mine)),link=srSafeLink(r.replyUrl);
 const site=r.provider==='bbb'?'Sign in to BBB, choose Respond to Customer Reviews, then find this review':'Open this review on '+esc(r.providerLabel);
 let actions='';
 if(open&&!r.assignedTo&&d.canHandle)actions+='<button type="button" class="btn primary" data-sr-act="take">Take this review</button>';
 if(canWork)actions+='<button type="button" class="btn" data-sr-act="suggest">Write a draft with AI</button><button type="button" class="btn" data-sr-act="save_draft">Save draft</button><button type="button" class="btn" data-sr-act="copy">Copy reply</button>';
 if(open&&mine&&d.canHandle&&r.status==='assigned')actions+='<button type="button" class="btn primary" data-sr-act="mark_replied">I posted this reply</button>';
 if(canWork)actions+='<button type="button" class="btn" data-sr-act="close">No reply needed</button>';
 if(!open&&(d.canManage||r.doneName===S.user?.name))actions+='<button type="button" class="btn" data-sr-act="reopen">Reopen</button>';
 const assign=d.canManage&&open&&Array.isArray(d.members)?`<label class="sr-assign">Assigned to <select data-sr-assign><option value="">Nobody yet (next available)</option>${d.members.map(m=>`<option value="${esc(m.id)}" ${m.id===r.assignedTo?'selected':''}>${esc(m.name)}${m.available?' (available)':''}</option>`).join('')}</select></label>`:'';
 const done=!open?`<p class="sr-done">${esc(SR_STATUS[r.status])} by ${esc(r.doneName||'a team member')} on ${esc(datetime(r.doneAt))}</p>${r.reply?`<p class="sr-label">Reply posted</p><blockquote class="sr-quote">${esc(r.reply)}</blockquote>`:''}`:'';
 return `<div class="sr-detail" data-sr-detail="${esc(r.id)}" data-sr-revision="${Number(r.revision)}">
  <p class="sr-label">What the customer wrote</p><blockquote class="sr-quote">${esc(r.body||(r.provider==='bbb'?'BBB emails do not include the review text. Read it on BBB before replying.':'This customer left only a star rating.'))}</blockquote>
  ${link?`<p><a class="btn small" href="${esc(link)}" target="_blank" rel="noopener noreferrer">${site}</a></p>`:''}
  ${assign}${done}
  ${canWork?`<label class="sr-label" for="sr-draft">Your reply (posted publicly under AUAPW's name)</label><textarea id="sr-draft" class="sr-draft" rows="5" maxlength="4000" data-sr-draft>${esc(r.draft||'')}</textarea><p class="sr-hint">Keep it polite and short. Don't include order numbers, prices or phone numbers in a public reply.</p>`:''}
  <div class="sr-actions">${actions}</div></div>`;
}
function srAddForm(d){
 return `<form class="card sr-add" data-sr-add-form><div class="card-body"><p class="sr-label">Add a review the emails missed</p>
  <label>Site <select name="provider">${Object.entries(d.providers).map(([k,l])=>`<option value="${esc(k)}">${esc(l)}</option>`).join('')}</select></label>
  <label>Customer name <input name="reviewer" maxlength="200"></label>
  <label>Stars <select name="stars"><option value="">Not shown</option>${[5,4,3,2,1].map(n=>`<option value="${n}">${n}</option>`).join('')}</select></label>
  <label>Review text <textarea name="body" rows="3" maxlength="4000"></textarea></label>
  <label>Link to the review (optional) <input name="replyUrl" maxlength="1000" placeholder="https://"></label>
  <div class="sr-actions"><button type="submit" class="btn primary">Add to the queue</button><button type="button" class="btn" data-sr-add>Cancel</button></div></div></form>`;
}
function srIntake(i){
 const state=i.enabled?`On. Reading review emails from ${esc(i.mailboxEmail)}.${i.lastCheckedAt?` Last checked ${esc(datetime(i.lastCheckedAt))}: ${esc(i.lastMessage||i.lastState)}`:' Not checked yet.'}`:'Off. New reviews only arrive when someone adds them by hand.';
 const toggle=i.enabled?'<button type="button" class="btn" data-sr-intake="off">Turn off</button><button type="button" class="btn" data-sr-check>Check now</button>':i.yourGmail?`<button type="button" class="btn primary" data-sr-intake="on">Read review emails from ${esc(i.yourGmail)}</button>`:'<span class="sr-hint">Connect the Gmail that receives the review emails (info@auapw.com) in Calls &amp; email first.</span>';
 return `<section class="card sr-intake" data-sr-intake-revision="${Number(i.revision)}"><div class="card-body"><p class="sr-label">Review emails (admin only)</p><p>${state}</p><p class="sr-hint">Google, Trustpilot and BBB email info@auapw.com for every new review. The portal reads only those emails, read-only, every 15 minutes.</p><div class="sr-actions">${toggle}</div></div></section>`;
}
function srRoute(changes){const d=SR.data;const q=new URLSearchParams();const tab=changes.tab??d.tab,provider=changes.provider??d.provider;if(tab)q.set('tab',tab);if(provider)q.set('provider',provider);navigate('support-reviews/queue'+(q.toString()?'?'+q:''));}
async function srPost(body,{reload=true}={}){
 if(SR.busy)return null;SR.busy=true;const claim={owner:SR.owner,epoch:SR.epoch};
 try{const result=await api('/api/support-reviews',{method:'POST',body});if(claim.owner!==srOwner()||claim.epoch!==SR.epoch)return null;if(reload)await renderSupportReviewsWorkspace({params:new URLSearchParams(splitRoute(S.route).query),requestId:S.request});return result;}
 catch(error){toast(error?.message||'That change could not be saved.',true);if(error?.status===409&&reload)await renderSupportReviewsWorkspace({params:new URLSearchParams(splitRoute(S.route).query),requestId:S.request});return null;}
 finally{SR.busy=false;}
}
function srBind(){
 const page=$('#page');if(!page)return;
 page.querySelectorAll('[data-sr-tab]').forEach(b=>b.addEventListener('click',()=>srRoute({tab:b.dataset.srTab})));
 page.querySelectorAll('[data-sr-provider]').forEach(s=>s.addEventListener('change',()=>srRoute({provider:s.value})));
 page.querySelectorAll('[data-sr-add]').forEach(b=>b.addEventListener('click',()=>{SR.showAdd=!SR.showAdd;srPaint();}));
 page.querySelectorAll('[data-sr-open]').forEach(b=>b.addEventListener('click',()=>{SR.openId=SR.openId===b.dataset.srOpen?null:b.dataset.srOpen;srPaint();}));
 const form=page.querySelector('[data-sr-add-form]');
 if(form)form.addEventListener('submit',async event=>{event.preventDefault();const f=new FormData(form);const result=await srPost({intent:'add',requestId:srId(),provider:String(f.get('provider')||''),reviewer:String(f.get('reviewer')||''),stars:f.get('stars')?Number(f.get('stars')):null,body:String(f.get('body')||''),replyUrl:String(f.get('replyUrl')||'')});if(result){SR.showAdd=false;toast('Review added to the queue.');}});
 const intake=page.querySelector('[data-sr-intake-revision]');
 page.querySelectorAll('[data-sr-intake]').forEach(b=>b.addEventListener('click',async()=>{const result=await srPost({intent:'intake',enabled:b.dataset.srIntake==='on',expectedRevision:Number(intake?.dataset.srIntakeRevision)});if(result)toast(result.enabled?'Review emails will be read every 15 minutes.':'Review email reading is off.');}));
 page.querySelectorAll('[data-sr-check]').forEach(b=>b.addEventListener('click',async()=>{const result=await srPost({intent:'check_now'});if(result)toast(result.intake?.ok===false?'The mailbox could not be read. See the note under Review emails.':`${Number(result.intake?.added||0)} new, ${Number(result.routing?.assigned||0)} assigned.`,result.intake?.ok===false);}));
 const detail=page.querySelector('[data-sr-detail]');if(!detail)return;
 const id=detail.dataset.srDetail,revision=Number(detail.dataset.srRevision),draft=()=>String(detail.querySelector('[data-sr-draft]')?.value||'');
 const assign=detail.querySelector('[data-sr-assign]');if(assign)assign.addEventListener('change',()=>srPost({intent:'assign',id,expectedRevision:revision,userId:assign.value}));
 detail.querySelectorAll('[data-sr-act]').forEach(b=>b.addEventListener('click',async()=>{
  const act=b.dataset.srAct;
  if(act==='copy'){try{await navigator.clipboard.writeText(draft());toast('Reply copied. Paste it on the review site.');}catch{toast('Copy did not work. Select the text and copy it yourself.',true);}return;}
  if(act==='suggest'){b.disabled=true;const result=await srPost({intent:'suggest',id},{reload:false});b.disabled=false;const box=detail.querySelector('[data-sr-draft]');if(result&&box){box.value=result.draft;toast(result.source==='ai'?'AI draft added. Read it and edit before posting.':'A starter reply was added. Edit it before posting.');}return;}
  if(act==='save_draft'){const result=await srPost({intent:'save_draft',id,expectedRevision:revision,draft:draft()});if(result)toast('Draft saved.');return;}
  if(act==='mark_replied'){if(draft().trim().length<2){toast('Paste the reply you posted, then mark it replied.',true);return;}const result=await srPost({intent:'mark_replied',id,expectedRevision:revision,reply:draft()});if(result)toast('Marked replied.');return;}
  const result=await srPost({intent:act,id,expectedRevision:revision});if(result)toast(act==='take'?'This review is yours now.':act==='close'?'Closed with no reply.':'Reopened.');
 }));
}
