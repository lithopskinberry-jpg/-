// ===== online.js (新設計) =====
// Firebase Realtime Database を使ったオンライン対戦
// Host Authoritative / Guest Replay アーキテクチャ

const firebaseConfig = {
  apiKey: "AIzaSyAgq6dOapRkf9-NGL0V5Ib7X212I1P1VVE",
  authDomain: "bouzumekuri-online.firebaseapp.com",
  databaseURL: "https://bouzumekuri-online-default-rtdb.asia-southeast1.firebasedatabase.app",
  projectId: "bouzumekuri-online",
  storageBucket: "bouzumekuri-online.firebasestorage.app",
  messagingSenderId: "703927927532",
  appId: "1:703927927532:web:af9c273d1064e9b5b4dbc9"
};

// オフライン時はFirebaseのスクリプト自体が読み込めない。
// その場合でもOnline状態だけは定義して、AI戦などオフラインで遊べるようにする
// （ここで落ちるとOnline未定義になり、ゲーム全体が起動しなくなる）
const FIREBASE_AVAILABLE = typeof firebase !== 'undefined';
if (FIREBASE_AVAILABLE) firebase.initializeApp(firebaseConfig);

// Firebase Realtime Database を使ったオンライン対戦
// Host Authoritative / Guest Replay アーキテクチャ

// ========================================================
// Online グローバル状態
// ========================================================
const Online = {
  roomId:            null,    // 参加中のルームID
  myRole:            null,    // 'host' | 'guest'
  myUid:             null,    // Firebase anonymous auth UID
  hostUid:           null,
  guestUid:          null,
  actionSeq:         0,       // Guestが送信するアクションのシーケンス番号
  lastAppliedSeq:    0,       // Hostが最後に適用したアクションseq
  snapshotSeq:       0,       // Hostがpushするsnapshotの単調増加seq
  lastSnapshotSeq:   0,       // Guestが最後に適用したsnapshot seq
  hostMulliganDone:  false,
  guestMulliganDone: false,
  wasDisconnected:   false,
  _stateListener:    null,    // Firebase onValue解除用
  _actionsListener:  null,
};


// ========================================================
// Firebase 匿名ログイン
// ========================================================
async function firebaseSignIn() {
  if (!FIREBASE_AVAILABLE) {
    throw new Error('オフラインのためオンライン対戦は使えません');
  }
  try {
    const result = await firebase.auth().signInAnonymously();
    Online.myUid = result.user.uid;
    console.log('[Online] UID:', Online.myUid);
    return Online.myUid;
  } catch (e) {
    console.error('[Online] signIn failed:', e);
    throw e;
  }
}


// ========================================================
// Host: Guestの参加を待機
// ========================================================
function waitForGuest(onJoined) {
  const db  = firebase.database();
  const ref = db.ref(`rooms/${Online.roomId}/meta/guest`);

  const unsub = ref.on('value', (snap) => {
    const guestUid = snap.val();
    if (guestUid && guestUid !== Online.myUid) {
      Online.guestUid = guestUid;
      ref.off('value', unsub);
      onJoined(guestUid);
    }
  }, (e) => {
    // 権限エラー等でリスナーが取り消されても無言で止まらないよう知らせる
    console.error('[Online] waitForGuest listener error:', e);
    showLobbyMessage('相手の参加確認に失敗しました: ' + e.message);
  });
}


// ========================================================
// デッキ・ヒーロー情報をFirebaseに送信
// ========================================================
async function uploadSetup(heroId, deckIds) {
  const db   = firebase.database();
  const role = Online.myRole; // 'host' | 'guest'
  // プロフィール（名前・アイコン）も一緒に送り、相手画面に表示する。
  // ロビーの名前入力があればそちらを優先し、保存プロフィールにも反映する。
  let profile = (typeof loadPlayerProfile === 'function')
    ? loadPlayerProfile() : { name: 'プレイヤー', iconId: 'c100' };
  const lobbyInput = document.getElementById('lobby-name-input');
  if (lobbyInput && lobbyInput.value.trim()
      && typeof savePlayerProfile === 'function') {
    profile = savePlayerProfile({ name: lobbyInput.value, iconId: profile.iconId });
    if (typeof renderTitleProfile === 'function') renderTitleProfile();
  }
  await db.ref(`rooms/${Online.roomId}/setup/${role}`).set({
    heroId,
    deckIds,
    profile,
    ready: true,
  });
}


// ========================================================
// 両者のsetupが揃うのを待つ (Host側)
// ========================================================
function waitForBothSetup(onReady) {
  if (Online.myRole !== 'host') return;

  const db  = firebase.database();
  const ref = db.ref(`rooms/${Online.roomId}/setup`);

  const unsub = ref.on('value', (snap) => {
    const setup = snap.val();
    if (setup?.host?.ready && setup?.guest?.ready) {
      ref.off('value', unsub);
      onReady(setup);
    }
  }, (e) => {
    console.error('[Online] waitForBothSetup listener error:', e);
    showLobbyMessage('相手の準備確認に失敗しました: ' + e.message);
  });
}


// ========================================================
// HOST: ゲームを初期化してスナップショットをpush
// ========================================================
function hostStartGame(setup) {
  const hostHero  = SIGIL_LIST.find(s => s.id === setup.host.heroId) || SIGIL_LIST[0];
  const guestHero = SIGIL_LIST.find(s => s.id === setup.guest.heroId) || SIGIL_LIST[0];

  // seedを決定して SyncRng を初期化
  const rngSeed = Math.floor(Math.random() * 0xFFFFFFFF);
  SyncRng.seed(rngSeed);

  // 先攻決定（RNGで決定）
  const hostFirst = SyncRng.next() < 0.5;

  // デッキをIDから復元してシャッフル
  function buildDeckFromIds(deckIds) {
    return SyncRng.shuffle(
      deckIds.map(id => {
        const card = ALL_CARDS.find(c => c.id === id);
        return { ...card, uid: _nextUid() };
      })
    );
  }

  // UID採番（RNGベース）
  function _nextUid() {
    return 'u' + Math.floor(SyncRng.next() * 1e9).toString(36);
  }

  const hostDeck  = buildDeckFromIds(setup.host.deckIds);
  const guestDeck = buildDeckFromIds(setup.guest.deckIds);

  function makePlayerState(hero, deck, profile) {
    return {
      // 相手から受信したプロフィールは表示前に必ず正規化する（名前・アイコン検証）
      profile: (typeof normalizeProfile === 'function')
        ? normalizeProfile(profile) : (profile || null),
      hp: 25, maxHp: 25,
      mana: 0, maxMana: 0,
      deck,
      hand: [],
      field: [],
      graveyard: [],
      sigil: { ...hero },
      sigilUseCount: 0,
      sigilMaxUse: 1,
      sigilBonusUses: 0,
      sigilDiscount: 0,
      extraSigils: [],
      deckOutCount: 0,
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

  G = {
    turn: 1,
    isPlayerTurn: hostFirst,
    playerFirst: hostFirst,
    gameOver: false,
    _rngState: rngSeed,
    aiDifficulty: 'online',
    aiMemory: { prevPlayerField: [], prevPlayerHp: 25, comboTarget: null },
    aiSkipCards: new Set(),
    player: makePlayerState(hostHero, hostDeck, setup.host.profile),
    enemy:  makePlayerState(guestHero, guestDeck, setup.guest.profile),
    selectedCard: null,
    phase: 'main',
    targetingMode: null,
    multiTargetStore: null,
    waveStore: null,
    discardMode: false,
    aiThinking: false,
    onlineMode: true,
    log: [],
  };

  // 初期ドロー（後攻補正：先攻3枚、後攻4枚＋コイン）
  setupInitialHands(G.player, G.enemy, hostFirst);

  // マリガン開始
  G.mulliganRemain = 3;
  G.mulliganSelected = new Set();

  Online.hostMulliganDone  = false;
  Online.guestMulliganDone = false;
  Online.actionSeq         = 0;
  Online.lastAppliedSeq    = 0;
  Online.snapshotSeq       = 0;
  Online.lastSnapshotSeq   = 0;
  Online._cleanupScheduled = false;

  // Guestのアクション受信開始
  hostStartListeningActions();

  // 状態を先にpushしてGuestが初期手札を確認できるようにする
  hostPushSnapshot();

  showScreen('game');
  showMulliganModal();
}


// ========================================================
// GUEST: state リスナーを開始
// ========================================================
function guestStartListeningState() {
  const db  = firebase.database();
  const ref = db.ref(`rooms/${Online.roomId}/state`);

  // 前の部屋のリスナーは、前の部屋のrefで外す（新しい部屋のrefでoffしても外れない）
  if (Online._stateListener && Online._stateRef) {
    Online._stateRef.off('value', Online._stateListener);
  }
  Online._stateRef = ref;

  Online._stateListener = ref.on('value', (snap) => {
    const data = snap.val();
    if (!data || !data.snapshot) return;

    // すでに適用済みのsnapshotは無視（アクションseqとは別物）
    if (data.seq <= Online.lastSnapshotSeq) return;

    try {
      guestApplySnapshot(data.snapshot);
    } catch (e) {
      console.error('[Online] guestApplySnapshot failed:', e);
      showOnlineStatus('対戦状態の反映に失敗しました: ' + e.message);
    }
  }, (e) => {
    // ルールの権限エラー等でリスナーが取り消されると、ここに来る。
    // 無言でデッキ画面のまま止まらないよう知らせる
    console.error('[Online] state listener error:', e);
    showOnlineStatus('対戦状態の取得に失敗しました: ' + e.message);
  });
}


// ========================================================
// HOST: ターン終了（プレイヤー操作から呼ばれる）
// ========================================================
function playerEndTurnOnline() {
  if (Online.myRole !== 'host') return;
  if (!G.isPlayerTurn || G.gameOver) return;
  if (G.phase === 'discard') { addLog('捨てるカードを選んでください', null); return; }
  if (G.phase === 'search') { addLog('デッキからカードを選んでください', null); return; }

  // Hostのターン終了処理
  triggerEndOfTurn(G.player);
  triggerOppEndOfTurn(G.enemy);
  cleanDeadUnits();
  checkHp(G.player);
  checkHp(G.enemy);
  if (G.gameOver) {
    hostPushSnapshot();
    return;
  }

  G.isPlayerTurn = false;
  if (!G.playerFirst) G.turn++; // 先攻（Guest）の番に戻る時だけターン数を進める
  G.selectedCard = null;
  G.phase        = 'main';

  document.getElementById('btn-end-turn').disabled = true;
  addLog('--- 相手のターン ---', 'important');

  // GuestのSOTをHostがシミュレート
  startTurnOnline('guest-perspective');
  hostPushSnapshot();
  renderAll();
}


// ========================================================
// HOST: Guestターン開始処理（Host視点でenemyのターン）
// ========================================================
function startTurnOnline(perspective) {
  // G.isPlayerTurn が false の時 = Guestのターン
  const turnPl = G.isPlayerTurn ? G.player : G.enemy;
  const oppPl  = G.isPlayerTurn ? G.enemy  : G.player;

  turnPl.maxMana = Math.min(10, turnPl.maxMana + 1);
  turnPl.mana    = turnPl.maxMana;
  turnPl.sigilUseCount = 0;
  turnPl.sigilBonusUses = 0;

  // 先攻1ターン目のドローなし判定
  const isFirst = G.turn === 1;
  const isFirstPlayer = G.isPlayerTurn ? G.playerFirst : !G.playerFirst;
  if (!(isFirst && isFirstPlayer)) drawCard(turnPl);

  // 睡眠解除・攻撃フラグリセット
  turnPl.field.forEach(c => { c.hasAttacked = false; });

  triggerStartOfTurn(turnPl);
  triggerOppStartOfTurn(oppPl);

  const bar = document.getElementById('card-confirm-bar');
  if (bar) bar.classList.remove('active');
  G.aiSkipCards = new Set();

  if (G.isPlayerTurn) {
    // Hostのターン
    addLog(`--- あなたのターン ${G.turn} ---`, 'important');
    document.getElementById('btn-end-turn').disabled = false;
  } else {
    // Guestのターン
    addLog(`--- 相手のターン ${G.turn} ---`, 'important');
    document.getElementById('btn-end-turn').disabled = true;
  }

  renderAll();
}


// ========================================================
// onlineReadyToStart: デッキ画面の「対戦開始」ボタンから呼ばれる
// ========================================================
async function onlineReadyToStart(heroId) {
  const deckIds = playerDeck.map(c => c.id);

  try {
    await uploadSetup(heroId, deckIds);

    if (Online.myRole === 'host') {
      // Guestのready待ち
      showLobbyMessage('相手の準備を待っています...');
      waitForBothSetup((setup) => {
        showScreen('game');
        hostStartGame(setup);
      });
    } else {
      // Guest: 前の対戦の状態が残っていると、新しい対戦の初回snapshot
      // （Host側でseqが1に戻る）が「適用済み」と判定されて無視され、
      // デッキ画面のまま止まってしまう。開始前に必ずリセットする
      Online.lastSnapshotSeq = 0;
      Online.actionSeq = 0;
      Online._awaitingFirstSnapshot = true;
      // リスナー開始 + 既存snapshotも即取得（Hostが先に準備完了している場合）
      guestStartListeningState();
      // 既にsnapshotがある場合に備えて1回取得
      const db = firebase.database();
      db.ref(`rooms/${Online.roomId}/state`).get().then(s => {
        const data = s.val();
        if (data && data.snapshot && data.seq > Online.lastSnapshotSeq) {
          guestApplySnapshot(data.snapshot);
        }
      }).catch(e => {
        console.error('[Online] state get failed:', e);
        showOnlineStatus('対戦状態の取得に失敗しました: ' + e.message);
      });
    }
  } catch (e) {
    console.error('[Online] onlineReadyToStart failed:', e);
    alert('対戦開始に失敗しました: ' + e.message);
  }
}


// ========================================================
// マリガン完了 (core.js の endMulligan から呼ばれる)
// ========================================================
function onlineMulliganDone() {
  if (Online.myRole === 'host') {
    Online.hostMulliganDone = true;
    checkBothMulliganDone();
  } else {
    // Guest: 引き直し結果（手札・デッキの並び）を添えてmulligan-doneを送信
    sendAction({
      type: 'mulligan-done',
      handUids: G.player.hand.map(c => String(c.uid)),
      deckUids: G.player.deck.map(c => String(c.uid)),
    });
    showLobbyMessage('相手のマリガンを待っています...');
    // 実際のゲーム開始はHostのsnapshotを受信次第
  }
}


// ========================================================
// ロビー画面メッセージ表示
// ========================================================
function showLobbyMessage(msg) {
  const el = document.getElementById('lobby-status');
  if (el) el.textContent = msg;
}


// ========================================================
// UI: オンラインメニュー初期化
// ========================================================
function initOnlineMenu() {
  // ロビーの名前入力に保存プロフィールを反映しておく
  if (typeof renderTitleProfile === 'function') renderTitleProfile();
  // 匿名ログイン
  firebaseSignIn().catch(e => {
    console.error('[Online] 初期ログイン失敗:', e);
  });

  startConnectionMonitor();
}

// dcg.html の onclick="createRoom()" から直接呼ばれる
async function createRoom() {
  const createBtn = document.getElementById('btn-create-room');
  const roomWrap  = document.getElementById('lobby-room-id-wrap');
  const roomDisp  = document.getElementById('lobby-room-id-display');

  if (createBtn) { createBtn.disabled = true; createBtn.textContent = '作成中...'; }

  try {
    if (!Online.myUid) await firebaseSignIn();

    // 6文字の大文字英数字IDを生成（紛らわしい文字を除外）。既存部屋と衝突したら作り直す
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    const db  = firebase.database();
    let roomId = '';
    let ref = null;
    for (let attempt = 0; attempt < 5; attempt++) {
      roomId = '';
      for (let i = 0; i < 6; i++) roomId += chars[Math.floor(Math.random() * chars.length)];
      ref = db.ref(`rooms/${roomId}`);
      const existing = await ref.child('meta').get();
      if (!existing.val()) break;
      ref = null;
    }
    if (!ref) throw new Error('ルームIDの生成に失敗しました。もう一度お試しください');

    await ref.set({
      meta: {
        host:      Online.myUid,
        guest:     null,
        status:    'waiting',
        createdAt: firebase.database.ServerValue.TIMESTAMP,
      },
      setup: {
        host:  { heroId: null, deckIds: null, ready: false },
        guest: { heroId: null, deckIds: null, ready: false },
      },
    });

    Online.roomId  = roomId;
    Online.myRole  = 'host';
    Online.hostUid = Online.myUid;

    // ルームID表示
    if (roomWrap) roomWrap.style.display = 'block';
    if (roomDisp) roomDisp.textContent = roomId;

    showLobbyMessage('相手がルームIDを入力するのを待っています...');

    // Guestの参加を待つ
    waitForGuest((guestUid) => {
      showLobbyMessage('相手が参加しました！デッキを選択してください...');
      showScreen('deck');
      initDeckBuild();
    });

  } catch (e) {
    console.error('[Online] createRoom failed:', e);
    alert('ルーム作成失敗: ' + e.message);
    if (createBtn) { createBtn.disabled = false; createBtn.textContent = '＋ ルームを作成'; }
  }
}

// dcg.html の onclick="joinRoom()" から直接呼ばれる
async function joinRoom() {
  const roomInput = document.getElementById('lobby-room-id-input');
  const joinBtn   = document.getElementById('btn-join-room');
  const id = roomInput ? roomInput.value.trim().toUpperCase() : '';

  if (!id) { alert('ルームIDを入力してください'); return; }
  if (joinBtn) { joinBtn.disabled = true; joinBtn.textContent = '参加中...'; }

  try {
    if (!Online.myUid) await firebaseSignIn();

    const db   = firebase.database();
    const ref  = db.ref(`rooms/${id}/meta`);
    const snap = await ref.get();
    const meta = snap.val();

    if (!meta)                  throw new Error('ルームが見つかりません');
    if (meta.status !== 'waiting') throw new Error('このルームにはすでに参加できません');
    if (meta.guest)             throw new Error('このルームは満員です');

    await ref.update({ guest: Online.myUid, status: 'ready' });

    Online.roomId   = id;
    Online.myRole   = 'guest';
    Online.hostUid  = meta.host;
    Online.guestUid = Online.myUid;

    showLobbyMessage('参加完了！デッキを選択してください...');
    showScreen('deck');
    initDeckBuild();

  } catch (e) {
    console.error('[Online] joinRoom failed:', e);
    alert('参加失敗: ' + e.message);
    if (joinBtn) { joinBtn.disabled = false; joinBtn.textContent = '参加'; }
  }
}


// ========================================================
// Guest: 切断時のクリーンアップ
// ========================================================
function cleanupOnline() {
  if (!Online.roomId) return;

  const db = firebase.database();

  if (Online._stateListener) {
    (Online._stateRef || db.ref(`rooms/${Online.roomId}/state`))
      .off('value', Online._stateListener);
    Online._stateListener = null;
    Online._stateRef = null;
  }

  if (Online._actionsListener) {
    db.ref(`rooms/${Online.roomId}/actions`).off('child_added', Online._actionsListener);
    Online._actionsListener = null;
  }

  Online.roomId  = null;
  Online.myRole  = null;
  Online.actionSeq = 0;
  Online.lastAppliedSeq = 0;
  Online.snapshotSeq = 0;
  Online.lastSnapshotSeq = 0;
  Online._awaitingFirstSnapshot = false;
}


// ========================================================
// 後方互換: core.js / effects.js から呼ばれる関数名を維持
// ========================================================

// core.js の endTurn() から呼ばれる
// (core.js側でG.onlineMode時に委譲)
// → playerEndTurnOnline() が本体（上記）

// core.js の executePlayCard() / playerAttackTarget() / executeSigil() からは
// sendAction() を直接呼ぶ（game_sync.js に定義）

// effects.js の endTurn() から呼ばれるsendAction は game_sync.js に定義済み
