/* Leads board (build phase 2). The server decides who can see and move each
   lead; this view only shows the board and sends the chosen move. */
const LEAD_BOARD = { owner: null, data: null, scope: 'all', moving: null, pendingLost: null };
function leadBoardRoute(scope) { return 'board/leads' + (scope === 'mine' ? '?scope=mine' : ''); }
async function renderLeadBoard(request) {
  if (!getModule('leads')) { $('#page').innerHTML = pageHeader('Leads board', 'Leads are not available to your account.') + empty('Leads board not available', 'Choose a workspace from the navigation.'); return; }
  const query = new URLSearchParams(splitRoute(S.route).query); LEAD_BOARD.scope = query.get('scope') === 'mine' ? 'mine' : 'all';
  const owner = sessionIdentity(); LEAD_BOARD.owner = owner;
  const data = await api('/api/leads/board' + (LEAD_BOARD.scope === 'mine' ? '?scope=mine' : ''));
  if (request !== S.request || owner !== sessionIdentity()) return;
  LEAD_BOARD.data = data; paintLeadBoard();
}
function leadCardMarkup(card, stages, canMove) {
  const lines = [card.part, card.vehicle, card.owner ? 'Owner: ' + card.owner : 'Not assigned yet'].filter(Boolean).map(line => '<p>' + esc(line) + '</p>').join('');
  const lost = card.stage === 'lost' && card.lostReason ? '<p>Lost: ' + esc(card.lostReason) + '</p>' : '';
  const busy = LEAD_BOARD.moving === card.id;
  const waiting = card.pendingApproval ? '<p><strong>Waiting for a manager</strong> to approve ' + esc(stages.find(s => s.key === card.pendingApproval.toStage)?.label || 'the move') + '</p>' : '';
  const move = canMove && card.stage !== 'won' && (!card.pendingApproval || ['manager', 'admin'].includes(S.user?.role))
    ? '<label class="sr-only" for="lead-stage-' + esc(card.id) + '">Move ' + esc(card.name || 'lead') + '</label><select id="lead-stage-' + esc(card.id) + '" data-lead-stage="' + esc(card.id) + '"' + (busy ? ' disabled' : '') + '>'
      + stages.map(stage => '<option value="' + esc(stage.key) + '"' + (stage.key === card.stage ? ' selected' : '') + '>' + (stage.key === card.stage ? 'In ' : stage.key === 'negotiating' && !['manager', 'admin'].includes(S.user?.role) ? 'Ask a manager: ' : 'Move to ') + esc(stage.label) + '</option>').join('') + '</select>'
    : (card.stage === 'won' ? '<p>Handed to Buying and Support</p>' : '');
  return '<article class="lead-card"><button type="button" class="record-cell" data-open-module="leads" data-open-id="' + esc(card.id) + '">' + esc(card.name || card.id) + '</button>' + lines + lost + waiting + move + '</article>';
}
function paintLeadBoard() {
  const d = LEAD_BOARD.data; if (!d) return;
  const toggle = '<div class="lead-board-toolbar"><button type="button" class="workspace-tab' + (LEAD_BOARD.scope === 'all' ? ' active' : '') + '" data-route="' + leadBoardRoute('all') + '">All my visible leads</button>'
    + '<button type="button" class="workspace-tab' + (LEAD_BOARD.scope === 'mine' ? ' active' : '') + '" data-route="' + leadBoardRoute('mine') + '">Assigned to me</button>'
    + '<button type="button" class="workspace-tab" data-route="records/leads">Table view</button></div>';
  const notes = [];
  if (!d.stagesReady) notes.push('Lead stages are not set up yet, so every lead shows its starting stage and can’t be moved. An administrator needs to apply the leads board update.');
  if (d.truncated) notes.push('Showing the newest ' + d.limit + ' of ' + d.total + ' leads. Use the table view to see the rest.');
  if (d.limitedToAssigned) notes.push('You see the leads assigned to you.');
  const alert = notes.length ? '<div class="alert warning"><p>' + notes.map(esc).join('<br>') + '</p></div>' : '';
  const columns = d.columns.map(column => '<section class="lead-column" aria-label="' + esc(column.label) + ', ' + column.count + ' leads"><div class="lead-column-head"><h2>' + esc(column.label) + '</h2><span class="lead-column-count">' + column.count + '</span></div>'
    + (column.cards.length ? column.cards.map(card => leadCardMarkup(card, d.stages, d.canMove)).join('') : '<p class="lead-board-empty">No leads here</p>') + '</section>').join('');
  $('#page').innerHTML = pageHeader('Leads board', 'Every lead you can see, by sales stage. Move a lead with the menu on its card; Won hands it to Buying and Support, and Lost asks for a reason.', '', 'SALES')
    + toggle + alert + '<div class="lead-board">' + columns + '</div>';
}
function leadBoardCard(id) { for (const column of LEAD_BOARD.data?.columns || []) { const card = column.cards.find(item => item.id === id); if (card) return card; } return null; }
async function handleLeadStageChange(select) {
  const id = select.dataset.leadStage, card = leadBoardCard(id); if (!card || LEAD_BOARD.moving) return;
  const stage = select.value; if (stage === card.stage) return;
  if (stage === 'lost') {
    LEAD_BOARD.pendingLost = id; select.value = card.stage;
    showModal('Why was this lead lost?', '<label for="lead-lost-reason">Reason</label><textarea id="lead-lost-reason" rows="3" maxlength="500" placeholder="For example: price too high, part not available"></textarea>',
      '<button type="button" class="btn" data-lead-lost="cancel">Cancel</button><button type="button" class="btn primary" data-lead-lost="save">Mark lost</button>');
    return;
  }
  if (stage === 'won' && !confirm('Mark this lead as Won? It goes to Buying and Support and can’t be moved back.')) { select.value = card.stage; return; }
  await sendLeadStage(card, stage, '');
}
async function handleLeadLostAction(action) {
  const id = LEAD_BOARD.pendingLost; if (action === 'cancel' || !id) { LEAD_BOARD.pendingLost = null; closeModal(); return; }
  const reason = ($('#lead-lost-reason')?.value || '').trim();
  if (reason.length < 3) { toast('Enter why the lead was lost.', true); return; }
  const card = leadBoardCard(id); LEAD_BOARD.pendingLost = null; closeModal(); if (card) await sendLeadStage(card, 'lost', reason);
}
async function sendLeadStage(card, stage, lostReason) {
  const owner = sessionIdentity(), request = S.request; LEAD_BOARD.moving = card.id; paintLeadBoard();
  try {
    const result = await api('/api/leads/stage', { method: 'POST', body: { requestId: crypto.randomUUID(), recordId: card.id, stage, lostReason, expectedRevision: card.revision } });
    if (owner !== sessionIdentity()) return;
    toast(result.pendingApproval ? 'Sent to a manager for approval.' : stage === 'won' ? 'Marked Won and handed to Buying and Support.' : 'Moved to ' + (LEAD_BOARD.data.stages.find(s => s.key === stage)?.label || stage) + '.');
  } catch (error) { if (owner === sessionIdentity()) toast(error.message || 'The lead was not moved.', true); }
  finally {
    LEAD_BOARD.moving = null;
    if (owner === sessionIdentity() && request === S.request) { try { await renderLeadBoard(request); } catch { paintLeadBoard(); } }
  }
}

/* Team workspaces (build phase 3): Billing, Buying & Shipping and Support. */
const TEAM_QUEUE = { owner: null, data: null, team: null, busy: null, pendingShip: null };
function formatCents(cents, currency) { return Number.isFinite(cents) ? new Intl.NumberFormat('en-US', { style: 'currency', currency: currency || 'USD' }).format(cents / 100) : '—'; }
async function renderTeamQueue(team, request) {
  const allowed = (S.meta.teamWorkspaces || []).some(item => item.key === team);
  if (!allowed) { $('#page').innerHTML = pageHeader('Team workspace not available', 'Your account is not on this team.') + empty('Team workspace not available', 'Choose a workspace from the navigation.'); return; }
  const owner = sessionIdentity(); TEAM_QUEUE.owner = owner; TEAM_QUEUE.team = team;
  const data = await api('/api/teams/' + encodeURIComponent(team) + '/queue');
  if (request !== S.request || owner !== sessionIdentity()) return;
  TEAM_QUEUE.data = data; paintTeamQueue();
}
function teamQueueRow(row, stages) {
  const busy = TEAM_QUEUE.busy === row.id;
  const move = row.canMove ? '<select data-flow-stage="' + esc(row.id) + '" aria-label="Stage for ' + esc(row.reference) + '"' + (busy ? ' disabled' : '') + '>'
    + stages.map(stage => '<option value="' + esc(stage.key) + '"' + (stage.key === row.stage ? ' selected' : '') + '>' + (stage.key === row.stage ? '' : (stage.handoff ? 'Mark ' : 'Move to ')) + esc(stage.label) + '</option>').join('') + '</select>' : '';
  const take = row.canTake ? '<button type="button" class="btn small" data-flow-take="' + esc(row.id) + '"' + (busy ? ' disabled' : '') + '>Take</button>' : '';
  const dispute = TEAM_QUEUE.team === 'support' && row.canMove ? '<select data-flow-dispute="' + esc(row.id) + '" aria-label="Dispute for ' + esc(row.reference) + '">'
    + [['none', 'No dispute'], ['dispute', 'Dispute'], ['chargeback', 'Chargeback']].map(([v, l]) => '<option value="' + v + '"' + (row.dispute === v ? ' selected' : '') + '>' + l + '</option>').join('') + '</select>' : '';
  const source = row.sourceModule === 'leads' ? '' : '<button type="button" class="record-cell" data-open-module="orders" data-open-id="' + esc(row.sourceId) + '">' + esc(row.reference) + '</button>';
  return '<tr><th scope="row">' + (source || esc(row.reference)) + (row.detail ? '<div class="label-help">' + esc(row.detail) + '</div>' : '') + '</th><td>' + esc(row.customer || '—') + '</td><td>' + esc(row.stageLabel)
    + (row.trackingNumber ? '<div class="label-help">' + esc(row.trackingCarrier + ' ' + row.trackingNumber) + '</div>' : '') + '</td><td>' + esc(formatCents(row.totalCents, row.currency)) + '</td><td>' + esc(row.assignedName || 'Not taken') + '</td><td>' + esc(datetime(row.createdAt)) + '</td><td>' + take + move + dispute + '</td></tr>';
}
function paintTeamQueue() {
  const d = TEAM_QUEUE.data; if (!d) return;
  const tiles = '<div class="team-tiles">' + d.tiles.map(tile => '<article><span>' + esc(tile.label) + '</span><strong>' + tile.count + '</strong></article>').join('') + '</div>';
  const notes = [];
  if (d.ready === false) notes.push('Team workspaces are not set up yet. An administrator needs to apply the team workspaces update.');
  if (d.limitedToAssigned) notes.push('You see the orders assigned to you and the ones nobody has taken yet.');
  const alert = notes.length ? '<div class="alert warning"><p>' + notes.map(esc).join('<br>') + '</p></div>' : '';
  const table = d.rows.length ? '<div class="table-wrap team-queue"><table><thead><tr><th scope="col">Order</th><th scope="col">Customer</th><th scope="col">Stage</th><th scope="col">Total</th><th scope="col">Taken by</th><th scope="col">Created</th><th scope="col">Actions</th></tr></thead><tbody>'
    + d.rows.map(row => teamQueueRow(row, d.stages)).join('') + '</tbody></table></div>' : empty('Nothing in this queue', 'Orders show up here when the team before you hands them on.');
  const help = { billing: 'Won leads and orders waiting for an invoice or payment. Marking one Paid hands it to Buying & Shipping.', buying_shipping: 'Paid orders to source and ship. Marking one Shipped asks for tracking and hands it to Support.', support: 'Shipped orders to follow up. Record a dispute or chargeback here, and close the order when it is done.' }[d.team] || '';
  $('#page').innerHTML = pageHeader(d.label, help, '', 'TEAM WORKSPACE') + tiles + alert + table;
}
function teamQueueRowById(id) { return TEAM_QUEUE.data?.rows.find(row => row.id === id) || null; }
async function sendFlow(row, path, body, message) {
  const owner = sessionIdentity(), request = S.request; TEAM_QUEUE.busy = row.id; paintTeamQueue();
  try { await api('/api/flow/' + encodeURIComponent(row.id) + '/' + path, { method: 'POST', body: { requestId: crypto.randomUUID(), expectedRevision: row.revision, ...body } }); if (owner === sessionIdentity()) toast(message); }
  catch (error) { if (owner === sessionIdentity()) toast(error.message || 'The order was not changed.', true); }
  finally { TEAM_QUEUE.busy = null; if (owner === sessionIdentity() && request === S.request) { try { await renderTeamQueue(TEAM_QUEUE.team, request); } catch { paintTeamQueue(); } } }
}
async function handleFlowStageChange(select) {
  const row = teamQueueRowById(select.dataset.flowStage); if (!row || TEAM_QUEUE.busy) return;
  const stage = select.value, target = TEAM_QUEUE.data.stages.find(item => item.key === stage); if (!target || stage === row.stage) return;
  if (TEAM_QUEUE.team === 'buying_shipping' && stage === 'shipped') {
    select.value = row.stage; TEAM_QUEUE.pendingShip = row.id;
    showModal('Add tracking', '<label for="flow-carrier">Carrier</label><input id="flow-carrier" maxlength="60" placeholder="For example: UPS"><label for="flow-tracking">Tracking number</label><input id="flow-tracking" maxlength="80">',
      '<button type="button" class="btn" data-flow-ship="cancel">Cancel</button><button type="button" class="btn primary" data-flow-ship="save">Mark shipped</button>');
    return;
  }
  if (target.handoff && !confirm('Mark this order ' + target.label + '? It moves to the next team.')) { select.value = row.stage; return; }
  await sendFlow(row, 'stage', { stage }, target.handoff ? 'Handed to the next team.' : 'Moved to ' + target.label + '.');
}
async function handleFlowShipAction(action) {
  const id = TEAM_QUEUE.pendingShip; if (action === 'cancel' || !id) { TEAM_QUEUE.pendingShip = null; closeModal(); return; }
  const trackingCarrier = ($('#flow-carrier')?.value || '').trim(), trackingNumber = ($('#flow-tracking')?.value || '').trim();
  if (!trackingCarrier || !trackingNumber) { toast('Add the carrier and tracking number.', true); return; }
  const row = teamQueueRowById(id); TEAM_QUEUE.pendingShip = null; closeModal(); if (row) await sendFlow(row, 'stage', { stage: 'shipped', trackingCarrier, trackingNumber }, 'Marked shipped and handed to Support.');
}
async function handleFlowDisputeChange(select) { const row = teamQueueRowById(select.dataset.flowDispute); if (!row || TEAM_QUEUE.busy) return; await sendFlow(row, 'stage', { stage: row.stage, dispute: select.value }, 'Dispute status saved.'); }
async function handleFlowTake(id) { const row = teamQueueRowById(id); if (!row || TEAM_QUEUE.busy) return; await sendFlow(row, 'assign', { assignedTo: S.user.id }, 'You took this order.'); }

/* Agent results pages (build phase 4). */
const AGENT_RESULTS = { owner: null };
async function renderAgentPage(key, request) {
  const owner = sessionIdentity(); AGENT_RESULTS.owner = owner;
  if (key === 'list') {
    const data = await api('/api/agents'); if (request !== S.request || owner !== sessionIdentity()) return;
    const rows = data.rows.map(agent => '<tr><th scope="row"><button type="button" class="record-cell" data-route="agents/' + esc(encodeURIComponent(agent.id)) + '">' + esc(agent.name) + '</button></th><td>' + esc(agent.teamLabel || 'No team yet') + '</td><td>' + esc(human(agent.role)) + '</td><td>' + (agent.isActive ? 'Active' : 'Inactive') + '</td></tr>').join('');
    $('#page').innerHTML = pageHeader('Agent results', 'Open an agent to see their closed orders, profit, pending and in-progress work.', '', 'MANAGERS')
      + (rows ? '<div class="table-wrap"><table><thead><tr><th scope="col">Agent</th><th scope="col">Team</th><th scope="col">Sign-in role</th><th scope="col">Status</th></tr></thead><tbody>' + rows + '</tbody></table></div>' : empty('No agents yet', 'Sales and Staff accounts show up here.'));
    return;
  }
  let id; try { id = decodeURIComponent(key); } catch { id = ''; }
  const data = await api('/api/agents/' + encodeURIComponent(id) + '/results'); if (request !== S.request || owner !== sessionIdentity()) return;
  const money = cents => Number.isFinite(cents) ? new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(cents / 100) : '—';
  const tiles = [['Closed this month', data.closed.thisMonth.total], ['Closed last month', data.closed.lastMonth.total], ['Profit this month', money(data.profit?.thisMonth?.profitCents)], ['Profit last month', money(data.profit?.lastMonth?.profitCents)], ['Pending', data.pending], ['In progress', data.inProgress]];
  const title = data.viewer === 'self' ? 'My results' : data.agent.name;
  $('#page').innerHTML = pageHeader(title, (data.agent.teamLabel ? data.agent.teamLabel + ' team. ' : '') + 'Closed counts leads you marked Won and orders you handed to the next team.', data.viewer === 'self' ? '' : '<button type="button" class="btn" data-route="agents/list">All agents</button>', 'RESULTS')
    + '<div class="team-tiles">' + tiles.map(([label, value]) => '<article><span>' + esc(label) + '</span><strong>' + esc(String(value)) + '</strong></article>').join('') + '</div>'
    + '<p class="label-help">' + esc(data.profitNote) + '</p>';
}

/* Operations overview and manager approvals (build phase 5). */
const OPERATIONS = { owner: null, busy: null };
async function renderOperations(request) {
  if (!['manager', 'admin'].includes(S.user?.role)) { $('#page').innerHTML = pageHeader('Operations', 'Only managers and the administrator can open this page.') + empty('Operations not available', 'Choose a workspace from the navigation.'); return; }
  const owner = sessionIdentity(); OPERATIONS.owner = owner;
  const [d, limits] = await Promise.all([api('/api/operations'), api('/api/assignment-limits').catch(() => null)]); if (request !== S.request || owner !== sessionIdentity()) return;
  OPERATIONS.limits = limits;
  const tiles = [['Lead moves waiting for you', d.alerts.approvalsWaiting], ['Orders nobody has taken', d.alerts.ordersNotTaken], ['Open disputes and chargebacks', d.alerts.openDisputes]];
  const approvals = d.approvals.length ? '<div class="table-wrap"><table><thead><tr><th scope="col">Lead</th><th scope="col">Move</th><th scope="col">Asked by</th><th scope="col">Decision</th></tr></thead><tbody>'
    + d.approvals.map(row => '<tr><th scope="row"><button type="button" class="record-cell" data-open-module="leads" data-open-id="' + esc(row.recordId) + '">' + esc(row.lead) + '</button>' + (row.part ? '<div class="label-help">' + esc(row.part) + '</div>' : '') + '</th><td>' + esc(row.from + ' to ' + row.to) + '</td><td>' + esc(row.requestedBy) + '<div class="label-help">' + esc(datetime(row.requestedAt)) + '</div></td><td>'
      + '<button type="button" class="btn small primary" data-approval="' + esc(row.id) + '" data-decision="approve"' + (OPERATIONS.busy ? ' disabled' : '') + '>Approve</button> <button type="button" class="btn small" data-approval="' + esc(row.id) + '" data-decision="decline"' + (OPERATIONS.busy ? ' disabled' : '') + '>Decline</button></td></tr>').join('') + '</tbody></table></div>'
    : '<p class="label-help">No lead moves are waiting for approval.</p>';
  const queues = d.queues ? '<div class="team-tiles">' + d.queues.map(team => '<article><span>' + esc(team.label) + '</span><strong>' + team.stages.reduce((n, s) => n + s.count, 0) + '</strong><span>' + team.stages.map(s => esc(s.label) + ': ' + s.count).join(' · ') + '</span></article>').join('') + '</div>' : '<p class="label-help">Team queues are not set up yet.</p>';
  const leads = d.leadsByStage ? '<div class="team-tiles">' + d.leadsByStage.map(stage => '<article><span>' + esc(stage.label) + '</span><strong>' + stage.count + '</strong></article>').join('') + '</div>' : '';
  $('#page').innerHTML = pageHeader('Operations', 'What needs action now across leads and the team queues.', '', 'MANAGERS')
    + '<div class="team-tiles">' + tiles.map(([label, value]) => '<article><span>' + esc(label) + '</span><strong>' + value + '</strong></article>').join('') + '</div>'
    + '<h2>Waiting for your approval</h2>' + approvals + '<h2>Team queues</h2>' + queues + (leads ? '<h2>Leads by stage</h2>' + leads : '')
    + operationsLimitsMarkup(limits) + '<p class="label-help">' + d.notes.map(esc).join(' ') + '</p>';
}
function operationsLimitsMarkup(limits) {
  if (!limits) return '<h2>Work limits</h2><p class="label-help">Work limits could not be loaded.</p>';
  if (!limits.ready) return '<h2>Work limits</h2><p class="label-help">Work limits are not set up yet. An administrator needs to apply the team access update.</p>';
  const rows = limits.rows.map(row => '<tr><th scope="row">' + esc(row.name) + '</th><td>' + (row.openWork ?? '—') + '</td><td><label class="sr-only" for="limit-' + esc(row.id) + '">Limit for ' + esc(row.name) + '</label><input type="number" min="1" max="500" id="limit-' + esc(row.id) + '" data-limit-input="' + esc(row.id) + '" value="' + (row.maxOpen ?? '') + '" placeholder="No limit"></td><td><button type="button" class="btn small" data-limit-save="' + esc(row.id) + '">Save</button></td></tr>').join('');
  return '<h2>Work limits</h2><p class="label-help">The most open leads and orders automatic assignment gives each agent. Leave it empty for no limit.</p>'
    + (rows ? '<div class="table-wrap"><table><thead><tr><th scope="col">Agent</th><th scope="col">Open now</th><th scope="col">Limit</th><th scope="col"><span class="sr-only">Save</span></th></tr></thead><tbody>' + rows + '</tbody></table></div>' : '<p class="label-help">No agents yet.</p>');
}
async function handleLimitSave(userId) {
  const row = OPERATIONS.limits?.rows.find(item => item.id === userId); if (!row || OPERATIONS.busy) return;
  const field = [...document.querySelectorAll('[data-limit-input]')].find(el => el.dataset.limitInput === userId);
  const text = (field?.value || '').trim(), maxOpen = text === '' ? null : Number(text);
  if (maxOpen !== null && (!Number.isInteger(maxOpen) || maxOpen < 1 || maxOpen > 500)) { toast('Enter a limit from 1 to 500, or leave it empty for no limit.', true); return; }
  const owner = sessionIdentity(), request = S.request; OPERATIONS.busy = userId;
  try { await api('/api/assignment-limits', { method: 'POST', body: { requestId: crypto.randomUUID(), userId, maxOpen, expectedRevision: row.revision } }); if (owner === sessionIdentity()) toast(maxOpen === null ? 'Limit removed for ' + row.name + '.' : 'Limit saved: ' + maxOpen + ' open items for ' + row.name + '.'); }
  catch (error) { if (owner === sessionIdentity()) toast(error.message || 'The limit was not saved.', true); }
  finally { OPERATIONS.busy = null; if (owner === sessionIdentity() && request === S.request) { try { await renderOperations(request); } catch { } } }
}
async function handleApprovalDecision(id, decision) {
  if (OPERATIONS.busy) return; const owner = sessionIdentity(), request = S.request; OPERATIONS.busy = id;
  try { await api('/api/leads/approvals/' + encodeURIComponent(id), { method: 'POST', body: { requestId: crypto.randomUUID(), decision } }); if (owner === sessionIdentity()) toast(decision === 'approve' ? 'Approved. The lead moved to Negotiating.' : 'Declined. The lead stays where it was.'); }
  catch (error) { if (owner === sessionIdentity()) toast(error.message || 'The decision was not saved.', true); }
  finally { OPERATIONS.busy = null; if (owner === sessionIdentity() && request === S.request) { try { await renderOperations(request); } catch { } } }
}

/* Team chat and end-of-day reports (build phase 6). */
const TEAM_CHAT = { owner: null, data: null, busy: false, timer: null, preview: null };
function teamChatTime(value) { try { return new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Kolkata', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(new Date(value)); } catch { return ''; } }
function teamChatHour(hour) { return new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', hour: 'numeric' }).format(new Date(Date.UTC(2000, 0, 1, hour))); }
function teamChatReport(message) {
  const r = message.report;
  if (!r) return '<p class="team-chat-body">' + esc(message.body) + '</p>';
  const tiles = [['Leads moved', r.leadMoves], ['Quotes sent', r.quotes], ['Won', r.won], ['Lost', r.lost], ['Orders moved', r.orderMoves], ['Handed on', r.handedOn], ['Follow-ups set', r.followUps], ['Notes', r.notes], ['Records opened', r.opened], ['Pending now', r.pending], ['In progress now', r.inProgress]];
  return '<div class="team-chat-report"><p class="label-help">' + esc(teamChatTime(r.from) + ' to ' + teamChatTime(r.to)) + ' India time</p><div class="team-tiles">' + tiles.map(([label, value]) => '<article><span>' + esc(label) + '</span><strong>' + esc(String(value ?? 0)) + '</strong></article>').join('') + '</div><p class="label-help">Calls are not counted yet, because JustCall is not connected.</p></div>';
}
function teamChatMessage(message) {
  const kind = message.kind === 'day_report' ? 'Day report' : message.kind === 'notice' ? 'Portal notice' : '';
  return '<article class="team-chat-message team-chat-' + esc(message.kind) + '"><header><strong>' + esc(message.author.name) + '</strong>' + (kind ? ' <span class="badge">' + kind + '</span>' : '') + ' <time class="label-help">' + esc(teamChatTime(message.createdAt)) + '</time></header>' + (message.kind === 'day_report' ? teamChatReport(message) : '<p class="team-chat-body">' + esc(message.body) + '</p>') + '</article>';
}
function teamChatSettingsMarkup(d) {
  if (!d.canManage) return '';
  const s = d.settings;
  return '<details class="team-chat-settings"><summary>Day report settings</summary><form id="team-chat-settings-form" class="row wrap"><label>Post reports at<select id="team-chat-hour">' + Array.from({ length: 24 }, (_, hour) => '<option value="' + hour + '"' + (hour === s.hour ? ' selected' : '') + '>' + esc(teamChatHour(hour)) + '</option>').join('') + '</select></label><label class="row"><input type="checkbox" id="team-chat-enabled"' + (s.enabled ? ' checked' : '') + '> Post day reports automatically</label><button type="submit" class="btn small">Save</button></form><p class="label-help">Times are India time. Each report covers the 24 hours before the report time.</p></details>';
}
async function renderTeamChat(request) {
  const owner = sessionIdentity(); TEAM_CHAT.owner = owner; TEAM_CHAT.preview = null;
  const d = await api('/api/team-chat'); if (request !== S.request || owner !== sessionIdentity()) return;
  TEAM_CHAT.data = d;
  const intro = d.settings.enabled ? 'Everyone on the team reads this chat. Each agent’s day report posts here at ' + teamChatHour(d.settings.hour) + ' India time.' : 'Everyone on the team reads this chat. Automatic day reports are turned off.';
  const own = d.canReport ? '<button type="button" class="btn" id="team-chat-report-now">Post my day report now</button>' : '';
  const feed = !d.ready ? empty('Team chat is not set up yet', 'An administrator needs to apply the team chat update.', 'info')
    : d.rows.length ? '<div class="team-chat-feed" id="team-chat-feed">' + d.rows.map(teamChatMessage).join('') + '</div>' : empty('No messages yet', 'Write the first message to the team.', 'users');
  const composer = d.ready ? '<form id="team-chat-form" class="team-chat-composer"><label class="sr-only" for="team-chat-input">Message to the team</label><textarea id="team-chat-input" maxlength="2000" rows="2" placeholder="Write to the whole team…" required></textarea><button type="submit" class="btn primary">Send</button></form>' : '';
  $('#page').innerHTML = pageHeader('Team chat', intro, own, 'TEAM') + teamChatSettingsMarkup(d) + feed + composer + '<div id="team-chat-preview"></div>';
  const feedEl = $('#team-chat-feed'); if (feedEl) feedEl.scrollTop = feedEl.scrollHeight;
  const form = $('#team-chat-form'); if (form) form.onsubmit = event => { event.preventDefault(); handleTeamChatSend(); };
  const report = $('#team-chat-report-now'); if (report) report.onclick = () => handleTeamChatReport();
  const settings = $('#team-chat-settings-form'); if (settings) settings.onsubmit = event => { event.preventDefault(); handleTeamChatSettings(); };
  clearTimeout(TEAM_CHAT.timer);
  TEAM_CHAT.timer = setTimeout(() => { if (S.route === 'team-chat' && owner === sessionIdentity() && !TEAM_CHAT.busy && !TEAM_CHAT.preview && !($('#team-chat-input')?.value)) renderRoute({ silent: true }); }, 30000);
  TEAM_CHAT.timer?.unref?.();
}
async function handleTeamChatSend() {
  const input = $('#team-chat-input'), text = (input?.value || '').trim(); if (!text || TEAM_CHAT.busy) return;
  const owner = sessionIdentity(), request = S.request; TEAM_CHAT.busy = true;
  try { await api('/api/team-chat', { method: 'POST', body: { requestId: crypto.randomUUID(), body: text } }); if (owner === sessionIdentity() && input) input.value = ''; }
  catch (error) { if (owner === sessionIdentity()) toast(error.message || 'The message was not sent.', true); TEAM_CHAT.busy = false; return; }
  TEAM_CHAT.busy = false; if (owner === sessionIdentity() && request === S.request) { try { await renderTeamChat(request); } catch { } }
}
async function handleTeamChatReport() {
  if (TEAM_CHAT.busy) return; const owner = sessionIdentity(), request = S.request;
  if (!TEAM_CHAT.preview) {
    TEAM_CHAT.busy = true;
    try { const preview = await api('/api/day-reports/me'); if (owner !== sessionIdentity()) return; if (preview.alreadyPosted) { toast('Your day report for this day is already in the team chat.'); return; } TEAM_CHAT.preview = preview; }
    catch (error) { if (owner === sessionIdentity()) toast(error.message || 'Your report could not be prepared.', true); return; }
    finally { TEAM_CHAT.busy = false; }
    const box = $('#team-chat-preview'); if (box) box.innerHTML = '<section class="card"><div class="card-body"><h2>Your day report so far</h2>' + teamChatReport({ report: TEAM_CHAT.preview.report, body: TEAM_CHAT.preview.body }) + '<p class="label-help">' + (TEAM_CHAT.preview.postsAutomatically ? 'If you post it now, the automatic report at ' + esc(teamChatHour(TEAM_CHAT.preview.reportHour)) + ' India time skips you for this day.' : 'Automatic reports are off, so this is the only report for this day.') + '</p><div class="row"><button type="button" class="btn primary" id="team-chat-report-confirm">Post to the team chat</button><button type="button" class="btn" id="team-chat-report-cancel">Cancel</button></div></div></section>';
    const confirm = $('#team-chat-report-confirm'); if (confirm) confirm.onclick = () => handleTeamChatReport();
    const cancel = $('#team-chat-report-cancel'); if (cancel) cancel.onclick = () => { TEAM_CHAT.preview = null; const el = $('#team-chat-preview'); if (el) el.innerHTML = ''; };
    return;
  }
  TEAM_CHAT.busy = true;
  try { const saved = await api('/api/day-reports/me', { method: 'POST', body: { requestId: crypto.randomUUID() } }); if (owner === sessionIdentity()) toast(saved.duplicate ? 'Your day report was already in the team chat.' : 'Your day report is in the team chat.'); }
  catch (error) { if (owner === sessionIdentity()) toast(error.message || 'Your report was not posted.', true); }
  finally { TEAM_CHAT.busy = false; TEAM_CHAT.preview = null; if (owner === sessionIdentity() && request === S.request) { try { await renderTeamChat(request); } catch { } } }
}
async function handleTeamChatSettings() {
  if (TEAM_CHAT.busy || !TEAM_CHAT.data) return; const owner = sessionIdentity(), request = S.request; TEAM_CHAT.busy = true;
  const hour = Number($('#team-chat-hour')?.value), enabled = !!$('#team-chat-enabled')?.checked;
  try { await api('/api/day-reports/settings', { method: 'POST', body: { enabled, hour, expectedRevision: TEAM_CHAT.data.settings.revision } }); if (owner === sessionIdentity()) toast(enabled ? 'Day reports will post at ' + teamChatHour(hour) + ' India time.' : 'Automatic day reports are off.'); }
  catch (error) { if (owner === sessionIdentity()) toast(error.message || 'The settings were not saved.', true); }
  finally { TEAM_CHAT.busy = false; if (owner === sessionIdentity() && request === S.request) { try { await renderTeamChat(request); } catch { } } }
}
