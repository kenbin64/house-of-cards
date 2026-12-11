import { HousePhysics, PLAYER_COLORS, CARD_UNIT, cardQuaternion, cardHalfHeight } from './physics.js?v=20261211b';

const GAME_ID = 'house-of-cards';
const RANKS = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
const SUITS = ['♠', '♥', '♦', '♣'];
const $ = (id) => document.getElementById(id);
const canvas = $('world-canvas');
const gameActions = $('game-actions');
const rulesStrip = $('rules-strip');

const app = {
  players: [],
  mode: null,
  structureStates: [],
  modeMenu: false,
  summary: null,
  started: false,
  ended: false,
  level: 1,
  activePlayer: 0,
  turnNumber: 1,
  turnHasPlaced: false,
  levelScores: [],
  bankedScores: [],
  eliminated: [],
  fallenLevels: [],
  decks: [],
  placementHeight: 0,
  placementAngle: Math.PI,
  placementTiltX: 0,
  orientation: 'landscape',
  pendingPlacement: null,
  placementLocked: false,
  placementPoint: null,
  previewOwner: null,
  pendingAward: null,
  nextCardId: 1,
  turnTimer: 0,
  scoreTimer: 0,
};

let physics = null;
let network = null;
let networkQueue = Promise.resolve();
let pointerDown = null;
let latestTablePoint = null;

function localPlayerName() {
  try {
    if (window.KGPlayerProfile && typeof window.KGPlayerProfile.getName === 'function') {
      const name = window.KGPlayerProfile.getName();
      if (name) return String(name).trim();
    }
    return String(localStorage.getItem('display_name') || localStorage.getItem('username') || '').trim() || 'You';
  } catch (_) { return 'You'; }
}

function shuffledDeck() {
  const deck = [];
  for (const suit of SUITS) for (const rank of RANKS) deck.push({ rank, suit });
  for (let i = deck.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1)); [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  return deck;
}

function normalizePlayers(list) {
  const source = Array.isArray(list) ? list.slice(0, 4) : [];
  if (!source.length) source.push({ username: localPlayerName() });
  return source.map((player, index) => ({
    name: String(player.username || player.displayName || player.name || (index === 0 ? localPlayerName() : `Builder ${index + 1}`)).slice(0, 20),
    avatar: String(player.avatar_emoji || player.avatar || ''),
    user_id: player.user_id == null ? null : String(player.user_id),
    is_ai: !!(player.is_ai || player.isAi),
    color: PLAYER_COLORS[index % PLAYER_COLORS.length],
  }));
}

function getSummaryPlayers(summary) {
  const list = Array.isArray(summary && summary.players) ? summary.players : [];
  return normalizePlayers(list.length ? list : [{ username: localPlayerName() }]);
}

function plotCenter(index, count) {
  const c = CARD_UNIT * 2.5;
  if (count <= 1) return { x: 0, z: 0 };
  if (count === 2) return { x: index === 0 ? -c : c, z: 0 };
  if (count === 3) return [{ x: -c, z: -c }, { x: c, z: -c }, { x: CARD_UNIT * 0.5, z: c }][index];
  return { x: index % 2 === 0 ? -c : c, z: index < 2 ? -c : c };
}

function boardIndexForPlayer(index) { return app.mode === 'own-race' ? index : 0; }
function boardCenterForPlayer(index) { return app.mode === 'own-race' ? plotCenter(index, app.players.length) : { x: 0, z: 0 }; }
function structureState(boardIndex = boardIndexForPlayer(app.activePlayer)) {
  if (!app.structureStates[boardIndex]) app.structureStates[boardIndex] = { tier: 0, baseY: 0 };
  return app.structureStates[boardIndex];
}

function cloneStructureStates(states) { return (states || []).map((state) => ({ ...state })); }

function currentPlayer() { return app.players[app.activePlayer] || app.players[0] || null; }
function isCompetitive() { return app.mode === 'own-race' || app.mode === 'shared-race'; }
function totalScore(index) { return (app.bankedScores[index] || 0) + (app.levelScores[index] || 0); }
function teamScore() { return app.players.reduce((sum, _, i) => sum + totalScore(i), 0); }
function isHost() { return !network || !network.online || !!network.isHost; }

function fallenLevelCount(boardIndex = boardIndexForPlayer(app.activePlayer)) {
  return Array.isArray(app.fallenLevels[boardIndex]) ? app.fallenLevels[boardIndex].length : 0;
}

function renderTableGuide() {
  const eyebrow = $('guide-eyebrow');
  const title = $('guide-title');
  const copy = $('guide-copy');
  if (!eyebrow || !title || !copy) return;

  const boardIndex = boardIndexForPlayer(app.activePlayer);
  const active = currentPlayer();
  let guide;
  if (app.ended) {
    guide = ['BUILD COMPLETE', 'The house stood tall.', `${finalResultText()} · two fallen card levels ends a run.`];
  } else if (!app.started) {
    guide = app.modeMenu
      ? ['CHOOSE YOUR TABLE', 'Build your house of cards.', 'Solo, co-op, and competitive tables are ready in the lobby.']
      : ['SETTING THE TABLE', 'Your four-card base is coming together.', 'Each card level can hold one flat support card.'];
  } else if (active && active.is_ai) {
    guide = ['AI BUILDER', `${active.name} is taking a turn.`, 'Watch the structure settle before the next card.'];
  } else if (network && network.online && !isCurrentLocalPlayer()) {
    guide = ['WAITING FOR YOUR TURN', `${active ? active.name : 'The next builder'} has the table.`, 'Each turn allows one card.'];
  } else if (app.pendingPlacement && app.placementLocked) {
    guide = ['CARD POSITION SET', 'Click the preview card again to build.', 'Orientation, rotation, and tilt stay adjustable until confirmation. Physics begins after the second click.'];
  } else if (app.pendingPlacement) {
    guide = ['YOUR CARD IS READY', 'Set the controls, then click a spot on the table.', 'The upright preview stays physics-free until you confirm it with a second click.'];
  } else if (app.pendingAward || !allCardsStable(boardIndex)) {
    guide = ['LET THE HOUSE SETTLE', 'The cards are still moving.', 'A safe placement scores 1 point. If another card falls, this move scores 0.'];
  } else if (app.turnHasPlaced) {
    guide = ['CARD SET', 'Your one card is down.', 'End your turn when the house has settled.'];
  } else {
    guide = ['YOUR TURN', 'Place one card anywhere on the table or build upward.', 'Portrait, landscape, or flat. One flat support per card level.'];
  }
  eyebrow.textContent = guide[0];
  title.textContent = guide[1];
  copy.textContent = guide[2];
}

function setStatus(message, ready = false) {
  $('status-text').textContent = message;
  $('status-dot').classList.toggle('ready', !!ready);
  renderTableGuide();
}

function renderHeader() {
  const rack = $('player-rack'); rack.replaceChildren();
  app.players.forEach((player, index) => {
    const chip = document.createElement('div');
    chip.className = `player-chip${index === app.activePlayer && !app.ended ? ' active' : ''}${app.eliminated[index] ? ' eliminated' : ''}`;
    chip.style.setProperty('--player-color', player.color);
    const dot = document.createElement('span'); dot.className = 'player-dot';
    const label = document.createElement('span'); label.className = 'player-name';
    const score = app.mode === 'coop' ? teamScore() : totalScore(index);
    label.textContent = `${player.avatar ? player.avatar + ' ' : ''}${player.name} · ${score} pts`;
    chip.append(dot, label); rack.append(chip);
  });
  $('round-label').textContent = app.ended ? 'FALLEN' : 'FALLS';
  $('round-number').textContent = `${fallenLevelCount()} / 2`;
  const active = currentPlayer();
  $('current-turn').textContent = app.modeMenu
    ? (network && !network.isHost ? 'Waiting for host' : 'Choose a game mode')
    : app.ended ? 'Build complete' : `${active ? active.name : 'Builder'}’s turn`;
}

function updateHeightLabel() {
  $('height-value').textContent = app.placementHeight === 0 ? 'Table' : `Level ${app.placementHeight}`;
}

function renderControls() {
  gameActions.hidden = (!app.started && !app.ended) || app.modeMenu;
  canvas.classList.toggle('card-following-pointer', !!app.pendingPlacement);
  const activeBoard = boardIndexForPlayer(app.activePlayer);
  const canAct = !!currentPlayer() && !currentPlayer().is_ai && isCurrentLocalPlayer();
  const turnReady = !app.turnHasPlaced;
  const canSetPreview = !!app.pendingPlacement && canAct && turnReady;
  const hasCards = (app.decks[app.activePlayer] || []).length > 0;
  $('place-card').hidden = !app.pendingPlacement;
  $('commit-card').hidden = !app.pendingPlacement || !app.placementLocked;
  $('orientation-picker').hidden = false;
  document.querySelectorAll('[data-card-orientation]').forEach((button) => {
    button.setAttribute('aria-pressed', String(button.dataset.cardOrientation === app.orientation));
    button.disabled = !app.started || app.ended || !canSetPreview;
  });
  $('facing-picker').hidden = false;
  const facing = Math.abs(Math.sin(app.placementAngle)) >= Math.abs(Math.cos(app.placementAngle)) ? 'x' : 'y';
  document.querySelectorAll('[data-card-facing]').forEach((button) => {
    button.setAttribute('aria-pressed', String(button.dataset.cardFacing === facing));
    button.disabled = !app.started || app.ended || !canSetPreview;
  });
  $('slant-picker').hidden = false;
  document.querySelectorAll('[data-card-slant]').forEach((button) => {
    const slant = button.dataset.cardSlant;
    const pressed = slant === 'forward' ? app.placementTiltX < 0 : slant === 'back' ? app.placementTiltX > 0 : app.placementTiltX === 0;
    button.setAttribute('aria-pressed', String(pressed));
    button.disabled = !app.started || app.ended || !canSetPreview;
  });
  $('height-down').hidden = false;
  $('height-value').hidden = false;
  $('height-up').hidden = false;
  $('place-card').disabled = !app.started || app.ended || !canAct || !turnReady || !hasCards;
  $('commit-card').disabled = !app.started || app.ended || !canAct || !turnReady || !app.pendingPlacement || !app.placementLocked;
  $('height-down').disabled = !app.started || app.ended || !canAct || !turnReady || !app.pendingPlacement || app.placementHeight <= 0;
  $('height-up').disabled = !app.started || app.ended || !canAct || !turnReady || !app.pendingPlacement || app.placementHeight >= 7;
  $('pass-turn').hidden = app.mode === 'solo';
  $('pass-turn').disabled = !app.started || app.ended || app.mode === 'solo' || !canAct || !app.turnHasPlaced || !allCardsStable(activeBoard);
  $('new-game').disabled = false;
  $('new-game').classList.toggle('primary', app.ended);
  updateHeightLabel(); renderHeader(); renderTableGuide();
}

function allCardsStable(boardIndex = null) {
  if (!physics) return false;
  let found = false;
  for (const card of physics.cards.values()) {
    if (boardIndex != null && card.boardIndex !== boardIndex) continue;
    found = true;
    if (!card.stable) return false;
  }
  return boardIndex != null || found;
}

function resetLevelArrays(boardCount = 1) {
  app.levelScores = app.players.map(() => 0);
  app.bankedScores = app.players.map(() => 0);
  app.eliminated = app.players.map(() => false);
  app.fallenLevels = Array.from({ length: boardCount }, () => []);
  app.decks = app.players.map(() => shuffledDeck());
}

function displayModeMenu(summary) {
  app.summary = summary || {};
  const players = getSummaryPlayers(summary);
  const explicitMode = summary && (summary.gameMode || summary.mode || summary.session && summary.session.settings && summary.session.settings.gameMode);
  const launchMode = summary && (summary.launchMode || summary.session && summary.session.launchMode);
  const hasBots = players.some((player) => player.is_ai);
  const humanCount = players.filter((player) => !player.is_ai).length;
  const modes = ['solo', 'coop', 'shared-race'];
  let mode;
  if (modes.includes(explicitMode) && !(explicitMode === 'solo' && hasBots && !['friend', 'same-screen'].includes(launchMode))) {
    mode = explicitMode;
  } else if (launchMode === 'ai' || (hasBots && !['friend', 'same-screen'].includes(launchMode))) {
    mode = 'shared-race';
  } else if (launchMode === 'same-screen' || launchMode === 'friend' || humanCount > 1) {
    mode = 'coop';
  } else {
    mode = 'solo';
  }
  initializeBuildState(mode, summary || {});
}

function initializeBuildState(mode, summary) {
  const available = getSummaryPlayers(summary);
  if (mode === 'solo') app.players = available.filter((player) => !player.is_ai).slice(0, 1);
  else app.players = available;
  if (!app.players.length) app.players = normalizePlayers([{ username: localPlayerName() }]);
  app.mode = mode; app.modeMenu = false; app.started = true; app.ended = false;
  app.level = 1; app.activePlayer = 0; app.turnNumber = 1; app.turnHasPlaced = false; app.placementHeight = 0;
  app.placementAngle = Math.PI; app.placementTiltX = 0; app.orientation = 'landscape';
  app.pendingPlacement = null; app.pendingAward = null; app.placementPoint = null; app.placementLocked = false; app.previewOwner = null;
  app.nextCardId = 1;
  const boardCount = 1;
  app.structureStates = Array.from({ length: boardCount }, () => ({ tier: 0, baseY: 0 }));
  resetLevelArrays(boardCount);
  physics.removePreview();
  app.checkpoint = [];
  physics.applySnapshot([]);
  if (isHost()) {
    for (let boardIndex = 0; boardIndex < boardCount; boardIndex += 1) {
      const owner = 0;
      const player = app.players[owner];
      const faces = Array.from({ length: 4 }, () => drawFace(owner));
      if (player && faces.every(Boolean)) {
        physics.addStartingSquare({ idBase: `hc-base-${app.nextCardId++}`, owner, color: player.color, faces, boardIndex, buildRound: 1 });
      }
    }
  }
  app.checkpointStructureStates = cloneStructureStates(app.structureStates);
  focusActiveBuilder();
  canvas.hidden = false;
  setStatus(modeDescription(mode), true);
  prepareTurnPreview();
  renderControls();
  if (network && network.isHost) syncHostState();
  maybeAiTurn();
}

function modeDescription(mode) {
  return ({
    solo: 'Solo build. A four-card landscape square is ready. Place one card per turn; a safe placement earns one point.',
    coop: 'Co-op build. Share the four-card square and take one-card turns. Safe placements earn one point.',
    'own-race': 'Separate builds. Each player starts with a four-card square and earns points for safe placements.',
    'shared-race': 'Shared-table race. Take one-card turns; safe placements earn one point for their builder.',
  })[mode] || 'Build a house of cards.';
}

function finalResultText() {
  if (app.mode === 'coop') return `${teamScore()} team points`;
  const ranked = app.players.map((p, i) => ({ name: p.name, score: totalScore(i), out: app.eliminated[i] }))
    .sort((a, b) => b.score - a.score);
  return ranked.map((entry) => `${entry.name}: ${entry.score}${entry.out ? ' (out)' : ''}`).join(' · ');
}

function schedulePlacementResolution() {
  if (!app.pendingAward) return;
  window.clearTimeout(app.scoreTimer);
  app.scoreTimer = window.setTimeout(resolvePlacementOutcome, 140);
}

function resolvePlacementOutcome() {
  const pending = app.pendingAward;
  if (!pending) return;
  if (!allCardsStable(pending.boardIndex)) {
    app.scoreTimer = window.setTimeout(resolvePlacementOutcome, 140);
    return;
  }
  app.pendingAward = null;
  if (!app.started || app.ended) { renderControls(); return; }

  const card = physics.cards.get(pending.cardId);
  const safelySet = !!card && card.stable && card.stableTier === pending.section;
  const earnsPoint = safelySet && !pending.causedFall;
  if (card) card.scored = true;
  if (earnsPoint) {
    app.levelScores[pending.owner] = (app.levelScores[pending.owner] || 0) + 1;
    setStatus(`${app.players[pending.owner].name} made a safe placement: +1 point.`, true);
  } else if (pending.causedFall) {
    setStatus('No point for that placement. Another card fell.');
  } else {
    setStatus('No point for that placement. The card did not stay at its chosen level.');
  }

  if (app.mode === 'solo' && app.started && !app.ended) advanceTurn();
  renderControls(); queueSync();
}

function onCardSettled(card) {
  if (!app.started || app.ended || !isHost() || !app.pendingAward || card.id !== app.pendingAward.cardId) return;
  schedulePlacementResolution();
}

function onCardDisturbed() {
  if (app.pendingAward) schedulePlacementResolution();
}

function onCardStabilityChanged() {
  if (app.pendingAward) schedulePlacementResolution();
  renderControls();
}

function recordFallenLevel(card, level) {
  const boardIndex = Math.max(0, Number(card.boardIndex) || 0);
  const fallen = app.fallenLevels[boardIndex] || (app.fallenLevels[boardIndex] = []);
  const section = Math.max(0, Math.floor(Number(level) || 0));
  const isNew = !fallen.includes(section);
  if (isNew) fallen.push(section);
  const pending = app.pendingAward;
  if (pending && pending.boardIndex === boardIndex && card.id !== pending.cardId && pending.previousCardIds.includes(card.id)) {
    pending.causedFall = true;
  }
  if (!isNew) { schedulePlacementResolution(); return; }

  const count = fallen.length;
  if (app.mode === 'own-race' && count >= 2) {
    app.eliminated[boardIndex] = true;
    if (app.eliminated.every(Boolean)) {
      app.ended = true; app.started = false;
      setStatus(`Every build lost two card levels. ${finalResultText()}`, true);
    } else {
      setStatus(`${app.players[boardIndex].name} lost two card levels and is out.`, true);
      if (app.activePlayer === boardIndex) advanceTurn();
    }
  } else if (count >= 2) {
    app.ended = true; app.started = false;
    setStatus(`Two card levels fell. The house is down. ${finalResultText()}`, true);
  } else {
    setStatus(`Card level ${section + 1} fell (${count}/2). One more fallen level ends the game.`);
  }
  renderControls(); queueSync(); schedulePlacementResolution();
}

function onCardFell(card, oldTier) {
  if (!app.started || app.ended || !isHost()) return;
  recordFallenLevel(card, oldTier);
}

function onCardLost(card) {
  if (!app.started || app.ended || !isHost()) return;
  const pending = app.pendingAward;
  if (pending && pending.boardIndex === card.boardIndex) {
    if (card.id === pending.cardId) pending.cardLost = true;
    else if (pending.previousCardIds.includes(card.id)) pending.causedFall = true;
  }
  if (card.stableTier != null) recordFallenLevel(card, card.stableTier);
  else schedulePlacementResolution();
}

function focusActiveBuilder() {
  if (!physics) return;
  const center = boardCenterForPlayer(app.activePlayer);
  physics.focus(center.x, CARD_UNIT * 2.2, center.z);
}

function advanceTurn() {
  app.turnHasPlaced = false;
  if (app.mode === 'solo') {
    app.turnNumber += 1;
    prepareTurnPreview();
    renderControls();
    return;
  }
  let next = app.activePlayer;
  for (let attempt = 0; attempt < app.players.length; attempt += 1) {
    next = (next + 1) % app.players.length;
    if (!app.eliminated[next]) break;
  }
  app.activePlayer = next; app.turnNumber += 1;
  app.turnHasPlaced = false;
  app.placementHeight = 0;
  focusActiveBuilder(); prepareTurnPreview(); renderControls(); maybeAiTurn();
}

function drawFace(playerIndex) { return app.decks[playerIndex] && app.decks[playerIndex].length ? app.decks[playerIndex].shift() : null; }

function playerPlotPoint(point, playerIndex) {
  return { x: physics.boundToTable(point.x), z: physics.boundToTable(point.z) };
}

function currentPreviewFaces() {
  const player = currentPlayer(); if (!player) return [];
  const index = app.activePlayer;
  return app.decks[index] && app.decks[index][0] ? [app.decks[index][0]] : [];
}

function updatePreview(point) {
  if (!physics || !app.pendingPlacement || !point) return;
  const player = currentPlayer(); const faces = currentPreviewFaces();
  if (!player || !faces.length) return;
  const location = playerPlotPoint(point, app.activePlayer);
  physics.updatePreview({ type: 'single', color: player.color, faces, point: location,
    angle: app.placementAngle,
    tiltX: app.placementTiltX, tiltZ: 0,
    orientation: app.orientation,
    height: app.placementHeight });
}

function playerPreviewPoint() {
  const center = boardCenterForPlayer(app.activePlayer);
  return { x: center.x, z: physics.boundToTable(center.z + CARD_UNIT * 2.1) };
}

function prepareTurnPreview(forceReset = false) {
  if (!physics || !app.started || app.ended || app.turnHasPlaced || !currentPlayer() ||
      currentPlayer().is_ai || !isCurrentLocalPlayer()) {
    app.pendingPlacement = null;
    app.placementLocked = false;
    app.placementPoint = null;
    app.previewOwner = null;
    if (physics) physics.removePreview();
    return;
  }
  const player = currentPlayer();
  const owner = String(player.user_id || player.name || app.activePlayer);
  if (!forceReset && app.pendingPlacement && app.previewOwner === owner) return;
  app.pendingPlacement = 'single';
  app.placementLocked = false;
  app.previewOwner = owner;
  app.orientation = 'landscape';
  app.placementAngle = Math.PI;
  app.placementTiltX = 0;
  app.placementHeight = 0;
  app.placementPoint = playerPreviewPoint();
  latestTablePoint = app.placementPoint;
  updatePreview(app.placementPoint);
}

function refreshPlacementPreview(point = null) {
  if (!app.pendingPlacement) return;
  const previewPoint = point || app.placementPoint || latestTablePoint;
  if (previewPoint) updatePreview(previewPoint);
}

function placementPlaneY() {
  const base = app.placementHeight * CARD_UNIT;
  return base + cardHalfHeight(app.orientation, app.placementAngle, app.placementTiltX, 0) + 0.001;
}

function requestPlacement() {
  if (!app.started || app.ended || (currentPlayer() && currentPlayer().is_ai) || app.turnHasPlaced) return;
  if (network && network.online && !isHost() && !isCurrentLocalPlayer()) return;
  prepareTurnPreview(true);
  setStatus('Your next card is ready near you. Set its controls, click a table position, then click the card again to build.', true);
  renderControls();
}

function placeAt(point) {
  if (!app.pendingPlacement || !app.placementLocked || !app.started || app.ended) return;
  if (!point) return;
  const action = {
    type: 'single',
    point: playerPlotPoint(point, app.activePlayer),
    height: app.placementHeight,
    angle: app.placementAngle,
    tiltX: app.placementTiltX,
    orientation: app.orientation,
  };
  const placementError = validatePlacement(action, boardIndexForPlayer(app.activePlayer));
  if (placementError) { setStatus(placementError); return; }
  app.pendingPlacement = null; app.placementLocked = false; app.placementPoint = null; app.previewOwner = null;
  physics.removePreview(); renderControls();
  dispatchAction(action);
}

function validatePlacement(action, boardIndex) {
  if (action.orientation !== 'flat') return '';
  const level = Math.max(0, Number(action.height) || 0);
  const flatAlreadyPresent = Array.from(physics.cards.values()).some((card) =>
    card.boardIndex === boardIndex && card.role === 'bridge' && card.level === level);
  return flatAlreadyPresent ? `Card level ${level + 1} already has its flat support card. Choose another level or orientation.` : '';
}

function executePlacement(action) {
  if (!action || action.type !== 'single') return;
  const owner = app.activePlayer; const player = currentPlayer();
  if (!player || app.eliminated[owner]) return;
  const boardIndex = boardIndexForPlayer(owner);
  const structure = structureState(boardIndex);
  if (app.turnHasPlaced) return;
  const placementError = validatePlacement(action, boardIndex);
  if (placementError) { setStatus(placementError); return; }
  const point = action.point || boardCenterForPlayer(owner);
  const center = boardCenterForPlayer(owner);
  const x = point.x;
  const z = point.z;
  const height = Math.max(0, Number(action.height) || 0);
  const face = drawFace(owner);
  if (!face) { setStatus(`${player.name} has no cards left in their deck.`); return; }
  const orientation = action.orientation || 'landscape';
  const flat = orientation === 'flat';
  const previousCardIds = Array.from(physics.cards.values())
    .filter((card) => card.boardIndex === boardIndex)
    .map((card) => card.id);
  const rotation = cardQuaternion(orientation, action.angle || 0, action.tiltX || 0, 0);
  const y = height * CARD_UNIT + cardHalfHeight(orientation, action.angle || 0, action.tiltX || 0, 0) + 0.002;
  const placedCard = physics.addSingle({ id: `hc-${app.nextCardId++}`, owner, color: player.color, ...face,
    position: { x, y, z }, rotation, role: flat ? 'bridge' : 'upright', level: height,
    boardIndex, buildRound: app.level });
  structure.tier = Math.max(structure.tier || 0, height);
  structure.baseY = height * CARD_UNIT;
  app.pendingAward = { boardIndex, owner, cardId: placedCard.id, section: height, previousCardIds, causedFall: false, cardLost: false };
  app.turnHasPlaced = true;
  setStatus(`${player.name} placed one card. It earns a point if it settles safely without knocking another card down.`);
  renderControls(); queueSync();
}

function applyAction(action) {
  if (!action || app.ended) return;
  if (action.type === 'mode') { initializeBuildState(action.mode, app.summary); return; }
  if (!app.started) return;
  if (action.type === 'move-card') {
    if (!action.cardId || !action.point || !Number.isFinite(action.point.x) || !Number.isFinite(action.point.z)) return;
    const card = physics.cards.get(action.cardId);
    const boardIndex = boardIndexForPlayer(app.activePlayer);
    if (!card || card.boardIndex !== boardIndex) return;
    physics.moveCard(card.id, playerPlotPoint(action.point, app.activePlayer));
    renderControls();
    queueSync();
    return;
  }
  if (action.type === 'single') { executePlacement(action); return; }
  if (action.type === 'end-turn') { advanceTurn(); queueSync(); return; }
  if (action.type === 'height') { app.placementHeight = Math.max(0, Math.min(7, Number(action.value) || 0)); updateHeightLabel(); queueSync(); }
}

function dispatchAction(action) {
  if (!action) return;
  if (network && network.online && !network.isHost) {
    if (!isCurrentLocalPlayer()) { setStatus('Wait for your turn to place a card.'); return; }
    network.client.sendAction(GAME_ID, action); setStatus('Sending your move to the table…'); return;
  }
  applyAction(action);
  if (network && network.online && network.isHost) {
    network.client.sendAction(GAME_ID, action); syncHostState();
  }
}

function isCurrentLocalPlayer() {
  if (!network || !network.online) return true;
  const player = currentPlayer();
  return !!player && player.user_id != null && String(player.user_id) === String(network.userId);
}

function serializeApp() {
  return {
    mode: app.mode, structureStates: app.structureStates, checkpointStructureStates: app.checkpointStructureStates,
    players: app.players, level: app.level, activePlayer: app.activePlayer, turnNumber: app.turnNumber, turnHasPlaced: app.turnHasPlaced,
    levelScores: app.levelScores, bankedScores: app.bankedScores, eliminated: app.eliminated, fallenLevels: app.fallenLevels, decks: app.decks,
    placementHeight: app.placementHeight,
    placementAngle: app.placementAngle, placementTiltX: app.placementTiltX,
    orientation: app.orientation, nextCardId: app.nextCardId,
    started: app.started, ended: app.ended, checkpoint: app.checkpoint, status: $('status-text').textContent,
    cards: physics ? physics.snapshot() : [],
  };
}

function applyAppSnapshot(snapshot) {
  if (!snapshot || !network || network.isHost) return;
  app.mode = snapshot.mode;
  app.structureStates = snapshot.structureStates || app.structureStates;
  app.checkpointStructureStates = cloneStructureStates(snapshot.checkpointStructureStates || app.checkpointStructureStates);
  app.players = snapshot.players || app.players; app.level = snapshot.level || 1;
  app.activePlayer = Number(snapshot.activePlayer) || 0; app.turnNumber = Number(snapshot.turnNumber) || 1; app.turnHasPlaced = !!snapshot.turnHasPlaced;
  app.levelScores = snapshot.levelScores || app.levelScores; app.bankedScores = snapshot.bankedScores || app.bankedScores;
  app.eliminated = snapshot.eliminated || app.eliminated; app.decks = snapshot.decks || app.decks;
  app.fallenLevels = snapshot.fallenLevels || app.fallenLevels;
  app.placementHeight = Number(snapshot.placementHeight) || 0;
  app.placementAngle = Number.isFinite(Number(snapshot.placementAngle)) ? Number(snapshot.placementAngle) : Math.PI;
  app.placementTiltX = Number.isFinite(Number(snapshot.placementTiltX)) ? Number(snapshot.placementTiltX) : 0;
  app.orientation = snapshot.orientation || 'landscape'; app.nextCardId = Number(snapshot.nextCardId) || app.nextCardId;
  app.started = !!snapshot.started; app.ended = !!snapshot.ended; app.checkpoint = snapshot.checkpoint || [];
  app.modeMenu = false;
  physics.applySnapshot(snapshot.cards || []);
  if (snapshot.status) setStatus(snapshot.status, true);
  prepareTurnPreview();
  renderControls();
}

function syncHostState() {
  if (!network || !network.online || !network.isHost || !network.client || !physics) return;
  try { network.client.sendGameState({ gameId: GAME_ID, snapshot: serializeApp() }); } catch (_) { /* transient connection issue */ }
}

function queueSync() {
  window.clearTimeout(app.scoreTimer);
  app.scoreTimer = window.setTimeout(syncHostState, 90);
}

function initNetwork(session) {
  network = null;
  if (!session || !session.client) return;
  network = { online: true, client: session.client, isHost: !!session.is_host, userId: session.my_user_id == null ? null : String(session.my_user_id), hostId: session.host_id == null ? null : String(session.host_id) };
  session.client.on('game_action', (message) => {
    if (!message || message.action !== GAME_ID || !message.payload) return;
    if (String(message.from || '') === String(network.userId || '')) return;
    networkQueue = networkQueue.then(() => {
      const action = message.payload;
      if (action.type === 'mode') {
        if (network.isHost || network.hostId == null || String(message.from || '') !== network.hostId) return;
        initializeBuildState(action.mode, app.summary); syncHostState(); return;
      }
      if (!network.isHost || !isValidActor(message.from)) return;
      applyAction(action); syncHostState();
    }).catch((error) => console.warn('[House of Cards] remote move rejected:', error));
  });
  session.client.on('game_state', (message) => {
    if (!message || !message.state || message.state.gameId !== GAME_ID || !message.state.snapshot || network.isHost) return;
    networkQueue = networkQueue.then(() => { applyAppSnapshot(message.state.snapshot); return undefined; });
  });
}

function isValidActor(userId) {
  const player = currentPlayer();
  return !!player && player.user_id != null && String(player.user_id) === String(userId);
}

function openLobby() {
  app.modeMenu = false; app.started = false; app.pendingPlacement = null; app.placementLocked = false; app.placementPoint = null; app.previewOwner = null;
  if (physics) physics.removePreview();
  window.location.href = '/fasttrack/lobby-simple.html?game=house-of-cards';
}

function applyHeightChange(amount) {
  const value = Math.max(0, Math.min(7, app.placementHeight + amount));
  dispatchAction({ type: 'height', value });
  refreshPlacementPreview();
}

function makeAiPlacement() {
  const index = app.activePlayer;
  const center = boardCenterForPlayer(index);
  const boardIndex = boardIndexForPlayer(index);
  const heights = [0, 0, 0, 0, 1, 1, 2];
  const height = heights[Math.floor(Math.random() * heights.length)];
  const pointOptions = [
    [0, 0], [0, 0], [0, 0],
    [CARD_UNIT * 0.35, 0], [-CARD_UNIT * 0.35, 0],
    [0, CARD_UNIT * 0.35], [0, -CARD_UNIT * 0.35],
    [CARD_UNIT * 0.8, CARD_UNIT * 0.55], [-CARD_UNIT * 0.8, -CARD_UNIT * 0.55],
  ];
  const offset = pointOptions[Math.floor(Math.random() * pointOptions.length)];
  let orientation = ['landscape', 'landscape', 'portrait', 'flat'][Math.floor(Math.random() * 4)];
  const hasFlatAtLevel = Array.from(physics.cards.values()).some((card) =>
    card.boardIndex === boardIndex && card.role === 'bridge' && card.level === height);
  if (orientation === 'flat' && hasFlatAtLevel) orientation = Math.random() < 0.5 ? 'portrait' : 'landscape';
  const facing = Math.random() < 0.72 ? Math.PI : Math.PI / 2;
  const slant = Math.random() < 0.82 ? 0 : (Math.random() < 0.5 ? -8 : 8);
  return {
    type: 'single',
    point: { x: center.x + offset[0], z: center.z + offset[1] },
    height,
    angle: facing,
    tiltX: slant,
    orientation,
  };
}

function maybeAiTurn() {
  window.clearTimeout(app.turnTimer);
  if (!app.started || app.ended || !currentPlayer() || !currentPlayer().is_ai || !isHost()) return;
  setStatus(`${currentPlayer().name} is planning a card placement…`);
  app.turnTimer = window.setTimeout(() => {
    if (!app.started || app.ended || !currentPlayer() || !currentPlayer().is_ai) return;
    const aiIndex = app.activePlayer;
    const action = makeAiPlacement();
    applyAction(action);
    const finishAiTurn = () => {
      if (!app.started || app.ended || app.activePlayer !== aiIndex || !currentPlayer() || !currentPlayer().is_ai) return;
      if (allCardsStable(boardIndexForPlayer(aiIndex))) advanceTurn();
      else window.setTimeout(finishAiTurn, 250);
    };
    window.setTimeout(finishAiTurn, 1400);
  }, 1100);
}

function bindEvents() {
  $('place-card').addEventListener('click', () => {
    requestPlacement();
  });
  $('commit-card').addEventListener('click', () => {
    if (app.pendingPlacement) placeAt(app.placementPoint || latestTablePoint);
  });
  document.querySelectorAll('[data-card-facing]').forEach((button) => button.addEventListener('click', () => {
    app.placementAngle = button.dataset.cardFacing === 'x' ? Math.PI / 2 : Math.PI;
    renderControls();
    refreshPlacementPreview();
  }));
  document.querySelectorAll('[data-card-orientation]').forEach((button) => button.addEventListener('click', () => {
    app.orientation = button.dataset.cardOrientation;
    renderControls();
    refreshPlacementPreview();
  }));
  document.querySelectorAll('[data-card-slant]').forEach((button) => button.addEventListener('click', () => {
    const slant = button.dataset.cardSlant;
    app.placementTiltX = slant === 'forward' ? -8 : slant === 'back' ? 8 : 0;
    renderControls();
    refreshPlacementPreview();
  }));
  $('height-down').addEventListener('click', () => applyHeightChange(-1));
  $('height-up').addEventListener('click', () => applyHeightChange(1));
  $('pass-turn').addEventListener('click', () => dispatchAction({ type: 'end-turn' }));
  $('new-game').addEventListener('click', openLobby);
  $('rules-toggle').addEventListener('click', () => {
    rulesStrip.hidden = !rulesStrip.hidden;
    document.documentElement.style.setProperty('--rail-h', rulesStrip.hidden ? '' : (window.matchMedia('(max-width:700px)').matches ? '344px' : '178px'));
  });
  canvas.addEventListener('pointermove', (event) => {
    if (pointerDown) {
      const dx = event.clientX - pointerDown.lastX;
      const dy = event.clientY - pointerDown.lastY;
      pointerDown.lastX = event.clientX; pointerDown.lastY = event.clientY;
      if (Math.hypot(event.clientX - pointerDown.x, event.clientY - pointerDown.y) > 7) pointerDown.moved = true;
      if (app.pendingPlacement && !app.placementLocked) {
        if (pointerDown.button === 2) physics.orbitCamera(dx, dy);
        else if (pointerDown.button === 0 && pointerDown.cardId && pointerDown.moved) {
          pointerDown.draggingCard = true;
          const point = physics.tablePoint(event, pointerDown.cardStart.y);
          if (point) physics.moveCard(pointerDown.cardId, { x: point.x + pointerDown.grabOffset.x, z: point.z + pointerDown.grabOffset.z });
        } else if (pointerDown.button === 0) {
          const point = physics.tablePoint(event, placementPlaneY());
          if (point) { latestTablePoint = point; app.placementPoint = point; refreshPlacementPreview(point); }
        }
      } else if (pointerDown.cardId && pointerDown.button === 0) {
        if (pointerDown.moved) pointerDown.draggingCard = true;
        if (pointerDown.draggingCard) {
          const point = physics.tablePoint(event, pointerDown.cardStart.y);
          if (point) physics.moveCard(pointerDown.cardId, { x: point.x + pointerDown.grabOffset.x, z: point.z + pointerDown.grabOffset.z });
        }
      } else if (pointerDown.button === 0) {
        physics.orbitCamera(dx, 0);
      } else if (pointerDown.button === 2) {
        physics.orbitCamera(0, dy);
      }
    } else if (app.pendingPlacement && !app.placementLocked) {
      const point = physics.tablePoint(event, placementPlaneY());
      if (point) { latestTablePoint = point; app.placementPoint = point; refreshPlacementPreview(point); }
    }
  });
  canvas.addEventListener('pointerdown', (event) => {
    if (event.button === 2) event.preventDefault();
    const canMove = app.started && !app.ended && !!currentPlayer() && !currentPlayer().is_ai && isCurrentLocalPlayer();
    const movableBoard = canMove ? boardIndexForPlayer(app.activePlayer) : null;
    const card = canMove && event.button === 0 ? physics.cardAt(event, movableBoard) : null;
    const cardStart = card ? physics.cardPosition(card.id) : null;
    const pointerOnCardPlane = cardStart ? physics.tablePoint(event, cardStart.y) : null;
    const grabOffset = cardStart && pointerOnCardPlane
      ? { x: cardStart.x - pointerOnCardPlane.x, z: cardStart.z - pointerOnCardPlane.z }
      : { x: 0, z: 0 };
    pointerDown = {
      x: event.clientX, y: event.clientY, lastX: event.clientX, lastY: event.clientY,
      button: event.button, moved: false, cardId: card && card.id, cardStart, grabOffset, draggingCard: false,
    };
    canvas.setPointerCapture(event.pointerId);
  });
  const publishCardMove = (drag) => {
    if (!drag || !drag.draggingCard) return;
    const point = physics.cardPosition(drag.cardId);
    if (!point) return;
    const target = playerPlotPoint(point, app.activePlayer);
    dispatchAction({ type: 'move-card', cardId: drag.cardId, point: target });
    setStatus('Moved a live physics card. Its new position may shift or topple the house.', true);
  };
  canvas.addEventListener('pointerup', (event) => {
    const down = pointerDown; pointerDown = null;
    if (!down) return;
    if (app.pendingPlacement && down.button === 0 && down.draggingCard) {
      publishCardMove(down);
      return;
    }
    if (app.pendingPlacement && down.button === 0) {
      const point = physics.tablePoint(event, placementPlaneY());
      if (!app.placementLocked) {
        if (!point) return;
        latestTablePoint = point;
        app.placementPoint = point;
        app.placementLocked = true;
        refreshPlacementPreview(point);
        setStatus('Position set. Click the card again, or use Confirm Placement, to start physics.', true);
        renderControls();
      } else if (physics.previewAt(event)) {
        placeAt(app.placementPoint);
      }
      return;
    }
    if (down.button === 0 && down.draggingCard) publishCardMove(down);
  });
  canvas.addEventListener('contextmenu', (event) => event.preventDefault());
  canvas.addEventListener('pointercancel', () => { publishCardMove(pointerDown); pointerDown = null; });
  window.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || !app.pendingPlacement) return;
    event.preventDefault();
    requestPlacement();
    setStatus('Card preview reset near you. It remains physics-free until confirmation.', true);
    renderControls();
  });
  window.addEventListener('resize', () => {
    document.documentElement.style.setProperty('--rail-h', rulesStrip.hidden ? '' : (window.matchMedia('(max-width:700px)').matches ? '344px' : '178px'));
  });
}

function startFromRuntime(runtime) {
  const players = Array.isArray(runtime && runtime.players) ? runtime.players : [];
  const runtimeMode = runtime && runtime.game && runtime.game.mode;
  const summary = {
    players,
    playerCount: players.length,
    launchMode: runtimeMode === 'same-screen' ? 'same-screen' : players.some((player) => player.is_ai) ? 'ai' : 'solo',
    mode: runtimeMode === 'same-screen' ? 'coop' : undefined,
  };
  network = null;
  app.summary = summary;
  app.players = getSummaryPlayers(summary);
  displayModeMenu(summary);
}

function startFromSession(session) {
  const summary = {
    players: Array.isArray(session && session.players) ? session.players : [],
    playerCount: Array.isArray(session && session.players) ? session.players.length : 1,
    launchMode: 'friend',
    session,
  };
  app.summary = summary;
  app.players = getSummaryPlayers(summary);
  initNetwork(session);
  displayModeMenu(summary);
}

async function init() {
  const params = new URLSearchParams(location.search);
  if (params.get('launch') !== '1') {
    window.location.replace('/fasttrack/lobby-simple.html?game=house-of-cards');
    return;
  }
  setStatus('Loading 3D card physics…');
  try {
    physics = await HousePhysics.create(canvas, {
      onSettled: onCardSettled,
      onDisturbed: onCardDisturbed,
      onStabilityChanged: onCardStabilityChanged,
      onCardFell,
      onCardLost,
    });
  } catch (error) {
    console.error('[House of Cards] physics initialization failed:', error);
    setStatus('The 3D physics engine could not load. Check your internet connection and refresh.');
    return;
  }
  const loadingNote = $('load-note'); if (loadingNote) loadingNote.remove();
  bindEvents();
  if (!window.KGGameSetup || typeof window.KGGameSetup.consumeRuntime !== 'function') {
    window.location.replace('/fasttrack/lobby-simple.html?game=house-of-cards');
    return;
  }
  window.KGGameSetup.consumeRuntime(GAME_ID, {
    onSolo: startFromRuntime,
    onMultiplayer: startFromSession,
    onMissing: () => window.location.replace('/fasttrack/lobby-simple.html?game=house-of-cards'),
    onMultiplayerTimeout: () => window.location.replace('/fasttrack/lobby-simple.html?game=house-of-cards'),
  });
}

init();
