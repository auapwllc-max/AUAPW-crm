/* Talking team AIs: read replies aloud, dictate with the microphone, spoken commands and
   spoken coaching. Browser Web Speech API only: no audio is recorded or uploaded, and only
   text you choose to send reaches the assistant. Nothing plays before your first click or key.
   Commands that would change a record always stop at a confirm step. */
const VOICE_READ_KEY='auapw.voice.readAloud';
const VOICE={changerOpen:false,unlocked:false,recognition:null,listening:false,recent:[],confirm:null,coachTimer:null,returnFocus:null,current:null,pending:null,replyBy:0};
const VOICE_STAGE_LABELS={new:'New',contacted:'Contacted',quote_sent:'Quote sent',follow_up:'Follow-up',won:'Won',lost:'Lost',paid:'Paid',support_confirming:'Support confirming',buying:'Buying',ready_to_ship:'Ready to ship',shipped:'Shipped',delivered:'Delivered'};
const VOICE_COACH_MISSING={vin_missing:'a VIN',zip_missing:'a delivery ZIP code',tracking_missing:'a tracking number',payment_not_confirmed:'payment confirmation'};
const VOICE_COACH_FIX={
 vin_missing:'Ask the customer for the VIN',
 zip_missing:'Ask for the delivery ZIP code so shipping can be priced',
 tracking_missing:'Add the tracking number to the order',
 payment_not_confirmed:'Confirm the payment first',
 lead_response_late:'This lead waited too long for its first reply. Contact new leads within the response time.',
 discount_over_limit:'That discount is above your limit. Get manager approval before you offer it.',
 card_number_in_notes:'A card number was written in the notes. Remove it now, and never type card numbers into the CRM.',
};
const VOICE_STAGE_NEXT={contacted:'then mark it contacted',quote_sent:'then send the quote',follow_up:'then make the follow-up',won:'then mark it won',paid:'then mark it paid',support_confirming:'then confirm it with the customer',buying:'then start buying',ready_to_ship:'then mark it ready to ship',shipped:'then mark it shipped',delivered:'then mark it delivered'};
// Spoken commands. `write` commands change a record and always need an on-screen confirm.
const VOICE_COMMANDS=[
 {id:'open_work',pattern:/^(?:open|show|go to)(?: my)? work$/},
 {id:'open_leads',pattern:/^(?:open|show|go to)(?: my)? leads$/},
 {id:'open_orders',pattern:/^(?:open|show|go to)(?: my)? orders$/},
 {id:'read_alerts',pattern:/^read(?: my)? alerts$/},
 {id:'summarize',pattern:/^summari[sz]e this (lead|order|record)$/},
 {id:'next_step',pattern:/^(?:what(?:s| is) (?:the |my )?)?next step$/},
 {id:'stop',pattern:/^(?:stop|stop talking|be quiet|quiet)$/},
 {id:'move_stage',pattern:/^(?:move|set) (?:this )?(?:lead |order |record )?to (.{2,40})$/,write:true},
 {id:'mark_tag',pattern:/^mark (?:this )?(?:as )?(.{2,40})$/,write:true},
];
function voiceNormalize(text){return String(text||'').toLowerCase().replace(/[’']/g,'').replace(/[^a-z0-9 ]+/g,' ').replace(/\s+/g,' ').trim().slice(0,120);}
/** Maps a spoken phrase to a command, or null when it is ordinary dictation. */
function voiceCommand(text){const phrase=voiceNormalize(text);for(const command of VOICE_COMMANDS){const match=command.pattern.exec(phrase);if(match)return {id:command.id,arg:match[1]||'',write:!!command.write};}return null;}

// "Open billing", "go to the shipments page", "show me Gmail": find the page in the person's own
// menu (so a page they are not allowed to use is never offered). "Create a sales agent ID" opens Users.
const VOICE_PAGE_ALIASES=Object.freeze({dashboard:'overview',home:'overview','main page':'overview',users:'records/users',user:'records/users','user ids':'records/users',staff:'records/users',agents:'records/users',tickets:'records/tickets','support tickets':'records/tickets',email:'inbox',emails:'inbox',calls:'inbox','email and calls':'inbox',gmail:'comms',justcall:'comms','just call':'comms',dialer:'comms','call monitoring':'comms?view=calls','call monitor':'comms?view=calls',popat:'assistant/chat',chat:'assistant/chat',shipping:'logistics/shipments',shipments:'logistics/shipments',finance:'finance',guidance:'knowledge/all',knowledge:'knowledge/all',reviews:'reviews/all','team chat':'team-chat','my team':'oversight/team',team:'oversight/team','work rules':'oversight/rules','my crm':'crm/home',crm:'records/leads','order desk':'order-desk'});
function voiceNavItems(){if(typeof document==='undefined'||typeof document.querySelectorAll!=='function')return [];return [...document.querySelectorAll('#primary-nav [data-route],.workspace-tabs [data-route]')].map(el=>({route:el.getAttribute('data-route'),label:String(el.textContent||'').trim()})).filter(item=>item.route&&item.label);}
function voicePageCommand(text){
 const phrase=voiceNormalize(text);if(!phrase)return null;
 if(/^(?:(?:i want to|i need to|how do i|how can i|help me|please|can you|lets) )*(?:create|make|add|open|set up)(?: a| an| new| the| my)* (?:(?:sales|support|staff|agent|team|employee|user|login|crm) )*(?:user|agent|staff|employee|login|id|account)s?(?: ids?| logins?| accounts?)?(?: please)?$/.test(phrase))return {id:'create_user'};
 const match=/^(?:please )?(?:open|show(?: me)?|go to|take me to|navigate to|switch to)(?: the| my)? (.{2,40}?)(?: page| tab| screen| dashboard)?(?: please)?$/.exec(phrase);if(!match)return null;
 const wanted=match[1],items=voiceNavItems(),alias=VOICE_PAGE_ALIASES[wanted];
 const found=items.find(item=>voiceNormalize(item.label)===wanted)||(alias&&items.find(item=>item.route===alias))||items.find(item=>voiceNormalize(item.label).split(' ').includes(wanted)&&wanted.length>3);
 if(found)return {id:'open_page',route:found.route,label:found.label};
 // Pages reached from inside another page (Users, Call monitoring) are checked when they open.
 if(alias&&['records/users','comms?view=calls','records/tickets'].includes(alias))return {id:'open_page',route:alias,label:wanted};
 return null;
}

/* ------------------------------------------------------------------ speech output */
function voiceSynth(){return typeof window!=='undefined'&&window.speechSynthesis&&typeof window.SpeechSynthesisUtterance==='function'?window.speechSynthesis:null;}
function voiceRecognitionCtor(){return typeof window==='undefined'?null:window.SpeechRecognition||window.webkitSpeechRecognition||null;}
function voiceMuted(){return typeof oversightMuted==='function'&&oversightMuted();}
function voiceReadAloud(){try{return localStorage.getItem(VOICE_READ_KEY)==='1';}catch{return false;}}
function setVoiceReadAloud(on){try{localStorage.setItem(VOICE_READ_KEY,on?'1':'0');}catch{}voiceRefreshControls();}
function voiceCanSpeak(){return !!voiceSynth()&&VOICE.unlocked&&!voiceMuted();}
// Popat is a man: prefer a male English voice (US, then UK, then India, then any English).
// Browsers do not label voice gender, so known male voice names are matched; female names are skipped.
// Names cover Windows/Edge, Chrome, Mac/iPhone and Android voices (Android names its voices by code).
const VOICE_MALE=/\b(male|man|david|mark|guy|daniel|alex|fred|aaron|arthur|oliver|james|ryan|christopher|eric|roger|steffan|thomas|tom|george|brian|matthew|justin|joey|kevin|andrew|davis|tony|jason|william|liam|connor|gordon|reed|rocko|eddy|grandpa|ralph|albert|junior|evan|nathan|lee|malcolm|rishi|ravi|prabhat|hemant|madhur|iol|iom|tpd|gbb|gbd|rjs|end)\b/i;
const VOICE_FEMALE=/\b(female|woman|zira|samantha|susan|hazel|libby|aria|jenny|karen|moira|tessa|veena|heera|kalpana|neerja|catherine|victoria|kate|fiona|serena|allison|ava|emma|joanna|kendra|kimberly|salli|ivy|amy|olivia|sonia|michelle|monica|nicky|swara|flo|shelley|sandy|grandma|ana|natasha|clara|emily|nancy|sara|google us english|sfg|iob|iog|tpc|tpf|gba|gbc|gbg|ahp|cxx|ene)\b/i;
function voiceLabel(v){return `${v?.name||''} ${v?.voiceURI||''}`.replace(/[-_.]/g,' ');}
function voiceIsMale(v){const label=voiceLabel(v);return VOICE_MALE.test(label)&&!VOICE_FEMALE.test(label.replace(VOICE_MALE,' '));}
function voiceList(){const synth=voiceSynth();try{return synth?.getVoices?.()||[];}catch{return [];}}
function voicePick(){
 const english=voiceList().filter(v=>/^en/i.test(v.lang||'')),male=english.filter(voiceIsMale);
 const byLang=list=>list.find(v=>/^en[-_]US/i.test(v.lang||''))||list.find(v=>/^en[-_]GB/i.test(v.lang||''))||list.find(v=>/^en[-_]IN/i.test(v.lang||''))||list[0]||null;
 return byLang(male)||byLang(english.filter(v=>!VOICE_FEMALE.test(voiceLabel(v))))||byLang(english);
}
/** Deeper pitch when no named male voice is installed, so Popat still sounds like a man. */
function voicePitch(voice){return voice&&voiceIsMale(voice)?0.9:0.72;}
// Asking once at startup makes Chrome start loading its voices before Popat first speaks.
voiceList();

/* ------------------------------------------------------------------ voice changer */
// Each person can change how Popat sounds: a preset, any installed browser voice, and pitch and
// speed. Saved in this browser only. "Popat" keeps the default deep man's voice.
const VOICE_SETTINGS_KEY='auapw.voice.settings';
const VOICE_PRESETS=Object.freeze([
 {id:'popat',label:'Popat (deep man)',pitch:null,rate:1},
 {id:'natural',label:'Natural',pitch:1,rate:1},
 {id:'giant',label:'Giant (extra deep)',pitch:0.3,rate:0.85},
 {id:'calm',label:'Slow and calm',pitch:0.85,rate:0.75},
 {id:'fast',label:'Fast talker',pitch:1,rate:1.5},
 {id:'cartoon',label:'Cartoon (high)',pitch:1.85,rate:1.15},
 {id:'custom',label:'Custom'},
]);
const VOICE_DEFAULT_SETTINGS=Object.freeze({preset:'popat',voiceURI:'',pitch:0.9,rate:1});
function voiceClamp(value,min,max,fallback){const n=Number(value);return Number.isFinite(n)?Math.min(max,Math.max(min,Math.round(n*100)/100)):fallback;}
function voiceSettings(){
 let raw=null;try{raw=JSON.parse(localStorage.getItem(VOICE_SETTINGS_KEY)||'null');}catch{raw=null;}
 if(!raw||typeof raw!=='object')return {...VOICE_DEFAULT_SETTINGS};
 return {preset:VOICE_PRESETS.some(p=>p.id===raw.preset)?raw.preset:'popat',voiceURI:typeof raw.voiceURI==='string'?raw.voiceURI.slice(0,300):'',
  pitch:voiceClamp(raw.pitch,0.1,2,VOICE_DEFAULT_SETTINGS.pitch),rate:voiceClamp(raw.rate,0.5,2,VOICE_DEFAULT_SETTINGS.rate)};
}
function saveVoiceSettings(next){const value={...voiceSettings(),...next};try{localStorage.setItem(VOICE_SETTINGS_KEY,JSON.stringify(value));}catch{}return voiceSettings();}
/** The installed voice chosen in the voice changer, or Popat's automatic man's voice. */
function voiceChosen(){const uri=voiceSettings().voiceURI;if(uri){const match=voiceList().find(v=>v.voiceURI===uri);if(match)return match;}return voicePick();}
/** Pitch and speed for the current voice changer setting. */
function voiceTune(voice){
 const settings=voiceSettings(),preset=VOICE_PRESETS.find(p=>p.id===settings.preset)||VOICE_PRESETS[0];
 if(preset.id==='custom')return {pitch:settings.pitch,rate:settings.rate};
 return {pitch:preset.pitch==null?voicePitch(voice):preset.pitch,rate:preset.rate};
}
function voiceOptionsHTML(selected){
 const voices=voiceList().filter(v=>v&&typeof v.voiceURI==='string').slice().sort((a,b)=>Number(/^en/i.test(b.lang||''))-Number(/^en/i.test(a.lang||''))||String(a.name).localeCompare(String(b.name))).slice(0,120);
 return `<option value="">Automatic (Popat's man voice)</option>`+voices.map(v=>`<option value="${esc(v.voiceURI)}" ${v.voiceURI===selected?'selected':''}>${esc(String(v.name||v.voiceURI).slice(0,80))} · ${esc(String(v.lang||'').slice(0,20))}</option>`).join('');
}
/** The voice changer panel on Popat's page. */
function voiceSettingsHTML(){
 if(!voiceSynth())return '';
 const settings=voiceSettings(),tune=voiceTune(voiceChosen());
 return `<details class="voice-changer" id="voice-changer" ${VOICE.changerOpen?'open':''}><summary>${VOICE_ICONS.speaker}<span>Voice changer</span><small>${esc((VOICE_PRESETS.find(p=>p.id===settings.preset)||VOICE_PRESETS[0]).label)}</small></summary><div class="voice-changer-body">
<label>Sound like<select data-voice-setting="preset">${VOICE_PRESETS.map(p=>`<option value="${p.id}" ${p.id===settings.preset?'selected':''}>${esc(p.label)}</option>`).join('')}</select></label>
<label>Voice<select data-voice-setting="voice" id="voice-changer-voice">${voiceOptionsHTML(settings.voiceURI)}</select></label>
<label>Pitch <output id="voice-changer-pitch-value">${tune.pitch.toFixed(2)}</output><input type="range" min="0.1" max="2" step="0.05" value="${tune.pitch}" data-voice-setting="pitch" aria-label="Pitch"></label>
<label>Speed <output id="voice-changer-rate-value">${tune.rate.toFixed(2)}×</output><input type="range" min="0.5" max="2" step="0.05" value="${tune.rate}" data-voice-setting="rate" aria-label="Speed"></label>
<div class="voice-changer-actions"><button type="button" class="btn small primary" data-voice-action="test-voice">Test voice</button><button type="button" class="btn small" data-voice-action="reset-voice">Reset to Popat</button></div>
<p class="voice-changer-note">Saved in this browser. The voices you can pick are the ones your computer or phone has installed.</p></div></details>`;
}
function voiceRefreshChanger(){const panel=typeof $==='function'?$('#voice-changer'):null;if(panel&&typeof panel.outerHTML==='string'&&voiceSynth())panel.outerHTML=voiceSettingsHTML();}
function voiceSettingChanged(target){
 const key=target?.dataset?.voiceSetting;if(!key)return;
 if(key==='preset'){const preset=VOICE_PRESETS.find(p=>p.id===target.value);if(!preset)return;if(preset.id==='custom'){const tune=voiceTune(voiceChosen());saveVoiceSettings({preset:'custom',pitch:tune.pitch,rate:tune.rate});}else saveVoiceSettings({preset:preset.id});voiceRefreshChanger();return;}
 if(key==='voice'){saveVoiceSettings({voiceURI:String(target.value||'')});voiceRefreshChanger();return;}
 if(key==='pitch'||key==='rate'){
  const current=voiceTune(voiceChosen()),next={preset:'custom',pitch:current.pitch,rate:current.rate};next[key]=voiceClamp(target.value,key==='pitch'?0.1:0.5,2,current[key]);
  const saved=saveVoiceSettings(next);const out=$('#voice-changer-'+key+'-value');if(out)out.textContent=key==='pitch'?saved.pitch.toFixed(2):saved.rate.toFixed(2)+'×';
  const preset=$('[data-voice-setting="preset"]');if(preset)preset.value='custom';
 }
}
// Chrome fills its voice list a moment after the page opens: refresh the picker when it arrives.
try{const synth=voiceSynth();if(synth&&typeof synth.addEventListener==='function')synth.addEventListener('voiceschanged',()=>{const select=typeof $==='function'?$('#voice-changer-voice'):null;if(select)select.innerHTML=voiceOptionsHTML(voiceSettings().voiceURI);});}catch{}
function voicePlain(text){return String(text||'').replace(/[*_`#>|~]+/g,' ').replace(/\[([^\]]*)\]\([^)]*\)/g,'$1').replace(/https?:\/\/\S+/g,'a link').replace(/\s+/g,' ').trim().slice(0,1500);}
/** Speaks text when audio is unlocked and not muted. Returns false when it stays silent. */
// Every spoken line comes out of Popat's mouth: he appears, his mouth moves word by word
// while the voice plays, and stops when it ends. (fromPopat: he is already showing the words.)
function voiceSpeak(text,{fromPopat=false}={}){
 const synth=voiceSynth(),clean=voicePlain(text);if(!clean||!voiceCanSpeak())return false;
 try{const busy=voiceBusy(synth);synth.cancel();
  const token={};VOICE.pending=token;
  const start=()=>{if(VOICE.pending!==token)return;VOICE.pending=null;
   try{const voice=voiceChosen(),tune=voiceTune(voice),parts=voiceChunks(clean),group={parts:[]};
    // A tab that was in the background can leave speech paused; resume before speaking.
    try{synth.resume?.();}catch{}
    parts.forEach((part,index)=>{
     const utterance=new window.SpeechSynthesisUtterance(part);if(voice){utterance.voice=voice;utterance.lang=voice.lang;}else utterance.lang='en-US';utterance.rate=tune.rate;utterance.pitch=tune.pitch;
     utterance.onboundary=event=>{if((!event||!event.name||event.name==='word')&&typeof motorBuddyWord==='function')motorBuddyWord();};
     // A cancelled earlier line also fires onend; only the line still playing may close his mouth,
     // and only when its last sentence ends (or any sentence fails).
     utterance.onend=()=>{if(index===parts.length-1)voiceFinished(group);};
     utterance.onerror=()=>voiceFinished(group);
     group.parts.push(utterance);
    });
    VOICE.current=group;for(const utterance of group.parts)synth.speak(utterance);voiceRefreshControls(true);}catch{VOICE.current=null;if(typeof motorBuddyQuiet==='function')motorBuddyQuiet();}
  };
  // Chrome loads its voice list a moment after the page opens. Speaking before then uses the
  // browser's default (often a woman's) voice, so the first line waits briefly for the list.
  if(!voiceList().length&&typeof synth.addEventListener==='function'){
   const ready=()=>{synth.removeEventListener?.('voiceschanged',ready);start();};
   synth.addEventListener('voiceschanged',ready);setTimeout(ready,900);
  }else if(busy)setTimeout(start,80); // Chrome drops a line spoken in the same instant as cancel().
  else start();
  if(!fromPopat&&typeof motorBuddyVoice==='function')motorBuddyVoice(clean);return true;}catch{VOICE.pending=null;return false;}
}
function voiceBusy(synth){try{return !!(synth.speaking||synth.pending);}catch{return false;}}
function voiceFinished(group){voiceRefreshControls();if(VOICE.current!==group)return;VOICE.current=null;if(typeof motorBuddyQuiet==='function')motorBuddyQuiet();}
/** Chrome stops long lines after about 15 seconds without ending them, so text is spoken sentence by sentence. */
function voiceChunks(text,max=180){
 const out=[];let line='';
 for(const piece of String(text).match(/[^.!?;:]+[.!?;:]*\s*/g)||[String(text)]){
  let rest=piece;
  while(rest.length>max){const cut=rest.lastIndexOf(' ',max);const at=cut>40?cut:max;if(line.trim()){out.push(line.trim());line='';}out.push(rest.slice(0,at).trim());rest=rest.slice(at);}
  if((line+rest).length>max&&line.trim()){out.push(line.trim());line='';}
  line+=rest;
 }
 if(line.trim())out.push(line.trim());return out.length?out:[String(text)];
}
function voiceStop(){VOICE.pending=null;try{voiceSynth()?.cancel();}catch{}voiceRefreshControls(false);}
function voiceSpeaking(){try{return !!VOICE.pending||!!voiceSynth()?.speaking;}catch{return false;}}
// Browsers only allow speech after a user gesture; the first click or key unlocks it.
function voiceUnlock(){if(VOICE.unlocked)return;VOICE.unlocked=true;const synth=voiceSynth();if(!synth)return;voiceList();try{const primer=new window.SpeechSynthesisUtterance(' ');primer.volume=0;synth.speak(primer);}catch{}}

/* ------------------------------------------------------------------ chat controls */
const VOICE_ICONS={speaker:'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9h4l5-4v14l-5-4H4zm12 0a4 4 0 0 1 0 6m2.5-8.5a7.5 7.5 0 0 1 0 11"/></svg>',mic:'<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/></svg>',stop:'<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="2"/></svg>'};
function voiceReplyButton(message){if(!voiceSynth()||!message||message.role!=='assistant'||message.status!=='completed')return '';return `<button type="button" class="voice-speak" data-voice-action="speak" data-voice-message="${esc(message.id)}" aria-label="Read this reply aloud" title="Read this reply aloud">${VOICE_ICONS.speaker}<span>Listen</span></button>`;}
// Inside an open lead or order: "summarize this lead", "next step", "move this lead to …".
function voiceRecordMicHTML(){if(!voiceRecognitionCtor())return '';return `<button type="button" class="voice-mic voice-record-mic ${VOICE.listening?'is-listening':''}" data-voice-action="mic" aria-pressed="${VOICE.listening}" aria-label="Ask your AI about this record" title="Say “summarize this lead”, “next step” or “move this lead to Quote sent”">${VOICE_ICONS.mic}</button>`;}
function voiceComposerHTML(){
 const synth=!!voiceSynth(),mic=!!voiceRecognitionCtor();if(!synth&&!mic)return '';
 return `<span class="voice-tools" role="group" aria-label="Voice">${mic?`<button type="button" id="voice-mic" class="voice-mic ${VOICE.listening?'is-listening':''}" data-voice-action="mic" aria-pressed="${VOICE.listening}" aria-label="${VOICE.listening?'Stop listening':'Speak a message or command'}" title="Speak a message or a command such as “open leads”">${VOICE_ICONS.mic}</button>`:''}${synth?`<label class="voice-toggle" title="Read new replies aloud"><input type="checkbox" id="voice-read-aloud" data-voice-action="read-aloud" ${voiceReadAloud()?'checked':''}><span>Read replies aloud</span></label><button type="button" id="voice-stop" class="voice-stop" data-voice-action="stop" aria-label="Stop speaking" title="Stop speaking" ${voiceSpeaking()?'':'hidden'}>${VOICE_ICONS.stop}</button>`:''}</span>`;
}
function voiceRefreshControls(speaking=voiceSpeaking()){
 const stop=typeof $==='function'?$('#voice-stop'):null;if(stop)stop.hidden=!speaking;
 const mics=typeof $$==='function'?$$('#voice-mic,#voice-topbar-mic,.voice-record-mic'):[];for(const mic of mics){if(mic){mic.classList?.toggle('is-listening',VOICE.listening);mic.setAttribute?.('aria-pressed',String(VOICE.listening));mic.setAttribute?.('aria-label',VOICE.listening?'Stop listening':'Talk to your AI');}}
 const read=typeof $==='function'?$('#voice-read-aloud'):null;if(read)read.checked=voiceReadAloud();
}
function voiceChatMessage(id){const work=typeof CHAT!=='undefined'?CHAT.view?.work:null;return work?.messages?.find(message=>message.id===id)||null;}
/** Called by the chat when a new reply is saved: speaks it when "Read replies aloud" is on. */
// When you talk to Popat, he answers out loud even if "Read replies aloud" is off.
function voiceAnnounceReply(message){if(message?.role!=='assistant'||message.status!=='completed')return false;const talked=VOICE.replyBy>Date.now();VOICE.replyBy=0;if(voiceReadAloud()||talked)return voiceSpeak(message.content);return false;}

// A microphone in the top bar gives spoken commands on every page, including an open record.
function renderVoiceTopbar(){
 const host=typeof $==='function'?$('.topbar-right'):null;if(!host||typeof host.insertBefore!=='function'||typeof document?.createElement!=='function')return;
 let button=$('#voice-topbar-mic');if(!S.user||!voiceRecognitionCtor()){if(button&&typeof button.remove==='function')button.remove();return;}
 if(!button){button=document.createElement('button');button.type='button';button.id='voice-topbar-mic';button.className='icon-btn voice-top-mic';button.dataset.voiceAction='mic';button.title='Talk to your AI: say “open leads”, “next step” or “read my alerts”';button.innerHTML=VOICE_ICONS.mic;host.insertBefore(button,host.firstChild);}
 voiceRefreshControls();
}

/* ------------------------------------------------------------------ dictation */
const VOICE_HEAR_ERRORS={
 'not-allowed':'Allow microphone access for this site (the lock icon in the address bar) to talk to your AI.',
 'service-not-allowed':'Allow microphone access for this site (the lock icon in the address bar) to talk to your AI.',
 'audio-capture':'No microphone was found. Plug one in or check your sound settings.',
 'no-speech':'I did not hear anything. Tap the microphone and speak again.',
 'network':'Voice input needs an internet connection. Check your connection and try again.',
};
function voiceListen(){
 const Ctor=voiceRecognitionCtor();if(!Ctor){toast('Voice input is not supported in this browser.',true);return false;}
 if(VOICE.listening){try{VOICE.recognition?.stop();}catch{}return false;}
 if(voiceSpeaking())voiceStop();
 let recognition;try{recognition=new Ctor();}catch{toast('Voice input could not start.',true);return false;}
 recognition.lang='en-US';recognition.interimResults=false;recognition.maxAlternatives=1;recognition.continuous=false;
 recognition.onresult=event=>{const result=event?.results?.[0]?.[0];if(result&&typeof result.transcript==='string'){if(typeof motorBuddyListening==='function')motorBuddyListening(false,result.transcript);voiceHeard(result.transcript);}};
 recognition.onerror=event=>{const message=VOICE_HEAR_ERRORS[event?.error];if(message)toast(message,true);};
 recognition.onend=()=>{VOICE.listening=false;VOICE.recognition=null;voiceRefreshControls();if(typeof motorBuddyListening==='function')motorBuddyListening(false);};
 VOICE.recognition=recognition;VOICE.listening=true;voiceRefreshControls();if(typeof motorBuddyListening==='function')motorBuddyListening(true);
 try{recognition.start();}catch{VOICE.listening=false;VOICE.recognition=null;voiceRefreshControls();return false;}
 return true;
}
/** Routes a transcript: a known command runs (writes only after confirm); anything else is dictation. */
function voiceHeard(transcript){
 const text=String(transcript||'').trim().slice(0,4000);if(!text)return null;
 const command=voiceCommand(text)||voicePageCommand(text);if(command){voiceRun(command);return command;}
 const popatInput=typeof $==='function'?$('#chat-message-input'):null,input=popatInput||(typeof $==='function'?$('#team-chat-input'):null);
 if(input&&!input.readOnly){if(popatInput)VOICE.replyBy=Date.now()+5*60*1000;input.value=(input.value?input.value.replace(/\s*$/,' '):'')+text;input.value=input.value.slice(0,popatInput?4000:2000);if(typeof input.dispatchEvent==='function'&&typeof Event==='function')input.dispatchEvent(new Event('input',{bubbles:true}));
  // On Popat's chat page what you say is sent straight away; his answer is read out (replyBy above).
  const form=popatInput?$('#chat-compose'):null;if(form&&typeof form.requestSubmit==='function'){form.requestSubmit();return {id:'ask'};}
  input.focus?.();return {id:'dictation'};}
 // Anywhere else, anything that is not a command is a question for Popat: he answers out loud.
 void voiceAskPopat(text);return {id:'ask'};
}
/* ------------------------------------------------------------------ talking with Popat */
// One spoken conversation per browser tab, so a follow-up question ("and the second one?") has context.
// Only the text you said is sent (never audio), through the same assistant, limits and role rules as Chat.
const VOICE_THREAD_KEY='auapw.popat.voiceThread';
function voiceThread(value){try{if(value===undefined)return sessionStorage.getItem(VOICE_THREAD_KEY)||null;if(value)sessionStorage.setItem(VOICE_THREAD_KEY,value);else sessionStorage.removeItem(VOICE_THREAD_KEY);}catch{}return null;}
function voiceAnswer(text){if(!voiceSpeak(text)&&!(typeof motorBuddySay==='function'&&motorBuddySay(text)))toast(text);return text;}
async function voiceAskPopat(text){
 const question=String(text||'').trim().slice(0,4000);if(!question||VOICE.asking)return null;
 VOICE.asking=true;
 if(typeof motorBuddyStand==='function')motorBuddyStand(`You said: “${question.slice(0,160)}” Let me think…`,'is-thinking');
 const send=threadId=>api('/api/chat/messages',{method:'POST',quiet:true,body:{...(threadId?{threadId}:{}),requestId:crypto.randomUUID(),message:question,mode:'chat',tone:'concise'}});
 try{
  let thread=voiceThread(),receipt;
  try{receipt=await send(thread);}
  catch(error){
   // The spoken conversation is full, busy or gone: start a fresh one once.
   if(!thread||![404,409].includes(error?.status))throw error;
   voiceThread('');thread=null;receipt=await send(null);
  }
  if(receipt?.threadId)voiceThread(receipt.threadId);
  for(let i=0;receipt?.status==='pending'&&i<20;i++){await new Promise(done=>setTimeout(done,1500));receipt=await api('/api/chat/requests/'+encodeURIComponent(receipt.requestId),{quiet:true});}
  if(receipt?.status==='completed'&&receipt.message?.content)return voiceAnswer(receipt.message.content);
  if(receipt?.status==='pending')return voiceAnswer('I am still working on that. Open Chat to see my answer when it is ready.');
  return voiceAnswer(receipt?.error||'Sorry, I could not answer that just now. Please try again.');
 }catch(error){
  return voiceAnswer(error?.status===403?'You do not have access to the assistant. Ask an administrator.':String(error?.message||'Sorry, I could not answer that just now. Please try again.'));
 }finally{VOICE.asking=false;if(typeof $==='function'&&$('#motor-buddy.is-thinking'))$('#motor-buddy').classList.remove('is-thinking');}
}

/* ------------------------------------------------------------------ commands */
function voiceSay(text){if(!voiceSpeak(text)&&!(typeof motorBuddySay==='function'&&motorBuddySay(text)))toast(text);return text;}
function voiceRecord(){const state=typeof S!=='undefined'?S.drawer:null;return state&&state.type==='record'&&['leads','orders'].includes(state.module)?state:null;}
function voiceRecordName(module,id){const short=/^[A-Za-z0-9-]{1,12}$/.test(String(id||''));return (module==='orders'?'order':'lead')+(short?' '+id:'');}
function voiceRun(command){
 if(command.write)return voiceConfirmWrite(command);
 if(command.id==='stop'){voiceStop();return 'stopped';}
 if(command.id==='open_work'){navigate('oversight/me');return voiceSay('Opening your work.');}
 if(command.id==='open_leads'){navigate('records/leads');return voiceSay('Opening leads.');}
 if(command.id==='open_orders'){navigate('records/orders');return voiceSay('Opening orders.');}
 if(command.id==='open_page'){navigate(command.route);return voiceSay(`Opening ${command.label}.`);}
 if(command.id==='create_user'){
  if((typeof S==='undefined'?null:S.user?.role)!=='admin')return voiceSay('Only an admin can create staff logins. Ask an admin to open Users and click Create user manually.');
  navigate('records/users');return voiceSay('Opening Users. Click Create user manually, fill in the name, email, team and role, and set a temporary password. Share it privately; they change it at first sign-in.');
 }
 if(command.id==='read_alerts'){const items=VOICE.recent.slice(-5);return voiceSay(items.length?`You have ${items.length} recent alert${items.length===1?'':'s'}. `+items.join(' '):'You have no new alerts.');}
 const record=voiceRecord(),view=record?.pipeline?.view;
 if(!record||!view)return voiceSay('Open a lead or an order first, then ask again.');
 const name=voiceRecordName(record.module,record.id),suggestion=view.suggestion||{};
 if(command.id==='next_step')return voiceSay(suggestion.nextAction?.text?`Next step for ${name}: ${suggestion.nextAction.text}`:`There is no suggested next step for ${name} yet.`);
 if(command.id==='summarize'){
  const parts=[`${name[0].toUpperCase()+name.slice(1)} is at ${view.stage?.label||'an unknown stage'}.`];
  if(Array.isArray(suggestion.missing)&&suggestion.missing.length)parts.push('Still missing: '+suggestion.missing.slice(0,4).join(', ')+'.');
  if(suggestion.ai?.status==='completed'&&suggestion.ai.summary)parts.push(suggestion.ai.summary);
  if(suggestion.nextAction?.text)parts.push('Next step: '+suggestion.nextAction.text);
  return voiceSay(parts.join(' '));
 }
 return null;
}
function voiceFind(items,arg){const wanted=voiceNormalize(arg);return (items||[]).find(item=>voiceNormalize(item.label)===wanted||voiceNormalize(item.key)===wanted)||null;}
/** Spoken record changes never apply on their own: they show what will happen and wait for Confirm.
 * A stage move then opens the normal stage pre-check, which needs its own confirmation. */
function voiceConfirmWrite(command){
 const record=voiceRecord(),view=record?.pipeline?.view;
 if(!record||!view)return voiceSay('Open the lead or order you want to change first.');
 let action=null;
 if(command.id==='move_stage'){const stage=voiceFind(view.stages,command.arg);if(stage)action={kind:'stage',key:stage.key,text:`Move ${voiceRecordName(record.module,record.id)} to ${stage.label}? The stage check opens next; nothing changes until you confirm there too.`};}
 if(command.id==='mark_tag'){const tag=voiceFind(view.tags?.options,command.arg);if(tag)action={kind:'tag',key:tag.key,text:`${(view.tags?.selected||[]).includes(tag.key)?'Remove':'Add'} the “${tag.label}” tag on ${voiceRecordName(record.module,record.id)}?`};}
 if(!action)return voiceSay(`I did not find “${command.arg}” on this ${record.module==='orders'?'order':'lead'}. Nothing was changed.`);
 VOICE.confirm={...action,module:record.module,id:record.id};voiceRenderConfirm();voiceSpeak(action.text+' Choose Confirm or Cancel.');
 return 'confirm';
}
function voiceRenderConfirm(){
 if(typeof document==='undefined'||typeof document.createElement!=='function')return;
 let box=document.getElementById?.('voice-confirm');
 if(!VOICE.confirm){
  if(box){
   const inside=!!(document.activeElement&&box.contains?.(document.activeElement)),back=VOICE.returnFocus;box.remove();VOICE.returnFocus=null;
   // Give focus back to where the user was before the confirm step, if that control is still on the page.
   if(inside&&back?.isConnected&&typeof back.focus==='function')back.focus();
  }
  return;
 }
 if(!box){box=document.createElement('div');box.id='voice-confirm';box.className='voice-confirm';box.setAttribute('role','alertdialog');box.setAttribute('aria-modal','true');box.setAttribute('aria-labelledby','voice-confirm-text');document.body?.appendChild(box);VOICE.returnFocus=document.activeElement||null;}
 box.innerHTML=`<p id="voice-confirm-text">${esc(VOICE.confirm.text)}</p><div class="voice-confirm-actions"><button type="button" class="btn" data-voice-action="cancel">Cancel</button><button type="button" class="btn primary" data-voice-action="confirm">Confirm</button></div>`;
 // Keyboard users land on Confirm; Escape cancels and Tab stays inside the confirm step (see voiceConfirmKeydown).
 box.querySelector?.('[data-voice-action="confirm"]')?.focus?.();
}
function voiceCancelConfirm(){VOICE.confirm=null;voiceRenderConfirm();voiceSay('Cancelled. Nothing was changed.');}
/** While the voice confirm step is open it is the active dialog: Escape cancels it (before the drawer
 * or modal handlers see the key) and Tab cycles between its two buttons. */
function voiceConfirmKeydown(event){
 if(!VOICE.confirm||!event)return;
 const box=typeof document!=='undefined'?document.getElementById?.('voice-confirm'):null;if(!box)return;
 if(event.key==='Escape'){event.preventDefault?.();event.stopImmediatePropagation?.();voiceCancelConfirm();return;}
 if(event.key==='Tab'){
  const buttons=[...(box.querySelectorAll?.('button:not([disabled])')||[])];if(!buttons.length)return;
  event.preventDefault?.();event.stopImmediatePropagation?.();
  const at=buttons.indexOf(document.activeElement),next=at<0?(event.shiftKey?buttons.length-1:0):(at+(event.shiftKey?buttons.length-1:1))%buttons.length;
  buttons[next].focus?.();
 }
}
async function voiceConfirmed(){
 const pending=VOICE.confirm;VOICE.confirm=null;voiceRenderConfirm();if(!pending)return false;
 const record=voiceRecord();if(!record||record.module!==pending.module||record.id!==pending.id||typeof handlePipelineAction!=='function'){toast('That record is no longer open. Nothing was changed.',true);return false;}
 await handlePipelineAction(pending.kind==='stage'?{dataset:{pipelineAction:'stage',stage:pending.key},disabled:false}:{dataset:{pipelineAction:'tag',tag:pending.key},disabled:false});
 return true;
}

/* ------------------------------------------------------------------ coaching */
function voiceJoin(items){return items.length<2?items.join(''):items.slice(0,-1).join(', ')+' and '+items[items.length-1];}
/** Deterministic coaching words from pre-check finding codes. Only the record id appears. */
function voiceCoachingText(alert){
 const codes=(Array.isArray(alert?.codes)?alert.codes:[]).filter(code=>Object.hasOwn(VOICE_COACH_FIX,code));if(!codes.length)return '';
 const subject=/^[A-Za-z0-9-]{1,12}$/.test(String(alert.recordId||''))?voiceRecordName(alert.module,alert.recordId):'this '+(alert.module==='orders'?'order':'lead');
 const stage=VOICE_STAGE_LABELS[alert.toStage]||'',missing=codes.filter(code=>Object.hasOwn(VOICE_COACH_MISSING,code)),other=codes.filter(code=>!missing.includes(code));
 const sentences=[];
 if(alert.outcome==='block')sentences.push(`Your move of ${subject}${stage?' to '+stage:''} was blocked.`);
 else if(missing.length)sentences.push(`You moved ${subject}${stage?' to '+stage:''} without ${voiceJoin(missing.map(code=>VOICE_COACH_MISSING[code]))}.`);
 else sentences.push(`Check ${subject}${stage?' before it moves to '+stage:''}.`);
 if(missing.length){const fixes=missing.map((code,index)=>index?VOICE_COACH_FIX[code][0].toLowerCase()+VOICE_COACH_FIX[code].slice(1):VOICE_COACH_FIX[code]);const next=VOICE_STAGE_NEXT[alert.toStage];sentences.push(voiceJoin(fixes)+(next?', '+next:'')+'.');}
 for(const code of other)sentences.push(VOICE_COACH_FIX[code]);
 return sentences.join(' ');
}
function voiceShowCoaching(text){
 if(typeof document==='undefined'||typeof document.createElement!=='function'){toast(text);return;}
 let box=document.getElementById?.('voice-coach');
 if(!box){box=document.createElement('div');box.id='voice-coach';box.className='voice-coach';box.setAttribute('role','status');box.setAttribute('aria-live','polite');document.body?.appendChild(box);}
 box.innerHTML=`<span class="voice-coach-mark" aria-hidden="true">${VOICE_ICONS.speaker}</span><div><strong>Coaching from your team AI</strong><p>${esc(text)}</p></div><button type="button" class="voice-coach-close" data-voice-action="dismiss-coach" aria-label="Dismiss coaching">×</button>`;
 box.hidden=false;clearTimeout(VOICE.coachTimer);VOICE.coachTimer=setTimeout(()=>{if(box)box.hidden=true;},30000);
}
/** Coaching for the signed-in user's own warned or blocked stage moves: spoken when audio is
 * unlocked and not muted, otherwise the same words appear in a coaching card. */
function voiceCoach(alert){const text=voiceCoachingText(alert);if(!text)return null;voiceRemember([text]);if(voiceSpeak(text))return {spoken:true,text};voiceShowCoaching(text);return {spoken:false,text};}
function voiceRemember(items){for(const item of items||[]){const text=typeof item==='string'?item:item?.title;if(typeof text==='string'&&text)VOICE.recent.push(text.slice(0,240));}if(VOICE.recent.length>20)VOICE.recent=VOICE.recent.slice(-20);}

/* ------------------------------------------------------------------ events */
function voiceHandleClick(event){
 const target=event?.target?.closest?.('[data-voice-action]');if(!target)return;
 const action=target.dataset.voiceAction;
 if(action==='read-aloud'){setVoiceReadAloud(!!target.checked);return;}
 event.preventDefault?.();
 if(action==='speak'){const message=voiceChatMessage(target.dataset.voiceMessage);if(message&&!voiceSpeak(message.content))toast(voiceMuted()?'Sound is muted. Turn the alert sound on to hear replies.':'Speech is not available in this browser.',true);}
 else if(action==='stop')voiceStop();
 else if(action==='mic')voiceListen();
 else if(action==='confirm')void voiceConfirmed();
 else if(action==='cancel')voiceCancelConfirm();
 else if(action==='test-voice'){VOICE.unlocked=true;if(!voiceSpeak(`Hello, I am ${typeof popatName==='function'?popatName():'Popat'}. This is how I will sound.`))toast(voiceMuted()?'Sound is muted. Turn the alert sound on to hear Popat.':'Speech is not available in this browser.',true);}
 else if(action==='reset-voice'){try{localStorage.removeItem(VOICE_SETTINGS_KEY);}catch{}voiceRefreshChanger();}
 else if(action==='dismiss-coach'){const box=document.getElementById?.('voice-coach');if(box)box.hidden=true;}
}
function stopVoice(){const top=typeof $==='function'?$('#voice-topbar-mic'):null;if(top&&typeof top.remove==='function')top.remove();voiceStop();try{VOICE.recognition?.abort?.();}catch{}VOICE.listening=false;VOICE.recognition=null;VOICE.confirm=null;VOICE.recent=[];voiceRenderConfirm();const box=typeof document!=='undefined'?document.getElementById?.('voice-coach'):null;if(box)box.hidden=true;}
if(typeof window!=='undefined'&&typeof window.addEventListener==='function'){['pointerdown','keydown'].forEach(type=>window.addEventListener(type,voiceUnlock,{capture:true,passive:true}));}
if(typeof document!=='undefined'&&typeof document.addEventListener==='function'){document.addEventListener('keydown',voiceConfirmKeydown,true);document.addEventListener('click',voiceHandleClick);document.addEventListener('change',event=>{if(event?.target?.dataset?.voiceAction==='read-aloud')setVoiceReadAloud(!!event.target.checked);else if(event?.target?.dataset?.voiceSetting)voiceSettingChanged(event.target);});document.addEventListener('input',event=>{const key=event?.target?.dataset?.voiceSetting;if(key==='pitch'||key==='rate')voiceSettingChanged(event.target);});document.addEventListener('toggle',event=>{if(event?.target?.id==='voice-changer')VOICE.changerOpen=!!event.target.open;},true);}
// A pending voice confirm belongs to the record drawer it was spoken in: closing the drawer drops it.
if(typeof closeDrawer==='function'){const voiceBaseCloseDrawer=closeDrawer;closeDrawer=function(){if(VOICE.confirm){VOICE.confirm=null;voiceRenderConfirm();}return voiceBaseCloseDrawer.apply(this,arguments);};}
