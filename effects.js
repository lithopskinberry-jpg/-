// ===== effects.js =====
// カード効果トリガーリスナー登録・解除

// ===== TRIGGER LISTENER SYSTEM =====
// カードがフィールドに入ったとき、そのカードのトリガーをリスナーに登録する
// 宣言トリガー名 → リスナー配列名
const LISTENER_TRIGGERS = {
  sot: 'sotListeners',             // 自ターン開始時
  oppSot: 'oppSotListeners',       // 相手ターン開始時
  eot: 'eotListeners',             // 自ターン終了時
  oppEot: 'oppEotListeners',       // 相手ターン終了時
  oppSummon: 'oppSummonListeners', // 相手召喚時（引数: 召喚されたユニット）
  spell: 'spellListeners',         // 自スペル使用時
  oppSpell: 'oppSpellListeners',   // 相手スペル・陣地使用時（引数: 使用者）
  heal: 'healListeners',           // 自プレイヤー回復時
  damaged: 'damagedListeners',     // 自プレイヤー被ダメ時
  unitDamaged: 'unitDamagedListeners', // 自ユニット被ダメ時（引数: 被ダメユニット）
  attack: 'attackListeners',       // 自ユニット攻撃時（引数: 攻撃者）
};

function onCardEnterField(pl, bc) {
  const uid = bc.uid;

  // 宣言駆動リスナー：カード定義の effects（trigger が上記いずれか）を登録する。
  // オンライン同期で effects が落ちても id から定義を引き直せる（getCardEffects）。
  getCardEffects(bc).forEach(effect => {
    const listName = LISTENER_TRIGGERS[effect.trigger];
    if (!listName) return;
    pl[listName].push({ uid, fn: (arg) => {
      const self = pl.field.find(c => c.uid === uid);
      if (!self || self.effect === '【無効化済み】') return;
      // 攻撃時・ユニット被ダメ時は「自分自身」が対象のときだけ発動
      if ((effect.trigger === 'attack' || effect.trigger === 'unitDamaged') &&
          (!arg || arg.uid !== uid)) return;
      if ((effect.trigger === 'damaged' || effect.trigger === 'unitDamaged') && G.gameOver) return;
      // リスナー引数を宣言エンジンの対象形式に変換
      let target = null;
      if (effect.trigger === 'oppSummon') target = { card: arg };
      else if (effect.trigger === 'oppSpell') target = { pl: arg };
      applyDeclaredEffect(pl, self, effect, target);
    }});
  });

  // --- 個別処理で残すもの ---
  // c42不死鳥の揺籃：HP0割り込み（敗北回避）。checkHp が戻り値 true で回避を判定するため
  // 宣言エンジン（戻り値なし）には載せず個別登録する
  if (bc.id === 'c42') {
    pl.hpZeroListeners.push({ uid, fn: () => {
      const idx = pl.field.findIndex(c => c.uid === uid);
      if (idx < 0) return false;
      pl.hp = 5;
      pl.field.splice(idx, 1);
      onCardLeaveField(pl, uid);
      addLog(`不死鳥の揺籃発動：HPが5に回復！`, 'heal');
      return true; // 敗北回避を呼び元に通知
    }});
  }
}

// ===== NULLIFY =====
// リリス等でユニットを無効化するときに呼ぶ共通処理。
// ・effect/keyword/trigger/aiRoleをクリアしてフラグを立てる
// ・「場にある限り有効」な状態変数（sigilDiscountなど）をここで解除する
// 今後このような即時加算型の永続効果を追加した場合は、このswitch内に解除処理を書く。
function applyNullify(unit) {
  const ownerPl = G.player.field.includes(unit) ? G.player : G.enemy;
  // 「場にある限り有効」な状態変数の解除
  switch (unit.id) {
    case 'c100': // 天魔の魔女：シジルコスト割引を解除
      ownerPl.sigilDiscount = Math.max(0, (ownerPl.sigilDiscount || 0) - 2);
      addLog('天魔の魔女の効果が無効化：シジルコストが元に戻った', 'damage');
      break;
    // 将来のカード追加時はここに case を追加する
  }
  // 無効化フラグを立てる（リスナー系はfn内のチェックで自動停止する）
  unit.keyword = '';
  unit.trigger = '';
  unit.effect  = '【無効化済み】';
  unit.aiRole  = '';
}

// カードがフィールドから離れたとき、そのuidのリスナーをすべて解除する
function onCardLeaveField(pl, uid) {
  // 天魔の魔女(c100)が場を離れる場合、シジルコスト割引を解除（AI側も同じ）
  // 無効化済みの場合は applyNullify で解除済みなので二重に引かない
  const leaving = pl.field.find(c => c.uid === uid);
  if (leaving && leaving.id === 'c100' && leaving.effect !== '【無効化済み】') {
    pl.sigilDiscount = Math.max(0, (pl.sigilDiscount || 0) - 2);
    addLog('天魔の魔女が場を離れた：シジルコストが元に戻った', 'damage');
  }
  pl.sotListeners           = pl.sotListeners.filter(l => l.uid !== uid);
  pl.eotListeners           = pl.eotListeners.filter(l => l.uid !== uid);
  pl.oppEotListeners        = pl.oppEotListeners.filter(l => l.uid !== uid);
  pl.oppSotListeners        = pl.oppSotListeners.filter(l => l.uid !== uid);
  pl.oppSummonListeners     = pl.oppSummonListeners.filter(l => l.uid !== uid);
  pl.spellListeners         = pl.spellListeners.filter(l => l.uid !== uid);
  pl.oppSpellListeners      = pl.oppSpellListeners.filter(l => l.uid !== uid);
  pl.healListeners          = pl.healListeners.filter(l => l.uid !== uid);
  pl.damagedListeners       = pl.damagedListeners.filter(l => l.uid !== uid);
  pl.unitDamagedListeners   = pl.unitDamagedListeners.filter(l => l.uid !== uid);
  pl.attackListeners        = pl.attackListeners.filter(l => l.uid !== uid);
  pl.hpZeroListeners        = pl.hpZeroListeners.filter(l => l.uid !== uid);
}

function triggerStartOfTurn(pl) {
  // リスナー方式に統一
  [...pl.sotListeners].forEach(l => l.fn());
}

function triggerOppStartOfTurn(pl) {
  [...pl.oppSotListeners].forEach(l => l.fn());
}

function triggerEndOfTurn(pl) {
  // ターン終了時に睡眠を解除
  pl.field.forEach(c => { c.sleeping = false; });
  // リスナー方式に統一（登録順に処理）
  [...pl.eotListeners].forEach(l => l.fn());
}

// 相手ターン終了時トリガーをまとめて発火する（自分のターンが終わった＝相手にとってoppEOT）
function triggerOppEndOfTurn(pl) {
  [...pl.oppEotListeners].forEach(l => l.fn());
}

function endTurn() {
  if (G.gameOver) return;
  if (G.phase === 'discard') { addLog('捨てるカードを選んでください', null); return; }
  triggerEndOfTurn(G.player);
  triggerOppEndOfTurn(G.enemy);
  cleanDeadUnits();
  checkHp(G.player);
  checkHp(G.enemy);
  if (G.gameOver) return;

  G.selectedCard = null;
  G.phase = 'main';

  // ===== オンラインモード =====
  if (G.onlineMode) {
    // ターン終了を相手に送信
    sendAction({ type: 'end-turn' });
    // 自分のターンを終了し、相手のターンを待つ状態に
    G.isPlayerTurn = false;
    document.getElementById('btn-end-turn').disabled = true;
    addLog('--- 相手のターン ---', 'important');
    renderAll();
    return; // startTurn()は呼ばない（相手のend-turnを受信したら自動で再開）
  }

  // ===== AIモード（従来通り） =====
  G.isPlayerTurn = !G.isPlayerTurn;
  renderAll();
  startTurn();
}

function aiEndTurn() {
  if (G.gameOver) return;
  triggerEndOfTurn(G.enemy);
  // AIターン終了時 = プレイヤーにとっての「相手ターン終了時」
  triggerOppEndOfTurn(G.player);

  cleanDeadUnits();
  checkHp(G.player);
  checkHp(G.enemy);
  if (G.gameOver) return;

  G.selectedCard = null;
  G.phase = 'main';
  G.isPlayerTurn = true;
  G.turn++;
  renderAll();
  startTurn();
}

