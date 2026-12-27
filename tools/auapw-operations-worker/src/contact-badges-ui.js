/* Contact badges: the company's own contact channels (website, phone, WhatsApp, Facebook,
   marketplace stores...). Admins configure each badge with a link, a platform name and a logo.
   Every teammate can copy a badge's link to send to a customer. Public badges also show on the
   public /contact and /reviews pages. Logos are resized in the browser to a small square image
   before they are saved, so a large photo or an SVG never reaches the server as-is. */
const CB={owner:null,epoch:0,view:null,data:null,edit:null,form:null,busy:false};
const CB_ICON='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="3"/><circle cx="9" cy="11" r="2.2"/><path d="M5.8 16.2c.7-1.5 1.8-2.2 3.2-2.2s2.5.7 3.2 2.2M14.5 10h4M14.5 13.5h3"/></svg>';
const CB_PRESETS=[['Website','https://www.allusedautopartswarehouse.com'],['Phone','tel:+1'],['Text message','sms:+1'],['Email','mailto:'],['WhatsApp','https://wa.me/'],['Facebook','https://www.facebook.com/'],['Instagram','https://www.instagram.com/'],['Google Business','https://g.page/'],['eBay store','https://www.ebay.com/str/'],['Yelp','https://www.yelp.com/biz/']];
const CB_KIND={phone:'Call',text:'Text',email:'Email',web:'Web link'};
const CB_LOGO_SIZE=128,CB_LOGO_MAX=60000;

function cbOwner(){return S.user?JSON.stringify([S.user.id||'',S.user.role||'']):null;}
function cbCurrent(view){return !!view&&CB.view===view&&view.epoch===CB.epoch&&view.owner===cbOwner()&&view.requestId===S.request&&splitRoute(S.route||'').path==='contact-badges';}
function pauseContactBadgesView(){CB.epoch++;CB.view=null;}
function cbCanManage(){return S.meta?.contactBadges?.canManage===true;}
function cbBlankForm(){return {id:'',revision:0,platform:'',url:'',logo:'',isPublic:true,error:''};}
function cbKindOf(url){const u=String(url||'');return u.startsWith('tel:')?'phone':u.startsWith('sms:')?'text':u.startsWith('mailto:')?'email':'web';}
function cbLogoOk(logo){return /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(logo||'');}
function cbLogoHtml(b,size=44){return cbLogoOk(b.logo)?`<img class="cb-logo" src="${b.logo}" alt="" width="${size}" height="${size}">`:`<span class="cb-logo cb-initial" aria-hidden="true">${esc(String(b.platform||'?').trim().charAt(0).toUpperCase()||'?')}</span>`;}
function cbDisplayUrl(url){const u=String(url||'');if(/^(tel|sms|mailto):/.test(u))return u.replace(/^(tel|sms|mailto):/,'');try{const p=new URL(u);return (p.host+p.pathname+p.search).replace(/\/$/,'');}catch{return u;}}

/** Client check, same rules as the server: https:// links, or tel:, sms:, mailto:. */
function cbUrlProblem(url){
 const u=String(url||'').trim();if(!u)return 'Enter the link.';
 if(/^(tel|sms):/i.test(u)){const d=u.replace(/\D/g,'');return d.length>=7&&d.length<=15?'':'Enter the full phone number, with country code (for example tel:+15551234567).';}
 if(/^mailto:/i.test(u))return /^mailto:[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,24}$/i.test(u)?'':'Enter a full email address after mailto:.';
 try{const p=new URL(u);if(p.protocol!=='https:')return 'Web links must start with https://.';if(!p.hostname.includes('.'))return 'Enter the full web address.';return '';}catch{return 'Enter a full link that starts with https://, or tel:, sms: or mailto:.';}
}

/** Draws any image the browser can open into a small square, then saves it as PNG (or WebP/JPEG if PNG is too big). */
function cbResizeLogo(file){
 return new Promise((resolve,reject)=>{
  if(!file||!/^image\//.test(file.type||''))return reject(new Error('Choose an image file for the logo.'));
  if(file.size>8*1024*1024)return reject(new Error('That image is larger than 8 MB. Choose a smaller logo.'));
  const reader=new FileReader();reader.onerror=()=>reject(new Error('The logo could not be read.'));
  reader.onload=()=>{const img=new Image();img.onerror=()=>reject(new Error('That image could not be opened. Try a PNG or JPEG.'));img.onload=()=>{try{
   const c=document.createElement('canvas');c.width=c.height=CB_LOGO_SIZE;const ctx=c.getContext('2d');
   const w=img.naturalWidth||img.width||CB_LOGO_SIZE,h=img.naturalHeight||img.height||CB_LOGO_SIZE,scale=Math.min(CB_LOGO_SIZE/w,CB_LOGO_SIZE/h);
   const dw=Math.max(1,Math.round(w*scale)),dh=Math.max(1,Math.round(h*scale));
   ctx.drawImage(img,(CB_LOGO_SIZE-dw)/2,(CB_LOGO_SIZE-dh)/2,dw,dh);
   let out=c.toDataURL('image/png');
   if(out.length>CB_LOGO_MAX)out=c.toDataURL('image/webp',.88);
   if(!/^data:image\/webp/.test(out)||out.length>CB_LOGO_MAX){const j=document.createElement('canvas');j.width=j.height=CB_LOGO_SIZE;const jc=j.getContext('2d');jc.fillStyle='#fff';jc.fillRect(0,0,CB_LOGO_SIZE,CB_LOGO_SIZE);jc.drawImage(c,0,0);if(out.length>CB_LOGO_MAX||!/^data:image\/(png|webp)/.test(out))out=j.toDataURL('image/jpeg',.86);}
   if(!cbLogoOk(out)||out.length>CB_LOGO_MAX)return reject(new Error('That logo could not be made small enough. Try a simpler image.'));
   resolve(out);}catch{reject(new Error('That image could not be used. Try a PNG or JPEG.'));}};img.src=String(reader.result||'');};
  reader.readAsDataURL(file);
 });
}

function cbFormHtml(){
 const f=CB.form,editing=!!f.id,limits=CB.data?.limits||{badges:12,platform:40,url:500},full=!editing&&(CB.data?.badges||[]).length>=limits.badges;
 const preview={platform:f.platform||'Platform name',logo:f.logo,url:f.url};
 return `<section class="cb-panel cb-config" aria-labelledby="cb-config-title"><div class="cb-panel-head"><div><h2 id="cb-config-title">${editing?'Edit contact badge':'Configure custom contact badge'}</h2><p>Provide the URL, platform name and logo to proceed with the configuration.</p></div></div>
 ${editing?'':`<div class="cb-presets" role="group" aria-label="Start from a common platform">${CB_PRESETS.map(([name,url])=>`<button type="button" class="cb-chip" data-cb-preset="${esc(name)}" data-cb-url="${esc(url)}">${esc(name)}</button>`).join('')}</div>`}
 <form id="cb-form" class="cb-form" novalidate><div class="cb-fields">
  <label class="cb-field"><span>URL <b aria-hidden="true">*</b></span><input id="cb-url" name="url" type="text" inputmode="url" autocomplete="off" maxlength="${limits.url}" placeholder="https://… or tel:+1… or mailto:…" value="${esc(f.url)}" required><small>A web address starting with https://, or tel:, sms: or mailto: for your phone and email.</small></label>
  <label class="cb-field"><span>Platform name <b aria-hidden="true">*</b></span><input id="cb-platform" name="platform" type="text" autocomplete="off" maxlength="${limits.platform}" placeholder="e.g. WhatsApp" value="${esc(f.platform)}" required><small>Shown on the badge, 2–${limits.platform} characters.</small></label>
  <div class="cb-field"><span>Logo</span><div class="cb-logo-pick">${cbLogoHtml(preview,52)}<label class="btn cb-upload">Choose image<input id="cb-logo-file" type="file" accept="image/png,image/jpeg,image/webp,image/gif,image/svg+xml"></label>${f.logo?'<button type="button" class="btn" data-cb-clear-logo>Remove logo</button>':''}</div><small>PNG, JPEG, WebP, GIF or SVG. It is resized to a small square. Without a logo the badge shows the first letter.</small></div>
  <label class="cb-check"><input id="cb-public" type="checkbox" ${f.isPublic?'checked':''}><span>Show on the public contact page (<a href="/contact" target="_blank" rel="noopener">/contact</a>) and the reviews page</span></label>
 </div>
 <div class="cb-preview"><span class="cb-preview-label">Preview</span><div class="cb-badge cb-badge-preview">${cbLogoHtml(preview)}<span><strong>${esc(preview.platform)}</strong><small>${esc(f.url?cbDisplayUrl(f.url):'Your link')}</small></span></div></div>
 ${f.error?`<div class="alert error" role="alert">${icon('info')}<span>${esc(f.error)}</span></div>`:''}
 ${full?`<div class="alert warning">${icon('info')}<span>You already have ${limits.badges} badges, the most allowed. Remove one to add another.</span></div>`:''}
 <div class="cb-actions"><button class="btn primary" type="submit" ${CB.busy||full?'disabled':''}>${CB.busy?'Saving…':editing?'Save changes':'Add contact badge'}</button>${editing||f.url||f.platform||f.logo?`<button class="btn" type="button" data-cb-cancel>${editing?'Cancel edit':'Clear'}</button>`:''}</div>
 </form></section>`;
}

function cbListHtml(){
 const list=CB.data?.badges||[],manage=cbCanManage();
 if(!list.length)return `<section class="cb-panel"><h2>Your contact badges</h2><p class="cb-empty">${manage?'No contact badges yet. Add the first one above.':'No contact badges have been set up yet. An admin can add them.'}</p></section>`;
 return `<section class="cb-panel"><div class="cb-panel-head"><div><h2>Your contact badges</h2><p>${manage?'Copy a link to send it to a customer. Use the arrows to change the order on the public page.':'Copy a link to send it to a customer.'}</p></div><span class="cb-count">${list.length} badge${list.length===1?'':'s'}</span></div>
 <ul class="cb-list">${list.map((b,i)=>`<li class="cb-row"><div class="cb-badge">${cbLogoHtml(b)}<span><strong>${esc(b.platform)}</strong><small>${esc(cbDisplayUrl(b.url))}</small></span></div>
  <div class="cb-tags"><span class="cb-tag">${esc(CB_KIND[b.kind]||'Link')}</span><span class="cb-tag ${b.isPublic?'cb-public':'cb-private'}">${b.isPublic?'Public':'Staff only'}</span></div>
  <div class="cb-row-actions"><button type="button" class="btn" data-cb-copy="${esc(b.id)}">Copy link</button><a class="btn" href="${esc(b.url)}"${b.kind==='web'?' target="_blank" rel="noopener noreferrer"':''}>Open</a>${manage?`<button type="button" class="btn" data-cb-edit="${esc(b.id)}">Edit</button><button type="button" class="icon-btn" data-cb-move="up" data-cb-id="${esc(b.id)}" aria-label="Move ${esc(b.platform)} up" ${i===0||CB.busy?'disabled':''}>↑</button><button type="button" class="icon-btn" data-cb-move="down" data-cb-id="${esc(b.id)}" aria-label="Move ${esc(b.platform)} down" ${i===list.length-1||CB.busy?'disabled':''}>↓</button><button type="button" class="btn cb-remove" data-cb-remove="${esc(b.id)}" ${CB.busy?'disabled':''}>Remove</button>`:''}</div></li>`).join('')}</ul></section>`;
}

function cbDraw(view){
 if(!cbCurrent(view))return;
 const body=$('#cb-body');if(!body)return;
 body.innerHTML=(cbCanManage()?cbFormHtml():'')+cbListHtml();
 cbBind(view);
}
function cbReadForm(){const f=CB.form;f.url=String($('#cb-url')?.value||'').trim();f.platform=String($('#cb-platform')?.value||'').trim();f.isPublic=!!$('#cb-public')?.checked;}
function cbRedrawPreview(){
 const f=CB.form,box=$('.cb-badge-preview');if(!box)return;const preview={platform:f.platform||'Platform name',logo:f.logo,url:f.url};
 box.innerHTML=`${cbLogoHtml(preview)}<span><strong>${esc(preview.platform)}</strong><small>${esc(f.url?cbDisplayUrl(f.url):'Your link')}</small></span>`;
 const pick=$('.cb-logo-pick .cb-logo');if(pick)pick.outerHTML=cbLogoHtml(preview,52);
}
async function cbSend(view,payload,okMessage){
 CB.busy=true;cbDraw(view);
 try{const data=await api('/api/contact-badges',{method:'POST',body:payload});if(!cbCurrent(view))return false;CB.data=data;toast(okMessage);return true;}
 catch(error){if(!cbCurrent(view))return false;if(CB.form&&payload.action==='save')CB.form.error=companyText(error?.message||'The badge could not be saved.');else toast(error?.message||'That change could not be saved.',true);if(error?.status===409&&(error?.code||error?.data?.code)==='CONTACT_BADGE_CONFLICT')void cbLoad(view,true);return false;}
 finally{if(cbCurrent(view)){CB.busy=false;cbDraw(view);}}
}
function cbBind(view){
 const form=$('#cb-form');
 if(form){
  for(const id of ['#cb-url','#cb-platform'])$(id)?.addEventListener('input',()=>{cbReadForm();cbRedrawPreview();});
  $('#cb-public')?.addEventListener('change',cbReadForm);
  $('#cb-logo-file')?.addEventListener('change',async event=>{const file=event.target.files?.[0];if(!file)return;cbReadForm();try{const logo=await cbResizeLogo(file);if(!cbCurrent(view))return;CB.form.logo=logo;CB.form.error='';cbDraw(view);}catch(error){if(!cbCurrent(view))return;CB.form.error=error.message;cbDraw(view);}});
  form.addEventListener('submit',async event=>{event.preventDefault();if(CB.busy)return;cbReadForm();const f=CB.form;
   const problem=f.platform.length<2?'Enter the platform name (at least 2 characters).':cbUrlProblem(f.url);
   if(problem){f.error=problem;cbDraw(view);$(f.platform.length<2?'#cb-platform':'#cb-url')?.focus();return;}
   f.error='';const editing=!!f.id;const payload={action:'save',platform:f.platform,url:f.url,logo:f.logo||'',isPublic:f.isPublic};if(editing){payload.id=f.id;payload.revision=f.revision;}
   if(await cbSend(view,payload,editing?'Contact badge saved.':'Contact badge added.'))CB.form=cbBlankForm(),cbDraw(view);});
 }
 for(const el of $$('[data-cb-preset]'))el.onclick=()=>{cbReadForm();CB.form.platform=el.dataset.cbPreset;CB.form.url=el.dataset.cbUrl;CB.form.error='';cbDraw(view);const input=$('#cb-url');if(input){input.focus();input.setSelectionRange(input.value.length,input.value.length);}};
 const clear=$('[data-cb-clear-logo]');if(clear)clear.onclick=()=>{cbReadForm();CB.form.logo='';cbDraw(view);};
 const cancel=$('[data-cb-cancel]');if(cancel)cancel.onclick=()=>{CB.form=cbBlankForm();cbDraw(view);};
 for(const el of $$('[data-cb-copy]'))el.onclick=async()=>{const b=(CB.data?.badges||[]).find(x=>x.id===el.dataset.cbCopy);if(!b)return;const text=b.url.replace(/^(tel|sms|mailto):/,'');try{await navigator.clipboard.writeText(b.kind==='web'?b.url:text);toast(`${b.platform} link copied.`);}catch{toast('The browser could not copy the link. Select it and copy it instead.',true);}};
 for(const el of $$('[data-cb-edit]'))el.onclick=()=>{const b=(CB.data?.badges||[]).find(x=>x.id===el.dataset.cbEdit);if(!b)return;CB.form={id:b.id,revision:b.revision,platform:b.platform,url:b.url,logo:b.logo||'',isPublic:b.isPublic,error:''};cbDraw(view);$('#cb-config-title')?.scrollIntoView({behavior:'smooth',block:'start'});$('#cb-platform')?.focus({preventScroll:true});};
 for(const el of $$('[data-cb-move]'))el.onclick=()=>{if(CB.busy)return;void cbSend(view,{action:'move',id:el.dataset.cbId,direction:el.dataset.cbMove},'Order updated.');};
 for(const el of $$('[data-cb-remove]'))el.onclick=()=>{const b=(CB.data?.badges||[]).find(x=>x.id===el.dataset.cbRemove);if(!b||CB.busy)return;if(!confirm(`Remove the ${b.platform} badge? It disappears from the public page too.`))return;if(CB.form?.id===b.id)CB.form=cbBlankForm();void cbSend(view,{action:'delete',id:b.id},`${b.platform} badge removed.`);};
}
async function cbLoad(view,keepForm=false){
 const data=await api('/api/contact-badges');if(!cbCurrent(view))return;CB.data=data;
 if(!keepForm||!CB.form)CB.form=cbBlankForm();else if(CB.form.id){const b=data.badges.find(x=>x.id===CB.form.id);if(b){CB.form.revision=b.revision;CB.form.error='This badge was changed by someone else. Their version is shown in the list; your edits are still in the form. Save again to replace it.';}else CB.form=cbBlankForm();}
 cbDraw(view);
}
async function renderContactBadges({requestId}){
 CB.epoch++;const view={epoch:CB.epoch,owner:cbOwner(),requestId,path:'contact-badges'};CB.view=view;CB.busy=false;
 const manage=cbCanManage();
 $('#page').innerHTML=pageHeader('Contact badges',manage?'Your contact channels: a link, a platform name and a logo for each. Teammates copy them for customers; public ones appear on the contact page.':'Copy the company’s official contact links to share with customers.',`<a class="btn" href="/contact" target="_blank" rel="noopener">${icon('link')}Public contact page</a>`,'COMPANY CONTACT')+'<div id="cb-body" class="cb-space"><p class="cb-empty">Loading contact badges…</p></div>';
 await cbLoad(view);
}

/* ---------- routing hooks (wrap the shell's router without editing it) ---------- */
function cbInsertNav(){
 const nav=$('#admin-nav');if(!nav||!S.user||S.meta?.contactBadges?.canRead!==true)return;const inner=String(nav.innerHTML||'');if(inner.includes('data-route="contact-badges"'))return;
 const html=`<button type="button" class="nav-item" data-route="contact-badges">${CB_ICON}Contact badges</button>`;
 const at=inner.indexOf('data-route="settings"');
 nav.innerHTML=at<0?inner+html:inner.slice(0,inner.lastIndexOf('<button',at))+html+inner.slice(inner.lastIndexOf('<button',at));
 cbMarkNav();
}
function cbMarkNav(){if(splitRoute(S.route||'').path!=='contact-badges')return;$$('.nav-item').forEach(el=>{const on=el.dataset.route==='contact-badges';el.classList.toggle('active',on);if(on)el.setAttribute('aria-current','page');else el.removeAttribute('aria-current');});}
const cbBaseNormalizeRoute=normalizeRoute,cbBaseBuildNav=buildNav,cbBaseNavigate=navigate,cbBaseRenderRoute=renderRoute;
normalizeRoute=function(route){const {path}=splitRoute(route);if(path==='contact-badges'||path==='settings/contact-badges')return 'contact-badges';return cbBaseNormalizeRoute(route);};
buildNav=function(){const result=cbBaseBuildNav.apply(this,arguments);if(S.user)cbInsertNav();return result;};
navigate=function(route,options){const result=cbBaseNavigate.call(this,route,options);if(splitRoute(S.route||'').path==='contact-badges'){const crumb=$('#breadcrumb-current');if(crumb)crumb.textContent='Contact badges';}return result;};
renderRoute=async function(options={}){
 const {path}=splitRoute(S.route||'');
 if(path!=='contact-badges'){pauseContactBadgesView();return cbBaseRenderRoute.call(this,options);}
 const request=++S.request;
 for(const pause of ['pauseOrderDeskView','pauseTeamChatView','pauseChatWorkspaceView','pauseCrmView','pauseCollaborationView','clearTeamPresenceView','pauseReviewsWorkspaceView','pauseLogisticsView','pauseInventoryView','pauseOwnerView','pauseFinanceView'])if(typeof globalThis[pause]==='function')globalThis[pause]();
 cbMarkNav();const crumb=$('#breadcrumb-current');if(crumb)crumb.textContent='Contact badges';
 try{if(S.meta?.contactBadges?.canRead!==true)throw new Error('Your account cannot open the contact badges.');await renderContactBadges({requestId:request});}
 catch(error){if(request===S.request&&S.user)$('#page').innerHTML=pageHeader('Contact badges unavailable','The contact badges did not load.')+errorPanel(companyText(error?.message||'Try again.'));}
};
