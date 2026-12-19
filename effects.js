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
  allyEnter: 'allyEnterListeners', // 味方場入り時（引数: 場に出たユニット）
  spell: 'spellListeners',         // 自スペル使用時
  oppSpell: 'oppSpellListeners',   // 相手スペル・陣地使用時（引数: 使用者）
  heal: 'healListeners',           // 自プレイヤー回復時
  damaged: 'damagedListeners',     // 自プレイヤー被ダメ時
  unitDamaged: 'unitDamagedListeners', // 自ユニット被ダメ時（引数: 被ダメユニット）
  attack: 'attackListeners',       // 自ユニット攻撃時（引数: 攻撃者）
};

function onCardEnterField(pl, bc, opts) {
  const uid = bc.uid;
  // 条件キーワード（ヴリコラカス）：場に出た時点の墓地枚数で一度だけ判定。
  // 奪取・オンライン復元（opts.skipConditionalKeywords）では再判定しない
  if (!(opts && opts.skipConditionalKeywords) &&
      typeof applyConditionalKeywordsOnEnter === 'function') {
    applyConditionalKeywordsOnEnter(pl, bc);
  }

  // シジルコスト割引（天魔の魔女）：在場効果として場入り時に付与する。
  // 登場時効果が発動しない入り方（黄泉返り・奪取・オンライン復元）でも働くよう、
  // 二重付与防止フラグで管理する（復元時はシリアライズされたフラグで判定）。
  const discount = getSigilDiscountAmount(bc);
  if (discount > 0 && !bc._discountApplied && !isEffectNullified(bc)) {
    pl.sigilDiscount = (pl.sigilDiscount || 0) + discount;
    bc._discountApplied = true;
  }

  // 睡眠無効オーラ（ポルターガイスト等）：オーラ源が出たら眠っている味方を
  // 全員起こし、オーラ下で召喚された味方（自身・トークン・奪取含む）も
  // 召喚酔いなしにする。睡眠で付いた攻撃済み扱いも解除する
  // （実際に攻撃済みのユニットは再攻撃できない）。
  wakeAlliesUnderSleepImmunity(pl);

  // 宣言駆動リスナー：カード定義の effects（trigger が上記いずれか）を登録する。
  // オンライン同期で effects が落ちても id から定義を引き直せる（getCardEffects）。
  getCardEffects(bc).forEach(effect => {
    const listName = LISTENER_TRIGGERS[effect.trigger];
    if (!listName) return;
    if (!Array.isArray(pl[listName])) pl[listName] = []; // 旧形式のプレイヤーオブジェクト対策
    pl[listName].push({ uid, fn: (arg) => {
      const self = pl.field.find(c => c.uid === uid);
      if (!self || isEffectNullified(self)) return;
      // スペル使用時（マーリン等）はスペルのときだけ発動（陣地設置では発動しない）
      if (effect.trigger === 'spell' && arg && arg.type !== 'スペル') return;
      // 攻撃時・ユニット被ダメ時は「自分自身」が対象のときだけ発動
      if ((effect.trigger === 'attack' || effect.trigger === 'unitDamaged') &&
          (!arg || arg.uid !== uid)) return;
      if ((effect.trigger === 'damaged' || effect.trigger === 'unitDamaged') && G.gameOver) return;
      // 味方場入り時（ティターニア等）：自分以外の味方ユニットが場に出たときだけ。
      // コスト判定は設定コスト（arg.cost）で、実効コストの低下は数えない
      if (effect.trigger === 'allyEnter' &&
          (!arg || arg.type !== 'ユニット' || arg.uid === uid ||
           (effect.cost !== undefined && arg.cost !== effect.cost))) return;
      // リスナー引数を宣言エンジンの対象形式に変換
      let target = null;
      if (effect.trigger === 'oppSummon' || effect.trigger === 'allyEnter') target = { card: arg };
      else if (effect.trigger === 'oppSpell') target = { pl: arg };
      applyDeclaredEffect(pl, self, effect, target);
    }});
  });

  // HP0割り込み（c42不死鳥の揺籃）：trigger:'hpZero' 宣言から登録する。
  // checkHp が戻り値 true で敗北回避を判定するため、宣言エンジンではなく
  // ここで戻り値付きリスナーとして登録する（数値・ログは宣言から読む）
  getCardEffects(bc, 'hpZero').forEach(effect => {
    pl.hpZeroListeners.push({ uid, fn: () => {
      const idx = pl.field.findIndex(c => c.uid === uid);
      if (idx < 0 || isEffectNullified(pl.field[idx])) return false;
      pl.hp = effect.amount;
      const consumed = pl.field.splice(idx, 1)[0];
      onCardLeaveField(pl, uid);
      sendToGraveyard(pl, consumed);
      if (effect.log) addLog(effect.log, effect.logClass || 'heal');
      return true; // 敗北回避を呼び元に通知
    }});
  });
}

// 味方ユニットが場に出たときの共通通知（ティターニア等の allyEnter）。
// 通常召喚・トークン召喚・召喚シジル・黄泉返り・奪取・キメラ化の各経路から呼ぶ。
// オンライン復元（deserializeState の onCardEnterField 再登録）では呼ばないので、
// スナップショット往復で再成長することはない。
function triggerAllyEnter(pl, entered) {
  if (!pl || !entered || entered.type !== 'ユニット') return;
  [...(pl.allyEnterListeners || [])].forEach(l => l.fn(entered));
}

// シジルコスト割引の宣言値（c100天魔の魔女 kind:'sigilAdd' の discount）。
// 付与はエンジン側、解除は場を離れたとき／無効化されたときにここで読んで引く
function getSigilDiscountAmount(card) {
  const effect = getCardEffects(card).find(e => e.kind === 'sigilAdd');
  return effect ? (effect.discount || 0) : 0;
}

// ===== NULLIFY =====
// リリス等でユニットを無効化するときに呼ぶ共通処理。
// ・effect/keyword/trigger/aiRoleをクリアしてフラグを立てる
// ・「場にある限り有効」な状態変数（sigilDiscountなど）をここで解除する
// 今後このような即時加算型の永続効果を追加した場合は、このswitch内に解除処理を書く。
function applyNullify(unit) {
  const ownerPl = G.player.field.includes(unit) ? G.player : G.enemy;
  // 「場にある限り有効」な状態変数の解除（宣言から読む）。
  // 既に効果無効化済みなら割引は解除済みなので二重に引かない
  const discount = getSigilDiscountAmount(unit);
  if (discount > 0 && !isEffectNullified(unit)) {
    ownerPl.sigilDiscount = Math.max(0, (ownerPl.sigilDiscount || 0) - discount);
    addLog(`${unit.name}の効果が無効化：シジルコストが元に戻った`, 'damage');
  }
  // 無効化フラグを立てる（リスナー系はfn内のチェックで自動停止する）
  unit.keyword = '';
  unit.armor = 0; // 付与された装甲も消える
  unit._condKwApplied = false; // 条件キーワードも消える（再付与されない）
  unit.keywordNullified = true;
  unit.effectNullified = true;
  unit.trigger = '';
  unit.effect  = '【無効化済み】';
  unit.aiRole  = '';
}

// 効果のみ無効化（c134ナアマ）：死亡時・オーラ・継続トリガー・テキスト効果
// （ケルベロス上限／オルトロス2以下無効／シジル割引・複製等）は消えるが、
// キーワードと装甲（元・付与とも）は残る。既に得たバフ・追加済みシジルも残る。
// リスナーはfn内の isEffectNullified チェックで自動停止する。
function applyEffectNullify(unit) {
  if (!unit || unit.effect === '【無効化済み】') return; // 完全無効化済みには重ねない
  const ownerPl = G.player.field.includes(unit) ? G.player : G.enemy;
  const discount = getSigilDiscountAmount(unit);
  if (discount > 0 && !unit.effectNullified) {
    ownerPl.sigilDiscount = Math.max(0, (ownerPl.sigilDiscount || 0) - discount);
    addLog(`${unit.name}の効果が無効化：シジルコストが元に戻った`, 'damage');
  }
  unit.effectNullified = true;
  // 場入り時に付与済みの条件キーワードは、既に得たキーワードとして残る
}

// カードがフィールドから離れたとき、そのuidのリスナーをすべて解除する
function onCardLeaveField(pl, uid) {
  // シジルコスト割引を持つカードが場を離れる場合、割引を解除（AI側も同じ）
  // 無効化済みの場合は applyNullify で解除済みなので二重に引かない
  const leaving = pl.field.find(c => c.uid === uid);
  const leavingDiscount = leaving ? getSigilDiscountAmount(leaving) : 0;
  if (leaving && leavingDiscount > 0 && !isEffectNullified(leaving)) {
    pl.sigilDiscount = Math.max(0, (pl.sigilDiscount || 0) - leavingDiscount);
    leaving._discountApplied = false; // 奪取先で再付与できるようにする
    addLog(`${leaving.name}が場を離れた：シジルコストが元に戻った`, 'damage');
  }
  pl.sotListeners           = pl.sotListeners.filter(l => l.uid !== uid);
  pl.eotListeners           = pl.eotListeners.filter(l => l.uid !== uid);
  pl.oppEotListeners        = pl.oppEotListeners.filter(l => l.uid !== uid);
  pl.oppSotListeners        = pl.oppSotListeners.filter(l => l.uid !== uid);
  pl.oppSummonListeners     = (pl.oppSummonListeners || []).filter(l => l.uid !== uid);
  pl.allyEnterListeners     = (pl.allyEnterListeners || []).filter(l => l.uid !== uid);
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
  // ターン終了時に睡眠を解除。ただし長期睡眠（バンシー）は
  // sleepSkipEot の回数だけ解除をスキップして持続する
  const sleepImmune = hasSleepImmunity(pl);
  pl.field.forEach(c => {
    if (sleepImmune) {
      // 睡眠無効オーラ下では長期睡眠（バンシー）も持続しない
      c.sleepSkipEot = 0;
      c.sleeping = false;
      if (c.sleepAttacked) { c.hasAttacked = false; c.sleepAttacked = false; }
    } else if ((c.sleepSkipEot || 0) > 0) {
      c.sleepSkipEot--;
      c.sleeping = true;
    } else {
      c.sleeping = false;
      c.sleepAttacked = false; // 自然起床。hasAttackedは次ターン開始時にリセット
    }
  });
  // リスナー方式に統一（登録順に処理）
  [...pl.eotListeners].forEach(l => l.fn());
}

// 相手ターン終了時トリガーをまとめて発火する（自分のターンが終わった＝相手にとってoppEOT）
// 黄泉返りの帰還は、相手のターン終了時効果（EOT→OppEOT）の処理後に行う
function triggerOppEndOfTurn(pl) {
  [...pl.oppEotListeners].forEach(l => l.fn());
  if (typeof processReviveReturns === 'function') processReviveReturns(pl);
}

function endTurn() {
  if (G.gameOver) return;
  if (typeof clearSigilEcho === 'function') clearSigilEcho(); // 複製対象選択中のターン終了でもキューを残さない
  if (G.phase === 'discard') { addLog('捨てるカードを選んでください', null); return; }
  if (G.phase === 'search') { addLog('デッキからカードを選んでください', null); return; }
  // オンラインHost: 専用処理（Guestターン開始＋snapshot push）に委譲
  if (G.onlineMode && Online.myRole === 'host') { playerEndTurnOnline(); return; }
  triggerEndOfTurn(G.player);
  triggerOppEndOfTurn(G.enemy);
  cleanDeadUnits();
  checkHp(G.player);
  checkHp(G.enemy);
  if (G.gameOver) {
    // オンラインGuest: 終了時効果で決着してもHostに伝えてsnapshotで確定させる
    if (G.onlineMode) sendAction({ type: 'end-turn' });
    return;
  }

  G.selectedCard = null;
  G.phase = 'main';

  // ===== オンラインモード（Guest） =====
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

