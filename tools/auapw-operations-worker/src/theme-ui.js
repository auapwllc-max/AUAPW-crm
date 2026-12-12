/* AUAPW graphite glass theme: engine and transmission motion. Decorative only; it never
   changes data or routing, and any failure leaves the portal working without decoration. */
function motorGearPath(cx,cy,teeth,module){
 const pitch=Math.PI*2/teeth,r=module*teeth/2,tip=r+module,root=r-1.25*module,pt=(a,rad)=>`${(cx+rad*Math.cos(a)).toFixed(1)} ${(cy+rad*Math.sin(a)).toFixed(1)}`;
 let d='';
 for(let i=0;i<teeth;i++){const a=i*pitch;d+=`${i?'L':'M'}${pt(a-pitch*.5,root)}L${pt(a-pitch*.26,root)}L${pt(a-pitch*.15,tip)}L${pt(a+pitch*.15,tip)}L${pt(a+pitch*.26,root)}`;}
 return d+'Z';
}
// Gear train with correct tooth meshing: each driven gear is phased half a tooth against its
// driver along the line of centres, and turns the opposite way at the tooth-count ratio.
function motorGearTrain(spec){
 const placed=[],module=spec.module;let markup='';
 spec.gears.forEach((g,i)=>{
  let cx=g.x,cy=g.y,phase=g.phase||0,dir=1,period=spec.period;
  if(i>0){const d=placed[g.from],theta=g.angle*Math.PI/180,dist=module*(d.teeth+g.teeth)/2;cx=d.cx+dist*Math.cos(theta);cy=d.cy+dist*Math.sin(theta);
   phase=theta+Math.PI-Math.PI/g.teeth+(theta-d.phase)*d.teeth/g.teeth;dir=-d.dir;period=d.period*g.teeth/d.teeth;}
  placed.push({cx,cy,phase,dir,period,teeth:g.teeth});
  const r=module*g.teeth/2,hub=r*.32,spokes=g.teeth>16?6:4;let spokeMarkup='';
  for(let s=0;s<spokes;s++){const a=s*Math.PI*2/spokes;spokeMarkup+=`<line class="spoke" x1="${(cx+hub*Math.cos(a)).toFixed(1)}" y1="${(cy+hub*Math.sin(a)).toFixed(1)}" x2="${(cx+(r-module*2)*Math.cos(a)).toFixed(1)}" y2="${(cy+(r-module*2)*Math.sin(a)).toFixed(1)}"/>`;}
  markup+=`<g transform="rotate(${(phase*180/Math.PI).toFixed(2)} ${cx.toFixed(1)} ${cy.toFixed(1)})"><g class="motor-gear${dir<0?' ccw':''}" style="--gear-period:${period.toFixed(2)}s"><path d="${motorGearPath(cx,cy,g.teeth,module)}"/><circle class="hub" cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${(r-module*2).toFixed(1)}"/><circle class="hub" cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${hub.toFixed(1)}"/><circle class="hub" cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${(hub*.35).toFixed(1)}"/>${spokeMarkup}</g></g>`;
 });
 return markup;
}
function motorBackdropMarkup(){
 const near=motorGearTrain({module:11,period:90,gears:[{x:1010,y:760,teeth:30},{from:0,angle:-118,teeth:14},{from:1,angle:-62,teeth:22},{from:0,angle:-12,teeth:12}]});
 const far=motorGearTrain({module:7,period:120,gears:[{x:150,y:110,teeth:26},{from:0,angle:32,teeth:12},{from:1,angle:80,teeth:18}]});
 return `<g class="motor-layer far">${far}</g><g class="motor-layer">${near}</g>`;
}
function motorEngineMarkup(){
 const bores=[50,112,174,236];
 const cyl=bores.map((x,i)=>{const p=i===1||i===2?' p2':'';return `<rect class="bore" x="${x}" y="34" width="52" height="118" rx="4"/><circle class="spark${p}" cx="${x+26}" cy="42" r="5"/><g class="piston${p}"><rect x="${x+4}" y="50" width="44" height="30" rx="4"/><line x1="${x+18}" y1="58" x2="${x+34}" y2="58" stroke="rgba(0,0,0,.35)"/><line x1="${x+18}" y1="64" x2="${x+34}" y2="64" stroke="rgba(0,0,0,.35)"/><line class="rod" x1="${x+26}" y1="80" x2="${x+26}" y2="120"/></g>`;}).join('');
 const crank=`<g class="crank"><circle cx="345" cy="196" r="24"/><circle cx="345" cy="196" r="7"/><line x1="345" y1="174" x2="345" y2="218"/><line x1="323" y1="196" x2="367" y2="196"/></g><g class="crank"><circle cx="345" cy="56" r="16"/><circle cx="345" cy="56" r="4"/><line x1="345" y1="42" x2="345" y2="70"/></g>`;
 const trans=motorGearTrain({module:4,period:2.8,gears:[{x:92,y:232,teeth:14},{from:0,angle:0,teeth:10},{from:1,angle:0,teeth:14}]});
 return `<svg class="motor-engine" viewBox="0 0 420 262" fill="none" aria-hidden="true" focusable="false"><defs><linearGradient id="motor-piston-shine" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#f4f5f8"/><stop offset=".5" stop-color="#a9abb5"/><stop offset="1" stop-color="#5b5d66"/></linearGradient></defs><rect class="block" x="38" y="22" width="262" height="140" rx="12"/>${cyl}<rect class="block" x="30" y="160" width="278" height="44" rx="14"/><path class="belt" d="M329 56A16 16 0 0 1 361 56L369 196A24 24 0 0 1 321 196Z"/>${crank}<g class="motor-transmission" stroke="rgba(255,255,255,.4)" stroke-width="1">${trans}</g><text x="226" y="236">ENGINES · TRANSMISSIONS</text><text x="226" y="252">AUAPW PARTS OPERATIONS</text></svg>`;
}
function installMotorTheme(){
 try{
  if(typeof document==='undefined')return;
  const backdrop=document.querySelector('.portal-backdrop>svg');
  if(backdrop&&!backdrop.querySelector('.motor-layer')){backdrop.setAttribute('preserveAspectRatio','xMidYMid slice');backdrop.innerHTML=motorBackdropMarkup();}
  const story=document.querySelector('.auth-story-copy');
  if(story&&!document.querySelector('.motor-engine'))story.insertAdjacentHTML('afterend',motorEngineMarkup());
  const topbar=document.querySelector('.topbar');
  let rpm=null;if(topbar&&!topbar.querySelector('.motor-rpm')){rpm=document.createElement('div');rpm.className='motor-rpm';rpm.setAttribute('aria-hidden','true');topbar.appendChild(rpm);}
  // Rev the strip while requests are in flight longer than a moment.
  if(rpm&&typeof window.fetch==='function'&&!window.fetch.motorWrapped){
   const original=window.fetch;let inflight=0,timer=null;
   const update=()=>{clearTimeout(timer);if(inflight>0)timer=setTimeout(()=>rpm.classList.add('is-revving'),160);else rpm.classList.remove('is-revving');};
   const wrapped=function(...args){inflight++;update();let result;try{result=original.apply(this,args);}catch(error){inflight--;update();throw error;}return Promise.resolve(result).finally(()=>{inflight--;update();});};
   wrapped.motorWrapped=true;window.fetch=wrapped;
  }
  // Glass highlight follows the pointer on devices that have one.
  if(typeof matchMedia==='function'&&matchMedia('(hover: hover)').matches){
   const selector='.card,.metric,.team-card,.job-card,.integration-card,.workspace-card,.insight-card,.availability-card,.collab-panel,.crm-panel,.crm-record-card,.dash-panel,.dash-kpi,.company-hero,.auth-card';
   let frame=0,last=null;
   document.addEventListener('pointermove',event=>{last=event;if(frame)return;frame=requestAnimationFrame(()=>{frame=0;const target=last.target instanceof Element?last.target.closest(selector):null;if(!target)return;const box=target.getBoundingClientRect();target.style.setProperty('--mx',`${Math.round(last.clientX-box.left)}px`);target.style.setProperty('--my',`${Math.round(last.clientY-box.top)}px`);});},{passive:true});
  }
  // Each new page rises in once; background refreshes of the same page stay still.
  const page=document.getElementById('page');
  if(page&&typeof MutationObserver==='function'){
   let route=location.hash,clear=null;
   new MutationObserver(()=>{if(location.hash===route)return;route=location.hash;page.classList.remove('motor-entering');void page.offsetWidth;page.classList.add('motor-entering');clearTimeout(clear);clear=setTimeout(()=>page.classList.remove('motor-entering'),900);}).observe(page,{childList:true});
  }
 }catch(error){console.warn('AUAPW theme decoration skipped:',error?.message||error);}
}
installMotorTheme();
