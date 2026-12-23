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

  return { seed, next, int, shuffle, getState: () => _state };
})();


// ========================================================
// SERIALIZER
// G オブジェクト → JSON安全なプレーンオブジェクト
// ========================================================
function serializeState(G) {
  function serializePlayer(pl) {
    return {
      // プロフィール（名前・アイコンID）。Guest側で正規化して表示する
      profile: pl.profile ? { name: pl.profile.name ?? null, iconId: pl.profile.iconId ?? null } : null,
      hp: pl.hp,
      maxHp: pl.maxHp,
      mana: pl.mana,
      maxMana: pl.maxMana,
      deckOutCount: pl.deckOutCount || 0,
      sigilUseCount: pl.sigilUseCount,
      sigilMaxUse: pl.sigilMaxUse,
      sigilBonusUses: pl.sigilBonusUses || 0,
      sigilDiscount: pl.sigilDiscount || 0,
      extraSigils: [...(pl.extraSigils || [])],
      sigil: { ...pl.sigil },
      deck: pl.deck.map(serializeCard),
      hand: pl.hand.map(serializeCard),
      field: pl.field.map(serializeCard),
      graveyard: (pl.graveyard || []).map(serializeCard),
    };
  }

  function serializeCard(c) {
    return {
      id: c.id,
      uid: c.uid,
      name: c.name,
      type: c.type,
      // トークンコストも運ぶ。古い生成経路で cost が欠けていれば表から補う
      cost: c.cost !== undefined ? c.cost
        : (typeof TOKEN_COSTS !== 'undefined' ? (TOKEN_COSTS[c.id] ?? null) : null),
      atk: c.atk ?? null,
      hp: c.hp ?? null,
      keyword: c.keyword || '',
      trigger: c.trigger || '',
      effect: c.effect || '',
      aiRole: c.aiRole || '',
      currentAtk: c.currentAtk !== undefined ? c.currentAtk : (c.atk ?? null),
      currentHp:  c.currentHp  !== undefined ? c.currentHp  : (c.hp ?? null),
      sleeping: !!c.sleeping,
      sleepSkipEot: c.sleepSkipEot || 0, // バンシーの長期睡眠の残りスキップ回数
      sleepAttacked: !!c.sleepAttacked, // hasAttackedが睡眠由来か（オーラ起床で解除可）
      hasAttacked: !!c.hasAttacked,
      shieldBroken: !!c.shieldBroken,
      armor: c.armor || 0, // 付与された装甲（両画面で一致させる）
      keywordNullified: !!c.keywordNullified, // キーワード無効化済み（元装甲も消えた状態を両画面で一致させる）
      effectNullified: !!c.effectNullified, // 効果のみ無効化済み（キーワード・装甲は残る状態を両画面で一致させる）
      condKwApplied: !!c._condKwApplied, // 条件キーワード（ヴリコラカス）付与済み状態
      condKwChecked: !!c._condKwChecked, // 条件キーワード判定済み（復元時に再判定しない）
      // 黄泉返りの帰還スケジュール：元の持ち主（Host座標のplayer/enemy）
      discountApplied: !!c._discountApplied, // シジル割引の二重付与防止
      reviveReturnOwner: c._reviveOwner
        ? (c._reviveOwner === G.player ? 'player' : 'enemy') : null,
      isToken: !!(c._isToken || c.isToken ||
        (typeof c.id === 'string' && c.id.startsWith('tok_'))),
      // 盤面5枠の位置（両画面で配置を揃える）。場に出ていないカードは
      // _slot が undefined のままなので null にする。undefined を含む
      // オブジェクトは Firebase が書き込み自体を拒否し、snapshotが
      // 一切届かなくなってゲストがデッキ画面で止まる（Ver.2026.12.23c修正）
      slot: Number.isInteger(c._slot) ? c._slot : null,
    };
  }

  return {
    turn: G.turn,
    isPlayerTurn: G.isPlayerTurn,
    playerFirst: G.playerFirst,
    gameOver: G.gameOver,
    winner: G.winner || null, // Host座標の勝者（player=Host / enemy=Guest）。降参の伝達に使う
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
      allyEnterListeners: [],
      spellListeners: [],
      oppSpellListeners: [],
      healListeners: [],
      damagedListeners: [],
      unitDamagedListeners: [],
      attackListeners: [],
      hpZeroListeners: [],
    };
  }

  // 旧snapshot互換：トークンコスト設定前に保存された盤面・手札のトークンは
  // cost が 0 / 欠落しているため、TOKEN_COSTS（元カードのあるトークンは定義）から補う。
  // キメラ（tok_c78）は可変コストが保存済みなので触らない
  function restoreCard(c) {
    const card = { ...c };
    if (Number.isInteger(card.slot)) card._slot = card.slot;
    if (card.discountApplied) card._discountApplied = true;
    if (card.condKwApplied) card._condKwApplied = true;
    if (card.condKwChecked) card._condKwChecked = true;
    const isTok = card.isToken || (typeof card.id === 'string' && card.id.startsWith('tok_'));
    if (isTok && !card.cost) {
      if (typeof TOKEN_COSTS !== 'undefined' && TOKEN_COSTS[card.id] !== undefined) {
        card.cost = TOKEN_COSTS[card.id];
      } else {
        const def = ALL_CARDS.find(d => d.id === card.id);
        if (def) card.cost = def.cost;
      }
    }
    return card;
  }

  function restorePlayer(data) {
    if (!data) return null;
    const pl = {
      profile: (typeof normalizeProfile === 'function')
        ? normalizeProfile(data.profile) : (data.profile || null),
      // || だとHP0（決着）が25に戻って勝敗が逆転するため ?? を使う
      hp: data.hp ?? 25,
      maxHp: data.maxHp ?? 25,
      mana: data.mana ?? 0,
      maxMana: data.maxMana ?? 0,
      deckOutCount: data.deckOutCount ?? 0,
      sigilUseCount: data.sigilUseCount ?? 0,
      sigilMaxUse: data.sigilMaxUse ?? 1,
      sigilBonusUses: data.sigilBonusUses ?? 0,
      sigilDiscount: data.sigilDiscount ?? 0,
      extraSigils: Array.isArray(data.extraSigils) ? [...data.extraSigils] : [],
      sigil: { ...(data.sigil || {}) },
      deck:  (data.deck  || []).map(restoreCard),
      hand:  (data.hand  || []).map(restoreCard),
      field: (data.field || []).map(restoreCard),
      graveyard: (data.graveyard || []).map(restoreCard),
      ...makeEmptyListeners(),
    };
    return pl;
  }

  const newG = {
    turn: snap.turn,
    isPlayerTurn: snap.isPlayerTurn,
    playerFirst: snap.playerFirst,
    gameOver: snap.gameOver,
    winner: snap.winner || null,
    _rngState: snap.rngState,
    player: restorePlayer(snap.player),
    enemy: restorePlayer(snap.enemy),
    selectedCard: null,
    phase: 'main',
    targetingMode: null,
    multiTargetStore: null,
    waveStore: null,
    discardMode: false,
    aiThinking: false,
    aiMemory: { prevPlayerField: [], prevPlayerHp: 25, comboTarget: null },
    aiSkipCards: new Set(),
    log: snap.log || [],
    onlineMode: true,
  };

  // RNGを復元
  SyncRng.seed(newG._rngState);

  // 黄泉返りの帰還スケジュールを持ち主オブジェクトへの参照に戻す
  // （Guest側でplayer/enemyを反転しても参照先は正しい側を指す）
  [newG.player, newG.enemy].forEach(pl => {
    pl.field.forEach(c => {
      if (c.reviveReturnOwner === 'player') c._reviveOwner = newG.player;
      else if (c.reviveReturnOwner === 'enemy') c._reviveOwner = newG.enemy;
      delete c.reviveReturnOwner;
    });
  });

  // フィールドカードのリスナーを再登録
  // ※onCardEnterField はeffects.js に定義されており G を参照する
  // → 一時的にグローバルGを差し替えてから呼ぶ
  const savedG = G;
  G = newG; // effects.jsのonCardEnterFieldがG.player/G.enemyを参照するため

  newG.player.field.forEach(bc => onCardEnterField(newG.player, bc, { skipConditionalKeywords: true }));
  newG.enemy.field.forEach(bc => onCardEnterField(newG.enemy, bc, { skipConditionalKeywords: true }));

  G = savedG; // 呼び出し元で G = newG とするのでここはsavedGに戻す
  return newG;
}


// Firebase Realtime Database は undefined を含む値を書き込み拒否する。
// serializeState 側で null 化するのが本筋だが、将来項目が増えたときに
// 同じ事故（snapshotが一切届かずゲストが止まる）を起こさないよう、
// 送信直前にも undefined を再帰的に null へ落とす防御を入れる。
function sanitizeForFirebase(v) {
  if (v === undefined) return null;
  if (Array.isArray(v)) return v.map(sanitizeForFirebase);
  if (v && typeof v === 'object') {
    const out = {};
    for (const k of Object.keys(v)) out[k] = sanitizeForFirebase(v[k]);
    return out;
  }
  return v;
}


// ========================================================
// HOST: スナップショットをFirebaseにpush
// ========================================================
async function hostPushSnapshot() {
  if (!Online.roomId || Online.myRole !== 'host') return;

  // RNG状態をGに保存してシリアライズ
  G._rngState = SyncRng.getState();
  // snapshot専用の単調増加seq（Guestアクションのseqとは分離する）
  Online.snapshotSeq = (Online.snapshotSeq || 0) + 1;
  const snap = serializeState(G);
  snap.seq = Online.snapshotSeq;

  try {
    const db = firebase.database();
    await db.ref(`rooms/${Online.roomId}/state`).set(sanitizeForFirebase({
      snapshot: snap,
      turn: G.turn,
      seq: Online.snapshotSeq,
      updatedAt: firebase.database.ServerValue.TIMESTAMP,
    }));
    // 決着後は部屋データを後始末する（Guestが最終snapshotを受け取る猶予を置く）
    if (G.gameOver && !Online._cleanupScheduled) {
      Online._cleanupScheduled = true;
      const roomId = Online.roomId;
      setTimeout(() => {
        firebase.database().ref(`rooms/${roomId}`).remove().catch(() => {});
      }, 60000);
    }
  } catch (e) {
    // ホスト画面で無言のまま進むと、ゲストだけが止まって原因が見えない。
    // 画面上部に知らせる（成功したら消す）
    console.error('[Sync] hostPushSnapshot failed:', e);
    if (typeof showOnlineStatus === 'function') {
      showOnlineStatus('対戦状態の送信に失敗しました: ' + e.message);
    }
    return;
  }
  if (typeof showOnlineStatus === 'function') showOnlineStatus('');
}


// ========================================================
// GUEST: スナップショット受信 → G に適用
// ========================================================
function guestApplySnapshot(snap) {
  if (!snap) return;

  // 同じページで2戦目に入ると前戦のG.onlineModeが残るため、
  // onlineReadyToStartで立てる _awaitingFirstSnapshot でも初回と判定する
  const isFirstSnapshot = !!Online._awaitingFirstSnapshot || !G || !G.onlineMode;
  // c62の捨てる選択中なら、snapshotで盤面が差し替わっても選択状態を維持する
  const wasDiscarding = !isFirstSnapshot && G.phase === 'discard';
  const wasSearching = !isFirstSnapshot && G.phase === 'search';
  const prevSearchMode = wasSearching ? G.searchMode : null;

  G = deserializeState(snap);
  G.onlineMode  = true;
  Online.myRole  = 'guest';

  // Guest視点ではplayer/enemyを反転して表示
  const tmp   = G.player;
  G.player    = G.enemy;
  G.enemy     = tmp;
  G.isPlayerTurn = !G.isPlayerTurn;

  G.selectedCard = null;
  G.phase        = wasDiscarding ? 'discard' : wasSearching ? 'search' : 'main';
  G.discardMode  = wasDiscarding;
  G.searchMode   = prevSearchMode;

  Online.lastSnapshotSeq = snap.seq || 0;

  // 初回snapshot受信時 → ゲーム画面に遷移してマリガンを表示
  if (isFirstSnapshot) {
    Online._awaitingFirstSnapshot = false;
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
  // 勝者情報があればそれを正とする（降参はHPに現れないため）。
  // snap.winner はHost座標：'enemy'（=Guest）が勝者ならGuestの勝ち
  // G.player = Guest視点のプレイヤー（Hostのenemyだった側）
  const guestWon = snap.winner ? snap.winner === 'enemy' : G.enemy.hp <= 0;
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

  // 呼び出し側は {type, handIdx, targetType, ...} の平坦な形と
  // {type, payload:{...}} の形が混在しているため、どちらでも詳細を送る
  const { type, payload: nested, ...rest } = action;
  const payload = {
    uid: Online.myUid,
    seq: seq,
    type: type,
    payload: nested || rest,
    ts: firebase.database.ServerValue.TIMESTAMP,
  };

  try {
    const db = firebase.database();
    await db.ref(`rooms/${Online.roomId}/actions/${seq}`).set(sanitizeForFirebase(payload));
  } catch (e) {
    console.error('[Sync] sendAction failed:', e);
    if (typeof showOnlineStatus === 'function') {
      showOnlineStatus('操作の送信に失敗しました: ' + e.message);
    }
  }
}


// ========================================================
// HOST: アクション受信と適用
// ========================================================
function hostStartListeningActions() {
  if (Online.myRole !== 'host') return;

  const db = firebase.database();
  Online.actionSeq = Online.actionSeq || 0;
  // アクションは到着順に直列処理する（play-card→discard等の順序を守る）
  let queue = Promise.resolve();

  db.ref(`rooms/${Online.roomId}/actions`).on('child_added', (snap) => {
    const action = snap.val();
    if (!action) return;
    queue = queue.then(async () => {
      // Guestからのアクションのみ処理
      if (action.uid !== Online.guestUid) return;
      // 過去に処理済みのseqは無視
      if (action.seq <= Online.lastAppliedSeq) return;

      // Hostのターン中の通常アクションは無視するが、マリガン完了と降参は常時受け付ける
      // （Host先攻だとGuestのマリガン完了がHostターン中に届くため。
      //   降参は相手ターン中でもできる）
      if (G.isPlayerTurn && action.type !== 'mulligan-done' && action.type !== 'surrender') {
        Online.lastAppliedSeq = action.seq;
        return;
      }

      try {
        await applyGuestAction(action.type, action.payload || {});
        Online.lastAppliedSeq = action.seq;
        // 適用中（盤面反転中）の描画は止めてあるので、Host視点で描き直す。
        // シジル・捨てる選択等、適用側に描画がないアクションもこれで反映される
        renderAll();
        await hostPushSnapshot();
      } catch (e) {
        console.error('[Sync] applyGuestAction failed:', e, action);
        renderAll(); // 失敗時も表示をHost視点に戻す
      }
    });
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
    const prevTurn = G.isPlayerTurn;
    G.player  = G.enemy;
    G.enemy   = tmp;
    G.isPlayerTurn = true; // Guest側は「自分のターン」として処理
    G._applyingGuestAction = true; // 適用中の再送信・選択UI表示を抑止する
    try {
      fn();
    } finally {
      G._applyingGuestAction = false;
      // 反転を正確に戻す（player=Host, enemy=Guest）
      const guest = G.player;
      G.player  = tmp;
      G.enemy   = guest;
      G.isPlayerTurn = prevTurn;
    }
  };

  switch (type) {
    case 'play-card': {
      const { handIdx, targetType, targetSide, targetIdx, targetIdxs, slot, waveDiscardIdx } = payload;
      withGuestPerspective(() => {
        // 対象解決は盤面反転の中で行う（targetSide:'player' はGuestの場）
        const target = resolveTarget(targetType, targetSide, targetIdx, targetIdxs, true);
        // 崩壊の波動：捨て札index（使用前の手札の並び）を対象情報に載せる。
        // 完全一致の検証は executePlayCard 側で行い、不一致なら返金される。
        if (target && Number.isInteger(waveDiscardIdx)) {
          target.type = 'wave';
          target.discardIdx = waveDiscardIdx;
        }
        executePlayCard(G.player, handIdx, target, slot);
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
      const { sigilId, targetType, targetSide, targetIdx, slot, echo } = payload;
      withGuestPerspective(() => {
        const target = resolveTarget(targetType, targetSide, targetIdx, null, true);
        // G.playerがguest（反転済み）。選んだ種類は、天魔の魔女で全シジル追加済みの場合のみ自分のシジル以外を許可
        const hp = SIGIL_LIST.find(s => s.id === sigilId) || G.player.sigil;
        if (hp.id !== G.player.sigil.id && !(G.player.extraSigils || []).includes(hp.id)) return;
        // 対象制限の検証（細工ペイロード対策）：焦熱・衰弱は相手側のみ、治癒・鼓舞は自軍側のみ
        const targetInEnemy = target && target.card && G.enemy.field.includes(target.card);
        const targetInAlly = target && target.card && G.player.field.includes(target.card);
        const targetOk =
          hp.id === 'burn' ? ((target && target.type === 'face') || targetInEnemy || !target)
          : hp.id === 'debuff' ? targetInEnemy
          : hp.id === 'heal' ? ((target && target.type === 'ally') || targetInAlly || !target)
          : hp.id === 'buff' ? targetInAlly
          : true;
        if (!targetOk) return;
        // フォルトゥナ複製：Guestの場にフォルトゥナがいる場合のみ、0コスト・回数不消費で許可
        if (echo && fortunaCount(G.player) === 0) return;
        const cost = echo ? 0 : Math.max(0, 2 - (G.player.sigilDiscount || 0));
        if (G.player.mana < cost) return;
        if (!echo && G.player.sigilUseCount >= sigilUseLimit(G.player)) return;
        // 召喚シジルで盤面満員なら消費なしで拒否（Guest側も無消費で止まる仕様）
        if (hp.id === 'mid' && G.player.field.length >= FIELD_SLOTS) return;
        G.player.mana -= cost;
        if (!echo) G.player.sigilUseCount++;
        const logPrefix = echo ? '（相手）フォルトゥナ複製：シジル発動：' : '（相手）シジル発動：';

        // executeSigilのロジックをここに直接実装
        switch (hp.id) {
          case 'burn':
            if (target && target.type === 'face') dealDamage(G.enemy, 1);
            else if (targetInEnemy) dealDamageToUnit(target.card, 1);
            else dealDamage(G.enemy, 1);
            addLog(logPrefix + '焦熱', 'damage');
            break;
          case 'mid':
            // Guestが選んだ枠に召喚。枠が埋まっていれば左端の空き枠へフォールバック
            spawnToken(G.player, { id:'tok_mid', name:'フェアリー', type:'ユニット', cost:1, atk:1, hp:1, keyword:'', trigger:'', effect:'' }, slot);
            addLog(logPrefix + '召喚', 'important');
            break;
          case 'draw':
            drawCard(G.player);
            addLog(logPrefix + '叡智', 'important');
            break;
          case 'heal':
            if (target && target.type === 'ally') applyHeal(G.player, 2, null);
            else if (targetInAlly) target.card.currentHp = Math.min(target.card.hp, target.card.currentHp + 2);
            else applyHeal(G.player, 2, null);
            addLog(logPrefix + '治癒', 'heal');
            break;
          case 'buff':
            if (targetInAlly) { target.card.currentAtk++; addLog(logPrefix + '鼓舞', 'heal'); }
            break;
          case 'debuff':
            if (targetInEnemy) { applyDebuffToUnit(target.card, -1, 0); addLog(logPrefix + '衰弱', 'damage'); }
            break;
        }
        cleanDeadUnits();
        onSigilUsed(G.player); // フィル・ハイン（Guest側・複製も1回分）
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

      // HostのターンへSwitchOver（ターン数は先攻の番に戻る時だけ進める）
      G.isPlayerTurn = true;
      if (G.playerFirst) G.turn++;
      addLog(`--- あなたのターン ${G.turn} ---`, 'important');
      startTurnOnline('host');
      break;
    }

    case 'discard': {
      const { handIdx } = payload;
      withGuestPerspective(() => {
        if (handIdx >= 0 && handIdx < G.player.hand.length) {
          const discarded = G.player.hand.splice(handIdx, 1)[0];
          sendToGraveyard(G.player, discarded);
          addLog(`（相手）「${discarded.name}」を捨てた`, 'damage');
          G.discardMode = false;
          G.phase = 'main';
        }
      });
      break;
    }

    case 'search-choice': {
      // c103/c104サーチ／c113フギン／c114ムニン：Guestの選択を検証して適用する。
      // 直前の play-card 適用で控えた期待値と、Guest側の実在を確認する
      const pending = G._pendingSearch;
      if (pending && pending.kind === 'lookTop') {
        const amount = pending.amount || 4;
        const picked = G.enemy.deck.slice(0, amount).find(c => c.id === payload.cardId);
        if (picked) resolveLookTopPick(G.enemy, amount, picked);
        G._pendingSearch = null;
      } else if (pending && pending.kind === 'recoverSpell') {
        const picked = graveyardSpells(G.enemy).find(c => c.id === payload.cardId);
        if (picked) recoverSpellFromGraveyard(G.enemy, picked);
        G._pendingSearch = null;
      } else if (pending && pending.kind === 'recoverUnit') {
        // c136カロン：Guestの墓地ユニット選択を検証して手札へ
        const picked = graveyardUnits(G.enemy).find(c => c.id === payload.cardId);
        if (picked) recoverFromGraveyard(G.enemy, picked);
        G._pendingSearch = null;
      } else if (pending && pending.kind === 'reviveMulti') {
        // c140アズラエル：Guestの選択（最大count体・0体可）を検証して場へ。
        // 墓地15枚条件は登場時判定済み。空き枠を超える分は出さない。
        const ids = Array.isArray(payload.cardIds) ? payload.cardIds : [];
        const maxCount = Math.min(pending.count || 2, FIELD_SLOTS - G.enemy.field.length);
        ids.slice(0, Math.max(0, maxCount)).forEach(id => {
          const entry = graveyardUnits(G.enemy).find(c => c.id === id);
          if (entry) reviveUnitFromGraveyard(G.enemy, entry, undefined,
            { grantHaste: false, returnAtOppEot: false });
        });
        G._pendingSearch = null;
      } else if (pending && pending.kind === 'revive') {
        // c120黄泉返り：Guestの墓地ユニット選択を検証して、選んだ枠に蘇生する
        const picked = graveyardUnits(G.enemy).find(c => c.id === payload.cardId);
        if (picked) reviveUnitFromGraveyard(G.enemy, picked, pending.slot);
        G._pendingSearch = null;
      } else if (pending && pending.filter) {
        const idx = G.enemy.deck.findIndex(c =>
          c.id === payload.cardId && searchFilterMatch(c, pending.filter));
        if (idx >= 0) {
          const picked = G.enemy.deck.splice(idx, 1)[0];
          G.enemy.hand.push(picked);
          shuffleDeck(G.enemy);
          const f = pending.filter;
          const range = f.maxCost !== undefined ? `コスト${f.maxCost}以下の`
            : f.minCost !== undefined ? `コスト${f.minCost}以上の` : '';
          addLog(`相手：デッキから${range}${f.type || 'ユニット'}1枚を手札に加えた`, 'important');
        }
        G._pendingSearch = null;
      }
      break;
    }

    case 'sigil-add': {
      // c100天魔の魔女：Guestが選んだ追加シジルを検証して適用する
      const chosen = SIGIL_LIST.find(s => s.id === payload.sigilId);
      G.enemy.extraSigils = G.enemy.extraSigils || [];
      if (chosen && chosen.id !== G.enemy.sigil.id
          && !G.enemy.extraSigils.includes(chosen.id)) {
        G.enemy.extraSigils.push(chosen.id);
        addLog(`天魔の魔女：相手のシジルに「${chosen.name}」が追加された`, 'important');
      }
      break;
    }

    case 'surrender': {
      // Guestの降参：Hostの勝ちで確定し、最終スナップショットでGuestへ伝える
      // （対戦開始前・終了後の降参は無視する）
      if (!G.gameOver && (G.player.maxMana > 0 || G.enemy.maxMana > 0)) {
        finishGame(true, 'guest-surrender');
      }
      break;
    }

    case 'mulligan-done': {
      // Guestの引き直し結果（手札・デッキの並び）をuidで再現する
      const { handUids, deckUids } = payload;
      if (Array.isArray(handUids) && Array.isArray(deckUids)) {
        const pool = new Map([...G.enemy.hand, ...G.enemy.deck].map(c => [String(c.uid), c]));
        const hand = handUids.map(u => pool.get(String(u)));
        const deck = deckUids.map(u => pool.get(String(u)));
        if (hand.every(Boolean) && deck.every(Boolean) &&
            hand.length + deck.length === pool.size) {
          G.enemy.hand = hand;
          G.enemy.deck = deck;
        }
      }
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
    case 'self':
      // 登場したユニット自身が対象（c117レプラホーン等）
      return { type: 'self', isAlly: true };
    case 'face':
      return { type: 'face' };

    case 'ally-face':
      return { type: 'ally' };

    case 'unit': {
      const field = targetSide === 'player' ? myField : oppField;
      const card  = field[targetIdx];
      if (!card) return null;
      return { type: 'unit', card, isAlly: targetSide === 'player' };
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
        return card ? { type: 'unit', card, isAlly: side === 'player' } : null;
      }).filter(Boolean);
      return { type: 'multi', targets };
    }

    default:
      return null;
  }
}


// ========================================================
// マリガン完了チェック（Host側）
// ========================================================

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

    // snapshot seqはguestApplySnapshot側でlastSnapshotSeqに記録される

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
