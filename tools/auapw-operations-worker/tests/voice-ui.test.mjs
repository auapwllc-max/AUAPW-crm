import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const source = read('src/voice-ui.js'), css = read('src/voice-ui.css'), chatSource = read('src/chat-ui.js'), template = read('src/ui.html');
const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function sandbox({ synth = true, recognition = true, muted = false, drawer = null, chat = false, extra = {} } = {}) {
  const spoken = [], toasts = [], navigations = [], pipeline = [], listeners = {}, docListeners = {}, elements = new Map(), store = new Map(), recognizers = [];
  class Utterance { constructor(text) { this.text = text; this.volume = 1; } }
  const speechSynthesis = { speaking: false, cancel() { this.cancelled = (this.cancelled || 0) + 1; }, speak(u) { spoken.push(u); }, getVoices: () => [{ name: 'Fixture GB', lang: 'en-GB' }, { name: 'Fixture US', lang: 'en-US' }, { name: 'Fixture FR', lang: 'fr-FR' }] };
  class Recognition { constructor() { recognizers.push(this); } start() { this.started = true; } stop() { this.stopped = true; this.onend?.(); } abort() { this.aborted = true; } }
  const makeElement = () => ({ attributes: {}, dataset: {}, hidden: false, innerHTML: '', setAttribute(k, v) { this.attributes[k] = v; }, remove() { elements.delete(this.id); this.removed = true; } });
  const body = { appendChild(el) { elements.set(el.id, el); } };
  const input = { value: '', readOnly: false, events: [], dispatchEvent(event) { this.events.push(event.type); }, focus() { this.focused = true; } };
  const window = { addEventListener: (type, fn) => { listeners[type] = fn; }, ...(synth ? { speechSynthesis, SpeechSynthesisUtterance: Utterance } : {}), ...(recognition ? { webkitSpeechRecognition: Recognition } : {}) };
  const context = {
    window, S: { user: { id: 'agent-1', role: 'sales' }, drawer, meta: {} },
    document: { body, createElement: makeElement, getElementById: id => elements.get(id) || null, addEventListener: (type, fn) => { docListeners[type] = fn; } },
    localStorage: { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)) },
    $: selector => selector === '#chat-message-input' ? (chat ? input : null) : null,
    esc: escape, toast: (m, e) => toasts.push({ m, e: !!e }), navigate: route => navigations.push(route),
    oversightMuted: () => muted, handlePipelineAction: async element => { pipeline.push({ ...element.dataset }); },
    Event: class { constructor(type) { this.type = type; } },
    setTimeout: () => 1, clearTimeout: () => {}, Object, Array, String, Number, JSON, Map, Set, Promise, RegExp,
    ...extra
  };
  vm.createContext(context);
  vm.runInContext(source, context);
  const unlock = () => listeners.pointerdown();
  const click = dataset => docListeners.click({ target: { checked: dataset.checked, closest: () => ({ dataset, checked: dataset.checked }) }, preventDefault() {} });
  return { context, spoken, toasts, navigations, pipeline, elements, store, recognizers, input, speechSynthesis, unlock, click, docListeners };
}
const words = utterance => utterance.text;
const leadDrawer = (id = '4821') => ({ type: 'record', module: 'leads', id, pipeline: { view: { module: 'leads', stage: { key: 'contacted', label: 'Contacted' }, stages: [{ key: 'new', label: 'New' }, { key: 'contacted', label: 'Contacted' }, { key: 'quote_sent', label: 'Quote sent' }], tags: { options: [{ key: 'vin_requested', label: 'VIN requested' }], selected: [] }, suggestion: { missing: ['VIN not received'], nextAction: { text: 'Request the VIN before quoting.' }, ai: { status: 'completed', summary: 'Customer wants a front axle.' } } } } });

test('the spoken command map recognises the six commands and leaves ordinary speech as dictation', () => {
  const { context } = sandbox();
  const cases = { 'Open my work': 'open_work', 'open leads.': 'open_leads', 'Show my orders': 'open_orders', 'Read my alerts': 'read_alerts', 'Summarize this lead': 'summarize', 'summarise this order': 'summarize', 'Next step': 'next_step', "What's the next step?": 'next_step', 'stop talking': 'stop' };
  for (const [phrase, id] of Object.entries(cases)) assert.equal(context.voiceCommand(phrase)?.id, id, phrase);
  assert.deepEqual({ ...context.voiceCommand('Move this lead to quote sent') }, { id: 'move_stage', arg: 'quote sent', write: true });
  assert.equal(context.voiceCommand('Mark VIN requested').write, true);
  for (const phrase of ['Hello, the customer needs a 2014 alternator', 'open the pod bay doors', '']) assert.equal(context.voiceCommand(phrase), null, phrase);
});

test('no audio plays before the first click or key; afterwards an English voice reads replies and commands', () => {
  const h = sandbox();
  assert.equal(h.context.voiceSpeak('Hello'), false); assert.equal(h.spoken.length, 0, 'silent before a user gesture');
  h.context.voiceRun(h.context.voiceCommand('open leads')); assert.deepEqual(h.navigations, ['records/leads']); assert.equal(h.toasts.at(-1).m, 'Opening leads.', 'locked voice falls back to on-screen text');
  h.unlock(); assert.equal(h.spoken[0].volume, 0, 'the unlock primer is silent');
  assert.equal(h.context.voiceSpeak('**Quote** ready: https://example.invalid/x'), true); const said = h.spoken.at(-1);
  assert.equal(words(said), 'Quote ready: a link'); assert.equal(said.voice.lang, 'en-US');
  h.context.voiceRun(h.context.voiceCommand('open my work')); assert.equal(h.navigations.at(-1), 'oversight/me'); assert.equal(words(h.spoken.at(-1)), 'Opening your work.');
  h.context.voiceRemember([{ title: 'New lead #77' }]); h.context.voiceRun(h.context.voiceCommand('read my alerts')); assert.equal(words(h.spoken.at(-1)), 'You have 1 recent alert. New lead 77', 'markdown symbols are not read out');
  h.context.voiceRun(h.context.voiceCommand('stop')); assert.ok(h.speechSynthesis.cancelled >= 1);
});

test('the global mute keeps every assistant silent', () => {
  const h = sandbox({ muted: true }); h.unlock(); const before = h.spoken.length;
  assert.equal(h.context.voiceSpeak('Hello'), false); assert.equal(h.spoken.length, before);
  assert.equal(h.context.voiceAnnounceReply({ role: 'assistant', status: 'completed', content: 'Hi' }), false);
});

test('read replies aloud is an opt-in stored toggle', () => {
  const h = sandbox(); h.unlock();
  assert.equal(h.context.voiceAnnounceReply({ role: 'assistant', status: 'completed', content: 'Saved reply.' }), false, 'off by default');
  h.click({ voiceAction: 'read-aloud', checked: true }); assert.equal(h.store.get('auapw.voice.readAloud'), '1');
  assert.equal(h.context.voiceAnnounceReply({ role: 'assistant', status: 'completed', content: 'Saved reply.' }), true); assert.equal(words(h.spoken.at(-1)), 'Saved reply.');
  assert.equal(h.context.voiceAnnounceReply({ role: 'assistant', status: 'failed', content: 'x' }), false);
});

test('record changes asked by voice never apply on their own: Confirm is required, Cancel changes nothing', async () => {
  const h = sandbox({ drawer: leadDrawer() }); h.unlock();
  assert.equal(h.context.voiceHeard('Move this lead to quote sent').id, 'move_stage');
  assert.equal(h.pipeline.length, 0, 'nothing applied by the command itself');
  const box = h.elements.get('voice-confirm'); assert.match(box.innerHTML, /Move lead 4821 to Quote sent\?/); assert.match(box.innerHTML, /data-voice-action="confirm"/); assert.equal(box.attributes.role, 'alertdialog');
  h.click({ voiceAction: 'cancel' }); await new Promise(r => setImmediate(r)); assert.equal(h.pipeline.length, 0); assert.equal(h.elements.has('voice-confirm'), false);
  h.context.voiceHeard('move this lead to quote sent'); h.click({ voiceAction: 'confirm' }); await new Promise(r => setImmediate(r));
  assert.deepEqual(h.pipeline, [{ pipelineAction: 'stage', stage: 'quote_sent' }], 'confirm opens the normal stage pre-check');
  h.context.voiceHeard('mark VIN requested'); assert.equal(h.pipeline.length, 1); h.click({ voiceAction: 'confirm' }); await new Promise(r => setImmediate(r)); assert.deepEqual(h.pipeline.at(-1), { pipelineAction: 'tag', tag: 'vin_requested' });
  h.context.voiceHeard('move this lead to warehouse nine'); assert.equal(h.elements.has('voice-confirm'), false); assert.match(words(h.spoken.at(-1)), /Nothing was changed/);
  // A different record opened before confirming is never changed.
  h.context.voiceHeard('move this lead to quote sent'); h.context.S.drawer = leadDrawer('9999'); h.click({ voiceAction: 'confirm' }); await new Promise(r => setImmediate(r)); assert.equal(h.pipeline.length, 2); assert.equal(h.toasts.at(-1).e, true);
});

test('summarize and next step read only the open record\'s pipeline view', () => {
  const h = sandbox({ drawer: leadDrawer() }); h.unlock();
  h.context.voiceRun(h.context.voiceCommand('next step')); assert.equal(words(h.spoken.at(-1)), 'Next step for lead 4821: Request the VIN before quoting.');
  h.context.voiceRun(h.context.voiceCommand('summarize this lead')); assert.equal(words(h.spoken.at(-1)), 'Lead 4821 is at Contacted. Still missing: VIN not received. Customer wants a front axle. Next step: Request the VIN before quoting.');
  const none = sandbox(); none.context.voiceRun(none.context.voiceCommand('next step')); assert.match(none.toasts.at(-1).m, /Open a lead or an order first/);
});

test('the microphone dictates into the composer or runs a command, and is hidden when unsupported', () => {
  const h = sandbox({ chat: true });
  assert.match(h.context.voiceComposerHTML(), /id="voice-mic"/); assert.match(h.context.voiceComposerHTML(), /Read replies aloud/); assert.match(h.context.voiceComposerHTML(), /id="voice-stop"[^>]*hidden/);
  assert.equal(h.context.voiceListen(), true); const rec = h.recognizers[0]; assert.equal(rec.lang, 'en-US'); assert.equal(rec.started, true); assert.equal(rec.continuous, false);
  rec.onresult({ results: [[{ transcript: 'Customer needs a 2014 alternator' }]] }); assert.equal(h.input.value, 'Customer needs a 2014 alternator'); assert.deepEqual(h.input.events, ['input']);
  rec.onresult({ results: [[{ transcript: 'Open orders' }]] }); assert.deepEqual(h.navigations, ['records/orders']); assert.equal(h.input.value, 'Customer needs a 2014 alternator', 'commands are not typed into the message');
  rec.onend(); assert.equal(vm.runInContext('VOICE.listening', h.context), false);
  const bare = sandbox({ synth: false, recognition: false });
  assert.equal(bare.context.voiceComposerHTML(), ''); assert.equal(bare.context.voiceReplyButton({ id: 'm', role: 'assistant', status: 'completed' }), '');
  assert.equal(bare.context.voiceListen(), false); assert.match(bare.toasts[0].m, /not supported/);
  const listenOnly = sandbox({ synth: false }); assert.match(listenOnly.context.voiceComposerHTML(), /voice-mic/); assert.doesNotMatch(listenOnly.context.voiceComposerHTML(), /Read replies aloud/);
});

test('signed-in staff get a talk button in the top bar and on the open record; sign-out removes it', () => {
  const h = sandbox(); const host = { firstChild: null, insertBefore(el) { h.elements.set(el.id, el); this.firstChild = el; } };
  h.context.$ = selector => selector === '.topbar-right' ? host : selector === '#voice-topbar-mic' ? (h.elements.get('voice-topbar-mic') || null) : null;
  h.context.renderVoiceTopbar(); const mic = h.elements.get('voice-topbar-mic');
  assert.ok(mic, 'the top bar gets a microphone'); assert.equal(mic.type, 'button'); assert.equal(mic.dataset.voiceAction, 'mic'); assert.match(mic.title, /open leads/);
  h.context.renderVoiceTopbar(); assert.equal(h.elements.size, 1, 'rendering again does not add a second button');
  assert.match(h.context.voiceRecordMicHTML(), /class="voice-mic voice-record-mic[^"]*" data-voice-action="mic"/); assert.match(h.context.voiceRecordMicHTML(), /aria-label="Ask your AI about this record"/);
  h.context.stopVoice(); assert.equal(mic.removed, true); assert.equal(h.elements.has('voice-topbar-mic'), false);
  h.context.renderVoiceTopbar(); h.context.S.user = null; h.context.renderVoiceTopbar(); assert.equal(h.elements.has('voice-topbar-mic'), false, 'signed-out pages have no microphone');
  const bare = sandbox({ recognition: false }); const bareHost = { firstChild: null, insertBefore(el) { bare.elements.set(el.id, el); } };
  bare.context.$ = selector => selector === '.topbar-right' ? bareHost : null; bare.context.renderVoiceTopbar();
  assert.equal(bare.elements.size, 0, 'no microphone where the browser cannot listen'); assert.equal(bare.context.voiceRecordMicHTML(), '');
  const pipeline = read('src/pipeline-ui.js'); assert.match(pipeline, /typeof voiceRecordMicHTML==='function'\?voiceRecordMicHTML\(\):''/);
  assert.match(template, /startOversightAlerts\(\);[^\n]*renderVoiceTopbar\(\)/); assert.match(template, /stopVoice\(\)/);
});

test('coaching words are built only from finding codes and the record id', () => {
  const { context } = sandbox();
  assert.equal(context.voiceCoachingText({ module: 'leads', recordId: '4821', toStage: 'quote_sent', outcome: 'warning', codes: ['vin_missing'] }), 'You moved lead 4821 to Quote sent without a VIN. Ask the customer for the VIN, then send the quote.');
  assert.equal(context.voiceCoachingText({ module: 'leads', recordId: 'manual-lead:3f0c1f6e-0000-4000-8000-000000000000', toStage: 'quote_sent', outcome: 'warning', codes: ['vin_missing', 'zip_missing'] }), 'You moved this lead to Quote sent without a VIN and a delivery ZIP code. Ask the customer for the VIN and ask for the delivery ZIP code so shipping can be priced, then send the quote.');
  assert.equal(context.voiceCoachingText({ module: 'orders', recordId: '77', toStage: 'shipped', outcome: 'warning', codes: ['tracking_missing'] }), 'You moved order 77 to Shipped without a tracking number. Add the tracking number to the order, then mark it shipped.');
  assert.equal(context.voiceCoachingText({ module: 'leads', recordId: '12', toStage: 'contacted', outcome: 'block', codes: ['card_number_in_notes'] }), 'Your move of lead 12 to Contacted was blocked. A card number was written in the notes. Remove it now, and never type card numbers into the CRM.');
  assert.equal(context.voiceCoachingText({ module: 'leads', recordId: '12', toStage: 'contacted', outcome: 'warning', codes: ['lead_response_late'] }), 'Check lead 12 before it moves to Contacted. This lead waited too long for its first reply. Contact new leads within the response time.');
  assert.equal(context.voiceCoachingText({ module: 'leads', recordId: '12', codes: ['unknown_code'] }), '');
});

test('coaching is spoken in words when sound is unlocked, otherwise shown as a coaching card', () => {
  const alert = { kind: 'coaching', module: 'leads', recordId: '4821', toStage: 'quote_sent', outcome: 'warning', codes: ['vin_missing'] };
  const locked = sandbox(); const shown = locked.context.voiceCoach(alert);
  assert.equal(shown.spoken, false); const card = locked.elements.get('voice-coach'); assert.match(card.innerHTML, /Coaching from your team AI/); assert.match(card.innerHTML, /You moved lead 4821 to Quote sent without a VIN/); assert.equal(card.attributes.role, 'status');
  const muted = sandbox({ muted: true }); muted.unlock(); assert.equal(muted.context.voiceCoach(alert).spoken, false); assert.ok(muted.elements.get('voice-coach'));
  const live = sandbox(); live.unlock(); assert.equal(live.context.voiceCoach(alert).spoken, true); assert.match(words(live.spoken.at(-1)), /^You moved lead 4821 to Quote sent without a VIN\./); assert.equal(live.elements.has('voice-coach'), false);
  live.context.voiceRun(live.context.voiceCommand('read my alerts')); assert.match(words(live.spoken.at(-1)), /You moved lead 4821/);
});

test('the oversight poller hands coaching to the voice instead of the chime', async () => {
  const oversight = read('src/oversight-ui.js');
  assert.match(oversight, /item\.kind==='coaching'/); assert.match(oversight, /voiceCoach\(item\)/); assert.match(oversight, /recordPortalAlerts\(fresh\)/);
  const chime = oversight.indexOf('playAlertChime();if(typeof voiceRemember'); assert.ok(chime > oversight.indexOf("fresh=fresh.filter(item=>item.kind!=='coaching')"), 'the chime only plays for non-coaching work');
});

test('chat shows the team AI picker, speaker buttons and the microphone in the composer', () => {
  const nodes = new Map(); const node = selector => { if (!nodes.has(selector)) nodes.set(selector, { innerHTML: '', value: '', dataset: {}, scrollTop: 0, scrollHeight: 10, contains: () => true }); return nodes.get(selector); };
  class Utterance { constructor(text) { this.text = text; } }
  const context = vm.createContext({ S: { user: { id: 'owner', role: 'admin', email: 'owner@example.invalid' }, request: 1, meta: { identityMode: 'individual account', chat: { canRead: true, canSend: true, storageReady: true, modelReady: true, defaultProvider: 'built_in', contextModules: ['leads', 'orders'], providers: [{ id: 'built_in', label: 'Popat built-in AI', configured: true, available: true, reason: 'Ready' }], assistants: [{ id: 'main', label: 'Admin Popat' }, { id: 'sales', label: 'Sales AI' }, { id: 'support', label: 'Support AI' }], defaultAssistant: 'main' } } },
    window: { addEventListener() {}, speechSynthesis: { speak() {}, cancel() {}, getVoices: () => [] }, SpeechSynthesisUtterance: Utterance, SpeechRecognition: class {} },
    document: { addEventListener() {} }, localStorage: { getItem: () => null, setItem() {} },
    Map, Set, Object, Array, JSON, Intl, Date, URLSearchParams, crypto: { randomUUID: () => '11111111-1111-4111-8111-111111111111' },
    $: node, $$: () => [], esc: escape, icon: name => `<i data-icon="${name}"></i>`, companyText: String, pageHeader: t => `<h1>${escape(t)}</h1>`, toast() {}, navigate() {},
    api: async path => path === '/api/chat/threads' ? { threads: [], storageReady: true } : { thread: null, messages: [], canSend: true } });
  vm.runInContext(chatSource + '\n' + source + '\nglobalThis.out={CHAT,renderChatWorkspace,chatMessageHTML};', context);
  return context.out.renderChatWorkspace({ params: '', requestId: 1 }).then(() => {
    const html = node('#page').innerHTML;
    assert.match(html, /<label for="chat-assistant">Your Popat<\/label>/); assert.match(html, /<option value="main" selected>Admin Popat · all teams \+ finance<\/option>/); assert.match(html, /id="chat-assistant-rename" data-popat-rename="main">Rename<\/button>/);
    assert.match(html, /id="voice-mic"/); assert.match(html, /<span id="chat-message-count">0 \/ 4,000<\/span>/);
    const work = context.out.CHAT.view.work; assert.equal(work.assistant, 'main');
    const reply = context.out.chatMessageHTML(work, { id: 'r1:assistant', requestId: 'r1', role: 'assistant', status: 'completed', content: 'Revenue is up.', sources: [] });
    assert.match(reply, /<strong>Admin Popat<\/strong>/); assert.match(reply, /data-voice-action="speak" data-voice-message="r1:assistant"/);
  });
});

test('voice assets are packaged after the record portal and before the theme, with steel styling and reduced motion', () => {
  assert.doesNotMatch(source, /<\/script/i); assert.doesNotMatch(css, /<\/style/i);
  for (const name of ['__VOICE_UI_STYLES__', '__VOICE_UI_CODE__']) assert.equal(template.split(name).length, 2, name);
  assert.ok(template.indexOf('__RECORD_PORTAL_UI_STYLES__') < template.indexOf('__VOICE_UI_STYLES__') && template.indexOf('__VOICE_UI_STYLES__') < template.indexOf('__THEME_UI_STYLES__'));
  assert.ok(template.indexOf('__RECORD_PORTAL_UI_CODE__') < template.indexOf('__VOICE_UI_CODE__') && template.indexOf('__VOICE_UI_CODE__') < template.indexOf('__THEME_UI_CODE__'));
  assert.match(template, /if\(typeof stopVoice==='function'\)stopVoice\(\);/);
  const build = read('scripts/build.mjs'), pack = read('scripts/package-upload.mjs');
  assert.match(build, /\['voice','VOICE'\]/); assert.match(build, /VOICE\|/); assert.match(build, /\|PIPELINE\|OVERSIGHT\)_UI_/);
  for (const name of ["'src/voice-ui.js'", "'src/voice-ui.css'", "'assistant-scope.js'"]) assert.ok(pack.includes(name), name);
  assert.match(css, /prefers-reduced-motion:reduce/); assert.match(css, /var\(--steel-dark/); assert.match(css, /var\(--brushed\)/);
  assert.doesNotMatch(source, /fetch\(|XMLHttpRequest|MediaRecorder|getUserMedia/, 'no audio is recorded or uploaded');
});

test('the voice confirm step takes keyboard focus, Escape cancels it first, and closing the drawer drops it', async () => {
  let drawerClosed = 0;
  const h = sandbox({ drawer: leadDrawer(), extra: { closeDrawer() { drawerClosed++; } } }); h.unlock();
  const confirmButton = { focused: 0, focus() { this.focused++; } };
  const realCreate = h.context.document.createElement;
  h.context.document.createElement = () => Object.assign(realCreate(), { querySelector: selector => selector === '[data-voice-action="confirm"]' ? confirmButton : null, querySelectorAll: () => [confirmButton] });
  h.context.voiceHeard('Move this lead to quote sent');
  const box = h.elements.get('voice-confirm');
  assert.equal(box.attributes['aria-modal'], 'true');
  assert.equal(confirmButton.focused, 1, 'Confirm is focused when the step opens');
  let stopped = false, prevented = false;
  h.docListeners.keydown({ key: 'Escape', preventDefault() { prevented = true; }, stopImmediatePropagation() { stopped = true; } });
  assert.ok(prevented && stopped, 'Escape is consumed so the drawer stays open');
  assert.equal(h.elements.has('voice-confirm'), false); assert.equal(vm.runInContext('VOICE.confirm', h.context), null);
  await new Promise(r => setImmediate(r)); assert.equal(h.pipeline.length, 0, 'Escape changes nothing');
  assert.match(words(h.spoken.at(-1)), /Cancelled\. Nothing was changed/);
  // Without a confirm open, Escape is left to the drawer.
  let untouched = true; h.docListeners.keydown({ key: 'Escape', preventDefault() { untouched = false; }, stopImmediatePropagation() { untouched = false; } }); assert.ok(untouched);
  // Closing the record drawer drops a pending confirm, so it can never apply to a later record.
  h.context.voiceHeard('Move this lead to quote sent'); assert.equal(h.elements.has('voice-confirm'), true);
  h.context.closeDrawer(); assert.equal(drawerClosed, 1, 'the shell close still runs');
  assert.equal(h.elements.has('voice-confirm'), false);
  h.click({ voiceAction: 'confirm' }); await new Promise(r => setImmediate(r)); assert.equal(h.pipeline.length, 0);
});

test('Popat is a man: a male English voice is chosen, a deeper pitch is the fallback, and the voice comes out of Popat', () => {
  const popat = [];
  const h = sandbox({ extra: { motorBuddyVoice: text => popat.push(['voice', text]), motorBuddyWord: () => popat.push(['word']), motorBuddyQuiet: () => popat.push(['quiet']), motorBuddyListening: (on, heard) => popat.push(['listen', on, heard]) } });
  h.unlock();
  h.speechSynthesis.getVoices = () => [{ name: 'Microsoft Zira - English (United States)', lang: 'en-US' }, { name: 'Google UK English Female', lang: 'en-GB' }, { name: 'Microsoft David - English (United States)', lang: 'en-US' }, { name: 'Google UK English Male', lang: 'en-GB' }];
  assert.equal(h.context.voiceSpeak('Order is packed'), true); let said = h.spoken.at(-1);
  assert.equal(said.voice.name, 'Microsoft David - English (United States)', 'a male US voice beats a female one'); assert.equal(said.pitch, 0.9);
  assert.deepEqual(popat.at(-1), ['voice', 'Order is packed'], 'Popat appears and his mouth moves with the words');
  said.onboundary({ name: 'word' }); assert.deepEqual(popat.at(-1), ['word']);
  said.onend(); assert.deepEqual(popat.at(-1), ['quiet'], 'his mouth closes when the voice ends');
  h.context.voiceSpeak('First line'); const first = h.spoken.at(-1); h.context.voiceSpeak('Second line'); const count = popat.length;
  first.onend(); assert.equal(popat.length, count, 'a cancelled earlier line does not close his mouth on the new one');
  h.speechSynthesis.getVoices = () => [{ name: 'Microsoft Zira - English (United States)', lang: 'en-US' }, { name: 'Fixture US', lang: 'en-US' }];
  h.context.voiceSpeak('Hello'); said = h.spoken.at(-1); assert.equal(said.voice.name, 'Fixture US', 'female voices are skipped'); assert.equal(said.pitch, 0.72, 'unknown voices are pitched down to sound male');
  h.speechSynthesis.getVoices = () => [{ name: 'Microsoft Zira - English (United States)', lang: 'en-US' }];
  h.context.voiceSpeak('Hello'); assert.equal(h.spoken.at(-1).pitch, 0.72, 'only a female voice installed: still pitched down');
  h.speechSynthesis.getVoices = () => [{ name: 'Google US English', lang: 'en-US' }, { name: 'English United States', voiceURI: 'en-us-x-sfg-local', lang: 'en-US' }, { name: 'English United States', voiceURI: 'en-us-x-iol-local', lang: 'en-US' }];
  h.context.voiceSpeak('Hello'); said = h.spoken.at(-1); assert.equal(said.voice.voiceURI, 'en-us-x-iol-local', 'Android male voice found by its code; Chrome\'s female default is skipped'); assert.equal(said.pitch, 0.9);
  h.speechSynthesis.getVoices = () => [{ name: 'Samantha', lang: 'en-US' }, { name: 'Reed (English (US))', lang: 'en-US' }];
  h.context.voiceSpeak('Hello'); assert.equal(h.spoken.at(-1).voice.name, 'Reed (English (US))', 'iPhone male voice');
  const before = popat.filter(p => p[0] === 'voice').length; h.context.voiceSpeak('Popat already shows this', { fromPopat: true });
  assert.equal(popat.filter(p => p[0] === 'voice').length, before, 'Popat\'s own lines do not re-open his bubble');
  h.context.voiceListen(); assert.deepEqual(popat.at(-1), ['listen', true, undefined], 'Popat listens when the mic opens');
  const rec = h.recognizers.at(-1); rec.onresult({ results: [[{ transcript: 'open leads' }]] }); assert.deepEqual(popat.find(p => p[0] === 'listen' && p[1] === false), ['listen', false, 'open leads']);
  const locked = sandbox({ extra: { motorBuddySay: text => (popat.push(['say', text]), true) } });
  locked.context.voiceRun(locked.context.voiceCommand('open leads')); assert.deepEqual(popat.at(-1), ['say', 'Opening leads.'], 'with no sound, Popat shows the line in his bubble instead of a toast'); assert.equal(locked.toasts.length, 0);
});

test('Popat waits for the browser voice list so his first line is not spoken in a default woman\'s voice', async () => {
  const h = sandbox({ extra: { motorBuddyVoice() {}, motorBuddyQuiet() {} } });
  h.unlock();
  let voices = [];const listeners = {};
  h.speechSynthesis.getVoices = () => voices;
  h.speechSynthesis.addEventListener = (type, fn) => { listeners[type] = fn; };
  h.speechSynthesis.removeEventListener = type => { delete listeners[type]; };
  const count = h.spoken.length;
  assert.equal(h.context.voiceSpeak('Welcome back'), true);
  assert.equal(h.spoken.length, count, 'nothing is spoken before the voices arrive');
  assert.equal(h.context.voiceSpeaking(), true, 'Popat keeps his mouth open while the voice is on its way');
  voices = [{ name: 'Microsoft Zira - English (United States)', lang: 'en-US' }, { name: 'Microsoft David - English (United States)', lang: 'en-US' }];
  listeners.voiceschanged();
  assert.equal(h.spoken.at(-1).voice.name, 'Microsoft David - English (United States)');
  assert.equal(h.context.voiceSpeak('Second'), true); assert.equal(h.spoken.at(-1).text, 'Second', 'once voices are loaded he speaks at once');
  voices = [];h.context.voiceSpeak('Stopped'); h.context.voiceStop(); const after = h.spoken.length; listeners.voiceschanged?.();
  assert.equal(h.spoken.length, after, 'a stopped line never starts late');
});

test('Popat talks: long replies are spoken sentence by sentence, his mouth closes after the last one, and a busy voice is not cut off mid-cancel', () => {
  const popat = [], timers = [];
  const h = sandbox({ extra: { motorBuddyVoice: () => {}, motorBuddyWord: () => {}, motorBuddyQuiet: () => popat.push('quiet'), setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; } } });
  h.unlock(); h.speechSynthesis.resumed = 0; h.speechSynthesis.resume = function () { this.resumed++; };
  const sentence = 'The rebuilt transmission for this truck is tested and ready to ship today. ';
  const before = h.spoken.length;
  assert.equal(h.context.voiceSpeak(sentence.repeat(6)), true);
  const parts = h.spoken.slice(before);
  assert.ok(parts.length > 1, 'a long reply is split');
  assert.ok(parts.every(u => u.text.length <= 180), 'no piece is long enough for Chrome to cut it off');
  assert.equal(parts.map(u => u.text).join(' '), sentence.repeat(6).trim(), 'nothing is lost or reordered');
  assert.ok(h.speechSynthesis.resumed >= 1, 'paused speech is resumed first');
  parts[0].onend(); assert.equal(popat.length, 0, 'his mouth stays open between sentences');
  parts.at(-1).onend(); assert.deepEqual(popat, ['quiet']);
  // One word with no spaces longer than the limit is still split.
  assert.ok(h.context.voiceChunks('x'.repeat(400)).every(part => part.length <= 180));
  // While the browser is still speaking, the new line waits a moment after cancel() so Chrome does not drop it.
  h.speechSynthesis.speaking = true; const count = h.spoken.length;
  assert.equal(h.context.voiceSpeak('Next line'), true); assert.equal(h.spoken.length, count, 'not spoken in the same instant as cancel');
  const wait = timers.at(-1); assert.ok(wait.ms > 0 && wait.ms < 300); h.speechSynthesis.speaking = false; wait.fn();
  assert.equal(h.spoken.at(-1).text, 'Next line');
});

test('Popat listens: a spoken question is answered out loud, he stops talking to listen, and microphone problems are explained', () => {
  const h = sandbox({ chat: true });
  h.unlock();
  const reply = { role: 'assistant', status: 'completed', content: 'The axle ships tomorrow.' };
  assert.equal(h.context.voiceAnnounceReply(reply), false, 'typed questions stay silent while read aloud is off');
  h.context.voiceHeard('when does the axle ship'); assert.equal(h.input.value, 'when does the axle ship');
  assert.equal(h.context.voiceAnnounceReply(reply), true, 'a question you spoke is answered out loud'); assert.equal(h.spoken.at(-1).text, 'The axle ships tomorrow.');
  assert.equal(h.context.voiceAnnounceReply(reply), false, 'only that one reply');
  h.speechSynthesis.speaking = true; const cancelled = h.speechSynthesis.cancelled || 0;
  h.context.voiceListen(); assert.ok(h.speechSynthesis.cancelled > cancelled, 'he stops talking so he does not hear himself'); h.speechSynthesis.speaking = false;
  const rec = h.recognizers.at(-1);
  for (const [error, pattern] of [['not-allowed', /Allow microphone access/], ['audio-capture', /No microphone/], ['no-speech', /did not hear/], ['network', /internet connection/]]) { rec.onerror({ error }); assert.match(h.toasts.at(-1).m, pattern); }
  const toasts = h.toasts.length; rec.onerror({ error: 'aborted' }); assert.equal(h.toasts.length, toasts, 'a stop you asked for is not an error');
});

test('the CRM lets its own pages use the microphone, and only its own pages', () => {
  const worker = read('src/worker.js');
  assert.match(worker, /'permissions-policy':'camera=\(\),microphone=\(self\),geolocation=\(\)'/);
});

test('Popat answers anything you say out loud on any page, keeping one spoken conversation per tab', async () => {
  const calls = [], session = new Map();
  let fail409 = false;
  const api = async (path, opts = {}) => {
    calls.push({ path, body: opts.body, quiet: opts.quiet });
    if (fail409 && opts.body?.threadId) { fail409 = false; const e = new Error('busy'); e.status = 409; throw e; }
    return { ok: true, status: 'completed', threadId: '11111111-1111-4111-8111-111111111111', requestId: opts.body.requestId, message: { role: 'assistant', status: 'completed', content: 'You have 3 open leads. Start with the oldest.' } };
  };
  const h = sandbox({ extra: { api, crypto: { randomUUID: () => '22222222-2222-4222-8222-222222222222' }, sessionStorage: { getItem: k => session.get(k) ?? null, setItem: (k, v) => session.set(k, v), removeItem: k => session.delete(k) } } });
  h.unlock();
  assert.equal(h.context.voiceHeard('how many leads do I have').id, 'ask');
  await new Promise(r => setImmediate(r));
  assert.equal(calls[0].path, '/api/chat/messages'); assert.equal(calls[0].body.message, 'how many leads do I have');
  assert.equal(calls[0].body.mode, 'chat'); assert.equal(calls[0].quiet, true); assert.equal(calls[0].body.threadId, undefined);
  assert.equal(h.spoken.at(-1).text, 'You have 3 open leads. Start with the oldest.', 'he says the answer out loud');
  assert.equal(h.toasts.length, 0, 'no more "say a command" hint');
  h.context.voiceHeard('and which one is oldest'); await new Promise(r => setImmediate(r));
  assert.equal(calls[1].body.threadId, '11111111-1111-4111-8111-111111111111', 'a follow-up keeps the same conversation');
  fail409 = true; h.context.voiceHeard('thanks'); await new Promise(r => setImmediate(r)); await new Promise(r => setImmediate(r));
  assert.equal(calls[3].body.threadId, undefined, 'a full or busy conversation starts a fresh one');
  assert.equal(h.context.voiceHeard('open leads').id, 'open_leads', 'commands still run as commands');
});

test('spoken page names open pages from the person\'s own menu, and "create a sales agent ID" opens Users for admins only', () => {
  const nav = [['overview', 'Dashboard'], ['portal/billing', 'Billing'], ['logistics/shipments', 'Shipments'], ['comms', 'Gmail & JustCall']].map(([route, label]) => ({ getAttribute: () => route, textContent: label }));
  const h = sandbox({ extra: {} });
  h.context.document.querySelectorAll = () => nav;
  h.unlock();
  assert.equal(h.context.voiceHeard('Open billing').id, 'open_page'); assert.equal(h.navigations.at(-1), 'portal/billing'); assert.equal(words(h.spoken.at(-1)), 'Opening Billing.');
  h.context.voiceHeard('go to the shipments page'); assert.equal(h.navigations.at(-1), 'logistics/shipments');
  h.context.voiceHeard('show me gmail'); assert.equal(h.navigations.at(-1), 'comms', 'aliases only resolve to pages in the menu');
  assert.equal(h.context.voicePageCommand('open the pod bay doors'), null, 'unknown pages go to Popat as a question');
  assert.equal(h.context.voicePageCommand('open finance'), null, 'a page missing from this person\'s menu is not offered');
  const before = h.navigations.length;
  assert.equal(h.context.voiceHeard('I want to create sales agent ID').id, 'create_user');
  assert.equal(h.navigations.length, before, 'a sales agent is not sent to Users'); assert.match(words(h.spoken.at(-1)), /Only an admin can create staff logins/);
  h.context.S.user.role = 'admin';
  h.context.voiceHeard('create a new user'); assert.equal(h.navigations.at(-1), 'records/users'); assert.match(words(h.spoken.at(-1)), /Click Create user manually/);
  for (const phrase of ['make a support agent login', 'how do I create a staff account']) assert.equal(h.context.voicePageCommand(phrase)?.id, 'create_user', phrase);
});
