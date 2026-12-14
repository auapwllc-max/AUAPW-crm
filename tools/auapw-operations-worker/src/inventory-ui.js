/* Inventory catalog: Makes -> Models -> Parts, the same path the public website uses, and a product page
   laid out like the website's product page. Edit mode makes every field and every tab editable. Saves are
   kept in the operations database as pending website changes: website sync stays off until the owner
   approves it, and nothing on this page can switch it on. */
const INV={epoch:0,product:null,mode:'view',tab:'overview',draft:null,base:null,baseRevision:null,conflicts:[],errors:{},message:'',saving:false,preview:false,historyField:'',gallery:0,requestId:'',refreshing:false,repaintTimer:0,pointerDown:false,refreshPending:false};
const INV_STOCK=[['all','All stock'],['in_stock','In stock'],['low','Low stock (1–2)'],['out_of_stock','Out of stock']];
const INV_SORTS=[['year_desc','Newest year first'],['year_asc','Oldest year first'],['price_asc','Price: low to high'],['price_desc','Price: high to low'],['name','Name']];
const INV_LABELS={in_stock:'In stock',out_of_stock:'Out of stock',backorder:'Backorder',buy_now:'Buy now',quote:'Quote only',draft:'Draft',published:'Published',archived:'Archived',used:'Used',new:'New',refurbished:'Refurbished',remanufactured:'Remanufactured',USD:'USD'};
const INV_SYNC_OFF='Website sync is off until the owner approves it.';
function inventoryAllowed(){return !!S.user&&S.meta.inventory?.canRead===true;}
function inventoryCanEdit(){return inventoryAllowed()&&S.meta.inventory?.canEdit===true&&INV.product?.canEdit!==false;}
function pauseInventoryView(){INV.epoch++;INV.saving=false;INV.refreshPending=false;clearTimeout(INV.repaintTimer);}
/** Product paints and saves only touch the page while the product route is still the one shown. */
function invOnProductRoute(){return typeof S==='object'&&typeof S.route==='string'&&S.route.startsWith('inventory/product');}
function invMoney(cents){if(cents===null||cents===undefined||cents==='')return '—';const n=Number(cents);if(!Number.isFinite(n))return '—';return '$'+(n/100).toLocaleString('en-US',{minimumFractionDigits:n%100?2:0,maximumFractionDigits:2});}
function invYears(from,to){if(!from&&!to)return 'Years not set';if(!to||from===to)return String(from||to);if(!from)return String(to);return `${from}–${to}`;}
function invInitials(name){const words=String(name||'?').split(/[\s-]+/).filter(Boolean);return (words.length>1?words[0][0]+words[1][0]:String(name||'?').slice(0,3)).toUpperCase();}
function invHue(name){let h=0;for(const c of String(name||''))h=(h*31+c.charCodeAt(0))%360;return h;}
function invRoute(view,params={}){const q=new URLSearchParams();for(const [k,v] of Object.entries(params))if(v!==undefined&&v!==null&&v!=='')q.set(k,v);const s=q.toString();return 'inventory/'+view+(s?'?'+s:'');}
function invLabel(value){return INV_LABELS[value]||human(value);}
function invStock(qty,availability){
 if(qty===0||availability==='out_of_stock')return {label:'Out of stock',cls:'bad'};
 if(availability==='backorder')return {label:'Backorder',cls:'warn'};
 if(typeof qty==='number'&&qty>0&&qty<=2)return {label:`Low stock · ${qty}`,cls:'warn'};
 if(typeof qty==='number'&&qty>0)return {label:`In stock · ${qty}`,cls:'good'};
 return {label:'In stock',cls:'good'};
}
function invSafeUrl(url){const u=String(url||'');return /^https:\/\/[^\s"'<>\\]+$/i.test(u)||/^\/(?:product-images|images|uploads)\/[A-Za-z0-9_./-]+$/.test(u)?u:'';}
function invImage(url,alt,cls=''){const safe=invSafeUrl(url);return `<span class="inv-img ${cls}${safe?'':' is-empty'}">${safe?`<img src="${esc(safe)}" alt="${esc(alt)}" loading="lazy" referrerpolicy="no-referrer" data-inv-img>`:''}<span class="inv-img-fallback" aria-hidden="true">${icon('parts')}</span></span>`;}
function invCrumbs(items){return `<nav class="inv-crumbs" aria-label="Inventory path">${items.map((item,index)=>index===items.length-1?`<span aria-current="page">${esc(item[0])}</span>`:`<button type="button" data-route="${esc(item[1])}">${esc(item[0])}</button><span class="inv-sep" aria-hidden="true">›</span>`).join('')}</nav>`;}
function invSections(active){const tabs=[['makes','Catalog by make',invRoute('makes')],['queue','Website publish queue',invRoute('queue')],['table','Table view','records/parts']];return `<nav class="inv-sections" aria-label="Inventory views">${tabs.map(([key,label,route])=>`<button type="button" class="btn small ${key===active?'primary':''}" data-route="${esc(route)}"${key===active?' aria-current="page"':''}>${esc(label)}</button>`).join('')}</nav>`;}
function invSyncNotice(extra=''){return `<div class="alert warning inv-sync">${icon('shield')}<div><p><strong>${esc(INV_SYNC_OFF)}</strong> Saved edits are kept as pending website changes in the operations database. The public website is not changed.${extra?' '+esc(extra):''}</p></div></div>`;}
function invIndexBar(data){
 const index=data.index||{},can=S.meta.inventory?.canRefreshIndex===true;
 const text=index.status==='empty'?'The browse index has not been built yet.':index.status==='running'?`Indexing… ${num(index.indexed)} products so far.`:`${num(index.indexed)} products indexed${index.finishedAt?' · refreshed '+datetime(index.finishedAt):''}.`;
 return `<div class="inv-indexbar">${icon('database')}<span>${esc(text)} Product pages always read the current staging record.</span>${can?`<button type="button" class="btn small" data-inv-action="refresh-index"${INV.refreshing?' disabled':''}>${icon('refresh')}${INV.refreshing?'Indexing…':index.status==='empty'?'Build index':'Refresh index'}</button>`:''}</div>`;
}
function invEmptyIndex(){const can=S.meta.inventory?.canRefreshIndex===true;return empty('Build the inventory index','The catalog groups staging products by make and model. Build the index once to browse; it reads the staging catalog and changes nothing there.','database',can?`<button type="button" class="btn primary" data-inv-action="refresh-index">${icon('refresh')}Build index</button>`:'<p class="muted">Ask an administrator or the buying team to build the index.</p>');}
function invSearchForm(value=''){return `<form class="inv-search" data-inv-form="search" role="search"><label class="sr-only" for="inv-search">Search all parts</label><input id="inv-search" name="search" type="search" maxlength="120" placeholder="Search all parts by title, SKU or ID" value="${esc(value)}"><button class="btn primary" type="submit">${icon('search')}Search</button></form>`;}

async function renderInventoryWorkspace({view,params,requestId}){
 pauseInventoryView();const epoch=INV.epoch,current=()=>epoch===INV.epoch&&requestId===S.request;
 if(!inventoryAllowed()){$('#page').innerHTML=pageHeader('Inventory not available','The inventory catalog is not available for this account.');return;}
 if(view==='make')return invRenderModels(params,current);
 if(view==='model')return invRenderParts(params,current);
 if(view==='product')return invRenderProduct(params,current);
 if(view==='queue')return invRenderQueue(current);
 if(params.get('search'))return invRenderParts(params,current);
 return invRenderMakes(current);
}

/* ---------- makes ---------- */
async function invRenderMakes(current){
 const data=await api('/api/inventory/makes');if(!current())return;const t=data.totals||{};
 const tiles=(data.makes||[]).map(make=>`<button type="button" class="inv-make" data-route="${esc(invRoute('make',{make:make.slug}))}"><span class="inv-logo" style="--inv-hue:${invHue(make.make)}">${esc(invInitials(make.make))}</span><strong>${esc(make.make)}</strong><span class="inv-sub">${esc(num(make.parts))} part${make.parts===1?'':'s'} · ${esc(num(make.models))} model${make.models===1?'':'s'}</span><span class="inv-sub">${esc(invYears(make.yearFrom,make.yearTo))}</span><span class="inv-chips"><span class="badge good">${esc(num(make.inStock))} in stock</span>${make.edited?`<span class="badge blue">${esc(num(make.edited))} edited</span>`:''}</span></button>`).join('');
 $('#page').innerHTML=pageHeader('Inventory catalog','Browse parts by make, then model, the same way the website does. Open a part to see and edit its product page.','', 'INVENTORY')+invSections('makes')+invSyncNotice()+invIndexBar(data)
  +(data.index?.status==='empty'?invEmptyIndex():`${invSearchForm()}<section class="metrics inv-metrics">${[['Makes',t.makes,'grid'],['Parts',t.parts,'parts'],['Edited in portal',t.edited,'note'],['Pending website changes',t.pendingChanges,'clock']].map(([label,value,ico])=>`<div class="metric"><div class="metric-label">${esc(label)}${icon(ico)}</div><div class="metric-value">${esc(num(value||0))}</div></div>`).join('')}</section>
  ${t.pendingChanges?`<div class="inv-pending-strip">${icon('clock')}<span>${esc(num(t.pendingChanges))} saved change set${t.pendingChanges===1?' is':'s are'} waiting for website publish.</span><button type="button" class="btn small" data-route="${esc(invRoute('queue'))}">Open publish queue</button></div>`:''}
  <section class="inv-grid inv-makes" aria-label="Makes">${tiles||empty('No makes found','The index has no products yet.','parts')}</section>`);
}

/* ---------- models ---------- */
async function invRenderModels(params,current){
 const slug=params.get('make')||'';const data=await api('/api/inventory/models?make='+encodeURIComponent(slug));if(!current())return;
 const name=data.make?.name||slug;
 const cards=(data.models||[]).map(model=>`<button type="button" class="inv-model" data-route="${esc(invRoute('model',{make:slug,model:model.slug}))}"><span class="inv-model-head"><strong>${esc(name)} ${esc(model.model)}</strong>${icon('arrow')}</span><span class="inv-years">${esc(invYears(model.yearFrom,model.yearTo))}</span><span class="inv-sub">${esc(num(model.parts))} part${model.parts===1?'':'s'} · ${model.priceMin?esc(invMoney(model.priceMin))+(model.priceMax&&model.priceMax!==model.priceMin?' – '+esc(invMoney(model.priceMax)):''):'Call for price'}</span><span class="inv-chips">${(model.partTypes||[]).map(type=>`<span class="badge">${esc(type)}</span>`).join('')}<span class="badge good">${esc(num(model.inStock))} in stock</span>${model.edited?`<span class="badge blue">${esc(num(model.edited))} edited</span>`:''}</span></button>`).join('');
 $('#page').innerHTML=invCrumbs([['Inventory',invRoute('makes')],[name,'']])+pageHeader(`${name} parts`,`Every ${name} model with indexed parts. Choose a model to see its parts.`,'','INVENTORY · MAKE')+invSections('makes')+invIndexBar(data)
  +(data.index?.status==='empty'?invEmptyIndex():`<section class="inv-grid inv-models" aria-label="${esc(name)} models">${cards||empty('No models','This make has no indexed parts.','parts')}</section>`);
}

/* ---------- parts ---------- */
async function invRenderParts(params,current){
 const make=params.get('make')||'',model=params.get('model')||'';
 const query=new URLSearchParams();for(const key of ['make','model','search','partType','year','stock','priceMin','priceMax','sort','page'])if(params.get(key))query.set(key,params.get(key));
 const data=await api('/api/inventory/parts?'+query.toString());if(!current())return;
 const makeName=data.make?.name||make,modelName=data.model?.name||model,title=model?`${makeName} ${modelName} parts`:make?`${makeName} parts`:`Search results for “${params.get('search')}”`;
 const crumbs=[['Inventory',invRoute('makes')]];if(make)crumbs.push([makeName,invRoute('make',{make})]);if(model)crumbs.push([modelName,'']);if(!make)crumbs.push(['Search','']);
 const v=key=>params.get(key)||'';
 const filters=`<form class="inv-filters" data-inv-form="filters" data-make="${esc(make)}" data-model="${esc(model)}">
  <label>Part type<select name="partType"><option value="">All part types</option>${(data.partTypes||[]).map(type=>`<option value="${esc(type.name)}"${type.name.toLowerCase()===v('partType').toLowerCase()?' selected':''}>${esc(type.name)} (${esc(num(type.count))})</option>`).join('')}</select></label>
  <label>Year<input name="year" type="number" inputmode="numeric" min="1900" max="2100" placeholder="Any" value="${esc(v('year'))}"></label>
  <label>Stock<select name="stock">${INV_STOCK.map(([key,label])=>`<option value="${key}"${(v('stock')||'all')===key?' selected':''}>${esc(label)}</option>`).join('')}</select></label>
  <label>Min price ($)<input name="priceMin" type="number" min="0" step="1" placeholder="0" value="${esc(v('priceMin'))}"></label>
  <label>Max price ($)<input name="priceMax" type="number" min="0" step="1" placeholder="Any" value="${esc(v('priceMax'))}"></label>
  <label>Sort<select name="sort">${INV_SORTS.map(([key,label])=>`<option value="${key}"${(v('sort')||'year_desc')===key?' selected':''}>${esc(label)}</option>`).join('')}</select></label>
  <label class="inv-filter-search">Search<input name="search" type="search" maxlength="120" placeholder="Title, SKU or ID" value="${esc(v('search'))}"></label>
  <div class="inv-filter-actions"><button class="btn primary" type="submit">${icon('filter')}Apply</button><button class="btn" type="button" data-inv-action="clear-filters">Clear</button></div></form>`;
 const cards=(data.rows||[]).map(row=>{const stock=invStock(row.stockQty,row.availability);return `<button type="button" class="inv-card" data-route="${esc(invRoute('product',{id:row.id}))}">${invImage(row.imageUrl,row.name,'inv-card-img')}<span class="inv-card-body"><span class="inv-chips"><span class="badge blue">${esc(row.partType||'Part')}</span>${row.edited?'<span class="badge">Edited</span>':''}${row.status&&row.status!=='published'?`<span class="badge warn">${esc(invLabel(row.status))}</span>`:''}</span><strong class="inv-card-title">${esc(row.name)}</strong><span class="inv-sub">${esc(row.make)} ${esc(row.model)} · ${esc(invYears(row.yearFrom,row.yearTo))}${row.sku?' · SKU '+esc(row.sku):''}</span><span class="inv-card-foot"><span class="inv-price">${row.priceCents>0?esc(invMoney(row.priceCents)):'Call for price'}</span><span class="badge ${stock.cls}">${esc(stock.label)}</span></span></span></button>`;}).join('');
 const pages=Math.max(1,Math.ceil((data.total||0)/(data.pageSize||24))),page=data.page||1,pageRoute=n=>{const q=Object.fromEntries(query);q.page=n;return invRoute(model||make?'model':'makes',q);};
 const pager=pages>1?`<nav class="inv-pager" aria-label="Pages"><button type="button" class="btn small" data-route="${esc(pageRoute(page-1))}"${page<=1?' disabled':''}>Previous</button><span>Page ${esc(page)} of ${esc(pages)}</span><button type="button" class="btn small" data-route="${esc(pageRoute(page+1))}"${page>=pages?' disabled':''}>Next</button></nav>`:'';
 $('#page').innerHTML=invCrumbs(crumbs)+pageHeader(title,`${num(data.total||0)} matching part${data.total===1?'':'s'}. Open a part to see its product page.`,'','INVENTORY · PARTS')+invSections('makes')+invIndexBar(data)
  +(data.index?.status==='empty'?invEmptyIndex():filters+`<section class="inv-grid inv-cards" aria-label="Parts">${cards||empty('No parts match','Change or clear the filters.','filter')}</section>`+pager);
}

/* ---------- product page ---------- */
function invField(key){return (INV.product?.fields||[]).find(field=>field.key===key);}
function invValues(){return INV.mode==='edit'&&INV.draft?INV.draft:INV.product.values;}
function invClone(value){return JSON.parse(JSON.stringify(value));}
function invSame(a,b){return JSON.stringify(a??null)===JSON.stringify(b??null);}
function invChangedKeys(){if(!INV.draft)return [];return (INV.product.fields||[]).map(field=>field.key).filter(key=>!invSame(INV.draft[key],INV.product.values[key]));}
async function invRenderProduct(params,current){
 const id=params.get('id')||'';if(!id){$('#page').innerHTML=pageHeader('Choose a part','Open a part from the catalog.')+invSections('makes');return;}
 if(INV.product?.id!==id){INV.mode='view';INV.draft=null;INV.base=null;INV.baseRevision=null;INV.conflicts=[];INV.errors={};INV.message='';INV.tab='overview';INV.preview=false;INV.historyField='';INV.gallery=0;}
 const view=await api('/api/inventory/products/'+encodeURIComponent(id));if(!current())return;
 if(INV.mode==='edit'&&INV.draft&&INV.base&&view.revision!==INV.baseRevision)invRebaseDraft(view);
 INV.product=view;if(!view.canEdit&&INV.mode==='edit'){INV.mode='view';INV.draft=null;INV.base=null;INV.conflicts=[];}
 invPaint();
}
/* A colleague saved while this draft was open. The new draft is the latest saved values plus only the fields this
   user changed from the values they started with, so a save never sends a colleague's field back. A field both
   people changed keeps this user's value and is flagged as a conflict to review before saving. */
function invRebaseDraft(view){
 const keys=(view.fields||INV.product?.fields||[]).map(field=>field.key);
 const mine=keys.filter(key=>!invSame(INV.draft[key],INV.base[key]));
 const theirs=new Set(keys.filter(key=>!invSame(view.values[key],INV.base[key])));
 const draft=invClone(view.values);for(const key of mine)draft[key]=invClone(INV.draft[key]);
 const conflicts=mine.filter(key=>theirs.has(key)&&!invSame(view.values[key],INV.draft[key]));
 INV.draft=draft;INV.base=invClone(view.values);INV.baseRevision=view.revision;INV.conflicts=conflicts;INV.errors={};
 const label=key=>(view.fields||[]).find(field=>field.key===key)?.label||key;
 INV.message=theirs.size?(conflicts.length?`Someone else saved this product while you were editing. Their changes are loaded. You both changed ${conflicts.map(label).join(', ')}: your value is kept. Check it before saving.`:'Someone else saved this product while you were editing. Their changes are loaded and your unsaved edits are kept.'):'';
}
function invPaint(){
 const p=INV.product;if(!p||!invOnProductRoute())return;const values=invValues(),site=p.website||{};
 const makeSlug=String(p.values.make||'').toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-+|-+$/g,'')||'unassigned',modelSlug=String(p.values.model||'').toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-+|-+$/g,'')||'other';
 const crumbs=invCrumbs([['Inventory',invRoute('makes')],[p.values.make||'Unassigned',invRoute('make',{make:makeSlug})],[p.values.model||'Other',invRoute('model',{make:makeSlug,model:modelSlug})],[p.values.name||p.id,'']]);
 const editing=INV.mode==='edit',dirty=editing&&invChangedKeys().length;
 const actions=`<div class="inv-actions" role="toolbar" aria-label="Product actions"><button type="button" class="btn ${INV.preview?'primary':''}" data-inv-action="toggle-preview" aria-pressed="${INV.preview?'true':'false'}">${icon('link')}Website preview</button>${editing?`<button type="button" class="btn" data-inv-action="cancel-edit"${INV.saving?' disabled':''}>Cancel</button><button type="button" class="btn primary" data-inv-action="save"${INV.saving?' disabled':''}>${INV.saving?'<span class="spinner"></span>Saving…':icon('check')+'Save changes'}<span data-inv-dirty>${dirty?` (${dirty})`:''}</span></button>`:p.canEdit?`<button type="button" class="btn primary" data-inv-action="edit">${icon('note')}Edit product</button>`:'<span class="badge">View only</span>'}</div>`;
 const pending=p.pending?.count?` ${p.pending.count} change set${p.pending.count===1?' is':'s are'} pending for this product.`:'';
 const errorList=Object.entries(INV.errors);
 $('#page').innerHTML=crumbs+`<header class="page-header inv-product-header"><div><div class="eyebrow">INVENTORY · PRODUCT</div><h1>${esc(values.name||p.id)}</h1><p>${editing?'Edit mode: every field and tab below can be changed. Save keeps the change in the portal as a pending website change.':'This is the product page as staff see it. Use Website preview to see the public layout.'}</p></div>${actions}</header>`
  +invSyncNotice(pending.trim())
  +(INV.message?`<div class="alert error inv-message" role="alert">${icon('info')}<div><p>${esc(INV.message)}</p>${errorList.length?`<ul>${errorList.map(([key,msg])=>`<li>${esc(msg)}</li>`).join('')}</ul>`:''}</div></div>`:'')
  +(INV.preview?invSiteHTML(values,p):invProductHTML(values,p,editing))
  +(editing?`<div class="inv-savebar" role="region" aria-label="Unsaved changes"><span>${dirty?`${dirty} unsaved change${dirty===1?'':'s'}`:'No changes yet'}</span><button type="button" class="btn" data-inv-action="cancel-edit"${INV.saving?' disabled':''}>Cancel</button><button type="button" class="btn primary" data-inv-action="save"${INV.saving?' disabled':''}>Save changes</button></div>`:'');
}
function invGallery(values,name){
 const images=(values.images||[]).filter(invSafeUrl),index=Math.min(INV.gallery,Math.max(0,images.length-1));
 return `<div class="inv-gallery">${invImage(images[index],name,'inv-gallery-main')}${images.length>1?`<div class="inv-thumbs" role="list">${images.map((url,i)=>`<button type="button" role="listitem" class="inv-thumb${i===index?' is-active':''}" data-inv-action="gallery" data-index="${i}" aria-label="Show image ${i+1}">${invImage(url,'','inv-thumb-img')}</button>`).join('')}</div>`:''}${images.length?'':'<p class="inv-sub">No product image yet. Add image URLs in the Images tab.</p>'}</div>`;
}
function invFits(values){return values.compatibility||[values.make,values.model,invYears(values.year_from,values.year_to)].filter(Boolean).join(' ');}
function invPriceBlock(values){
 const tiers=[['Saver','Higher mileage',values.tier_saver_cents],['Standard','Average mileage',values.tier_standard_cents],['Premium','Lowest mileage',values.tier_premium_cents]].filter(t=>t[2]!==null&&t[2]!==undefined);
 const price=values.sales_mode==='quote'||!(values.price_cents>0)?'<span class="inv-bigprice">Call for price</span>':`<span class="inv-bigprice">${esc(invMoney(values.price_cents))}</span>${values.compare_at_cents>values.price_cents?`<s class="inv-was">${esc(invMoney(values.compare_at_cents))}</s>`:''}`;
 return `<div class="inv-priceblock"><div>${price}<span class="inv-sub"> ${esc(invLabel(values.sales_mode))}</span></div>${tiers.length?`<div class="inv-tiers">${tiers.map(([label,hint,cents])=>`<span class="inv-tier"><strong>${esc(label)}</strong><span>${esc(invMoney(cents))}</span><small>${esc(hint)}</small></span>`).join('')}</div>`:''}</div>`;
}
function invProductHTML(values,p,editing){
 const edited=new Set(p.edited||[]),hero=invHeroHTML(values,p);
 const tabs=`<div class="inv-tabs" role="tablist" aria-label="Product sections">${(p.tabs||[]).map(([key,label])=>{const count=key==='history'?(p.history||[]).length:(p.fields||[]).filter(f=>f.tab===key&&edited.has(f.key)).length;return `<button type="button" role="tab" id="inv-tab-${key}" aria-controls="inv-panel" aria-selected="${INV.tab===key?'true':'false'}" class="inv-tab${INV.tab===key?' is-active':''}" data-inv-action="tab" data-tab="${key}">${esc(label)}${count?`<span class="inv-count">${esc(count)}</span>`:''}</button>`;}).join('')}</div>`;
 return hero+`<section class="card inv-panel">${tabs}<div class="inv-panel-body" id="inv-panel" role="tabpanel" aria-labelledby="inv-tab-${esc(INV.tab)}">${invTabHTML(values,p,editing)}</div></section>`;
}
/** The product summary at the top of the page. It holds no form controls, so it can be refreshed in place while editing. */
function invHeroHTML(values,p){
 const stock=invStock(values.stock_qty,values.availability),edited=new Set(p.edited||[]);
 return `<section class="inv-hero card">${invGallery(values,values.name)}<div class="inv-hero-info"><div class="inv-chips"><span class="badge blue">${esc(values.part_type||'Part')}</span><span class="badge ${values.status==='published'?'good':'warn'}">${esc(invLabel(values.status))}</span><span class="badge ${stock.cls}">${esc(stock.label)}</span>${edited.size?`<span class="badge">${esc(edited.size)} field${edited.size===1?'':'s'} edited in portal</span>`:''}</div>
  <h2 class="inv-title">${esc(values.name)}</h2><p class="inv-sub">SKU: ${esc(values.sku||p.id)} · Condition: ${esc(invLabel(values.condition))}${typeof values.stock_qty==='number'?' · Listed quantity: '+esc(values.stock_qty):''}</p>
  ${invPriceBlock(values)}
  <div class="inv-keyspecs">${[['Condition',invLabel(values.condition)],['Warranty',values.warranty||p.defaults?.warranty],['Shipping',values.shipping_label||p.defaults?.shipping_label],['Fits',invFits(values)]].map(([k,v])=>`<div><span>${esc(k)}</span><strong>${esc(v||'—')}</strong></div>`).join('')}</div>
  ${values.short_description?`<p class="inv-short">${esc(values.short_description)}</p>`:''}
  <p class="inv-sub">${p.lastEditedAt?`Last edited in portal by ${esc(p.lastEditedBy||'staff')} · ${esc(datetime(p.lastEditedAt))}`:'Not edited in the portal yet. Values come from the staging catalog.'}</p></div></section>`;
}
function invOptionsFor(field,p){
 if(field.type==='select')return field.options.map(value=>[value,invLabel(value)]);
 if(field.type==='ref'){const list=(p.options||{})[field.ref]||[];return [['','None'],...list.map(item=>[item.id,item.name])];}
 return [];
}
function invDisplay(field,value,p){
 if(value===null||value===undefined||value==='')return '<span class="inv-empty">Not set</span>';
 if(field.type==='money')return esc(invMoney(value));
 if(field.type==='boolean')return value?'Yes':'No';
 if(field.type==='select')return esc(invLabel(value));
 if(field.type==='ref'){const item=((p.options||{})[field.ref]||[]).find(x=>x.id===String(value));return esc(item?item.name:String(value));}
 if(field.type==='textarea')return `<span class="inv-pre">${esc(value)}</span>`;
 return esc(String(value));
}
function invInput(field,value,p){
 const id='inv-f-'+field.key,err=INV.errors[field.key],attrs=`id="${id}" data-inv-field="${field.key}"${err?' aria-invalid="true" aria-describedby="'+id+'-err"':''}`;
 switch(field.type){
  case 'textarea':return `<textarea ${attrs} rows="${field.key==='description'?8:3}" maxlength="${field.max}">${esc(value??'')}</textarea>`;
  case 'text':case 'slug':return `<input type="text" ${attrs} maxlength="${field.max}"${field.key==='make'?' list="inv-make-list"':''} value="${esc(value??'')}">`;
  case 'select':case 'ref':{const options=invOptionsFor(field,p);if(value!==null&&value!==undefined&&value!==''&&!options.some(o=>o[0]===String(value)))options.unshift([String(value),String(value)+' (current)']);return `<select ${attrs}>${options.map(([key,label])=>`<option value="${esc(key)}"${String(value??'')===key?' selected':''}>${esc(label)}</option>`).join('')}</select>`;}
  case 'boolean':return `<label class="inv-check"><input type="checkbox" ${attrs}${value?' checked':''}><span>Yes</span></label>`;
  case 'money':return `<span class="inv-money"><span aria-hidden="true">$</span><input type="number" inputmode="decimal" step="0.01" min="0" max="1000000" ${attrs} value="${value===null||value===undefined?'':(Number(value)/100).toFixed(2)}"></span>`;
  case 'integer':return `<input type="number" inputmode="numeric" step="1" min="${field.min}" max="${field.max}" ${attrs} value="${value===null||value===undefined?'':esc(value)}">`;
  case 'date':return `<input type="date" ${attrs} value="${esc(value||'')}">`;
 }
 return '';
}
function invHistoryCount(key){return (INV.product.history||[]).filter(row=>row.field===key).length;}
function invRowMeta(field,values,p,editing){
 const edited=(p.edited||[]).includes(field.key),changed=editing&&!invSame(values[field.key],p.values[field.key]),count=invHistoryCount(field.key);
 const conflict=editing&&INV.conflicts.includes(field.key);
 return `${edited?'<span class="badge blue" title="Differs from the staging catalog">Edited</span>':''}${changed?'<span class="badge warn">Unsaved</span>':''}${conflict?'<span class="badge bad" title="Someone else also changed this field">Also changed by someone else</span>':''}${count?`<button type="button" class="inv-hist" data-inv-action="field-history" data-field="${field.key}">History (${count})</button>`:''}`;
}
function invFieldRow(field,values,p,editing){
 const err=INV.errors[field.key],meta=invRowMeta(field,values,p,editing);
 return `<div class="inv-row${field.type==='textarea'?' is-wide':''}${err?' has-error':''}" data-inv-row="${esc(field.key)}"><div class="inv-row-head">${editing?`<label for="inv-f-${field.key}">${esc(field.label)}</label>`:`<span>${esc(field.label)}</span>`}<span class="inv-row-meta">${meta}</span></div>${editing?invInput(field,values[field.key],p):`<div class="inv-value">${invDisplay(field,values[field.key],p)}</div>`}${err?`<p class="inv-err" id="inv-f-${field.key}-err">${esc(err)}</p>`:''}</div>`;
}
function invTabHTML(values,p,editing){
 const tab=INV.tab;
 if(tab==='history')return invHistoryHTML(p);
 const list=(p.fields||[]).filter(field=>field.tab===tab);
 const simple=list.filter(field=>!['specs','images'].includes(field.type));
 let html=simple.length?`<div class="inv-fields">${simple.map(field=>invFieldRow(field,values,p,editing)).join('')}</div>`:'';
 if(tab==='fitment'&&editing)html+=`<datalist id="inv-make-list">${(p.options?.makes||[]).map(m=>`<option value="${esc(m)}"></option>`).join('')}</datalist>`;
 if(tab==='specs')html+=invSpecsHTML(values,p,editing);
 if(tab==='images')html+=invImagesHTML(values,p,editing);
 if(tab==='overview')html+=`<details class="inv-system"><summary>System information (read-only)</summary><dl>${Object.entries(p.system||{}).map(([k,v])=>`<div><dt>${esc(human(k))}</dt><dd>${esc(v===null||v===undefined||v===''?'—':String(v))}</dd></div>`).join('')}</dl><p class="inv-sub">Record ID and timestamps are managed by the catalog and cannot be edited here.</p></details>`;
 if(tab==='website')html+=`<div class="inv-weburl">${icon('link')}<span>Public page path when published: <code>${esc('/brands/'+(String(values.make||'').toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-+|-+$/g,'')||'unassigned')+'/'+(values.slug||''))}</code></span></div>`;
 return html;
}
function invSpecsHTML(values,p,editing){
 const field=invField('specs'),rows=values.specs||[],err=INV.errors.specs,count=invHistoryCount('specs');
 const head=`<div class="inv-row-head inv-block-head"><span>Specifications</span><span class="inv-row-meta">${(p.edited||[]).includes('specs')?'<span class="badge blue">Edited</span>':''}${count?`<button type="button" class="inv-hist" data-inv-action="field-history" data-field="specs">History (${count})</button>`:''}</span></div>`;
 if(!field)return '';
 if(!editing)return head+(rows.length?`<table class="inv-spec-table"><tbody>${rows.map(row=>`<tr><th scope="row">${esc(row.name)}</th><td>${esc(row.value)}</td></tr>`).join('')}</tbody></table>`:'<p class="inv-empty">No specifications yet.</p>');
 return head+`<div class="inv-spec-edit">${rows.map((row,i)=>`<div class="inv-spec-row"><input type="text" id="inv-spec-${i}-name" maxlength="80" aria-label="Specification ${i+1} name" placeholder="Name (e.g. Engine size)" data-inv-spec="${i}" data-part="name" value="${esc(row.name)}"><input type="text" id="inv-spec-${i}-value" maxlength="300" aria-label="Specification ${i+1} value" placeholder="Value (e.g. 2.2L)" data-inv-spec="${i}" data-part="value" value="${esc(row.value)}"><button type="button" class="btn small" data-inv-action="spec-remove" data-index="${i}" aria-label="Remove specification ${i+1}">${icon('close')}</button></div>`).join('')}<button type="button" class="btn small" data-inv-action="spec-add"${rows.length>=40?' disabled':''}>${icon('plus')}Add specification</button>${err?`<p class="inv-err">${esc(err)}</p>`:''}</div>`;
}
function invImagesHTML(values,p,editing){
 const list=values.images||[],err=INV.errors.images,count=invHistoryCount('images');
 const head=`<div class="inv-row-head inv-block-head"><span>Image gallery (first image is the main image)</span><span class="inv-row-meta">${(p.edited||[]).includes('images')?'<span class="badge blue">Edited</span>':''}${count?`<button type="button" class="inv-hist" data-inv-action="field-history" data-field="images">History (${count})</button>`:''}</span></div>`;
 if(!editing)return head+(list.length?`<div class="inv-image-grid">${list.map((url,i)=>`<figure>${invImage(url,`Image ${i+1}`,'inv-image-tile')}<figcaption>${i===0?'Main · ':''}${esc(url)}</figcaption></figure>`).join('')}</div>`:'<p class="inv-empty">No images yet.</p>');
 return head+`<div class="inv-image-edit">${list.map((url,i)=>`<div class="inv-image-row">${invImage(url,'','inv-image-mini')}<input type="url" id="inv-image-${i}" maxlength="2048" inputmode="url" aria-label="Image ${i+1} URL" placeholder="https://…" data-inv-image="${i}" value="${esc(url)}"><span class="inv-image-tools"><button type="button" class="btn small" data-inv-action="image-up" data-index="${i}"${i===0?' disabled':''} aria-label="Move image ${i+1} up">↑</button><button type="button" class="btn small" data-inv-action="image-down" data-index="${i}"${i===list.length-1?' disabled':''} aria-label="Move image ${i+1} down">↓</button><button type="button" class="btn small" data-inv-action="image-remove" data-index="${i}" aria-label="Remove image ${i+1}">${icon('close')}</button></span></div>`).join('')}<button type="button" class="btn small" data-inv-action="image-add"${list.length>=8?' disabled':''}>${icon('plus')}Add image URL</button><p class="inv-sub">Use public https image URLs from the catalog or a site image path such as /images/engines/example.jpg. Up to 8 images.</p>${err?`<p class="inv-err">${esc(err)}</p>`:''}</div>`;
}
function invHistoryValue(row){const field=invField(row.field)||{type:'text'};const fmt=v=>v===null||v===undefined||v===''?'empty':field.type==='money'?invMoney(v):field.type==='boolean'?(v?'yes':'no'):field.type==='images'?`${v.length} image${v.length===1?'':'s'}`:field.type==='specs'?`${v.length} specification row${v.length===1?'':'s'}`:field.type==='select'?invLabel(v):String(v);return {old:fmt(row.old),new:fmt(row.new)};}
function invHistoryHTML(p){
 const rows=(p.history||[]).filter(row=>!INV.historyField||row.field===INV.historyField),fieldsWithHistory=[...new Set((p.history||[]).map(row=>row.field))];
 const select=`<label class="inv-history-filter">Field<select data-inv-history-filter><option value="">All fields</option>${fieldsWithHistory.map(key=>`<option value="${esc(key)}"${INV.historyField===key?' selected':''}>${esc(invField(key)?.label||key)}</option>`).join('')}</select></label>`;
 if(!(p.history||[]).length)return '<p class="inv-empty">No changes have been saved in the portal for this product.</p>';
 return select+`<ol class="inv-history">${rows.map(row=>{const v=invHistoryValue(row);return `<li><div><strong>${esc(row.label)}</strong><span class="inv-sub"> · revision ${esc(row.revision)}</span></div><div class="inv-diff"><span class="inv-old">${esc(v.old)}</span><span aria-hidden="true">→</span><span class="inv-new">${esc(v.new)}</span></div><div class="inv-sub">${esc(row.actorName||'Staff')} (${esc(human(row.actorRole||''))}) · ${esc(datetime(row.at))}</div></li>`;}).join('')}</ol>`;
}

/* Website preview: the public product page layout (brands/[brand]/[slug]) with the current values. */
function invSiteHTML(values,p){
 const stock=invStock(values.stock_qty,values.availability),makeSlug=String(values.make||'').toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-+|-+$/g,'')||'unassigned';
 const availability=stock.cls==='bad'?'Out of stock':values.availability==='backorder'?'Backorder':'In stock';
 const tiers=[['Saver',values.tier_saver_cents,'Higher mileage'],['Standard',values.tier_standard_cents,'Average mileage'],['Premium',values.tier_premium_cents,'Lowest mileage']].filter(t=>t[1]!==null&&t[1]!==undefined);
 const quote=values.sales_mode==='quote'||!(values.price_cents>0);
 return `<section class="inv-site" aria-label="Website preview"><div class="inv-site-banner">${icon('info')}<span>Website preview of <code>/brands/${esc(makeSlug)}/${esc(values.slug||'')}</code>${INV.mode==='edit'?' with your unsaved edits':''}. ${esc(INV_SYNC_OFF)}</span></div>
 <nav class="inv-site-crumbs" aria-label="Preview breadcrumb"><span>Home</span>›<span>Brands</span>›<span>${esc(values.make||'Unassigned')} Parts</span>›<strong>${esc(values.name)}</strong></nav>
 <div class="inv-site-hero">${invGallery(values,values.name)}<div class="inv-site-info"><span class="inv-site-pill">${esc(values.part_type||'Part')}</span><h2>${esc(values.name)}</h2><p class="inv-site-meta">SKU: ${esc(values.sku||p.id)}${values.condition?' · Condition: '+esc(invLabel(values.condition)):''}${typeof values.stock_qty==='number'?' · Listed quantity: '+esc(values.stock_qty):''}</p>
 <p class="inv-site-trust">✓ Inspected before dispatch · ✓ ${esc(values.warranty||p.defaults?.warranty||'')} warranty · ✓ Confirm VIN and fitment</p>
 ${values.description?`<p class="inv-site-desc">${esc(values.description)}</p>`:''}
 <div class="inv-site-specs">${[['Condition',invLabel(values.condition||'used')],['Warranty',values.warranty||p.defaults?.warranty],['Shipping',values.shipping_label||p.defaults?.shipping_label],['Fits',invFits(values)]].map(([k,v])=>`<div><span>${esc(k)}</span><strong>${esc(v||'—')}</strong></div>`).join('')}</div>
 <div class="inv-site-buy">${quote?'<div class="inv-site-price">Call for price</div>':tiers.length?`<div class="inv-site-tiers">${tiers.map(([label,cents,hint],i)=>`<div class="${i===1?'is-selected':''}"><strong>${esc(label)}</strong><span>${esc(invMoney(cents))}</span><small>${esc(hint)}</small></div>`).join('')}</div>`:`<div class="inv-site-price">${esc(invMoney(values.price_cents))}${values.compare_at_cents>values.price_cents?` <s>${esc(invMoney(values.compare_at_cents))}</s>`:''}</div>`}
 <div class="inv-site-cta"><span>${quote?'Get a quote':'Add to cart'}</span><span>Call</span><span>Message</span></div><p class="inv-site-meta">${esc(availability)} · ${esc(values.shipping_label||p.defaults?.shipping_label||'')}</p></div></div></div>
 <div class="inv-site-section"><h3>Product details</h3><dl>${[['Part category',values.part_type||'Not specified'],['Condition',invLabel(values.condition||'used')],['Brand',values.make||'Not specified'],['Model',values.model||'Not specified'],['Year / range',invYears(values.year_from,values.year_to)],['Availability',availability],['Listed quantity',typeof values.stock_qty==='number'?String(values.stock_qty):'Not specified'],['Part identifier',values.sku||p.id]].map(([k,v])=>`<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>
 ${(values.specs||[]).length?`<h3>Specifications</h3><dl>${values.specs.map(row=>`<div><dt>${esc(row.name)}</dt><dd>${esc(row.value)}</dd></div>`).join('')}</dl>`:''}</div>
 <div class="inv-site-section"><h3>Shipping</h3><p>${esc(values.shipping_label||p.defaults?.shipping_label||'')}${values.handling_days!==null&&values.handling_days!==undefined?` · Ships in ${esc(values.handling_days)} business day${values.handling_days===1?'':'s'}`:' · '+esc(p.defaults?.handling||'')}</p>${values.shipping_note?`<p>${esc(values.shipping_note)}</p>`:''}</div></section>`;
}

/* ---------- validation mirrored from the server ---------- */
function invValidUrl(url){const u=String(url||'').trim();if(!u||u.length>2048||/\s/.test(u))return false;if(u.startsWith('/'))return /^\/(?:product-images|images|uploads)\/[A-Za-z0-9_./-]+\.(?:avif|gif|jpe?g|png|svg|webp)$/i.test(u)&&!u.includes('..');try{const x=new URL(u);return x.protocol==='https:'&&x.hostname.includes('.')&&!x.username&&!x.password&&!x.hash;}catch{return false;}}
function invValidate(draft,changed){
 const errors={};
 for(const key of changed){const f=invField(key),v=draft[key];if(!f)continue;
  if(['text','textarea','slug'].includes(f.type)){const s=String(v??'').trim();if(s.length>f.max)errors[key]=`${f.label}: use at most ${f.max} characters.`;else if((f.required||f.min)&&s.length<(f.min||1))errors[key]=`${f.label}: enter at least ${f.min||1} character${(f.min||1)===1?'':'s'}.`;else if(f.type==='slug'&&!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(s))errors[key]=`${f.label}: use lowercase letters, numbers and single hyphens.`;else if(f.type==='text'&&/[\r\n]/.test(s))errors[key]=`${f.label}: keep this on one line.`;}
  if(f.type==='money'&&v!==null&&(!Number.isSafeInteger(v)||v<0||v>100000000))errors[key]=`${f.label}: enter an amount from $0 to $1,000,000.`;
  if(f.type==='money'&&v===null&&!f.nullable)errors[key]=`${f.label}: enter an amount.`;
  if(f.type==='integer'&&v!==null&&(!Number.isSafeInteger(v)||v<f.min||v>f.max))errors[key]=`${f.label}: enter a whole number from ${f.min} to ${f.max}.`;
  if(f.type==='date'&&v&&!/^\d{4}-\d{2}-\d{2}$/.test(v))errors[key]=`${f.label}: enter a valid date.`;
  if(f.type==='images'){if(v.length>8)errors[key]='Images: add up to 8 image URLs.';else if(v.some(u=>!invValidUrl(u)))errors[key]='Images: use public https image URLs or a site image path.';else if(new Set(v.map(u=>u.trim())).size!==v.length)errors[key]='Images: remove duplicate images.';}
  if(f.type==='specs'){if(v.some(r=>!r.name.trim()||!r.value.trim()))errors[key]='Specifications: each row needs a name and a value.';else if(new Set(v.map(r=>r.name.trim().toLowerCase())).size!==v.length)errors[key]='Specifications: each name must be unique.';}
 }
 const touched=(...keys)=>keys.some(key=>changed.includes(key));
 if(touched('year_from','year_to')&&draft.year_from!==null&&draft.year_to!==null&&draft.year_from>draft.year_to)errors.year_to='Fitment: the first year must not be after the last year.';
 if(touched('sale_starts_at','sale_ends_at')&&draft.sale_starts_at&&draft.sale_ends_at&&draft.sale_ends_at<draft.sale_starts_at)errors.sale_ends_at='Pricing: the sale must end on or after its start date.';
 if(touched('availability','stock_qty')&&draft.stock_qty===0&&draft.availability==='in_stock')errors.availability='Stock: a zero quantity cannot be marked in stock.';
 if(touched('price_cents','compare_at_cents')&&draft.compare_at_cents!==null&&draft.price_cents!==null&&draft.compare_at_cents<=draft.price_cents)errors.compare_at_cents='Pricing: the compare-at price must be higher than the price.';
 if(touched('sales_mode','price_cents')&&draft.sales_mode==='buy_now'&&!(draft.price_cents>0))errors.sales_mode='Pricing: Buy now needs a price above $0.';
 if(touched('tier_saver_cents','tier_standard_cents','tier_premium_cents')){const set=[draft.tier_saver_cents,draft.tier_standard_cents,draft.tier_premium_cents].filter(x=>x!==null&&x!==undefined);for(let i=1;i<set.length;i++)if(set[i]<set[i-1])errors.tier_premium_cents='Pricing: mileage tiers go from Saver (lowest price) to Premium (highest price).';}
 return errors;
}

/* ---------- actions ---------- */
function invReadInput(el){
 const field=invField(el.dataset.invField);if(!field||!INV.draft)return;
 let value=el.value;
 if(field.type==='boolean')value=el.checked;
 else if(field.type==='money')value=el.value===''?null:Math.round(Number(el.value)*100);
 else if(field.type==='integer')value=el.value===''?null:Number(el.value);
 else if(field.type==='ref'||field.type==='date')value=el.value===''?null:el.value;
 if(typeof value==='number'&&!Number.isFinite(value))value=NaN;
 INV.draft[field.key]=value;
}
function invCapture(el){
 if(INV.mode!=='edit'||!INV.draft)return;
 if(el.dataset.invField)invReadInput(el);
 else if(el.dataset.invSpec!==undefined){const row=INV.draft.specs[Number(el.dataset.invSpec)];if(row)row[el.dataset.part==='value'?'value':'name']=el.value;}
 else if(el.dataset.invImage!==undefined){const i=Number(el.dataset.invImage);if(i<INV.draft.images.length)INV.draft.images[i]=el.value.trim();}
 const bar=$('.inv-savebar span');const dirty=invChangedKeys().length;if(bar)bar.textContent=dirty?`${dirty} unsaved change${dirty===1?'':'s'}`:'No changes yet';
 const count=$('[data-inv-dirty]');if(count)count.textContent=dirty?` (${dirty})`:'';
}
/* After a committed change (blur/select) the summary, title, Unsaved badges and image previews follow the draft
   in place. The form is never rebuilt, so focus, the caret and a button being pressed (Save, a tab) are kept.
   While a pointer is down the update waits until it is released, after its click has run. */
/** Full repaint that returns focus, the caret and the scroll position to where the user was. */
function invRepaintKeepingFocus(){
 const active=document.activeElement,id=active?.id||'',start=active?.selectionStart,end=active?.selectionEnd,y=window.scrollY;
 invPaint();window.scrollTo(0,y);
 const next=id?document.getElementById(id):null;
 if(next){next.focus({preventScroll:true});try{if(typeof start==='number')next.setSelectionRange(start,end);}catch{}}
}
function invRefreshInPlace(){
 const p=INV.product;if(INV.mode!=='edit'||!INV.draft||!p||!invOnProductRoute())return;
 const values=INV.draft,hero=typeof document.querySelector==='function'?document.querySelector('#page .inv-hero'):null;
 // No product hero on screen (for example the website preview is open): fall back to one full repaint.
 if(!hero){invRepaintKeepingFocus();return;}
 hero.outerHTML=invHeroHTML(values,p);
 const title=document.querySelector('#page .inv-product-header h1');if(title)title.textContent=values.name||p.id;
 document.querySelectorAll('#page [data-inv-row]').forEach(row=>{const field=invField(row.dataset.invRow),meta=row.querySelector('.inv-row-meta');if(field&&meta)meta.innerHTML=invRowMeta(field,values,p,true);});
 document.querySelectorAll('#page [data-inv-image]').forEach(input=>{const preview=input.closest('.inv-image-row')?.querySelector('.inv-img');const url=values.images?.[Number(input.dataset.invImage)];if(preview)preview.outerHTML=invImage(url,'','inv-image-mini');});
}
function invRepaintSoon(){
 if(INV.pointerDown){INV.refreshPending=true;return;}
 clearTimeout(INV.repaintTimer);const epoch=INV.epoch;
 INV.repaintTimer=setTimeout(()=>{if(epoch===INV.epoch&&!INV.saving)invRefreshInPlace();},0);
}
function invPointerReleased(){INV.pointerDown=false;if(INV.refreshPending){INV.refreshPending=false;invRepaintSoon();}}
async function invSave(){
 const p=INV.product;if(!p||INV.saving||!INV.draft)return;
 const changed=invChangedKeys();if(!changed.length){toast('There are no changes to save.');return;}
 const draft=INV.draft;for(const key of changed){const f=invField(key);if(f&&['text','textarea'].includes(f.type)&&typeof draft[key]==='string')draft[key]=draft[key].trim();}
 const errors=invValidate(draft,changed);
 if(Object.keys(errors).length){INV.errors=errors;INV.message='Fix the highlighted fields before saving.';const firstKey=Object.keys(errors)[0],f=invField(firstKey);if(f&&f.tab!==INV.tab)INV.tab=f.tab;invPaint();return;}
 const changes=Object.fromEntries(invChangedKeys().map(key=>[key,draft[key]]));
 INV.saving=true;INV.errors={};INV.message='';INV.conflicts=[];invPaint();const epoch=INV.epoch;
 const shown=()=>epoch===INV.epoch&&invOnProductRoute()&&INV.product?.id===p.id;
 try{
  const result=await api('/api/inventory/edits',{method:'POST',body:{requestId:INV.requestId,productId:p.id,expectedRevision:p.revision,changes}});
  toast(result.unchanged?'Nothing changed.':`Saved ${result.changed.length} change${result.changed.length===1?'':'s'}. Pending website publish: ${INV_SYNC_OFF}`);
  if(INV.product?.id!==p.id)return;
  INV.product=result.view;INV.mode='view';INV.draft=null;INV.base=null;INV.baseRevision=null;INV.conflicts=[];INV.saving=false;INV.requestId='';
  if(shown())invPaint();
 }catch(error){
  if(!shown())return;INV.saving=false;
  if(error.status===409){
   // Load the latest saved values and keep only this user's own edits on top of them.
   let latest=null;try{latest=await api('/api/inventory/products/'+encodeURIComponent(p.id));}catch{latest=null;}
   if(!shown())return;
   if(latest&&INV.mode==='edit'&&INV.draft&&INV.base){invRebaseDraft(latest);INV.product=latest;INV.requestId=crypto.randomUUID();if(!INV.message)INV.message='This product changed while you were saving. The latest values are loaded with your edits kept. Check them, then save again.';}
   else INV.message='Someone else saved this product after you opened it. Your edits are still here: copy anything you need, then reload to see the latest values.';
  }else{INV.message=error.message||'The product could not be saved.';INV.requestId=crypto.randomUUID();}
  invPaint();
 }
}
async function invRefreshIndex(button){
 if(INV.refreshing)return;INV.refreshing=true;if(button){button.disabled=true;button.textContent='Indexing…';}
 const epoch=INV.epoch;let restart=true,total=0;
 try{
  for(let step=0;step<1000;step++){
   const result=await api('/api/inventory/index',{method:'POST',body:{requestId:crypto.randomUUID(),restart}});restart=false;total=result.index?.indexed||total;
   if(button&&epoch===INV.epoch)button.textContent=`Indexing… ${num(total)}`;
   if(result.done)break;
  }
  toast(`Inventory index refreshed: ${num(total)} products.`);
 }catch(error){toast(error.message||'The index could not be refreshed.',true);}
 finally{INV.refreshing=false;if(epoch===INV.epoch)renderRoute({silent:true});}
}
async function invPublish(){try{await api('/api/inventory/publish',{method:'POST',body:{requestId:crypto.randomUUID()}});}catch(error){toast(error.message||INV_SYNC_OFF,true);}}
async function invAction(el){
 const action=el.dataset.invAction,p=INV.product;
 if(action==='refresh-index')return invRefreshIndex(el);
 if(action==='publish')return invPublish();
 if(action==='clear-filters'){const form=el.closest('form');const make=form?.dataset.make||'',model=form?.dataset.model||'';navigate(make?invRoute('model',{make,model}):invRoute('makes'));return;}
 if(!p)return;
 if(action==='tab'){INV.tab=el.dataset.tab||'overview';if(INV.tab!=='history')INV.historyField='';INV.preview=false;invPaint();$(`#inv-tab-${INV.tab}`)?.focus?.();return;}
 if(action==='gallery'){INV.gallery=Number(el.dataset.index)||0;invPaint();return;}
 if(action==='toggle-preview'){INV.preview=!INV.preview;invPaint();return;}
 if(action==='field-history'){INV.tab='history';INV.historyField=el.dataset.field||'';INV.preview=false;invPaint();return;}
 if(action==='edit'){if(!p.canEdit)return;INV.mode='edit';INV.draft=invClone(p.values);INV.base=invClone(p.values);INV.baseRevision=p.revision;INV.conflicts=[];INV.errors={};INV.message='';INV.requestId=crypto.randomUUID();INV.preview=false;invPaint();return;}
 if(action==='cancel-edit'){const dirty=invChangedKeys().length;INV.mode='view';INV.draft=null;INV.base=null;INV.baseRevision=null;INV.conflicts=[];INV.errors={};INV.message='';INV.saving=false;invPaint();if(dirty)toast('Unsaved changes were discarded.');return;}
 if(action==='save')return invSave();
 if(!INV.draft)return;
 const index=Number(el.dataset.index);
 if(action==='spec-add'&&INV.draft.specs.length<40)INV.draft.specs.push({name:'',value:''});
 if(action==='spec-remove')INV.draft.specs.splice(index,1);
 if(action==='image-add'&&INV.draft.images.length<8)INV.draft.images.push('');
 if(action==='image-remove')INV.draft.images.splice(index,1);
 if(action==='image-up'&&index>0)[INV.draft.images[index-1],INV.draft.images[index]]=[INV.draft.images[index],INV.draft.images[index-1]];
 if(action==='image-down'&&index<INV.draft.images.length-1)[INV.draft.images[index+1],INV.draft.images[index]]=[INV.draft.images[index],INV.draft.images[index+1]];
 invPaint();
 // Keep the keyboard where the user was working: the new row, or the control that moved.
 const focusId=action==='spec-add'?`inv-spec-${INV.draft.specs.length-1}-name`:action==='image-add'?`inv-image-${INV.draft.images.length-1}`:null;
 const target=focusId?document.getElementById(focusId):action==='image-up'||action==='image-down'?document.querySelector(`[data-inv-action="${action}"][data-index="${action==='image-up'?index-1:index+1}"]:not([disabled])`)||document.getElementById(`inv-image-${action==='image-up'?index-1:index+1}`):null;
 target?.focus?.();
}
function invSubmit(form){
 const data=new FormData(form),kind=form.dataset.invForm;
 if(kind==='search'){const search=String(data.get('search')||'').trim();if(search)navigate(invRoute('makes',{search}));return;}
 if(kind==='filters'){const params={make:form.dataset.make,model:form.dataset.model};for(const key of ['partType','year','stock','priceMin','priceMax','sort','search']){const value=String(data.get(key)||'').trim();if(value&&!(key==='stock'&&value==='all')&&!(key==='sort'&&value==='year_desc'))params[key]=value;}navigate(params.make?invRoute('model',params):invRoute('makes',params));}
}

/* ---------- publish queue ---------- */
async function invRenderQueue(current){
 const data=await api('/api/inventory/queue');if(!current())return;const c=data.counts||{};
 const items=(data.items||[]).map(item=>`<li class="inv-queue-item"><div class="inv-queue-head"><button type="button" class="inv-link" data-route="${esc(invRoute('product',{id:item.productId}))}">${esc(item.productName)}</button><span class="badge warn">Pending publish</span></div><p class="inv-sub">${esc([item.make,item.model].filter(Boolean).join(' '))} · revision ${esc(item.revision)} · saved by ${esc(item.createdName||'staff')} · ${esc(datetime(item.createdAt))}</p><ul class="inv-queue-changes">${item.changes.map(change=>`<li><strong>${esc(change.label)}</strong>: <span class="inv-old">${esc(change.old)}</span> → <span class="inv-new">${esc(change.new)}</span></li>`).join('')}</ul></li>`).join('');
 $('#page').innerHTML=invCrumbs([['Inventory',invRoute('makes')],['Website publish queue','']])+pageHeader('Website publish queue','Saved product edits waiting to be published to the public website.','','INVENTORY · PUBLISH')+invSections('queue')
  +`<section class="card inv-sync-panel"><div class="card-body"><div class="inv-sync-state">${icon('shield')}<div><strong>${esc(INV_SYNC_OFF)}</strong><p>Every product save is recorded here as a change set with the status “pending publish”. The website reads its own product database; this portal has no connection to it. When the owner approves website sync, a separate, reviewed publish step will apply these change sets.</p></div><button type="button" class="btn" disabled aria-disabled="true" title="${esc(INV_SYNC_OFF)}">${icon('link')}Publish to website</button></div>
  <div class="metrics inv-metrics">${[['Pending publish',c.pending_publish],['Published',c.published],['Discarded',c.discarded],['Failed',c.failed]].map(([label,value])=>`<div class="metric"><div class="metric-label">${esc(label)}</div><div class="metric-value">${esc(num(value||0))}</div></div>`).join('')}</div></div></section>`
  +(items?`<ol class="inv-queue">${items}</ol>`:empty('No pending changes','Saved product edits will appear here until they are published.','check'));
}

document.addEventListener('click',async e=>{const el=e.target.closest?.('[data-inv-action]');if(!el||!inventoryAllowed()||el.disabled)return;e.preventDefault();await invAction(el);});
document.addEventListener('submit',e=>{const form=e.target.closest?.('[data-inv-form]');if(!form)return;e.preventDefault();if(inventoryAllowed())invSubmit(form);});
document.addEventListener('input',e=>{const el=e.target.closest?.('[data-inv-field],[data-inv-spec],[data-inv-image]');if(el)invCapture(el);});
document.addEventListener('change',e=>{const filter=e.target.closest?.('[data-inv-history-filter]');if(filter){INV.historyField=filter.value;invPaint();return;}const el=e.target.closest?.('[data-inv-field],[data-inv-spec],[data-inv-image]');if(el){invCapture(el);invRepaintSoon();}});
document.addEventListener('pointerdown',()=>{INV.pointerDown=true;},true);
['pointerup','pointercancel'].forEach(type=>document.addEventListener(type,()=>{if(INV.pointerDown)setTimeout(invPointerReleased,0);},true));
document.addEventListener('error',e=>{const img=e.target;if(img?.matches?.('img[data-inv-img]'))img.closest('.inv-img')?.classList.add('is-broken');},true);
