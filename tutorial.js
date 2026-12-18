// ===== tutorial.js =====
// 固定対戦チュートリアル（Ver. 2026.12.18b）。
// 既存エンジンに固定の初期状態を注入し、ステップ管理で操作を誘導する。
// 通常対戦（AI戦・オンライン・デッキ構築）には影響しない：
// TutorialState.active が false の間、各ラッパーは元の関数をそのまま呼ぶ。
//
// 固定シナリオ（4ターンで必ず勝てる）:
//   自分：シジル焦熱、HP25、初期最大マナ1（1ターン目開始で2になる）
//     初期手札 c6コボルト(2/2)・c10火精の火遊び・c25バクベア
//     デッキ上から c13オーク→c1ゴブリン→c35ペガサス（2/3/4ターン目ドロー）
//   相手：シジル治癒（未使用）、HP11
//     デッキ上から c1ゴブリン→c6コボルト→c8マーメイド（守護）を
//     毎ターン1体ずつ召喚するだけ。攻撃もシジルも使わない。
//   進行：T1コボルト召喚→相手ゴブリン／T2コボルトでゴブリン撃破
//     （反撃1でHP1生存）＋オーク召喚→相手コボルト／
//     T3火遊び2点で相手コボルト撃破＋焦熱1点本体＋コボルト2点・
//     オーク3点本体（相手HP11→5）→相手マーメイド（守護）／
//     T4ペガサス召喚（速攻）＋オークで守護撃破＋コボルト2点・
//     ペガサス3点本体でちょうど勝利。

const TUTORIAL_SEEN_KEY = 'dcg_tutorial_seen';

const TUTORIAL_STEPS = [
  { id: 'intro', type: 'info', highlight: '#enemy-hp',
    text: 'はじめまして、アザレアです。相手のHPを0にすれば勝ちですよ。マナは毎ターン増えて、カードを使うのに必要です。' },
  { id: 'summon-kobold', type: 'play', cardId: 'c6', highlight: '#player-hand [data-card-id="c6"]',
    text: '手札のコボルトを、盤面へドラッグして召喚してみましょう。タップして「召喚・使用」でも大丈夫です。' },
  { id: 'sleep-info', type: 'info', highlight: '#player-field [data-card-id="c6"]',
    text: '出した直後のユニットは睡眠（召喚酔い）で、そのターンは攻撃できません。次のターンから動けます。' },
  { id: 'end-1', type: 'end', highlight: '#btn-end-turn',
    text: 'では「ターン終了」を押しましょう。' },
  { id: 'enemy-1', type: 'wait', highlight: '#enemy-field',
    text: '相手のターンです。ゴブリンを出してきましたね。' },
  { id: 'attack-goblin', type: 'attack', attackerId: 'c6', targetId: 'c1',
    highlight: '#player-field [data-card-id="c6"]',
    text: 'カードを1枚引きました。コボルトを敵ゴブリンへドラッグして攻撃しましょう。重ねると、与えるダメージと反撃ダメージが見えます。' },
  { id: 'summon-orc', type: 'play', cardId: 'c13', highlight: '#player-hand [data-card-id="c13"]',
    text: 'ゴブリンを倒して、コボルトは反撃を受けて生き残りました。引いたオークも召喚しましょう。' },
  { id: 'end-2', type: 'end', highlight: '#btn-end-turn',
    text: '「ターン終了」を押しましょう。' },
  { id: 'enemy-2', type: 'wait', highlight: '#enemy-field',
    text: '相手はコボルトを出してきました。' },
  { id: 'spell-fire', type: 'play', cardId: 'c10', targetId: 'c6',
    highlight: '#player-hand [data-card-id="c10"]',
    text: 'スペルを使ってみましょう。「火精の火遊び」を敵コボルトへドラッグすると2点ダメージです。' },
  { id: 'sigil-burn', type: 'sigil', targetType: 'face', highlight: '#btn-sigil',
    text: '次はシジルです。毎ターン1回使える、あなたの切り札ですよ。「焦熱」を押して、相手本体を選んで1点ダメージを与えましょう。' },
  { id: 'attack-face-kobold', type: 'attack', attackerId: 'c6', targetType: 'face',
    highlight: '#player-field [data-card-id="c6"]',
    text: '盤面が空いたので本体を攻撃できます。コボルトで相手本体を攻撃しましょう。' },
  { id: 'attack-face-orc', type: 'attack', attackerId: 'c13', targetType: 'face',
    highlight: '#player-field [data-card-id="c13"]',
    text: 'オークでも本体を攻撃しましょう。' },
  { id: 'end-3', type: 'end', highlight: '#btn-end-turn',
    text: '「ターン終了」を押しましょう。' },
  { id: 'enemy-3', type: 'wait', highlight: '#enemy-field',
    text: '相手はマーメイドを出してきました。' },
  { id: 'guard-info', type: 'info', highlight: '#enemy-field [data-card-id="c8"]',
    text: 'マーメイドは「守護」を持っています。守護がいる間は本体を攻撃できないので、先に倒す必要があります。' },
  { id: 'summon-pegasus', type: 'play', cardId: 'c35', highlight: '#player-hand [data-card-id="c35"]',
    text: 'ペガサスを召喚しましょう。「速攻」を持つユニットは、出したターンから攻撃できます。' },
  { id: 'attack-guard', type: 'attack', attackerId: 'c13', targetId: 'c8',
    highlight: '#player-field [data-card-id="c13"]',
    text: 'オークで守護のマーメイドを攻撃して倒しましょう。' },
  { id: 'attack-face-kobold-2', type: 'attack', attackerId: 'c6', targetType: 'face',
    highlight: '#player-field [data-card-id="c6"]',
    text: '守護がいなくなったので本体を攻撃できます。コボルトで攻撃しましょう。' },
  { id: 'attack-face-pegasus', type: 'attack', attackerId: 'c35', targetType: 'face',
    highlight: '#player-field [data-card-id="c35"]',
    text: '最後にペガサスで本体を攻撃しましょう。' },
  { id: 'done', type: 'done', highlight: null,
    text: '勝利です。これで基本は全部ですよ。' },
];

let TutorialState = {
  active: false,
  stepIndex: 0,
  enemyScriptIndex: 0,
  completed: false,
};

function tutorialStep() {
  return TUTORIAL_STEPS[TutorialState.stepIndex] || null;
}
function tutorialActive() {
  return !!(TutorialState.active && typeof G !== 'undefined' && G && G.tutorial);
}

function tutorialCard(id) {
  const def = ALL_CARDS.find(c => c.id === id);
  return { ...def, uid: Math.random() };
}

function tutorialPlayer(sigilId, deckIds, hp, maxMana) {
  const sigil = SIGIL_LIST.find(s => s.id === sigilId) || SIGIL_LIST[0];
  return {
    hp, maxHp: hp, mana: 0, maxMana,
    deck: deckIds.map(tutorialCard), hand: [], field: [], graveyard: [],
    sigil: { ...sigil }, sigilUseCount: 0, sigilMaxUse: 1, sigilDiscount: 0,
    extraSigils: [], deckOutCount: 0,
    sotListeners: [], eotListeners: [], oppEotListeners: [], oppSotListeners: [],
    oppSummonListeners: [], allyEnterListeners: [], spellListeners: [],
    oppSpellListeners: [], healListeners: [], damagedListeners: [],
    unitDamagedListeners: [], attackListeners: [], hpZeroListeners: [],
  };
}

function tutorialMarkSeen() {
  try { localStorage.setItem(TUTORIAL_SEEN_KEY, '1'); } catch (e) { /* 保存不可でも続行 */ }
}
function tutorialSeen() {
  try { return !!localStorage.getItem(TUTORIAL_SEEN_KEY); } catch (e) { return true; }
}

// チュートリアル開始（タイトルボタン・初回誘導から。再プレイ可）
function startTutorial() {
  tutorialMarkSeen();
  const filler = ['c1', 'c6', 'c13', 'c25', 'c1', 'c6', 'c13', 'c25'];
  G = {
    turn: 1, isPlayerTurn: true, playerFirst: true,
    aiDifficulty: 'easy', onlineMode: false, tutorial: true,
    aiMemory: { prevPlayerField: [], prevPlayerHp: 25, comboTarget: null },
    player: tutorialPlayer('burn', ['c13', 'c1', 'c35', ...filler], 25, 1),
    enemy: tutorialPlayer('heal', ['c1', 'c6', 'c8', ...filler], 11, 0),
    selectedCard: null, phase: 'main', targetingMode: null,
    multiTargetStore: null, waveStore: null, gameOver: false,
    aiThinking: false, discardMode: false, log: [],
    aiSkipCards: new Set(), sigilEchoQueue: 0, pendingSigilEcho: false,
  };
  // チュートリアル相手もAI戦と同じく、アイコンは開始時にランダム抽選
  if (typeof rollAiBattleProfile === 'function') {
    G.enemy.profile = rollAiBattleProfile();
  }
  G.player.hand = ['c6', 'c10', 'c25'].map(tutorialCard);
  TutorialState = { active: true, stepIndex: 0, enemyScriptIndex: 0, completed: false };
  const overlay = document.getElementById('game-overlay');
  if (overlay && overlay.classList) overlay.classList.remove('active');
  const prompt = document.getElementById('tutorial-first-prompt');
  if (prompt && prompt.style) prompt.style.display = 'none';
  showScreen('game');
  addLog('--- チュートリアル ---', 'important');
  startTurn(); // 最大マナ1→2、先攻1ターン目なのでドローなし
  tutorialRenderGuide();
  return true;
}

// スキップ／中断：タイトルへ戻る
function skipTutorial() {
  tutorialMarkSeen();
  TutorialState.active = false;
  if (G) G.tutorial = false;
  tutorialHideGuide();
  const overlay = document.getElementById('game-overlay');
  if (overlay && overlay.classList) overlay.classList.remove('active');
  showScreen('title');
  return true;
}

function tutorialNext() {
  if (!tutorialActive()) return false;
  const step = tutorialStep();
  if (!step || step.type !== 'info') return false;
  TutorialState.stepIndex++;
  tutorialRenderGuide();
  renderAll();
  return true;
}

function tutorialAdvance(expectedId) {
  if (!tutorialActive()) return false;
  const step = tutorialStep();
  if (!step || step.id !== expectedId) return false;
  TutorialState.stepIndex++;
  tutorialRenderGuide();
  return true;
}

// 誘導対象の判定（操作ラッパー側のブロックに使う）
function tutorialAllowsPlay(card, target) {
  const step = tutorialStep();
  if (!step || step.type !== 'play' || !card || card.id !== step.cardId) return false;
  if (step.targetId) return !!(target && target.card && target.card.id === step.targetId);
  return true;
}
function tutorialAllowsAttack(attacker, target) {
  const step = tutorialStep();
  if (!step || step.type !== 'attack' || !attacker || attacker.id !== step.attackerId) return false;
  if (step.targetType === 'face') return !!(target && target.type === 'face');
  return !!(target && target.card && target.card.id === step.targetId);
}

// ===== 吹き出し＋ハイライト =====
function tutorialGuideEl() {
  return document.getElementById('tutorial-guide');
}
function tutorialHideGuide() {
  const guide = tutorialGuideEl();
  if (guide && guide.style) guide.style.display = 'none';
  if (typeof document.querySelectorAll === 'function') {
    document.querySelectorAll('.tutorial-highlight').forEach(el =>
      el.classList && el.classList.remove('tutorial-highlight'));
  }
}
function tutorialRenderGuide() {
  const guide = tutorialGuideEl();
  if (!guide) return;
  if (!tutorialActive() || G.gameOver) { tutorialHideGuide(); return; }
  const step = tutorialStep();
  if (!step) { tutorialHideGuide(); return; }
  guide.style.display = 'flex';
  const textEl = document.getElementById('tutorial-guide-text');
  if (textEl) textEl.textContent = step.text;
  const nextBtn = document.getElementById('tutorial-next-btn');
  if (nextBtn && nextBtn.style) nextBtn.style.display = step.type === 'info' ? '' : 'none';
  const skipBtn = document.getElementById('tutorial-skip-btn');
  if (skipBtn && skipBtn.style) skipBtn.style.display = '';
  // ハイライト付け直し（renderAll のたびに要素が作り直されるため）
  if (typeof document.querySelectorAll === 'function') {
    document.querySelectorAll('.tutorial-highlight').forEach(el =>
      el.classList && el.classList.remove('tutorial-highlight'));
    if (step.highlight) {
      document.querySelectorAll(step.highlight).forEach(el =>
        el.classList && el.classList.add('tutorial-highlight'));
    }
  }
}

// 誘導外操作のブロック（capture段階で止める。ドラッグのmove/upは通す）
function tutorialEventAllowed(e) {
  if (!tutorialActive() || G.gameOver) return true;
  const t = e && e.target;
  if (!t || typeof t.closest !== 'function') return true;
  if (t.closest('#tutorial-guide')) return true;
  const step = tutorialStep();
  if (!step || step.type === 'info' || step.type === 'wait' || step.type === 'done') return false;
  // 確認バー（召喚・使用／キャンセル）と対象選択キャンセルは誘導の途中操作として許可
  if (t.closest('#card-confirm-bar')) return true;
  if (t.closest('#btn-cancel-target, #btn-cancel-target-prompt, #target-prompt')) return true;
  const selectors = [];
  if (step.highlight) selectors.push(step.highlight);
  if (step.type === 'play' && step.targetId) {
    selectors.push(`#enemy-field [data-card-id="${step.targetId}"]`);
  }
  if (step.type === 'attack') {
    if (step.targetType === 'face') selectors.push('#enemy-portrait');
    else if (step.targetId) selectors.push(`#enemy-field [data-card-id="${step.targetId}"]`);
  }
  if (step.type === 'sigil') selectors.push('#enemy-portrait');
  return selectors.some(sel => t.closest(sel));
}
if (typeof document !== 'undefined' && document.addEventListener) {
  ['pointerdown', 'click'].forEach(type => {
    document.addEventListener(type, (e) => {
      if (!tutorialEventAllowed(e)) {
        e.stopPropagation();
        e.preventDefault();
      }
    }, true);
  });
}

// ===== 固定の相手行動 =====
// 相手ターン：デッキ上から引いたカードを1体召喚して終了するだけ
function tutorialEnemyTurn() {
  const ai = G.enemy;
  const thinking = document.getElementById('ai-thinking');
  if (thinking && thinking.style) thinking.style.display = 'none';
  const idx = ai.hand.findIndex(c => c.type === 'ユニット' && effectiveCost(c) <= ai.mana);
  if (idx >= 0 && !G.gameOver) executePlayCard(ai, idx, null);
  renderAll();
  setTimeout(() => {
    if (!tutorialActive() || G.gameOver) return;
    TutorialState.enemyScriptIndex++;
    aiEndTurn(); // ターンを進めて自分のターン開始（ドロー・マナ増加）
    const step = tutorialStep();
    if (step && step.type === 'wait') {
      TutorialState.stepIndex++;
      tutorialRenderGuide();
      renderAll();
    }
  }, 800);
}

// ===== 終了後の誘導：スタートデッキで「やさしい」AI戦 =====
function startEasyPresetGame() {
  TutorialState.active = false;
  if (G) G.tutorial = false;
  tutorialHideGuide();
  const overlay = document.getElementById('game-overlay');
  if (overlay && overlay.classList) overlay.classList.remove('active');
  // 初心者向けスタートデッキを自分のデッキにし、シジルは焦熱固定
  playerDeck = buildStarterDeck();
  selectedSigil = SIGIL_LIST.find(s => s.id === 'burn') || SIGIL_LIST[0];
  const easyRadio = document.querySelector
    ? document.querySelector('input[name="ai-difficulty"][value="easy"]') : null;
  if (easyRadio) easyRadio.checked = true;
  startGame(); // 通常経路（マリガンから）
  return true;
}

// 初回起動時の誘導（タイトル表示時）
function tutorialInitFirstPrompt() {
  const prompt = document.getElementById('tutorial-first-prompt');
  if (!prompt || !prompt.style) return false;
  if (tutorialSeen()) { prompt.style.display = 'none'; return false; }
  prompt.style.display = 'flex';
  return true;
}
function tutorialDismissFirstPrompt() {
  tutorialMarkSeen();
  const prompt = document.getElementById('tutorial-first-prompt');
  if (prompt && prompt.style) prompt.style.display = 'none';
  return true;
}

// ===== 既存関数ラッパー（チュートリアル中だけ誘導・ブロック） =====
const _tutorialOrig = {
  executePlayCard, playerAttackTarget, resolveAttackWithRender,
  useSigil, executeSigil, endTurn, aiTurn, finishGame,
  renderAll, surrenderAvailable, playerPlayCard, playerSelectFieldUnit,
  startGame,
};

executePlayCard = function (pl, handIdx, target, slot) {
  if (tutorialActive() && pl === G.player) {
    const card = pl.hand[handIdx];
    if (!tutorialAllowsPlay(card, target)) return false;
    const stepId = tutorialStep().id;
    const result = _tutorialOrig.executePlayCard(pl, handIdx, target, slot);
    // 使用が成立したら次へ（手札から消えていることで判定）
    if (!pl.hand.includes(card)) {
      tutorialAdvance(stepId);
      renderAll();
    }
    return result;
  }
  return _tutorialOrig.executePlayCard(pl, handIdx, target, slot);
};

playerAttackTarget = function (target) {
  if (tutorialActive()) {
    const attacker = G.selectedCard && G.selectedCard.source === 'field'
      ? G.player.field[G.selectedCard.idx] : null;
    if (!tutorialAllowsAttack(attacker, target)) return false;
  }
  return _tutorialOrig.playerAttackTarget(target);
};

resolveAttackWithRender = function (atkPl, attacker, defPl, target) {
  const stepId = tutorialActive() && atkPl === G.player && tutorialStep()
    ? tutorialStep().id : null;
  const allowed = stepId ? tutorialAllowsAttack(attacker, target) : false;
  const result = _tutorialOrig.resolveAttackWithRender(atkPl, attacker, defPl, target);
  if (allowed && result && typeof result.then === 'function') {
    result.then(() => {
      if (tutorialAdvance(stepId)) renderAll();
    });
  }
  return result;
};

useSigil = function () {
  if (tutorialActive()) {
    const step = tutorialStep();
    if (!step || step.type !== 'sigil') return false;
  }
  return _tutorialOrig.useSigil();
};

executeSigil = function (target, sigilOverride, slot, opts) {
  if (tutorialActive()) {
    const step = tutorialStep();
    if (!step || step.type !== 'sigil') return false;
    if (step.targetType === 'face' && !(target && target.type === 'face')) return false;
    const stepId = step.id;
    const manaBefore = G.player.mana;
    const result = _tutorialOrig.executeSigil(target, sigilOverride, slot, opts);
    if (G.player.mana < manaBefore) {
      tutorialAdvance(stepId);
      renderAll();
    }
    return result;
  }
  return _tutorialOrig.executeSigil(target, sigilOverride, slot, opts);
};

endTurn = function () {
  if (tutorialActive()) {
    const step = tutorialStep();
    if (!step || step.type !== 'end') return false;
    TutorialState.stepIndex++; // waitステップへ（相手の固定行動を見せる）
    tutorialRenderGuide();
  }
  return _tutorialOrig.endTurn();
};

aiTurn = function () {
  if (tutorialActive()) { tutorialEnemyTurn(); return; }
  return _tutorialOrig.aiTurn();
};

finishGame = function (playerWon, reason) {
  const wasTutorial = tutorialActive();
  const result = _tutorialOrig.finishGame(playerWon, reason);
  if (wasTutorial && result) {
    TutorialState.completed = !!playerWon;
    TutorialState.stepIndex = TUTORIAL_STEPS.length - 1; // done
    tutorialMarkSeen();
    const sub = document.getElementById('overlay-sub');
    if (sub) sub.textContent = playerWon
      ? 'これで基本は全部です。次は「やさしい」AI戦に挑戦してみましょう。'
      : '';
    const easyBtn = document.getElementById('btn-tutorial-easy');
    if (easyBtn && easyBtn.style) easyBtn.style.display = playerWon ? '' : 'none';
    const restartBtn = document.getElementById('btn-restart');
    if (restartBtn) restartBtn.textContent = 'タイトルへ';
    tutorialHideGuide();
  }
  return result;
};

renderAll = function () {
  const result = _tutorialOrig.renderAll();
  if (TutorialState.active) tutorialRenderGuide();
  return result;
};

// チュートリアル中は降参ボタンを出さない（スキップに統合）
surrenderAvailable = function () {
  if (tutorialActive()) return false;
  return _tutorialOrig.surrenderAvailable();
};

playerPlayCard = function (handIdx) {
  if (tutorialActive()) {
    const card = G.player.hand[handIdx];
    const step = tutorialStep();
    if (!step || step.type !== 'play' || !card || card.id !== step.cardId) return false;
  }
  return _tutorialOrig.playerPlayCard(handIdx);
};

playerSelectFieldUnit = function (fieldIdx) {
  if (tutorialActive()) {
    const unit = G.player.field[fieldIdx];
    const step = tutorialStep();
    if (!step || step.type !== 'attack' || !unit || unit.id !== step.attackerId) return false;
  }
  return _tutorialOrig.playerSelectFieldUnit(fieldIdx);
};

// 通常対戦の開始でチュートリアル状態を確実に解除する
startGame = function () {
  TutorialState.active = false;
  tutorialHideGuide();
  const sub = document.getElementById('overlay-sub');
  if (sub) sub.textContent = '';
  const easyBtn = document.getElementById('btn-tutorial-easy');
  if (easyBtn && easyBtn.style) easyBtn.style.display = 'none';
  const restartBtn = document.getElementById('btn-restart');
  if (restartBtn) restartBtn.textContent = 'もう一度プレイ';
  return _tutorialOrig.startGame();
};

if (typeof document !== 'undefined' && document.addEventListener) {
  document.addEventListener('DOMContentLoaded', tutorialInitFirstPrompt);
}
