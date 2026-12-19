// ===== ai.js =====
// AI思考ロジック（Easy=やさしい / Normal=ふつう / Hard=つよい）

// ===== AI =====
// カードプレイ後の次の行動までの間隔。スペルはカットイン（2100ms）を
// 見せ切ってから次へ進む（何を使ったか分かるように）
function aiPlayDelay(card) {
  return card.type === 'スペル' ? 2300 : 400;
}

function aiTurn() {
  if (G.gameOver) return;
  document.getElementById('ai-thinking').style.display = 'block';
  // Normal/Hard: update memory before acting
  if (G.aiDifficulty === 'normal' || G.aiDifficulty === 'hard') {
    G.aiMemory.prevPlayerField = G.player.field.map(c => c.id);
    G.aiMemory.prevPlayerHp = G.player.hp;
  }
  setTimeout(() => { aiAct(); }, 600);
}

function aiAct() {
  if (G.gameOver) { document.getElementById('ai-thinking').style.display = 'none'; return; }
  if (G.aiDifficulty === 'normal' || G.aiDifficulty === 'hard') { aiActNormal(G.aiDifficulty); return; }
  const ai = G.enemy;
  const player = G.player;

  // Prioritize lethal
  const playerHp = player.hp;
  const totalDamage = ai.field.filter(c => c.type === 'ユニット' && !c.sleeping && !c.hasAttacked)
    .reduce((s, u) => s + u.currentAtk, 0);

  // Play cards greedily (lowest cost first, highest value)
  let played = false;
  const fieldFull = ai.field.length >= 5;
  const playable = ai.hand
    .map((c, i) => ({c, i}))
    .filter(({c}) => effectiveCost(c) <= ai.mana && !(fieldFull && (c.type === 'ユニット' || c.type === '陣地')))
    .sort((a, b) => effectiveCost(b.c) - effectiveCost(a.c));

  if (playable.length > 0) {
    // Easy AI：相手フィールドにアラクネがいるとき、HP2以下のユニットは召喚しない
    const playerHasArakne = player.field.some(c => c.aiRole === 'trap' && !isEffectNullified(c));

    // 実際に使えるカード（スペルはターゲットが存在するもの・今ターンスキップ済みを除く）を先頭から探す
    const skipSet = G.aiSkipCards || new Set();
    const pick = playable.find(({c: nc, i: ni}) => {
      if (skipSet.has(ni)) return false;
      if (nc.type !== 'スペル') return true;
      return getAISpellTarget(nc, ai, player) !== null;
    });

    // アラクネ対応フィルタ（Easy：HP3以上のユニットは通常通り出す、HP2以下はスキップ）
    const pickFiltered = playable.find(({c: nc, i: ni}) => {
      if (skipSet.has(ni)) return false;
      if (playerHasArakne && nc.type === 'ユニット' && nc.hp <= 2) return false;
      if (nc.type !== 'スペル') return true;
      return getAISpellTarget(nc, ai, player) !== null;
    });

    const finalPick = playerHasArakne ? pickFiltered : pick;

    if (finalPick) {
      const {c, i} = finalPick;
      let target = null;
      if (c.type === 'スペル') {
        target = getAISpellTarget(c, ai, player);
        if (target === null) {
          // 対象なし：このカードはパス（手札に残す）して再度プレイ選定へ
          G.aiSkipCards = G.aiSkipCards || new Set();
          G.aiSkipCards.add(i);
          if (!G.gameOver) setTimeout(aiAct, 200);
          return;
        }
      } else if (hasDeclaredEffects(c, 'battlecry')) {
        target = getDeclaredBattlecryTarget(c, ai, player, 'easy');
      } else if (c.type === 'ユニット' && c.trigger === '登場時' && c.effect.includes('相手')) {
        target = {type: 'face'};
      } else if (c.type === 'ユニット' && c.trigger === '登場時' && c.effect.includes('敵ユニット1体')) {
        const weakest = player.field.filter(u => u.type === 'ユニット').sort((a,b) => a.currentHp - b.currentHp)[0];
        target = weakest ? {type: 'unit', card: weakest} : null;
      }
      const handBeforeEasy = ai.hand.length;
      executePlayCard(ai, i, target);
      // 使用が成立せず手札に戻ったカードは今ターン再選択しない（無限ループ防止）
      if (ai.hand.length === handBeforeEasy) {
        G.aiSkipCards = G.aiSkipCards || new Set();
        G.aiSkipCards.add(i);
      }
      if (!G.gameOver) setTimeout(aiAct, aiPlayDelay(c));
      return;
    }
    // 使えるカードが全て条件未達スペルの場合はフォールスルーしてシジル・攻撃フェーズへ
  }

  // シジル発動（AI）
  if (ai.sigilUseCount < sigilUseLimit(ai) && ai.mana >= Math.max(0, 2 - (ai.sigilDiscount || 0))) {
    let hp = ai.sigil;
    let target = null;
    const allChoiceEasy = (ai.extraSigils || []).length > 0 ? aiChooseSigilUse(ai, player, 'easy') : null;
    if (allChoiceEasy) { hp = allChoiceEasy.hp; target = allChoiceEasy.target; }
    else switch(hp.id) {
      case 'burn': 
        const weakUnit = player.field.filter(c => c.type === 'ユニット').sort((a,b) => a.currentHp - b.currentHp)[0];
        target = weakUnit ? {type:'unit', card: weakUnit} : {type:'face'};
        break;
      case 'heal': target = {type:'ally'}; break;
      case 'buff':
        const strongest = ai.field.filter(c => c.type === 'ユニット').sort((a,b) => b.currentAtk - a.currentAtk)[0];
        if (strongest) target = {type:'unit', card: strongest, isAlly: true};
        break;
      case 'debuff':
        const strongEnemy = player.field.filter(c => c.type === 'ユニット').sort((a,b) => b.currentAtk - a.currentAtk)[0];
        if (strongEnemy) target = {type:'unit', card: strongEnemy};
        break;
    }
    const sigilSnap = captureSigilSnapshot(ai, player, target);
    ai.mana -= Math.max(0, 2 - (ai.sigilDiscount || 0)); // c100割引（仕様決定）
    ai.sigilUseCount++;
    switch(hp.id) {
      case 'burn':
        if (target && target.type === 'unit') dealDamageToUnit(target.card, 1);
        else dealDamage(player, 1);
        addLog('AIシジル発動：焦熱', 'damage');
        break;
      case 'mid': spawnToken(ai, {id:'tok_mid', name:'フェアリー', type:'ユニット', cost:1, atk:1, hp:1, keyword:'', trigger:'', effect:''}); addLog('AIシジル発動：召喚','important'); break;
      case 'draw': drawCard(ai); addLog('AIシジル発動：叡智','important'); break;
      case 'heal': addLog('AIシジル発動：治癒', 'heal'); applyHeal(ai, 2, null); break;
      case 'buff': if (target && target.card) { target.card.currentAtk++; } addLog('AIシジル発動：鼓舞','heal'); break;
      case 'debuff': if (target && target.card) { applyDebuffToUnit(target.card, -1, 0); } addLog('AIシジル発動：衰弱','damage'); break;
    }
    cleanDeadUnits();
    onSigilUsed(ai); // フィル・ハイン
    checkHp(player);
    aiApplyFortunaEcho(ai, player, hp);
    renderSigilResult(sigilSnap); // シジル結果をその場で再描画＋数字／フラッシュ
    if (G.gameOver) { document.getElementById('ai-thinking').style.display = 'none'; return; }
    setTimeout(aiAct, 600);
    return;
  }

  // Attack with units
  const attackers = ai.field.filter(c => c.type === 'ユニット' && !c.sleeping && !c.hasAttacked);
  if (attackers.length > 0) {
    const attacker = attackers[0];
    const guardUnits = player.field.filter(c => c.type === 'ユニット' && c.keyword && c.keyword.includes('守護'));
    let target;

    if (guardUnits.length > 0) {
      target = {type:'unit', card: guardUnits[0]};
    } else if (player.field.filter(c => c.type === 'ユニット').length > 0) {
      const weakEnemy = player.field.filter(c => c.type === 'ユニット').sort((a,b) => a.currentHp - b.currentHp)[0];
      if (weakEnemy && weakEnemy.currentHp <= attacker.currentAtk && weakEnemy.currentAtk >= 3) {
        target = {type:'unit', card: weakEnemy};
      } else {
        target = {type:'face'};
      }
    } else {
      target = {type:'face'};
    }

    animAttack(attacker, false).then(() => {
      // 攻撃1回ごとに結果確定＋再描画＋ダメージ数字（animation-1）
      return resolveAttackWithRender(ai, attacker, player, target);
    }).then(() => {
      if (G.gameOver) { document.getElementById('ai-thinking').style.display = 'none'; return; }
      setTimeout(aiAct, 250);
    });
    return;
  }

  // End turn
  document.getElementById('ai-thinking').style.display = 'none';
  renderAll();
  setTimeout(() => {
    if (!G.gameOver) aiEndTurn();
  }, 500);
}


// フォルトゥナ c111：AIがシジルを使った後、場のフォルトゥナ数だけ同じシジルを複製発動する
// 対象はそのつど選び直す（0コスト・回数不消費）
function aiApplyFortunaEcho(ai, player, hp) {
  let remaining = fortunaCount(ai);
  while (remaining-- > 0 && !G.gameOver) {
    let target = null;
    switch (hp.id) {
      case 'burn': {
        const weak = player.field.filter(c => c.type === 'ユニット').sort((a,b) => a.currentHp - b.currentHp)[0];
        target = weak && weak.currentHp <= 1 ? {type:'unit', card: weak} : {type:'face'};
        break;
      }
      case 'buff': {
        const strongest = ai.field.filter(c => c.type === 'ユニット').sort((a,b) => b.currentAtk - a.currentAtk)[0];
        if (strongest) target = {type:'unit', card: strongest, isAlly: true};
        break;
      }
      case 'debuff': {
        const strong = player.field.filter(c => c.type === 'ユニット' && c.currentAtk > 0).sort((a,b) => b.currentAtk - a.currentAtk)[0];
        if (strong) target = {type:'unit', card: strong};
        break;
      }
      case 'heal': target = {type:'ally'}; break;
    }
    switch (hp.id) {
      case 'burn':
        if (target && target.type === 'unit') dealDamageToUnit(target.card, 1);
        else dealDamage(player, 1);
        addLog('AIフォルトゥナ複製：焦熱', 'damage'); break;
      case 'mid':
        if (ai.field.length >= FIELD_SLOTS) return;
        spawnToken(ai, {id:'tok_mid', name:'フェアリー', type:'ユニット', cost:1, atk:1, hp:1, keyword:'', trigger:'', effect:''});
        addLog('AIフォルトゥナ複製：召喚','important'); break;
      case 'draw': drawCard(ai); addLog('AIフォルトゥナ複製：叡智','important'); break;
      case 'heal': applyHeal(ai, 2, null); addLog('AIフォルトゥナ複製：治癒','heal'); break;
      case 'buff': if (target && target.card) target.card.currentAtk++; addLog('AIフォルトゥナ複製：鼓舞','heal'); break;
      case 'debuff': if (target && target.card) applyDebuffToUnit(target.card, -1, 0); addLog('AIフォルトゥナ複製：衰弱','damage'); break;
    }
    cleanDeadUnits();
    onSigilUsed(ai); // フィル・ハイン（複製も1回分）
    checkHp(player);
  }
}

// コイン（後攻補正）を使うべきか：マナ+1で新たに出せるカードがある、
// またはシジルが使えるようになるときだけ使う（意味のない即切り・温存し続けを防ぐ）
function aiShouldUseCoin(ai) {
  const others = ai.hand.filter(c => c.id !== 'tok_coin');
  const fieldFull = ai.field.length >= 5;
  // コインでちょうど出せるようになるカード（盤面満員時のユニット/陣地は除く）
  if (others.some(c => effectiveCost(c) === ai.mana + 1
      && !(fieldFull && (c.type === 'ユニット' || c.type === '陣地')))) return true;
  // 2枚出しが可能になる組み合わせ（例：残りマナ2で2コスト+1コスト）
  const costs = others.map(c => effectiveCost(c)).filter(n => n > 0).sort((a, b) => a - b);
  for (let i = 0; i < costs.length; i++) {
    for (let j = i + 1; j < costs.length; j++) {
      if (costs[i] + costs[j] === ai.mana + 1) return true;
    }
  }
  // シジルがコインで使えるようになる
  const sigilCost = Math.max(0, 2 - (ai.sigilDiscount || 0));
  if (ai.sigilUseCount < sigilUseLimit(ai) && sigilCost === ai.mana + 1) return true;
  return false;
}

// 崩壊の波動（c122）のAI選択：捨て札×両盤面の完全一致部分集合を全探索し、
// 敵の破壊利益から捨て札・自軍破壊の損失（死亡時効果の利益含む）を引いて
// 最も得な組み合わせを返す。損な組み合わせしかなければ null。
function aiChooseWave(ai, player, waveCard, difficulty) {
  const field = [...ai.field, ...player.field]
    .filter(c => c.type === 'ユニット' || c.type === '陣地');
  if (field.length === 0) return null;
  const hasBarrier = (u) => u.keyword?.includes('障壁') && !u.shieldBroken;
  const hasDeathrattle = (u) => u.trigger && u.trigger.includes('死亡時') &&
    !isEffectNullified(u);
  // 場のカード1枚を破壊する損得（正ならAIに得）
  const destroyScore = (c) => {
    const isEnemy = player.field.includes(c);
    if (hasBarrier(c)) return isEnemy ? 1.2 : -1.2; // 障壁剥離のみ
    if (c.type === '陣地') {
      const v = 3 + printedCost(c) * 1.0;
      return isEnemy ? v : -v;
    }
    const owner = isEnemy ? player : ai;
    let v = aiUnitValue(c, owner) + printedCost(c) * 0.5;
    if (isTokenCard(c)) v -= 1.0;
    // 死亡時効果は破壊された側の利益になる
    if (hasDeathrattle(c)) v -= 2.5;
    return isEnemy ? v : -v;
  };
  let best = null;
  ai.hand.forEach((discardCard, discardIdx) => {
    if (discardCard === waveCard) return;
    const total = printedCost(discardCard);
    if (!(total > 0)) return;
    // 捨て札の損失（墓地に行く分、黄泉返り・ムニンで拾える可能性は少し差し引く）
    let discardLoss = total * 1.1 + 1.0;
    if (discardCard.type === 'ユニット' &&
        ai.hand.some(c => getReviveEffect(c))) discardLoss -= 1.5;
    if (discardCard.type === 'スペル' &&
        ai.field.some(c => c.id === 'c114')) discardLoss -= 1.0;
    waveExactSubsets(field, total).forEach(subset => {
      // 敵を1枚も壊さない組み合わせは、自分の死亡時効果狙いのときだけ許す
      const enemyCount = subset.filter(c => player.field.includes(c)).length;
      const ownDeathrattle = subset.some(c => ai.field.includes(c) && hasDeathrattle(c));
      if (enemyCount === 0 && !ownDeathrattle) return;
      const score = subset.reduce((s, c) => s + destroyScore(c), 0) - discardLoss;
      if (!best || score > best.score) {
        best = {
          score,
          target: {
            type: 'wave', discardCard, discardIdx,
            targets: subset.map(c => ({type: 'unit', card: c, isAlly: ai.field.includes(c)})),
          },
        };
      }
    });
  });
  if (!best) return null;
  // 閾値：このカード自体（1マナ＋手札1枚）の消費に見合う得があるときだけ使う。
  // やさしいは少し素直に使うが、損な組み合わせでは使わない。
  const threshold = difficulty === 'easy' ? 1.0 : difficulty === 'hard' ? 2.5 : 2.0;
  return best.score >= threshold ? best : null;
}

// ===== 宣言駆動のAI対象選択（効果統一・移行第一弾） =====
// effects 宣言の ai.easy / ai.normal ポリシーを読む。宣言がないカードは undefined を返し、
// 従来のswitchに任せる。null は「今は使わない（手札に残す）」。
function getDeclaredAITarget(card, ai, player, difficulty) {
  const effects = getCardEffects(card, 'play');
  if (effects.length === 0) return undefined;
  const effect = effects[0];
  const policy = effect.ai && (effect.ai[difficulty] || effect.ai.normal);
  const enemyUnits = player.field.filter(c => c.type === 'ユニット');
  const allyUnits = ai.field.filter(c => c.type === 'ユニット');
  const byHighestAtk = [...enemyUnits].sort((a, b) => b.currentAtk - a.currentAtk)[0];
  switch (policy) {
    case 'allyFace': return {type: 'ally'};
    case 'face': return {type: 'face'};
    case 'coinOrNull': return aiShouldUseCoin(ai) ? {type: 'face'} : null;
    case 'healSynergyOrAllyFace': {
      const hbu = ai.field.find(c => c.aiRole === 'healSynergy');
      return hbu ? {type: 'unit', card: hbu, isAlly: true} : {type: 'ally'};
    }
    case 'highestAtkEnemyOrNull':
      // 仕様決定（判断3）：AIもプレイヤーと同じく、対象がいなければ本体に撃たない
      return byHighestAtk ? {type: 'unit', card: byHighestAtk} : null;
    case 'killableOrHighestAtkEnemyOrNull': {
      const killable = enemyUnits.filter(c => c.currentHp <= cappedUnitDamage(c, effect.amount))
        .sort((a, b) => b.currentAtk - a.currentAtk)[0];
      // 実ダメージ0になる相手（オルトロスの2以下無効・装甲等）には
      // 小さい除去を無駄撃ちしない。障壁剥離だけは意味があるので許す
      const effective = [...enemyUnits]
        .filter(c => cappedUnitDamage(c, effect.amount) > 0 ||
          (c.keyword?.includes('障壁') && !c.shieldBroken))
        .sort((a, b) => b.currentAtk - a.currentAtk)[0];
      const t = killable || effective;
      return t ? {type: 'unit', card: t} : null;
    }
    case 'enemyUnitsOrNull':
      // 仕様決定（判断3）：敵ユニットがいないときの全体効果の空撃ちを止める
      return enemyUnits.length > 0 ? {type: 'face'} : null;
    case 'allyUnitsOrNull':
      return allyUnits.length > 0 ? {type: 'face'} : null;
    case 'strongestAllyOrNull': {
      const strongest = [...allyUnits].sort((a, b) => b.currentAtk - a.currentAtk)[0];
      return strongest ? {type: 'unit', card: strongest, isAlly: true} : null;
    }
    case 'healSynergyOrStrongestAllyOrNull': {
      const hbu = ai.field.find(c => c.aiRole === 'healSynergy');
      const strongest = [...allyUnits].sort((a, b) => b.currentAtk - a.currentAtk)[0];
      const tgt = hbu || strongest;
      return tgt ? {type: 'unit', card: tgt, isAlly: true} : null;
    }
    case 'destroyTargetEnemyOrNull': {
      const t = player.field.filter(c => c.type === 'ユニット' || c.type === '陣地')
        .sort((x, y) => (y.currentAtk || 0) - (x.currentAtk || 0))[0];
      return t ? {type: 'unit', card: t} : null;
    }
    case 'enemyShrineOrNull': {
      const t = player.field.filter(c => c.type === '陣地')[0];
      return t ? {type: 'unit', card: t} : null;
    }
    case 'boardClearStrongerOrNull': {
      // 全体破壊（c52/c86）：相手の盤面が自分より強い時だけ使う
      const myPow = allyUnits.reduce((s, u) => s + u.currentAtk + u.currentHp, 0);
      const oppPow = enemyUnits.reduce((s, u) => s + u.currentAtk + u.currentHp, 0);
      return oppPow > myPow ? {type: 'face'} : null;
    }
    case 'bounceAllEasyOrNull': {
      // c108大洪水（やさしい）：相手の盤面が自分以上に強く、敵が2体以上いるとき使う
      const myPow = allyUnits.reduce((s, u) => s + u.currentAtk + u.currentHp, 0);
      const oppPow = enemyUnits.reduce((s, u) => s + u.currentAtk + u.currentHp, 0);
      return (enemyUnits.length >= 2 && oppPow >= myPow) ? {type: 'face'} : null;
    }
    case 'bounceAllOrNull': {
      // c108大洪水（ふつう/つよい）：バウンスは破壊より弱い除去として評価する。
      // 敵を戻す価値（盤面価値の一部＋コスト分、バーン分は実質除去として高く）
      // から、自分の盤面を失う損（登場時効果の再利用・傷んだ大型の回収は差し引き）
      // を引いて、十分プラスなら使う。自分の盤面が圧倒的に有利なら温存する。
      const hasBarrier = (u) => u.keyword?.includes('障壁') && !u.shieldBroken;
      const enemyBack = enemyUnits.filter(u => !hasBarrier(u));
      const allyBack = allyUnits.filter(u => !hasBarrier(u));
      if (enemyBack.length === 0 && allyBack.length === 0) return null;
      // 相手側：戻るユニットの価値。手札上限でバーンされる分は除去として加点
      let gain = 0;
      enemyBack.forEach((u, i) => {
        const burns = player.hand.length + i >= 7;
        gain += aiUnitValue(u, player) * (burns ? 0.9 : 0.45) + u.cost * 0.4;
        if (u.trigger && u.trigger.includes('死亡時')) gain += 1.5; // 死亡時を踏まない
        if (isTokenCard(u) && !burns) gain -= 1.0; // トークンは安く出し直される
      });
      gain += enemyUnits.filter(hasBarrier).length * 1.0; // 敵の障壁剥離
      // 自分側：盤面を失う損。再利用価値のあるユニットは損が小さい
      let loss = 0;
      allyBack.forEach((u, i) => {
        const burns = ai.hand.length + i >= 7;
        let l = aiUnitValue(u, ai) * (burns ? 0.9 : 0.45) + u.cost * 0.4;
        if (!burns && u.trigger && u.trigger.includes('登場時')) l -= 2.0 + u.cost * 0.3;
        if (!burns && u.currentHp <= Math.max(1, Math.floor(u.hp / 2)) && u.cost >= 4) l -= 1.5;
        if (!burns && (u.sleeping || isEffectNullified(u))) l -= 1.0;
        loss += Math.max(0, l);
      });
      loss += allyUnits.filter(hasBarrier).length * 1.0; // 自分の障壁剥離
      const myPow = allyUnits.reduce((s, u) => s + u.currentAtk + u.currentHp, 0);
      const oppPow = enemyUnits.reduce((s, u) => s + u.currentAtk + u.currentHp, 0);
      // 自分の盤面が圧倒的に有利なら、仕切り直しは損なので温存
      if (myPow >= oppPow + 10 && gain - loss < 8) return null;
      return (gain - loss >= 4.0) ? {type: 'face'} : null;
    }
    case 'shieldedOrHighestAtkEnemyOrNull': {
      // c80アヌビスの天秤：障壁持ちを優先、なければ最高ATK
      const shielded = enemyUnits.filter(c => c.keyword && c.keyword.includes('障壁') && !c.shieldBroken)
        .sort((a, b) => b.currentAtk - a.currentAtk)[0];
      const t = shielded || byHighestAtk;
      return t ? {type: 'unit', card: t} : null;
    }
    case 'destroyTransformTargetOrNull': {
      // c78生命の冒涜：最高ATKの敵を優先、なければ自分の最低コストユニット
      if (byHighestAtk) return {type: 'unit', card: byHighestAtk};
      const weakAlly = [...allyUnits].sort((a, b) => a.cost - b.cost)[0];
      return weakAlly ? {type: 'unit', card: weakAlly} : null;
    }
    case 'swapStatsEnemyOrNull': {
      // c90鏡写し：HPがATKより高い敵ユニットを弱体化
      const t = enemyUnits.filter(c => c.currentHp > c.currentAtk)
        .sort((a, b) => (b.currentHp - b.currentAtk) - (a.currentHp - a.currentAtk))[0];
      return t ? {type: 'unit', card: t} : null;
    }
    case 'bounceSpellEasyOrNull': {
      // c107風袋の開放（やさしい）：障壁持ちは無効化されるだけなので避け、
      // 最高ATKの敵を素直に戻す。敵がいなければ温存する
      const t = enemyUnits
        .filter(u => !(u.keyword?.includes('障壁') && !u.shieldBroken))
        .sort((a, b) => b.currentAtk - a.currentAtk)[0];
      return t ? {type: 'unit', card: t} : null;
    }
    case 'bounceSpellOrNull': {
      // c107風袋の開放（ふつう/つよい）：敵の大型・バフ済み・死亡時効果持ちを
      // 戻すか、自分の傷んだ大型や登場時効果持ちを戻して再利用する。
      // 障壁持ちは味方・敵とも無効化＋剥離になるだけなので対象にしない。
      // どちらも価値が低ければ温存する
      const noBarrier = (u) => !(u.keyword?.includes('障壁') && !u.shieldBroken);
      const enemyScore = (u) => aiUnitValue(u, player) + u.cost * 0.8
        + (u.trigger && u.trigger.includes('死亡時') ? 2.5 : 0)
        + Math.max(0, (u.currentAtk + u.currentHp) - (u.atk + u.hp)) * 0.5
        - (isTokenCard(u) ? 2.0 : 0)
        + (player.hand.length >= 7 ? 2.0 : 0); // 手札上限なら実質除去
      const allyScore = (u) => {
        let s = 0;
        if (u.trigger && u.trigger.includes('登場時')) s += 3.0 + u.cost * 0.5;
        if (u.currentHp <= Math.max(1, Math.floor(u.hp / 2)) && u.cost >= 4) s += 3.0;
        if (u.sleeping || isEffectNullified(u)) s += 2.0;
        if (isTokenCard(u)) s -= 2.0;
        if (ai.hand.length >= 6) s -= 2.0; // 戻すと手札を圧迫する
        return s;
      };
      const bestEnemy = enemyUnits.filter(noBarrier)
        .sort((a, b) => enemyScore(b) - enemyScore(a))[0];
      const bestAlly = allyUnits.filter(noBarrier)
        .sort((a, b) => allyScore(b) - allyScore(a))[0];
      const eScore = bestEnemy ? enemyScore(bestEnemy) : -Infinity;
      const aScore = bestAlly ? allyScore(bestAlly) : -Infinity;
      const enemyWorth = bestEnemy && (eScore >= 7.5 || bestEnemy.cost >= 5 ||
        (bestEnemy.trigger && bestEnemy.trigger.includes('死亡時')));
      const allyWorth = bestAlly && aScore >= 5.0;
      if (enemyWorth && (!allyWorth || eScore >= aScore + 2.0)) {
        return {type: 'unit', card: bestEnemy};
      }
      if (allyWorth) return {type: 'unit', card: bestAlly, isAlly: true};
      return null;
    }
    case 'shrineBounceEasyOrNull': {
      // c141ハイ・ブラジル（やさしい）：敵陣地を素直に戻す。なければ温存
      const t = player.field.filter(c => c.type === '陣地')
        .sort((a, b) => b.cost - a.cost)[0];
      return t ? {type: 'unit', card: t} : null;
    }
    case 'shrineBounceOrNull': {
      // c141ハイ・ブラジル：敵陣地を優先。敵陣地がなければ、維持費のある
      // 自陣地（マナシールド）を戻して張り直す使い方も検討する
      const enemyShrine = player.field.filter(c => c.type === '陣地')
        .sort((a, b) => b.cost - a.cost)[0];
      if (enemyShrine) return {type: 'unit', card: enemyShrine};
      const ownUpkeep = ai.field.find(c => c.type === '陣地' &&
        getCardEffects(c, 'sot').some(e => e.kind === 'upkeep'));
      if (ownUpkeep && ai.hand.length < 7 && ai.mana <= 2) {
        return {type: 'unit', card: ownUpkeep, isAlly: true};
      }
      return null;
    }
    case 'unitOrShrineBounceEasyOrNull': {
      // c142霞の空中牢獄（やさしい）：最高ATKの敵ユニット、なければ敵陣地
      const t = enemyUnits
        .filter(u => !(u.keyword?.includes('障壁') && !u.shieldBroken))
        .sort((a, b) => b.currentAtk - a.currentAtk)[0]
        || player.field.filter(c => c.type === '陣地').sort((a, b) => b.cost - a.cost)[0];
      return t ? {type: 'unit', card: t} : null;
    }
    case 'unitOrShrineBounceOrNull': {
      // c142霞の空中牢獄：風袋の開放の評価に敵陣地の価値を加えて選ぶ
      const unitTarget = getDeclaredAITarget(
        {...card, effects: [{...effect, ai: {normal: 'bounceSpellOrNull'}}]},
        ai, player, difficulty);
      const enemyShrine = player.field.filter(c => c.type === '陣地')
        .sort((a, b) => b.cost - a.cost)[0];
      const shrineScore = enemyShrine ? 4 + enemyShrine.cost * 1.2 : -Infinity;
      if (enemyShrine && (!unitTarget || shrineScore >= 8)) {
        return {type: 'unit', card: enemyShrine};
      }
      return unitTarget;
    }
    case 'transformHighestAtkOrNull': {
      // c102キルケーの薬（やさしい）：最高ATKの敵を変える
      return byHighestAtk ? {type: 'unit', card: byHighestAtk} : null;
    }
    case 'transformBestOrNull': {
      // c102キルケーの薬（ふつう/つよい）：障壁持ちは剥がすだけなので避け、
      // 死亡時効果・キーワード・バフ込みで価値の高い敵を優先。弱い敵には温存
      const score = (u) => aiUnitValue(u, player)
        + (u.trigger && u.trigger.includes('死亡時') ? 2.5 : 0)
        + Math.max(0, (u.currentAtk + u.currentHp) - (u.atk + u.hp)) * 0.5;
      const pool = enemyUnits.filter(u => !(u.keyword?.includes('障壁') && !u.shieldBroken));
      const best = [...pool].sort((a, b) => score(b) - score(a))[0];
      if (!best) return null;
      const worthwhile = score(best) >= 7.5 || best.cost >= 5 ||
        (best.trigger && best.trigger.includes('死亡時'));
      return worthwhile ? {type: 'unit', card: best} : null;
    }
    case 'waveOrNull': {
      // c122崩壊の波動：完全一致の組み合わせを探索し、損得が合うときだけ使う
      const choice = aiChooseWave(ai, player, card, difficulty);
      return choice ? choice.target : null;
    }
    case 'reviveOrNull': {
      // c120黄泉返り：墓地にユニットがいて場に空きがあるときだけ使う。
      // 弱いユニットしかいなければ温存する（やさしいは素直に使う）
      const candidates = graveyardUnits(ai);
      if (candidates.length === 0 || ai.field.length >= 5) return null;
      if (difficulty !== 'easy') {
        const best = aiChooseReviveCard(ai, player, candidates);
        if (!best || aiReviveScore(best, ai, player) < 4.5) return null;
      }
      return {type: 'face'};
    }
    case 'searchOrNull': {
      // c103/c104サーチ：候補がなければ使わない。タイミングは難易度で調整
      const candidates = searchCandidates(ai, effect);
      if (candidates.length === 0) return null;
      if (difficulty === 'easy') return {type: 'face'};
      const isLowSearch = effect.filter && effect.filter.maxCost !== undefined;
      if (isLowSearch) {
        // 手札に出せる低コストユニットがあるなら急がない（つよいはより温存）
        const hasPlayableLow = ai.hand.some(c => c.type === 'ユニット' && effectiveCost(c) <= ai.mana);
        if (difficulty === 'hard' && hasPlayableLow && ai.hand.length >= 4) return null;
        if (difficulty === 'normal' && hasPlayableLow && ai.mana <= 3) return null;
      } else {
        // 高コストサーチ：序盤に大型を抱え込むと手札を圧迫するので温存
        if (ai.maxMana < 4 && ai.hand.length >= 5) return null;
        if (difficulty === 'hard' && ai.maxMana < 5 && ai.hand.length >= 4) return null;
      }
      return {type: 'face'};
    }
    case 'lethalFaceOrNull': {
      const fieldAtk = ai.field.filter(c => c.type === 'ユニット').reduce((sum, u) => sum + u.currentAtk, 0);
      return (fieldAtk + reducedPlayerDamage(player, effect.amount) >= player.hp) ? {type: 'face'} : null;
    }
    default:
      return {type: 'face'};
  }
}

// 登場時効果のAI対象。宣言があるカードは結果（null含む）をそのまま使い、
// 宣言がないカードは undefined を返して従来のテキスト判定に任せる。
function getDeclaredBattlecryTarget(card, ai, player, difficulty) {
  const effects = getCardEffects(card, 'battlecry');
  if (effects.length === 0) return undefined;
  const effect = effects[0];
  if (!effect.target || effect.target.select !== 'choose') return null;
  // 睡眠効果は睡眠無効オーラ下の敵には効かない（障壁も剥がれない）ので対象にしない
  const enemyUnits = player.field.filter(c => c.type === 'ユニット' &&
    !(effect.kind === 'sleep' && hasSleepImmunity(player)));
  const policy = effect.ai && (effect.ai[difficulty] || effect.ai.normal);
  if (policy === 'multiHighestAtk') {
    // 複数対象（c82）：ATK高い順に count 体。1体なら単体、0体なら対象なし
    const sorted = [...enemyUnits].sort((a, b) => b.currentAtk - a.currentAtk);
    const count = effect.target.count || 2;
    if (sorted.length >= 2) {
      return {type: 'multi', targets: sorted.slice(0, count).map(card => ({card}))};
    }
    return sorted.length === 1 ? {type: 'unit', card: sorted[0]} : null;
  }
  if (policy === 'copyAllyRandom' || policy === 'copyAllyBest') {
    // c101エコー：自分の他のユニット（トークン除外）のコピーを選ぶ。
    // 対象がいなければ対象なしで召喚のみ（2/3として出す）
    const allies = ai.field.filter(c => c.type === 'ユニット' && !isTokenCard(c));
    if (allies.length === 0) return null;
    if (policy === 'copyAllyRandom') {
      return {type: 'unit', card: allies[Math.floor(Math.random() * allies.length)], isAlly: true};
    }
    const score = (u) => aiUnitValue(u, ai) + u.cost * 0.8
      + (u.trigger && u.trigger.includes('登場時') ? 2.0 : 0)
      + (difficulty === 'hard' && ai.hp <= 10 && (u.keyword || '').includes('守護') ? 2.0 : 0)
      + (difficulty === 'hard' && player.hp <= 10 && (u.keyword || '').includes('速攻') ? 2.0 : 0);
    const best = [...allies].sort((a, b) => score(b) - score(a))[0];
    return {type: 'unit', card: best, isAlly: true};
  }
  if (policy === 'armorAllyEasy' || policy === 'armorAlly') {
    // c117レプラホーン：味方ユニットに装甲:1。対象はレプラ自身も含む。
    // 味方がいなければ自身に付ける。
    const allies = ai.field.filter(c => c.type === 'ユニット');
    if (allies.length === 0) return {type: 'self', isAlly: true};
    if (policy === 'armorAllyEasy') {
      const strongest = [...allies].sort((a, b) => b.currentAtk - a.currentAtk)[0];
      return {type: 'unit', card: strongest, isAlly: true};
    }
    // ふつう/つよい：価値の高い味方（守護は特に）を優先。装甲が既に厚い相手は少し割引。
    const score = (u) => aiUnitValue(u, ai)
      + ((u.keyword || '').includes('守護') ? 2.0 : 0)
      - unitArmor(u) * 0.5;
    const best = [...allies].sort((a, b) => score(b) - score(a))[0];
    // 味方がごく弱いだけなら、1/1の自身に付けて生き残らせる方がよい
    if (score(best) < 2.0) return {type: 'self', isAlly: true};
    return {type: 'unit', card: best, isAlly: true};
  }
  if (policy === 'bounceHighestAtk' || policy === 'bounceBest') {
    // c106カリュブディス：敵ユニット1体を手札に戻す。対象なしなら本体として出す
    if (enemyUnits.length === 0) return null;
    if (policy === 'bounceHighestAtk') {
      // やさしい：最高ATKを素直に戻す（障壁持ちに吸われることもある）
      const t = [...enemyUnits].sort((a, b) => b.currentAtk - a.currentAtk)[0];
      return {type: 'unit', card: t};
    }
    // ふつう/つよい：障壁持ちは剥がすだけなので避け、バフ・死亡時・高コスト込みで
    // 価値の高い敵を戻す。戻す価値が低い小型しかいなければ対象なしで本体として出す
    const score = (u) => aiUnitValue(u, player) + u.cost * 0.8
      + (u.trigger && u.trigger.includes('死亡時') ? 2.5 : 0)
      + Math.max(0, (u.currentAtk + u.currentHp) - (u.atk + u.hp)) * 0.5
      - (isTokenCard(u) ? 2.0 : 0);
    const pool = enemyUnits.filter(u => !(u.keyword?.includes('障壁') && !u.shieldBroken));
    const best = [...pool].sort((a, b) => score(b) - score(a))[0];
    if (!best) return null;
    const worthwhile = score(best) >= 7.5 || best.cost >= 5 ||
      (best.trigger && best.trigger.includes('死亡時'));
    return worthwhile ? {type: 'unit', card: best} : null;
  }
  if (policy === 'effectNullifyEasy' || policy === 'effectNullify') {
    // c134ナアマ：効果のみ無効化。死亡時・オーラ・継続・テキスト効果持ちを優先。
    // 既に効果／完全無効化済みの敵は空振りなので対象にしない。
    if (enemyUnits.length === 0) return null;
    const hasOngoingEffect = (u) => !isEffectNullified(u) && (
      (u.trigger && u.trigger.includes('死亡時')) ||
      getCardEffects(u).some(e => ['aura','sot','oppSot','eot','oppEot','oppSummon',
        'allyEnter','spell','oppSpell','heal','damaged','unitDamaged','attack','hpZero','counter']
        .includes(e.trigger)) ||
      u.aiRole === 'sigilSynergy' || u.aiRole === 'trap' ||
      u.aiRole === 'healSynergy' || u.aiRole === 'spellSynergy');
    const holders = enemyUnits.filter(hasOngoingEffect);
    if (holders.length === 0) {
      // 空振りしかいない：障壁持ちがいれば剥がす価値はあるので最高ATKの障壁持ちへ。
      // それもなければ対象なしで本体として出す（やさしいも同じ）
      const shielded = enemyUnits
        .filter(u => u.keyword?.includes('障壁') && !u.shieldBroken)
        .sort((a, b) => b.currentAtk - a.currentAtk)[0];
      return shielded ? {type: 'unit', card: shielded} : null;
    }
    if (policy === 'effectNullifyEasy') {
      // やさしい：効果持ちの中で最も弱い敵を素直に選ぶ（障壁に吸われることもある）
      const t = [...holders].sort((a, b) => a.currentHp - b.currentHp)[0];
      return {type: 'unit', card: t};
    }
    // ふつう/つよい：障壁持ちは剥がすだけなので避け、効果の価値が高い敵を優先
    const score = (u) => aiUnitValue(u, player) + u.cost * 0.8
      + (u.trigger && u.trigger.includes('死亡時') ? 2.5 : 0)
      + (u.aiRole === 'sigilSynergy' ? 3.0 : 0)
      + (getCardEffects(u, 'aura').some(e => e.kind === 'sleepImmunity') ? 2.5 : 0);
    const pool = holders.filter(u => !(u.keyword?.includes('障壁') && !u.shieldBroken));
    const best = [...pool].sort((a, b) => score(b) - score(a))[0];
    if (best) return {type: 'unit', card: best};
    // 効果持ちが障壁持ちだけなら、剥がすために最高ATKの障壁持ちへ
    const t = [...holders].sort((a, b) => b.currentAtk - a.currentAtk)[0];
    return {type: 'unit', card: t};
  }
  let t = null;
  if (policy === 'weakestEnemyOrFace') {
    t = [...enemyUnits].sort((a, b) => a.currentHp - b.currentHp)[0];
  } else if (policy === 'highestAtkEnemyOrFace') {
    t = [...enemyUnits].sort((a, b) => b.currentAtk - a.currentAtk)[0];
  }
  if (!t && effect.kind === 'sleep') return null; // 睡眠対象なし／全員無効なら本体のみ出す
  return t ? {type: 'unit', card: t} : {type: 'face'};
}

function getAISpellTarget(card, ai, player) {
  // 全スペル宣言済み（移行第四弾で完了）。対象は宣言の ai ポリシーで決まる
  const declared = getDeclaredAITarget(card, ai, player, 'easy');
  return declared !== undefined ? declared : {type: 'face'};
}

// ===== NORMAL AI =====

// ===== ファミリア（c143）による手札参照 =====
// AIの場に有効なファミリアがいる場合だけ、相手手札を判断材料にする。
// いない場合は null を返し、呼び出し側は従来の推定・盤面判断だけを使う。
// 「次ターンに実際に使える脅威」を中心に見るため、相手の次ターンの
// 最大マナ（通常の+1と手札の魔力の欠片を考慮）で出せるカードに限る。
function aiRevealedHandInfo(ai, player) {
  if (!ai || !player || typeof hasRevealHand !== 'function' || !hasRevealHand(ai)) return null;
  const hand = player.hand || [];
  const hasCoin = hand.some(c => c.id === 'tok_coin');
  const nextMana = Math.min(10, (player.maxMana || 0) + 1) + (hasCoin ? 1 : 0);
  const playable = hand.filter(c => c.id !== 'tok_coin' && effectiveCost(c, player) <= nextMana);
  const info = {
    hand, playable, nextMana,
    unitCount: hand.filter(c => c.type === 'ユニット').length,
    boardClear: null, // {card, amount, destroy} amount=999は全体破壊/バウンス級
    faceDamage: 0, hasteDamage: 0, handFaceDamage: 0,
    bigThreat: null, guardInHand: false, removalInHand: false,
    lethalNext: false, incomingNext: 0,
  };
  const considerClear = (card, amount, destroy) => {
    if (!info.boardClear || amount > info.boardClear.amount) {
      info.boardClear = {card, amount, destroy: !!destroy};
    }
  };
  for (const card of playable) {
    const effects = getCardEffects(card);
    const kw = card.keyword || '';
    if (card.type === 'ユニット' && kw.includes('守護')) info.guardInHand = true;
    if (card.type === 'ユニット' &&
        (card.cost >= 7 || (card.atk || 0) >= 5 || card.aiRole === 'finisher')) {
      if (!info.bigThreat || (card.atk || 0) > (info.bigThreat.atk || 0)) info.bigThreat = card;
    }
    // 速攻ユニットは次ターンにそのまま本体打点になる（条件付き速攻も含む）
    const conditionalHaste = effects.some(e => e.kind === 'conditionalKeywords' &&
      (e.keywords || e.keyword || '').includes('速攻') &&
      ensureGraveyard(player).length >= (e.graveyardAtLeast || 8));
    if (card.type === 'ユニット' && (kw.includes('速攻') || conditionalHaste)) {
      info.hasteDamage += Math.max(0, card.atk || 0);
    }
    for (const e of effects) {
      if (e.trigger !== 'play' && e.trigger !== 'battlecry') continue;
      const target = e.target || {};
      if (e.kind === 'destroyAll' || e.kind === 'bounceAll') considerClear(card, 999, true);
      else if (e.kind === 'chainDamage') considerClear(card, (e.amount || 1) * (e.times || 1), false);
      else if (e.kind === 'damage' && target.side === 'enemy' && target.zone === 'unit' &&
               target.select === 'all' && (e.amount || 0) >= 2) {
        considerClear(card, e.amount || 0, false);
      } else if (e.kind === 'debuff' && target.side === 'enemy' && target.zone === 'unit' &&
                 target.select === 'all' && (e.hp || 0) <= -1) {
        considerClear(card, Math.abs(e.hp), false);
      }
      if (e.kind === 'damage' && target.side === 'enemy' &&
          (target.zone === 'face' || target.zone === 'faceOrUnit')) {
        info.faceDamage += e.amount || 0;
      }
      if (['destroy','destroyTransform','damageThenDestroy','steal','nullify','bounce'].includes(e.kind) &&
          target.side !== 'ally' && (target.zone === 'unit' || target.zone === 'unitOrShrine')) {
        info.removalInHand = true;
      }
      if (e.kind === 'damage' && target.side === 'enemy' && target.zone === 'unit' &&
          target.select === 'choose' && (e.amount || 0) >= 4) {
        info.removalInHand = true;
      }
    }
    if (card.aiRole === 'boardClear' && !info.boardClear) considerClear(card, 2, false);
  }
  info.handFaceDamage = info.faceDamage + info.hasteDamage;
  // 次ターンの本体打点：盤面ユニット＋手札の速攻/直接ダメージ。
  // 自分に守護がいれば、隠密以外の盤面・速攻打点は本体へ通らない近似にする。
  const aura = getAuraBonus(player);
  const myGuard = ai.field.some(c => c.type === 'ユニット' && (c.keyword || '').includes('守護'));
  const boardFace = player.field
    .filter(c => c.type === 'ユニット')
    .filter(c => !myGuard || (c.keyword || '').includes('隠密'))
    .reduce((sum, u) => sum + Math.max(0, u.currentAtk + aura.atk), 0);
  const hasteFace = myGuard ? 0 : info.hasteDamage;
  info.incomingNext = boardFace + hasteFace + info.faceDamage;
  info.lethalNext = info.incomingNext >= ai.hp;
  return info;
}


// カードのシナジー価値を評価する（aiRoleベース・ID非依存）
function aiCardValue(card, ai, player) {
  let val = card.cost; // ベースはコスト
  const role = card.aiRole || '';
  const isSpell = card.type === 'スペル';

  // === aiRoleベースのシナジー判断 ===

  // 場にhealSynergyユニットがいるなら healSpell を最優先
  const hasHealSynergy = ai.field.some(c => c.aiRole === 'healSynergy');
  if (hasHealSynergy && role === 'healSpell') val += 4;

  // 場にspellSynergyユニットがいるならスペル全般を優先
  const hasSpellSynergy = ai.field.some(c => c.aiRole === 'spellSynergy');
  if (hasSpellSynergy && isSpell) val += 3;

  // healSynergyユニット自体：手札にhealSpellがあれば出す価値が高い
  if (role === 'healSynergy' && ai.hand.some(c => c.aiRole === 'healSpell')) val += 3;

  // spellSynergyユニット自体：手札にスペルが2枚以上あれば出す価値が高い
  if (role === 'spellSynergy' && ai.hand.filter(c => c.type === 'スペル').length >= 2) val += 2;

  // fieldBuff：場のユニット数に応じて価値が上下
  if (role === 'fieldBuff') {
    const unitCount = ai.field.filter(c => c.type === 'ユニット').length;
    val += unitCount * 2;
    if (unitCount === 0) val -= 10; // 場が空なら事実上封印
  }

  // sigilSynergy（フォルトゥナ）：出したターンにシジルも使えるマナが残るなら価値上昇
  if (role === 'sigilSynergy') {
    const sigilCost = Math.max(0, 2 - (ai.sigilDiscount || 0));
    if (ai.sigilUseCount < sigilUseLimit(ai) && ai.mana - effectiveCost(card) >= sigilCost) val += 3;
    else val += 1;
  }

  // sigilBonus（オースティン）：このターン追加でシジルが撃てるマナがあるほど価値上昇。
  // 既に上限まで使っていても上限+1で撃てる。撃てないならただの1/1
  if (role === 'sigilBonus') {
    const sigilCost = Math.max(0, 2 - (ai.sigilDiscount || 0));
    const manaAfter = ai.mana - effectiveCost(card);
    const usesLeft = sigilUseLimit(ai) + 1 - ai.sigilUseCount;
    if (manaAfter >= sigilCost && usesLeft > 0) val += 2.5;
    else if (ai.field.some(c => c.aiRole === 'sigilGrow')) val += 1;
    else val -= 1;
  }
  // sigilGrow（フィル・ハイン）：シジルを撃てるターンに出すほど育つ
  if (role === 'sigilGrow') {
    const sigilCost = Math.max(0, 2 - (ai.sigilDiscount || 0));
    if (ai.sigilUseCount < sigilUseLimit(ai) && ai.mana - effectiveCost(card) >= sigilCost) val += 2;
    if (ai.field.some(c => c.aiRole === 'sigilSynergy')) val += 1.5;
  }
  // revealHand（ファミリア）：0/1の壁に加え、手札情報で後続判断が良くなる分を評価
  if (role === 'revealHand') val += 1.5;

  // manaShield（マナシールド）：維持費が毎ターン1マナかかるので序盤は重い。
  // 自HPが低い・相手盤面の打点が高いほど価値上昇。2枚目は割引。
  if (role === 'manaShield') {
    const enemyAtk = player.field.filter(c => c.type === 'ユニット')
      .reduce((s, u) => s + Math.max(0, u.currentAtk), 0);
    if (ai.maxMana <= 3) val -= 3;
    else if (ai.maxMana <= 5) val -= 1;
    if (ai.hp <= 10) val += 3;
    else if (ai.hp <= 15) val += 1.5;
    val += Math.min(3, enemyAtk * 0.4);
    if (playerDamageReduction(ai) > 0) val -= 2;
  }

  // ワイトキング c91：墓地15枚以上で+5/+5。届いていれば価値上昇、未満は温存寄り
  if (card.id === 'c91') {
    if (ensureGraveyard(ai).length >= 15) val += 5;
    else val -= 3;
  }

  // finisher：相手HPが15以下なら価値上昇
  if (role === 'finisher' && player.hp <= 15) val += 3;

  // emergencyHeal：自分HPが低いほど価値上昇
  if (role === 'emergencyHeal') {
    if (ai.hp <= 5) val += 8;
    else if (ai.hp <= 10) val += 4;
  }

  // boardClear：相手フィールドのユニット数が多いほど価値上昇
  if (role === 'boardClear') {
    const enemyCount = player.field.filter(c => c.type === 'ユニット').length;
    val += enemyCount * 2;
    if (enemyCount === 0) val -= 8;
  }

  // 自分の盤面も巻き込む全体破壊（c86ハルマゲドン）：自分の盤面が多いほど価値を下げる
  const ownFieldPenalty = (getCardEffects(card, 'play')[0] || {}).aiOwnFieldPenalty;
  if (ownFieldPenalty) {
    val -= ai.field.length * ownFieldPenalty; // 自分の盤面破壊コスト
  }

  // 手札の高コストカードと相性がいいカード（c85魔女の工房：宣言 aiHandCostValue）
  const handCostValue = getCardEffects(card).map(e => e.aiHandCostValue).find(Boolean);
  if (handCostValue) {
    const maxHandCost = ai.hand.length > 0 ? Math.max(...ai.hand.map(c => c.cost)) : 0;
    if (maxHandCost >= handCostValue.threshold) val += handCostValue.bonus;
    else if (maxHandCost >= handCostValue.midThreshold) val += handCostValue.midBonus;
    else val += handCostValue.penalty; // 軽いカードしかなければ価値低
  }

  // === 盤面状況による汎用補正 ===

  // 前ターンに相手が強ユニットを新たに出した→除去系を優先
  const newThreats = player.field.filter(c =>
    c.type === 'ユニット' &&
    !G.aiMemory.prevPlayerField.includes(c.id) &&
    c.currentAtk >= 4
  );
  if (newThreats.length > 0) {
    if (role === 'boardClear') val += 3;
    if (card.effect?.includes('破壊') || card.effect?.includes('点ダメ')) val += 2;
  }

  // 相手HPが10以下→フィニッシャー・速攻・ダメスペル優先
  if (player.hp <= 10) {
    if (role === 'finisher') val += 4;
    if (card.keyword?.includes('速攻')) val += 3;
    if (isSpell && card.effect?.includes('点ダメ')) val += 2;
  }

  // 自分HPが10以下→回復優先
  if (ai.hp <= 10) {
    if (role === 'healSpell') val += 3;
    if (role === 'emergencyHeal') val += 4;
  }

  // 守護が場にいないとき→守護ユニットを優先
  const hasGuard = ai.field.some(c => c.type === 'ユニット' && c.keyword?.includes('守護'));
  if (!hasGuard && card.keyword?.includes('守護')) val += 2;

  // 速攻：相手守護がいないときフェイス詰め補正
  if (card.keyword?.includes('速攻') && !player.field.some(c => c.keyword?.includes('守護'))) val += 1;

  // trap（アラクネ）：ファミリアで見えている場合だけ実数、見えていない場合は推定3
  if (role === 'trap') {
    const revealedForTrap = aiRevealedHandInfo(ai, player);
    const enemyUnitCardsInHand = revealedForTrap ? revealedForTrap.unitCount : 3;
    val += enemyUnitCardsInHand;
    // 相手フィールドにユニットが多い＝これ以上出してくる可能性大
    val += player.field.filter(c => c.type === 'ユニット').length;
  }

  // 新カード（c101〜c104）の状況補正
  const playKind = (getCardEffects(card, 'play')[0] || {}).kind;
  const battlecryKind = (getCardEffects(card, 'battlecry')[0] || {}).kind;
  if (battlecryKind === 'copyToHand') {
    // コピー対象がいなければただの2/3なので温存寄りに
    const hasCopyTarget = ai.field.some(c => c.type === 'ユニット' && !isTokenCard(c));
    val += hasCopyTarget ? 2 : -3;
  }
  if (playKind === 'transform') {
    const threat = player.field.filter(c => c.type === 'ユニット')
      .sort((a, b) => aiUnitValue(b, player) - aiUnitValue(a, player))[0];
    if (!threat) val -= 8;
    else if (threat.trigger && threat.trigger.includes('死亡時')) val += 2;
  }
  if (battlecryKind === 'doubleHp') {
    // ウロボロス：HPが高いほど倍化の得が大きい。低HPでは温存寄り
    // （他に出すものがなければ通常の価値順で出る）
    if (ai.hp >= 20) val += 6;
    else if (ai.hp >= 15) val += 3;
    else if (ai.hp <= 8) val -= 4;
  }
  if (battlecryKind === 'randomPings') {
    // ヒュドラ：登場時1点×9回の期待値。盤面が空なら全部本体へ行くので
    // フィニッシャー価値が高く、相手HPが低いほど優先する。
    // 1点が通らない敵（オルトロス・装甲・障壁）が多いほど割り引く
    const pingEffect = getCardEffects(card, 'battlecry')[0] || {};
    const pingCount = pingEffect.count || 9;
    const enemyUnitsForPing = player.field.filter(c => c.type === 'ユニット');
    const immuneUnits = enemyUnitsForPing.filter(u =>
      cappedUnitDamage(u, pingEffect.amount || 1) === 0 &&
      !(u.keyword?.includes('障壁') && !u.shieldBroken)).length;
    val += 3;
    if (enemyUnitsForPing.length === 0) val += 3;
    if (player.hp <= pingCount) val += 4;
    else if (player.hp <= 15) val += 1.5;
    val -= immuneUnits * 0.8;
    if (playerDamageReduction(player) > 0) val -= 1;
  }
  if (getCardEffects(card, 'aura').some(e => e.kind === 'damageImmuneBelow')) {
    // オルトロス：小さい攻撃が多い相手ほど壁として価値が高い
    const smallAttackers = player.field.filter(c => c.type === 'ユニット' &&
      Math.max(0, c.currentAtk + getAuraBonus(player).atk) <= 2).length;
    val += 1 + Math.min(smallAttackers, 3) * 0.7;
  }
  const innateArmor = getCardEffects(card, 'aura')
    .filter(e => e.kind === 'armor')
    .reduce((s, e) => s + (e.amount || 0), 0);
  if (innateArmor > 0) {
    // デュラハン等：元からの装甲は被ダメージ軽減分だけ場持ちがよい
    // （場のユニット価値 aiUnitValue の装甲評価と同じ係数）
    val += innateArmor * 1.2;
  }
  if (battlecryKind === 'bounce') {
    // カリュブディス：戻せる脅威がいれば価値上昇、いなければ5/5本体として控えめに
    const threat = player.field.filter(c => c.type === 'ユニット' &&
        !(c.keyword?.includes('障壁') && !c.shieldBroken))
      .sort((a, b) => aiUnitValue(b, player) - aiUnitValue(a, player))[0];
    if (!threat) val -= 2;
    else if (aiUnitValue(threat, player) >= 7 || threat.cost >= 5) val += 3;
    else val += 1;
  }
  if (playKind === 'bounce') {
    // 風袋の開放：戻す価値のある対象がいなければ温存寄りにする
    const hasTarget = getDeclaredAITarget(card, ai, player, 'normal') !== null;
    val += hasTarget ? 2 : -8;
  }
  if (playKind === 'bounceAll') {
    // 大洪水：使う価値のある盤面でなければ温存寄りにする
    const worthUsing = getDeclaredAITarget(card, ai, player, 'normal') !== null;
    val += worthUsing ? 2 : -8;
  }
  if (playKind === 'gainMana') {
    // コイン：使うべきタイミングなら最優先（先に切って大きいカードを出す）、
    // そうでなければ温存する
    val += aiShouldUseCoin(ai) ? 10 : -10;
  }
  if (playKind === 'discardDestroyExact') {
    // 崩壊の波動：得な完全一致の組み合わせがあるときだけ価値がある
    const choice = aiChooseWave(ai, player, card, 'normal');
    val += choice ? Math.min(6, choice.score) : -10;
  }
  if (playKind === 'revive') {
    // 黄泉返り：墓地の最良ユニットの価値で評価。候補なし・場満員なら封印
    const candidates = (typeof graveyardUnits === 'function') ? graveyardUnits(ai) : [];
    if (candidates.length === 0 || ai.field.length >= 5) val -= 10;
    else {
      const best = aiChooseReviveCard(ai, player, candidates);
      val += best ? Math.min(6, aiReviveScore(best, ai, player) * 0.6) : -10;
    }
  }
  if (playKind === 'search') {
    const eff = getSearchEffect(card);
    if (!eff || searchCandidates(ai, eff).length === 0) val -= 10;
    else if (ai.hand.length <= 3) val += 1.5;
  }
  if (battlecryKind === 'search') {
    // フギン：デッキにスペルがあればサーチ分だけ価値上昇。なければただの2/3
    const eff = getCardEffects(card, 'battlecry')[0];
    const candidates = eff ? searchCandidates(ai, eff) : [];
    val += candidates.length > 0
      ? 2 + Math.min(2, Math.max(...candidates.map(c => c.cost)) * 0.3)
      : -2;
  }
  if (battlecryKind === 'recoverUnit') {
    // カロン：墓地にユニットがあるとき出す価値を上げる。なければただの2/2
    const graveUnits = (typeof graveyardUnits === 'function') ? graveyardUnits(ai) : [];
    if (graveUnits.length > 0) {
      val += 2 + Math.min(2, Math.max(...graveUnits.map(c => c.cost)) * 0.3);
    } else {
      val -= 2;
    }
  }
  if (battlecryKind === 'reviveMulti') {
    // アズラエル：墓地15枚以上で蘇生できるなら大きく加点。未満は温存寄り
    const graveCount = ensureGraveyard(ai).length;
    const candidates = (typeof graveyardUnits === 'function') ? graveyardUnits(ai) : [];
    if (graveCount >= 15 && candidates.length > 0 && ai.field.length < 4) {
      const picks = aiChooseReviveCards(ai, player, candidates,
        Math.min(2, 4 - ai.field.length));
      val += 2 + picks.reduce((sum, c) => sum + aiReviveScore(c, ai, player) * 0.5, 0);
    } else if (graveCount < 15) {
      val -= 3;
    }
  }
  // 条件キーワード（ヴリコラカス）：召喚時点で条件を満たしていれば速攻・ドレイン分を加点。
  // 満たしていなければ墓地の溜まり具合で少しだけ割り引く
  const condKw = getCardEffects(card, 'battlecry').find(e => e.kind === 'conditionalKeywords');
  if (condKw) {
    const graveCount = ensureGraveyard(ai).length;
    val += graveCount >= (condKw.graveyardAtLeast || 8) ? 3
      : -1.5 + graveCount * 0.15;
  }
  // 墓地軽減（グール）：軽減が小さいうちは割高なので温存寄り。
  // 軽減後の実効コストで出せるかどうかは playable 判定側（effectiveCost）で見る
  if (getCardEffects(card, 'aura').some(e => e.kind === 'graveyardCostReduction')) {
    const reduction = (typeof graveyardCostReduction === 'function')
      ? graveyardCostReduction(card, ai) : 0;
    if (reduction < 2) val -= 2.5;
    else if (reduction >= 4) val += 1.5;
  }
  // ネクロポリス：毎ターン亡者を出す陣地。盤面が埋まっていると出せない分を割引
  if (card.id === 'c139') {
    val += ai.field.length >= 4 ? -2 : 2;
    if (ensureGraveyard(ai).length >= 8) val += 1.5;
  }
  if (battlecryKind === 'recoverSpell') {
    // ムニン：墓地にスペルがあるとき出す価値を上げる。なければただの2/3
    const graveSpells = (typeof graveyardSpells === 'function') ? graveyardSpells(ai) : [];
    if (graveSpells.length > 0) {
      val += 2 + Math.min(2, Math.max(...graveSpells.map(c => c.cost)) * 0.3);
    } else {
      val -= 2;
    }
  }
  const eotKind = (getCardEffects(card, 'eot')[0] || {}).kind;
  if (eotKind === 'sleep') {
    // アルラウネ：起きている敵がいるほど、盤面に残して眠らせる価値が高い。
    // 相手に睡眠無効オーラがあれば眠らせられないので価値を下げる
    const awakeEnemies = hasSleepImmunity(player) ? 0
      : player.field.filter(c => c.type === 'ユニット' && !c.sleeping).length;
    val += awakeEnemies > 0 ? Math.min(awakeEnemies, 3) : -1;
  }
  // 睡眠無効オーラ（ポルターガイスト／クイックシルバー）：味方全員が即攻撃できる。
  // 眠っている味方・手札のユニットが多いほど先に出す価値が高い。2枚目は割引。
  if (getCardEffects(card, 'aura').some(e => e.kind === 'sleepImmunity')) {
    if (hasSleepImmunity(ai)) {
      val -= 2;
    } else {
      const sleepingAllies = ai.field.filter(c => c.type === 'ユニット' && c.sleeping && !c.hasAttacked).length;
      const handUnits = ai.hand.filter(c => c.type === 'ユニット' && c !== card).length;
      val += 2 + sleepingAllies * 1.0 + Math.min(handUnits, 3) * 0.5;
    }
  }
  // 死亡時にカードを手札に加える（ポルターガイスト）：倒されても仕事をする分
  if (getCardEffects(card, 'deathrattle').some(e => e.kind === 'addCardToHand')) {
    val += ai.hand.length >= 7 ? 0.5 : 1.5;
  }
  if (eotKind === 'heal') {
    // ブラウニー：傷ついた味方がいるときに出す価値を少し上げる
    const damagedAllies = ai.field.filter(c => c.type === 'ユニット' && c.currentHp < c.hp).length;
    if (damagedAllies > 0) val += 1.5;
  }
  // 育つユニット（ティターニア）：手札の育成材料（コスト1ユニット・
  // コスト1トークン召喚・墓地コスト1への黄泉返り）と召喚シジルで評価する。
  // 先に出してから材料を出すと育つので、材料があるほど先出し優先。
  const growEffect = getCardEffects(card, 'allyEnter').find(e => e.kind === 'growOnCost');
  const growCost = growEffect ? (growEffect.cost ?? 1) : 1;
  const enablerCount = (c) => {
    if (c === card) return 0;
    let n = 0;
    if (c.type === 'ユニット' && c.cost === growCost) n += 1;
    getCardEffects(c).forEach(e => {
      if (e.kind === 'summon' && e.token && (e.token.cost ?? 0) === growCost) n += (e.count || 1);
      if (e.kind === 'revive' && typeof graveyardUnits === 'function' &&
          graveyardUnits(ai).some(u => u.cost === growCost)) n += 1;
    });
    return n;
  };
  if (growEffect) {
    let enablers = ai.hand.reduce((s, c) => s + enablerCount(c), 0);
    const sigilCost = Math.max(0, 2 - (ai.sigilDiscount || 0));
    const hasSummonSigil = (ai.sigil && ai.sigil.id === 'mid') ||
      (ai.extraSigils || []).includes('mid');
    if (hasSummonSigil && ai.sigilUseCount < sigilUseLimit(ai) &&
        ai.mana - effectiveCost(card) >= sigilCost && ai.field.length < 4) enablers += 1;
    val += enablers > 0 ? Math.min(4, 1 + enablers) : -1;
  } else {
    // 場に育つユニットがいるなら、育成材料を優先して出す
    const growers = ai.field.filter(c => c.type === 'ユニット' &&
      !isEffectNullified(c) &&
      getCardEffects(c, 'allyEnter').some(e => e.kind === 'growOnCost')).length;
    if (growers > 0) val += enablerCount(card) * 2 * growers;
  }

  // ===== ファミリアで見えた手札への対応（ふつう／つよい共通） =====
  const revealed = aiRevealedHandInfo(ai, player);
  if (revealed) {
    const myUnits = ai.field.filter(c => c.type === 'ユニット');
    const hasMyGuard = myUnits.some(c => (c.keyword || '').includes('守護'));
    const isGuardCard = card.type === 'ユニット' && (card.keyword || '').includes('守護');
    const isHealCard = role === 'healSpell' || role === 'emergencyHeal' || role === 'manaShield';
    const cardEffects = getCardEffects(card);
    const isRemovalCard = cardEffects.some(e =>
      (e.trigger === 'play' || e.trigger === 'battlecry') &&
      ['destroy','destroyTransform','damageThenDestroy','steal','nullify','bounce','sleep'].includes(e.kind) &&
      e.target && e.target.side !== 'ally' &&
      (e.target.zone === 'unit' || e.target.zone === 'unitOrShrine')) ||
      cardEffects.some(e => e.kind === 'damage' && e.target && e.target.side === 'enemy' &&
        e.target.zone === 'unit' && e.target.select === 'choose' && (e.amount || 0) >= 4);

    // 次ターンに全体除去が来るなら、追加展開を抑える。既に盤面が多いほど強く温存し、
    // その全体除去で倒れるユニット、特に大型は後回しにする。障壁・死亡時効果持ちは割引を弱める。
    if (revealed.boardClear && card.type === 'ユニット') {
      const clearAmount = revealed.boardClear.amount;
      const diesToClear = clearAmount >= 999 || (card.hp || 0) <= clearAmount;
      const resilient = (card.keyword || '').includes('障壁') ||
        getCardEffects(card, 'deathrattle').length > 0;
      if (myUnits.length >= 3) val -= diesToClear ? 5 : 2.5;
      else if (myUnits.length >= 2) val -= diesToClear ? 3.5 : 1.5;
      else if (myUnits.length >= 1 && diesToClear && card.cost >= 5) val -= 2;
      if (resilient) val += 1.5;
      // 全体除去があっても、次ターンリーサルを止める守護は出す価値がある
      if (isGuardCard && revealed.lethalNext) val += 4;
    }
    // 全体除去がないと分かれば、通常より安心して盤面を広げられる
    if (!revealed.boardClear && card.type === 'ユニット') val += 1;
    if (!revealed.removalInHand && card.type === 'ユニット' && card.cost >= 5) val += 1;

    // 次ターンの手札込み打点で死ぬなら、守護・回復を最優先する
    if (revealed.lethalNext) {
      if (isGuardCard && !hasMyGuard) val += 6;
      if (isHealCard) val += 5;
      if (role === 'boardClear') val += 3;
    } else if (revealed.incomingNext >= ai.hp - 3) {
      if (isGuardCard && !hasMyGuard) val += 3;
      if (isHealCard) val += 2.5;
    }
    // 大型フィニッシャーが次に出るなら、守護を用意し、除去は弱い対象へ切らず温存寄りにする
    if (revealed.bigThreat) {
      if (isGuardCard && !hasMyGuard) val += 3;
      if (isRemovalCard) {
        const bestEnemy = player.field.filter(c => c.type === 'ユニット')
          .sort((a, b) => aiUnitValue(b, player) - aiUnitValue(a, player))[0];
        if (!bestEnemy || aiUnitValue(bestEnemy, player) < 6) val -= 4;
      }
    }
    // 相手手札に守護がなければ速攻の詰めが通りやすく、あれば除去・貫通の価値が上がる
    if (!revealed.guardInHand && (card.keyword || '').includes('速攻')) val += 1.5;
    if (revealed.guardInHand && (isRemovalCard || (card.keyword || '').includes('貫通'))) val += 1;
  }

  return val;
}

// Normal AI のカード選択：価値順にプレイ
function aiNormalPickCard(ai, player) {
  const fieldFull = ai.field.length >= 5;
  const skipSetA = G.aiSkipCards || new Set();
  const playerHasArakne = player.field.some(c => c.aiRole === 'trap' && !isEffectNullified(c));

  // Normal AI アラクネ対応：除去札を最優先で探す
  if (playerHasArakne) {
    const removalCards = ai.hand
      .map((c, i) => ({c, i}))
      .filter(({c, i}) => !skipSetA.has(i) && effectiveCost(c) <= ai.mana)
      .filter(({c}) => {
        // アラクネを直接除去できるカード（宣言 aiRemoval：c47/c78/c80）
        if (getCardEffects(c).some(e => e.aiRemoval)) return true;
        if (c.type === 'スペル' && (c.effect.includes('破壊') || c.effect.includes('全体'))) return true;
        return false;
      });
    if (removalCards.length > 0) {
      // 除去カードが見つかればそれを最優先
      const pick = removalCards[0];
      const target = getAINormalSpellTarget(pick.c, ai, player) || { type:'unit', card: player.field.find(c => c.aiRole === 'trap') };
      return { ...pick, val: 999, _arakneTarget: target };
    }
    // 除去札なし：HP3以上のユニットのみ出す（HP2以下はスキップ）
    const playable = ai.hand
      .map((c, i) => ({c, i, val: aiCardValue(c, ai, player)}))
      .filter(({c, i}) => !skipSetA.has(i) && effectiveCost(c) <= ai.mana && !(fieldFull && (c.type === 'ユニット' || c.type === '陣地')))
      .filter(({c}) => !(c.type === 'ユニット' && c.hp <= 2))
      .sort((a, b) => b.val - a.val);
    return playable[0] || null;
  }

  const skipSetN = G.aiSkipCards || new Set();
  const playable = ai.hand
    .map((c, i) => ({c, i, val: aiCardValue(c, ai, player)}))
    .filter(({c, i}) => !skipSetN.has(i) && effectiveCost(c) <= ai.mana && !(fieldFull && (c.type === 'ユニット' || c.type === '陣地')))
    .sort((a, b) => b.val - a.val);
  return playable[0] || null;
}

// Normal AI の攻撃判断：トレードvsフェイスをより賢く
function aiNormalAttack(attacker, ai, player) {
  const guardUnits = player.field.filter(c => c.type === 'ユニット' && c.keyword?.includes('守護'));
  if (guardUnits.length > 0) {
    // 守護は必ず倒す。倒せるものを優先
    const killable = guardUnits.filter(g => g.currentHp <= attacker.currentAtk);
    return { type:'unit', card: killable[0] || guardUnits[0] };
  }

  const enemies = player.field.filter(c => c.type === 'ユニット');

  // ファミリアで次ターンリーサルが見えているなら、顔面より打点源の処理を優先する
  const revealed = aiRevealedHandInfo(ai, player);
  if (revealed && revealed.lethalNext &&
      player.hp > reducedPlayerDamage(player, attacker.currentAtk + getAuraBonus(ai).atk)) {
    const killableThreat = enemies
      .filter(e => e.currentHp <= attacker.currentAtk && e.currentAtk > 0)
      .sort((a, b) => b.currentAtk - a.currentAtk)[0];
    if (killableThreat) return { type:'unit', card: killableThreat };
  }

  // 相手HPがatr以下→顔面
  if (player.hp <= reducedPlayerDamage(player, attacker.currentAtk + getAuraBonus(ai).atk)) return { type:'face' };

  // 回復バフユニット(c30)は育てるためになるべく生存優先→強い相手ユニットに踏まれる前に除去
  const threatToMe = enemies.filter(e =>
    e.currentAtk >= attacker.currentHp && e.currentAtk >= 3
  ).sort((a,b) => b.currentAtk - a.currentAtk);

  if (threatToMe.length > 0) {
    // こちらが先制持ちなら倒せる相手のみトレード
    const atkFirst = attacker.keyword?.includes('先制');
    const target = threatToMe[0];
    if (atkFirst && target.currentHp <= attacker.currentAtk) return { type:'unit', card: target };
    if (!atkFirst && target.currentHp <= attacker.currentAtk && attacker.currentHp > target.currentAtk) {
      return { type:'unit', card: target };
    }
  }

  // 一方的に倒せる相手がいればトレード
  const oneshot = enemies.filter(e =>
    e.currentHp <= attacker.currentAtk && e.currentAtk < attacker.currentHp
  ).sort((a,b) => b.currentAtk - a.currentAtk);
  if (oneshot.length > 0) return { type:'unit', card: oneshot[0] };

  return { type:'face' };
}

function aiActNormal(difficulty) {
  difficulty = difficulty || 'normal';
  const isHard = difficulty === 'hard';
  if (G.gameOver) { document.getElementById('ai-thinking').style.display = 'none'; return; }
  const ai = G.enemy;
  const player = G.player;

  // --- カードプレイ ---
  // Hard: 本体リーサルが確定しているなら、カードやシジルで盤面を変えず攻撃に直行する
  const hardLethal = isHard && aiHardHasFaceLethal(ai, player);
  const pick = hardLethal ? null : (isHard ? aiHardPickCard(ai, player) : aiNormalPickCard(ai, player));
  if (pick) {
    const { c, i } = pick;
    // アラクネ除去優先フラグがあればそのターゲットをそのまま使う
    let target = pick._arakneTarget || null;
    if (!target) {
      if (c.type === 'スペル') {
        target = isHard ? getAIHardSpellTarget(c, ai, player) : getAINormalSpellTarget(c, ai, player);
        if (target === null) {
          // 対象なし：このカードはパス（手札に残す）して再度プレイ選定へ
          G.aiSkipCards = G.aiSkipCards || new Set();
          G.aiSkipCards.add(i);
          if (!G.gameOver) setTimeout(() => aiActNormal(difficulty), 200);
          return;
        }
      } else if (hasDeclaredEffects(c, 'battlecry')) {
        target = getDeclaredBattlecryTarget(c, ai, player, difficulty);
      } else if (c.type === 'ユニット' && c.trigger === '登場時' && c.effect.includes('相手')) {
        target = { type:'face' };
      } else if (c.type === 'ユニット' && c.trigger === '登場時' && c.effect.includes('敵ユニット1体')) {
        const t = player.field.filter(c => c.type === 'ユニット').sort((a,b) => b.currentAtk - a.currentAtk)[0];
        target = t ? { type:'unit', card:t } : null;
      }
    }
    const handBefore = ai.hand.length;
    executePlayCard(ai, i, target);
    // 使用が成立せず手札に戻ったカードは今ターン再選択しない（無限ループ防止）
    if (ai.hand.length === handBefore) {
      G.aiSkipCards = G.aiSkipCards || new Set();
      G.aiSkipCards.add(i);
    }
    if (!G.gameOver) setTimeout(() => aiActNormal(difficulty), aiPlayDelay(c));
    return;
  }

  // --- シジル ---
  if (ai.sigilUseCount < sigilUseLimit(ai) && ai.mana >= Math.max(0, 2 - (ai.sigilDiscount || 0))) {
    let hp = ai.sigil;
    let target = null;
    const hasHealBuff = ai.field.some(c => c.aiRole === 'healSynergy');
    // 天魔の魔女でシジル追加済みなら状況で種類を選ぶ
    const allChoice = (ai.extraSigils || []).length > 0 ? aiChooseSigilUse(ai, player, difficulty) : null;
    // Hard: シジルの使いどころを盤面で判断する（skipなら攻撃フェーズへ）
    let hardSigil = (!allChoice && isHard) ? aiHardSigilTarget(ai, player) : null;
    // フォルトゥナ在場時は複製分も含めてシジル価値が高いので温存しない
    if (hardSigil && hardSigil.skip && fortunaCount(ai) > 0) hardSigil = null;
    if (allChoice) {
      hp = allChoice.hp;
      target = allChoice.target;
    } else if (hardSigil && hardSigil.skip) {
      // シジルを使わず攻撃へ（下の攻撃フェーズにフォールスルー）
    } else if (hardSigil) {
      target = hardSigil.target;
    } else switch(hp.id) {
      case 'burn': {
        // 相手HP10以下ならフェイス、さもなくば最も脅威なユニット
        const t = player.field.filter(c => c.type === 'ユニット').sort((a,b) => b.currentAtk - a.currentAtk)[0];
        target = (player.hp <= 10 || !t) ? { type:'face' } : { type:'unit', card:t };
        break;
      }
      case 'heal':
        // healSynergyユニットがいれば優先してそちらに
        if (hasHealBuff) {
          const hbu = ai.field.find(c => c.aiRole === 'healSynergy');
          target = { type:'unit', card: hbu, isAlly: true };
        } else {
          target = { type:'ally' };
        }
        break;
      case 'buff': {
        // healSynergyユニットか最ATKにバフ
        const hbu = ai.field.find(c => c.aiRole === 'healSynergy');
        const strongest = ai.field.filter(c => c.type === 'ユニット').sort((a,b) => b.currentAtk - a.currentAtk)[0];
        const tgt = hbu || strongest;
        if (tgt) target = { type:'unit', card: tgt, isAlly: true };
        break;
      }
      case 'debuff': {
        const t = player.field.filter(c => c.type === 'ユニット').sort((a,b) => b.currentAtk - a.currentAtk)[0];
        if (t) target = { type:'unit', card: t };
        break;
      }
    }
    if (!(hardSigil && hardSigil.skip)) {
    const sigilSnap = captureSigilSnapshot(ai, player, target);
    ai.mana -= Math.max(0, 2 - (ai.sigilDiscount || 0)); // c100割引（仕様決定）
    ai.sigilUseCount++;
    switch(hp.id) {
      case 'burn':
        if (target && target.type === 'unit') dealDamageToUnit(target.card, 1);
        else dealDamage(player, 1);
        addLog('AIシジル発動：焦熱', 'damage'); break;
      case 'mid': spawnToken(ai, {id:'tok_mid', name:'フェアリー', type:'ユニット', cost:1, atk:1, hp:1, keyword:'', trigger:'', effect:''}); addLog('AIシジル発動：召喚','important'); break;
      case 'draw': drawCard(ai); addLog('AIシジル発動：叡智','important'); break;
      case 'heal':
        addLog('AIシジル発動：治癒','heal');
        if (target && target.card) target.card.currentHp = Math.min(target.card.hp, target.card.currentHp + 2);
        else applyHeal(ai, 2, null);
        break;
      case 'buff': if (target?.card) { target.card.currentAtk++; } addLog('AIシジル発動：鼓舞','heal'); break;
      case 'debuff': if (target?.card) { applyDebuffToUnit(target.card, -1, 0); } addLog('AIシジル発動：衰弱','damage'); break;
    }
    cleanDeadUnits();
    onSigilUsed(ai); // フィル・ハイン
    checkHp(player);
    aiApplyFortunaEcho(ai, player, hp);
    renderSigilResult(sigilSnap); // シジル結果をその場で再描画＋数字／フラッシュ
    if (G.gameOver) { document.getElementById('ai-thinking').style.display = 'none'; return; }
    setTimeout(() => aiActNormal(difficulty), 600);
    return;
    }
  }

  // --- ユニット攻撃 ---
  const attackers = ai.field.filter(c =>
    c.type === 'ユニット' && !c.sleeping && !c.hasAttacked
  );
  if (attackers.length > 0) {
    // Hard: 全攻撃者×全対象を評価して最良の組み合わせを選ぶ（悪手しかなければ攻撃しない）
    const hardChoice = isHard ? aiHardChooseAttack(ai, player) : null;
    if (isHard && !hardChoice) {
      document.getElementById('ai-thinking').style.display = 'none';
      renderAll();
      setTimeout(() => { if (!G.gameOver) aiEndTurn(); }, 500);
      return;
    }
    const attacker = hardChoice ? hardChoice.attacker : attackers[0];
    const target = hardChoice ? hardChoice.target : aiNormalAttack(attacker, ai, player);
    animAttack(attacker, false).then(() => {
      // 攻撃1回ごとに結果確定＋再描画＋ダメージ数字（animation-1）
      return resolveAttackWithRender(ai, attacker, player, target);
    }).then(() => {
      if (G.gameOver) { document.getElementById('ai-thinking').style.display = 'none'; return; }
      setTimeout(() => aiActNormal(difficulty), 250);
    });
    return;
  }

  // --- ターン終了 ---
  document.getElementById('ai-thinking').style.display = 'none';
  renderAll();
  setTimeout(() => { if (!G.gameOver) aiEndTurn(); }, 500);
}

function getAINormalSpellTarget(card, ai, player) {
  const declared = getDeclaredAITarget(card, ai, player, 'normal');
  return declared !== undefined ? declared : {type: 'face'};
}

// ===== HARD AI（つよい） =====
// Normalの価値評価を土台に、盤面評価・リーサル判定・除去の温存・
// トレードの損得計算・シジルの使いどころを追加する。
// 性格はシジルで小さく色付けする（焦熱=攻め寄り、治癒/鼓舞=盤面寄り）。

// ユニット1体の盤面価値（トレード・除去対象の評価に使う）
function aiUnitValue(unit, ownerPl) {
  if (!unit || unit.type !== 'ユニット') return 0;
  const aura = ownerPl ? getAuraBonus(ownerPl) : {atk: 0, hp: 0};
  const atk = Math.max(0, unit.currentAtk + aura.atk);
  const hp = Math.max(0, unit.currentHp + aura.hp);
  let val = atk * 1.2 + hp;
  const kw = unit.keyword || '';
  if (kw.includes('守護')) val += 1.5;
  if (kw.includes('速攻')) val += 0.8;
  if (kw.includes('ドレイン')) val += 1.0;
  if (kw.includes('先制')) val += 0.8;
  if (kw.includes('必殺')) val += 2.0;
  if (kw.includes('障壁') && !unit.shieldBroken) val += 1.2;
  if (kw.includes('隠密')) val += 0.8;
  if (kw.includes('貫通')) val += 0.8;
  val += unitArmor(unit) * 1.2; // 装甲は被ダメージ軽減分だけ価値がある
  // 2以下無効（オルトロス）／ダメージ上限（ケルベロス）は壁として硬い
  if (!isEffectNullified(unit) &&
      getCardEffects(unit, 'aura').some(e => e.kind === 'damageImmuneBelow')) val += 1.8;
  if (!isEffectNullified(unit) &&
      getCardEffects(unit, 'aura').some(e => e.kind === 'damageCap')) val += 1.5;
  // 睡眠無効オーラ源は味方全員の即攻撃を支えるので除去優先度が高い
  if (!isEffectNullified(unit) &&
      getCardEffects(unit, 'aura').some(e => e.kind === 'sleepImmunity')) val += 2.5;
  // 育つユニット（ティターニア）は放置すると育つので除去優先度が高い
  if (!isEffectNullified(unit) &&
      getCardEffects(unit, 'allyEnter').some(e => e.kind === 'growOnCost')) val += 2.0;
  // 死亡時にカードを手札に加えるユニットは倒しても得をしにくい
  if (!isEffectNullified(unit) &&
      getCardEffects(unit, 'deathrattle').some(e => e.kind === 'addCardToHand')) val += 1.5;
  if (!isEffectNullified(unit) && unit.aiRole === 'healSynergy') val += 2.5;
  if (!isEffectNullified(unit) && unit.aiRole === 'spellSynergy') val += 2.0;
  if (!isEffectNullified(unit) && unit.aiRole === 'trap') val += 2.0;
  return val;
}

// 盤面全体の評価（AI視点、正なら有利）
function aiBoardScore(ai, player) {
  const mine = ai.field.filter(c => c.type === 'ユニット')
    .reduce((s, u) => s + aiUnitValue(u, ai), 0);
  const theirs = player.field.filter(c => c.type === 'ユニット')
    .reduce((s, u) => s + aiUnitValue(u, player), 0);
  return (mine - theirs) + (ai.hp - player.hp) * 0.6
    + (ai.hand.length - player.hand.length) * 0.4;
}

// 攻撃可能な自ユニットが本体へ通せる合計ダメージ（守護・隠密を考慮）
function aiHardFaceDamage(ai, player) {
  const hasGuard = player.field.some(c => c.type === 'ユニット' && c.keyword?.includes('守護'));
  const aura = getAuraBonus(ai);
  return ai.field
    .filter(c => c.type === 'ユニット' && !c.sleeping && !c.hasAttacked)
    .filter(c => !hasGuard || (c.keyword || '').includes('隠密'))
    // マナシールド軽減は攻撃ごとに効くので、1体ずつ引いてから合計する
    .reduce((s, u) => s + reducedPlayerDamage(player, Math.max(0, u.currentAtk + aura.atk)), 0);
}

// 本体リーサルが確定しているか（攻撃＋焦熱シジル込み）
function aiHardHasFaceLethal(ai, player) {
  let dmg = aiHardFaceDamage(ai, player);
  if (dmg <= 0) return false;
  const sigilCost = Math.max(0, 2 - (ai.sigilDiscount || 0));
  if (ai.sigil && (ai.sigil.id === 'burn' || (ai.extraSigils || []).includes('burn'))
      && ai.sigilUseCount < sigilUseLimit(ai) && ai.mana >= sigilCost) {
    dmg += reducedPlayerDamage(player, 1);
  }
  return dmg >= player.hp;
}

// 相手盤面からの圧力（次ターンに本体へ通る打点と危険度）
// 小型が複数並んでいるときに「顔を詰めるか盤面を取るか」を判断する材料にする。
function aiHardBoardPressure(ai, player) {
  const enemyUnits = player.field.filter(c => c.type === 'ユニット');
  const aura = getAuraBonus(player);
  // 睡眠中でも次ターンには起きるので、打点としては数える
  const incoming = enemyUnits
    .reduce((sum, u) => sum + Math.max(0, u.currentAtk + aura.atk), 0);
  // 自分に守護がいれば本体への打点は大きく減る（隠密は無視して通る）
  const myGuard = ai.field.some(c => c.type === 'ユニット' && (c.keyword || '').includes('守護'));
  const faceIncomingRaw = myGuard
    ? enemyUnits.filter(u => (u.keyword || '').includes('隠密'))
        .reduce((sum, u) => sum + Math.max(0, u.currentAtk + aura.atk), 0)
    : incoming;
  // 自分のマナシールド軽減は攻撃ごとに効く近似として、攻撃者数分だけ引く
  const faceAttackers = myGuard
    ? enemyUnits.filter(u => (u.keyword || '').includes('隠密')).length
    : enemyUnits.length;
  let faceIncoming = Math.max(0, faceIncomingRaw - playerDamageReduction(ai) * faceAttackers);
  // ファミリアで見えている手札の速攻・直接ダメージも次ターンの圧力に加える
  const revealed = aiRevealedHandInfo(ai, player);
  if (revealed) {
    faceIncoming += revealed.faceDamage + (myGuard ? 0 : revealed.hasteDamage);
  }
  const ratio = ai.hp > 0 ? faceIncoming / ai.hp : 1;
  return {enemyCount: enemyUnits.length, incoming, faceIncoming, ratio,
    revealedLethal: !!(revealed && revealed.lethalNext)};
}

// 攻撃1回の損得評価（1手先の結果を見る）
function aiHardAttackScore(attacker, ai, player, target) {
  const atkAura = getAuraBonus(ai);
  const atkVal = Math.max(0, attacker.currentAtk + atkAura.atk);
  const atkHp = attacker.currentHp + atkAura.hp;
  const aggressive = ai.sigil && ai.sigil.id === 'burn';
  const boardOriented = ai.sigil && (ai.sigil.id === 'heal' || ai.sigil.id === 'buff');

  if (target.type === 'face') {
    const faceDmg = reducedPlayerDamage(player, atkVal);
    if (faceDmg >= player.hp) return 1000; // リーサル
    // 本体圧力：相手HPが低いほど価値が上がる
    const pressure = player.hp <= 10 ? 1.6 : player.hp <= 15 ? 1.25 : 1.0;
    let score = faceDmg * pressure;
    if (aggressive) score *= 1.15;
    if (boardOriented) score *= 0.9;
    // 相手盤面の打点で次ターンに死ぬ圏内なら、リーサル／詰め切れる場面を除き
    // 顔面より盤面処理を優先する（小型が複数並んだ場面で詰め続けない）
    const bp = aiHardBoardPressure(ai, player);
    if (bp.ratio >= 1 && player.hp > 10) score *= 0.7;
    else if (bp.ratio >= 0.6 && player.hp > 12) score *= 0.85;
    // ドレインで回復できるなら追加価値（実ダメージ分のみ）
    if ((attacker.keyword || '').includes('ドレイン')) score += Math.min(faceDmg, player.hp, ai.maxHp - ai.hp) * 0.5;
    return score;
  }

  const defender = target.card;
  const defAura = getAuraBonus(player);
  const defVal = cappedUnitDamage(attacker, Math.max(0, defender.currentAtk + defAura.atk));
  const atkValCapped = cappedUnitDamage(defender, atkVal);
  const defHp = defender.currentHp + defAura.hp;
  const defValue = aiUnitValue(defender, player);
  const atkValue = aiUnitValue(attacker, ai);
  const shielded = (defender.keyword || '').includes('障壁') && !defender.shieldBroken;
  const atkFirst = (attacker.keyword || '').includes('先制');
  const defFirst = (defender.keyword || '').includes('先制');
  const atkLethal = (attacker.keyword || '').includes('必殺');
  const defLethal = (defender.keyword || '').includes('必殺');

  // 結果の予測（障壁・先制・必殺を反映）
  // 必殺はダメージを与えたときだけ発動するので、障壁で無効化されれば倒せない
  const atkShielded = (attacker.keyword || '').includes('障壁') && !attacker.shieldBroken;
  let defenderDies, attackerDies, damageDealt;
  if (shielded) {
    damageDealt = 0;
    defenderDies = false;
  } else {
    damageDealt = atkValCapped;
    defenderDies = atkValCapped > 0 && (atkLethal || atkValCapped >= defHp);
  }
  if (atkFirst && !defFirst && defenderDies) {
    attackerDies = false; // 先制で倒し切れば反撃なし
  } else if (atkShielded) {
    attackerDies = false; // 反撃ダメージも必殺も障壁で無効化される
  } else if (defLethal && defVal > 0) {
    attackerDies = true;
  } else {
    attackerDies = defVal >= atkHp;
  }

  let score = 0;
  if (defenderDies) {
    score += defValue * 1.1;
    // 倒した敵が今後与え続けたはずの打点も価値に入れる。
    // 小型でも複数並ぶと合計打点が本体を削るため、盤面の圧力が高いほど重く見る。
    const bp = aiHardBoardPressure(ai, player);
    let futureRate = 0.1;
    if (bp.ratio >= 1) futureRate = 1.2;
    else if (bp.ratio >= 0.6) futureRate = 0.7;
    else if (bp.ratio >= 0.4) futureRate = 0.4;
    if (bp.enemyCount >= 3) futureRate += 0.35;
    score += defVal * futureRate;
    // 一方的に取れる有利トレード（反撃で死なず、相手だけ倒れる）は少し加点
    if (!attackerDies && defVal < atkHp && damageDealt <= defHp) score += 0.3;
    // オーバーキル分は割り引く（大きな攻撃者は守護処理に使わず温存する）。
    // ただし盤面が危険なときは割り引きを弱め、小型処理をためらわない。
    const overkillRate = bp.ratio >= 0.6 ? 0.05 : 0.15;
    score -= Math.max(0, damageDealt - defHp) * overkillRate;
    // 守護を除去すると本体への道が開く
    if ((defender.keyword || '').includes('守護')) score += 2.0;
    // 貫通の超過ダメージ
    if (hasPenetrate(attacker, ai) && damageDealt > defHp) {
      score += (damageDealt - defHp) * 1.2;
    }
  } else if (shielded) {
    score += 0.8; // 障壁を剥がす価値
  } else {
    score += damageDealt * 0.45; // 倒し切れないダメージは割り引く
    if ((defender.keyword || '').includes('守護')) score -= 1.0; // 守護に当たって残すのは損
  }
  if (attackerDies) {
    score -= atkValue * 0.95;
  } else {
    // 生き残っても反撃ダメージ分は割り引く（先制で無傷なら0）
    const counter = ((atkFirst && !defFirst && defenderDies) || atkShielded) ? 0 : defVal;
    score -= Math.min(counter, atkHp) * 0.35;
  }
  if ((attacker.keyword || '').includes('ドレイン') && damageDealt > 0) {
    score += Math.min(damageDealt, defHp, ai.maxHp - ai.hp) * 0.5; // 実ダメージ分のみ
  }
  if (boardOriented) score *= 1.1;
  return score;
}

// 全攻撃者×全対象から最良の組み合わせを選ぶ。悪手しかなければ null（攻撃しない）
function aiHardChooseAttack(ai, player) {
  const attackers = ai.field.filter(c =>
    c.type === 'ユニット' && !c.sleeping && !c.hasAttacked && (c.currentAtk + getAuraBonus(ai).atk) > 0);
  if (attackers.length === 0) return null;
  const guards = player.field.filter(c => c.type === 'ユニット' && c.keyword?.includes('守護'));
  const enemies = player.field.filter(c => c.type === 'ユニット');

  let best = null;
  for (const attacker of attackers) {
    const hidden = (attacker.keyword || '').includes('隠密');
    const targets = (guards.length > 0 && !hidden)
      ? guards.map(card => ({type: 'unit', card}))
      : [...enemies.map(card => ({type: 'unit', card})), {type: 'face'}];
    for (const target of targets) {
      const score = aiHardAttackScore(attacker, ai, player, target);
      if (!best || score > best.score) best = {attacker, target, score};
    }
  }
  // 守護に一方的に損する攻撃しかないなら、ユニットを温存して攻撃しない
  if (best && best.score < -1.5) return null;
  return best;
}

// Hard のカード選択：Normalの価値評価に状況補正を足す
function aiHardPickCard(ai, player) {
  // アラクネ対応はNormalの判断が十分賢いので流用する
  const playerHasArakne = player.field.some(c => c.aiRole === 'trap' && !isEffectNullified(c));
  if (playerHasArakne) return aiNormalPickCard(ai, player);

  const fieldFull = ai.field.length >= 5;
  const skipSet = G.aiSkipCards || new Set();
  // 相手の盤面打点が自分のHPに迫っているか（守りの優先度）
  const incoming = player.field.filter(c => c.type === 'ユニット' && !c.sleeping)
    .reduce((s, u) => s + Math.max(0, u.currentAtk + getAuraBonus(player).atk), 0);
  const inDanger = incoming >= ai.hp - 2;
  const myUnitCount = ai.field.filter(c => c.type === 'ユニット').length;

  const playable = ai.hand
    .map((c, i) => ({c, i, val: aiCardValue(c, ai, player)}))
    .filter(({c, i}) => !skipSet.has(i) && effectiveCost(c) <= ai.mana
      && !(fieldFull && (c.type === 'ユニット' || c.type === '陣地')))
    .map(p => {
      const c = p.c;
      // マナを使い切るプレイを少し優先（テンポ）
      if (effectiveCost(c) === ai.mana) p.val += 0.8;
      // 危険なときは守護・回復・全体除去を優先
      if (inDanger) {
        if (c.keyword?.includes('守護')) p.val += 3;
        if (c.aiRole === 'boardClear' || c.aiRole === 'emergencyHeal' || c.aiRole === 'healSpell') p.val += 3;
      }
      // 盤面が十分育っているときはユニットを抱えて全体除去に備える
      if (c.type === 'ユニット' && myUnitCount >= 4) p.val -= 2;
      // 相手HPが低いときは速攻・本体ダメージで詰める
      if (player.hp <= 8 && c.keyword?.includes('速攻')) p.val += 2;
      return p;
    })
    .sort((a, b) => b.val - a.val);
  return playable[0] || null;
}

// Hard のスペル対象：Normalポリシーを土台に、除去の温存と対象の質を調整する
function getAIHardSpellTarget(card, ai, player) {
  const base = getDeclaredAITarget(card, ai, player, 'hard');
  if (base === undefined) return {type: 'face'};
  if (base === null) return null;

  const effect = getCardEffects(card, 'play')[0] || {};
  const enemyUnits = player.field.filter(c => c.type === 'ユニット');
  const cost = effectiveCost(card);

  // 単体ダメージ：倒せる中で最も価値の高い敵を狙う。倒せず弱い敵しかいない高コスト除去は温存
  if (effect.kind === 'damage' && effect.target && effect.target.select === 'choose'
      && effect.target.zone === 'unit') {
    const killable = enemyUnits
      .filter(u => !(u.keyword?.includes('障壁') && !u.shieldBroken))
      .filter(u => u.currentHp + getAuraBonus(player).hp <= cappedUnitDamage(u, effect.amount || 0))
      .sort((a, b) => aiUnitValue(b, player) - aiUnitValue(a, player))[0];
    if (killable) return {type: 'unit', card: killable};
    // 実ダメージ0の相手（オルトロス等）には撃たない。障壁剥離は除く
    const best = [...enemyUnits]
      .filter(u => cappedUnitDamage(u, effect.amount || 0) > 0 ||
        (u.keyword?.includes('障壁') && !u.shieldBroken))
      .sort((a, b) => aiUnitValue(b, player) - aiUnitValue(a, player))[0];
    if (!best) return null;
    // 倒し切れず、相手の価値も低いなら温存（守護を削る場合と安いスペルは使う）
    const bestIsGuard = (best.keyword || '').includes('守護');
    if (cost >= 4 && aiUnitValue(best, player) < 5 && !bestIsGuard) return null;
    return {type: 'unit', card: best};
  }

  // 確定除去系：価値の低い敵に高コスト除去を切らない
  if (['destroy', 'destroyTransform', 'damageThenDestroy', 'steal'].includes(effect.kind)
      && base.type === 'unit' && base.card && base.card.type === 'ユニット') {
    if (cost >= 5 && aiUnitValue(base.card, player) < 4.5
        && !(base.card.keyword || '').includes('守護')) return null;
    return base;
  }

  // 全体ダメージ：小さな敵1体だけに高コスト全体を切らない
  if (effect.kind === 'damage' && effect.target && effect.target.select === 'all') {
    const killedValue = enemyUnits
      .filter(u => u.currentHp + getAuraBonus(player).hp <= cappedUnitDamage(u, effect.amount || 0))
      .reduce((s, u) => s + aiUnitValue(u, player), 0);
    if (cost >= 5 && killedValue < 4 && enemyUnits.length <= 2) return null;
    return base;
  }

  // 回復：満タン近くでシナジーもなければ温存。対象は傷んだ価値の高い味方優先
  if (effect.kind === 'heal' && card.aiRole === 'healSpell') {
    const hasSynergy = ai.field.some(c => c.aiRole === 'healSynergy');
    const damagedAlly = ai.field.filter(c => c.type === 'ユニット' && c.currentHp < c.hp)
      .sort((a, b) => aiUnitValue(b, ai) - aiUnitValue(a, ai))[0];
    if (!hasSynergy && ai.hp >= ai.maxHp - 2 && !damagedAlly) return null;
    if (damagedAlly && !hasSynergy && ai.hp > 12) {
      return {type: 'unit', card: damagedAlly, isAlly: true};
    }
    return base;
  }

  // 単体バフ：このターン攻撃できるユニットに付けて打点を活かす
  if (effect.kind === 'buff' && effect.target && effect.target.select === 'choose') {
    const ready = ai.field.filter(c => c.type === 'ユニット' && !c.sleeping && !c.hasAttacked)
      .sort((a, b) => b.currentAtk - a.currentAtk)[0];
    if (ready) return {type: 'unit', card: ready, isAlly: true};
    return base;
  }

  // 変化（c102）：価値の低い敵や障壁持ち（剥がすだけ）に切らない
  if (effect.kind === 'transform' && base.type === 'unit' && base.card) {
    if (base.card.keyword?.includes('障壁') && !base.card.shieldBroken) return null;
    const hasDeathrattle = base.card.trigger && base.card.trigger.includes('死亡時');
    if (aiUnitValue(base.card, player) < 7 && !hasDeathrattle
        && !(base.card.keyword || '').includes('守護')) return null;
    return base;
  }

  // サーチ（c103/c104）：候補なしは使わない（タイミング判定はポリシー側）
  if (effect.kind === 'search') {
    return searchCandidates(ai, effect).length > 0 ? base : null;
  }

  // デバフ・睡眠：攻撃力の低い敵に切らない
  if ((effect.kind === 'debuff' || effect.kind === 'sleep')
      && base.type === 'unit' && base.card && base.card.currentAtk <= 1 && cost >= 3) {
    return null;
  }

  return base;
}

// Hard のシジル判断：{target} か {skip:true}
// 天魔の魔女の登場時、AIが追加するシジル種類を状況で選ぶ
function aiChooseSigilToAdd(ai, player, candidates) {
  const enemyUnits = player.field.filter(c => c.type === 'ユニット');
  const allyUnits = ai.field.filter(c => c.type === 'ユニット');
  const score = {
    burn: player.hp <= 12 ? 5 : 3.5,
    draw: ai.hand.length <= 3 ? 5 : 4,
    mid: allyUnits.length < enemyUnits.length ? 4.5 : 3,
    heal: ai.hp <= 12 ? 5 : 2,
    buff: allyUnits.length >= 2 ? 3.5 : 2,
    debuff: enemyUnits.some(u => u.currentAtk >= 3) ? 4 : 2.5,
  };
  return [...candidates].sort((a, b) => (score[b.id] || 0) - (score[a.id] || 0))[0] || null;
}

// 天魔の魔女でシジル追加済みのAIが、使用できる種類の中から状況に応じて選ぶ
function aiChooseSigilUse(ai, player, difficulty) {
  const enemyUnits = player.field.filter(c => c.type === 'ユニット');
  const allyUnits = ai.field.filter(c => c.type === 'ユニット');
  const options = [];
  const usable = new Set(availableSigils(ai).map(s => s.id));
  const add = (id, score, target) => {
    if (usable.has(id)) options.push({hp: SIGIL_LIST.find(s => s.id === id), score, target});
  };

  // 焦熱：リーサル最優先、次に1点で倒せる価値の高い敵、なければ本体圧力
  // マナシールドで0になる本体焦熱は打たない
  if (player.hp <= reducedPlayerDamage(player, 1)) add('burn', 100, {type:'face'});
  const killable = enemyUnits
    .filter(u => u.currentHp + getAuraBonus(player).hp <= 1
      && !(u.keyword?.includes('障壁') && !u.shieldBroken))
    .sort((a,b) => aiUnitValue(b, player) - aiUnitValue(a, player))[0];
  if (killable) add('burn', 6 + aiUnitValue(killable, player), {type:'unit', card: killable});
  if (reducedPlayerDamage(player, 1) > 0) add('burn', player.hp <= 10 ? 4 : 2.2, {type:'face'});

  // 叡智：手札が薄いほど優先（常に使える保険）
  if (ai.deck.length > 0) add('draw', ai.hand.length <= 2 ? 5 : ai.hand.length <= 4 ? 3.5 : 2, null);

  // 召喚：盤面が不利・空いているとき。育つユニット（ティターニア）が
  // いればフェアリーで育つ分だけ優先する
  if (ai.field.length < 5) {
    const growers = allyUnits.filter(c => !isEffectNullified(c) &&
      getCardEffects(c, 'allyEnter').some(e => e.kind === 'growOnCost')).length;
    add('mid', (allyUnits.length < enemyUnits.length ? 4.5 : 3) + growers * 2, null);
  }

  // 治癒：本体が削れている／価値の高い味方が傷んでいるとき
  const damaged = allyUnits.filter(c => c.currentHp < c.hp)
    .sort((a,b) => aiUnitValue(b, ai) - aiUnitValue(a, ai))[0];
  if (ai.maxHp - ai.hp >= 6) add('heal', 5, {type:'ally'});
  else if (damaged && aiUnitValue(damaged, ai) >= 4) add('heal', 3.5, {type:'unit', card: damaged, isAlly:true});
  else if (ai.hp < ai.maxHp) add('heal', 1.5, {type:'ally'});

  // 鼓舞：攻撃できる味方がいるとき
  const ready = allyUnits.filter(c => !c.sleeping && !c.hasAttacked)
    .sort((a,b) => b.currentAtk - a.currentAtk)[0];
  if (ready) add('buff', 3.5, {type:'unit', card: ready, isAlly:true});
  else if (allyUnits.length > 0) add('buff', 1.8, {type:'unit', card: allyUnits[0], isAlly:true});

  // 衰弱：攻撃力の高い敵がいるとき（障壁持ちは無効化されるので避ける）
  const strong = enemyUnits
    .filter(u => !(u.keyword?.includes('障壁') && !u.shieldBroken))
    .sort((a,b) => b.currentAtk - a.currentAtk)[0];
  if (strong && strong.currentAtk >= 3) add('debuff', 4, {type:'unit', card: strong});
  else if (strong && strong.currentAtk >= 2) add('debuff', 2.8, {type:'unit', card: strong});

  if (options.length === 0) return null;
  options.sort((a,b) => b.score - a.score);
  // やさしいは最善手に寄せつつ少しばらつかせる
  if (difficulty === 'easy' && options.length > 1 && Math.random() < 0.3) {
    return options[Math.floor(Math.random() * Math.min(3, options.length))];
  }
  return options[0];
}

function aiHardSigilTarget(ai, player) {
  const id = ai.sigil && ai.sigil.id;
  const enemyUnits = player.field.filter(c => c.type === 'ユニット');
  const allyUnits = ai.field.filter(c => c.type === 'ユニット');
  switch (id) {
    case 'burn': {
      // リーサルに届くなら本体
      if (aiHardFaceDamage(ai, player) + reducedPlayerDamage(player, 1) >= player.hp) return {target: {type: 'face'}};
      // 1点で倒せる価値の高い敵（守護優先）を処理する
      const killable = enemyUnits
        .filter(u => u.currentHp + getAuraBonus(player).hp <= 1
          && !(u.keyword?.includes('障壁') && !u.shieldBroken))
        .sort((a, b) => aiUnitValue(b, player) - aiUnitValue(a, player))[0];
      if (killable && aiUnitValue(killable, player) >= 2.5) {
        return {target: {type: 'unit', card: killable}};
      }
      // 本体焦熱がマナシールドで0になるなら、ユニットへ回すか温存する
      if (reducedPlayerDamage(player, 1) <= 0) {
        const t = enemyUnits.filter(u => !(u.keyword?.includes('障壁') && !u.shieldBroken))
          .sort((a, b) => aiUnitValue(b, player) - aiUnitValue(a, player))[0];
        return t ? {target: {type: 'unit', card: t}} : {skip: true};
      }
      return {target: {type: 'face'}};
    }
    case 'mid':
      // 盤面が満員なら無駄撃ちしない
      return ai.field.length >= 5 ? {skip: true} : {target: null};
    case 'draw':
      return {target: null};
    case 'heal': {
      const synergy = ai.field.find(c => c.aiRole === 'healSynergy');
      if (synergy) return {target: {type: 'unit', card: synergy, isAlly: true}};
      const damaged = allyUnits.filter(c => c.currentHp < c.hp)
        .sort((a, b) => aiUnitValue(b, ai) - aiUnitValue(a, ai))[0];
      if (damaged && ai.hp > 10) return {target: {type: 'unit', card: damaged, isAlly: true}};
      if (ai.hp >= ai.maxHp) return {skip: true};
      return {target: {type: 'ally'}};
    }
    case 'buff': {
      if (allyUnits.length === 0) return {skip: true};
      // 攻撃前のバフで倒せる相手が増える／リーサルに届くユニットを優先
      const ready = allyUnits.filter(c => !c.sleeping && !c.hasAttacked);
      const pool = ready.length > 0 ? ready : allyUnits;
      const best = [...pool].sort((a, b) => aiUnitValue(b, ai) - aiUnitValue(a, ai))[0];
      return {target: {type: 'unit', card: best, isAlly: true}};
    }
    case 'debuff': {
      const best = [...enemyUnits].sort((a, b) => b.currentAtk - a.currentAtk)[0];
      if (!best || best.currentAtk <= 0) return {skip: true};
      return {target: {type: 'unit', card: best}};
    }
    default:
      return {target: null};
  }
}

// サーチ候補の選択（c103アリアドネの糸 / c104パンドラの箱）
// やさしい：ランダム、ふつう：最もコストが高いもの、つよい：状況評価
function aiChooseSearchCard(ai, player, candidates, effect) {
  if (!candidates || candidates.length === 0) return null;
  const difficulty = G.aiDifficulty || 'normal';
  if (difficulty === 'easy') {
    return candidates[Math.floor(Math.random() * candidates.length)];
  }
  if (difficulty === 'normal') {
    return [...candidates].sort((a, b) =>
      b.cost - a.cost || ((b.atk || 0) + (b.hp || 0)) - ((a.atk || 0) + (a.hp || 0)))[0];
  }
  // つよい：盤面・HP状況で選ぶ
  const incoming = player.field.filter(c => c.type === 'ユニット')
    .reduce((sum, u) => sum + Math.max(0, u.currentAtk + getAuraBonus(player).atk), 0);
  const score = (c) => {
    let v = aiCardValue(c, ai, player) + c.cost * 0.5;
    if ((c.keyword || '').includes('守護') && (ai.hp <= 12 || incoming >= ai.hp - 3)) v += 3;
    if ((c.keyword || '').includes('速攻') && player.hp <= 12) v += 3;
    if (c.trigger && c.trigger.includes('登場時')) v += 1.5;
    if (c.type === 'スペル' && c.effect && c.effect.includes('ダメージ')) v += 1;
    // 次ターンに出せる範囲を優先し、出せない大型は割り引く
    if (c.cost <= ai.maxMana + 1) v += 1;
    else v -= (c.cost - (ai.maxMana + 1)) * 0.7;
    return v;
  };
  return [...candidates].sort((a, b) => score(b) - score(a))[0];
}

// 黄泉返りで蘇生するユニットの評価（登場時効果は発動しないので数えない。
// 速攻で殴れる打点・相手ターンの壁・死亡時効果・オーラを評価する）
function aiReviveScore(card, ai, player) {
  let v = Math.max(0, card.atk) * 1.2 + Math.max(0, card.hp) + card.cost * 0.3;
  const kw = card.keyword || '';
  if (kw.includes('守護')) v += 1.5;
  if (kw.includes('障壁')) v += 1.2;
  if (kw.includes('貫通')) v += 0.8;
  if (kw.includes('必殺')) v += 2.0;
  if (kw.includes('ドレイン')) v += 1.0;
  if (kw.includes('先制')) v += 0.8;
  if (card.trigger && card.trigger.includes('死亡時')) v += 3.0;
  if (getCardEffects(card, 'aura').some(e => e.kind === 'sleepImmunity')) v += 2.5;
  if (getCardEffects(card, 'aura').some(e => e.kind === 'damageCap')) v += 1.5;
  if (getCardEffects(card, 'aura').some(e => e.kind === 'damageImmuneBelow')) v += 1.8;
  // 元からの装甲（デュラハン等）は蘇生しても場持ちがよい
  v += getCardEffects(card, 'aura')
    .filter(e => e.kind === 'armor')
    .reduce((s, e) => s + (e.amount || 0), 0) * 1.2;
  // 相手HPに届く打点ならフィニッシャーとして加点
  if (player && card.atk >= player.hp) v += 4;
  return v;
}
// アズラエル用：蘇生対象を最大count体まで選ぶ（速攻付与なし前提の評価）。
// 同名複数も候補の実在分だけ選べる。
function aiChooseReviveCards(ai, player, candidates, count) {
  if (!candidates || candidates.length === 0 || !(count > 0)) return [];
  const difficulty = G.aiDifficulty || 'normal';
  const sorted = difficulty === 'easy'
    ? [...candidates].sort((a, b) => b.atk - a.atk || b.hp - a.hp)
    : [...candidates].sort((a, b) =>
        aiReviveScore(b, ai, player) - aiReviveScore(a, ai, player));
  return sorted.slice(0, count);
}
function aiChooseReviveCard(ai, player, candidates) {
  if (!candidates || candidates.length === 0) return null;
  const difficulty = G.aiDifficulty || 'normal';
  if (difficulty === 'easy') {
    return [...candidates].sort((a, b) => b.atk - a.atk || b.hp - a.hp)[0];
  }
  return [...candidates].sort((a, b) =>
    aiReviveScore(b, ai, player) - aiReviveScore(a, ai, player))[0];
}
