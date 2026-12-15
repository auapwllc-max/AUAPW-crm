/* Customer portal view: on a customer record, staff see the customer's own website account as the customer
   sees it on auapw.com: their car, drawn to match its body style, and their orders with status, carrier,
   tracking number and timeline. Read-only; everything comes from /api/customer-portal. */
const CPORT={cache:new Map(),pending:new Map()};
const CPORT_STEPS=[['ordered','Ordered'],['processing','Being prepared'],['shipped','Shipped'],['delivered','Delivered']];
const CPORT_BODY={
 sedan:{body:'M20 78L30 61Q40 53 60 51L90 37Q101 32 120 32L150 32Q166 33 179 48L206 54Q221 57 222 70L222 80Q222 84 218 84L24 84Q20 84 20 80Z',glass:['M96 41L118 38L118 50L82 52Z','M124 38L148 38Q160 40 169 50L124 50Z']},
 suv:{body:'M18 82L18 60Q20 50 34 48L60 46L78 26Q82 22 92 22L170 22Q182 22 188 34L200 48Q220 50 222 62L222 82Z',glass:['M84 30L118 30L118 46L68 46Z','M124 30L166 30Q176 30 181 38L186 46L124 46Z']},
 pickup:{body:'M16 82L16 58Q18 50 30 50L80 48L94 26Q97 22 106 22L140 22Q148 22 150 30L152 50L222 50L222 82Z',glass:['M98 30L120 30L120 46L88 46Z','M126 30L140 30Q144 30 145 34L146 46L126 46Z']},
 van:{body:'M16 82L16 40Q16 20 40 20L190 20Q205 20 212 40L222 60L222 82Z',glass:['M30 30L70 30L70 48L30 48Z','M78 30L130 30L130 48L78 48Z','M138 30L190 30Q200 30 204 40L208 48L138 48Z']},
 coupe:{body:'M20 80L26 66Q36 58 62 56L100 40Q112 36 130 36L148 36Q164 38 178 54L210 58Q222 60 222 72L222 80Z',glass:['M104 44L126 41L126 54L88 56Z','M132 41L148 41Q158 43 166 54L132 54Z']},
 hatchback:{body:'M20 80L24 62Q30 54 50 52L84 32Q90 28 104 28L160 28Q172 30 176 44L180 56L210 58Q220 60 220 72L220 80Z',glass:['M90 36L120 34L120 50L74 52Z','M126 34L158 34Q166 35 170 44L172 50L126 50Z']}
};
function cportHue(text){let h=0;for(const c of String(text||'car').toLowerCase())h=(h*31+c.charCodeAt(0))%360;return h;}
function cportCar(vehicle){
 const style=CPORT_BODY[vehicle?.body]?vehicle.body:'sedan',shape=CPORT_BODY[style];
 const wheel=x=>`<g class="cport-wheel" style="transform-origin:${x}px 84px"><circle cx="${x}" cy="84" r="14" class="tyre"/><circle cx="${x}" cy="84" r="6" class="hub"/><path d="M${x-10} 84H${x+10}M${x} 74V94" class="spoke"/></g>`;
 return `<svg class="cport-svg is-${style}" viewBox="0 0 240 110" role="img" aria-label="${esc((vehicle?.title||'Customer car')+', '+style)}" style="--car-hue:${cportHue(vehicle?.make)}"><g class="cport-road"><path d="M0 99H240" class="ground"/><path d="M6 105H40M70 105H104M134 105H168M198 105H232" class="dash"/></g><g class="cport-body"><path d="${shape.body}" class="paint"/>${shape.glass.map(d=>`<path d="${d}" class="glass"/>`).join('')}<circle cx="214" cy="66" r="3" class="lamp"/>${wheel(62)}${wheel(182)}</g></svg>`;
}
function cportMoney(cents,currency){if(cents===null||cents===undefined)return '';try{return new Intl.NumberFormat('en-US',{style:'currency',currency:currency||'USD'}).format(Number(cents)/100);}catch{return '$'+(Number(cents)/100).toFixed(2);}}
function cportStepIndex(status){return ({delivered:3,shipped:2,processing:1,paid:1})[status]??0;}
function cportOrder(order){
 const closed=['cancelled','canceled','refunded'].includes(order.status),at=cportStepIndex(order.status);
 const steps=closed?`<p class="cport-closed">${icon('info')}${esc(human(order.status))}</p>`:`<ol class="cport-steps">${CPORT_STEPS.map(([key,label],i)=>`<li class="${i<at?'done':i===at?'now':''}"><span></span>${esc(label)}</li>`).join('')}</ol>`;
 const tracking=order.trackingNumber?`<p class="cport-track">${icon('check')}<span><strong>${esc(order.carrier||'Carrier')}</strong> · tracking <span class="mono">${esc(order.trackingNumber)}</span></span></p>`:`<p class="cport-track is-missing">${icon('clock')}<span>No tracking number yet. The customer sees it here as soon as Shipping saves it.</span></p>`;
 const items=order.items.length?`<p class="cport-items">${order.items.map(i=>esc((i.qty>1?i.qty+' × ':'')+i.name)).join(' · ')}</p>`:'';
 const lines=order.timeline.length?`<ul class="cport-timeline">${order.timeline.slice().reverse().map(e=>`<li><time>${esc(dateShort(e.at))}</time>${esc(e.message)}</li>`).join('')}</ul>`:'';
 return `<article class="cport-order"><header><span class="mono">${esc(order.orderNumber||'Order')}</span>${badge(order.status)}<span class="cport-total">${esc(cportMoney(order.totalCents,order.currency))}</span></header>${steps}${tracking}${items}${lines}</article>`;
}
function cportBody(data){
 const v=data.vehicle;
 const car=`<div class="cport-car">${cportCar(v)}<div><strong>${esc(v?.title||'No car saved yet')}</strong><span>${esc(v?(v.source==='garage'?'From their garage on auapw.com':'From the vehicle on their newest order'):'The car appears here once they add it to My garage or order a part for it.')}</span></div></div>`;
 const orders=data.orders.length?data.orders.map(cportOrder).join(''):empty('No orders in this account yet','Orders placed while signed in, or linked by the website from earlier guest checkouts, appear here.','orders');
 const unlinked=data.unlinkedOrders?`<p class="cport-note">${icon('info')}${data.unlinkedOrders} more ${data.unlinkedOrders===1?'order uses':'orders use'} this email but ${data.unlinkedOrders===1?'is':'are'} not linked to the account. The customer can still look ${data.unlinkedOrders===1?'it':'them'} up on Track your order.</p>`:'';
 const test=data.source==='test'?`<p class="cport-note">${icon('shield')}These are test records until the portal reads the live website.</p>`:'';
 return `${car}${test}${orders}${unlinked}`;
}
function customerPortalHTML(state){
 if(!state||state.module!=='customers')return '';
 const key=String(state.id),data=CPORT.cache.get(key);
 if(!data&&!CPORT.pending.has(key)){
  CPORT.pending.set(key,api('/api/customer-portal?id='+encodeURIComponent(key),{quiet:true}).then(result=>{CPORT.cache.set(key,result);}).catch(error=>{CPORT.cache.set(key,{error:error?.message||'The customer account could not be loaded.'});}).finally(()=>{CPORT.pending.delete(key);if(S.drawer===state&&state.tab==='overview')renderRecordDrawer();}));
 }
 const inner=!data?`<div class="loading"><span class="spinner"></span>Opening the customer's account…</div>`:data.error?`<div class="alert">${icon('info')}<p>${esc(data.error)}</p></div>`:cportBody(data);
 return `<section class="cport" aria-label="Customer's website account"><div class="cport-head"><h3>${icon('users')}Customer's website account</h3><span>What this customer sees when they sign in at auapw.com</span></div>${inner}</section>`;
}
