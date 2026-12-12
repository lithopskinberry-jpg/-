// ===== ui.js =====
// ターゲット処理・描画・詳細パネル・ツールチップ・ログ・ユーティリティ・イベント初期化

// ===== TARGET CLICKING =====
function onClickTarget(target) {
  if (G.phase === 'multi-targeting') {
    // 複数ターゲット選択モード（宣言 target.count > 1。c82ウィリー・ウィンキー）
    if (!G.multiTargetStore || target.type !== 'unit') return;
    const store = G.multiTargetStore;
    const alreadyIdx = store.selected.findIndex(t => t.card === target.card);
    if (alreadyIdx >= 0) {
      // 選択解除
      store.selected.splice(alreadyIdx, 1);
    } else if (store.selected.length < store.needed) {
      store.selected.push(target);
    }
    // 選択数に応じてプロンプト更新
    const remaining = store.needed - store.selected.length;
    document.getElementById('ctrl-status').textContent =
      remaining > 0
        ? `敵ユニットを最大${store.needed}体選択中（あと${remaining}体可）`
        : `${store.selected.length}体選択済み（決定を押してください）`;
    renderAll();
  } else if (G.phase === 'targeting') {
    if (G.targetingMode) {
      executePlayCard(G.player, G.targetingMode.handIdx, target);
    }
  } else if (G.phase === 'hero-targeting') {
    executeSigil(target);
  } else if (G.phase === 'attack-select') {
    playerAttackTarget(target);
  }
}

// ===== DRAG ATTACK（ドラッグで攻撃対象を選ぶ。タップ選択と併用） =====
// 座標はすべて clientX/clientY と getBoundingClientRect のビューポート座標で統一する。
// SVGオーバーレイは position:fixed で viewBox を付けないため、
// ユーザー単位＝CSSピクセルとなり、拡大縮小・スクロール・回転でも線がずれない。
const DRAG_ATTACK_THRESHOLD = 10; // px。これ未満の移動はタップとして扱う
let _dragAttack = null; // {pointerId, uid, startX, startY, active, hoverEl, hoverTarget}
let _dragAttackSuppressClickUntil = 0;
let _dragAttackClickGuardInstalled = false;

// --- 純粋関数（Nodeテスト対象） ---
function dragAttackIsDrag(dx, dy, threshold) {
  const t = threshold == null ? DRAG_ATTACK_THRESHOLD : threshold;
  return dx * dx + dy * dy >= t * t;
}
function dragAttackPointInRect(x, y, rect, pad) {
  const p = pad == null ? 6 : pad;
  return x >= rect.left - p && x <= rect.right + p && y >= rect.top - p && y <= rect.bottom + p;
}
// candidates: [{rect, ...}] から点を含むものを返す。重なったら面積の小さい方を優先
function dragAttackHitTest(candidates, x, y) {
  let best = null, bestArea = Infinity;
  for (const c of candidates) {
    if (dragAttackPointInRect(x, y, c.rect)) {
      const area = c.rect.width * c.rect.height;
      if (area < bestArea) { best = c; bestArea = area; }
    }
  }
  return best;
}
function dragAttackRectCenter(rect) {
  return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
}
function dragAttackCanStart(card) {
  return !!(G.isPlayerTurn && !G.gameOver &&
    (G.phase === 'main' || G.phase === 'attack-select') &&
    card && card.type === 'ユニット' && !card.sleeping && !card.hasAttacked);
}
// info: {type:'face'} または {type:'unit', defVal, defHp, atkHp, lethal}
function dragAttackPreviewText(atkVal, info) {
  if (info.type === 'face') return `本体に ${atkVal} ダメージ`;
  let s = `与ダメージ ${atkVal} ／ 反撃 ${info.defVal}`;
  if (info.lethal) s += '（撃破）';
  else if (info.atkHp != null && info.defVal >= info.atkHp) s += '（返り討ち注意）';
  return s;
}

// --- DOM ---
function ensureDragAttackOverlay() {
  let svg = document.getElementById('drag-attack-overlay');
  if (svg) return svg;
  const NS = 'http://www.w3.org/2000/svg';
  svg = document.createElementNS(NS, 'svg');
  svg.id = 'drag-attack-overlay';
  const mk = (tag, attrs) => {
    const el = document.createElementNS(NS, tag);
    for (const k in attrs) el.setAttribute(k, attrs[k]);
    svg.appendChild(el);
    return el;
  };
  mk('line', { id: 'drag-attack-line-glow', stroke: 'rgba(80,180,255,0.45)', 'stroke-width': 11, 'stroke-linecap': 'round' });
  mk('line', { id: 'drag-attack-line', stroke: '#cdefff', 'stroke-width': 3.5, 'stroke-linecap': 'round' });
  mk('circle', { id: 'drag-attack-origin', r: 7, fill: 'rgba(127,212,255,0.9)' });
  mk('circle', { id: 'drag-attack-tip', r: 11, fill: 'none', stroke: '#7fd4ff', 'stroke-width': 3 });
  document.body.appendChild(svg);
  const prev = document.createElement('div');
  prev.id = 'drag-attack-preview';
  document.body.appendChild(prev);
  return svg;
}

function installDragAttackClickGuard() {
  if (_dragAttackClickGuardInstalled) return;
  _dragAttackClickGuardInstalled = true;
  // ドラッグ直後に発火する click（タップ選択の誤発動）を握りつぶす
  document.addEventListener('click', (e) => {
    if (Date.now() < _dragAttackSuppressClickUntil) {
      e.stopPropagation();
      e.preventDefault();
    }
  }, true);
}

function attachDragAttack(cardEl, idx) {
  cardEl.addEventListener('pointerdown', (e) => {
    if (e.button != null && e.button !== 0) return;
    const unit = G.player.field[idx];
    if (!dragAttackCanStart(unit)) return;
    installDragAttackClickGuard();
    _dragAttack = {
      pointerId: e.pointerId, uid: unit.uid,
      startX: e.clientX, startY: e.clientY,
      active: false, hoverEl: null, hoverTarget: null,
    };
    window.addEventListener('pointermove', onDragAttackMove, { passive: false });
    window.addEventListener('pointerup', onDragAttackUp);
    window.addEventListener('pointercancel', onDragAttackCancel);
  });
}

function removeDragAttackListeners() {
  window.removeEventListener('pointermove', onDragAttackMove);
  window.removeEventListener('pointerup', onDragAttackUp);
  window.removeEventListener('pointercancel', onDragAttackCancel);
}

function hideDragAttackOverlay() {
  const svg = document.getElementById('drag-attack-overlay');
  if (svg) svg.style.display = 'none';
  const prev = document.getElementById('drag-attack-preview');
  if (prev) prev.style.display = 'none';
  if (_dragAttack && _dragAttack.hoverEl) _dragAttack.hoverEl.classList.remove('drag-hover');
}

function collectDragAttackCandidates() {
  // 既存タップ選択で .targetable が付いた要素だけを対象にする（守護ルール等をそのまま継承）
  const list = [];
  const ef = document.getElementById('enemy-field');
  if (ef) {
    [...ef.children].forEach((el, i) => {
      const card = G.enemy.field[i];
      if (card && el.classList.contains('targetable')) {
        list.push({ el, rect: el.getBoundingClientRect(), target: { type: 'unit', card } });
      }
    });
  }
  const ep = document.getElementById('enemy-portrait');
  if (ep && ep.classList.contains('targetable')) {
    list.push({ el: ep, rect: ep.getBoundingClientRect(), target: { type: 'face' } });
  }
  return list;
}

function updateDragAttack(e) {
  const d = _dragAttack;
  if (!d || !d.active) return;
  const idx = G.player.field.findIndex(c => c.uid === d.uid);
  const attacker = G.player.field[idx];
  if (!attacker) { abortDragAttack(); return; }

  // 攻撃元ユニットの中心（再描画後の要素から毎回測る）
  let origin = { x: d.startX, y: d.startY };
  const pf = document.getElementById('player-field');
  const atkEl = pf && pf.children[idx];
  if (atkEl) origin = dragAttackRectCenter(atkEl.getBoundingClientRect());

  const svg = ensureDragAttackOverlay();
  svg.style.display = 'block';
  const setLine = (id) => {
    const line = document.getElementById(id);
    line.setAttribute('x1', origin.x); line.setAttribute('y1', origin.y);
    line.setAttribute('x2', e.clientX); line.setAttribute('y2', e.clientY);
  };
  setLine('drag-attack-line-glow');
  setLine('drag-attack-line');
  const oc = document.getElementById('drag-attack-origin');
  oc.setAttribute('cx', origin.x); oc.setAttribute('cy', origin.y);
  const tip = document.getElementById('drag-attack-tip');
  tip.setAttribute('cx', e.clientX); tip.setAttribute('cy', e.clientY);

  const hit = dragAttackHitTest(collectDragAttackCandidates(), e.clientX, e.clientY);
  const hitEl = hit ? hit.el : null;
  if (d.hoverEl !== hitEl) {
    if (d.hoverEl) d.hoverEl.classList.remove('drag-hover');
    if (hitEl) hitEl.classList.add('drag-hover');
    d.hoverEl = hitEl;
  }
  d.hoverTarget = hit ? hit.target : null;

  const prev = document.getElementById('drag-attack-preview');
  if (hit) {
    const atkVal = displayAtk(attacker, G.player);
    let info;
    if (hit.target.type === 'face') {
      info = { type: 'face' };
    } else {
      const def = hit.target.card;
      info = {
        type: 'unit',
        defVal: displayAtk(def, G.enemy),
        defHp: displayHp(def, G.enemy),
        atkHp: displayHp(attacker, G.player),
        lethal: attacker.keyword?.includes('必殺') || displayHp(def, G.enemy) <= atkVal,
      };
    }
    prev.textContent = dragAttackPreviewText(atkVal, info);
    prev.style.display = 'block';
    const px = Math.max(80, Math.min(window.innerWidth - 80, e.clientX));
    prev.style.left = px + 'px';
    prev.style.top = e.clientY + 'px';
  } else {
    prev.style.display = 'none';
  }
}

function onDragAttackMove(e) {
  const d = _dragAttack;
  if (!d || e.pointerId !== d.pointerId) return;
  if (!d.active) {
    if (!dragAttackIsDrag(e.clientX - d.startX, e.clientY - d.startY)) return;
    // ドラッグ開始：タップ選択と同じ状態（attack-select）に入って対象を光らせる
    const idx = G.player.field.findIndex(c => c.uid === d.uid);
    const unit = G.player.field[idx];
    if (!dragAttackCanStart(unit)) { abortDragAttack(); return; }
    d.active = true;
    G.selectedCard = { source: 'field', idx };
    G.phase = 'attack-select';
    showAttackCancelBar(unit.name);
    renderAll();
    setStatus(`「${unit.name}」の攻撃対象へドラッグ`);
  }
  e.preventDefault();
  if (G.phase !== 'attack-select') { abortDragAttack(); return; }
  updateDragAttack(e);
}

function abortDragAttack() {
  // 外部要因で状態が変わった場合の後始末のみ（盤面状態には触らない）
  hideDragAttackOverlay();
  removeDragAttackListeners();
  _dragAttack = null;
}

function finishDragAttack(commit) {
  const d = _dragAttack;
  hideDragAttackOverlay();
  removeDragAttackListeners();
  _dragAttack = null;
  if (!d || !d.active) return; // タップ：従来の click に任せる
  _dragAttackSuppressClickUntil = Date.now() + 400;
  if (commit && d.hoverTarget) {
    // 既存の攻撃経路（AI戦・オンライン sendAction 含む）をそのまま使う
    playerAttackTarget(d.hoverTarget);
  } else {
    // キャンセル（攻撃キャンセルボタンと同じ後始末）
    G.selectedCard = null;
    G.phase = 'main';
    const bar = document.getElementById('card-confirm-bar');
    bar.classList.remove('active');
    document.getElementById('confirm-play-btn').style.display = '';
    document.getElementById('confirm-cancel-btn').textContent = 'キャンセル';
    showCardDetail(null);
    setStatus('カードを選択してください');
    renderAll();
  }
}

function onDragAttackUp(e) {
  const d = _dragAttack;
  if (!d || e.pointerId !== d.pointerId) return;
  if (d.active) updateDragAttack(e); // 離した位置で最終判定
  finishDragAttack(true);
}

function onDragAttackCancel(e) {
  const d = _dragAttack;
  if (!d || e.pointerId !== d.pointerId) return;
  finishDragAttack(false);
}

// ===== DRAG PLAY（手札ドラッグで召喚・使用。タップ選択と併用） =====
// 対象なしカードは盤面エリアへドラッグして離すと使用、対象選択カードは
// 既存の対象選択状態（targeting / multi-targeting）に入って対象候補を光らせ、
// 対象の上で離すと既存の executePlayCard をそのまま呼ぶ。
// 座標はドラッグ攻撃と同じく clientX/clientY と getBoundingClientRect の
// ビューポート座標に統一する。手札の横スクロールとは touch-action: pan-x と
// 「上方向に一定以上引いたときだけ開始」で切り分ける。
const DRAG_PLAY_UP_THRESHOLD = 24; // px。上方向にこれ以上引くとドラッグ開始
let _dragPlay = null;

// --- 純粋関数（Nodeテスト対象） ---
// 上方向ドラッグか（横スクロールと切り分けるため、横移動が大きすぎる場合は開始しない）
function dragPlayIsUpDrag(dx, dy) {
  return dy <= -DRAG_PLAY_UP_THRESHOLD && -dy >= Math.abs(dx);
}
function dragPlayInDropZone(x, y, rect) {
  return !!rect && x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
}
// 'play'=対象なし（盤面へ落とす） / 'target'=単体対象 / 'multi'=複数対象（c82等）
function dragPlayMode(card) {
  if (!needsTarget(card)) return 'play';
  const chooseEff = getChooseEffect(card);
  if (chooseEff && (chooseEff.target.count || 1) > 1) return 'multi';
  return 'target';
}
// フェーズを除く使用可否（既存の確認バー showCardConfirm と同じ判定）
function dragPlayStillPlayable(card) {
  if (!card) return false;
  if (effectiveCost(card) > G.player.mana) return false;
  if ((card.type === 'ユニット' || card.type === '陣地') && G.player.field.length >= 5) return false;
  const chooseEff = getChooseEffect(card);
  if (chooseEff && (chooseEff.target.skipIfNoCandidate || chooseEff.target.requireCandidate) &&
      declaredTargetCandidates(chooseEff).length === 0) return false;
  return true;
}
function dragPlayCanStart(card) {
  return !!(G.isPlayerTurn && !G.gameOver && G.phase === 'main' && dragPlayStillPlayable(card));
}
// 離したときの判定: 'execute'=使用 / 'handoff'=複数対象の既存UIへ引き継ぎ / 'cancel'
function dragPlayCommitDecision(mode, inZone, hasHover, candidateCount) {
  if (mode === 'play') return inZone ? 'execute' : 'cancel';
  if (!hasHover) return 'cancel';
  if (mode === 'multi') return candidateCount <= 1 ? 'execute' : 'handoff';
  return 'execute';
}

// --- DOM ---
function attachDragPlay(cardEl, idx) {
  cardEl.addEventListener('pointerdown', (e) => {
    if (e.button != null && e.button !== 0) return;
    const card = G.player.hand[idx];
    if (!dragPlayCanStart(card)) return;
    installDragAttackClickGuard();
    const rect = cardEl.getBoundingClientRect();
    _dragPlay = {
      pointerId: e.pointerId, uid: card.uid, handIdx: idx,
      startX: e.clientX, startY: e.clientY,
      grabDX: e.clientX - rect.left, grabDY: e.clientY - rect.top,
      width: rect.width, height: rect.height,
      active: false, mode: null, hoverEl: null, hoverTarget: null, inZone: false,
      ghost: cardEl.cloneNode(true), sourceEl: null,
    };
    window.addEventListener('pointermove', onDragPlayMove, { passive: false });
    window.addEventListener('pointerup', onDragPlayUp);
    window.addEventListener('pointercancel', onDragPlayCancel);
  });
}

function removeDragPlayListeners() {
  window.removeEventListener('pointermove', onDragPlayMove);
  window.removeEventListener('pointerup', onDragPlayUp);
  window.removeEventListener('pointercancel', onDragPlayCancel);
}

function dragPlayHandIdx(d) {
  if (d.uid != null) {
    const i = G.player.hand.findIndex(c => c.uid === d.uid);
    if (i >= 0) return i;
  }
  return d.handIdx;
}

function ensureDragPlayLabel() {
  let label = document.getElementById('drag-play-label');
  if (!label) {
    label = document.createElement('div');
    label.id = 'drag-play-label';
    document.body.appendChild(label);
  }
  return label;
}

// 盤面エリア（手札より上）を使用確定ゾーンとする
function dragPlayDropZoneRect() {
  const board = document.getElementById('board');
  const hand = document.getElementById('player-hand');
  if (!board || !hand) return null;
  const b = board.getBoundingClientRect();
  const h = hand.getBoundingClientRect();
  return { left: b.left, right: b.right, top: b.top, bottom: h.top, width: b.width, height: h.top - b.top };
}

// 既存タップ選択で .targetable が付いた要素だけを対象にする（対象判定をそのまま継承）
function collectDragPlayCandidates() {
  const list = [];
  [['player-field', G.player, true], ['enemy-field', G.enemy, false]].forEach(([elId, pl, isAlly]) => {
    const fieldEl = document.getElementById(elId);
    if (!fieldEl) return;
    [...fieldEl.children].forEach((el, i) => {
      const card = pl.field[i];
      if (card && el.classList.contains('targetable')) {
        list.push({ el, rect: el.getBoundingClientRect(), target: { type: 'unit', card, isAlly } });
      }
    });
  });
  [['enemy-portrait', 'enemy'], ['player-portrait', 'player']].forEach(([elId, owner]) => {
    const el = document.getElementById(elId);
    if (el && el.classList.contains('targetable')) {
      list.push({ el, rect: el.getBoundingClientRect(), target: { type: 'face', owner } });
    }
  });
  return list;
}

function startDragPlay(d, card, handIdx) {
  d.active = true;
  d.mode = dragPlayMode(card);
  G.selectedCard = { source: 'hand', idx: handIdx };
  document.getElementById('card-confirm-bar').classList.remove('active');
  if (d.mode === 'target') {
    G.phase = 'targeting';
    G.targetingMode = { card, handIdx };
    updateTargetPrompt(card);
  } else if (d.mode === 'multi') {
    const chooseEff = getChooseEffect(card);
    G.phase = 'multi-targeting';
    G.multiTargetStore = { card, handIdx, needed: chooseEff.target.count, selected: [] };
    setStatus(`対象へドラッグ（最大${chooseEff.target.count}体・${card.name}）`);
  } else {
    setStatus(`「${card.name}」を盤面へドラッグ`);
  }
  renderAll();

  // ゴースト（指に追従するカードの複製）と元の手札位置の空き表示
  const ghost = d.ghost;
  ghost.removeAttribute('id');
  ghost.classList.remove('selected');
  ghost.classList.add('drag-play-ghost');
  ghost.style.width = d.width + 'px';
  ghost.style.height = d.height + 'px';
  document.body.appendChild(ghost);
  const handEl = document.getElementById('player-hand');
  d.sourceEl = handEl && handEl.children[handIdx];
  if (d.sourceEl) d.sourceEl.classList.add('drag-play-source');
  if (d.mode === 'play') {
    ['player-field', 'enemy-field'].forEach(id => {
      const el = document.getElementById(id);
      if (el) el.classList.add('drag-drop-zone');
    });
  }
}

function updateDragPlay(e) {
  const d = _dragPlay;
  if (!d || !d.active) return;
  d.ghost.style.left = (e.clientX - d.grabDX) + 'px';
  d.ghost.style.top = (e.clientY - d.grabDY) + 'px';

  const label = ensureDragPlayLabel();
  label.style.display = 'block';
  label.style.left = Math.max(80, Math.min(window.innerWidth - 80, e.clientX)) + 'px';
  label.style.top = (e.clientY - d.grabDY) + 'px';

  if (d.mode === 'play') {
    d.inZone = dragPlayInDropZone(e.clientX, e.clientY, dragPlayDropZoneRect());
    ['player-field', 'enemy-field'].forEach(id => {
      const el = document.getElementById(id);
      if (el) el.classList.toggle('drag-drop-ready', d.inZone);
    });
    d.ghost.classList.toggle('ready', d.inZone);
    label.textContent = d.inZone ? '離して召喚・使用' : '盤面へドラッグ';
  } else {
    const hit = dragAttackHitTest(collectDragPlayCandidates(), e.clientX, e.clientY);
    const hitEl = hit ? hit.el : null;
    if (d.hoverEl !== hitEl) {
      if (d.hoverEl) d.hoverEl.classList.remove('drag-hover');
      if (hitEl) hitEl.classList.add('drag-hover');
      d.hoverEl = hitEl;
    }
    d.hoverTarget = hit ? hit.target : null;
    d.ghost.classList.toggle('ready', !!hit);
    label.textContent = hit
      ? (d.mode === 'multi' ? '離して選択' : '離して使用')
      : '対象へドラッグ';
  }
}

function cleanupDragPlayVisuals(d) {
  if (!d) return;
  if (d.ghost && d.ghost.parentNode) d.ghost.parentNode.removeChild(d.ghost);
  if (d.sourceEl) d.sourceEl.classList.remove('drag-play-source');
  if (d.hoverEl) d.hoverEl.classList.remove('drag-hover');
  ['player-field', 'enemy-field'].forEach(id => {
    const el = document.getElementById(id);
    if (el) { el.classList.remove('drag-drop-zone'); el.classList.remove('drag-drop-ready'); }
  });
  const label = document.getElementById('drag-play-label');
  if (label) label.style.display = 'none';
}

function onDragPlayMove(e) {
  const d = _dragPlay;
  if (!d || e.pointerId !== d.pointerId) return;
  if (!d.active) {
    const dx = e.clientX - d.startX, dy = e.clientY - d.startY;
    if (!dragPlayIsUpDrag(dx, dy)) {
      // 横方向が優勢なら手札スクロール／タップに任せて追跡をやめる
      if (dragAttackIsDrag(dx, dy) && Math.abs(dx) > Math.abs(dy)) abortDragPlay();
      return;
    }
    const handIdx = dragPlayHandIdx(d);
    const card = G.player.hand[handIdx];
    if (!dragPlayCanStart(card)) { abortDragPlay(); return; }
    d.handIdx = handIdx;
    startDragPlay(d, card, handIdx);
  }
  e.preventDefault();
  const expectedPhase = d.mode === 'target' ? 'targeting' : d.mode === 'multi' ? 'multi-targeting' : 'main';
  if (G.phase !== expectedPhase) { abortDragPlay(); return; }
  updateDragPlay(e);
}

function abortDragPlay() {
  // 外部要因で状態が変わった場合の後始末のみ（盤面状態には触らない）
  cleanupDragPlayVisuals(_dragPlay);
  removeDragPlayListeners();
  _dragPlay = null;
}

function finishDragPlay(commit) {
  const d = _dragPlay;
  removeDragPlayListeners();
  _dragPlay = null;
  if (!d || !d.active) return; // タップ：従来の click に任せる
  _dragAttackSuppressClickUntil = Date.now() + 400;
  if (commit) updateDragPlay(d.lastEvent || { clientX: d.startX, clientY: d.startY });
  cleanupDragPlayVisuals(d);

  const handIdx = dragPlayHandIdx(d);
  const card = G.player.hand[handIdx];
  const candidateCount = d.mode === 'multi'
    ? G.enemy.field.filter(c => c.type === 'ユニット').length : 0;
  const decision = commit && dragPlayStillPlayable(card)
    ? dragPlayCommitDecision(d.mode, d.inZone, !!d.hoverTarget, candidateCount)
    : 'cancel';

  if (decision === 'execute') {
    document.getElementById('card-confirm-bar').classList.remove('active');
    // 既存のカード使用経路（AI戦・オンライン sendAction 含む）をそのまま使う
    executePlayCard(G.player, handIdx, d.mode === 'play' ? null : d.hoverTarget);
  } else if (decision === 'handoff') {
    // 複数対象（c82等）：1体目をドラッグで選び、残りは既存の選択UIに引き継ぐ
    const store = G.multiTargetStore;
    store.selected = [d.hoverTarget];
    const remaining = store.needed - store.selected.length;
    document.getElementById('ctrl-status').textContent =
      `敵ユニットを最大${store.needed}体選択中（あと${remaining}体可）`;
    setConfirmMultiVisible(true);
    ['btn-confirm-multi', 'btn-confirm-multi-prompt'].forEach(id => {
      const btn = document.getElementById(id);
      if (btn) btn.onclick = () => confirmMultiTarget();
    });
    renderAll();
  } else {
    // キャンセル：手札に戻し、タップ選択時と同じ状態（詳細＋確認バー）に戻す
    G.targetingMode = null;
    G.multiTargetStore = null;
    setConfirmMultiVisible(false);
    clearTargetPrompt();
    G.phase = 'main';
    if (card) {
      G.selectedCard = { source: 'hand', idx: handIdx };
      showCardDetail(card, G.player);
      renderAll();
      showCardConfirm(handIdx);
    } else {
      G.selectedCard = null;
      renderAll();
    }
  }
}

function onDragPlayUp(e) {
  const d = _dragPlay;
  if (!d || e.pointerId !== d.pointerId) return;
  d.lastEvent = e;
  finishDragPlay(true);
}

function onDragPlayCancel(e) {
  const d = _dragPlay;
  if (!d || e.pointerId !== d.pointerId) return;
  finishDragPlay(false);
}

// ===== RENDER =====
function renderAll() {
  if (!G.player) return;

  // HUD
  document.getElementById('hud-turn').textContent = `ターン ${G.turn}`;
  document.getElementById('hud-phase').textContent = G.isPlayerTurn ? 'あなたのターン' : 'AIのターン';

  // Player info
  const pHpEl = document.getElementById('player-hp');
  pHpEl.textContent = G.player.hp;
  pHpEl.className = 'info-hp' + (G.player.hp <= 8 ? ' low' : '');

  const eHpEl = document.getElementById('enemy-hp');
  eHpEl.textContent = G.enemy.hp;
  eHpEl.className = 'info-hp' + (G.enemy.hp <= 8 ? ' low' : '');

  document.getElementById('enemy-mana-text').textContent = `マナ ${G.enemy.mana}/${G.enemy.maxMana}`;

  // AIシジルバッジ（アイコン＋名前のみ）
  const ehp = G.enemy.sigil;
  const badge = document.getElementById('enemy-sigil-badge');
  if (badge && ehp) badge.textContent = `${ehp.icon} ${ehp.name}`;

  // Mana gems
  const gemsEl = document.getElementById('player-mana-gems');
  gemsEl.innerHTML = '';
  for (let i = 0; i < G.player.maxMana; i++) {
    const gem = document.createElement('div');
    gem.className = 'mana-gem' + (i < G.player.mana ? '' : ' empty');
    gemsEl.appendChild(gem);
  }
  document.getElementById('player-mana-text').textContent = `${G.player.mana}/${G.player.maxMana}`;

  // Deck counts
  document.getElementById('player-deck-count').textContent = G.player.deck.length;
  document.getElementById('enemy-deck-count').textContent = G.enemy.deck.length;

  // Fields
  renderField('player-field', G.player.field, true);
  renderField('enemy-field', G.enemy.field, false);

  // Hands
  renderHand();

  // Enemy hand (backs)
  const eh = document.getElementById('enemy-hand');
  eh.innerHTML = '';
  for (let i = 0; i < G.enemy.hand.length; i++) {
    const back = document.createElement('div');
    back.className = 'enemy-card-back';
    back.textContent = '🂠';
    eh.appendChild(back);
  }

  // Controls
  const hpBtn = document.getElementById('btn-sigil');
  const sigilRemain = G.player.sigilMaxUse - G.player.sigilUseCount;
  const sigilCountTxt = G.player.sigilMaxUse > 1 ? `残${sigilRemain}/${G.player.sigilMaxUse}` : '';
  const displaySigil = G.player.sigil || selectedSigil;
  hpBtn.innerHTML = `<span style="font-size:1rem">${displaySigil.icon}</span><span>${displaySigil.name}</span>${sigilCountTxt ? `<span style="font-size:0.6rem;color:var(--text2)">${sigilCountTxt}</span>` : ''}`;
  hpBtn.className = 'ctrl-sigil' + (G.player.sigilUseCount >= G.player.sigilMaxUse || G.player.mana < getSigilCost() ? ' used' : '');
  // discard中はターン終了不可
  const endBtn = document.getElementById('btn-end-turn');
  if (endBtn) endBtn.disabled = !G.isPlayerTurn || G.phase === 'discard' || G.gameOver;

  // Portrait targetable
  const pPortrait = document.getElementById('player-portrait');
  const ePortrait = document.getElementById('enemy-portrait');
  pPortrait.classList.remove('targetable');
  ePortrait.classList.remove('targetable');

  if (G.isPlayerTurn && (G.phase === 'attack-select' || G.phase === 'hero-targeting' || G.phase === 'targeting')) {
    const hasGuard = G.enemy.field.some(c => c.type === 'ユニット' && c.keyword && c.keyword.includes('守護'));
    const attackerIsHidden = G.selectedCard?.source === 'field' && G.player.field[G.selectedCard?.idx]?.keyword?.includes('隠密');
    const isHealSpell = G.targetingMode?.card && isDeclaredHealChoose(G.targetingMode.card);

    if (G.phase === 'attack-select') {
      if (!hasGuard || attackerIsHidden) ePortrait.classList.add('targetable');
    } else if (G.phase === 'hero-targeting') {
      ePortrait.classList.add('targetable');
      if ((G.player.sigil || selectedSigil).id === 'heal') pPortrait.classList.add('targetable');
    } else if (G.phase === 'targeting' && isHealSpell) {
      // Both portraits targetable for heal spells
      pPortrait.classList.add('targetable');
      ePortrait.classList.add('targetable');
    } else if (G.phase === 'targeting') {
      const chooseEffect = G.targetingMode?.card ? getChooseEffect(G.targetingMode.card) : null;
      if (chooseEffect) {
        // 宣言駆動：本体も対象にできる効果だけ肖像を光らせる
        if (chooseEffect.target.zone === 'faceOrUnit' || chooseEffect.target.zone === 'face') {
          if (chooseEffect.target.side !== 'ally') ePortrait.classList.add('targetable');
          if (chooseEffect.target.side !== 'enemy') pPortrait.classList.add('targetable');
        }
      } else {
        const eff = G.targetingMode?.card?.effect || '';
        if (eff.includes('相手') || eff.includes('プレイヤー一人')) ePortrait.classList.add('targetable');
      }
    }
  }

  ePortrait.onclick = () => {
    if (G.phase === 'attack-select') onClickTarget({type:'face'});
    else if (G.phase === 'hero-targeting') onClickTarget({type:'face'});
    else if (G.phase === 'targeting') onClickTarget({type:'face', owner: 'enemy'});
  };

  pPortrait.onclick = () => {
    if (G.phase === 'hero-targeting' && (G.player.sigil || selectedSigil).id === 'heal') onClickTarget({type:'ally'});
    else if (G.phase === 'targeting') onClickTarget({type:'face', owner: 'player'});
  };
}

function renderField(elId, field, isPlayer) {
  const el = document.getElementById(elId);
  el.innerHTML = '';

  const inAttackSelect = G.isPlayerTurn && G.phase === 'attack-select';
  const inTargeting = G.isPlayerTurn && (G.phase === 'targeting' || G.phase === 'hero-targeting');
  const inMultiTargeting = G.isPlayerTurn && G.phase === 'multi-targeting';

  field.forEach((card, idx) => {
    const cardEl = document.createElement('div');
    cardEl.className = 'game-card' + (card.type === '陣地' ? ' shrine' : '');
    if (card.uid) cardEl.dataset.uid = card.uid;

    const canAtk = isPlayer && G.isPlayerTurn && card.type === 'ユニット' && !card.sleeping && !card.hasAttacked;
    if (canAtk && G.phase === 'main') cardEl.classList.add('can-attack');
    if (isPlayer && G.selectedCard?.source === 'field' && G.selectedCard?.idx === idx) cardEl.classList.add('selected');
    if (card.sleeping && card.type === 'ユニット') cardEl.classList.add('exhausted');
    // 守護・障壁の視覚表示
    if (card.type === 'ユニット' && card.keyword?.includes('守護')) cardEl.classList.add('has-guard');
    if (card.type === 'ユニット' && card.keyword?.includes('障壁') && !card.shieldBroken) cardEl.classList.add('has-barrier');

    // 複数ターゲット選択モード（宣言 target.count > 1。c82ウィリー・ウィンキー）
    if (!isPlayer && inMultiTargeting && card.type === 'ユニット') {
      cardEl.classList.add('targetable');
      // 選択済みならselectedクラスを付与
      if (G.multiTargetStore?.selected.some(t => t.card === card)) {
        cardEl.classList.add('selected');
      }
      cardEl.onclick = () => onClickTarget({type:'unit', card, isAlly: false});
    }

    // Enemy units as targets（隠密は守護無視で任意攻撃可・アンタッチャブルではない）
    if (!isPlayer && inAttackSelect) {
      const hasGuard = field.some(c => c.type === 'ユニット' && c.keyword?.includes('守護'));
      const attackerIsHidden = G.selectedCard && G.player.field[G.selectedCard.idx]?.keyword?.includes('隠密');
      if (card.type === 'ユニット' && (!hasGuard || card.keyword?.includes('守護') || attackerIsHidden)) {
        cardEl.classList.add('targetable');
        cardEl.onclick = () => onClickTarget({type:'unit', card});
      }
    }

    // Spell/HP targeting
    if (inTargeting) {
      const mode = G.targetingMode?.card || (G.phase === 'hero-targeting' ? {effect: selectedSigil.desc} : null);
      if (mode) {
        const eff = mode.effect || '';
        const chooseEffect = G.targetingMode?.card ? getChooseEffect(G.targetingMode.card) : null;

        if (chooseEffect) {
          // 宣言駆動の対象選択：side/zone から対象可否を決める
          const side = chooseEffect.target.side;
          const sideOk = side === 'any' ? true : side === 'ally' ? isPlayer : !isPlayer;
          const zone = chooseEffect.target.zone;
          const zoneOk = zone === 'shrine' ? card.type === '陣地'
            : zone === 'unitOrShrine' ? (card.type === 'ユニット' || card.type === '陣地')
            : card.type === 'ユニット';
          if (sideOk && zoneOk) {
            cardEl.classList.add('targetable');
            cardEl.onclick = () => onClickTarget({type:'unit', card, isAlly: isPlayer});
          }
        } else {
          if (!isPlayer && card.type === 'ユニット') {
            if (eff.includes('敵ユニット一体') || eff.includes('ユニット一体') || eff.includes('ユニット一体または') || G.phase === 'hero-targeting') {
              cardEl.classList.add('targetable');
              cardEl.onclick = () => onClickTarget({type:'unit', card, isAlly: false});
            }
          }
          if (isPlayer && card.type === 'ユニット') {
            if (eff.includes('自ユニット一体') || G.phase === 'hero-targeting') {
              cardEl.classList.add('targetable');
              cardEl.onclick = () => onClickTarget({type:'unit', card, isAlly: true});
            }
          }
        }
      }
    }

    // ドラッグ攻撃（タップ選択と併用。攻撃可能な自ユニットのみ）
    if (isPlayer && dragAttackCanStart(card)) {
      cardEl.classList.add('drag-attacker');
      attachDragAttack(cardEl, idx);
    }

    // Click to select/attack (player) / show detail (enemy)
    if (isPlayer && G.phase === 'main') {
      // ユニットは攻撃選択へ、陣地は詳細表示のみ
      cardEl.onclick = () => playerSelectFieldUnit(idx);
    }
    // 敵カード：攻撃・ターゲット選択中でなければタップで詳細表示
    if (!isPlayer) {
      if (!cardEl.classList.contains('targetable')) {
        cardEl.onclick = () => showCardDetail(card, G.enemy);
      }
    }

    // Build content
    const pl = isPlayer ? G.player : G.enemy;

    if (card.type === 'ユニット') {
      const dAtk = isPlayer ? displayAtk(card, G.player) : displayAtk(card, G.enemy);
      const dHp  = isPlayer ? displayHp(card, G.player)  : displayHp(card, G.enemy);
      cardEl.innerHTML = `
        <div class="gc-cost ${effectiveCost(card) > (G.isPlayerTurn ? G.player.mana : G.enemy.mana) ? 'cant-pay' : ''}">${effectiveCost(card)}</div>
        <div class="gc-art"><img src="card/${card.id}.jpg" alt="${card.name}" onerror="this.parentElement.style.background='var(--bg3)'"></div>
        <div class="gc-stats"><span class="atk">${dAtk}</span><span class="hp-stat ${card.currentHp < card.hp ? 'hurt' : ''}">${dHp}</span></div>
      `;
    } else {
      // スペル・陣地：画像＋コストのみ（スタッツなし）
      const typeIcon = card.type === '陣地' ? '🏰' : '✨';
      cardEl.innerHTML = `
        <div class="gc-cost">${card.cost}</div>
        <div class="gc-art"><img src="card/${card.id}.jpg" alt="${card.name}" onerror="this.parentElement.innerHTML='<div style=\\'display:flex;align-items:center;justify-content:center;height:100%;font-size:1.4rem;\\'>${typeIcon}</div>'"></div>
      `;
    }

    addTooltip(cardEl, card);
    el.appendChild(cardEl);
  });
}

function renderHand() {
  const handEl = document.getElementById('player-hand');
  handEl.innerHTML = '';

  G.player.hand.forEach((card, idx) => {
    const cardEl = document.createElement('div');
    cardEl.className = 'game-card in-hand';
    const fieldFull = (card.type === 'ユニット' || card.type === '陣地') && G.player.field.length >= 5;
    const canPlay = effectiveCost(card) <= G.player.mana && G.isPlayerTurn && !fieldFull;
    if (canPlay) cardEl.classList.add('playable');
    if (G.selectedCard?.source === 'hand' && G.selectedCard?.idx === idx) cardEl.classList.add('selected');

    if (card.type === 'ユニット') {
      cardEl.innerHTML = `
        <div class="gc-cost ${!canPlay ? 'cant-pay' : ''}">${effectiveCost(card)}</div>
        <div class="gc-art"><img src="card/${card.id}.jpg" alt="${card.name}" onerror="this.parentElement.style.background='var(--bg3)'"></div>
        <div class="gc-stats"><span class="atk">${card.atk}</span><span class="hp-stat">${card.hp}</span></div>
      `;
    } else {
      const typeIcon = card.type === '陣地' ? '🏰' : '✨';
      cardEl.innerHTML = `
        <div class="gc-cost ${!canPlay ? 'cant-pay' : ''}">${effectiveCost(card)}</div>
        <div class="gc-art"><img src="card/${card.id}.jpg" alt="${card.name}" onerror="this.parentElement.innerHTML='<div style=\\'display:flex;align-items:center;justify-content:center;height:100%;font-size:1.4rem;\\'>${typeIcon}</div>'"></div>
      `;
    }

    if (G.phase === 'discard') {
      cardEl.classList.add('targetable');
      cardEl.onclick = () => {
        addLog(`「${card.name}」を捨てた`, 'damage');
        G.player.hand.splice(idx, 1);
        G.phase = 'main';
        G.discardMode = false;
        if (G.onlineMode && !G._applyingGuestAction) {
          if (Online.myRole === 'host') hostPushSnapshot();
          else sendAction({ type: 'discard', handIdx: idx });
        }
        renderAll();
      };
    } else if (G.isPlayerTurn) {
      cardEl.onclick = () => playerPlayCard(idx);
    }

    // 手札ドラッグで召喚・使用（タップ選択と併用。使用可能なカードのみ）
    if (dragPlayCanStart(card)) {
      cardEl.classList.add('drag-playable');
      attachDragPlay(cardEl, idx);
    }

    addTooltip(cardEl, card);
    handEl.appendChild(cardEl);
  });
}

// ===== デッキ構築 カード詳細モーダル =====
let _deckModalCard = null;  // モーダルで現在表示中のカード

// カード一覧タップ → モーダルを開く（左から呼ばれる）
function showDeckCardDetail(card) {
  if (!card) return;
  _deckModalCard = card;

  // 画像
  const img = document.getElementById('ddm-img');
  const fallback = document.getElementById('ddm-icon-fallback');
  img.style.display = 'block';
  img.src = `card/${card.id}.jpg`;
  img.alt = card.name;
  fallback.style.display = 'none';
  img.onerror = () => {
    img.style.display = 'none';
    fallback.style.display = 'flex';
    fallback.textContent = TYPE_ICON[card.type] || '🃏';
  };

  // アート背景
  const art = document.getElementById('ddm-art');
  if (card.type === '陣地') art.style.background = 'linear-gradient(135deg,#1a1535,#251545)';
  else if (card.type === 'スペル') art.style.background = 'linear-gradient(135deg,#0d1a35,#1a2a5a)';
  else art.style.background = 'var(--bg3)';

  // テキスト
  document.getElementById('ddm-cost').textContent = card.cost;
  document.getElementById('ddm-name').textContent = card.name;
  document.getElementById('ddm-type').textContent = card.type;
  document.getElementById('ddm-kw').textContent = card.keyword || '';
  document.getElementById('ddm-stats').textContent =
    card.type === 'ユニット' ? `ATK ${card.atk}  /  HP ${card.hp}` : '';
  const parts = [];
  if (card.trigger) parts.push(`◆${card.trigger}`);
  if (card.effect) parts.push(card.effect);
  document.getElementById('ddm-effect').textContent = parts.join('\n');

  // ボタン表示更新（追加可否・デッキ枚数）
  _updateDeckModalButtons();

  // モーダルを開く
  const modal = document.getElementById('deck-detail-modal');
  modal.style.display = 'flex';
}

// デッキリストタップ → モーダルを開く（右から呼ばれる、削除ボタンも表示）
function showDeckCardDetailFromList(card) {
  showDeckCardDetail(card);
  // 削除ボタンを必ず表示
  document.getElementById('ddm-remove-btn').style.display = 'flex';
}

function closeDeckDetailModal() {
  document.getElementById('deck-detail-modal').style.display = 'none';
  _deckModalCard = null;
}

// ボタンの有効/無効・メッセージを更新
function _updateDeckModalButtons() {
  if (!_deckModalCard) return;
  const card = _deckModalCard;
  const addBtn = document.getElementById('ddm-add-btn');
  const msg = document.getElementById('ddm-msg');
  const inDeck = playerDeck.filter(c => c.id === card.id).length;

  if (!canAddCard(card)) {
    addBtn.disabled = true;
    addBtn.style.opacity = '0.4';
    addBtn.style.cursor = 'not-allowed';
    msg.textContent = inDeck >= 2 ? `すでに${inDeck}枚入っています` : '追加上限に達しています';
  } else {
    addBtn.disabled = false;
    addBtn.style.opacity = '1';
    addBtn.style.cursor = 'pointer';
    msg.textContent = inDeck > 0 ? `現在${inDeck}枚入っています` : '';
  }
}

// モーダル内「＋ デッキに追加」
function deckModalAddCard() {
  if (!_deckModalCard || !canAddCard(_deckModalCard)) return;
  playerDeck.push({..._deckModalCard, uid: Math.random()});
  renderCardPool();
  renderDeckList();
  updateDeckCount();
  _updateDeckModalButtons();
}

// モーダル内「－ 取り外す」
function deckModalRemoveCard() {
  if (!_deckModalCard) return;
  const idx = playerDeck.findLastIndex(c => c.id === _deckModalCard.id);
  if (idx === -1) return;
  playerDeck.splice(idx, 1);
  renderCardPool();
  renderDeckList();
  updateDeckCount();
  _updateDeckModalButtons();
  // デッキから全部消えたら削除ボタンを隠す
  const inDeck = playerDeck.filter(c => c.id === _deckModalCard.id).length;
  if (inDeck === 0) document.getElementById('ddm-remove-btn').style.display = 'none';
}

// ===== CARD DETAIL PANEL =====
const TYPE_ICON = { 'ユニット':'⚔️', 'スペル':'✨', '陣地':'🏰' };
function showCardDetail(card, pl) {
  const panel = document.getElementById('card-detail-panel');
  if (!card) { panel.classList.add('hidden'); return; }
  panel.classList.remove('hidden');

  document.getElementById('cda-cost').textContent = card.cost;
  document.getElementById('cda-icon').textContent = TYPE_ICON[card.type] || '🃏';

  // typeに応じた背景色（artはimg専用エリア）
  const art = document.getElementById('cda-art');
  if (card.type === '陣地') art.style.background = 'linear-gradient(135deg,#1a1535,#251545)';
  else if (card.type === 'スペル') art.style.background = 'linear-gradient(135deg,#0d1a35,#1a2a5a)';
  else art.style.background = 'var(--bg3)';

  // 既存imgがあれば再利用、なければ作成
  let detailImg = art.querySelector('img.detail-img');
  if (!detailImg) {
    detailImg = document.createElement('img');
    detailImg.className = 'detail-img';
    detailImg.style.cssText = 'width:100%;height:100%;object-fit:cover;border-radius:4px;position:absolute;top:0;left:0;';
    art.appendChild(detailImg);
  }
  detailImg.src = `card/${card.id}.jpg`;
  detailImg.alt = card.name;
  detailImg.style.display = 'block';
  detailImg.onerror = () => { detailImg.style.display = 'none'; };

  document.getElementById('cdt-name').textContent = card.name;
  document.getElementById('cdt-type').textContent = card.type;
  document.getElementById('cdt-kw').textContent = card.keyword || '';

  if (card.type === 'ユニット') {
    const isOnField = (card.currentAtk !== undefined);
    let dAtk, dHp;
    if (isOnField && pl) {
      dAtk = displayAtk(card, pl);
      dHp  = displayHp(card, pl);
    } else {
      dAtk = card.atk;
      dHp  = card.hp;
    }
    document.getElementById('cdt-stats').textContent = `ATK ${dAtk}  /  HP ${dHp}`;
  } else {
    document.getElementById('cdt-stats').textContent = '';
  }

  const parts = [];
  if (card.trigger) parts.push(`◆${card.trigger}`);
  if (card.effect) parts.push(card.effect);
  document.getElementById('cdt-effect').textContent = parts.join('　');
}

// ===== TOOLTIP =====
let _ttCard = null;
function addTooltip(el, card) {
  // タッチデバイスではツールチップ不要（詳細パネルで代替）
  if (window.matchMedia('(pointer: coarse)').matches) return;

  const parts = [];
  if (card.keyword) parts.push(`[${card.keyword}]`);
  if (card.trigger) parts.push(`◆${card.trigger}`);
  if (card.effect) parts.push(card.effect);
  if (parts.length === 0) return;

  const tt = document.getElementById('tooltip');

  // PC: hover
  el.addEventListener('mouseenter', (e) => {
    _ttCard = card;
    tt.innerHTML = `<div class="tt-name">${card.name}</div><div class="tt-effect">${parts.join('<br>')}</div>`;
    tt.classList.add('active');
    moveTT(e);
  });
  el.addEventListener('mousemove', moveTT);
  el.addEventListener('mouseleave', () => { tt.classList.remove('active'); _ttCard = null; });
}

function moveTT(e) {
  const tt = document.getElementById('tooltip');
  let x = e.clientX + 12, y = e.clientY + 12;
  if (x + 210 > window.innerWidth) x = e.clientX - 220;
  if (y + 150 > window.innerHeight) y = e.clientY - 160;
  tt.style.left = x + 'px';
  tt.style.top = y + 'px';
}

// 画面タップでツールチップを消す
document.addEventListener('touchstart', (e) => {
  const tt = document.getElementById('tooltip');
  if (tt && tt.classList.contains('active')) {
    tt.classList.remove('active');
    _ttCard = null;
  }
}, {passive: true});

// ===== LOG =====
let logCount = 0;
const MINI_LOG_MAX = 3;

function addLog(msg, cls) {
  // 非表示の本体（データ保持）
  const log = document.getElementById('game-log');
  const entry = document.createElement('div');
  entry.className = 'log-entry' + (cls ? ` ${cls}` : '');
  entry.textContent = msg;
  log.appendChild(entry);

  // ドロワーにも追記（最新が上になるようprepend）
  const drawer = document.getElementById('log-drawer-body');
  if (drawer) {
    const de = document.createElement('div');
    de.className = 'log-entry' + (cls ? ` ${cls}` : '');
    de.textContent = msg;
    drawer.prepend(de);
  }

  // ミニログ更新（直近3行を常時表示）
  const mini = document.getElementById('mini-log');
  if (mini) {
    const me = document.createElement('div');
    me.className = 'mini-log-entry' + (cls ? ` ${cls}` : '');
    me.textContent = msg;
    mini.appendChild(me);
    while (mini.children.length > MINI_LOG_MAX) mini.removeChild(mini.firstChild);
  }

  // バッジ更新（ドロワーが閉じている時のみカウント）
  const drawerEl = document.getElementById('log-drawer');
  if (!drawerEl || !drawerEl.classList.contains('active')) {
    logCount++;
    const badge = document.getElementById('log-badge');
    if (badge) badge.textContent = logCount > 99 ? '99+' : logCount;
  }
}

function toggleLogDrawer() {
  const drawer = document.getElementById('log-drawer');
  drawer.classList.toggle('active');
  // ドロワーを開いたらバッジをリセット
  if (drawer.classList.contains('active')) {
    logCount = 0;
    const badge = document.getElementById('log-badge');
    if (badge) badge.textContent = '0';
  }
}

function setStatus(msg) {
  document.getElementById('ctrl-status').textContent = msg;
}

// ===== UTILS =====
function showScreen(id) {
  document.querySelectorAll('.screen').forEach(s => s.classList.remove('active'));
  document.getElementById('screen-' + id).classList.add('active');

  if (id === 'deck') initDeckBuild();
  if (id === 'hero') initHeroSelect();
  if (id === 'stats') { refreshSimDeckSelects(); updateSimDeckUI(); }
}

// ===== DECK STORAGE (storage layer - swap this function for app migration) =====
const STORAGE_KEY = 'dcg_saved_decks';

function storageSaveDecks(decks) {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(decks)); return true; }
  catch(e) { console.error('保存失敗:', e); return false; }
}

function storageLoadDecks() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch(e) { return {}; }
}

function saveCurrentDeck() {
  const name = document.getElementById('deck-name-input').value.trim();
  if (!name) { alert('デッキ名を入力してください'); return; }
  if (playerDeck.length !== 30) { alert('30枚のデッキが必要です'); return; }
  const decks = storageLoadDecks();
  decks[name] = playerDeck.map(c => c.id);
  if (storageSaveDecks(decks)) {
    refreshSavedDeckSelect();
    document.getElementById('deck-name-input').value = '';
    alert(`「${name}」を保存しました`);
  }
}

function loadSelectedDeck() {
  const sel = document.getElementById('saved-deck-select').value;
  if (!sel) return;
  const decks = storageLoadDecks();
  const ids = decks[sel];
  if (!ids) return;
  playerDeck = [];
  ids.forEach(id => {
    const card = ALL_CARDS.find(c => c.id === id);
    if (card) playerDeck.push({...card, uid: Math.random()});
  });
  renderCardPool();
  renderDeckList();
  updateDeckCount();
}

function deleteSelectedDeck() {
  const sel = document.getElementById('saved-deck-select').value;
  if (!sel) return;
  if (!confirm(`「${sel}」を削除しますか？`)) return;
  const decks = storageLoadDecks();
  delete decks[sel];
  storageSaveDecks(decks);
  refreshSavedDeckSelect();
}

function refreshSavedDeckSelect() {
  const sel = document.getElementById('saved-deck-select');
  const decks = storageLoadDecks();
  sel.innerHTML = '<option value="">── 保存済みデッキ ──</option>';
  Object.keys(decks).forEach(name => {
    const opt = document.createElement('option');
    opt.value = name;
    opt.textContent = name;
    sel.appendChild(opt);
  });
}


// ===== DECK EXPORT / IMPORT =====

function exportDecks() {
  const decks = storageLoadDecks();
  if (Object.keys(decks).length === 0) {
    alert('保存済みデッキがありません');
    return;
  }
  const json = JSON.stringify(decks, null, 2);
  document.getElementById('export-textarea').value = json;
  document.getElementById('modal-export').style.display = 'flex';
}

function importDecks() {
  document.getElementById('import-textarea').value = '';
  document.getElementById('import-error').textContent = '';
  document.getElementById('modal-import').style.display = 'flex';
}

function doImport() {
  const raw = document.getElementById('import-textarea').value.trim();
  const errEl = document.getElementById('import-error');
  if (!raw) { errEl.textContent = 'テキストを貼り付けてください'; return; }
  let parsed;
  try { parsed = JSON.parse(raw); }
  catch(e) { errEl.textContent = '形式エラー：正しいエクスポートデータを貼り付けてください'; return; }
  if (typeof parsed !== 'object' || Array.isArray(parsed)) {
    errEl.textContent = 'データ形式が不正です'; return;
  }
  // 既存デッキとマージ（同名は上書き）
  const existing = storageLoadDecks();
  const merged = { ...existing, ...parsed };
  storageSaveDecks(merged);
  refreshSavedDeckSelect();
  document.getElementById('modal-import').style.display = 'none';
  const count = Object.keys(parsed).length;
  alert(`${count}件のデッキをインポートしました`);
}

function copyExportText() {
  const ta = document.getElementById('export-textarea');
  ta.select();
  document.execCommand('copy');
  const btn = document.getElementById('btn-copy-export');
  btn.textContent = 'コピー済み ✓';
  setTimeout(() => btn.textContent = 'コピー', 2000);
}

// ===== MODE SELECT =====
function selectMode(mode) {
  if (mode === 'ai') {
    showScreen('hero');
  } else if (mode === 'online') {
    initOnlineMenu();
    showScreen('lobby');
  }
}

// ===== INIT EVENTS =====
document.addEventListener('DOMContentLoaded', () => {
  // ゲームボタン
  document.getElementById('btn-end-turn').onclick = () => {
    if (G.isPlayerTurn && !G.gameOver) endTurn();
  };
  const cancelTargetHandler = () => {
    G.phase = 'main';
    G.selectedCard = null;
    G.targetingMode = null;
    G.multiTargetStore = null;
    clearTargetPrompt();
    document.getElementById('card-confirm-bar').classList.remove('active');
    renderAll();
  };
  // 下部バー用と target-prompt 用の両方に同じ処理を付ける
  ['btn-cancel-target', 'btn-cancel-target-prompt'].forEach(id => {
    const btn = document.getElementById(id);
    if (btn) btn.onclick = cancelTargetHandler;
  });
  document.getElementById('btn-sigil').onclick = useSigil;
  document.getElementById('btn-restart').onclick = () => {
    document.getElementById('game-overlay').classList.remove('active');
    showScreen('title');
  };
  // デッキ保存ボタン
  document.getElementById('btn-save-deck')?.addEventListener('click', saveCurrentDeck);
  document.getElementById('btn-load-deck')?.addEventListener('click', loadSelectedDeck);
  document.getElementById('btn-delete-deck')?.addEventListener('click', deleteSelectedDeck);
  document.getElementById('btn-export-decks')?.addEventListener('click', exportDecks);
  document.getElementById('btn-import-decks')?.addEventListener('click', importDecks);
  // 初期画面はタイトル（screen-titleがactive初期値）
});
