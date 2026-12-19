// ===== ui.js =====
// ターゲット処理・描画・詳細パネル・ツールチップ・ログ・ユーティリティ・イベント初期化

// ===== TARGET CLICKING =====
function onClickTarget(target) {
  if (G.phase === 'wave-targeting') {
    // 崩壊の波動：両盤面のユニット・陣地をトグル選択（合計完全一致で決定可）
    toggleWaveTarget(target);
  } else if (G.phase === 'multi-targeting') {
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
      // 配置してから対象選択したカードは、選んだ枠に置かれる
      executePlayCard(G.player, G.targetingMode.handIdx, target, G.targetingMode.slot);
    }
  } else if (G.phase === 'hero-targeting') {
    executeSigil(target);
  } else if (G.phase === 'attack-select') {
    playerAttackTarget(target);
  }
}

// ===== 長押しで詳細表示 =====
// 対象選択中でも、対象を長押しすれば選択せずに詳細を見られる。
// 長押し成立後のclickは抑止して、指を離したときに選択へ化けないようにする。
const LONG_PRESS_MS = 450;
function attachLongPressDetail(cardEl, card, owner) {
  let timer = null, startX = 0, startY = 0;
  const clear = () => { if (timer) { clearTimeout(timer); timer = null; } };
  cardEl.addEventListener('pointerdown', (e) => {
    if (e.button != null && e.button !== 0) return;
    startX = e.clientX; startY = e.clientY;
    clear();
    timer = setTimeout(() => {
      timer = null;
      _dragAttackSuppressClickUntil = Date.now() + 500;
      installDragAttackClickGuard();
      showCardDetail(card, owner);
    }, LONG_PRESS_MS);
  });
  cardEl.addEventListener('pointermove', (e) => {
    if (Math.abs(e.clientX - startX) > 10 || Math.abs(e.clientY - startY) > 10) clear();
  });
  cardEl.addEventListener('pointerup', clear);
  cardEl.addEventListener('pointercancel', clear);
  cardEl.addEventListener('pointerleave', clear);
  cardEl.addEventListener('contextmenu', (e) => e.preventDefault());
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
  if (info.type === 'face') return `本体に ${info.faceDamage != null ? info.faceDamage : atkVal} ダメージ`;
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
    // 盤面は5枠固定：childrenは枠で、中のカードをuidで引く
    [...ef.children].forEach(slotEl => {
      const el = slotEl.children && slotEl.children[0];
      if (!el || !el.classList.contains('targetable')) return;
      const card = G.enemy.field.find(c => String(c.uid) === el.dataset.uid);
      if (card) list.push({ el, rect: el.getBoundingClientRect(), target: { type: 'unit', card } });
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
  const atkSlot = pf && pf.children[attacker._slot];
  const atkEl = atkSlot && atkSlot.children[0];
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
      info = { type: 'face', faceDamage: reducedPlayerDamage(G.enemy, atkVal) };
    } else {
      const def = hit.target.card;
      info = {
        type: 'unit',
        defVal: cappedUnitDamage(attacker, displayAtk(def, G.enemy)),
        defHp: displayHp(def, G.enemy),
        atkHp: displayHp(attacker, G.player),
        // 障壁があるとダメージも必殺も無効化されるので倒せない
        lethal: !(def.keyword?.includes('障壁') && !def.shieldBroken) &&
          ((attacker.keyword?.includes('必殺') && cappedUnitDamage(def, atkVal) > 0) || displayHp(def, G.enemy) <= cappedUnitDamage(def, atkVal)),
      };
    }
    prev.textContent = dragAttackPreviewText(
      hit.target.type === 'unit' ? cappedUnitDamage(hit.target.card, atkVal) : atkVal, info);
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
// ドラッグの横位置から配置枠（0〜4）を決める。盤面5枠固定
function dragPlaySlotFromX(x, rect) {
  if (!rect || !rect.width) return 0;
  const s = Math.floor((x - rect.left) / rect.width * FIELD_SLOTS);
  return Math.max(0, Math.min(FIELD_SLOTS - 1, s));
}
// 'play'=対象なし（盤面へ落とす） / 'place'=対象を取るユニット・陣地
// （まず枠に配置し、離してから対象をタップで選ぶ） /
// 'target'=単体対象スペル / 'multi'=複数対象（c82等）
function dragPlayMode(card) {
  // 崩壊の波動：盤面に落としてから捨て札→対象の選択へ進む
  if (getWaveEffect(card)) return 'wave';
  // 黄泉返り：枠に落としてから墓地のユニットを選ぶ（対象を取る配置と同じ扱い）
  if (getReviveEffect(card)) return 'place';
  if (!needsTarget(card)) return 'play';
  if (card.type === 'ユニット' || card.type === '陣地') return 'place';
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
  const searchEff = getSearchEffect(card);
  if (searchEff && searchCandidates(G.player, searchEff).length === 0) return false;
  const reviveEff = getReviveEffect(card);
  if (reviveEff && (G.player.field.length >= 5 || graveyardUnits(G.player).length === 0)) return false;
  const waveEff = getWaveEffect(card);
  if (waveEff && !waveHasCombo(G.player, card)) return false;
  return true;
}
function dragPlayCanStart(card) {
  return !!(G.isPlayerTurn && !G.gameOver && G.phase === 'main' && dragPlayStillPlayable(card));
}
// 離したときの判定: 'execute'=使用 / 'place'=配置して対象選択へ /
// 'handoff'=複数対象の既存UIへ引き継ぎ / 'cancel'
function dragPlayCommitDecision(mode, inZone, hasHover, candidateCount) {
  if (mode === 'play') return inZone ? 'execute' : 'cancel';
  if (mode === 'wave') return inZone ? 'wave' : 'cancel';
  if (mode === 'place') return inZone ? 'place' : 'cancel';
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
    // 盤面は5枠固定：childrenは枠で、中のカードをuidで引く
    [...fieldEl.children].forEach(slotEl => {
      const el = slotEl.children && slotEl.children[0];
      if (!el || !el.classList.contains('targetable')) return;
      const card = pl.field.find(c => String(c.uid) === el.dataset.uid);
      if (card) list.push({ el, rect: el.getBoundingClientRect(), target: { type: 'unit', card, isAlly } });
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
  } else if (d.mode === 'wave') {
    setStatus(`「${card.name}」を盤面へドラッグ`);
  } else if (d.mode === 'place') {
    setStatus(`「${card.name}」を置く枠へドラッグ`);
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
  if (d.mode === 'play' || d.mode === 'place' || d.mode === 'wave') {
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
  d.ghost.style.transform = `scale(1.06) rotate(${presentationDragTilt(e.clientX - d.startX)}deg)`;

  const label = ensureDragPlayLabel();
  label.style.display = 'block';
  label.style.left = Math.max(80, Math.min(window.innerWidth - 80, e.clientX)) + 'px';
  label.style.top = (e.clientY - d.grabDY) + 'px';

  if (d.mode === 'play' || d.mode === 'place' || d.mode === 'wave') {
    d.inZone = dragPlayInDropZone(e.clientX, e.clientY, dragPlayDropZoneRect());
    ['player-field', 'enemy-field'].forEach(id => {
      const el = document.getElementById(id);
      if (el) el.classList.toggle('drag-drop-ready', d.inZone);
    });
    // ユニット・陣地は横位置の枠に配置する（埋まっていれば空き枠へ回避）
    const dragCard = G.player.hand[dragPlayHandIdx(d)];
    const pf = document.getElementById('player-field');
    if (dragCard && (dragCard.type === 'ユニット' || dragCard.type === '陣地' ||
        getReviveEffect(dragCard)) && pf) {
      d.slot = dragPlaySlotFromX(e.clientX, pf.getBoundingClientRect());
      [...pf.children].forEach((slotEl, s) =>
        slotEl.classList.toggle('drag-slot-hover', d.inZone && s === d.slot));
    } else {
      d.slot = undefined;
    }
    d.ghost.classList.toggle('ready', d.inZone);
    label.textContent = d.inZone
      ? (d.mode === 'wave' ? '離して捨て札選択へ'
        : d.mode === 'place' ? '離して配置→対象選択'
        : d.slot !== undefined ? '離してこの枠に配置' : '離して使用')
      : '盤面へドラッグ';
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
    if (el) {
      el.classList.remove('drag-drop-zone'); el.classList.remove('drag-drop-ready');
      [...el.children].forEach(slotEl => slotEl.classList.remove('drag-slot-hover'));
    }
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
  const expectedPhase = d.mode === 'target' ? 'targeting' : d.mode === 'multi' ? 'multi-targeting' : 'main'; // play/placeはmainのまま
  if (G.phase !== expectedPhase) { abortDragPlay(); return; }
  updateDragPlay(e);
}

function abortDragPlay() {
  // 外部要因で状態が変わった場合の後始末のみ（盤面状態には触らない）
  cleanupDragPlayVisuals(_dragPlay);
  removeDragPlayListeners();
  _dragPlay = null;
}

// 配置が決まったら対象選択へ入る（ドラッグ配置・タップの枠選択で共通）。
// 実行自体は対象確定時にまとめて行うので、ルール・オンライン同期は従来どおり。
// 対象選択中は置いた姿が枠に残る（renderFieldのpending-placement）。
function enterTargetingAfterPlacement(card, handIdx, slot) {
  // 黄泉返り：枠が決まったら使用し、墓地選択モーダルへ進む
  if (getReviveEffect(card)) {
    executePlayCard(G.player, handIdx, null, slot);
    return;
  }
  const chooseEff = getChooseEffect(card);
  if (chooseEff && (chooseEff.target.count || 1) > 1) {
    const enemyUnits = G.enemy.field.filter(c => c.type === 'ユニット');
    if (enemyUnits.length <= 1) {
      executePlayCard(G.player, handIdx, null, slot);
      return;
    }
    G.phase = 'multi-targeting';
    G.multiTargetStore = { card, handIdx, needed: chooseEff.target.count, selected: [], slot };
    updateTargetPrompt(card);
    document.getElementById('ctrl-status').textContent =
      `敵ユニットを最大${chooseEff.target.count}体選択（${card.name}）`;
    setConfirmMultiVisible(true);
    ['btn-confirm-multi', 'btn-confirm-multi-prompt'].forEach(id => {
      const btn = document.getElementById(id);
      if (btn) btn.onclick = () => confirmMultiTarget();
    });
    renderAll();
  } else {
    G.phase = 'targeting';
    G.targetingMode = { card, handIdx, slot };
    updateTargetPrompt(card);
    renderAll();
  }
}

// タップ経路: 確認バーのあと空き枠をタップして配置先を決める
function choosePlacementSlot(slot) {
  if (G.phase !== 'place-select' || !G.placeSelect) return;
  const { card, handIdx } = G.placeSelect;
  G.placeSelect = null;
  enterTargetingAfterPlacement(card, handIdx, slot);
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
    executePlayCard(G.player, handIdx, d.mode === 'play' ? null : d.hoverTarget,
      d.mode === 'play' ? d.slot : undefined);
  } else if (decision === 'wave') {
    // 盤面に落としたら捨て札→対象の選択へ進む（確定まで無消費）
    document.getElementById('card-confirm-bar').classList.remove('active');
    startWaveSelection(card, handIdx);
  } else if (decision === 'place') {
    // 枠に配置してから、対象をタップで選ぶ
    document.getElementById('card-confirm-bar').classList.remove('active');
    enterTargetingAfterPlacement(card, handIdx, d.slot);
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
    G.waveStore = null;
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


// ===== PRESENTATION（演出強化 12h。表示のみ・ルール／同期には触らない） =====
// シジル別背景・召喚／破壊演出・ターン帯・リーダー反応を、renderAll の
// 前後差分（場のuid・本体HP・ターン側）から検出して出す。AI・オンライン
// 相手の行動も、再描画が走る限り同じ経路で演出が出る。
// 振動（バイブレーション）はユーザーの希望により使わない。
const SIGIL_THEMES = {
  burn:   { name: '焦熱', color: 'rgba(255,92,40,0.30)',  glow: 'rgba(255,120,50,0.20)' },
  mid:    { name: '召喚', color: 'rgba(150,90,255,0.28)', glow: 'rgba(170,120,255,0.18)' },
  draw:   { name: '叡智', color: 'rgba(60,140,255,0.28)', glow: 'rgba(90,170,255,0.18)' },
  heal:   { name: '治癒', color: 'rgba(46,204,113,0.26)', glow: 'rgba(80,230,150,0.16)' },
  buff:   { name: '鼓舞', color: 'rgba(255,190,60,0.28)', glow: 'rgba(255,210,90,0.18)' },
  debuff: { name: '衰弱', color: 'rgba(90,200,220,0.26)', glow: 'rgba(120,220,235,0.16)' },
};
const SIGIL_THEME_FALLBACK = { name: '', color: 'rgba(74,158,255,0.18)', glow: 'rgba(74,158,255,0.10)' };

// --- 純粋関数（Nodeテスト対象） ---
function presentationSigilTheme(sigilId) {
  return SIGIL_THEMES[sigilId] || SIGIL_THEME_FALLBACK;
}
function presentationTurnLabel(isPlayerTurn, onlineMode) {
  if (isPlayerTurn) return 'あなたのターン';
  return onlineMode ? '相手のターン' : 'AIのターン';
}
function presentationIsLowHp(hp) {
  return hp > 0 && hp <= 8; // 既存の info-hp.low と同じ閾値
}
// prev/cur は uid 配列。追加（召喚）と消失（破壊）を返す
function presentationDiffUids(prev, cur) {
  const prevSet = new Set(prev), curSet = new Set(cur);
  return {
    added: cur.filter(u => !prevSet.has(u)),
    removed: prev.filter(u => !curSet.has(u)),
  };
}
// ドラッグ中のカードの傾き（横移動量から角度。±8度に制限）
function presentationDragTilt(dx) {
  const deg = Math.max(-8, Math.min(8, dx * 0.06));
  return Math.round(deg * 10) / 10;
}

let _presState = null; // {player:Map, enemy:Map, playerHp, enemyHp, turnSide}
let _presBannerTimer = null;

function presentationApplySigilTheme() {
  const board = document.getElementById('board');
  if (!board || !board.style || typeof board.style.setProperty !== 'function') return;
  const pTheme = presentationSigilTheme((G.player.sigil || {}).id);
  const eTheme = presentationSigilTheme((G.enemy.sigil || {}).id);
  // c100天魔の魔女等でシジルが変われば、次のrenderAllでここが追随する。
  // CSS変数の遷移（@property）で色味が滑らかに変わる。
  board.style.setProperty('--sigil-player-color', pTheme.color);
  board.style.setProperty('--sigil-player-glow', pTheme.glow);
  board.style.setProperty('--sigil-enemy-color', eTheme.color);
  board.style.setProperty('--sigil-enemy-glow', eTheme.glow);
  if (board.dataset) {
    board.dataset.sigilPlayer = (G.player.sigil || {}).id || '';
    board.dataset.sigilEnemy = (G.enemy.sigil || {}).id || '';
  }
}

function presentationShowTurnBanner(isPlayerTurn) {
  const banner = document.getElementById('turn-banner');
  if (!banner) return;
  banner.textContent = presentationTurnLabel(isPlayerTurn, G.onlineMode);
  banner.className = 'turn-banner ' + (isPlayerTurn ? 'mine' : 'theirs');
  // 再描画が続いても帯が再点滅しないよう、表示中はクラス付け直しで再発火させる
  void banner.offsetWidth;
  banner.classList.add('active');
  if (_presBannerTimer) clearTimeout(_presBannerTimer);
  _presBannerTimer = setTimeout(() => banner.classList.remove('active'), 1100);
}

function presentationCaptureField(elId, field) {
  const map = new Map();
  const el = document.getElementById(elId);
  field.forEach(card => {
    if (card.uid == null) return;
    // 盤面は5枠固定：枠の中のカードを取る（枠番号が無ければuidで探す）
    let cardEl = null;
    if (el && el.children) {
      const slotEl = el.children[card._slot];
      cardEl = slotEl && slotEl.children ? slotEl.children[0] : null;
      if (!cardEl || String(card.uid) !== cardEl.dataset.uid) {
        cardEl = null;
        [...el.children].forEach(s => {
          const c = s.children && s.children[0];
          if (c && String(card.uid) === c.dataset.uid) cardEl = c;
        });
      }
    }
    map.set(card.uid, {
      el: cardEl || null,
      rect: cardEl && typeof captureElRect === 'function' ? captureElRect(cardEl) : null,
      clone: cardEl && cardEl.cloneNode ? cardEl.cloneNode(true) : null,
      type: card.type,
    });
  });
  return map;
}

function presentationDeathGhost(prevEntry) {
  if (!prevEntry || !prevEntry.clone || !prevEntry.rect) return;
  if (typeof document === 'undefined' || !document.body) return;
  const ghost = prevEntry.clone;
  ghost.removeAttribute && ghost.removeAttribute('id');
  ghost.className = (ghost.className || '') + ' pres-death-ghost';
  ghost.style.left = prevEntry.rect.left + 'px';
  ghost.style.top = prevEntry.rect.top + 'px';
  ghost.style.width = prevEntry.rect.width + 'px';
  ghost.style.height = prevEntry.rect.height + 'px';
  document.body.appendChild(ghost);
  setTimeout(() => { if (ghost.remove) ghost.remove(); }, 520);
}

function presentationLeaderHit(isPlayer) {
  const el = document.getElementById(isPlayer ? 'player-portrait' : 'enemy-portrait');
  if (!el || !el.classList) return;
  if (el.classList.contains('anim-damage')) return; // 既存の被弾揺れと二重にしない
  el.classList.remove('anim-leader-hit');
  void el.offsetWidth;
  el.classList.add('anim-leader-hit');
  setTimeout(() => el.classList.remove('anim-leader-hit'), 450);
}

// renderAll の最後に呼ぶ。差分検出のみで盤面状態は変更しない。
function presentationAfterRender() {
  if (!G.player || !G.enemy) return;
  // HostがGuest操作を盤面反転して適用中は視点が逆なので判定しない。
  // 反転を戻した後のrenderAllで差分が正しく検出される。
  if (G._applyingGuestAction) return;

  const curPlayer = presentationCaptureField('player-field', G.player.field);
  const curEnemy = presentationCaptureField('enemy-field', G.enemy.field);
  const turnSide = G.isPlayerTurn ? 'player' : 'enemy';

  // 低HP警告（初回から毎回反映）
  [['player-portrait', G.player.hp], ['enemy-portrait', G.enemy.hp]].forEach(([id, hp]) => {
    const el = document.getElementById(id);
    if (el && el.classList) el.classList.toggle('low-hp', presentationIsLowHp(hp));
  });

  const prev = _presState;
  const bothEmpty = curPlayer.size === 0 && curEnemy.size === 0;
  if (!prev || (bothEmpty && G.turn <= 1)) {
    // 初回描画／新規対戦開始：演出なしで基準だけ記録する
    _presState = { player: curPlayer, enemy: curEnemy,
      playerHp: G.player.hp, enemyHp: G.enemy.hp, turnSide };
    return;
  }

  // 召喚：前回どちらの場にも無かったuidが現れた（奪取等の移動は除く）
  const prevAll = [...prev.player.keys(), ...prev.enemy.keys()];
  const curAll = [...curPlayer.keys(), ...curEnemy.keys()];
  const diff = presentationDiffUids(prevAll, curAll);
  diff.added.forEach(uid => {
    const entry = curPlayer.get(uid) || curEnemy.get(uid);
    if (entry && entry.el && entry.el.classList) entry.el.classList.add('anim-summon');
  });
  // 破壊：前回あったuidがどちらの場からも消えた（移動は除く）
  diff.removed.forEach(uid => {
    const prevEntry = prev.player.get(uid) || prev.enemy.get(uid);
    // 全体ダメージで倒れた分は、生存側のフラッシュ／数字と同時に出すため
    // ここではゴーストを出さず、全体ダメージ演出バッチへ渡す。
    if (typeof deferAoeDeathGhost === 'function' && deferAoeDeathGhost(uid, prevEntry)) return;
    presentationDeathGhost(prevEntry);
  });

  // リーダー被弾（スペル等、既存の揺れが無い経路でも反応する）
  if (G.player.hp < prev.playerHp) presentationLeaderHit(true);
  if (G.enemy.hp < prev.enemyHp) presentationLeaderHit(false);

  // ターン帯
  if (turnSide !== prev.turnSide && !G.gameOver) {
    presentationShowTurnBanner(G.isPlayerTurn);
  }

  _presState = { player: curPlayer, enemy: curEnemy,
    playerHp: G.player.hp, enemyHp: G.enemy.hp, turnSide };
}

// ===== RENDER =====
function renderAll() {
  // HostがGuest操作を盤面反転して適用中は描画しない（反転した画面が残り、
  // 相手の手札まで見えてしまうため）。適用後にHost視点で再描画される
  if (!G.player || G._applyingGuestAction) return;

  // HUD
  document.getElementById('hud-turn').textContent = `ターン ${G.turn}`;
  document.getElementById('hud-phase').textContent = presentationTurnLabel(G.isPlayerTurn, G.onlineMode);
  if (!G._applyingGuestAction) presentationApplySigilTheme();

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

  // プレイヤープロフィール（肖像アイコン＋名前）
  renderBattleProfiles();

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
  const pGraveEl = document.getElementById('player-grave-count');
  if (pGraveEl) pGraveEl.textContent = ensureGraveyard(G.player).length;
  const eGraveEl = document.getElementById('enemy-grave-count');
  if (eGraveEl) eGraveEl.textContent = ensureGraveyard(G.enemy).length;

  // Fields
  renderField('player-field', G.player.field, true);
  renderField('enemy-field', G.enemy.field, false);

  // Hands
  renderHand();

  // Enemy hand (backs)
  const eh = document.getElementById('enemy-hand');
  eh.innerHTML = '';
  // ファミリア：自分の場にいれば相手手札が表向き小タイルで見える。
  // 相手の場にいれば、自分の手札が見られている印（👁）を出す
  const revealEnemyHand = typeof hasRevealHand === 'function' && hasRevealHand(G.player);
  const myHandSeen = typeof hasRevealHand === 'function' && hasRevealHand(G.enemy);
  if (myHandSeen) {
    const eye = document.createElement('div');
    eye.className = 'hand-seen-eye';
    eye.textContent = '👁';
    eye.title = '相手のファミリアに手札を見られています';
    eh.appendChild(eye);
  }
  G.enemy.hand.forEach(card => {
    if (revealEnemyHand) {
      const tile = document.createElement('div');
      tile.className = 'enemy-card-face';
      tile.title = card.name;
      tile.innerHTML = `<span class="ecf-cost">${card.cost}</span><span class="ecf-name"></span>`;
      tile.querySelector('.ecf-name').textContent = card.name;
      tile.onclick = () => showCardDetail(card, G.enemy);
      eh.appendChild(tile);
    } else {
      const back = document.createElement('div');
      back.className = 'enemy-card-back';
      back.textContent = '🂠';
      eh.appendChild(back);
    }
  });

  // Controls
  const hpBtn = document.getElementById('btn-sigil');
  const sigilLimit = typeof sigilUseLimit === 'function' ? sigilUseLimit(G.player) : G.player.sigilMaxUse;
  const sigilRemain = sigilLimit - G.player.sigilUseCount;
  const sigilCountTxt = sigilLimit > 1 ? `残${sigilRemain}/${sigilLimit}` : '';
  const displaySigil = G.player.sigil || selectedSigil;
  const sigilLabel = (G.player.extraSigils || []).length > 0
    ? `<span style="font-size:1rem">${displaySigil.icon}</span><span>${displaySigil.name}＋</span>`
    : `<span style="font-size:1rem">${displaySigil.icon}</span><span>${displaySigil.name}</span>`;
  hpBtn.innerHTML = `${sigilLabel}${sigilCountTxt ? `<span style="font-size:0.6rem;color:var(--text2)">${sigilCountTxt}</span>` : ''}`;
  hpBtn.className = 'ctrl-sigil' + (G.player.sigilUseCount >= sigilLimit || G.player.mana < getSigilCost() ? ' used' : '');
  // discard中はターン終了不可
  const endBtn = document.getElementById('btn-end-turn');
  if (endBtn) endBtn.disabled = !G.isPlayerTurn || G.phase === 'discard' || G.phase === 'search' ||
    G.phase === 'wave-discard' || G.phase === 'wave-targeting' || G.gameOver;
  // 降参ボタン：対戦中だけ下部バー（ターン終了の左）に表示する
  const surrenderBtn = document.getElementById('btn-surrender');
  if (surrenderBtn) surrenderBtn.style.display = surrenderAvailable() ? 'inline-block' : 'none';

  // Portrait targetable
  const pPortrait = document.getElementById('player-portrait');
  const ePortrait = document.getElementById('enemy-portrait');
  pPortrait.classList.remove('targetable');
  ePortrait.classList.remove('targetable');

  if (G.isPlayerTurn && (G.phase === 'attack-select' || G.phase === 'hero-targeting' || G.phase === 'targeting')) {
    const hasGuard = G.enemy.field.some(c => c.type === 'ユニット' && c.keyword && c.keyword.includes('守護'));
    const attackerIsHidden = G.selectedCard?.source === 'field' && G.player.field[G.selectedCard?.idx]?.keyword?.includes('隠密');
    if (G.phase === 'attack-select') {
      if (!hasGuard || attackerIsHidden) ePortrait.classList.add('targetable');
    } else if (G.phase === 'hero-targeting') {
      // 焦熱は相手本体のみ、治癒は自分のみ（鼓舞・衰弱はユニットのみ）
      const sigilId = currentSigilId();
      if (sigilId === 'burn') ePortrait.classList.add('targetable');
      if (sigilId === 'heal') pPortrait.classList.add('targetable');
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

  // 対象選択中、対象にできない側の肖像は薄く表示する
  const inSelectPhase = G.isPlayerTurn &&
    (G.phase === 'attack-select' || G.phase === 'hero-targeting' || G.phase === 'targeting');
  [pPortrait, ePortrait].forEach(p =>
    p.classList.toggle('not-targetable', inSelectPhase && !p.classList.contains('targetable')));

  ePortrait.onclick = () => {
    if (G.phase === 'attack-select') onClickTarget({type:'face'});
    else if (G.phase === 'hero-targeting' && currentSigilId() === 'burn') onClickTarget({type:'face'});
    else if (G.phase === 'targeting') onClickTarget({type:'face', owner: 'enemy'});
  };

  pPortrait.onclick = () => {
    if (G.phase === 'hero-targeting' && currentSigilId() === 'heal') onClickTarget({type:'ally'});
    else if (G.phase === 'targeting') onClickTarget({type:'face', owner: 'player'});
  };
  presentationAfterRender();
}

function renderField(elId, field, isPlayer) {
  const el = document.getElementById(elId);
  el.innerHTML = '';

  // 盤面5枠固定：空き枠も枠として描き、カードは自分の枠に入る。
  // 場を離れても残りは詰めず、枠が空くだけ
  ensureFieldSlots(isPlayer ? G.player : G.enemy);
  const slotEls = [];
  for (let s = 0; s < FIELD_SLOTS; s++) {
    const slotEl = document.createElement('div');
    slotEl.className = 'field-slot';
    slotEl.dataset.slot = s;
    el.appendChild(slotEl);
    slotEls.push(slotEl);
  }

  const inAttackSelect = G.isPlayerTurn && G.phase === 'attack-select';
  const inTargeting = G.isPlayerTurn && (G.phase === 'targeting' || G.phase === 'hero-targeting');
  const inMultiTargeting = G.isPlayerTurn && G.phase === 'multi-targeting';
  const inWaveTargeting = G.isPlayerTurn && G.phase === 'wave-targeting';

  field.forEach((card, idx) => {
    const cardEl = document.createElement('div');
    cardEl.className = 'game-card' + (card.type === '陣地' ? ' shrine' : '');
    if (card.uid) cardEl.dataset.uid = card.uid;
    cardEl.dataset.cardId = card.id; // チュートリアルのハイライト用

    const canAtk = isPlayer && G.isPlayerTurn && card.type === 'ユニット' && !card.sleeping && !card.hasAttacked;
    if (canAtk && G.phase === 'main') cardEl.classList.add('can-attack');
    if (isPlayer && G.selectedCard?.source === 'field' && G.selectedCard?.idx === idx) cardEl.classList.add('selected');
    if (card.sleeping && card.type === 'ユニット') cardEl.classList.add('exhausted');
    // 守護・障壁の視覚表示
    if (card.type === 'ユニット' && card.keyword?.includes('守護')) cardEl.classList.add('has-guard');
    if (card.type === 'ユニット' && card.keyword?.includes('障壁') && !card.shieldBroken) cardEl.classList.add('has-barrier');

    // 崩壊の波動の対象選択：両盤面のユニット・陣地が対象
    if (inWaveTargeting && (card.type === 'ユニット' || card.type === '陣地')) {
      cardEl.classList.add('targetable');
      if (G.waveStore?.selected.some(t => t.card === card)) {
        cardEl.classList.add('selected');
      }
      cardEl.onclick = () => onClickTarget({type:'unit', card, isAlly: isPlayer});
    }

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
      const mode = G.targetingMode?.card || (G.phase === 'hero-targeting' ? {effect: (G.player.sigil || selectedSigil || {}).desc || ''} : null);
      if (mode) {
        const eff = mode.effect || '';
        const chooseEffect = G.targetingMode?.card ? getChooseEffect(G.targetingMode.card) : null;

        if (chooseEffect) {
          // 宣言駆動の対象選択：side/zone から対象可否を決める
          const side = chooseEffect.target.side;
          const sideOk = side === 'any' ? true : side === 'ally' ? isPlayer : !isPlayer;
          const zone = chooseEffect.target.zone;
          const zoneOk = (zone === 'shrine' ? card.type === '陣地'
            : zone === 'unitOrShrine' ? (card.type === 'ユニット' || card.type === '陣地')
            : card.type === 'ユニット') &&
            !(chooseEffect.target.nonTokenOnly && isTokenCard(card));
          if (sideOk && zoneOk) {
            cardEl.classList.add('targetable');
            cardEl.onclick = () => onClickTarget({type:'unit', card, isAlly: isPlayer});
          }
        } else if (G.phase === 'hero-targeting') {
          // シジル対象制限：焦熱・衰弱は敵ユニットのみ、治癒・鼓舞は自ユニットのみ
          const sigilId = currentSigilId();
          const sideOk = (sigilId === 'burn' || sigilId === 'debuff') ? !isPlayer
            : (sigilId === 'heal' || sigilId === 'buff') ? isPlayer
            : false;
          if (sideOk && card.type === 'ユニット') {
            cardEl.classList.add('targetable');
            cardEl.onclick = () => onClickTarget({type:'unit', card, isAlly: isPlayer});
          }
        } else {
          if (!isPlayer && card.type === 'ユニット') {
            if (eff.includes('敵ユニット1体') || eff.includes('ユニット1体') || eff.includes('ユニット1体または')) {
              cardEl.classList.add('targetable');
              cardEl.onclick = () => onClickTarget({type:'unit', card, isAlly: false});
            }
          }
          if (isPlayer && card.type === 'ユニット') {
            if (eff.includes('自ユニット1体')) {
              cardEl.classList.add('targetable');
              cardEl.onclick = () => onClickTarget({type:'unit', card, isAlly: true});
            }
          }
        }
      }
    }

    // 対象選択中、対象にできないカードは消さずに薄く表示する
    // （選択中の攻撃者と、ドラッグで攻撃し直せる自ユニットは薄くしない）
    if ((inAttackSelect || inTargeting || inMultiTargeting || inWaveTargeting) &&
        !cardEl.classList.contains('targetable') &&
        !cardEl.classList.contains('selected') &&
        !(isPlayer && dragAttackCanStart(card))) {
      cardEl.classList.add('not-targetable');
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
        <div class="gc-art"><img src="card/${card.id}.jpg" alt="${card.name}" onerror="this.parentElement.innerHTML='<div style=\'display:flex;align-items:center;justify-content:center;height:100%;font-size:1.4rem;\'>⚔️</div>'"></div>
        <div class="gc-stats"><span class="atk">${dAtk}</span>${unitArmor(card) > 0 ? `<span class="armor">装甲:${unitArmor(card)}</span>` : ''}<span class="hp-stat ${card.currentHp < card.hp ? 'hurt' : ''}">${dHp}</span></div>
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
    attachLongPressDetail(cardEl, card, isPlayer ? G.player : G.enemy);
    slotEls[card._slot].appendChild(cardEl);
  });

  if (isPlayer) {
    // タップ経路の枠選択：空き枠が光り、タップで配置先が決まる
    if (G.phase === 'place-select' && G.placeSelect) {
      slotEls.forEach((slotEl, s) => {
        if (slotEl.children.length === 0) {
          slotEl.classList.add('placeable');
          slotEl.onclick = () => choosePlacementSlot(s);
        }
      });
    }
    // 召喚シジルの枠選択：空き枠が光り、タップした枠にフェアリーを召喚
    if (G.phase === 'sigil-place-select' && G.sigilPlaceSelect) {
      slotEls.forEach((slotEl, s) => {
        if (slotEl.children.length === 0) {
          slotEl.classList.add('placeable');
          slotEl.onclick = () => chooseSigilPlacementSlot(s);
        }
      });
    }
    // 配置して対象選択中：置いた姿を枠に残す（実行は対象確定時）
    const pending = G.phase === 'targeting' ? G.targetingMode
      : G.phase === 'multi-targeting' ? G.multiTargetStore : null;
    if (pending && pending.card && Number.isInteger(pending.slot) &&
        slotEls[pending.slot] && slotEls[pending.slot].children.length === 0) {
      const ghost = document.createElement('div');
      ghost.className = 'game-card pending-placement' +
        (pending.card.type === '陣地' ? ' shrine' : '');
      const typeIcon = pending.card.type === '陣地' ? '🏰' : '⚔️';
      ghost.innerHTML =
        `<div class="gc-art"><img src="card/${pending.card.id}.jpg" alt="${pending.card.name}" onerror="this.parentElement.innerHTML='<div style=\\'display:flex;align-items:center;justify-content:center;height:100%;font-size:1.4rem;\\'>${typeIcon}</div>'"></div>` +
        (pending.card.type === 'ユニット'
          ? `<div class="gc-stats"><span class="atk">${pending.card.atk}</span><span class="hp-stat">${pending.card.hp}</span></div>`
          : '');
      slotEls[pending.slot].appendChild(ghost);
      // 登場時効果で自身も対象にできる場合（c117レプラホーン等）は、
      // 配置中の姿そのものをタップして自身を選べる
      const pendingChoose = G.phase === 'targeting' && pending.card
        ? getChooseEffect(pending.card) : null;
      if (pendingChoose && pending.card.type === 'ユニット' &&
          pendingChoose.target.side !== 'enemy' &&
          (pendingChoose.target.zone === 'unit' || pendingChoose.target.zone === 'unitOrShrine') &&
          !pendingChoose.target.excludeSelf) {
        ghost.classList.add('targetable');
        ghost.onclick = () => onClickTarget({type: 'self', isAlly: true});
      }
    }
  }
}

function renderHand() {
  if (G._applyingGuestAction) return; // 反転適用中に相手の手札を描かない
  const handEl = document.getElementById('player-hand');
  handEl.innerHTML = '';

  G.player.hand.forEach((card, idx) => {
    const cardEl = document.createElement('div');
    cardEl.className = 'game-card in-hand';
    cardEl.dataset.cardId = card.id; // チュートリアルのハイライト用
    const reviveEff = getReviveEffect(card);
    const fieldFull = ((card.type === 'ユニット' || card.type === '陣地') || reviveEff) &&
      G.player.field.length >= 5;
    const searchEff = getSearchEffect(card);
    const noSearchCandidate = !!(searchEff && searchCandidates(G.player, searchEff).length === 0);
    const noReviveCandidate = !!(reviveEff && graveyardUnits(G.player).length === 0);
    const waveEff = getWaveEffect(card);
    const noWaveCombo = !!(waveEff && !waveHasCombo(G.player, card));
    const canPlay = effectiveCost(card) <= G.player.mana && G.isPlayerTurn && !fieldFull &&
      !noSearchCandidate && !noReviveCandidate && !noWaveCombo;
    if (canPlay) cardEl.classList.add('playable');
    if (G.selectedCard?.source === 'hand' && G.selectedCard?.idx === idx) cardEl.classList.add('selected');

    if (card.type === 'ユニット') {
      cardEl.innerHTML = `
        <div class="gc-cost ${!canPlay ? 'cant-pay' : ''}">${effectiveCost(card)}</div>
        <div class="gc-art"><img src="card/${card.id}.jpg" alt="${card.name}" onerror="this.parentElement.innerHTML='<div style=\'display:flex;align-items:center;justify-content:center;height:100%;font-size:1.4rem;\'>⚔️</div>'"></div>
        <div class="gc-stats"><span class="atk">${card.atk}</span><span class="hp-stat">${card.hp}</span></div>
      `;
    } else {
      const typeIcon = card.type === '陣地' ? '🏰' : '✨';
      cardEl.innerHTML = `
        <div class="gc-cost ${!canPlay ? 'cant-pay' : ''}">${effectiveCost(card)}</div>
        <div class="gc-art"><img src="card/${card.id}.jpg" alt="${card.name}" onerror="this.parentElement.innerHTML='<div style=\\'display:flex;align-items:center;justify-content:center;height:100%;font-size:1.4rem;\\'>${typeIcon}</div>'"></div>
      `;
    }

    if (G.phase === 'wave-discard' && G.waveStore) {
      // 崩壊の波動：完全一致する組み合わせがある手札だけ捨て札に選べる
      if (waveDiscardCandidates(G.player, G.waveStore.card).includes(card)) {
        cardEl.classList.add('targetable');
        cardEl.onclick = () => chooseWaveDiscard(idx);
      } else {
        cardEl.classList.add('not-targetable');
      }
    } else if (G.phase === 'discard') {
      cardEl.classList.add('targetable');
      cardEl.onclick = () => {
        addLog(`「${card.name}」を捨てた`, 'damage');
        sendToGraveyard(G.player, G.player.hand.splice(idx, 1)[0]);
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

// ===== キーワード用語集（カード詳細に常時表示） =====
// 初心者がぱっと見で分かるよう、詳細を開いたときに効果文の下へ
// 小さく列挙する。盤面・手札の通常表示には出さない。
const KEYWORD_GLOSSARY = {
  '守護': '相手はこのユニットを先に攻撃しなければならない（隠密を除く）',
  '速攻': '出したターンから攻撃できる',
  '障壁': '不利益なダメージ・効果を1回だけ無効化して剥がれる。味方の不利益効果でも剥がれる（回復・バフは素通り）',
  '必殺': '戦闘で実際にダメージを与えた相手ユニットを破壊する',
  'ドレイン': '与えた実ダメージの分だけ自分を回復する',
  '貫通': '攻撃したユニットのHPを超えたダメージが相手本体へ行く',
  '先制': '戦闘で相手より先にダメージを与える。倒せば反撃を受けない（両者先制なら同時）',
  '隠密': '守護がいても本体や他のユニットを攻撃できる',
  '至高': 'デッキに同名1枚まで、至高全体で合計3枚までしか入れられない',
  '装甲': '受けるダメージをその数だけ軽減する。キーワード無効化で消える',
  '睡眠': '攻撃できない状態。基本は持ち主のターン終了時に目覚める',
  '無効化': 'キーワードや効果を失わせること。装甲も消える',
  'シジル': '2マナで使える、毎ターン1回までの切り札',
  '墓地': '破壊された・使い終わったカードが入る場所',
  '陣地': '場に残って効果を出し続けるカード。攻撃はしない',
  'トークン': '効果で生まれるカード。デッキには入っていない',
  'バフ': '攻撃力やHPを上げる効果',
  'デバフ': '攻撃力やHPを下げる効果',
};
// 効果文の中に出てきたら説明を添える用語（keywordフィールド分は別途）
const GLOSSARY_EFFECT_TERMS = ['装甲', '睡眠', '無効化', 'シジル', '墓地',
  '陣地', 'トークン', 'バフ', 'デバフ',
  '守護', '速攻', '障壁', '必殺', 'ドレイン', '貫通', '先制', '隠密', '至高'];

function glossaryTermsForCard(card) {
  if (!card) return [];
  const terms = [];
  const add = (t) => {
    if (t && KEYWORD_GLOSSARY[t] && !terms.includes(t)) terms.push(t);
  };
  (card.keyword || '').split('・').forEach(add);
  // 付与された装甲（場のユニット）も説明する
  if (typeof unitArmor === 'function' && unitArmor(card) > 0) add('装甲');
  const effect = card.effect || '';
  GLOSSARY_EFFECT_TERMS
    .filter(t => effect.includes(t))
    .sort((a, b) => effect.indexOf(a) - effect.indexOf(b))
    .forEach(add);
  return terms;
}

function glossaryLinesForCard(card) {
  return glossaryTermsForCard(card)
    .map(t => `${t}：${KEYWORD_GLOSSARY[t]}`);
}

// 詳細画面の用語集ブロックへ描画（用語がなければ空にして隠す）
function renderKeywordGlossary(el, card) {
  if (!el) return;
  const lines = glossaryLinesForCard(card);
  el.innerHTML = lines
    .map(line => {
      const i = line.indexOf('：');
      const term = line.slice(0, i);
      const def = line.slice(i + 1);
      return `<div><span style="color:#6ec3ff;font-weight:700">${term}</span>：${def}</div>`;
    })
    .join('');
  el.style.display = lines.length ? '' : 'none';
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
  if (card.trigger && !(card.effect || '').includes('\n')) parts.push(`◆${card.trigger}`);
  if (card.effect) parts.push(card.effect);
  document.getElementById('ddm-effect').textContent = parts.join('\n');
  renderKeywordGlossary(document.getElementById('ddm-glossary'), card);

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
    document.getElementById('cdt-stats').textContent =
      `ATK ${dAtk}  /  HP ${dHp}` + (unitArmor(card) > 0 ? `  /  装甲:${unitArmor(card)}` : '');
  } else {
    document.getElementById('cdt-stats').textContent = '';
  }

  const parts = [];
  if (card.trigger && !(card.effect || '').includes('\n')) parts.push(`◆${card.trigger}`);
  if (card.effect) parts.push(card.effect);
  if (card.effectNullified && card.effect !== '【無効化済み】') parts.push('【効果無効化済み】');
  document.getElementById('cdt-effect').textContent = parts.join('　');
  renderKeywordGlossary(document.getElementById('cdt-glossary'), card);
}

// ===== TOOLTIP =====
let _ttCard = null;
function addTooltip(el, card) {
  // タッチデバイスではツールチップ不要（詳細パネルで代替）
  if (window.matchMedia('(pointer: coarse)').matches) return;

  const parts = [];
  if (card.keyword) parts.push(`[${card.keyword}]`);
  if (typeof unitArmor === 'function' && unitArmor(card) > 0) parts.push(`装甲:${unitArmor(card)}`);
  if (card.trigger && !(card.effect || '').includes('\n')) parts.push(`◆${card.trigger}`);
  if (card.effect) parts.push(card.effect);
  if (card.effectNullified && card.effect !== '【無効化済み】') parts.push('【効果無効化済み】');
  glossaryLinesForCard(card).forEach(line => parts.push(line));
  if (parts.length === 0) return;

  const tt = document.getElementById('tooltip');

  // PC: hover
  el.addEventListener('mouseenter', (e) => {
    _ttCard = card;
    tt.innerHTML = `<div class="tt-name">${card.name}</div><div class="tt-effect">${parts.join('<br>').replace(/\n/g, '<br>')}</div>`;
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

// ===== 戻るジェスチャー対策（履歴ガード） =====
// スマホの画面端スライドはブラウザの「戻る」になり、対戦中でも
// 前のページへ離脱してしまう。対戦画面に入ったときにダミー履歴を
// 1つ積み、popstate（戻る）を捕まえて対戦を守る。
// - 詳細・モーダル・対象選択が開いていれば、まずそれを閉じる
// - 何も開いていなければ終了確認を出し、キャンセルで対戦継続
// - タイトル等、対戦画面以外では通常の戻るを妨げない
let _backGuardArmed = false;
let _backGuardLeaving = false; // 自分で履歴を消費しているときのpopstate無視用

function backGuardArm() {
  if (_backGuardArmed) return;
  try {
    history.pushState({ dcgBackGuard: true }, '');
    _backGuardArmed = true;
  } catch (e) { /* historyが使えない環境では何もしない */ }
}

// 対戦画面を離れるとき：積んだダミー履歴を消費して、
// タイトルで余分に1回戻る必要がないようにする
function backGuardDisarm() {
  if (!_backGuardArmed) return;
  _backGuardArmed = false;
  try {
    if (history.state && history.state.dcgBackGuard) {
      _backGuardLeaving = true;
      history.back();
    }
  } catch (e) { _backGuardLeaving = false; }
}

function backGuardCloseTopLayer() {
  // サーチ／シジル選択モーダル：選ばないと進めないので閉じずに留まる
  for (const id of ['modal-search', 'modal-sigil-choice']) {
    const m = document.getElementById(id);
    if (m && m.style && m.style.display && m.style.display !== 'none') return true;
  }
  // 墓地モーダル
  const grave = document.getElementById('modal-graveyard');
  if (grave && grave.style && grave.style.display && grave.style.display !== 'none') {
    grave.style.display = 'none';
    return true;
  }
  // ログドロワー
  const drawer = document.getElementById('log-drawer');
  if (drawer && drawer.classList.contains('active')) {
    drawer.classList.remove('active');
    return true;
  }
  // カード詳細パネル
  const panel = document.getElementById('card-detail-panel');
  if (panel && !panel.classList.contains('hidden')) {
    panel.classList.add('hidden');
    return true;
  }
  // 対象選択・確認バー（キャンセルボタンと同じ処理）
  const confirmBar = document.getElementById('card-confirm-bar');
  const targeting = G && G.phase && G.phase !== 'main';
  if ((confirmBar && confirmBar.classList.contains('active')) || targeting) {
    if (G) {
      G.phase = 'main';
      G.selectedCard = null;
      G.targetingMode = null;
      G.multiTargetStore = null;
      G.waveStore = null;
      G.placeSelect = null;
      G.sigilPlaceSelect = null;
      G.pendingSigilId = null;
      G.pendingSigilEcho = false;
      G.sigilEchoQueue = 0;
    }
    if (typeof clearTargetPrompt === 'function') clearTargetPrompt();
    if (confirmBar) confirmBar.classList.remove('active');
    if (typeof renderAll === 'function') renderAll();
    return true;
  }
  return false;
}

function backGuardOnPopState() {
  if (_backGuardLeaving) { _backGuardLeaving = false; return; }
  if (!_backGuardArmed) return; // 対戦画面以外：通常の戻るを妨げない
  const gameScreen = document.getElementById('screen-game');
  if (!gameScreen || !gameScreen.classList.contains('active')) {
    _backGuardArmed = false;
    return;
  }
  // 対戦終了後（勝敗オーバーレイ）：タイトルへ戻る
  if (G && G.gameOver) {
    _backGuardArmed = false;
    const overlay = document.getElementById('game-overlay');
    if (overlay) overlay.classList.remove('active');
    showScreen('title');
    return;
  }
  // 戻るで消費されたダミー履歴を積み直して、対戦画面に留まる
  try { history.pushState({ dcgBackGuard: true }, ''); } catch (e) {}
  // 開いているものがあれば、まずそれを閉じる
  if (backGuardCloseTopLayer()) return;
  // 終了確認
  const inTutorial = !!(G && G.tutorial && typeof skipTutorial === 'function');
  const canSurrender = !inTutorial && typeof surrenderAvailable === 'function' && surrenderAvailable();
  const msg = inTutorial
    ? 'チュートリアルを終了してタイトルに戻りますか？'
    : canSurrender
      ? '対戦を終了しますか？\n降参として敗北になります。'
      : '対戦を終了してタイトルに戻りますか？';
  if (typeof confirm === 'function' && !confirm(msg)) return; // キャンセル：対戦継続
  if (inTutorial) {
    skipTutorial(); // showScreen('title')経由でガードも解除される
  } else if (canSurrender) {
    surrender(true); // 確認済み。オンラインは降参として相手に伝わる
  } else {
    // マリガン中・開始前：降参扱いにならないのでタイトルへ
    if (G && G.onlineMode && typeof cleanupOnline === 'function') cleanupOnline();
    const mulligan = document.getElementById('modal-mulligan');
    if (mulligan && mulligan.style) mulligan.style.display = 'none';
    showScreen('title');
  }
}

if (typeof window !== 'undefined' && window.addEventListener) {
  window.addEventListener('popstate', backGuardOnPopState);
}


// ===== プレイヤープロフィール（名前・アイコン）Ver. 2026.12.18n =====
// 将来のランダムマッチを見越した表示用プロフィール。ゲームロジックには影響しない。
// アイコンは既存カード絵（card/<id>.jpg）のサムネイル。絵が未アップロードの
// c126〜c135 は選択肢から外す（絵が揃ったら PROFILE_ICON_MAX_ID を上げる）。
const PROFILE_STORAGE_KEY = 'dcg_player_profile';
const PROFILE_NAME_MAX = 12;
const PROFILE_DEFAULT_NAME = 'プレイヤー';
const PROFILE_DEFAULT_ICON_ID = 'c100'; // 天魔の魔女（タイトル画面の子）
const PROFILE_ICON_MAX_ID = 125;
const PROFILE_AI_NAME = 'AI';

function profileIconIds() {
  return ALL_CARDS
    .filter(c => {
      const m = /^c(\d+)$/.exec(c.id);
      return m && Number(m[1]) <= PROFILE_ICON_MAX_ID;
    })
    .map(c => c.id);
}
function isValidProfileIconId(iconId) {
  return profileIconIds().includes(iconId);
}
// AI側アイコンは対戦ごとに c1〜c125 からランダムに決める。
// 自分のアイコンと同じ絵は候補から外し、相手と区別がつくようにする。
// rng はテストで乱数を固定するための差し替え口（通常は Math.random）。
function pickRandomAiIconId(excludeIconId, rng) {
  const ids = profileIconIds().filter(id => id !== excludeIconId);
  const rand = (typeof rng === 'function') ? rng : Math.random;
  const idx = Math.min(ids.length - 1, Math.max(0, Math.floor(rand() * ids.length)));
  return ids[idx];
}
let _aiBattleProfile = null; // 現在の対戦で使うAIプロフィール（対戦中は固定）
// 対戦開始時に呼んでAIアイコンを抽選し直す（次の対戦では再抽選される）
function rollAiBattleProfile(rng) {
  const mine = loadPlayerProfile();
  _aiBattleProfile = {
    name: PROFILE_AI_NAME,
    iconId: pickRandomAiIconId(mine.iconId, rng),
  };
  return { ..._aiBattleProfile };
}
function currentAiBattleProfile() {
  if (!_aiBattleProfile) return rollAiBattleProfile();
  return { ..._aiBattleProfile };
}
// 名前の正規化：前後空白を除き、最大12文字（コードポイント単位）。空なら初期値。
function sanitizeProfileName(name) {
  const trimmed = String(name == null ? '' : name).trim();
  const sliced = [...trimmed].slice(0, PROFILE_NAME_MAX).join('');
  return sliced || PROFILE_DEFAULT_NAME;
}
// innerHTML に名前を入れる箇所のためのエスケープ（表示は原則 textContent を使う）
function escapeProfileHtml(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
// 任意の入力（保存データ・相手から受信したプロフィール）を安全な形に整える
function normalizeProfile(raw) {
  const p = (raw && typeof raw === 'object') ? raw : {};
  return {
    name: sanitizeProfileName(p.name),
    iconId: isValidProfileIconId(p.iconId) ? p.iconId : PROFILE_DEFAULT_ICON_ID,
  };
}
function loadPlayerProfile() {
  try {
    const raw = localStorage.getItem(PROFILE_STORAGE_KEY);
    return normalizeProfile(raw ? JSON.parse(raw) : null);
  } catch (e) { return normalizeProfile(null); }
}
function savePlayerProfile(profile) {
  const p = normalizeProfile(profile);
  try { localStorage.setItem(PROFILE_STORAGE_KEY, JSON.stringify(p)); } catch (e) { /* 保存不可でも続行 */ }
  return p;
}
function profileIconCardName(iconId) {
  const card = ALL_CARDS.find(c => c.id === iconId);
  return card ? card.name : '';
}
// アイコン要素の中身をカード絵にする。絵が無い場合は絵文字フォールバックを残す。
function renderProfileIconEl(el, profile, fallbackEmoji) {
  if (!el || typeof el.appendChild !== 'function'
      || typeof document === 'undefined' || typeof document.createElement !== 'function') return;
  const p = normalizeProfile(profile);
  // renderAll のたびに画像を作り直すとちらつくため、同じアイコンなら据え置く
  if (el.dataset && el.dataset.profileIconId === p.iconId && el.children.length > 0) {
    el.title = p.name;
    return;
  }
  if (el.dataset) el.dataset.profileIconId = p.iconId;
  el.innerHTML = '';
  const fb = document.createElement('span');
  fb.className = 'profile-portrait-fallback';
  fb.textContent = fallbackEmoji || '🧙';
  el.appendChild(fb);
  const img = document.createElement('img');
  img.className = 'profile-portrait-img';
  img.src = `card/${p.iconId}.jpg`;
  img.alt = profileIconCardName(p.iconId);
  img.onerror = () => { img.remove(); };
  el.appendChild(img);
  el.title = p.name;
}
function renderTitleProfile() {
  const p = loadPlayerProfile();
  renderProfileIconEl(document.getElementById('title-profile-icon'), p, '🧙');
  const nameEl = document.getElementById('title-profile-name');
  if (nameEl) nameEl.textContent = p.name;
  // ロビーの名前入力にも反映しておく（オンライン開始時の表示用）
  const lobbyInput = document.getElementById('lobby-name-input');
  if (lobbyInput && document.activeElement !== lobbyInput) lobbyInput.value = p.name;
}
// 対戦画面の肖像と名前。自分は保存プロフィール、相手は G.enemy.profile
// （オンラインで受信／対戦開始時に抽選したAIプロフィール）か、
// なければ現在のAI用プロフィール（対戦中は固定）。
function renderBattleProfiles() {
  const mine = (G && G.player && G.player.profile)
    ? normalizeProfile(G.player.profile) : loadPlayerProfile();
  const theirs = (G && G.enemy && G.enemy.profile)
    ? normalizeProfile(G.enemy.profile) : currentAiBattleProfile();
  renderProfileIconEl(document.getElementById('player-portrait'), mine, '🧙');
  renderProfileIconEl(document.getElementById('enemy-portrait'), theirs, '🤖');
  const pName = document.getElementById('player-profile-name');
  if (pName) pName.textContent = mine.name;
  const eName = document.getElementById('enemy-profile-name');
  if (eName) eName.textContent = theirs.name;
}

// --- 設定画面 ---
let _profileEditIconId = null; // 設定画面で選択中（未保存）のアイコン
function openProfileSettings() {
  const p = loadPlayerProfile();
  _profileEditIconId = p.iconId;
  const input = document.getElementById('profile-name-input');
  if (input) input.value = p.name;
  const msg = document.getElementById('profile-saved-msg');
  if (msg) msg.textContent = '';
  renderProfileIconGrid();
  updateProfilePreview();
  showScreen('profile');
}
function renderProfileIconGrid() {
  const grid = document.getElementById('profile-icon-grid');
  if (!grid) return;
  grid.innerHTML = '';
  profileIconIds().forEach(iconId => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'profile-icon-choice' + (iconId === _profileEditIconId ? ' selected' : '');
    btn.dataset.iconId = iconId;
    btn.title = profileIconCardName(iconId);
    const fb = document.createElement('span');
    fb.className = 'profile-portrait-fallback';
    fb.textContent = '🧙';
    btn.appendChild(fb);
    const img = document.createElement('img');
    img.src = `card/${iconId}.jpg`;
    img.alt = profileIconCardName(iconId);
    img.loading = 'lazy';
    img.onerror = () => { img.remove(); };
    btn.appendChild(img);
    btn.onclick = () => {
      _profileEditIconId = iconId;
      renderProfileIconGrid();
      updateProfilePreview();
    };
    grid.appendChild(btn);
  });
}
function updateProfilePreview() {
  const input = document.getElementById('profile-name-input');
  const name = sanitizeProfileName(input ? input.value : '');
  const p = { name, iconId: _profileEditIconId || PROFILE_DEFAULT_ICON_ID };
  renderProfileIconEl(document.getElementById('profile-preview-icon'), p, '🧙');
  const nameEl = document.getElementById('profile-preview-name');
  if (nameEl) nameEl.textContent = name;
  const sub = document.getElementById('profile-preview-sub');
  if (sub) sub.textContent = `アイコン：${profileIconCardName(p.iconId)}／対戦画面とオンライン対戦で相手に表示されます`;
}
function saveProfileSettings() {
  const input = document.getElementById('profile-name-input');
  const saved = savePlayerProfile({
    name: input ? input.value : '',
    iconId: _profileEditIconId || PROFILE_DEFAULT_ICON_ID,
  });
  _profileEditIconId = saved.iconId;
  if (input) input.value = saved.name;
  renderProfileIconGrid();
  updateProfilePreview();
  renderTitleProfile();
  if (typeof renderAll === 'function' && G && G.player) renderBattleProfiles();
  const msg = document.getElementById('profile-saved-msg');
  if (msg) msg.textContent = '保存しました';
  return saved;
}

// ===== UTILS =====
function showScreen(id) {
  document.querySelectorAll('.screen').forEach(s => s.classList.remove('active'));
  document.getElementById('screen-' + id).classList.add('active');

  if (id === 'game') backGuardArm();
  else backGuardDisarm();
  if (id === 'title') renderTitleProfile();
  if (id === 'deck') initDeckBuild();
  if (id === 'stats') { refreshSimDeckSelects(); updateSimDeckUI(); }
}

// ===== DECK STORAGE (storage layer - swap this function for app migration) =====
const STORAGE_KEY = 'dcg_saved_decks';
// スタートデッキを保存済みデッキへ用意済みか（削除後に復活させないための旗）
const STARTER_SEEDED_KEY = 'dcg_starter_deck_seeded';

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

// 保存済みデッキ1件の読み取り。現行形式は {cards:[id...], sigilId}、
// 旧形式（id配列のみ）もそのまま読める。
function savedDeckCardIds(entry) {
  if (Array.isArray(entry)) return entry;
  if (entry && Array.isArray(entry.cards)) return entry.cards;
  return [];
}
function savedDeckSigilId(entry) {
  return (entry && !Array.isArray(entry) && entry.sigilId) || null;
}

// 初回だけ、保存済みデッキに「スタートデッキ」を用意する（Ver. 2026.12.18m）。
// 専用ボタンは廃止し、通常の保存済みデッキとして読み込み・編集・削除できる。
// 同名デッキが既にある場合は上書きしない。削除しても旗が残るので復活しない。
function ensureStarterDeckSeeded() {
  try {
    if (localStorage.getItem(STARTER_SEEDED_KEY)) return;
  } catch(e) { return; }
  const decks = storageLoadDecks();
  if (!Object.prototype.hasOwnProperty.call(decks, STARTER_DECK.name)) {
    decks[STARTER_DECK.name] = {
      cards: buildStarterDeck().map(c => c.id),
      sigilId: STARTER_DECK.sigilId,
    };
    if (!storageSaveDecks(decks)) return; // 保存できなければ旗は立てない
  }
  try { localStorage.setItem(STARTER_SEEDED_KEY, '1'); } catch(e) { /* 保存不可でも続行 */ }
}

function saveCurrentDeck() {
  const name = document.getElementById('deck-name-input').value.trim();
  if (!name) { alert('デッキ名を入力してください'); return; }
  if (playerDeck.length !== 30) { alert('30枚のデッキが必要です'); return; }
  const decks = storageLoadDecks();
  decks[name] = {
    cards: playerDeck.map(c => c.id),
    sigilId: selectedSigil ? selectedSigil.id : null,
  };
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
  const entry = decks[sel];
  if (!entry) return;
  playerDeck = [];
  savedDeckCardIds(entry).forEach(id => {
    const card = ALL_CARDS.find(c => c.id === id);
    if (card) playerDeck.push({...card, uid: Math.random()});
  });
  // シジルも保存されていれば合わせて切り替える（旧形式は現状維持）
  const sigilId = savedDeckSigilId(entry);
  if (sigilId) {
    selectedSigil = SIGIL_LIST.find(s => s.id === sigilId) || selectedSigil;
    renderSigilTabs();
  }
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
  ensureStarterDeckSeeded();
  const sel = document.getElementById('saved-deck-select');
  if (!sel) return;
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
    // シジル選択画面は省略し、デッキ構築画面へ直接進む（シジルは構築画面上部で選択）
    showScreen('deck');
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
    G.waveStore = null;
    G.placeSelect = null;
    G.sigilPlaceSelect = null;
    G.pendingSigilId = null;
    G.pendingSigilEcho = false;
    G.sigilEchoQueue = 0; // 複製分キャンセル：残りの複製は打ち切り（元の使用は成立済み）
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
  // プロフィール：タイトル表示と名前入力のプレビュー追随
  renderTitleProfile();
  const profileNameInput = document.getElementById('profile-name-input');
  if (profileNameInput) profileNameInput.addEventListener('input', updateProfilePreview);
  // 初期画面はタイトル（screen-titleがactive初期値）
});
