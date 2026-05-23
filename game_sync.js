// ===== game_sync.js =====
// Host Authoritative アーキテクチャの中核
// - ゲーム状態のシリアライズ / デシリアライズ
// - Guestアクションの受信と適用 (Host側)
// - スナップショットのpush / 受信 (Guest側)
// - 再接続サポート

// ========================================================
// SEEDED RNG (決定論的乱数)
// HostがseedをFirebaseに書き込み、全ランダム処理に使用
// ========================================================
const SyncRng = (() => {
  let _state = 1;

  function seed(s) {
    _state = (s >>> 0) || 1;
  }

  // Mulberry32
  function next() {
    _state |= 0;
    _state = _state + 0x6D2B79F5 | 0;
    let t = Math.imul(_state ^ (_state >>> 15), 1 | _state);
    t ^= t + Math.imul(t ^ (t >>> 7), 61 | t);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  function int(n) { return Math.floor(next() * n); }

  function shuffle(arr) {
    const a = [...arr];
    for (let i = a.length - 1; i > 0; i--) {
      const j = int(i + 1);
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  }

  return { seed, next, int, shuffle };
})();


// ========================================================
// SERIALIZER
// G オブジェクト → JSON安全なプレーンオブジェクト
// ========================================================
function serializeState(G) {
  function serializePlayer(pl) {
    return {
      hp: pl.hp,
      maxHp: pl.maxHp,
      mana: pl.mana,
      maxMana: pl.maxMana,
      deckOutCount: pl.deckOutCount || 0,
      sigilUseCount: pl.sigilUseCount,
      sigilMaxUse: pl.sigilMaxUse,
      sigilDiscount: pl.sigilDiscount || 0,
      sigil: { ...pl.sigil },
      deck: pl.deck.map(serializeCard),
      hand: pl.hand.map(serializeCard),
      field: pl.field.map(serializeCard),
    };
  }

  function serializeCard(c) {
    return {
      id: c.id,
      uid: c.uid,
      name: c.name,
      type: c.type,
      cost: c.cost,
      atk: c.atk,
      hp: c.hp,
      keyword: c.keyword || '',
      trigger: c.trigger || '',
      effect: c.effect || '',
      aiRole: c.aiRole || '',
      currentAtk: c.currentAtk !== undefined ? c.currentAtk : c.atk,
      currentHp:  c.currentHp  !== undefined ? c.currentHp  : c.hp,
      sleeping: !!c.sleeping,
      hasAttacked: !!c.hasAttacked,
      shieldBroken: !!c.shieldBroken,
    };
  }

  return {
    turn: G.turn,
    isPlayerTurn: G.isPlayerTurn,
    playerFirst: G.playerFirst,
    gameOver: G.gameOver,
    rngState: G._rngState || 0,
    player: serializePlayer(G.player),
    enemy: serializePlayer(G.enemy),
    log: (G.log || []).slice(-30),  // 直近30件のみ
  };
}


// ========================================================
// DESERIALIZER
// JSON スナップショット → 動作するGオブジェクト
// リスナーを全再登録する
// ========================================================
function deserializeState(snap) {
  function makeEmptyListeners() {
    return {
      sotListeners: [],
      eotListeners: [],
      oppEotListeners: [],
      oppSotListeners: [],
      oppSummonListeners: [],
      spellListeners: [],
      oppSpellListeners: [],
      healListeners: [],
      damagedListeners: [],
      unitDamagedListeners: [],
      attackListeners: [],
      hpZeroListeners: [],
    };
  }

  function restorePlayer(data) {
    if (!data) return null;
    const pl = {
      hp: data.hp || 25,
      maxHp: data.maxHp || 25,
      mana: data.mana || 0,
      maxMana: data.maxMana || 0,
      deckOutCount: data.deckOutCount || 0,
      sigilUseCount: data.sigilUseCount || 0,
      sigilMaxUse: data.sigilMaxUse || 1,
      sigilDiscount: data.sigilDiscount || 0,
      sigil: { ...(data.sigil || {}) },
      deck:  (data.deck  || []).map(c => ({ ...c })),
      hand:  (data.hand  || []).map(c => ({ ...c })),
      field: (data.field || []).map(c => ({ ...c })),
      ...makeEmptyListeners(),
    };
    return pl;
  }

  const newG = {
    turn: snap.turn,
    isPlayerTurn: snap.isPlayerTurn,
    playerFirst: snap.playerFirst,
    gameOver: snap.gameOver,
    _rngState: snap.rngState,
    player: restorePlayer(snap.player),
    enemy: restorePlayer(snap.enemy),
    selectedCard: null,
    phase: 'main',
    targetingMode: null,
    multiTargetStore: null,
    discardMode: false,
    aiThinking: false,
    aiMemory: { prevPlayerField: [], prevPlayerHp: 25, comboTarget: null },
    aiSkipCards: new Set(),
    log: snap.log || [],
    onlineMode: true,
  };

  // RNGを復元
  SyncRng.seed(newG._rngState);

  // フィールドカードのリスナーを再登録
  // ※onCardEnterField はeffects.js に定義されており G を参照する
  // → 一時的にグローバルGを差し替えてから呼ぶ
  const savedG = G;
  G = newG; // effects.jsのonCardEnterFieldがG.player/G.enemyを参照するため

  newG.player.field.forEach(bc => onCardEnterField(newG.player, bc));
  newG.enemy.field.forEach(bc => onCardEnterField(newG.enemy, bc));

  G = savedG; // 呼び出し元で G = newG とするのでここはsavedGに戻す
  return newG;
}


// ========================================================
// HOST: スナップショットをFirebaseにpush
// ========================================================
async function hostPushSnapshot() {
  if (!Online.roomId || Online.myRole !== 'host') return;

  // RNG状態をGに保存してシリアライズ
  G._rngState = SyncRng._state;
  const snap = serializeState(G);
  snap.seq = Online.actionSeq;

  try {
    const db = firebase.database();
    await db.ref(`rooms/${Online.roomId}/state`).set({
      snapshot: snap,
      turn: G.turn,
      seq: Online.actionSeq,
      updatedAt: firebase.database.ServerValue.TIMESTAMP,
    });
  } catch (e) {
    console.error('[Sync] hostPushSnapshot failed:', e);
  }
}


// ========================================================
// GUEST: スナップショット受信 → G に適用
// ========================================================
function guestApplySnapshot(snap) {
  if (!snap) return;

  const isFirstSnapshot = !G || !G.onlineMode;

  G = deserializeState(snap);
  G.onlineMode  = true;
  Online.myRole  = 'guest';

  // Guest視点ではplayer/enemyを反転して表示
  const tmp   = G.player;
  G.player    = G.enemy;
  G.enemy     = tmp;
  G.isPlayerTurn = !G.isPlayerTurn;

  G.selectedCard = null;
  G.phase        = 'main';

  Online.actionSeq = snap.seq || 0;

  // 初回snapshot受信時 → ゲーム画面に遷移してマリガンを表示
  if (isFirstSnapshot) {
    showScreen('game');
    G.mulliganRemain   = 3;
    G.mulliganSelected = new Set();
    showMulliganModal();
    return;
  }

  if (G.gameOver) {
    renderAll();
    showGameOverFromSnapshot(snap);
    return;
  }

  renderAll();
  syncUIToTurn();
}

function showGameOverFromSnapshot(snap) {
  if (!G.gameOver) return;
  // Hostはplayer=hostで勝敗を記録済みなので、
  // snapshot.player.hp と snapshot.enemy.hp で判定
  // Guestから見るとplayer(=元enemy)のhpで判定
  const overlay = document.getElementById('game-overlay');
  const title   = document.getElementById('overlay-title');
  // G.player = Guest視点のプレイヤー（Hostのenemyだった側）
  const guestWon = G.enemy.hp <= 0;
  title.textContent = guestWon ? 'VICTORY' : 'DEFEAT';
  title.className   = guestWon ? 'win' : 'lose';
  overlay.classList.add('active');
}

function syncUIToTurn() {
  const endBtn = document.getElementById('btn-end-turn');
  if (!endBtn) return;
  endBtn.disabled = !G.isPlayerTurn || G.gameOver;

  const hudPhase = document.getElementById('hud-phase');
  if (hudPhase) {
    hudPhase.textContent = G.isPlayerTurn ? 'あなたのターン' : '相手のターン';
  }
}


// ========================================================
// GUEST: アクション送信
// seqを付与してFirebaseのactionsノードに書き込む
// ========================================================
async function sendAction(action) {
  if (Online.myRole !== 'guest') return;

  Online.actionSeq = (Online.actionSeq || 0) + 1;
  const seq = Online.actionSeq;

  const payload = {
    uid: Online.myUid,
    seq: seq,
    type: action.type,
    payload: action.payload || {},
    ts: firebase.database.ServerValue.TIMESTAMP,
  };

  try {
    const db = firebase.database();
    await db.ref(`rooms/${Online.roomId}/actions/${seq}`).set(payload);
  } catch (e) {
    console.error('[Sync] sendAction failed:', e);
  }
}


// ========================================================
// HOST: アクション受信と適用
// ========================================================
function hostStartListeningActions() {
  if (Online.myRole !== 'host') return;

  const db = firebase.database();
  Online.actionSeq = Online.actionSeq || 0;

  db.ref(`rooms/${Online.roomId}/actions`).on('child_added', async (snap) => {
    const action = snap.val();
    if (!action) return;

    // 過去に処理済みのseqは無視
    if (action.seq <= Online.lastAppliedSeq) return;
    Online.lastAppliedSeq = action.seq;

    // Guestからのアクションのみ処理
    if (action.uid !== Online.guestUid) return;

    // Hostのターン中のアクションは無視
    if (G.isPlayerTurn) return; // Hostのターン = Guestは操作不可

    try {
      await applyGuestAction(action.type, action.payload);
      await hostPushSnapshot();
    } catch (e) {
      console.error('[Sync] applyGuestAction failed:', e, action);
    }
  });
}


// ========================================================
// HOST: Guest アクションをGに適用
// ========================================================
async function applyGuestAction(type, payload) {
  // G.player = Hostのプレイヤー, G.enemy = Guest(=相手)
  // Guest視点のactionsはGuest目線で書かれている
  // → ここではHostから見た"enemy"がGuestなので
  //   G.playerとG.enemyを一時反転してcore.jsの関数を呼ぶ

  // 一時反転ヘルパー
  const withGuestPerspective = (fn) => {
    const tmp = G.player;
    G.player  = G.enemy;
    G.enemy   = tmp;
    G.isPlayerTurn = true; // Guest側は「自分のターン」として処理
    fn();
    G.player  = G.enemy;
    G.enemy   = tmp;
    G.isPlayerTurn = false; // 処理後にHostのターンフラグに戻す
  };

  switch (type) {
    case 'play-card': {
      const { handIdx, targetType, targetSide, targetIdx, targetIdxs } = payload;
      const target = resolveTarget(targetType, targetSide, targetIdx, targetIdxs, true);
      withGuestPerspective(() => {
        executePlayCard(G.player, handIdx, target);
      });
      break;
    }

    case 'attack': {
      const { attackerIdx, targetType, targetIdx } = payload;
      withGuestPerspective(() => {
        const attacker = G.player.field[attackerIdx];
        if (!attacker) return;
        let target;
        if (targetType === 'face') {
          target = { type: 'face' };
        } else {
          const defCard = G.enemy.field[targetIdx];
          if (!defCard) return;
          target = { type: 'unit', card: defCard };
        }

        // 守護チェック
        const hasGuard = G.enemy.field.some(c => c.type === 'ユニット' && c.keyword && c.keyword.includes('守護'));
        const isHidden = attacker.keyword?.includes('隠密');
        if (!isHidden && hasGuard && target.type !== 'unit') return;
        if (!isHidden && hasGuard && target.type === 'unit' && !target.card.keyword.includes('守護')) return;

        executeAttack(G.player, attacker, G.enemy, target);
        cleanDeadUnits();
        checkHp(G.player);
        checkHp(G.enemy);
      });
      break;
    }

    case 'use-sigil': {
      const { sigilId, targetType, targetSide, targetIdx } = payload;
      const target = resolveTarget(targetType, targetSide, targetIdx, null, true);
      withGuestPerspective(() => {
        // G.player.sigilがguestのもの（反転済み）
        const cost = Math.max(0, 2 - (G.player.sigilDiscount || 0));
        if (G.player.mana < cost) return;
        if (G.player.sigilUseCount >= G.player.sigilMaxUse) return;
        G.player.mana -= cost;
        G.player.sigilUseCount++;

        // executeSigilのロジックをここに直接実装
        const hp = G.player.sigil;
        switch (hp.id) {
          case 'burn':
            if (target && target.type === 'face') dealDamage(G.enemy, 1);
            else if (target && target.card) dealDamageToUnit(target.card, 1);
            else dealDamage(G.enemy, 1);
            addLog('（相手）シジル発動：焦熱', 'damage');
            break;
          case 'mid':
            spawnToken(G.player, { id:'tok_mid', name:'フェアリー', type:'ユニット', cost:0, atk:1, hp:1, keyword:'', trigger:'', effect:'' });
            addLog('（相手）シジル発動：召喚', 'important');
            break;
          case 'draw':
            drawCard(G.player);
            addLog('（相手）シジル発動：叡智', 'important');
            break;
          case 'heal':
            if (target && target.type === 'ally') applyHeal(G.player, 2, null);
            else if (target && target.card && target.isAlly) target.card.currentHp = Math.min(target.card.hp, target.card.currentHp + 2);
            else applyHeal(G.player, 2, null);
            addLog('（相手）シジル発動：治癒', 'heal');
            break;
          case 'buff':
            if (target && target.card) { target.card.currentAtk++; addLog('（相手）シジル発動：鼓舞', 'heal'); }
            break;
          case 'debuff':
            if (target && target.card) { applyDebuffToUnit(target.card, -1, 0); addLog('（相手）シジル発動：衰弱', 'damage'); }
            break;
        }
        cleanDeadUnits();
        checkHp(G.enemy);
      });
      break;
    }

    case 'end-turn': {
      // Guestのターン終了 → Hostがターン処理を実行
      withGuestPerspective(() => {
        triggerEndOfTurn(G.player);       // Guest側のEOT
        triggerOppEndOfTurn(G.enemy);     // Host側のOppEOT
      });
      cleanDeadUnits();
      checkHp(G.player);
      checkHp(G.enemy);
      if (G.gameOver) break;

      // HostのターンへSwitchOver
      G.isPlayerTurn = true;
      G.turn++;
      addLog(`--- あなたのターン ${G.turn} ---`, 'important');
      startTurnOnline('host');
      break;
    }

    case 'discard': {
      const { handIdx } = payload;
      withGuestPerspective(() => {
        if (handIdx >= 0 && handIdx < G.player.hand.length) {
          const discarded = G.player.hand.splice(handIdx, 1)[0];
          addLog(`（相手）「${discarded.name}」を捨てた`, 'damage');
          G.discardMode = false;
          G.phase = 'main';
        }
      });
      break;
    }

    case 'mulligan-done': {
      Online.guestMulliganDone = true;
      checkBothMulliganDone();
      break;
    }
  }
}


// ========================================================
// ターゲット解決ヘルパー
// payload の targetType/targetSide/targetIdx → card参照に変換
// isGuestPerspective: true=G反転済み視点
// ========================================================
function resolveTarget(targetType, targetSide, targetIdx, targetIdxs, isGuestPerspective) {
  if (!targetType) return null;

  // isGuestPerspective=true の時点でG.player=Guest, G.enemy=Host
  const myField   = G.player.field;
  const oppField  = G.enemy.field;

  switch (targetType) {
    case 'face':
      return { type: 'face' };

    case 'ally-face':
      return { type: 'ally' };

    case 'unit': {
      const field = targetSide === 'player' ? myField : oppField;
      const card  = field[targetIdx];
      if (!card) return null;
      return { type: 'unit', card };
    }

    case 'shrine': {
      const field = targetSide === 'player' ? myField : oppField;
      const card  = field[targetIdx];
      if (!card) return null;
      return { type: 'shrine', card };
    }

    case 'multi': {
      if (!targetIdxs) return null;
      const targets = targetIdxs.map(({ side, idx }) => {
        const field = side === 'player' ? myField : oppField;
        const card  = field[idx];
        return card ? { type: 'unit', card } : null;
      }).filter(Boolean);
      return { type: 'multi', targets };
    }

    default:
      return null;
  }
}


// ========================================================
// オンライン専用ターン開始処理
// ========================================================
function startTurnOnline(perspective) {
  // perspective: 'host' | 'guest'
  const isMyTurn = perspective === 'host' ? G.isPlayerTurn : !G.isPlayerTurn;

  // 現在手番のプレイヤーを確定（Host視点のG）
  const turnPl = G.isPlayerTurn ? G.player : G.enemy;
  const oppPl  = G.isPlayerTurn ? G.enemy  : G.player;

  // マナ増加
  turnPl.maxMana = Math.min(10, turnPl.maxMana + 1);
  turnPl.mana    = turnPl.maxMana;
  turnPl.sigilUseCount = 0;

  // ドロー（先攻1ターン目はなし）
  const isFirstTurnFirstPlayer = G.turn === 1 && G.isPlayerTurn === G.playerFirst;
  if (!isFirstTurnFirstPlayer) drawCard(turnPl);

  // 睡眠解除・攻撃フラグリセット
  turnPl.field.forEach(c => { c.hasAttacked = false; });

  // SOTトリガー
  triggerStartOfTurn(turnPl);
  triggerOppStartOfTurn(oppPl);

  // 確認バー非表示
  const bar = document.getElementById('card-confirm-bar');
  if (bar) bar.classList.remove('active');

  // AI用スキップリストリセット
  G.aiSkipCards = new Set();

  if (G.isPlayerTurn) {
    addLog(`--- あなたのターン ${G.turn} ---`, 'important');
    document.getElementById('btn-end-turn').disabled = false;
  } else {
    addLog(`--- 相手のターン ${G.turn} ---`, 'important');
    document.getElementById('btn-end-turn').disabled = true;
  }

  renderAll();
}


// ========================================================
// マリガン完了チェック（Host側）
// ========================================================
function onlineMulliganDone() {
  if (Online.myRole === 'host') {
    Online.hostMulliganDone = true;
  } else {
    // Guest: Firebaseにmulligan-doneアクションを送信
    sendAction({ type: 'mulligan-done', payload: {} });
  }
  checkBothMulliganDone();
}

function checkBothMulliganDone() {
  if (Online.myRole !== 'host') return;
  if (Online.hostMulliganDone && Online.guestMulliganDone) {
    // 両者準備完了 → ゲーム開始
    G.isPlayerTurn = G.playerFirst;
    G.turn = 1;
    startTurnOnline('host');
    hostPushSnapshot();
    renderAll();
  }
}


// ========================================================
// RECONNECT: 接続復帰時にsnapshotを再取得して再構築
// ========================================================
async function reconnectAndRestore() {
  if (!Online.roomId) return;

  console.log('[Sync] 再接続: snapshotを取得中...');
  showOnlineStatus('再接続中...');

  try {
    const db = firebase.database();
    const snap = await db.ref(`rooms/${Online.roomId}/state`).get();
    const data = snap.val();
    if (!data || !data.snapshot) {
      showOnlineStatus('状態の取得に失敗しました');
      return;
    }

    Online.actionSeq = data.seq || 0;

    if (Online.myRole === 'guest') {
      guestApplySnapshot(data.snapshot);
    } else {
      // Hostの場合は自分のGが正本なのでrenderAllのみ
      renderAll();
    }

    showOnlineStatus('');
    console.log('[Sync] 再接続: 復元完了');
  } catch (e) {
    console.error('[Sync] reconnect failed:', e);
    showOnlineStatus('再接続に失敗しました。ページを更新してください。');
  }
}

function showOnlineStatus(msg) {
  let el = document.getElementById('online-status-banner');
  if (!el) {
    el = document.createElement('div');
    el.id = 'online-status-banner';
    el.style.cssText = [
      'position:fixed', 'top:0', 'left:0', 'right:0',
      'background:rgba(0,0,0,0.85)', 'color:#facc15',
      'text-align:center', 'padding:0.5rem',
      'font-size:0.9rem', 'z-index:99999',
      'display:none',
    ].join(';');
    document.body.appendChild(el);
  }
  if (msg) {
    el.textContent = msg;
    el.style.display = 'block';
  } else {
    el.style.display = 'none';
  }
}


// ========================================================
// 接続状態モニタリング
// ========================================================
function startConnectionMonitor() {
  const connRef = firebase.database().ref('.info/connected');
  let firstCall = true;
  connRef.on('value', (snap) => {
    if (snap.val() === false) {
      if (!firstCall) showOnlineStatus('接続が切れています... 再接続中');
      Online.wasDisconnected = true;
    } else {
      showOnlineStatus('');
      // 初回接続は無視、2回目以降の再接続のみ復元処理
      if (!firstCall && Online.roomId && Online.wasDisconnected) {
        Online.wasDisconnected = false;
        reconnectAndRestore();
      }
      firstCall = false;
    }
  });
}
