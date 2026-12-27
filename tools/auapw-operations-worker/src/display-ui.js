/* AUAPW display & voice settings: each person picks a font, colour theme and screen size for
   their own browser (kept in this browser only) and Popat's voice. No data or routes change. */
// Each person picks a font by name, a colour theme, a screen size and Popat's voice.
// Saved in this browser only. Fonts are ones already installed on computers and phones,
// so nothing is downloaded from another website.
const DISPLAY_KEY='auapw.display';
const DISPLAY_FONTS=Object.freeze([
 {id:'inter',label:'Inter (default)',stack:''},
 {id:'system',label:'System (Segoe UI / San Francisco)',stack:'system-ui,-apple-system,"Segoe UI",Roboto,sans-serif'},
 {id:'roboto',label:'Roboto',stack:'Roboto,"Helvetica Neue",Arial,sans-serif'},
 {id:'arial',label:'Arial',stack:'Arial,"Helvetica Neue",Helvetica,sans-serif'},
 {id:'helvetica',label:'Helvetica',stack:'"Helvetica Neue",Helvetica,Arial,sans-serif'},
 {id:'verdana',label:'Verdana (wide, easy to read)',stack:'Verdana,Geneva,sans-serif'},
 {id:'tahoma',label:'Tahoma',stack:'Tahoma,Verdana,sans-serif'},
 {id:'trebuchet',label:'Trebuchet MS',stack:'"Trebuchet MS","Lucida Grande",sans-serif'},
 {id:'calibri',label:'Calibri',stack:'Calibri,Carlito,"Segoe UI",sans-serif'},
 {id:'georgia',label:'Georgia (serif)',stack:'Georgia,"Times New Roman",serif'},
 {id:'times',label:'Times New Roman',stack:'"Times New Roman",Times,serif'},
 {id:'courier',label:'Courier New (typewriter)',stack:'"Courier New",Courier,monospace'},
]);
const DISPLAY_THEMES=Object.freeze([
 {id:'steel',label:'Steel blue (default)'},{id:'red',label:'Racing red'},{id:'green',label:'Electric green'},
 {id:'gold',label:'Gold'},{id:'purple',label:'Purple'},{id:'carbon',label:'Carbon black'},{id:'contrast',label:'High contrast'},
]);
const DISPLAY_SIZES=Object.freeze([
 {id:'s',label:'Small (90%)',zoom:0.9},{id:'m',label:'Normal (100%)',zoom:1},{id:'l',label:'Large (110%)',zoom:1.1},{id:'xl',label:'Extra large (125%)',zoom:1.25},
]);
const DISPLAY_DEFAULT=Object.freeze({font:'inter',theme:'steel',size:'m'});
function displaySettings(){
 let raw=null;try{raw=JSON.parse(localStorage.getItem(DISPLAY_KEY)||'null');}catch{raw=null;}
 const pick=(list,value,fallback)=>list.some(item=>item.id===value)?value:fallback;
 return {font:pick(DISPLAY_FONTS,raw?.font,DISPLAY_DEFAULT.font),theme:pick(DISPLAY_THEMES,raw?.theme,DISPLAY_DEFAULT.theme),size:pick(DISPLAY_SIZES,raw?.size,DISPLAY_DEFAULT.size)};
}
function applyDisplaySettings(){
 if(typeof document==='undefined'||!document.documentElement?.style)return;
 const s=displaySettings(),root=document.documentElement;if(!root.dataset||typeof root.style.setProperty!=="function")return;const font=DISPLAY_FONTS.find(f=>f.id===s.font),size=DISPLAY_SIZES.find(z=>z.id===s.size);
 if(font?.stack){root.style.setProperty('--ui-font',font.stack);root.dataset.uiFont=font.id;}else{root.style.removeProperty('--ui-font');delete root.dataset.uiFont;}
 if(s.theme!=='steel')root.dataset.uiTheme=s.theme;else delete root.dataset.uiTheme;
 root.style.zoom=size&&size.zoom!==1?String(size.zoom):'';
}
function saveDisplaySettings(next){try{localStorage.setItem(DISPLAY_KEY,JSON.stringify({...displaySettings(),...next}));}catch{}applyDisplaySettings();}
function displaySelect(key,label,list,value){return `<label class="display-field"><span>${esc(label)}</span><select data-display-setting="${key}">${list.map(item=>`<option value="${item.id}" ${item.id===value?'selected':''}>${esc(item.label)}</option>`).join('')}</select></label>`;}
function displayPanelHTML(){
 const s=displaySettings();
 const fonts=`<label class="display-field"><span>Font</span><select data-display-setting="font">${DISPLAY_FONTS.map(f=>`<option value="${f.id}" ${f.id===s.font?'selected':''} style="font-family:${esc(f.stack||'inherit')}">${esc(f.label)}</option>`).join('')}</select></label>`;
 const voice=typeof voiceSettingsHTML==='function'?voiceSettingsHTML().replace('<details ','<details open '):'';
 return `<div class="display-panel">${fonts}${displaySelect('theme','Theme',DISPLAY_THEMES,s.theme)}${displaySelect('size','Screen size',DISPLAY_SIZES,s.size)}
<p class="display-sample" id="display-sample">AUAPW — Engines, transmissions and used auto parts. 0123456789</p>
<h3 class="display-voice-title">Popat's voice</h3>${voice||'<p class="pipe-muted">This browser cannot speak out loud.</p>'}
<p class="display-note">Saved in this browser only, so every agent can choose their own. Fonts show if your computer or phone has them installed.</p></div>`;
}
function openDisplaySettings(){
 if(typeof showModal!=='function')return;
 showModal('Display & voice',displayPanelHTML(),'<button type="button" class="btn" data-display-action="reset">Reset to default</button><button type="button" class="btn primary" data-action="close-modal">Done</button>');
}
function installDisplayButton(){
 const host=document.querySelector('.topbar-right');if(!host||document.getElementById('display-settings-btn'))return;
 const button=document.createElement('button');button.type='button';button.id='display-settings-btn';button.className='icon-btn display-btn';
 button.setAttribute('aria-label','Display and voice: font, theme, screen size');button.title='Font, theme, screen size and Popat’s voice';button.textContent='Aa';
 host.insertBefore(button,host.firstChild);
}
if(typeof document!=='undefined'&&typeof document.addEventListener==='function'){
 document.addEventListener('click',event=>{
  const t=typeof event.target?.closest==='function'?event.target:null;if(!t)return;
  if(t.closest('#display-settings-btn')){openDisplaySettings();return;}
  if(t.closest('[data-display-action="reset"]')){try{localStorage.removeItem(DISPLAY_KEY);}catch{}applyDisplaySettings();const panel=document.querySelector('.display-panel');if(panel)panel.outerHTML=displayPanelHTML();if(typeof toast==='function')toast('Display reset to default.');}
 });
 document.addEventListener('change',event=>{const t=event.target;const key=t?.dataset?.displaySetting;if(!key)return;saveDisplaySettings({[key]:String(t.value)});});
}
applyDisplaySettings();
try{installDisplayButton();}catch{}
