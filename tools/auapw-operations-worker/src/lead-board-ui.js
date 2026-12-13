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
  const move = canMove && card.stage !== 'won'
    ? '<label class="sr-only" for="lead-stage-' + esc(card.id) + '">Move ' + esc(card.name || 'lead') + '</label><select id="lead-stage-' + esc(card.id) + '" data-lead-stage="' + esc(card.id) + '"' + (busy ? ' disabled' : '') + '>'
      + stages.map(stage => '<option value="' + esc(stage.key) + '"' + (stage.key === card.stage ? ' selected' : '') + '>' + (stage.key === card.stage ? 'In ' : 'Move to ') + esc(stage.label) + '</option>').join('') + '</select>'
    : (card.stage === 'won' ? '<p>Handed to Buying and Support</p>' : '');
  return '<article class="lead-card"><button type="button" class="record-cell" data-open-module="leads" data-open-id="' + esc(card.id) + '">' + esc(card.name || card.id) + '</button>' + lines + lost + move + '</article>';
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
    toast(stage === 'won' ? 'Marked Won and handed to Buying and Support.' : 'Moved to ' + (LEAD_BOARD.data.stages.find(s => s.key === stage)?.label || stage) + '.');
    void result;
  } catch (error) { if (owner === sessionIdentity()) toast(error.message || 'The lead was not moved.', true); }
  finally {
    LEAD_BOARD.moving = null;
    if (owner === sessionIdentity() && request === S.request) { try { await renderLeadBoard(request); } catch { paintLeadBoard(); } }
  }
}
