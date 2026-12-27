import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const code = readFileSync(new URL('../src/theme-ui.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../src/theme-ui.css', import.meta.url), 'utf8');
const html = readFileSync(new URL('../src/ui.html', import.meta.url), 'utf8');

function load() {
  const context = { console, Math, Number, String, Promise };
  vm.createContext(context);
  vm.runInContext(code, context);
  return context;
}

test('theme assets contain no HTML terminators', () => {
  assert.doesNotMatch(code, /<\/script/i);
  assert.doesNotMatch(css, /<\/style/i);
});

test('theme script is inert without a document and never touches data or routes', () => {
  const context = load();
  assert.equal(typeof context.installMotorTheme, 'function');
  assert.doesNotThrow(() => context.installMotorTheme());
  assert.doesNotMatch(code, /\/api\/|localStorage|location\.(hash|href)\s*=(?!=)|navigate\(/);
});

test('gear trains mesh: centre distance, opposite rotation and tooth-ratio speed', () => {
  const { motorGearTrain } = load();
  const markup = motorGearTrain({ module: 10, period: 30, gears: [{ x: 100, y: 100, teeth: 20 }, { from: 0, angle: 0, teeth: 10 }, { from: 1, angle: 90, teeth: 16 }] });
  const groups = [...markup.matchAll(/rotate\(([-\d.]+) ([-\d.]+) ([-\d.]+)\)"><g class="motor-gear( ccw)?" style="--gear-period:([\d.]+)s"/g)]
    .map(m => ({ x: Number(m[2]), y: Number(m[3]), ccw: !!m[4], period: Number(m[5]) }));
  assert.equal(groups.length, 3);
  assert.deepEqual([groups[1].x, groups[1].y], [250, 100]);
  assert.deepEqual([groups[2].x, groups[2].y], [250, 230]);
  assert.deepEqual(groups.map(g => g.ccw), [false, true, false]);
  assert.deepEqual(groups.map(g => g.period), [30, 15, 24]);
});

test('every theme animation stops for paused motion and reduced-motion users', () => {
  assert.match(css, /\[data-motion="paused"\][^{]*\.motor-gear/);
  assert.match(css, /\[data-motion="paused"\][^{]*\.motor-engine \*/);
  assert.match(css, /@media\(prefers-reduced-motion:reduce\)\{[^@]*\.motor-gear[^@]*animation:none!important/);
  assert.match(css, /@supports not/, 'solid fallback where blur is unavailable');
});

test('theme assets embed safely in the portal page', () => {
  assert.doesNotMatch(code, /<\/script/i);
  assert.doesNotMatch(css, /<\/style/i);
  assert.ok(html.includes('__THEME_UI_CODE__') && html.includes('__THEME_UI_STYLES__'), 'theme insertion points exist');
  assert.ok(html.indexOf('__THEME_UI_STYLES__') > html.indexOf('__OVERSIGHT_UI_STYLES__'), 'theme styles load last so they win the cascade');
});


test('each page gets its own car and the chat launcher uses the existing router', () => {
  const context = load();
  const pick = route => context.motorSceneFor(route);
  assert.deepEqual({ ...pick('#/records/orders') }, { ...pick('#/records/orders') }, 'same page, same scene');
  assert.notEqual(pick('#/records/leads').model + pick('#/records/leads').tone, pick('#/records/orders').model + pick('#/records/orders').tone);
  assert.equal(pick('#/admin/records/orders').model, pick('#/records/orders').model, 'public admin paths resolve like internal ones');
  for (const model of ['coupe', 'sedan', 'pickup', 'suv', 'muscle', 'truck']) {
    const svg = context.motorSceneMarkup(model, 'amber', 7);
    assert.match(svg, /^<svg class="motor-scene-art"/);
    assert.doesNotMatch(svg, /<script|on[a-z]+=|href=/i);
  }
  assert.match(code, /data-route="assistant\/chat"/, 'launcher opens chat through the app router');
  assert.match(code, /motorRoute\(location\.hash\)==='assistant\/chat'/, 'launcher hides on the chat page itself');
  assert.match(code, /getElementById\('motion-toggle'\)/, 'the motion switch is docked, not removed');
  for (const src of Object.values(vm.runInContext('MOTOR_MASCOTS', context))) assert.match(src, /^data:image\/webp;base64,/);
});

test('car scenes, login scenes and the launcher stop for paused and reduced motion', () => {
  for (const sel of ['.motor-scene \\*', '.motor-login-scene \\*', '.motor-chat-launcher img']) {
    assert.match(css, new RegExp(`\\[data-motion="paused"\\] ${sel}`));
    assert.match(css, new RegExp(`@media\\(prefers-reduced-motion:reduce\\)\\{[^}]*${sel}`));
  }
});

test('photo backdrops: every page gets a served photo, motion stops, launcher clears save bars', () => {
  const context = load();
  const photos = vm.runInContext('MOTOR_PHOTOS', context);
  const pick = hash => context.motorPhotoFor(hash, false);
  for (const name of photos) {
    assert.match(css, new RegExp(`\\.mp-photo\\[data-photo="${name}"\\]\\{background-image:url\\("/media/backdrops/${name}\\.webp\\?v=1"\\)\\}`));
    assert.equal(context.motorPhotoUrl(name), `/media/backdrops/${name}.webp?v=1`);
  }
  assert.equal(context.motorPhotoUrl('../../api/x'), '/media/backdrops/coupe.webp?v=1', 'unknown names fall back to a known photo');
  assert.equal(pick('#/admin/records/orders'), pick('#/records/orders'), 'public admin paths resolve like internal ones');
  assert.notEqual(pick('#/records/leads'), pick('#/records/orders'));
  assert.notEqual(pick('#/logistics/shipments'), pick('#/records/parts'));
  for (const hash of ['#/overview', '#/unknown/page', '#/inventory/makes']) assert.ok(photos.includes(pick(hash)));
  const stage = context.motorPhotoStageMarkup('banner', 42);
  assert.doesNotMatch(stage, /<script|on[a-z]+=|href=|url\(/i);
  assert.match(css, /\[data-motion="paused"\] \.motor-photo-stage \*\{animation:none!important\}/);
  assert.match(css, /@media\(prefers-reduced-motion:reduce\)\{\.motor-photo-stage \*\{animation:none!important\}/);
  assert.match(css, /body:has\(\.inv-savebar\) \.motor-chat-launcher\{bottom:\d+px\}/);
});

test('walking mechanic: a tip per page, safe markup, session-only memory, motion stops', () => {
  const context = load();
  const line = hash => context.motorBuddyLine(hash);
  assert.equal(line('#/records/orders').figure, 'wrench');
  assert.equal(line('#/admin/records/orders').key, line('#/records/orders').key, 'public admin paths resolve like internal ones');
  assert.equal(line('#/overview').figure, 'stand');
  assert.notEqual(line('#/records/leads').text, line('#/records/orders').text);
  assert.ok(line('#/unknown/page').text.length > 0, 'unknown pages still get a short tip');
  for (const figure of ['stand', 'wrench']) {
    const markup = context.motorBuddyMarkup(figure);
    assert.doesNotMatch(markup, /<script|on[a-z]+=|href=/i);
    assert.match(markup, /data-route="assistant\/chat"/);
    assert.match(markup, /class="mb-close"/);
    assert.match(markup, /src="data:image\/webp;base64,/);
  }
  assert.match(code, /function motorBuddySpeak[\s\S]*?\.textContent=/, 'tips are set as text, never HTML');
  assert.match(code, /sessionStorage/);
  assert.match(css, /\[data-motion="paused"\] \.motor-buddy \*\{animation:none!important\}/);
  assert.match(css, /@media\(prefers-reduced-motion:reduce\)\{[^}]*\.motor-buddy \*\{animation:none!important\}/);
});

test('metal brand pass: chrome lettering, AUAPW LLC plate, chrome-rim pill buttons, silver columns', () => {
  const context = load();
  const banner = context.motorPhotoStageMarkup('banner', 7);
  assert.match(banner, /class="mp-plate"><span class="mp-plate-word">AUAPW LLC<\/span><span class="mp-plate-tag">American Unified Automotive Parts Warehouse<\/span>/);
  assert.match(banner, /aria-hidden="true"/, 'the plate is decorative; page headings carry the titles');
  assert.doesNotMatch(context.motorPhotoStageMarkup('page', 7), /mp-plate/, 'only the banner shows the plate');
  assert.match(css, /background-clip:text;color:transparent;-webkit-text-fill-color:transparent/);
  assert.match(css, /\.btn\{border-radius:999px;border:2px solid transparent;background:var\(--black-gloss\) padding-box,var\(--chrome-rim\) border-box/);
  assert.match(css, /th\{background:var\(--silver-plate\);color:#15181c/);
  assert.match(css, /@media\(max-width:700px\)\{\.mp-plate\{display:none\}\}/);
  assert.match(html, /auth-footer">AUAPW LLC · AMERICAN UNIFIED AUTOMOTIVE PARTS WAREHOUSE/);
  assert.doesNotMatch(html, /404\) 555-0187|90-DAY WARRANTY|2,000\+ Salvage/, 'reference marketing claims are not copied');
});

test('Popat: carries the user\'s AI name safely and reads a row without contact details', () => {
  const context = load();
  for (const figure of ['stand', 'wrench', 'spanner']) assert.match(context.motorBuddyMarkup(figure), /src="data:image\/webp;base64,/, figure);
  assert.match(context.motorBuddyMarkup('stand'), /<strong class="mb-name">AUAPW Popat<\/strong>/);
  context.popatName = () => 'Sales <b>Popat</b>';
  const named = context.motorBuddyMarkup('wrench');
  assert.match(named, /Ask Sales &lt;b&gt;Popat&lt;\/b&gt;/); assert.doesNotMatch(named, /<b>/);
  assert.match(named, /class="mb-rename"/);
  const heads = ['Lead', 'Vehicle', 'Email', 'Phone', 'Status', 'ZIP', 'Note'];
  const table = { querySelectorAll: () => heads.map(textContent => ({ textContent })) };
  const values = ['L-1001  Pat Example', '2016 Honda Accord engine', 'pat@example.invalid', '555 010 4477', 'Quote sent', '90210', 'Call back +1 555 010 4477'];
  const row = { cells: values.map(textContent => ({ textContent })), closest: () => table };
  const summary = context.motorRowSummary(row);
  assert.equal(summary, 'L-1001 Pat Example · Vehicle: 2016 Honda Accord engine · Status: Quote sent');
  for (const secret of ['example.invalid', '555', '90210']) assert.ok(!summary.includes(secret), secret);
  const freeHeads = ['Lead', 'Notes', 'City', 'Status', 'Ref'];
  const freeTable = { querySelectorAll: () => freeHeads.map(textContent => ({ textContent })) };
  const freeRow = { cells: ['L-1002', 'VIN 1HGCM82633A004352', 'Springfield', 'Open', 'ZIP 90210'].map(textContent => ({ textContent })), closest: () => freeTable };
  assert.equal(context.motorRowSummary(freeRow), 'L-1002 · Status: Open', 'free-text notes, city, VINs and ZIPs are never read');
  assert.equal(context.motorRowSummary(null), '');
  assert.match(code, /closest\('\.record-row \.record-cell,tr\.lgc-row'\)/, 'only record and shipment rows are read');
  assert.match(css, /\.motor-buddy\.is-reading\{z-index:120\}/);
});

test('Popat talks from his mouth and listens: voice hooks are safe without a page, mouth and ear styles stop for reduced motion', () => {
  const context = load();
  for (const fn of ['motorBuddyVoice', 'motorBuddyWord', 'motorBuddyQuiet', 'motorBuddyListening', 'motorBuddySay', 'motorBuddyTalkToMe']) assert.equal(typeof context[fn], 'function', fn);
  assert.doesNotThrow(() => { context.motorBuddyVoice('Hello'); context.motorBuddyWord(); context.motorBuddyQuiet(); context.motorBuddyListening(true); context.motorBuddyListening(false, 'hi'); });
  assert.equal(context.motorBuddySay('Hello'), false, 'no page, nothing shown');
  assert.match(context.motorBuddyMarkup('stand'), /class="mb-talk" aria-label="Talk to AUAPW Popat"/);
  assert.match(code, /voiceSpeak\(text,\{fromPopat:true\}\)/, 'Popat\'s own lines do not open a second bubble');
  assert.match(code, /signedIn=document\.querySelector\('\.sidebar \[data-route\]'\)/, 'Popat only appears for signed-in staff');
  assert.match(css, /\.is-talking\.is-word \.mb-head>\.mb-jaw\{/); assert.match(css, /\.is-listening \.mb-figure:after\{/);
  assert.match(css, /@media\(prefers-reduced-motion:reduce\)\{\.motor-buddy \*\{animation:none!important\}/);
  assert.match(css, /\[data-motion="paused"\] \.motor-buddy \*\{animation:none!important\}/);
});

test('Popat welcome: says hi as your assistant and reads the person\'s own work update in plain words', () => {
  const context = load();
  const work = { counts: { leadsOpen: 3, leadsUnreviewed: 1, ordersOpen: 2, handoffs: 1, followups: 2 }, followups: [{ overdue: 1 }, { overdue: 0 }] };
  assert.equal(context.popatWelcomeText(work, { assistant: 'Sales Popat', person: 'Pat Example', hour: 9 }),
    "Hi, I'm Sales Popat, your assistant. Good morning, Pat. Here is your work update: 3 open leads, 1 not reviewed yet; 2 open orders; 1 handoff waiting for you; 2 follow-ups, 1 overdue. Start with the overdue follow-up.");
  assert.equal(context.popatWelcomeText({ counts: { leadsOpen: 1, leadsUnreviewed: 1 } }, { assistant: 'Admin Popat', person: '', hour: 14 }),
    "Hi, I'm Admin Popat, your assistant. Good afternoon. Here is your work update: 1 open lead, 1 not reviewed yet. Start by reviewing your new leads.");
  assert.match(context.popatWelcomeText({ counts: { handoffs: null, followups: null } }, { hour: 20 }), /Good evening\. You're all caught up/);
  assert.match(context.popatWelcomeText(null), /couldn't load your work update/);
  assert.doesNotMatch(context.popatWelcomeText({ counts: {} }, { person: '<img src=x>' }), /[<>]/, 'the name is plain text');
  assert.match(code, /motorBuddyStore\(MOTOR_BUDDY_WELCOME,'1'\);motorBuddyWelcome\(\)/, 'once per sign-in');
  assert.match(code, /if\(motorBuddyWasIn\)\{motorBuddyWasIn=false;motorBuddyWelcomed=false;motorBuddyStore\(MOTOR_BUDDY_WELCOME,''\);motorBuddyStore\(MOTOR_BUDDY_OFF,''\);\}/, 'only a real sign-out resets it (and "Not now"), not a reload');
  assert.match(code, /!motorBuddyWelcomed&&!motorBuddyStore\(MOTOR_BUDDY_WELCOME\)/, 'once even when sessionStorage is blocked');
  assert.match(code, /el\.classList\.remove\('is-in','is-walking','is-talking','is-leaving','is-said','is-welcome','is-listening','is-reading','is-word'\);el\.hidden=true;/, 'hiding drops the full-screen welcome too');
  assert.match(code, /!el\.matches\('\.is-welcome,\.is-listening,\.is-talking'\)\)motorBuddyHide\(el\)/, '"Not now" never cuts off the welcome or a spoken answer');
  assert.match(code, /if\(t\.closest\('\.mb-rename'\)\)\{if\(el\.classList\.contains\('is-welcome'\)\)motorBuddyWelcomeDone\(el\);/, 'rename window is not hidden behind the welcome');
  assert.match(code, /event\.key==='Escape'&&el\.classList\.contains\('is-welcome'\)/, 'Escape closes the welcome');
  assert.match(readFileSync(new URL('../src/theme-ui.css', import.meta.url), 'utf8'), /\.motor-buddy\[hidden\]\{display:none!important\}/);
  assert.match(code, /oversightWorkForPopat\(\)/, 'the update comes from the My work module');
  const oversight = readFileSync(new URL('../src/oversight-ui.js', import.meta.url), 'utf8');
  assert.match(oversight, /async function oversightWorkForPopat\(\)\{if\(!oversightAllowed\(\)\)return null;try\{return await api\('\/api\/oversight\/me',\{quiet:true\}\)/, 'scoped on the server, only for people who can open My work');
  assert.match(code, /class="mb-open-work" data-route="oversight\/me"/, 'the app router opens My work');
  assert.match(css, /\.motor-buddy\.is-welcome\{[^}]*z-index:110[^}]*pointer-events:auto/);
  assert.match(css, /\.is-welcome \.mb-figure\{height:min\(62vh,460px\)\}/);
});

test('Popat talks from his mouth: a face close-up in his bubble, and both mouths sit on his lips', () => {
  const context = load();
  for (const figure of ['stand', 'wrench', 'spanner']) {
    const markup = context.motorBuddyMarkup(figure);
    assert.match(markup, /<span class="mb-face" aria-hidden="true"><img src="data:image\/webp;base64,[^"]+" alt="" draggable="false"><i class="mb-face-mouth"><\/i><span class="mb-jaw mb-face-jaw"><img [^>]+><\/span><\/span><strong class="mb-name">/, figure);
    assert.match(markup, /class="mb-part mb-head"><img[^>]+><i class="mb-mouth"><\/i><span class="mb-jaw"><img [^>]+><\/span><\/span>/, figure, 'the jaw copy sits over the mouth');
    assert.match(css, new RegExp(`\\.is-${figure} \\.mb-head>\\.mb-jaw,\\.is-${figure} \\.mb-face-jaw img\\{clip-path:polygon\\(`), figure);
    // Lips are about 11-12% down each picture (the beard and chin are lower).
    const top = Number(css.match(new RegExp(`\\.is-${figure} \\.mb-mouth\\{[^}]*top:([\\d.]+)%`))[1]);
    assert.ok(top >= 10.5 && top <= 12.5, `${figure} mouth at ${top}%`);
    assert.match(css, new RegExp(`\\.is-${figure} \\.mb-face img\\{left:-[\\d.]+px;top:-[\\d.]+px\\}`));
  }
  // He talks with his jaw: it drops open while he speaks, wider on each spoken word, and is closed at rest.
  assert.match(css, /\.is-talking \.mb-head>\.mb-jaw\{animation:mb-jaw /);
  assert.match(css, /\.is-talking\.is-word \.mb-head>\.mb-jaw\{animation:none;transform:translateY/);
  assert.match(css, /\.is-talking \.mb-face-jaw\{animation:mb-face-jaw /);
  assert.doesNotMatch(css, /\n\.mb-jaw\{[^}]*transform:translate/, 'closed when he is quiet');
});

test('Popat explains a heading you click, from the page\'s own words, without contact details', () => {
  const context = load();
  const tbody = { querySelectorAll: () => [1, 2, 3] };
  const th = (text) => ({ tagName: 'TH', textContent: text, closest: sel => sel === 'table' ? { querySelectorAll: () => [1, 2, 3] } : null });
  assert.equal(context.motorHeadingLine(th('Stage')), 'Stage: this column shows where each item is in the process. Move it forward as the work gets done. There are 3 rows here.');
  assert.match(context.motorHeadingLine(th('Warehouse bay')), /^Warehouse bay: this column shows the warehouse bay for each row\./);
  const para = { textContent: 'Call pat@example.invalid or +1 555 010 4477 about today’s leads.' };
  const h1 = { tagName: 'H1', textContent: 'Leads', contains: () => false, closest: () => ({ querySelectorAll: () => [para] }) };
  const line = context.motorHeadingLine(h1);
  assert.match(line, /^Leads\. Call/); for (const secret of ['example.invalid', '555 010']) assert.ok(!line.includes(secret), secret);
  assert.equal(context.motorHeadingLine({ tagName: 'H2', textContent: '   ' }), '');
  assert.match(code, /closest\('#motor-buddy,\.modal,input,select,textarea,label,a\[href\],\.sidebar,\.topbar'\)/, 'form fields, links and menus keep their own job');
  assert.match(css, /\.motor-buddy\.is-in\.is-at\{transform:translateX\(var\(--mb-x,0px\)\)/, 'he walks over to where you clicked');
  void tbody;
});
