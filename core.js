// ===== core.js =====
// ゲーム状態管理・デッキビルド・ゲーム進行・カードプレイ・戦闘・シジル

// ===== STATE =====
let selectedSigil = null;
let playerDeck = [];
let deckSearchQuery = ''; // デッキ構築のワード検索（画面を離れても保持）
// デッキ構築の詳細検索（Ver. 2026.12.18m）。グループ内はOR、グループ間はAND。
// キーワードだけは「すべて含む（AND）」にも切り替えられる。
let deckFilter = {
  costs: new Set(),      // 選択したコストのいずれか
  keywords: new Set(),   // 選択したキーワード・用語
  keywordMode: 'or',     // 'or'=いずれか / 'and'=すべて
  types: new Set(),      // ユニット/スペル/陣地のいずれか
  effect: 'all',         // 'all' / 'with'=効果・キーワードあり / 'vanilla'=どちらもなし
};
let deckFilterPanelOpen = false;

let G = {}; // game state

// ===== DECK BUILD =====
function initDeckBuild() {
  // オンラインモードではデッキをリセットしない
  if (!Online.roomId) playerDeck = [];
  renderFilterBar();
  renderCardPool();
  renderDeckList();
  updateDeckCount();
  renderSigilTabs();

  refreshSavedDeckSelect(); // 初回はスタートデッキが保存済みデッキへ用意される
  document.getElementById('btn-auto-deck').onclick = autoDeck;

  // オンラインとAI戦でゲーム開始ボタンの動作を分岐
  const startBtn = document.getElementById('btn-start-game');
  if (Online.roomId) {
    startBtn.textContent = 'このデッキで対戦開始';
    startBtn.onclick = () => {
      if (playerDeck.length !== 30) { alert('30枚のデッキが必要です'); return; }
      startBtn.disabled = true;
      startBtn.textContent = '相手の準備を待っています...';
      // 未選択ならランダムに決める（selectedSigilは未選択のまま残し、次回もランダム）
      const heroId = selectedSigil ? selectedSigil.id
        : SIGIL_LIST[Math.floor(Math.random() * SIGIL_LIST.length)].id;
      onlineReadyToStart(heroId);
    };
  } else {
    startBtn.textContent = 'ゲーム開始';
    startBtn.onclick = startGame;
  }
}

function renderSigilTabs() {
  const container = document.getElementById('sigil-tabs');
  if (!container) return;
  container.style.cssText = 'display:flex;gap:0.4rem;flex-wrap:wrap;';
  container.innerHTML = '';
  SIGIL_LIST.forEach(h => {
    const tab = document.createElement('button');
    tab.className = 'sigil-tab' + (selectedSigil && selectedSigil.id === h.id ? ' selected' : '');
    tab.textContent = `${h.icon} ${h.name}`;
    tab.title = h.desc;
    tab.onclick = () => {
      // 選択中のボタンをもう一度押すと未選択（開始時にランダム）に戻る
      selectedSigil = (selectedSigil && selectedSigil.id === h.id) ? null : h;
      renderSigilTabs();
    };
    container.appendChild(tab);
  });
  renderSigilDesc();
}

// 選択したシジルの説明をボタン群の右側に表示する
function renderSigilDesc() {
  const el = document.getElementById('sigil-desc');
  if (!el) return;
  el.textContent = selectedSigil
    ? `${selectedSigil.icon} ${selectedSigil.name}：${selectedSigil.desc}（コスト${selectedSigil.cost}）`
    : '未選択（開始時にランダム）';
}

// ===== DECK SEARCH =====
// カタカナ→ひらがな・小文字化して、かなのゆれを吸収する
function normalizeSearchText(s) {
  return String(s || '')
    .replace(/[ァ-ヶ]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0x60))
    .toLowerCase();
}

// カード名・効果テキスト・キーワード・タイプの部分一致。
// 空白区切りで複数語を指定した場合はAND検索。
function cardMatchesSearch(card, query) {
  const terms = normalizeSearchText(query).split(/\s+/).filter(Boolean);
  if (terms.length === 0) return true;
  const haystack = normalizeSearchText(
    [card.name, card.effect, card.keyword, card.type].filter(Boolean).join(' '));
  return terms.every(t => haystack.includes(t));
}

function initDeckSearch() {
  const input = document.getElementById('deck-search-input');
  const clearBtn = document.getElementById('deck-search-clear');
  if (!input || input.dataset.bound) return;
  input.dataset.bound = '1';
  input.value = deckSearchQuery;
  const syncClear = () => {
    if (clearBtn) clearBtn.style.display = input.value ? 'flex' : 'none';
  };
  input.addEventListener('input', () => {
    deckSearchQuery = input.value;
    syncClear();
    renderCardPool(); // プールだけ再描画し、入力欄とフォーカスは保持する
  });
  if (clearBtn) {
    clearBtn.onclick = () => {
      input.value = '';
      deckSearchQuery = '';
      syncClear();
      renderCardPool();
      input.focus();
    };
  }
  syncClear();
}

// 詳細検索で選べるキーワード・用語。用語集（ui.js KEYWORD_GLOSSARY /
// GLOSSARY_EFFECT_TERMS）と同じ顔ぶれで、keywordフィールド分に加えて
// 効果文中の装甲・睡眠・無効化なども拾う。
const DECK_FILTER_KEYWORDS = ['守護', '速攻', '障壁', '必殺', 'ドレイン', '貫通',
  '先制', '隠密', '至高', '装甲', '睡眠', '無効化', 'シジル', '墓地', '陣地',
  'トークン', 'バフ', 'デバフ'];

// カードが持つキーワード・用語の一覧（詳細検索の判定用）。
// 用語集抽出（glossaryTermsForCard）に沿い、keywordフィールド＋効果文中の用語。
// 「陣地」だけはタイプが陣地のカード自体も含める（探す人の意図に合わせる）。
function cardFilterTerms(card) {
  const terms = [];
  const add = (t) => { if (t && !terms.includes(t)) terms.push(t); };
  (card.keyword || '').split('・').forEach(add);
  const effect = card.effect || '';
  DECK_FILTER_KEYWORDS.filter(t => effect.includes(t)).forEach(add);
  if (card.type === '陣地') add('陣地');
  // 効果文に「トークン」と書かれていなくても、デッキ外からユニットを
  // 生むカード（c53鷲獅子の黄金洞のグリフォン等）はトークン扱いで探せる
  if ((card.effects || []).some(e => e.kind === 'summon')) add('トークン');
  return terms;
}

// 詳細検索の条件に合うか。グループ内OR（キーワードはAND切替可）、グループ間AND。
function cardMatchesDeckFilter(card, filter) {
  const f = filter || deckFilter;
  if (f.costs.size > 0 && !f.costs.has(card.cost)) return false;
  if (f.types.size > 0 && !f.types.has(card.type)) return false;
  if (f.keywords.size > 0) {
    const terms = cardFilterTerms(card);
    const hit = f.keywordMode === 'and'
      ? [...f.keywords].every(k => terms.includes(k))
      : [...f.keywords].some(k => terms.includes(k));
    if (!hit) return false;
  }
  const hasEffect = !!(card.effect || card.keyword);
  if (f.effect === 'with' && !hasEffect) return false;
  if (f.effect === 'vanilla' && hasEffect) return false;
  return true;
}

// 有効な詳細検索条件の数（トグルボタンのバッジ表示用）
function deckFilterActiveCount() {
  return deckFilter.costs.size + deckFilter.keywords.size + deckFilter.types.size
    + (deckFilter.effect !== 'all' ? 1 : 0);
}

// 詳細検索の条件とワード検索をすべて消して全表示に戻す
function clearDeckFilter() {
  deckFilter.costs.clear();
  deckFilter.keywords.clear();
  deckFilter.types.clear();
  deckFilter.keywordMode = 'or';
  deckFilter.effect = 'all';
  deckSearchQuery = '';
  const input = document.getElementById('deck-search-input');
  if (input) {
    input.value = '';
    const clearBtn = document.getElementById('deck-search-clear');
    if (clearBtn) clearBtn.style.display = 'none';
  }
  renderFilterBar();
  renderCardPool();
}

function renderFilterBar() {
  // 検索入力欄は静的HTMLのまま（作り直すとフォーカスが外れるため）。
  // ここでは詳細検索トグル・件数・パネル内のチップだけを描画する。
  initDeckSearch();
  const toggle = document.getElementById('btn-deck-filter-toggle');
  if (toggle) {
    const n = deckFilterActiveCount();
    toggle.textContent = '詳細検索' + (n > 0 ? `（${n}）` : '')
      + (deckFilterPanelOpen ? ' ▲' : ' ▼');
    toggle.classList.toggle('active', n > 0);
    toggle.onclick = () => {
      deckFilterPanelOpen = !deckFilterPanelOpen;
      renderFilterBar();
    };
  }
  const panel = document.getElementById('deck-filter-panel');
  if (!panel) return;
  panel.style.display = deckFilterPanelOpen ? 'block' : 'none';
  if (!deckFilterPanelOpen) return;

  const chip = (label, active, onclick) => {
    const btn = document.createElement('button');
    btn.className = 'filter-btn' + (active ? ' active' : '');
    btn.textContent = label;
    btn.onclick = onclick;
    return btn;
  };
  const toggleIn = (set, value) => () => {
    if (set.has(value)) set.delete(value); else set.add(value);
    renderFilterBar();
    renderCardPool();
  };
  const fill = (id, buttons) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.innerHTML = '';
    buttons.forEach(b => el.appendChild(b));
  };

  // コスト（1〜10、複数選択でOR＝範囲指定の代わり）
  fill('filter-costs', Array.from({ length: 10 }, (_, i) => i + 1)
    .map(c => chip(String(c), deckFilter.costs.has(c), toggleIn(deckFilter.costs, c))));
  // タイプ（複数選択でOR）
  fill('filter-types', ['ユニット', 'スペル', '陣地']
    .map(t => chip(t, deckFilter.types.has(t), toggleIn(deckFilter.types, t))));
  // キーワード（複数選択。いずれか=OR / すべて=AND を切替）
  fill('filter-keywords', DECK_FILTER_KEYWORDS
    .map(k => chip(k, deckFilter.keywords.has(k), toggleIn(deckFilter.keywords, k))));
  fill('filter-keyword-mode', [
    chip('いずれか（OR）', deckFilter.keywordMode === 'or', () => {
      deckFilter.keywordMode = 'or'; renderFilterBar(); renderCardPool();
    }),
    chip('すべて（AND）', deckFilter.keywordMode === 'and', () => {
      deckFilter.keywordMode = 'and'; renderFilterBar(); renderCardPool();
    }),
  ]);
  // 効果の有無
  fill('filter-effect', [
    ['all', 'すべて'], ['with', '効果・キーワードあり'], ['vanilla', 'バニラ'],
  ].map(([v, label]) => chip(label, deckFilter.effect === v, () => {
    deckFilter.effect = v; renderFilterBar(); renderCardPool();
  })));

  const clearBtn = document.getElementById('btn-deck-filter-clear');
  if (clearBtn) clearBtn.onclick = clearDeckFilter;
}

// ===== DECK LIMIT HELPERS =====
const LEGEND_KEYWORD = '至高';
const LEGEND_MAX = 3;

function isLegend(card) {
  return card.keyword && card.keyword.includes(LEGEND_KEYWORD);
}

function legendCountInDeck() {
  return playerDeck.filter(c => isLegend(c)).length;
}

function canAddCard(card) {
  const countSame = playerDeck.filter(c => c.id === card.id).length;
  if (playerDeck.length >= 30) return false;
  if (isLegend(card)) {
    if (countSame >= 1) return false;
    if (legendCountInDeck() >= LEGEND_MAX) return false;
  } else {
    if (countSame >= 2) return false;
  }
  return true;
}

function renderCardPool() {
  const pool = document.getElementById('card-pool');
  pool.innerHTML = '';
  const cards = ALL_CARDS
    .filter(c => cardMatchesSearch(c, deckSearchQuery))
    .filter(c => cardMatchesDeckFilter(c))
    .slice().sort((a, b) => a.cost - b.cost);
  const countEl = document.getElementById('deck-filter-count');
  if (countEl) countEl.textContent = cards.length + '件';
  if (cards.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'pool-empty';
    empty.textContent = '該当するカードがありません';
    pool.appendChild(empty);
    return;
  }
  const legendTotal = legendCountInDeck();
  cards.forEach(card => {
    const count = playerDeck.filter(c => c.id === card.id).length;
    const legend = isLegend(card);
    const addable = canAddCard(card);
    const el = document.createElement('div');
    el.className = 'pool-card'
      + (count > 0 ? ' in-deck' : '')
      + (!addable ? ' maxed' : '')
      + (legend ? ' legend-card' : '');

    const badge = document.createElement('div');
    badge.className = 'pc-badge';
    badge.style.display = count > 0 ? 'flex' : 'none';
    badge.textContent = count;

    el.innerHTML = `
      <div class="pc-cost">${card.cost}</div>
      <div class="pc-name">${card.name}</div>
      <div class="pc-type">${card.type}</div>
      ${card.keyword ? `<div class="pc-keyword">${card.keyword}</div>` : ''}
      ${card.type === 'ユニット' ? `<div class="pc-stats">${card.atk}/${card.hp}</div>` : ''}
    `;
    el.insertBefore(badge, el.firstChild);

    // ＋ボタン（即デッキ追加）
    const addBtn = document.createElement('button');
    addBtn.className = 'pc-add-btn';
    addBtn.textContent = '＋';
    addBtn.disabled = !addable;
    addBtn.onclick = (e) => {
      e.stopPropagation();
      if (!canAddCard(card)) return;
      playerDeck.push({...card, uid: Math.random()});
      renderCardPool();
      renderDeckList();
      updateDeckCount();
    };
    el.appendChild(addBtn);

    // カード本体タップ → 詳細モーダル
    el.onclick = () => showDeckCardDetail(card);

    addTooltip(el, card);
    pool.appendChild(el);
  });
}

function renderDeckList() {
  const list = document.getElementById('deck-list');
  list.innerHTML = '';
  const grouped = {};
  playerDeck.forEach(c => {
    if (!grouped[c.id]) grouped[c.id] = {card: c, count: 0};
    grouped[c.id].count++;
  });

  Object.values(grouped).sort((a,b) => a.card.cost - b.card.cost).forEach(({card, count}) => {
    const el = document.createElement('div');
    el.className = 'deck-entry';
    el.style.cursor = 'pointer';
    el.innerHTML = `<div class="de-cost">${card.cost}</div><div class="de-name">${card.name}</div><div class="de-count">×${count}</div>`;

    // −ボタン（即1枚削除）
    const removeBtn = document.createElement('button');
    removeBtn.className = 'de-remove-btn';
    removeBtn.textContent = '－';
    removeBtn.onclick = (e) => {
      e.stopPropagation();
      const idx = playerDeck.findLastIndex(c => c.id === card.id);
      if (idx >= 0) playerDeck.splice(idx, 1);
      renderCardPool();
      renderDeckList();
      updateDeckCount();
    };
    el.appendChild(removeBtn);

    // カード行タップ → 詳細モーダル（削除ボタンも表示）
    el.onclick = () => showDeckCardDetailFromList(card);

    list.appendChild(el);
  });
}

function updateDeckCount() {
  const n = playerDeck.length;
  const leg = legendCountInDeck();
  document.getElementById('dc-count').textContent = n;
  const legEl = document.getElementById('dc-legend');
  if (legEl) legEl.textContent = leg;
  document.getElementById('btn-start-game').disabled = n !== 30;
}

// Fisher-Yatesシャッフル（sort(() => Math.random() - 0.5) は分布が偏るため使わない）
// 配列をその場でシャッフルして返す
function shuffleArray(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function autoDeck() {
  playerDeck = [];
  const shuffled = shuffleArray([...ALL_CARDS]);
  for (const card of shuffled) {
    if (playerDeck.length >= 30) break;
    if (canAddCard(card)) {
      playerDeck.push({...card, uid: Math.random()});
      // 通常カードは2枚まで試みる
      if (!isLegend(card) && canAddCard(card)) {
        playerDeck.push({...card, uid: Math.random()});
      }
    }
  }
  while (playerDeck.length > 30) playerDeck.pop();
  renderCardPool();
  renderDeckList();
  updateDeckCount();
}

// ===== GAME =====
function makeDeck(cards) {
  return shuffleArray([...cards].map(c => ({...c, uid: Math.random()})));
}

// AI用プリセットデッキ（12j）。難易度×シジルごとに構築済みデッキを用意し、
// 対戦ごとにその中からランダムに選ぶ。表記は「カードID*枚数」の空白区切りで、
// 30枚・同名2枚まで・至高は各1枚まで合計3枚まで、という既存ルールに従う。
// やさしいはシジル共通の緩い構築3種（重い・回復寄り・スペル寄り）、
// ふつうはシジルごとに標準構築1種、つよいはシジルの個性に合わせた構築2種。
// Ver. 2026.12.17i: ふつう・つよいにc100〜c124を投入（やさしいは据え置き）。
const AI_PRESET_DECKS = {
  easy: {
    any: [
      // 重い構築：序盤に動けず手札が詰まりやすい
      'c13*2 c25*2 c33*2 c34*2 c43*2 c26*2 c45*2 c55*2 c20*2 c40*2 c22*2 c54 c56 c58 c59 c51 c52 c31 c39',
      // 回復寄り：圧力が低く、回復が余りやすい
      'c13*2 c22*2 c32*2 c39*2 c41*2 c30*2 c37*2 c8*2 c15*2 c27*2 c36*2 c20*2 c42 c54 c88 c45 c19 c23',
      // スペル寄り：盤面を作るユニットが少ない
      'c13*2 c25*2 c33*2 c15*2 c6*2 c11*2 c19*2 c20*2 c21*2 c22*2 c32*2 c39*2 c31*2 c62*2 c69*2',
    ],
  },
  normal: {
    burn:   ['c63*2 c6*2 c13*2 c14*2 c25*2 c26*2 c10*2 c31*2 c20*2 c11*2 c33*2 c35*2 c38*2 c58 c118 c117 c105'],
    mid:    ['c1*2 c6*2 c7*2 c9*2 c13*2 c25*2 c19*2 c69*2 c23*2 c45*2 c20 c11*2 c51 c46 c54 c110 c101 c103 c121'],
    draw:   ['c6*2 c13*2 c25*2 c27*2 c29*2 c95*2 c33*2 c10*2 c31*2 c20*2 c62*2 c72*2 c47 c23 c113 c114 c104 c122'],
    heal:   ['c8*2 c15*2 c27*2 c30*2 c37*2 c22*2 c32*2 c41*2 c13*2 c25*2 c20*2 c11*2 c54 c45 c110 c115 c116 c123'],
    buff:   ['c1*2 c6*2 c13*2 c25*2 c33*2 c19*2 c69*2 c23*2 c12*2 c45*2 c20*2 c21*2 c54 c46 c61 c117 c119 c118'],
    debuff: ['c8*2 c15*2 c27*2 c36*2 c5*2 c21*2 c89*2 c97*2 c31*2 c11*2 c20*2 c82*2 c47 c73 c105 c109 c102 c120'],
  },
  hard: {
    burn: [
      // 速攻：低コスト速攻と本体ダメージで詰める
      'c63*2 c9*2 c6*2 c65*2 c14*2 c13*2 c10*2 c68*2 c26*2 c35*2 c38*2 c31*2 c20*2 c58 c75 c111 c118',
      // ミッドレンジ：盤面を取りながら焦熱で削る
      'c63*2 c6*2 c65*2 c13*2 c14*2 c25*2 c26*2 c28*2 c31*2 c39*2 c33*2 c43*2 c20*2 c75 c106 c116 c124',
    ],
    mid: [
      // 横展開：トークンと全体バフ
      'c63*2 c6*2 c7*2 c9*2 c13*2 c67*2 c19*2 c69 c23*2 c12*2 c45*2 c20*2 c51 c46 c54 c75 c111 c118 c121',
      // 守護盤面：守護で受けて全体バフで押し返す
      'c13*2 c6*2 c8*2 c15*2 c25*2 c27*2 c36*2 c45*2 c19*2 c69*2 c20*2 c39*2 c51 c46 c54 c75 c116 c115',
    ],
    draw: [
      // スペルシナジー：ドローとスペルで回す
      'c13*2 c25*2 c26*2 c29*2 c95*2 c33*2 c10*2 c31*2 c20*2 c62*2 c92*2 c39*2 c52 c47 c87 c75 c100 c114',
      // コントロール：守護・睡眠・無効化で受けて全体除去
      'c13*2 c8*2 c15*2 c27*2 c36*2 c50*2 c82*2 c28*2 c97*2 c31*2 c39*2 c20*2 c52 c86 c108 c109 c122 c112',
    ],
    heal: [
      // ユニコーン軸：回復で育てる
      'c13*2 c15*2 c27*2 c36*2 c30*2 c37*2 c4*2 c22*2 c32*2 c39*2 c41*2 c20*2 c42 c88 c54 c75 c112 c116',
      // ドレイン軸：回復しながら盤面で勝つ
      'c13*2 c18*2 c25*2 c30*2 c33*2 c37*2 c22*2 c32*2 c41*2 c39*2 c20*2 c31*2 c88 c42 c54 c75 c105 c115',
    ],
    buff: [
      // 横展開バフ：小型を並べて全体バフと鼓舞で殴る
      'c9*2 c63*2 c6*2 c66*2 c14*2 c13*2 c19*2 c69*2 c23*2 c12*2 c45*2 c20*2 c54 c46 c60 c75 c118 c117',
      // 大型バフ：中型〜大型にバフを重ねる
      'c65*2 c13*2 c25*2 c26*2 c33*2 c43*2 c44*2 c69*2 c19*2 c23*2 c20*2 c39*2 c54 c60 c87 c75 c111 c106',
    ],
    debuff: [
      // 睡眠・デバフコントロール
      'c15*2 c27*2 c36*2 c5*2 c11*2 c89*2 c97*2 c82*2 c25*2 c31*2 c39*2 c20*2 c73 c87 c75 c109 c102 c120',
      // トレード寄り：衰弱と相性のいい盤面・除去
      'c13*2 c8*2 c17*2 c15*2 c74*2 c92*2 c84*2 c5*2 c71*2 c90*2 c31*2 c20*2 c73 c82 c50 c52 c107 c103',
    ],
  },
};

// プリセット表記をカード配列に展開する（不正なIDは無視）
function expandPresetDeck(spec) {
  const deck = [];
  for (const part of String(spec).split(/\s+/).filter(Boolean)) {
    const [id, n] = part.split('*');
    const card = ALL_CARDS.find(c => c.id === id);
    if (!card) continue;
    const count = Math.max(1, parseInt(n || '1', 10) || 1);
    for (let i = 0; i < count; i++) deck.push({...card, uid: Math.random()});
  }
  return deck;
}

// 初心者向けスタートデッキ（Ver. 2026.12.18g）。ビートダウン寄りで、
// 先制・守護・障壁・速攻・ドレイン・装甲・至高・貫通など基本キーワードに
// ひととおり触れられる構成。シジルは焦熱固定で、ケイオスマジック×2と
// 天魔の魔女でシジルまわりの特別感も味わえる。表記はAIプリセットと同じ。
const STARTER_DECK = {
  name: 'スタートデッキ',
  sigilId: 'burn', // 焦熱
  spec: 'c1*2 c63*2 c2 c6*2 c8 c9 c10*2 c117 c13*2 c14 c17 c18 c75*2 c19'
    + ' c25 c27 c31 c33 c35 c36 c38 c43 c100 c56',
};

function buildStarterDeck() {
  return expandPresetDeck(STARTER_DECK.spec);
}

// Ver. 2026.12.18m: 専用ボタンは廃止し、初回に保存済みデッキへ
// 「スタートデッキ」として用意する形にした（ui.js ensureStarterDeckSeeded）。
// チュートリアル後の誘導は保存済みデッキに依らず buildStarterDeck() を使う。

function buildAIDeck(difficulty, sigilId) {
  const bySigil = AI_PRESET_DECKS[difficulty];
  const specs = bySigil && (bySigil[sigilId] || bySigil.any);
  if (specs && specs.length > 0) {
    const spec = specs[Math.floor(Math.random() * specs.length)];
    const deck = expandPresetDeck(spec);
    if (deck.length === 30) return shuffleArray(deck);
  }
  // プリセットがない組み合わせは従来の重み付け生成にフォールバックする
  return buildAIWeightedDeck(difficulty);
}

function buildAIWeightedDeck(difficulty) {
  const deck = [];
  // canAddCardはplayerDeckを参照するため、ここではインライン判定
  const canAdd = (c) => {
    if (deck.length >= 30) return false;
    const same = deck.filter(x => x.id === c.id).length;
    const isLeg = c.keyword && c.keyword.includes(LEGEND_KEYWORD);
    if (isLeg) {
      if (same >= 1) return false;
      if (deck.filter(x => x.keyword && x.keyword.includes(LEGEND_KEYWORD)).length >= LEGEND_MAX) return false;
    } else {
      if (same >= 2) return false;
    }
    return true;
  };
  // デッキの強さも難易度で段階を付ける（判断の差だけでは
  // ふつうとやさしいの勝率差がほぼ出なかったため、AI同士の測定で確認）。
  // つよい: カーブ・除去・守護・速攻を強く重み付け
  // ふつう: 同じ重み付けを弱く
  // やさしい: 従来どおり完全ランダム（反転重み付けは弱くなりすぎたため不採用）
  const deckWeight = difficulty === 'hard' ? 1 : difficulty === 'normal' ? 0.25 : 0;
  const aiCardDeckScore = (c) => {
    let feature = 0;
    if (c.type === 'ユニット') {
      if (c.cost >= 2 && c.cost <= 5) feature += 3;
      if (c.cost >= 8) feature -= 3;
      if (c.keyword && c.keyword.includes('守護')) feature += 1.5;
      if (c.keyword && c.keyword.includes('速攻')) feature += 1.5;
      feature += (c.atk + c.hp) / Math.max(1, c.cost) * 0.8;
    } else if (c.type === 'スペル') {
      if (c.aiRole === 'boardClear') feature += 2.5;
      if (c.effect && (c.effect.includes('破壊') || c.effect.includes('点ダメ'))) feature += 2;
      if (c.aiRole === 'healSpell') feature -= 1;
    }
    if (c.aiRole === 'finisher') feature += 1.5;
    return Math.random() * 4 + feature * deckWeight;
  };
  const pool = [...ALL_CARDS]
    .map(c => ({c, s: aiCardDeckScore(c)})).sort((a, b) => b.s - a.s).map(x => x.c);
  for (const c of pool) {
    if (deck.length >= 30) break;
    if (canAdd(c)) {
      deck.push({...c, uid: Math.random()});
      // 通常カードは2枚まで
      if (!(c.keyword && c.keyword.includes(LEGEND_KEYWORD)) && canAdd(c)) {
        deck.push({...c, uid: Math.random()});
      }
    }
  }
  // 重み付け順に選ぶため、山札の順番は必ずシャッフルする
  return shuffleArray(deck.slice(0, 30));
}

function createBoardCard(card) {
  return {
    ...card,
    // 定義漏れ防御：atk/hp/keyword が欠けたカードでも落ちないよう補完する
    atk: card.atk ?? 0,
    hp: card.hp ?? 1,
    keyword: card.keyword || '',
    uid: Math.random(),
    currentHp: card.hp ?? 1,
    currentAtk: card.atk ?? 0,
    sleeping: true, // summoning sickness
    sleepSkipEot: 0, // バンシー等の長期睡眠：持ち主ターン終了時の解除をスキップする回数
    sleepAttacked: false, // hasAttacked が睡眠効果で付いたものか（オーラ起床時に解除してよいか）
    hasAttacked: false,
    tempBuffs: [],
    shieldBroken: false, // for 障壁
    armor: 0, // 付与された装甲（場を離れると消える。手札の状態は持ち越さない）
    keywordNullified: false, // キーワード無効化済み（元からの装甲も消える。再登場でリセット）
    effectNullified: false, // 効果のみ無効化済み（キーワード・装甲は残る。再登場でリセット）
    _condKwApplied: false, // 条件キーワード付与済み（再登場でリセット）
    _condKwChecked: false, // 条件キーワード判定済み（場入り時に一度だけ判定）
  };
}

function startGame() {
  // 未選択時はランダムシジルを割り当てる（selectedSigilは未選択のまま残し、次回もランダム）
  const playerSigil = selectedSigil
    || SIGIL_LIST[Math.floor(Math.random() * SIGIL_LIST.length)];
  const isFirst = Math.random() < 0.5;
  const aiSigil = SIGIL_LIST[Math.floor(Math.random() * SIGIL_LIST.length)];
  const diffRadio = document.querySelector('input[name="ai-difficulty"]:checked');
  const aiDifficulty = diffRadio ? diffRadio.value : 'easy';

  G = {
    turn: 1,
    isPlayerTurn: isFirst,
    playerFirst: isFirst,
    aiDifficulty,
    // Normal AI memory: tracks previous turn state
    aiMemory: {
      prevPlayerField: [],   // enemy field last turn (card ids)
      prevPlayerHp: 25,
      comboTarget: null,     // unit to focus buffs on
    },

    player: {
      hp: 25, maxHp: 25,
      mana: 0, maxMana: 0,
      deck: makeDeck(playerDeck),
      hand: [],
      field: [],
      graveyard: [],
      sigil: {...playerSigil},
      sigilUseCount: 0,
      sigilMaxUse: 1,
      sigilBonusUses: 0,
      sigilDiscount: 0,
      extraSigils: [],
      deckOutCount: 0,
      sotListeners: [],  // ターン開始時トリガー [{uid, fn}]
      eotListeners: [],  // ターン終了時トリガー [{uid, fn}]
      oppEotListeners: [], // 相手ターン終了時トリガー [{uid, fn}]
      oppSotListeners: [], // 相手ターン開始時トリガー [{uid, fn}]
      oppSummonListeners: [], // 相手召喚時トリガー [{uid, fn}]
      allyEnterListeners: [], // 味方場入り時トリガー [{uid, fn}]
      spellListeners: [],     // 自スペル・陣地使用時トリガー [{uid, fn}]
      oppSpellListeners: [],  // 相手スペル・陣地使用時トリガー [{uid, fn}]
      healListeners: [],      // 回復時トリガー [{uid, fn}]
      damagedListeners: [],   // 被ダメ時トリガー（プレイヤー） [{uid, fn}]
      unitDamagedListeners: [], // ユニット被ダメ時トリガー [{uid, fn:(unit)=>}]
      attackListeners: [],    // 攻撃時トリガー [{uid, fn:(attacker)=>}]
      hpZeroListeners: [],    // HP0時トリガー [{uid, fn}] ※fnがtrueを返すと敗北を回避
    },
    enemy: {
      hp: 25, maxHp: 25,
      mana: 0, maxMana: 0,
      deck: buildAIDeck(aiDifficulty, aiSigil.id),
      hand: [],
      field: [],
      graveyard: [],
      sigil: {...aiSigil},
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
    },

    selectedCard: null,   // {source:'hand'|'field', idx}
    phase: 'main',        // main | targeting | hero-targeting | multi-targeting
    targetingMode: null,  // {type, card, source, idx}
    multiTargetStore: null, // {card, handIdx, needed, selected:[]} 複数ターゲット選択用
    waveStore: null, // {card, handIdx, discardCard, discardIdx, selected:[]} 崩壊の波動選択用
    gameOver: false,
    aiThinking: false,
    discardMode: false,
    log: [],
  };

  // AI側プロフィール：アイコンは対戦ごとにランダム抽選（対戦中は固定）
  if (typeof rollAiBattleProfile === 'function') {
    G.enemy.profile = rollAiBattleProfile();
  }

  // Initial draw（後攻補正：後攻は4枚＋コイン）
  setupInitialHands(G.player, G.enemy, isFirst);

  // マリガンフェーズへ
  G.mulliganRemain = 3;
  G.mulliganSelected = new Set(); // 選択中のhandインデックス
  showMulliganModal();
}

// 後攻補正のコイン（0コストスペル）。デッキには入らず、初期手札にだけ加わる
function makeCoinCard() {
  return { ...TOKEN_DEFS.tok_coin, uid: Math.random(), _isToken: true };
}

// 初期手札：先攻3枚、後攻4枚＋コイン1枚。
// コインはマリガン画面に表示されるが選択できない（引き直し対象外）。
function setupInitialHands(player, enemy, playerFirst) {
  const first = playerFirst ? player : enemy;
  const second = playerFirst ? enemy : player;
  for (let i = 0; i < 3; i++) drawCard(first);
  for (let i = 0; i < 4; i++) drawCard(second);
  second.hand.push(makeCoinCard());
}

// ===== MULLIGAN =====
function showMulliganModal() {
  const modal = document.getElementById('modal-mulligan');
  modal.style.display = 'flex';
  renderMulliganHand();
}

function renderMulliganHand() {
  const container = document.getElementById('mulligan-hand');
  container.innerHTML = '';
  document.getElementById('mulligan-remain').textContent = `残り引き直し：${G.mulliganRemain}回`;
  document.getElementById('btn-mulligan-swap').disabled = G.mulliganSelected.size === 0 || G.mulliganRemain === 0;
  document.getElementById('btn-mulligan-swap').style.opacity = (G.mulliganSelected.size === 0 || G.mulliganRemain === 0) ? '0.45' : '1';

  G.player.hand.forEach((card, i) => {
    const el = document.createElement('div');
    el.className = 'mulligan-card' + (G.mulliganSelected.has(i) ? ' mulligan-selected' : '');
    const stat = card.type === 'ユニット' ? `${card.atk}/${card.hp}` : '';
    const icon = { 'ユニット':'⚔️', 'スペル':'✨', '陣地':'🏰' }[card.type] || '🃏';
    el.innerHTML = `
      <div class="mc-art">
        <span class="mc-art-icon">${icon}</span>
        <img src="card/${card.id}.jpg" alt="${card.name}" onerror="this.style.display='none';this.previousElementSibling.style.display='flex'" onload="this.previousElementSibling.style.display='none'">
        <div class="mc-cost-badge">${card.cost}</div>
      </div>
      <div class="mc-info">
        <div class="mc-name">${card.name}</div>
        <div class="mc-type">${card.type}</div>
        ${stat ? `<div class="mc-stat">${stat}</div>` : ''}
      </div>
    `;
    // コインはマリガン対象外：タップしても詳細表示のみで選択されない
    el.onclick = card.id === 'tok_coin'
      ? () => { G._mulliganDetailIdx = i; showMulliganDetail(card); }
      : () => toggleMulliganSelect(i);
    container.appendChild(el);
  });
}

function showMulliganDetail(card) {
  const panel = document.getElementById('mulligan-detail');
  if (!card) { panel.style.visibility = 'hidden'; return; }
  panel.style.visibility = 'visible';

  const icon = { 'ユニット':'⚔️', 'スペル':'✨', '陣地':'🏰' }[card.type] || '🃏';
  const img = document.getElementById('mulligan-detail-img');
  const iconEl = document.getElementById('mulligan-detail-icon');
  img.src = `card/${card.id}.jpg`;
  img.style.display = 'none';
  iconEl.style.display = 'flex';
  iconEl.textContent = icon;
  img.onload  = () => { img.style.display = 'block'; iconEl.style.display = 'none'; };
  img.onerror = () => { img.style.display = 'none'; iconEl.style.display = 'flex'; };

  document.getElementById('mulligan-detail-cost').textContent = card.cost;
  document.getElementById('mulligan-detail-name').textContent = card.name;
  document.getElementById('mulligan-detail-type').textContent = card.type;
  document.getElementById('mulligan-detail-kw').textContent = card.keyword || '';
  document.getElementById('mulligan-detail-stats').textContent =
    card.type === 'ユニット' ? `ATK ${card.atk}  /  HP ${card.hp}` : '';
  const parts = [];
  if (card.trigger && !(card.effect || '').includes('\n')) parts.push(`◆${card.trigger}`);
  if (card.effect)  parts.push(card.effect);
  document.getElementById('mulligan-detail-effect').textContent = parts.join('　');
  if (typeof renderKeywordGlossary === 'function') {
    renderKeywordGlossary(document.getElementById('mulligan-detail-glossary'), card);
  }
}

function toggleMulliganSelect(idx) {
  if (G.player.hand[idx] && G.player.hand[idx].id === 'tok_coin') return; // コインは対象外
  // 同じカードを再タップ→選択解除して詳細を閉じる
  if (G.mulliganSelected.has(idx) && G._mulliganDetailIdx === idx) {
    G.mulliganSelected.delete(idx);
    G._mulliganDetailIdx = null;
    showMulliganDetail(null);
  } else {
    // 別カードor未選択→選択してその詳細を表示
    G.mulliganSelected.add(idx);
    G._mulliganDetailIdx = idx;
    showMulliganDetail(G.player.hand[idx]);
  }
  renderMulliganHand();
}

function doMulligan() {
  if (G.mulliganSelected.size === 0 || G.mulliganRemain === 0) return;

  // ① 先にドロー（戻す前なので、選択カードは絶対に引かれない）
  const indices = Array.from(G.mulliganSelected).sort((a, b) => b - a); // 後ろから削除
  for (let i = 0; i < indices.length; i++) drawCard(G.player);

  // ② 選択カードを手札から抜いてデッキに戻してシャッフル
  const returned = [];
  indices.forEach(i => {
    returned.push(G.player.hand.splice(i, 1)[0]);
  });
  returned.forEach(c => G.player.deck.push(c));
  shuffleArray(G.player.deck);

  G.mulliganRemain -= returned.length;
  G.mulliganSelected.clear();
  G._mulliganDetailIdx = null;
  showMulliganDetail(null);

  if (G.mulliganRemain <= 0) {
    endMulligan();
  } else {
    renderMulliganHand();
  }
}

function endMulligan() {
  showMulliganDetail(null);
  G._mulliganDetailIdx = null;
  document.getElementById('modal-mulligan').style.display = 'none';
  showScreen('game');

  // オンライン時はマリガン完了をDBに通知し、両者揃うまで待機
  if (G.onlineMode) {
    onlineMulliganDone();
    return;
  }

  startTurn();
}

// ===== 墓地 =====
// 自分・相手それぞれが墓地を持つ。トークン・コインも入り、枚数に数える。
// 変化したカード（キメラ・豚）は変化後の姿で墓地へ。元のカードは墓地に行かない。
// 奪ったユニットは、奪った側で破壊されれば奪った側の墓地へ。
// バウンスで手札に戻ったカードは墓地に行かない（手札上限バーン時は行く）。
function ensureGraveyard(pl) {
  if (!Array.isArray(pl.graveyard)) pl.graveyard = [];
  return pl.graveyard;
}
// 墓地に入る姿：定義のあるカードは素の定義に戻す（バフ・ダメージ・無効化・
// コスト変更は持ち込まない）。キメラ等、定義のないトークンはその姿のまま。
function graveyardEntry(card) {
  const def = (typeof ALL_CARDS !== 'undefined' && ALL_CARDS.find(c => c.id === card.id))
    || (typeof TOKEN_DEFS !== 'undefined' ? TOKEN_DEFS[card.id] : null);
  if (def) return {...def, uid: card.uid, _isToken: isTokenCard(card)};
  return {
    id: card.id, uid: card.uid, name: card.name, type: card.type,
    cost: card.cost !== undefined ? card.cost : 0,
    atk: card.atk || 0, hp: card.hp || 0,
    keyword: card.keyword || '', trigger: card.trigger || '',
    effect: card.effect || '', aiRole: card.aiRole || '',
    _isToken: isTokenCard(card),
  };
}
function sendToGraveyard(pl, card) {
  if (!pl || !card) return null;
  const entry = graveyardEntry(card);
  ensureGraveyard(pl).push(entry);
  return entry;
}
function graveyardSpells(pl) {
  return ensureGraveyard(pl).filter(c => c.type === 'スペル');
}
// ムニン（スペル）／カロン（ユニット）：墓地のカード1枚を手札へ。
// 墓地からは除かれ、再使用後にまた墓地へ入る。トークンも対象に含む
// （ムニンが魔力の欠片を回収できる既存挙動と揃える）。
// 手札上限なら回収できず墓地に戻る（既存の回収系と揃える）。
function recoverFromGraveyard(pl, entry) {
  const grave = ensureGraveyard(pl);
  const idx = grave.indexOf(entry);
  if (idx < 0) return false;
  grave.splice(idx, 1);
  if (pl.hand.length >= 7) {
    grave.push(entry);
    addLog(`手札上限のため「${entry.name}」を回収できなかった`, 'damage');
    return false;
  }
  pl.hand.push({...entry, uid: Math.random()});
  addLog(`${actorLabel(pl)}：墓地から「${entry.name}」を手札に加えた`, 'important');
  return true;
}
function recoverSpellFromGraveyard(pl, entry) {
  return recoverFromGraveyard(pl, entry);
}
function graveyardUnits(pl) {
  return ensureGraveyard(pl).filter(c => c.type === 'ユニット');
}
// 条件キーワード（c137ヴリコラカス）：場に出た時点の持ち主の墓地枚数で
// 一度だけ判定する。召喚時に墓地8枚以上なら速攻・ドレインを付与し、
// その後墓地が減っても外れない。8枚未満ならバニラのままで、後から
// 墓地が増えても付かない。黄泉返り・アズラエルでの蘇生、バウンス後の
// 再召喚も「場に出た時点」で再判定する（新しい盤面カードになるため）。
// 奪取・オンライン復元では再判定しない（付与済みなら付いたまま、
// バニラならバニラのまま）。効果のみ無効化では付与済みキーワードは残る
// （既に得たキーワードは残る既存ルール）。完全／キーワードのみ無効化で消える。
function applyConditionalKeywordsOnEnter(pl, unit) {
  if (!pl || !unit || unit._condKwChecked) return;
  const condEffects = getCardEffects(unit, 'battlecry')
    .filter(e => e.kind === 'conditionalKeywords');
  if (condEffects.length === 0) return;
  unit._condKwChecked = true;
  const graveCount = ensureGraveyard(pl).length;
  const active = !unit.keywordNullified && !isEffectNullified(unit) &&
    condEffects.some(e => graveCount >= (e.graveyardAtLeast || 0));
  if (!active) return;
  const keywords = [...new Set(condEffects.flatMap(e => e.keywords || []))];
  const current = (unit.keyword || '').split('・').filter(Boolean);
  keywords.forEach(k => { if (!current.includes(k)) current.push(k); });
  unit.keyword = current.join('・');
  unit._condKwApplied = true;
  if (keywords.includes('速攻') && unit.sleeping && !unit.hasAttacked) {
    unit.sleeping = false;
  }
}
// 墓地参照のコスト軽減量（c138グール）：持ち主の墓地総枚数（スペル・陣地・
// トークン・魔力の欠片含む）per枚につき1軽減。
function graveyardCostReduction(card, ownerPl) {
  const effect = getCardEffects(card, 'aura')
    .find(e => e.kind === 'graveyardCostReduction');
  if (!effect || !ownerPl) return 0;
  return Math.floor(ensureGraveyard(ownerPl).length / (effect.per || 2));
}
// 黄泉返り（c120）：墓地のユニット1体を場に出す。召喚ではないので
// 登場時効果・相手召喚時リスナーは発動しない。速攻を得て即攻撃でき、
// 相手ターン終了時に破壊される（帰還スケジュールは _reviveOwner に
// 元の持ち主への参照を持ち、奪取されても持ち主は変わらない）。
// バウンスで手札に戻ればスケジュールは消える（手札カードは素の定義から作る）。
// opts.grantHaste / opts.returnAtOppEot が既定（黄泉返り）。
// アズラエルは両方なし：速攻は元から持つユニットだけ、破壊スケジュールなし。
function reviveUnitFromGraveyard(pl, entry, slot, opts) {
  const grantHaste = !opts || opts.grantHaste !== false;
  const returnAtOppEot = !opts || opts.returnAtOppEot !== false;
  const grave = ensureGraveyard(pl);
  const idx = grave.indexOf(entry);
  if (idx < 0 || entry.type !== 'ユニット' || pl.field.length >= FIELD_SLOTS) return null;
  grave.splice(idx, 1);
  // 素の定義／トークン定義に戻してから盤面カード化する（バフ・ダメージ・
  // 無効化・装甲は墓地から持ち込まない。バウンスの手札カード化と同じ経路）
  const base = makeBouncedHandCard(entry);
  const bc = createBoardCard(base);
  if (grantHaste) {
    bc.sleeping = false; // 速攻付与
    if (!(bc.keyword || '').includes('速攻')) {
      bc.keyword = bc.keyword ? `${bc.keyword}・速攻` : '速攻';
    }
  } else if ((bc.keyword || '').includes('速攻')) {
    bc.sleeping = false; // 元から速攻を持つユニットはそのまま攻撃できる
  }
  if (returnAtOppEot) bc._reviveOwner = pl;
  bc._owner = pl;
  assignFieldSlot(pl, bc, slot);
  pl.field.push(bc);
  addLog(`${actorLabel(pl)}：墓地から「${bc.name}」を場に出した${grantHaste ? '（速攻）' : ''}`, 'important');
  onCardEnterField(pl, bc); // オーラ・在場リスナーは通常どおり働く
  triggerAllyEnter(pl, bc); // 味方場入り（ティターニア等）
  return bc;
}
// 黄泉返りの帰還：持ち主にとっての相手ターン終了時に破壊する。
// 障壁では防げない（checkShieldを通さない）。奪取されていても
// 元の持ち主の墓地へ戻り、死亡時効果も元の持ち主のものとして発動する。
// 呼び出しは triggerOppEndOfTurn(ownerPl) の最後（相手EOT効果の後）。
function processReviveReturns(ownerPl) {
  const due = [];
  [G.player, G.enemy].forEach(fieldPl => {
    fieldPl.field.forEach(u => {
      if (u.type === 'ユニット' && u._reviveOwner === ownerPl) due.push({fieldPl, unit: u});
    });
  });
  if (due.length === 0) return;
  // まず全員を場から除去して枠を空ける（フェニックスのトークン召喚等のため）
  due.forEach(({fieldPl, unit}) => {
    onCardLeaveField(fieldPl, unit.uid);
    fieldPl.field = fieldPl.field.filter(c => c !== unit);
    sendToGraveyard(ownerPl, unit);
    addLog(`「${unit.name}」は黄泉返りの時限で破壊された`, 'damage');
  });
  due.forEach(({unit}) => triggerDeathrattle(unit, ownerPl));
  cleanDeadUnits();
  checkHp(G.player);
  checkHp(G.enemy);
}
// フギン：デッキの上amount枚から1枚を手札へ、残りは順序そのままデッキの下へ。
// ログにカード名は出さない（オンラインで相手に見えないようにする）
function resolveLookTopPick(pl, amount, picked) {
  const n = Math.min(amount || 4, pl.deck.length);
  const top = pl.deck.slice(0, n);
  const idx = top.indexOf(picked);
  if (idx < 0) return false;
  top.splice(idx, 1);
  pl.deck = pl.deck.slice(n).concat(top);
  pl.hand.push(picked);
  addLog(`${actorLabel(pl)}：デッキの上${n}枚から1枚を手札に加えた`, 'important');
  return true;
}

function drawCard(pl) {
  if (pl.deck.length === 0) {
    // デッキ切れ：累積ダメージ
    pl.deckOutCount = (pl.deckOutCount || 0) + 1;
    const dmg = reducedPlayerDamage(pl, pl.deckOutCount);
    pl.hp -= dmg;
    addLog(`デッキ切れ：${dmg}点ダメージ（累計${pl.deckOutCount}回）`, 'damage');
    checkHp(pl);
    // 被ダメ時リスナーは実ダメージがあるときだけ（dealDamageと整合）
    if (dmg > 0 && !G.gameOver) {
      [...pl.damagedListeners].forEach(l => l.fn());
      cleanDeadUnits();
    }
    return false;
  }
  if (pl.hand.length >= 7) {
    // 手札上限：バーン（捨てる）
    const burned = pl.deck.shift();
    sendToGraveyard(pl, burned);
    addLog(`手札上限：「${burned.name}」がバーンされた`, 'damage');
    return false;
  }
  const card = pl.deck.shift();
  pl.hand.push(card);
  return true;
}

function startTurn() {
  const pl = G.isPlayerTurn ? G.player : G.enemy;

  // Mana increase
  pl.maxMana = Math.min(10, pl.maxMana + 1);
  pl.mana = pl.maxMana;
  pl.sigilUseCount = 0;
  pl.sigilBonusUses = 0; // オースティンの上限+1はそのターンだけ
  clearSigilEcho(); // 前ターンの複製キューを持ち越さない
  document.getElementById('card-confirm-bar').classList.remove('active');

  // Draw（先攻1ターン目はドローなし）
  const isFirstPlayerFirstTurn = G.isPlayerTurn && G.playerFirst && G.turn === 1;
  const isFirstEnemyFirstTurn = !G.isPlayerTurn && !G.playerFirst && G.turn === 1;
  if (!isFirstPlayerFirstTurn && !isFirstEnemyFirstTurn) drawCard(pl);

  // hasAttackedフラグのみリセット（sleepingはターン終了時に解除）
  pl.field.forEach(c => { c.hasAttacked = false; c.sleepAttacked = false; });

  // Trigger start-of-turn effects
  triggerStartOfTurn(pl);
  // 相手ターン開始時トリガーを相手側（oppSotListeners）で発火
  const oppForSOT = G.isPlayerTurn ? G.enemy : G.player;
  triggerOppStartOfTurn(oppForSOT);

  // AIのターンスキップリストをリセット
  G.aiSkipCards = new Set();

  if (G.isPlayerTurn) {
    addLog('--- あなたのターン ' + G.turn + ' ---', 'important');
    document.getElementById('btn-end-turn').disabled = false;
    if (G.onlineMode && Online.myRole === 'host') hostPushSnapshot();
    renderAll();
  } else if (G.onlineMode) {
    // オンライン（Host視点）: 相手=Guestのターン。Guestのアクション待ち
    addLog('--- 相手のターン ' + G.turn + ' ---', 'important');
    document.getElementById('btn-end-turn').disabled = true;
    if (Online.myRole === 'host') hostPushSnapshot();
    renderAll();
  } else {
    addLog('--- AIのターン ' + G.turn + ' ---', 'important');
    document.getElementById('btn-end-turn').disabled = true;
    renderAll();
    setTimeout(aiTurn, 800);
  }
}


// 効果が無効化されているか（完全無効化【無効化済み】／効果のみ無効化 effectNullified）。
// キーワード・装甲の判定では使わない（効果のみ無効化では残るため）。
function isEffectNullified(card) {
  return !!card && (card.effect === '【無効化済み】' || !!card.effectNullified);
}

// ===== AURA HELPERS =====
// Returns aura bonus {atk, hp, penetrate} from shrines for a player's units
function getAuraBonus(pl) {
  let atk = 0, hp = 0, penetrate = false;
  // オーラ宣言（trigger:'aura'）を読む。stack:true は枚数分重複、それ以外は1枚分のみ
  const seen = new Set();
  pl.field.forEach(c => {
    if (isEffectNullified(c)) return;
    getCardEffects(c, 'aura').forEach(e => {
      if (e.scope === 'both') return; // 両者対象（コスト半減）は isManaAuraActive 側
      if (!e.stack) {
        if (seen.has(c.id)) return;
        seen.add(c.id);
      }
      atk += e.atk || 0;
      hp += e.hp || 0;
      if (e.penetrate) penetrate = true;
    });
  });
  return {atk, hp, penetrate};
}

// マナシールド等：プレイヤーが受けるダメージの軽減量（複数枚で重なる。無効化済みは数えない）
function playerDamageReduction(pl) {
  if (!pl || !pl.field) return 0;
  return pl.field.reduce((sum, c) => {
    if (isEffectNullified(c)) return sum;
    return sum + getCardEffects(c, 'aura')
      .filter(e => e.kind === 'damageReduction')
      .reduce((s, e) => s + (e.amount || 0), 0);
  }, 0);
}
// 軽減後の実ダメージ（0未満にはならない）
function reducedPlayerDamage(pl, amount) {
  return Math.max(0, amount - playerDamageReduction(pl));
}

// ユニットが1回に受けるダメージの上限（ケルベロス等。無効化済みは上限なし）
function unitDamageCap(unit) {
  if (!unit || isEffectNullified(unit)) return Infinity;
  const caps = getCardEffects(unit, 'aura')
    .filter(e => e.kind === 'damageCap')
    .map(e => e.amount);
  return caps.length ? Math.min(...caps) : Infinity;
}
// ユニットが無効化するダメージの上限（オルトロス等：この値以下の
// ダメージを受けない。無効化済みは0。判定は入ってくるダメージ量で行う）
// 複数ある場合は最も大きい値を採用する。
function unitDamageImmuneBelow(unit) {
  if (!unit || isEffectNullified(unit)) return 0;
  const amounts = getCardEffects(unit, 'aura')
    .filter(e => e.kind === 'damageImmuneBelow')
    .map(e => e.amount || 0);
  return amounts.length ? Math.max(...amounts) : 0;
}
// 装甲の合計値：元から持つ装甲（デュラハン等のオーラ宣言 kind:'armor'）
// ＋付与された装甲（レプラホーン等、unit.armor）。表示・軽減・AI評価は
// すべてこの合計で判定する。完全無効化済みは0。キーワードのみ無効化でも
// 元からの装甲は消える（2026-12-17決定。ケルベロスの上限・オルトロスの
// 2以下無効は従来どおり残る）。無効化後に新たに付与された装甲は有効。
// 付与装甲は場を離れると消え、元からの装甲は再登場時に戻る。
function unitArmor(unit) {
  if (!unit || unit.effect === '【無効化済み】') return 0;
  const innate = unit.keywordNullified ? 0 : getCardEffects(unit, 'aura')
    .filter(e => e.kind === 'armor')
    .reduce((s, e) => s + (e.amount || 0), 0);
  return Math.max(0, innate + (unit.armor || 0));
}
// 実ダメージ：障壁（各経路で先に判定）→ 元カードの効果
// （オルトロスの2以下無効／ケルベロスの上限）→ 装甲（元＋付与の合計）で軽減、の順。
// 無効判定は入ってくるダメージ量で行うので、3点ダメージに装甲:1が
// 付いていても無効にはならず2点受ける。0未満にはならない。
// 戦闘・反撃・スペル・全体・シジル・連続ダメージ・貫通超過・AI評価・
// ドラッグプレビューはすべてこの共通経路を通る。
function cappedUnitDamage(unit, amount) {
  if (amount <= unitDamageImmuneBelow(unit)) return 0;
  return Math.max(0, Math.min(amount, unitDamageCap(unit)) - unitArmor(unit));
}

// 睡眠無効オーラ（ポルターガイスト／クイックシルバー等）：
// そのプレイヤーの場に、無効化されていないオーラ源がいるか。
// 召喚酔いも「睡眠」なので、オーラ下では味方全員が即攻撃できる。
function hasSleepImmunity(pl) {
  if (!pl || !pl.field) return false;
  return pl.field.some(c => c.type === 'ユニット' &&
    !isEffectNullified(c) &&
    getCardEffects(c, 'aura').some(e => e.kind === 'sleepImmunity'));
}
// ユニットが睡眠無効オーラ下にあるか（持ち主の場で判定）
function isSleepImmuneUnit(unit) {
  if (!unit) return false;
  const ownerPl = G.player.field.includes(unit) ? G.player
    : G.enemy.field.includes(unit) ? G.enemy : null;
  return !!ownerPl && hasSleepImmunity(ownerPl);
}
// オーラ下の味方を全員起こす（長期睡眠の残りも解除）。
// 睡眠効果で付いた攻撃済み扱い（sleepAttacked）は解除してそのターンに
// 攻撃できるようにする（メタカードとしての意味）。ただし実際に攻撃して
// 付いた hasAttacked は維持し、2回目の攻撃はできない。
// オーラが消えても、起きている味方は眠り直さない。
function wakeAlliesUnderSleepImmunity(pl) {
  if (!hasSleepImmunity(pl)) return;
  pl.field.forEach(c => {
    if (c.type !== 'ユニット') return;
    c.sleeping = false;
    c.sleepSkipEot = 0;
    if (c.sleepAttacked) { c.hasAttacked = false; c.sleepAttacked = false; }
  });
}

// ユニットが貫通を持つか（自身のキーワード or 騒乱スタンピードオーラ）
// 魔力溢れる遺跡(c79)オーラ：両者どちらかの場にあればtrue（重複なし）
function isManaAuraActive() {
  // scope:'both' の manaHalf オーラがどちらかの場にあれば有効（重複なし）
  return [G.player, G.enemy].some(pl => pl.field.some(c =>
    !isEffectNullified(c) &&
    getCardEffects(c, 'aura').some(e => e.manaHalf)));
}

// 手札カードの実効コストを返す（墓地軽減→魔力溢れる遺跡オーラの順）。
// 持ち主は引数で渡せる。省略時は手札の在りかから推定し、どちらにも
// なければ現在のターンプレイヤー（使用・返金・カウンター判定の文脈）。
function effectiveCost(card, ownerPl) {
  if (!card) return 0;
  let owner = ownerPl || null;
  if (!owner && typeof G !== 'undefined' && G && G.player && G.enemy) {
    if ((G.enemy.hand || []).includes(card)) owner = G.enemy;
    else if ((G.player.hand || []).includes(card)) owner = G.player;
    else owner = G.isPlayerTurn ? G.player : G.enemy;
  }
  let cost = Math.max(0, card.cost - graveyardCostReduction(card, owner));
  if (isManaAuraActive()) cost = Math.ceil(cost / 2);
  return cost;
}

function hasPenetrate(card, pl) {
  return card.keyword.includes('貫通') || getAuraBonus(pl).penetrate;
}

// Display value including aura (don't modify actual stat)
function displayAtk(card, pl) {
  if (card.type !== 'ユニット') return card.currentAtk;
  const bonus = getAuraBonus(pl);
  return card.currentAtk + bonus.atk;
}

function displayHp(card, pl) {
  if (card.type !== 'ユニット') return card.currentHp;
  const bonus = getAuraBonus(pl);
  return card.currentHp + bonus.hp;
}

// ===== PLAY CARD =====
function playerPlayCard(handIdx) {
  if (!G.isPlayerTurn || G.gameOver) return;
  // シジル複製の対象選択中に手札を選んだら、複製は打ち切り
  if ((G.sigilEchoQueue || 0) > 0) clearSigilEcho();
  const card = G.player.hand[handIdx];
  if (!card) return;

  // 同じカードを再タップ→キャンセル
  if (G.selectedCard && G.selectedCard.source === 'hand' && G.selectedCard.idx === handIdx) {
    cancelCardSelection();
    return;
  }

  // 別のカードをタップ→選択し直す
  G.selectedCard = {source: 'hand', idx: handIdx};
  G.phase = 'main';
  showCardDetail(card, G.player);
  renderAll();
  // 確認バーを表示
  showCardConfirm(handIdx);
}

function showCardConfirm(handIdx) {
  const card = G.player.hand[handIdx];
  const bar = document.getElementById('card-confirm-bar');
  const label = document.getElementById('confirm-card-label');
  const playBtn = document.getElementById('confirm-play-btn');
  const cancelBtn = document.getElementById('confirm-cancel-btn');

  label.textContent = `「${card.name}」(${effectiveCost(card)}マナ)`;
  const reviveEff = getReviveEffect(card);
  const fieldFull = ((card.type === 'ユニット' || card.type === '陣地') || reviveEff) &&
    G.player.field.length >= 5;
  const noReviveCandidate = !!(reviveEff && graveyardUnits(G.player).length === 0);
  // 陣地対象で候補なしなら使用不可（c61万陣破：宣言 zone:'shrine' + skipIfNoCandidate）
  const confirmChoose = getChooseEffect(card);
  const noFieldTarget = !!(confirmChoose &&
    (confirmChoose.target.skipIfNoCandidate || confirmChoose.target.requireCandidate) &&
    declaredTargetCandidates(confirmChoose).length === 0);
  // サーチ（c103/c104）：デッキに候補がなければ使用不可
  const searchEff = getSearchEffect(card);
  const noSearchCandidate = !!(searchEff && searchCandidates(G.player, searchEff).length === 0);
  // 崩壊の波動（c122）：完全一致する組み合わせが手札と盤面になければ使用不可
  const waveEff = getWaveEffect(card);
  const noWaveCombo = !!(waveEff && !waveHasCombo(G.player, card));
  const canPlay = effectiveCost(card) <= G.player.mana && !fieldFull && !noFieldTarget &&
    !noSearchCandidate && !noReviveCandidate && !noWaveCombo;
  playBtn.disabled = !canPlay;
  playBtn.textContent = !canPlay && fieldFull ? 'フィールド満員'
    : !canPlay && (noFieldTarget || noSearchCandidate || noReviveCandidate || noWaveCombo) ? '対象なし'
    : canPlay ? '召喚・使用' : 'マナ不足';

  playBtn.onclick = () => {
    if (effectiveCost(card) > G.player.mana) return;
    if ((card.type === 'ユニット' || card.type === '陣地') && G.player.field.length >= 5) return;
    if (reviveEff && (G.player.field.length >= 5 || graveyardUnits(G.player).length === 0)) return;
    if (waveEff && !waveHasCombo(G.player, card)) return;
    bar.classList.remove('active');
    if (waveEff) {
      // 崩壊の波動：まず捨てる手札を選び、次に合計一致の対象を選ぶ
      startWaveSelection(card, handIdx);
    } else if (reviveEff) {
      // 黄泉返り：まず置く枠を選んでから、墓地のユニットを選ぶ
      G.phase = 'place-select';
      G.placeSelect = {card, handIdx};
      updateTargetPrompt(card);
      document.getElementById('ctrl-status').textContent =
        `置く枠を選んでください（${card.name}）`;
      renderAll();
    } else if (needsTarget(card) && (card.type === 'ユニット' || card.type === '陣地')) {
      // 対象を取る召喚・設置は、まず置く枠を選んでから対象をタップで選ぶ
      G.phase = 'place-select';
      G.placeSelect = {card, handIdx};
      updateTargetPrompt(card);
      document.getElementById('ctrl-status').textContent =
        `置く枠を選んでください（${card.name}）`;
      renderAll();
    } else if (needsTarget(card)) {
      // 複数ターゲット選択モード（宣言 target.count > 1。c82ウィリー・ウィンキー）
      const chooseEff = getChooseEffect(card);
      if (chooseEff && (chooseEff.target.count || 1) > 1) {
        const enemyUnits = G.enemy.field.filter(c => c.type === 'ユニット');
        if (enemyUnits.length === 1) {
          // 敵ユニットが1体だけなら即実行
          executePlayCard(G.player, handIdx, null);
        } else {
          G.phase = 'multi-targeting';
          G.multiTargetStore = {card, handIdx, needed: chooseEff.target.count, selected: []};
          updateTargetPrompt(card);
          document.getElementById('ctrl-status').textContent = `敵ユニットを最大${chooseEff.target.count}体選択（${card.name}）`;
          setConfirmMultiVisible(true);
          ['btn-confirm-multi', 'btn-confirm-multi-prompt'].forEach(id => {
            const btn = document.getElementById(id);
            if (btn) btn.onclick = () => confirmMultiTarget();
          });
          renderAll();
        }
      } else {
        G.phase = 'targeting';
        G.targetingMode = {card, handIdx};
        updateTargetPrompt(card);
        renderAll();
      }
    } else {
      executePlayCard(G.player, handIdx, null);
    }
  };

  cancelBtn.onclick = () => cancelCardSelection();
  bar.classList.add('active');
}

function cancelCardSelection() {
  clearSigilEcho(); // 複製対象選択のキャンセルでもキューを残さない
  G.selectedCard = null;
  G.phase = 'main';
  G.multiTargetStore = null;
  G.waveStore = null;
  G.placeSelect = null;
  G.sigilPlaceSelect = null;
  G.targetingMode = null;
  setConfirmMultiVisible(false);
  document.getElementById('card-confirm-bar').classList.remove('active');
  clearTargetPrompt();
  showCardDetail(null);
  renderAll();
}

// 複数ターゲット選択の「決定」処理（宣言 target.count > 1 のカード）
function confirmMultiTarget() {
  if (G.waveStore && G.phase === 'wave-targeting') { confirmWaveSelection(); return; }
  if (!G.multiTargetStore) return;
  const {card, handIdx, selected, slot} = G.multiTargetStore;
  // 選択済みターゲットをまとめてapplyBattlecryへ渡す
  G.multiTargetStore = null;
  G.phase = 'main';
  setConfirmMultiVisible(false);
  clearTargetPrompt();
  executePlayCard(G.player, handIdx, {type:'multi', targets: selected}, slot);
}

// ===== 崩壊の波動（c122）選択フロー =====
// 捨てる手札 → 合計コスト完全一致の対象（両盤面・枚数無制限）→ 決定。
// 確定まではマナも手札も消費しないので、キャンセルは無消費。
function startWaveSelection(card, handIdx) {
  G.phase = 'wave-discard';
  G.waveStore = {card, handIdx, discardCard: null, discardIdx: null, selected: []};
  updateTargetPrompt(card);
  document.getElementById('ctrl-status').textContent =
    `捨てる手札を選んでください（${card.name}）`;
  setConfirmMultiVisible(false);
  renderAll();
}
function waveSelectedSum(store) {
  return (store.selected || []).reduce((s, t) => s + printedCost(t.card), 0);
}
function updateWavePrompt() {
  const store = G.waveStore;
  if (!store || !store.discardCard) return;
  const total = printedCost(store.discardCard);
  const sum = waveSelectedSum(store);
  document.getElementById('ctrl-status').textContent =
    `破壊するカードを選択中：合計${sum} / 目標${total}（「${store.discardCard.name}」を捨てる）` +
    (sum === total && store.selected.length > 0 ? ' 決定を押してください' : '');
  setConfirmMultiVisible(sum === total && store.selected.length > 0);
  ['btn-confirm-multi', 'btn-confirm-multi-prompt'].forEach(id => {
    const btn = document.getElementById(id);
    if (btn) btn.onclick = () => confirmMultiTarget();
  });
}
function chooseWaveDiscard(discardIdx) {
  const store = G.waveStore;
  if (!store || G.phase !== 'wave-discard') return;
  const discardCard = G.player.hand[discardIdx];
  // 完全一致する組み合わせがある手札だけ選べる（コイン等は不可）
  if (!discardCard || !waveDiscardCandidates(G.player, store.card).includes(discardCard)) return;
  store.discardCard = discardCard;
  store.discardIdx = discardIdx;
  store.selected = [];
  G.phase = 'wave-targeting';
  updateTargetPrompt(store.card);
  updateWavePrompt();
  renderAll();
}
function toggleWaveTarget(target) {
  const store = G.waveStore;
  if (!store || G.phase !== 'wave-targeting' || !target || !target.card) return;
  if (!waveFieldCards().includes(target.card)) return;
  const alreadyIdx = store.selected.findIndex(t => t.card === target.card);
  if (alreadyIdx >= 0) store.selected.splice(alreadyIdx, 1);
  else store.selected.push({type: 'unit', card: target.card, isAlly: target.isAlly});
  updateWavePrompt();
  renderAll();
}
function confirmWaveSelection() {
  const store = G.waveStore;
  if (!store) return;
  const targetCards = store.selected.map(t => t.card);
  // 合計が完全一致しない場合は確定できない（選択はそのまま続ける）
  if (!waveSelectionValid(G.player, store.discardCard, targetCards)) {
    updateWavePrompt();
    return;
  }
  const {card, handIdx, discardCard, discardIdx, selected} = store;
  G.waveStore = null;
  G.phase = 'main';
  setConfirmMultiVisible(false);
  clearTargetPrompt();
  executePlayCard(G.player, handIdx,
    {type: 'wave', discardCard, discardIdx, targets: selected});
}

function showAttackCancelBar(unitName) {
  const bar = document.getElementById('card-confirm-bar');
  const label = document.getElementById('confirm-card-label');
  const playBtn = document.getElementById('confirm-play-btn');
  const cancelBtn = document.getElementById('confirm-cancel-btn');

  label.textContent = `「${unitName}」で攻撃`;
  playBtn.style.display = 'none';
  cancelBtn.textContent = '攻撃キャンセル';
  cancelBtn.onclick = () => {
    G.selectedCard = null;
    G.phase = 'main';
    bar.classList.remove('active');
    playBtn.style.display = '';
    cancelBtn.textContent = 'キャンセル';
    showCardDetail(null);
    setStatus('カードを選択してください');
    renderAll();
  };
  bar.classList.add('active');
}

// ===== 宣言駆動の効果エンジン（効果統一・移行第一弾） =====
// カード定義の effects 配列（trigger/kind/amount/target/ai）を読んで実行する。
// effects を持たないカードは従来の個別処理（applyBattlecry/applySpell等のswitch）を通る。
// オンライン同期では effects がシリアライズされないため、id から定義を引き直す。
function getCardEffects(card, trigger) {
  if (!card) return [];
  let effects = card.effects;
  if (!effects && typeof ALL_CARDS !== 'undefined') {
    const def = ALL_CARDS.find(c => c.id === card.id)
      || (typeof TOKEN_DEFS !== 'undefined' ? TOKEN_DEFS[card.id] : null);
    effects = def ? def.effects : null;
  }
  if (!effects) return [];
  return trigger ? effects.filter(e => e.trigger === trigger) : effects;
}

function hasDeclaredEffects(card, trigger) {
  return getCardEffects(card, trigger).length > 0;
}

// 対象選択が必要な宣言（play / battlecry）を返す。なければ null
function getChooseEffect(card) {
  return getCardEffects(card).find(e =>
    (e.trigger === 'play' || e.trigger === 'battlecry') &&
    e.target && e.target.select === 'choose') || null;
}

function isDeclaredHealChoose(card) {
  const e = getChooseEffect(card);
  return !!(e && e.kind === 'heal');
}

// トークン判定（c101エコーの対象外）。spawnToken が _isToken を立てるほか、
// tok_ 形式id・キメラ等もトークンとして扱う。オンライン同期では isToken で運ぶ。
function isTokenCard(card) {
  return !!(card && (card._isToken || card.isToken ||
    (typeof card.id === 'string' && card.id.startsWith('tok_'))));
}

// サーチ宣言（c103アリアドネの糸 / c104パンドラの箱）
function getSearchEffect(card) {
  return getCardEffects(card, 'play').find(e => e.kind === 'search') || null;
}
// 蘇生宣言（c120黄泉返り）：墓地ユニット選択＋配置枠選択が要るスペル
function getReviveEffect(card) {
  return getCardEffects(card, 'play').find(e => e.kind === 'revive') || null;
}
// 破棄破壊宣言（c122崩壊の波動）：手札破棄＋コスト完全一致の複数対象選択が要るスペル
function getWaveEffect(card) {
  return getCardEffects(card, 'play').find(e => e.kind === 'discardDestroyExact') || null;
}
// 設定コスト（印字コスト）。手札でコスト変更を受けていても定義のコストで判定する。
// トークンは設定コスト（キメラは盤面の可変コスト）を持つ。
function printedCost(card) {
  if (!card) return 0;
  if (isTokenCard(card)) return card.cost || 0;
  const def = ALL_CARDS.find(c => c.id === card.id)
    || (typeof TOKEN_DEFS !== 'undefined' ? TOKEN_DEFS[card.id] : null);
  return def ? def.cost : (card.cost || 0);
}
// 崩壊の波動の対象候補：両者の場のユニットと陣地（自分のトークン等で調節できる）
function waveFieldCards() {
  return [...G.player.field, ...G.enemy.field]
    .filter(c => c.type === 'ユニット' || c.type === '陣地');
}
// 合計コストが total と完全一致する空でない部分集合をすべて返す（盤面は最大10枚）
function waveExactSubsets(cards, total) {
  const result = [];
  if (!(total > 0)) return result;
  const n = cards.length;
  for (let mask = 1; mask < (1 << n); mask++) {
    let sum = 0;
    const subset = [];
    for (let i = 0; i < n; i++) {
      if (mask & (1 << i)) { sum += printedCost(cards[i]); subset.push(cards[i]); }
    }
    if (sum === total) result.push(subset);
  }
  return result;
}
// 捨て札候補：手札のうち、完全一致する組み合わせが盤面に存在するカード
// （使用中の崩壊の波動自身は除く。別コピーは捨て札にできる。コインは0コストで不可）
function waveDiscardCandidates(pl, waveCard) {
  const field = waveFieldCards();
  return pl.hand.filter(c => c !== waveCard && printedCost(c) > 0 &&
    waveExactSubsets(field, printedCost(c)).length > 0);
}
function waveHasCombo(pl, waveCard) {
  return waveDiscardCandidates(pl, waveCard).length > 0;
}
// 選択の検証：捨て札が手札にあり、対象が両盤面の実在カードで重複なく、
// 合計コストが捨て札の設定コストと完全一致すること
function waveSelectionValid(pl, discardCard, targetCards) {
  if (!discardCard || !pl.hand.includes(discardCard)) return false;
  if (!Array.isArray(targetCards) || targetCards.length === 0) return false;
  const field = waveFieldCards();
  const seen = new Set();
  let sum = 0;
  for (const c of targetCards) {
    if (!c || seen.has(c) || !field.includes(c)) return false;
    seen.add(c);
    sum += printedCost(c);
  }
  return printedCost(discardCard) > 0 && sum === printedCost(discardCard);
}
function searchFilterMatch(card, filter) {
  if (!card || !filter) return false;
  if (filter.type && card.type !== filter.type) return false;
  if (filter.maxCost !== undefined && card.cost > filter.maxCost) return false;
  if (filter.minCost !== undefined && card.cost < filter.minCost) return false;
  return true;
}
function searchCandidates(pl, effect) {
  return pl.deck.filter(c => searchFilterMatch(c, effect.filter));
}
function shuffleDeck(pl) {
  shuffleArray(pl.deck);
}
// サーチ解決の共通処理：デッキから1枚抜いて手札へ、残りをシャッフル。
// ログにカード名は出さない（オンラインで相手にサーチ内容が見えないようにする）
function resolveSearchPick(pl, effect, picked) {
  const idx = pl.deck.indexOf(picked);
  if (idx < 0) return false;
  pl.deck.splice(idx, 1);
  pl.hand.push(picked);
  shuffleDeck(pl);
  const f = effect.filter || {};
  const range = f.maxCost !== undefined ? `コスト${f.maxCost}以下の`
    : f.minCost !== undefined ? `コスト${f.minCost}以上の` : '';
  addLog(`${actorLabel(pl)}：デッキから${range}${f.type || 'ユニット'}1枚を手札に加えた`, 'important');
  return true;
}

// 宣言の対象候補ユニット（プレイヤー視点の対象選択可否判定用）
function declaredTargetCandidates(effect) {
  const t = effect.target || {};
  const fields = t.side === 'enemy' ? [G.enemy]
    : t.side === 'ally' ? [G.player]
    : [G.player, G.enemy];
  const zone = t.zone || 'unit';
  return fields.flatMap(pl => pl.field.filter(c =>
    (zone === 'shrine' ? c.type === '陣地'
    : zone === 'unitOrShrine' ? (c.type === 'ユニット' || c.type === '陣地')
    : c.type === 'ユニット') &&
    !(t.nonTokenOnly && isTokenCard(c))));
}

function resolveDeclaredTargets(pl, source, effect, target) {
  const opp = pl === G.player ? G.enemy : G.player;
  const t = effect.target;
  if (!t || t.select === 'none') return [null];

  if (t.select === 'auto' && t.zone === 'face') {
    return [{type: 'face', pl: t.side === 'enemy' ? opp : pl}];
  }
  if (t.select === 'self') {
    return source ? [{type: 'unit', card: source}] : [];
  }

  if (t.select === 'all') {
    const ownerPl = t.side === 'enemy' ? opp : pl;
    return ownerPl.field
      .filter(c => c.type === 'ユニット' && !(t.excludeSelf && c === source))
      .map(card => ({type: 'unit', card}));
  }

  if (t.select === 'random' || t.select === 'lowestHp') {
    const ownerPl = t.side === 'enemy' ? opp : pl;
    let pool = ownerPl.field.filter(c => c.type === 'ユニット' && !(t.excludeSelf && c === source));
    if (t.filter === 'notSleeping') pool = pool.filter(c => !c.sleeping);
    if (t.filter === 'damaged') pool = pool.filter(c => c.currentHp < c.hp);
    if (t.select === 'lowestHp') {
      const bonusHp = getAuraBonus(ownerPl).hp;
      pool = pool.filter(c => c.currentHp + bonusHp > 0);
      if (pool.length === 0) return [];
      const lowest = pool.reduce((a, b) => (a.currentHp + bonusHp <= b.currentHp + bonusHp ? a : b));
      return [{type: 'unit', card: lowest}];
    }
    if (pool.length === 0) return [];
    return [{type: 'unit', card: pool[Math.floor(Math.random() * pool.length)]}];
  }

  if (t.select === 'context') {
    // リスナー引数のユニット（相手召喚時など）
    return (target && target.card) ? [{type: 'unit', card: target.card}] : [];
  }
  if (t.select === 'contextFace') {
    // リスナー引数のプレイヤー（相手スペル使用時など）
    return (target && target.pl) ? [{type: 'face', pl: target.pl}] : [];
  }

  if (t.select === 'choose') {
    // 複数対象（c82）：選択済みリストも宣言の side/zone で検証する
    // （オンラインの細工ペイロードで自軍を対象にできないようにする）
    if ((t.count || 1) > 1) {
      const validMulti = (card) => {
        if (!card || card.type !== 'ユニット') return false;
        const inAlly = pl.field.includes(card);
        const inEnemy = opp.field.includes(card);
        return t.side === 'any' ? (inAlly || inEnemy)
          : t.side === 'ally' ? inAlly
          : inEnemy;
      };
      if (target && target.type === 'multi' && target.targets && target.targets.length > 0) {
        const seen = new Set();
        return target.targets
          .filter(x => x && validMulti(x.card) && !seen.has(x.card) && seen.add(x.card))
          .slice(0, t.count)
          .map(x => ({type: 'unit', card: x.card}));
      }
      if (target && target.card) return validMulti(target.card) ? [{type: 'unit', card: target.card}] : [];
      if (t.fallback === 'highestAtk') {
        return opp.field.filter(c => c.type === 'ユニット')
          .sort((a, b) => b.currentAtk - a.currentAtk)
          .slice(0, t.count).map(card => ({type: 'unit', card}));
      }
      return [];
    }
    // 登場したユニット自身を対象にする場合（c117レプラホーン等）。
    // 対象選択時点ではまだ場に出ていないため、実行時の source で解決する。
    if (target && target.type === 'self') {
      if (!source || source.type !== 'ユニット') return [];
      if (t.zone && t.zone !== 'unit' && t.zone !== 'unitOrShrine') return [];
      if (t.side === 'enemy') return [];
      if (t.excludeSelf) return [];
      if (!pl.field.includes(source)) return [];
      return [{type: 'unit', card: source}];
    }
    if (target && target.card && (target.card.type === 'ユニット' || target.card.type === '陣地')) {
      const zoneOk = t.zone === 'unitOrShrine' ? true
        : t.zone === 'shrine' ? target.card.type === '陣地'
        : target.card.type === 'ユニット';
      if (!zoneOk) return [];
      const inAlly = pl.field.includes(target.card);
      const inEnemy = opp.field.includes(target.card);
      const sideOk = t.side === 'any' ? (inAlly || inEnemy)
        : t.side === 'ally' ? inAlly
        : inEnemy;
      if (!sideOk) return [];
      if (t.excludeSelf && source && target.card === source) return [];
      if (t.nonTokenOnly && isTokenCard(target.card)) return [];
      return [{type: 'unit', card: target.card}];
    }
    if (target && (target.type === 'face' || target.type === 'ally')) {
      if (t.zone !== 'faceOrUnit' && t.zone !== 'face') return [];
      let facePl;
      if (target.type === 'ally') facePl = pl;
      else if (target.owner === 'player') facePl = G.player;
      else if (target.owner === 'enemy') facePl = G.enemy;
      else facePl = opp;
      const sideOk = t.side === 'any' ? true
        : t.side === 'ally' ? facePl === pl
        : facePl === opp;
      return sideOk ? [{type: 'face', pl: facePl}] : [];
    }
    // 対象が渡されなかった回復は従来通り自分を回復する
    if (effect.kind === 'heal') return [{type: 'face', pl}];
    // c38シャイターン：対象なしは従来通り相手本体へ
    if (t.fallback === 'face') return [{type: 'face', pl: opp}];
    return [];
  }

  return [];
}

// 現在のターンプレイヤー（オンラインGuest操作の適用中は反転済みで
// G.player=Guest・isPlayerTurn=true になっているため、この判定で一致する）
function currentTurnPlayer() {
  return G.isPlayerTurn ? G.player : G.enemy;
}

// バウンスで手札に戻すカードを作る。盤面状態（バフ・ダメージ・睡眠・
// 無効化・障壁消費・枠）はリセットし、素の定義／トークン定義に戻す。
// トークンは設定コストで再召喚できる（2026-12-13決定）。
function makeBouncedHandCard(unit) {
  const wasToken = isTokenCard(unit);
  const def = ALL_CARDS.find(c => c.id === unit.id);
  let base = null;
  if (def && (!wasToken || unit.id === 'c26')) {
    // 通常カード、およびグリフォン（c53が召喚する元カードのあるトークン）
    base = {...def};
  } else {
    // トークン定義をカード宣言から探す（豚・影・蛇の子など）
    for (const c of ALL_CARDS) {
      const eff = (c.effects || []).find(e => e.token && e.token.id === unit.id);
      if (eff) { base = {...eff.token}; break; }
    }
    if (!base && unit.id === 'tok_mid') {
      base = {id:'tok_mid', name:'フェアリー', cost:1, atk:1, hp:1, keyword:''};
    }
    if (unit.id === 'tok_c139') {
      // 亡者は墓地枚数で 1/1・2/2・3/3 と可変。盤面の姿のまま出し直す
      const x = unit.cost || unit.atk || 1;
      base = {id:'tok_c139', name:'亡者', cost:x, atk:unit.atk, hp:unit.hp, keyword:''};
    }
    if (!base && unit.id === 'tok_c78') {
      // キメラは可変（コスト＝ATK＝HP）。盤面の cost が素の値
      const x = unit.cost || 1;
      base = {id:'tok_c78', name:'キメラ', cost:x, atk:x, hp:x, keyword:''};
    }
    if (!base) {
      base = {id:unit.id, name:unit.name, cost:unit.cost, atk:unit.atk, hp:unit.hp,
        keyword:unit.keyword || ''};
    }
    base = {...base, type:'ユニット', trigger:'', effect:'', aiRole:''};
    // 定義漏れ防御：トークン定義に欠けた値は盤面ユニットの素の値で補う
    if (base.atk === undefined) base.atk = unit.atk ?? 0;
    if (base.hp === undefined) base.hp = unit.hp ?? 1;
    if (base.keyword === undefined) base.keyword = unit.keyword || '';
    delete base.effects;
  }
  if (base.cost === undefined && typeof TOKEN_COSTS !== 'undefined') {
    base.cost = TOKEN_COSTS[base.id] ?? 0;
  }
  const hand = {...base, uid: Math.random()};
  delete hand.armor; // 装甲は場を離れたら消える
  if (wasToken) hand._isToken = true;
  return hand;
}

function applyDeclaredEffect(pl, source, effect, target) {
  if (effect.condition) {
    if (effect.condition.deckBelow !== undefined && !(pl.deck.length < effect.condition.deckBelow)) return;
    if (effect.condition.graveyardAtLeast !== undefined && ensureGraveyard(pl).length < effect.condition.graveyardAtLeast) return;
    if (effect.condition.alliesAtLeast !== undefined &&
        pl.field.filter(c => c.type === 'ユニット' && c !== source).length < effect.condition.alliesAtLeast) return;
  }
  const opp = pl === G.player ? G.enemy : G.player;
  const targets = resolveDeclaredTargets(pl, source, effect, target);
  let logSuppressed = false;   // 障壁で無効化されたとき等、メインログを出さない
  let logTargetName = null;    // kind側で決まる {target}（手札カード等）
  let spawnedCount = 0;
  let logAmount = null;        // {amount}（対象依存のダメージ量など）
  let logHp = null;            // {hp}上書き（ウロボロス倍化後のHP）
  let swapBefore = null, swapAfter = null; // {beforeAtk} 等（c90鏡写し）
  // 全体ダメージは、破壊ゴーストと生存側フラッシュ／数字を同時に出すため
  // 対象ごとの演出をここでは出さず、効果解決後にバッチへ集約する。
  const aoeDamageEntries = isAoeDamageEffect(effect)
    ? captureAoeDamagePresentation(targets) : null;
  targets.forEach(tgt => {
    switch (effect.kind) {
      case 'damage': {
        // amountFrom:'targetAtk' は対象のATK（オーラ込み）と同値（c71ダモクレスの剣）
        let dmgAmount = effect.amount;
        if (effect.amountFrom === 'targetAtk' && tgt && tgt.type === 'unit') {
          const ownerPl = G.player.field.includes(tgt.card) ? G.player : G.enemy;
          dmgAmount = tgt.card.currentAtk + getAuraBonus(ownerPl).atk;
          logAmount = dmgAmount;
          if (dmgAmount <= 0) {
            if (effect.logZero) addLog(effect.logZero, null);
            logSuppressed = true;
            break;
          }
        }
        if (effect.direct && tgt && tgt.type === 'unit') {
          // 直接HPを減らす経路（被ダメ時リスナーを再誘発しない。c74メガイラ）
          if (checkShield(tgt.card)) {
            if (effect.shieldLog) addLog(effect.shieldLog, effect.logClass || 'damage');
            logSuppressed = true;
          } else {
            tgt.card.currentHp -= cappedUnitDamage(tgt.card, dmgAmount);
            cleanDeadUnits();
          }
        }
        else if (tgt && tgt.type === 'unit') dealDamageToUnit(tgt.card, dmgAmount, { suppressAnim: !!aoeDamageEntries });
        else if (tgt && tgt.type === 'face') dealDamage(tgt.pl, dmgAmount);
        break;
      }
      case 'heal':
        if (tgt && tgt.type === 'unit') {
          tgt.card.currentHp = Math.min(tgt.card.hp, tgt.card.currentHp + effect.amount);
          if (!effect.quiet && !(effect.target && effect.target.select === 'all')) {
            addLog(`「${tgt.card.name}」${effect.amount}点回復`, 'heal');
          }
        } else if (tgt && tgt.type === 'face') {
          applyHeal(tgt.pl, effect.amount, null);
        }
        break;
      case 'draw':
        if (effect.pop) {
          // デッキ末尾から引く従来経路（c95マーリン。デッキ切れ・手札上限の処理なし）
          if (pl.deck.length > 0) pl.hand.push(pl.deck.pop());
          else logSuppressed = true;
        } else {
          for (let i = 0; i < (effect.amount || 1); i++) drawCard(pl);
        }
        break;
      case 'buff':
        if (tgt && tgt.type === 'unit') {
          // 仕様決定（判断2）：バフは最大HPも増やす
          tgt.card.currentAtk += effect.atk || 0;
          tgt.card.currentHp += effect.hp || 0;
          tgt.card.hp += effect.hp || 0;
          if (effect.anim) animBuff(tgt.card);
        }
        break;
      case 'grantArmor':
        // 装甲付与（c117レプラホーン）：バフ扱いなので障壁は剥がれない。
        // 重ねがけで累積し、場を離れる／無効化されると消える。
        if (tgt && tgt.type === 'unit') {
          tgt.card.armor = (tgt.card.armor || 0) + (effect.amount || 0);
          logAmount = unitArmor(tgt.card); // ログは元＋付与の合計で表示
          if (effect.anim) animBuff(tgt.card);
        }
        break;
      case 'growOnCost':
        // 育つユニット（c121ティターニア）：味方場入り時に自身へ永続バフ。
        // 発火条件（設定コスト等）は allyEnter リスナー側で判定済み。
        if (source && source.type === 'ユニット' && pl.field.includes(source) &&
            !isEffectNullified(source)) {
          source.currentAtk += effect.atk || 0;
          source.currentHp += effect.hp || 0;
          source.hp += effect.hp || 0; // バフは最大HPも増やす（既存慣行）
          if (typeof animBuff === 'function') animBuff(source);
        }
        break;
      case 'debuff':
        if (tgt && tgt.type === 'unit') applyDebuffToUnit(tgt.card, effect.atk || 0, effect.hp || 0);
        break;
      case 'summon':
        if (effect.token) {
          const count = effect.count || 1;
          // copyOf: 既存カード定義のコピーを召喚（c53グリフォン）
          // トークンコストは定義の cost をそのまま持たせる（将来のバウンス出し直し用）。
          // copyOf（c53グリフォン）は元カードのコストをそのまま持つ
          const tpl = effect.token.copyOf
            ? {...ALL_CARDS.find(c => c.id === effect.token.copyOf)}
            : {...effect.token, type: 'ユニット', trigger: '', effect: '', aiRole: ''};
          // 墓地枚数でトークンが強くなる宣言（c139ネクロポリス）。
          // 判定は召喚時点の持ち主の墓地総枚数。大きい段階を優先する。
          if (Array.isArray(effect.tokenTiers)) {
            const graveCount = ensureGraveyard(pl).length;
            const tier = [...effect.tokenTiers]
              .sort((a, b) => (b.graveyardAtLeast || 0) - (a.graveyardAtLeast || 0))
              .find(t => graveCount >= (t.graveyardAtLeast || 0));
            if (tier) {
              tpl.atk = tier.atk; tpl.hp = tier.hp;
              if (tier.cost !== undefined) tpl.cost = tier.cost;
              if (tier.keyword !== undefined) tpl.keyword = tier.keyword;
            }
          }
          if (tpl.cost === undefined) tpl.cost = 0;
          // 死亡時トークンは、破壊された元ユニットの枠を優先する。
          // 破壊処理の途中（元ユニットがまだ場の配列に残っている経路）でも
          // その枠を空きとして扱い、満杯でも置き換えとして1体だけ出せる。
          const deathCtx = effect.trigger === 'deathrattle'
            ? [..._deathrattleStack].reverse().find(ctx => ctx.unit === source && ctx.pl === pl)
            : null;
          for (let i = 0; i < count; i++) {
            const useReplacement = !!(deathCtx && !deathCtx.replacementUsed);
            const dyingStillOnField = !!(useReplacement && pl.field.includes(deathCtx.unit));
            if (pl.field.length >= 5 && !dyingStillOnField) break;
            const spawned = spawnToken(pl, tpl,
              useReplacement ? deathCtx.slot : undefined,
              { ignoreSlotOf: useReplacement ? deathCtx.unit : null,
                allowDyingReplacement: dyingStillOnField });
            if (!spawned) break;
            // 召喚個体へのキーワード付与（c53黄金洞の速攻）。個体のみで、
            // バウンス再召喚は素の定義に戻るため付与は持ち越さない。
            if (effect.grantKeyword &&
                !(spawned.keyword || '').includes(effect.grantKeyword)) {
              spawned.keyword = spawned.keyword
                ? `${spawned.keyword}・${effect.grantKeyword}` : effect.grantKeyword;
              if (effect.grantKeyword === '速攻') spawned.sleeping = false;
            }
            spawnedCount++;
            if (useReplacement) deathCtx.replacementUsed = true;
          }
          if (effect.logBurned && spawnedCount < count) {
            addLog(effect.logBurned.replace('{burned}', count - spawnedCount), 'damage');
          }
        }
        break;
      case 'destroy':
        if (tgt && tgt.card) {
          if (checkShield(tgt.card)) break;
          const ownerPl = G.player.field.includes(tgt.card) ? G.player
            : G.enemy.field.includes(tgt.card) ? G.enemy : null;
          if (ownerPl) {
            const idx = ownerPl.field.indexOf(tgt.card);
            if (idx >= 0) {
              onCardLeaveField(ownerPl, tgt.card.uid);
              sendToGraveyard(ownerPl, tgt.card);
              triggerDeathrattle(tgt.card, ownerPl);
              ownerPl.field.splice(idx, 1);
              addLog(`「${tgt.card.name}」を${tgt.card.type === '陣地' ? '破壊' : '除去'}`, 'damage');
              renderHand();
            }
          }
        }
        break;
      case 'addTokenToHand':
        if (effect.token) {
          pl.hand.push({...effect.token, type: 'ユニット', trigger: '', effect: '', aiRole: '', _isToken: true, uid: Math.random()});
        }
        break;
      case 'addCardToHand': {
        // ポルターガイスト死亡時等：通常カード1枚を手札に加える。
        // 手札上限ならバーン（墓地へ）。デッキ枚数制限は超えてよい。
        const def = ALL_CARDS.find(c => c.id === effect.cardId);
        if (!def) { logSuppressed = true; break; }
        if (pl.hand.length >= 7) {
          sendToGraveyard(pl, def);
          addLog(`手札上限のため「${def.name}」を手札に加えられなかった`, 'damage');
          logSuppressed = true;
        } else {
          pl.hand.push({...def, uid: Math.random()});
          if (pl === G.player) renderHand();
        }
        break;
      }
      case 'discardRandom': {
        const n = Math.min(effect.amount || 1, opp.hand.length);
        for (let i = 0; i < n; i++) {
          const idx = Math.floor(Math.random() * opp.hand.length);
          const discarded = opp.hand.splice(idx, 1)[0];
          sendToGraveyard(opp, discarded);
          addLog(`${source.name}登場時：「${actorLabel(opp)}」の手札「${discarded.name}」を破棄`, 'damage');
        }
        if (n === 0) addLog(`${source.name}登場時：相手の手札がなかった`, 'damage');
        break;
      }
      case 'wake':
        if (source) { source.sleeping = false; source.sleepSkipEot = 0; }
        break;
      case 'sigilUses':
        pl.sigilMaxUse = effect.amount;
        break;
      case 'sigilBonusUse':
        // オースティン：このターンの上限+1（複数体で累積、ターン開始でリセット）
        pl.sigilBonusUses = (pl.sigilBonusUses || 0) + (effect.amount || 1);
        break;
      case 'gainMana':
        // コイン（後攻補正）：このターンだけ使えるマナを増やす
        pl.mana += effect.amount || 1;
        break;
      case 'doubleHp': {
        // ウロボロス：現在HPを倍にする（上限cap）。回復ではないので
        // applyHeal経由にせず、回復時リスナーも発火しない。
        // 回復上限(maxHp)は倍化後のHPまで引き上げ、倍化後に回復しても
        // HPが減らないようにする（元の上限25未満には下げない）。
        const cap = effect.cap || 50;
        pl.hp = Math.min(cap, pl.hp * 2);
        pl.maxHp = Math.min(cap, Math.max(pl.maxHp, pl.hp));
        logHp = pl.hp;
        break;
      }
      case 'upkeep': {
        // マナシールド維持費：ターン開始時（マナ回復後）に支払う。
        // 払えなければその陣地は破壊され墓地へ。
        const cost = effect.amount || 1;
        if (pl.mana >= cost) {
          pl.mana -= cost;
          addLog(`${source ? source.name : '陣地'}維持費：マナを${cost}消費した`, null);
        } else if (source) {
          const idx = pl.field.findIndex(c => c.uid === source.uid);
          if (idx >= 0) {
            onCardLeaveField(pl, source.uid);
            sendToGraveyard(pl, source);
            pl.field.splice(idx, 1);
            addLog(`${source.name}：維持費を払えず破壊された`, 'damage');
          }
        }
        logSuppressed = true;
        break;
      }
      case 'maxMana':
        if (pl.maxMana < 10) {
          pl.maxMana += effect.amount || 1;
          addLog(`${actorLabel(pl)}：オドの還元：最大マナが${pl.maxMana}になった`, 'heal');
        } else {
          addLog('オドの還元：最大マナはすでに10です', null);
        }
        break;
      case 'sleep':
        if (tgt && tgt.type === 'unit') {
          // 睡眠無効オーラ下では睡眠にならず、攻撃済み扱いも付かない。
          // 障壁より先に判定するので障壁も剥がれない（無駄撃ちになるだけ）。
          if (isSleepImmuneUnit(tgt.card)) {
            addLog(`「${tgt.card.name}」は睡眠にならなかった`, 'important');
            logSuppressed = true;
            break;
          }
          if (checkShield(tgt.card)) { logSuppressed = true; break; }
          tgt.card.sleeping = true;
          // 攻撃済み扱いを付ける。すでに攻撃して付いていた場合は
          // sleepAttacked を立てない（オーラで起きても再攻撃できない）
          if (!tgt.card.hasAttacked) {
            tgt.card.hasAttacked = true;
            tgt.card.sleepAttacked = true;
          }
          if (effect.sleepUntil === 'nextOwnerTurnEnd') {
            // バンシー：対象の持ち主の「次のターン終了時」まで持続。
            // 持ち主のターン中に付いた場合は、そのターン終了時の解除を1回スキップする。
            // 持ち主でない側のターン中に付いた場合は、次に来る持ち主ターン終了時で解除。
            const ownerPl = G.player.field.includes(tgt.card) ? G.player : G.enemy;
            const skip = ownerPl === currentTurnPlayer() ? 1 : 0;
            tgt.card.sleepSkipEot = Math.max(tgt.card.sleepSkipEot || 0, skip);
          }
          if (effect.logPerTarget) {
            addLog(effect.logPerTarget.replace('{target}', tgt.card.name), effect.logClass || 'damage');
            logSuppressed = true; // メインログは出さない
          }
        }
        break;
      case 'reduceHighestHandCost': {
        if (pl.hand.length === 0) { logSuppressed = true; break; }
        const maxCost = Math.max(...pl.hand.map(c => c.cost));
        const handTarget = pl.hand.find(c => c.cost === maxCost);
        handTarget.cost = Math.max(0, handTarget.cost - (effect.amount || 0));
        logTargetName = handTarget.name;
        if (pl === G.player) renderHand();
        break;
      }
      case 'swapSelfStats': {
        if (!source) { logSuppressed = true; break; }
        const tmpAtk = source.currentAtk;
        source.currentAtk = source.currentHp;
        source.currentHp = tmpAtk;
        source.hp = source.currentHp; // 基準HPも同期（最大HPとして扱う）
        break;
      }
      // ===== ここから特殊効果kind（移行第四弾）=====
      // 型に収まらない効果は、カード定義の宣言からこのkind群を呼ぶ形に集約する。
      // 処理順・ログ・障壁の扱いは個別処理時代のまま。
      case 'destroyAll': {
        // 全体破壊（c52ラグナロク scope:'units' / c86ハルマゲドン scope:'unitsAndShrines'）
        // 障壁持ちは残る。死亡時トークンは残る（仕様決定）
        const allPUnits = G.player.field.filter(c => c.type === 'ユニット');
        const allEUnits = G.enemy.field.filter(c => c.type === 'ユニット');
        const deadP = allPUnits.filter(u => !checkShield(u));
        const deadE = allEUnits.filter(u => !checkShield(u));
        deadP.forEach(u => { onCardLeaveField(G.player, u.uid); sendToGraveyard(G.player, u); triggerDeathrattle(u, G.player); });
        deadE.forEach(u => { onCardLeaveField(G.enemy, u.uid); sendToGraveyard(G.enemy, u); triggerDeathrattle(u, G.enemy); });
        if (effect.scope === 'unitsAndShrines') {
          const pShrines = G.player.field.filter(c => c.type === '陣地');
          const eShrines = G.enemy.field.filter(c => c.type === '陣地');
          pShrines.forEach(s => { onCardLeaveField(G.player, s.uid); sendToGraveyard(G.player, s); });
          eShrines.forEach(s => { onCardLeaveField(G.enemy, s.uid); sendToGraveyard(G.enemy, s); });
          G.player.field = G.player.field.filter(c => c.type !== '陣地' && !deadP.includes(c));
          G.enemy.field  = G.enemy.field.filter(c => c.type !== '陣地' && !deadE.includes(c));
          renderHand(); // 魔力の源泉などが消えた場合コスト更新
        } else {
          G.player.field = G.player.field.filter(c => c.type !== 'ユニット' || !deadP.includes(c));
          G.enemy.field  = G.enemy.field.filter(c => c.type !== 'ユニット' || !deadE.includes(c));
        }
        break;
      }
      case 'chainDamage': {
        // 連続ダメージ（c72蒼波 1点×3 / c81メイルシュトローム 2点×4）
        // 最もHPが低い敵ユニットを狙い、倒すたびに次へ移る。障壁は1回分を吸収
        let remaining = effect.times || 1;
        if (effect.logStart) addLog(effect.logStart, effect.logClass || 'damage');
        while (remaining > 0) {
          const hpBonus = getAuraBonus(opp).hp;
          const chainTargets = opp.field.filter(c => c.type === 'ユニット');
          if (chainTargets.length === 0) break;
          const ct = chainTargets.reduce((a, b) => a.currentHp <= b.currentHp ? a : b);
          if (ct.keyword && ct.keyword.includes('障壁') && !ct.shieldBroken) {
            checkShield(ct);
            remaining--;
            if (effect.logShield) addLog(effect.logShield.replace('{target}', ct.name), effect.logClass || 'damage');
          } else {
            ct.currentHp -= cappedUnitDamage(ct, effect.amount);
            remaining--;
            if (effect.logHit) addLog(effect.logHit.replace('{target}', ct.name).replace('{remaining}', remaining), effect.logClass || 'damage');
            if (ct.currentHp + hpBonus <= 0) {
              onCardLeaveField(opp, ct.uid);
              sendToGraveyard(opp, ct);
              triggerDeathrattle(ct, opp);
              opp.field = opp.field.filter(c => c !== ct);
              if (effect.logKill) addLog(effect.logKill.replace('{target}', ct.name), effect.logClass || 'damage');
            }
          }
        }
        break;
      }
      case 'randomPings': {
        // ヒュドラ：相手プレイヤーと敵ユニットからランダムに選び
        // 1ダメージを count 回繰り返す。1回ごとにその時点の場から
        // 選び直す（途中で倒れたユニットは候補から外れ、死亡時効果で
        // 出たトークンも候補に入る）。障壁は1回分を吸収し、装甲・
        // 上限・2以下無効・マナシールドは通常どおり働く。
        // 演出は連続ダメージ（蒼波等）に倣い、1回ごとにログと
        // ダメージフラッシュ（dealDamageToUnit 内）で順に見せる。
        if (effect.logStart) addLog(effect.logStart, effect.logClass || 'damage');
        let pings = effect.count || 1;
        while (pings > 0 && !G.gameOver) {
          const pingTargets = [null, ...opp.field.filter(c => c.type === 'ユニット')];
          const picked = pingTargets[Math.floor(Math.random() * pingTargets.length)];
          pings--;
          if (picked === null) {
            addLog(`ヒュドラの頭：相手プレイヤーへ（残${pings}回）`, effect.logClass || 'damage');
            dealDamage(opp, effect.amount || 1);
          } else {
            addLog(`ヒュドラの頭：「${picked.name}」へ（残${pings}回）`, effect.logClass || 'damage');
            dealDamageToUnit(picked, effect.amount || 1);
          }
          cleanDeadUnits();
          checkHp(opp);
        }
        break;
      }
      case 'damageThenDestroy': {
        // c80アヌビスの天秤：1点ダメージ（障壁を剥がす）→障壁の有無に関わらず破壊
        if (tgt && tgt.type === 'unit') {
          const dt = tgt.card;
          if (dt.keyword && dt.keyword.includes('障壁') && !dt.shieldBroken) {
            checkShield(dt);
            addLog(`「${dt.name}」の障壁がアヌビスの天秤を吸収`, 'damage');
          } else {
            const dtDmg = cappedUnitDamage(dt, effect.amount || 1);
            dt.currentHp -= dtDmg;
            addLog(`「${dt.name}」に${dtDmg}点ダメージ`, 'damage');
          }
          const ownerDt = G.enemy.field.includes(dt) ? G.enemy : G.player;
          onCardLeaveField(ownerDt, dt.uid);
          sendToGraveyard(ownerDt, dt);
          triggerDeathrattle(dt, ownerDt);
          ownerDt.field = ownerDt.field.filter(c => c !== dt);
          addLog(`「${dt.name}」を破壊`, 'damage');
          renderAll();
        }
        break;
      }
      case 'destroyTransform': {
        // c78生命の冒涜：ユニット破壊→破壊先の場にキメラトークン召喚
        if (tgt && tgt.type === 'unit') {
          const targetUnit = tgt.card;
          const targetOwner = G.player.field.includes(targetUnit) ? G.player : G.enemy;
          if (checkShield(targetUnit)) { logSuppressed = true; break; }
          const x = Math.ceil(targetUnit.cost / 2);
          addLog(`「${targetUnit.name}」を破壊`, 'damage');
          // キメラ化：元のカードは墓地に行かない。キメラが破壊されればキメラとして墓地へ
          onCardLeaveField(targetOwner, targetUnit.uid);
          triggerDeathrattle(targetUnit, targetOwner);
          targetOwner.field = targetOwner.field.filter(c => c !== targetUnit);
          if (targetOwner.field.length < 5) {
            const chimera = {
              id: 'tok_c78', uid: Math.random(), name: 'キメラ',
              type: 'ユニット', cost: x, atk: x, hp: x,
              currentAtk: x, currentHp: x, keyword: '', trigger: '', effect: '', aiRole: '',
              sleeping: true, hasAttacked: false, armor: 0 // 仕様決定：他のトークンと同じく召喚酔いあり。装甲は持ち越さない
            };
            assignFieldSlot(targetOwner, chimera, targetUnit._slot); // 元の枠優先（死亡時トークンが先に埋めたら空き枠へ）
            // 黄泉返りの帰還スケジュールは変化後の姿に引き継ぐ
            if (targetUnit._reviveOwner) chimera._reviveOwner = targetUnit._reviveOwner;
            targetOwner.field.push(chimera);
            wakeAlliesUnderSleepImmunity(targetOwner); // 睡眠無効オーラ下なら召喚酔いなし
            triggerAllyEnter(targetOwner, chimera); // 味方場入り（キメラのコストが1ならティターニアが育つ）
            addLog(`${actorLabel(targetOwner)}の場に${x}/${x}キメラ召喚`, 'important');
          }
          renderAll();
        }
        break;
      }
      case 'steal': {
        // c99結束を破壊する話術：相手ユニット1体を自分の場に移し睡眠付与
        let stealTarget = (tgt && tgt.type === 'unit') ? tgt.card : null;
        if (!stealTarget) {
          const candidates = opp.field.filter(c => c.type === 'ユニット');
          if (candidates.length > 0) {
            stealTarget = candidates.reduce((a, b) => (a.currentAtk >= b.currentAtk ? a : b));
          }
        }
        if (stealTarget) {
          if (checkShield(stealTarget)) { logSuppressed = true; break; }
          if (pl.field.length >= 5) {
            addLog('結束を破壊する話術：自分の場が満員のため移動できなかった', 'damage');
            logSuppressed = true;
            break;
          }
          const stealIdx = opp.field.indexOf(stealTarget);
          if (stealIdx < 0) { logSuppressed = true; break; }
          onCardLeaveField(opp, stealTarget.uid);
          opp.field.splice(stealIdx, 1);
          // 奪取先に睡眠無効オーラがあれば睡眠は付かない（攻撃済み扱いは付く）
          stealTarget.sleeping = !hasSleepImmunity(pl);
          stealTarget.sleepSkipEot = 0;
          stealTarget.hasAttacked = true;
          stealTarget.sleepAttacked = false; // 奪取の攻撃済みはオーラでも解除しない
          stealTarget.uid = Math.random(); // UIDを更新
          pl.field.push(stealTarget);
          onCardEnterField(pl, stealTarget, { skipConditionalKeywords: true }); // 奪取では条件キーワードを再判定しない
          triggerAllyEnter(pl, stealTarget); // 奪取先の場に出たものとして数える
          addLog(`「${stealTarget.name}」を奪取！自分の場に移した${stealTarget.sleeping ? '（睡眠）' : ''}`, 'important');
          renderAll();
        }
        break;
      }
      case 'bounce': {
        // c106カリュブディス（敵）／c107風袋の開放（味方・敵どちらでも）：
        // ユニット1体を持ち主の手札に戻す。障壁で無効化され障壁も剥がれる
        // （味方の障壁持ちを対象にした場合も同じ。2026-12-15決定）。
        // 死亡時効果は発動しない。盤面状態はリセットされ、
        // トークンも手札に戻って設定コストで再召喚できる。
        // 所有者の手札が上限（7枚）なら、既存の手札追加処理に合わせてバーンされる。
        if (tgt && tgt.card && (tgt.card.type === 'ユニット' || tgt.card.type === '陣地')) {
          const targetUnit = tgt.card;
          const ownerPl = G.player.field.includes(targetUnit) ? G.player
            : G.enemy.field.includes(targetUnit) ? G.enemy : null;
          if (!ownerPl) { logSuppressed = true; break; }
          if (checkShield(targetUnit)) { logSuppressed = true; break; }
          const idx = ownerPl.field.indexOf(targetUnit);
          if (idx < 0) { logSuppressed = true; break; }
          onCardLeaveField(ownerPl, targetUnit.uid);
          ownerPl.field.splice(idx, 1);
          const handCard = makeBouncedHandCard(targetUnit);
          if (ownerPl.hand.length >= 7) {
            sendToGraveyard(ownerPl, handCard);
            addLog(`「${targetUnit.name}」は手札に戻ろうとしたが、手札上限のためバーンされた`, 'damage');
          } else {
            ownerPl.hand.push(handCard);
            addLog(`「${targetUnit.name}」を所有者の手札に戻した`, 'damage');
          }
          logSuppressed = true;
          renderAll();
        }
        break;
      }
      case 'bounceAll': {
        // c108大洪水：全てのユニットを持ち主の手札に戻す（c52ラグナロクの対）。
        // 陣地は残る。障壁持ちは味方・敵とも無効化されて場に残り、障壁だけ剥がれる。
        // 死亡時効果は発動しない。トークンも戻って設定コストで再召喚できる。
        // 戻す順序は「使用者側のユニット→相手側のユニット」、各陣営内は場の並び順
        // （手札上限でバーンされる対象が決定的になる。2026-12-15決定）。
        [pl, opp].forEach(ownerPl => {
          const units = ownerPl.field.filter(c => c.type === 'ユニット');
          units.forEach(unit => {
            if (checkShield(unit)) return; // 障壁で無効化、場に残る
            onCardLeaveField(ownerPl, unit.uid);
            ownerPl.field = ownerPl.field.filter(c => c !== unit);
            const handCard = makeBouncedHandCard(unit);
            if (ownerPl.hand.length >= 7) {
              sendToGraveyard(ownerPl, handCard);
              addLog(`「${unit.name}」は手札に戻ろうとしたが、手札上限のためバーンされた`, 'damage');
            } else {
              ownerPl.hand.push(handCard);
              addLog(`「${unit.name}」を所有者の手札に戻した`, 'damage');
            }
          });
        });
        renderAll();
        break;
      }
      case 'drawThenDiscard': {
        // c62ジャーンの書：2ドローして1枚捨てる（プレイヤーは選択UI、AIは自動）
        for (let i = 0; i < (effect.amount || 2); i++) drawCard(pl);
        addLog(`${effect.amount || 2}枚ドロー`, 'important');
        if (pl === G.player && G._applyingGuestAction) {
          // HostがGuest操作を適用中：捨てる選択はGuest側で行い、discardアクションで届く
          addLog('相手が捨てるカードを選んでいます', null);
        } else if (pl === G.player) {
          G.discardMode = true;
          G.phase = 'discard';
          addLog('捨てるカードを選んでください', null);
        } else if (pl.hand.length > 0) {
          const discardIdx = pl.hand.reduce((mi, c, i) => c.cost < pl.hand[mi].cost ? i : mi, 0);
          addLog(`AI：「${pl.hand[discardIdx].name}」を捨てた`, 'damage');
          sendToGraveyard(pl, pl.hand.splice(discardIdx, 1)[0]);
        }
        break;
      }
      case 'conditionalKeywords': {
        // ヴリコラカス：場入り時（onCardEnterField）に判定・付与済み。
        // 登場時効果として宣言しているが、ここでは何もしない
        // （蘇生時は登場時効果が発動しないため、判定は場入り側で行う）。
        break;
      }
      case 'nullify': {
        // c73リリス full:true（完全無効化）/ c97サキュバス（キーワードのみ）/
        // c134ナアマ effectOnly:true（効果のみ。キーワード・装甲は残る）
        if (tgt && tgt.type === 'unit') {
          if (checkShield(tgt.card)) { logSuppressed = true; break; }
          if (effect.full) applyNullify(tgt.card);
          else if (effect.effectOnly) applyEffectNullify(tgt.card);
          // キーワードのみ無効化：付与装甲に加え、元からの装甲も消える
          else { tgt.card.keyword = ''; tgt.card.armor = 0; tgt.card._condKwApplied = false; tgt.card.keywordNullified = true; }
        }
        break;
      }
      case 'swapStats': {
        // c90鏡写し：対象ユニットのATKとHPを入れ替える（現在値ベース）
        // 相手ユニット対象はマイナス効果として障壁で無効化、自軍対象はバフとして素通り
        if (tgt && tgt.type === 'unit' && opp.field.includes(tgt.card) && checkShield(tgt.card)) {
          logSuppressed = true;
          break;
        }
        if (tgt && tgt.type === 'unit') {
          swapBefore = { atk: tgt.card.currentAtk, hp: tgt.card.currentHp };
          tgt.card.currentAtk = swapBefore.hp;
          tgt.card.currentHp = swapBefore.atk;
          swapAfter = { atk: tgt.card.currentAtk, hp: tgt.card.currentHp };
        }
        break;
      }
      case 'copyToHand': {
        // c101エコー：自分の他のユニットの素のカードのコピーを手札に加える。
        // バフ・ダメージ・睡眠・無効化等の盤面状態は写さず、定義から新規作成する
        if (tgt && tgt.type === 'unit' && !isTokenCard(tgt.card)) {
          const def = ALL_CARDS.find(c => c.id === tgt.card.id);
          if (!def) { logSuppressed = true; break; }
          if (pl.hand.length >= 7) {
            sendToGraveyard(pl, def);
            addLog(`エコー：手札上限のため「${def.name}」のコピーがバーンされた`, 'damage');
            logSuppressed = true;
            break;
          }
          pl.hand.push({...def, uid: Math.random()});
          addLog(`エコー：「${def.name}」のコピーを手札に加えた`, 'important');
          logSuppressed = true;
          if (pl === G.player) renderHand();
        }
        break;
      }
      case 'transform': {
        // c102キルケーの薬：敵ユニットを2/3の豚に変える。
        // 死亡時効果は発動せず、キーワード・効果・バフ・リスナーは消える。障壁で無効化
        if (tgt && tgt.type === 'unit') {
          const targetUnit = tgt.card;
          const targetOwner = G.player.field.includes(targetUnit) ? G.player : G.enemy;
          if (checkShield(targetUnit)) { logSuppressed = true; break; }
          const idx = targetOwner.field.indexOf(targetUnit);
          if (idx < 0) { logSuppressed = true; break; }
          // 豚化：元のカードは墓地に行かない。豚が破壊されれば豚として墓地へ
          onCardLeaveField(targetOwner, targetUnit.uid);
          const pig = {
            id: (effect.token && effect.token.id) || 'tok_c102',
            uid: Math.random(),
            name: (effect.token && effect.token.name) || '豚',
            type: 'ユニット',
            cost: (effect.token && effect.token.cost) || 2,
            atk: effect.atk || 2, hp: effect.hp || 3,
            currentAtk: effect.atk || 2, currentHp: effect.hp || 3,
            keyword: '', trigger: '', effect: '', aiRole: '',
            sleeping: false, hasAttacked: false, shieldBroken: false,
            tempBuffs: [], _isToken: true, armor: 0, // 装甲は持ち越さない
          };
          pig._slot = targetUnit._slot; // 元の枠を引き継ぐ
          // 黄泉返りの帰還スケジュールは変化後の姿に引き継ぐ
          if (targetUnit._reviveOwner) pig._reviveOwner = targetUnit._reviveOwner;
          targetOwner.field.splice(idx, 1, pig);
          addLog(`「${targetUnit.name}」は${pig.atk}/${pig.hp}の豚に変えられた`, 'damage');
          logSuppressed = true;
          renderAll();
        }
        break;
      }
      case 'search': {
        // c103アリアドネの糸 / c104パンドラの箱：デッキから条件に合うユニットを選ぶ
        const candidates = searchCandidates(pl, effect);
        if (candidates.length === 0) { logSuppressed = true; break; }
        if (pl === G.player && G._applyingGuestAction) {
          // HostがGuest操作を適用中：選択はGuest側で行い、search-choiceで届く。
          // Host側で検証できるよう、期待するフィルタを控えておく
          G._pendingSearch = { kind: 'search', filter: {...effect.filter} };
          addLog('相手がデッキからカードを選んでいます', null);
        } else if (pl === G.player) {
          G.phase = 'search';
          G.searchMode = { effect, sourceName: source ? source.name : '' };
          showSearchModal(effect, source ? source.name : '');
        } else {
          const pick = (typeof aiChooseSearchCard === 'function')
            ? aiChooseSearchCard(pl, opp, candidates, effect)
            : candidates[0];
          if (pick) resolveSearchPick(pl, effect, pick);
        }
        logSuppressed = true;
        break;
      }
      case 'lookTop': {
        // c113フギン：デッキの上4枚を見て1枚選んで手札へ、残りは下へ
        const amount = effect.amount || 4;
        const candidates = pl.deck.slice(0, amount);
        if (candidates.length === 0) { logSuppressed = true; break; }
        if (pl === G.player && G._applyingGuestAction) {
          G._pendingSearch = { kind: 'lookTop', amount };
          addLog('相手がデッキの上からカードを選んでいます', null);
        } else if (pl === G.player) {
          G.phase = 'search';
          G.searchMode = { effect, sourceName: source ? source.name : '' };
          showSearchModal(effect, source ? source.name : '');
        } else {
          const pick = (typeof aiChooseSearchCard === 'function')
            ? aiChooseSearchCard(pl, opp, candidates, effect)
            : candidates[0];
          if (pick) resolveLookTopPick(pl, amount, pick);
        }
        logSuppressed = true;
        break;
      }
      case 'recoverSpell': {
        // c114ムニン：自分の墓地のスペル1枚を選んで手札へ（コイン含む）
        const candidates = graveyardSpells(pl);
        if (candidates.length === 0) { logSuppressed = true; break; }
        if (pl === G.player && G._applyingGuestAction) {
          G._pendingSearch = { kind: 'recoverSpell' };
          addLog('相手が墓地からスペルを選んでいます', null);
        } else if (pl === G.player) {
          G.phase = 'search';
          G.searchMode = { effect, sourceName: source ? source.name : '' };
          showSearchModal(effect, source ? source.name : '');
        } else {
          const pick = (typeof aiChooseSearchCard === 'function')
            ? aiChooseSearchCard(pl, opp, candidates, effect)
            : candidates[0];
          if (pick) recoverSpellFromGraveyard(pl, pick);
        }
        logSuppressed = true;
        break;
      }
      case 'recoverUnit': {
        // c136カロン：自分の墓地のユニット1枚を選んで手札へ（トークン含む）。
        // 墓地にユニットがなければ通常召喚のまま何もしない。
        const candidates = graveyardUnits(pl);
        if (candidates.length === 0) { logSuppressed = true; break; }
        if (pl === G.player && G._applyingGuestAction) {
          G._pendingSearch = { kind: 'recoverUnit' };
          addLog('相手が墓地からユニットを選んでいます', null);
        } else if (pl === G.player) {
          G.phase = 'search';
          G.searchMode = { effect, sourceName: source ? source.name : '' };
          showSearchModal(effect, source ? source.name : '');
        } else {
          const pick = (typeof aiChooseSearchCard === 'function')
            ? aiChooseSearchCard(pl, opp, candidates, effect)
            : candidates[0];
          if (pick) recoverFromGraveyard(pl, pick);
        }
        logSuppressed = true;
        break;
      }
      case 'reviveMulti': {
        // c140アズラエル：墓地15枚以上（condition判定済み）で墓地のユニット
        // 最大count体を選んで場に出す。速攻付与・破壊スケジュールなし。
        // 盤面の空き枠が足りなければ出せる分だけ。候補なし・満杯なら通常召喚。
        const candidates = graveyardUnits(pl);
        const maxCount = Math.min(effect.count || 2, FIELD_SLOTS - pl.field.length);
        if (candidates.length === 0 || maxCount <= 0) { logSuppressed = true; break; }
        if (pl === G.player && G._applyingGuestAction) {
          G._pendingSearch = { kind: 'reviveMulti', count: maxCount };
          addLog('相手が墓地からユニットを選んでいます', null);
        } else if (pl === G.player) {
          G.phase = 'search';
          G.searchMode = { effect, sourceName: source ? source.name : '', maxCount };
          showSearchModal(effect, source ? source.name : '');
        } else {
          const picks = (typeof aiChooseReviveCards === 'function')
            ? aiChooseReviveCards(pl, opp, candidates, maxCount)
            : candidates.slice(0, maxCount);
          picks.forEach(pick => reviveUnitFromGraveyard(pl, pick, undefined,
            { grantHaste: false, returnAtOppEot: false }));
        }
        logSuppressed = true;
        break;
      }
      case 'discardDestroyExact': {
        // c122崩壊の波動：手札を1枚捨て、捨てたカードの設定コストと
        // 合計コストが完全一致する場のカード（両盤面・ユニットと陣地・
        // 枚数無制限）を破壊する。選択は target（捨て札＋対象リスト）で渡る。
        const discardCard = target && target.discardCard;
        const targetCards = (target && target.targets)
          ? target.targets.map(t => t && t.card).filter(Boolean) : [];
        if (!waveSelectionValid(pl, discardCard, targetCards)) {
          logSuppressed = true; break;
        }
        // まず捨て札を墓地へ
        pl.hand.splice(pl.hand.indexOf(discardCard), 1);
        sendToGraveyard(pl, discardCard);
        addLog(`${actorLabel(pl)}：「${discardCard.name}」（コスト${printedCost(discardCard)}）を捨てた`, 'damage');
        // 対象を順に破壊。障壁持ちはその1枚だけ無効化され障壁が剥がれる。
        // 死亡時効果は破壊されたユニットについて通常どおり発動する。
        targetCards.forEach(cardOnField => {
          const ownerPl = G.player.field.includes(cardOnField) ? G.player
            : G.enemy.field.includes(cardOnField) ? G.enemy : null;
          if (!ownerPl) return; // 死亡時効果等で先に場を離れていたら何もしない
          if (checkShield(cardOnField)) return;
          onCardLeaveField(ownerPl, cardOnField.uid);
          ownerPl.field = ownerPl.field.filter(c => c !== cardOnField);
          sendToGraveyard(ownerPl, cardOnField);
          addLog(`「${cardOnField.name}」を破壊`, 'damage');
          triggerDeathrattle(cardOnField, ownerPl);
        });
        logSuppressed = true;
        renderAll();
        break;
      }
      case 'revive': {
        // c120黄泉返り：自分の墓地のユニット1体を選んで場に出す。
        // 配置枠は target.slot（タップ／ドラッグの枠選択・オンラインGuestの枠）
        const candidates = graveyardUnits(pl);
        if (candidates.length === 0 || pl.field.length >= FIELD_SLOTS) {
          logSuppressed = true; break;
        }
        const slot = (target && Number.isInteger(target.slot)) ? target.slot : undefined;
        if (pl === G.player && G._applyingGuestAction) {
          G._pendingSearch = { kind: 'revive', slot };
          addLog('相手が墓地からユニットを選んでいます', null);
        } else if (pl === G.player) {
          G.phase = 'search';
          G.searchMode = { effect, sourceName: source ? source.name : '', slot };
          showSearchModal(effect, source ? source.name : '');
        } else {
          const pick = (typeof aiChooseReviveCard === 'function')
            ? aiChooseReviveCard(pl, opp, candidates)
            : candidates[0];
          if (pick) reviveUnitFromGraveyard(pl, pick, slot);
        }
        logSuppressed = true;
        break;
      }
      case 'sigilAdd': {
        // c100天魔の魔女：登場時、シジルを1種類選んで追加する（場を離れても残る）
        // コスト割引は「場にいる限り」の在場効果として onCardEnterField が付与する
        // （黄泉返りで登場時効果なしに場に出ても割引は働く）
        const candidates = SIGIL_LIST.filter(s =>
          s.id !== pl.sigil.id && !(pl.extraSigils || []).includes(s.id));
        if (candidates.length === 0) {
          addLog('天魔の魔女：追加できるシジルはもうない', 'important');
        } else if (pl === G.player && G._applyingGuestAction) {
          // HostがGuest操作を適用中：選択はGuest側で行い、sigil-addアクションで届く
          addLog('天魔の魔女：相手が追加するシジルを選んでいます', 'important');
        } else if (pl === G.player) {
          showSigilChoiceModal('追加するシジルを選んでください', candidates, chosen => {
            addExtraSigil(G.player, chosen);
            if (G.onlineMode && !G._applyingGuestAction) {
              if (Online.myRole === 'host') hostPushSnapshot();
              else sendAction({ type: 'sigil-add', sigilId: chosen.id });
            }
            renderAll();
          }, false);
        } else {
          // AI：状況に応じて追加する種類を選ぶ
          const chosen = aiChooseSigilToAdd(pl, G.player, candidates);
          if (chosen) addExtraSigil(pl, chosen);
        }
        break;
      }
    }
  });
  if (aoeDamageEntries) finalizeAoeDamagePresentation(aoeDamageEntries, effect);
  // ログ：全体対象は対象0でも従来通り出す。単体対象は対象がいたときだけ出す
  const logTarget = targets.find(tgt => tgt && tgt.type === 'unit');
  const rawLog = effect.logByOwner
    ? (pl === G.player ? effect.logByOwner.player : effect.logByOwner.enemy)
    : (effect.logSpawned && spawnedCount > 0 ? effect.logSpawned : effect.log);
  const shouldLog = rawLog && !logSuppressed &&
    (targets.length > 0 || (effect.target && effect.target.select === 'all'));
  if (shouldLog && !(rawLog.includes('{target}') && !logTarget && !logTargetName)) {
    addLog(rawLog.replace('{target}', logTargetName || (logTarget ? logTarget.card.name : ''))
      .replace('{source}', source ? source.name : '')
      .replace('{deck}', pl.deck.length)
      .replace('{graveyard}', ensureGraveyard(pl).length)
      .replace('{owner}', actorLabel(pl))
      .replace('{aiPrefix}', pl === G.player ? '' : 'AI：')
      .replace('{caster}', target && target.pl ? actorLabel(target.pl) : '')
      .replace('{spawned}', spawnedCount)
      .replace('{entered}', target && target.card ? target.card.name : '')
      .replace('{amount}', logAmount !== null ? logAmount : '')
      .replace('{beforeAtk}', swapBefore ? swapBefore.atk : '')
      .replace('{beforeHp}', swapBefore ? swapBefore.hp : '')
      .replace('{afterAtk}', swapAfter ? swapAfter.atk : '')
      .replace('{afterHp}', swapAfter ? swapAfter.hp : '')
      .replace('{atk}', source ? source.currentAtk : '')
      .replace('{hp}', logHp !== null ? logHp : (source ? source.currentHp : '')), effect.logClass || 'important');
  }
  // ATK/HP入替でHP0になった場合の死亡処理（c93ミルメコレオ）
  if (effect.kind === 'swapSelfStats' && source && source.currentHp <= 0 &&
      pl.field.some(c => c.uid === source.uid)) {
    onCardLeaveField(pl, source.uid);
    sendToGraveyard(pl, source);
    pl.field = pl.field.filter(c => c.uid !== source.uid);
    addLog(`${source.name}はHP0で死亡`, 'damage');
    triggerDeathrattle(source, pl);
  }
  // ATK/HP入替でHP0になった場合の死亡処理（c90鏡写し。従来通り cleanDeadUnits）
  if (effect.kind === 'swapStats') cleanDeadUnits();
  if (effect.renderAfter) renderAll();
}

// trigger に合う宣言があれば実行して true、なければ false（従来経路へ）
function runDeclaredEffects(pl, source, trigger, target) {
  const effects = getCardEffects(source, trigger);
  if (effects.length === 0) return false;
  effects.forEach(effect => applyDeclaredEffect(pl, source, effect, target));
  return true;
}


function needsTarget(card) {
  const chooseEffect = getChooseEffect(card);
  if (chooseEffect) {
    // 登場時の単体対象は、候補がいなければ対象選択を出さず効果をスキップする（従来通り）
    // requireCandidate（対象必須スペル）も、候補がなければ対象選択を出さない
    // （使用自体は executePlayCard 側でキャンセル・返金される。従来通り）
    if (chooseEffect.target.skipIfNoCandidate || chooseEffect.target.requireCandidate) {
      return declaredTargetCandidates(chooseEffect).length > 0;
    }
    return true;
  }
  if (hasDeclaredEffects(card, 'play') || hasDeclaredEffects(card, 'battlecry')) return false;
  // 宣言のないカード向けの従来フォールバック（現在は全カード宣言済み）
  if (card.type === 'ユニット') {
    if (card.trigger === '登場時' && card.effect.includes('相手')) return true;
    if (card.trigger === '登場時' && card.effect.includes('敵ユニット1体')) {
      return G.enemy.field.some(c => c.type === 'ユニット');
    }
    return false;
  }
  if (card.type === '陣地') return false;
  if (card.type === 'スペル') {
    const needTarget = ['ユニット1体', '対象', '相手または', 'プレイヤー一人', '敵ユニット1体', 'ユニット1体または陣地'];
    return needTarget.some(t => card.effect.includes(t));
  }
  return false;
}

// 対象選択の「決定」「キャンセル」は下部バー用と target-prompt 用の2組があるため、
// 表示とクリック処理を両方にそろえる（target-prompt は現在CSSで非表示固定）
function setConfirmMultiVisible(visible) {
  ['btn-confirm-multi', 'btn-confirm-multi-prompt'].forEach(id => {
    const btn = document.getElementById(id);
    if (btn) btn.style.display = visible ? 'inline-block' : 'none';
  });
}

function setCancelTargetVisible(visible) {
  ['btn-cancel-target', 'btn-cancel-target-prompt'].forEach(id => {
    const btn = document.getElementById(id);
    if (btn) btn.style.display = visible ? 'inline-block' : 'none';
  });
}

function updateTargetPrompt(card) {
  document.getElementById('ctrl-status').textContent = `対象を選択 (${card.name})`;
  document.getElementById('ctrl-status').style.color = 'var(--gold)';
  setCancelTargetVisible(true);
}

function clearTargetPrompt() {
  document.getElementById('ctrl-status').textContent = 'カードを選択';
  document.getElementById('ctrl-status').style.color = '';
  setCancelTargetVisible(false);
  setConfirmMultiVisible(false);
}

// カウンター割り込み（c24反魔の聖陣）：相手の場に counter 宣言のカードがあり、
// 使用カードの実効コストが宣言の maxCost 以下なら無効化して自壊する。
// 発動したら true（呼び元はそのまま return する）。仕様決定：実効コストで判定。
function applyCounterIfAny(pl, card) {
  const oppPl = pl === G.player ? G.enemy : G.player;
  const idx = oppPl.field.findIndex(c => {
    if (isEffectNullified(c)) return false;
    const counter = getCardEffects(c, 'counter')[0];
    return counter && counter.types.includes(card.type) && effectiveCost(card, pl) <= counter.maxCost;
  });
  if (idx < 0) return false;
  const counterCard = oppPl.field.splice(idx, 1)[0];
  onCardLeaveField(oppPl, counterCard.uid);
  sendToGraveyard(oppPl, counterCard);
  sendToGraveyard(pl, card);
  addLog(`カウンター発動！「${card.name}」を無効化`, 'important');
  // カードは手札から除去済み・マナ消費済み。返金なし（カウンターで消費される）
  G.phase = 'main';
  G.selectedCard = null;
  G.targetingMode = null;
  clearTargetPrompt();
  cleanDeadUnits();
  renderAll();
  return true;
}

// ===== 盤面5枠固定 =====
// 場の配列自体は従来どおり（詰める）だが、各カードが枠番号 _slot を持ち、
// 表示は枠位置に固定する。場を離れても残りは移動せず、枠が空くだけなので
// ダメージ数字が詰めてきたカードに重ならない。
const FIELD_SLOTS = 5;
function assignFieldSlot(pl, card, preferred, ignoreCard) {
  const used = new Set(pl.field
    .filter(c => c !== card && c !== ignoreCard && Number.isInteger(c._slot))
    .map(c => c._slot));
  if (Number.isInteger(preferred) && preferred >= 0 && preferred < FIELD_SLOTS &&
      !used.has(preferred)) {
    card._slot = preferred;
    return preferred;
  }
  for (let s = 0; s < FIELD_SLOTS; s++) {
    if (!used.has(s)) { card._slot = s; return s; }
  }
  card._slot = pl.field.length % FIELD_SLOTS;
  return card._slot;
}
// 枠番号なし・重複・範囲外を空き枠へ割り当て直す（描画前の安全網。
// トークン生成や奪取など、どの経路で場に入っても枠が定まる）
function ensureFieldSlots(pl) {
  const seen = new Set();
  pl.field.forEach(card => {
    if (Number.isInteger(card._slot) && card._slot >= 0 && card._slot < FIELD_SLOTS &&
        !seen.has(card._slot)) {
      seen.add(card._slot);
    } else {
      card._slot = undefined;
      seen.add(assignFieldSlot(pl, card));
    }
  });
}

// ログの主語。Guest操作を盤面反転して適用中はG.playerが相手側なので入れ替える
// （そのまま出すとHost画面で「あなたが召喚」と逆に表示される）
function actorLabel(pl) {
  const isLocal = G._applyingGuestAction ? pl === G.enemy : pl === G.player;
  return isLocal ? 'あなた' : 'AI';
}

// オンラインGuest送信用アクションを組み立てる（対象indexは呼び出し時点の盤面で確定）
function buildOnlineAction(type, target, extra) {
  if (!G.onlineMode || G._applyingGuestAction) return null;
  if (typeof Online === 'undefined' || Online.myRole === 'host') return null;
  const actionObj = { type, ...extra };
  if (target) {
    if (target.type === 'self') {
      actionObj.targetType = 'self';
    } else if (target.type === 'face') {
      actionObj.targetType = 'face';
    } else if (target.type === 'ally') {
      actionObj.targetType = 'ally-face';
    } else if ((target.type === 'unit' || target.type === 'shrine') && target.card) {
      actionObj.targetType = target.type;
      const pIdx = G.player.field.indexOf(target.card);
      const eIdx = G.enemy.field.indexOf(target.card);
      if (pIdx !== -1) { actionObj.targetSide = 'player'; actionObj.targetIdx = pIdx; }
      else if (eIdx !== -1) { actionObj.targetSide = 'enemy'; actionObj.targetIdx = eIdx; }
    } else if ((target.type === 'multi' || target.type === 'wave') && target.targets) {
      actionObj.targetType = 'multi';
      actionObj.targetIdxs = target.targets.map(t => {
        if (!t.card) return null;
        const pIdx = G.player.field.indexOf(t.card);
        const eIdx = G.enemy.field.indexOf(t.card);
        if (pIdx !== -1) return { side: 'player', idx: pIdx };
        if (eIdx !== -1) return { side: 'enemy', idx: eIdx };
        return null;
      }).filter(Boolean);
    }
  }
  return actionObj;
}

function executePlayCard(pl, handIdx, target, slot) {
  const card = pl.hand[handIdx];
  // オンラインGuest送信分は、実行で盤面が変わる前に対象indexを確定しておく
  // （対象が死亡して場から消えると、実行後ではindexが取れなくなるため）
  const onlineExtra = Number.isInteger(slot) ? { handIdx, slot } : { handIdx };
  // 崩壊の波動：捨て札の手札index（使用前の並び）を一緒に送る
  if (target && target.type === 'wave' && Number.isInteger(target.discardIdx)) {
    onlineExtra.waveDiscardIdx = target.discardIdx;
  }
  const onlineAction = buildOnlineAction('play-card', target, onlineExtra);
  // 支払い額は手札にある時点で確定させる（墓地軽減は墓地枚数で変わるため、
  // 返金経路で再計算すると額がずれる）
  const paidCost = effectiveCost(card, pl);
  pl.mana -= paidCost;
  pl.hand.splice(handIdx, 1);

  const isPlayer = pl === G.player;
  const oppPl = isPlayer ? G.enemy : G.player;

  if (card.type === 'ユニット') {
    if (pl.field.length >= 5) {
      pl.mana += paidCost;
      pl.hand.splice(handIdx, 0, card);
      addLog(`フィールドが満員のため「${card.name}」を召喚できません`, 'damage');
      renderAll();
      return;
    }
    const bc = createBoardCard(card);
    // 速攻: can attack immediately (no sleeping)
    if (bc.keyword.includes('速攻')) bc.sleeping = false;
    assignFieldSlot(pl, bc, slot);
    pl.field.push(bc);
    addLog(`${actorLabel(pl)}が「${card.name}」を召喚`, 'important');
    onCardEnterField(pl, bc);
    triggerAllyEnter(pl, bc); // 味方場入り（ティターニア等。登場時効果より先）

    // Trigger 登場時
    if (card.trigger === '登場時') {
      applyBattlecry(pl, bc, card, target, isPlayer);
    }

    // 相手召喚時リスナーを発火（oppSummonListeners）
    [...oppPl.oppSummonListeners].forEach(l => l.fn(bc));
    cleanDeadUnits();

  } else if (card.type === '陣地') {
    if (applyCounterIfAny(pl, card)) return;

    const bc = {...card, uid: Math.random()};
    assignFieldSlot(pl, bc, slot);
    pl.field.push(bc);
    addLog(`${actorLabel(pl)}が「${card.name}」を設置`, 'important');
    applyShrineEffect(pl, bc, card, isPlayer);
    onCardEnterField(pl, bc); // ターン開始/終了時トリガーを登録

    // 相手スペル・陣地使用時リスナーを発火
    [...oppPl.oppSpellListeners].forEach(l => l.fn(pl));
  } else if (card.type === 'スペル') {
    // 崩壊の波動：捨て札と対象の完全一致を先に検証し、不一致なら
    // カウンター判定より前にキャンセル・返金する（捨て札も消費しない）
    const waveEffect = getWaveEffect(card);
    if (waveEffect) {
      let discardCard = target && target.discardCard;
      if (!discardCard && target && Number.isInteger(target.discardIdx)) {
        // オンラインGuestの捨て札indexは使用前の手札の並び。
        // 使用カードを抜いた分だけずらして引く
        const adjIdx = target.discardIdx > handIdx ? target.discardIdx - 1 : target.discardIdx;
        discardCard = pl.hand[adjIdx];
        if (target) target.discardCard = discardCard;
      }
      const targetCards = (target && target.targets)
        ? target.targets.map(t => t && t.card).filter(Boolean) : [];
      if (!discardCard || discardCard === card ||
          !waveSelectionValid(pl, discardCard, targetCards)) {
        pl.mana += paidCost;
        pl.hand.splice(handIdx, 0, card);
        G.phase = 'main';
        G.selectedCard = null;
        G.targetingMode = null;
        G.waveStore = null;
        clearTargetPrompt();
        addLog(`「${card.name}」：コストが一致する組み合わせを選んでください`, null);
        renderAll();
        return;
      }
    }
    if (applyCounterIfAny(pl, card)) return;

    // 対象必須カードで有効なtargetがない場合はキャンセル
    const declaredChoose = getChooseEffect(card);
    const requiresUnitTarget = declaredChoose
      ? declaredChoose.target.zone !== 'face' &&
        !(declaredChoose.target.skipIfNoCandidate && declaredTargetCandidates(declaredChoose).length === 0)
      : hasDeclaredEffects(card, 'play') ? false
      : ['ユニット1体', '自ユニット1体', '敵ユニット1体', 'ユニット1体または陣地'].some(t => card.effect.includes(t));
    const requiresFaceTarget = declaredChoose
      ? declaredChoose.target.zone === 'face'
      : hasDeclaredEffects(card, 'play') ? false
      : card.effect.includes('相手または') || card.effect.includes('プレイヤー一人');
    const hasValidTarget = (target && target.card) || (target && target.type === 'face') || (target && target.type === 'ally') || (target && target.type === 'multi');
    if ((requiresUnitTarget || requiresFaceTarget) && !hasValidTarget) {
      pl.mana += paidCost;
      pl.hand.splice(handIdx, 0, card);
      G.phase = 'main';
      G.selectedCard = null;
      G.targetingMode = null;
      clearTargetPrompt();
      addLog(`「${card.name}」：対象を選択してください`, null);
      renderAll();
      return;
    }

    // 宣言の side/zone に合わない対象（陣地への風袋の開放など、細工ペイロード含む）は
    // キャンセル・返金する
    if (declaredChoose && target && target.card &&
        resolveDeclaredTargets(pl, card, declaredChoose, target).length === 0) {
      pl.mana += paidCost;
      pl.hand.splice(handIdx, 0, card);
      G.phase = 'main';
      G.selectedCard = null;
      G.targetingMode = null;
      clearTargetPrompt();
      addLog(`「${card.name}」：その対象には使えません`, null);
      renderAll();
      return;
    }

    // 黄泉返り：墓地にユニットがいない／場が満員ならキャンセル・返金
    const reviveEffect = getReviveEffect(card);
    if (reviveEffect && (graveyardUnits(pl).length === 0 || pl.field.length >= FIELD_SLOTS)) {
      pl.mana += paidCost;
      pl.hand.splice(handIdx, 0, card);
      G.phase = 'main';
      G.selectedCard = null;
      G.targetingMode = null;
      clearTargetPrompt();
      addLog(`「${card.name}」：${pl.field.length >= FIELD_SLOTS
        ? 'フィールドが満員です' : '墓地にユニットがいません'}`, null);
      renderAll();
      return;
    }

    // サーチで候補がなければキャンセル・返金（UIでも使用不可にしている）
    const searchEffect = getSearchEffect(card);
    if (searchEffect && searchCandidates(pl, searchEffect).length === 0) {
      pl.mana += paidCost;
      pl.hand.splice(handIdx, 0, card);
      G.phase = 'main';
      G.selectedCard = null;
      G.targetingMode = null;
      clearTargetPrompt();
      addLog(`「${card.name}」：デッキに対象のユニットがいません`, null);
      renderAll();
      return;
    }

    addLog(`${actorLabel(pl)}が「${card.name}」を使用`, 'important');
    // 相手（AI／オンラインGuest）のスペルは、何を使ったか分かるよう
    // カットインを長めに出す。自分のスペルは従来どおり短く
    const isOppSpell = !isPlayer || !!G._applyingGuestAction;
    // スペルのダメージ・回復数字用に、解決前のHPと座標を捕捉する
    const spellSnap = G._applyingGuestAction ? null : captureSpellSnapshot(card);
    animSpellCutin(card, isOppSpell ? 2100 : 700);
    // 黄泉返りは配置枠を対象情報として宣言エンジンへ渡す
    applySpell(pl, card,
      reviveEffect ? {type: 'slot', slot} : target, isPlayer);
    sendToGraveyard(pl, card);

    // 自スペル使用時リスナーを発火（マーリン・ホムンクルス等。陣地設置では発火しない）
    [...pl.spellListeners].forEach(l => l.fn(card));

    // 相手スペル・陣地使用時リスナーを発火（オートマタ等）
    [...oppPl.oppSpellListeners].forEach(l => l.fn(pl));

    // 差分は今確定させ、表示はカットインが引く頃に遅らせる
    if (spellSnap) showSpellNumberPopups(spellSnap, isOppSpell ? 1950 : 650);
  }

  G.targetingMode = null;
  clearTargetPrompt();

  // c62でdiscardモード、サーチ選択中はphaseを維持する
  if (G.phase !== 'discard' && G.phase !== 'search') {
    G.phase = 'main';
    G.selectedCard = null;
  }

  cleanDeadUnits();
  checkHp(pl === G.player ? G.enemy : G.player);
  checkHp(pl);

  // オンライン：自分のカードプレイを送信
  // Host: G適用済みのためhostPushSnapshotのみ / Guest: actionsに送信
  // HostがGuest操作を適用中（盤面反転中）はここでは送らない（適用後にまとめてpush）
  if (G.onlineMode && pl === G.player && !G._applyingGuestAction) {
    if (Online.myRole === 'host') {
      hostPushSnapshot();
    } else if (onlineAction) {
      sendAction(onlineAction);
    }
  }
  if (!G.gameOver) renderAll();
}

function applyShrineEffect(pl, bc, card, isPlayer) {
  // オーラ陣地の設置ログは宣言（logOnPlay）から出す。効果自体は getAuraBonus /
  // isManaAuraActive が宣言を読んで常時適用する
  getCardEffects(card, 'aura').forEach(e => {
    if (e.logOnPlay) addLog(e.logOnPlay, 'important');
    if (e.manaHalf) renderHand(); // 手札コスト表示を更新
  });
}

function applyBattlecry(pl, bc, card, target, isPlayer) {
  // 全カード宣言済み（移行第四弾で完了）。特殊効果も宣言kindとして実行される
  runDeclaredEffects(pl, bc, 'battlecry', target);
}

function applySpell(pl, card, target, isPlayer) {
  runDeclaredEffects(pl, card, 'play', target);
}

function spawnToken(pl, tpl, preferredSlot, options) {
  const allowDyingReplacement = !!(options && options.allowDyingReplacement);
  if (pl.field.length >= 5 && !allowDyingReplacement) return null;
  const bc = createBoardCard({...tpl, uid: Math.random()});
  bc._isToken = true;
  if (tpl.keyword && tpl.keyword.includes('速攻')) bc.sleeping = false;
  bc._owner = pl;
  // preferredSlot が空いていればその枠、埋まっていれば左端の空き枠へ。
  // 死亡時トークンでは、まだ場の配列に残る元ユニットの枠を空きとして扱う。
  assignFieldSlot(pl, bc, preferredSlot, options && options.ignoreSlotOf);
  pl.field.push(bc);
  onCardEnterField(pl, bc);
  triggerAllyEnter(pl, bc); // 味方場入り（トークン・召喚シジルのフェアリー含む）
  return bc;
}

function applyHeal(pl, amount, source) {
  pl.hp = Math.min(pl.maxHp, pl.hp + amount);
  addLog(`${actorLabel(pl)}: ${amount}点回復 (HP: ${pl.hp})`, 'heal');
  // 回復時リスナー発火
  [...pl.healListeners].forEach(l => l.fn());
}

// プレイヤーへのダメージ共通経路。マナシールド等の軽減をここで一括適用し、
// 軽減後の実ダメージを返す。被ダメ時リスナー（メガイラ等）は
// 実ダメージが1以上のときだけ発火する。
function dealDamage(pl, amount) {
  const actual = reducedPlayerDamage(pl, amount);
  pl.hp -= actual;
  if (actual < amount) {
    addLog(`${actorLabel(pl)}に${actual}点ダメージ（マナシールドで${amount - actual}点軽減）`, 'damage');
  } else {
    addLog(`${actorLabel(pl)}に${actual}点ダメージ`, 'damage');
  }
  checkHp(pl);

  if (actual > 0 && !G.gameOver) {
    [...pl.damagedListeners].forEach(l => l.fn());
    cleanDeadUnits();
  }
  return actual;
}

// 障壁チェック：不利益なダメージ・効果を受ける前に呼ぶ（発生源は問わない）。
// trueなら無効化（呼び元はreturnする）。回復・バフ等の利益効果では呼ばない
// 相手ユニットへのデバフを障壁チェック付きで適用する汎用関数
// dAtk/dHp には負の値を渡す（例: ATK-1なら dAtk=-1, dHp=0）
// オーラ込みの実効値に対してデバフを計算し、結果が0未満にならないよう制限する
function applyDebuffToUnit(unit, dAtk, dHp) {
  if (checkShield(unit)) return false;
  const ownerPl = G.player.field.includes(unit) ? G.player : G.enemy;
  const aura = getAuraBonus(ownerPl);
  if (dAtk !== 0) {
    // 実効ATK = currentAtk + aura.atk、これにデバフ適用後0未満はゼロ
    const effectiveAtk = unit.currentAtk + aura.atk;
    const newEffective = Math.max(0, effectiveAtk + dAtk);
    unit.currentAtk = newEffective - aura.atk; // currentAtkはマイナスになりうる
  }
  if (dHp !== 0) {
    const effectiveHp = unit.currentHp + aura.hp;
    const newEffective = Math.max(0, effectiveHp + dHp);
    unit.currentHp = newEffective - aura.hp;
  }
  animDebuff(unit); // デバフフラッシュ
  return true;
}

function checkShield(unit) {
  if (unit.keyword && unit.keyword.includes('障壁') && !unit.shieldBroken) {
    unit.shieldBroken = true;
    unit.keyword = unit.keyword.replace(/・?障壁・?/, '').replace(/^・|・$/, '');
    addLog(`「${unit.name}」の障壁が破壊された`, 'damage');
    return true;
  }
  return false;
}

// 実際に与えたダメージ量を返す（障壁で無効化されたら0、オーバーキル分は含まない）
function dealDamageToUnit(unit, amount, options) {
  if (checkShield(unit)) return 0;
  const ownerPl = G.player.field.includes(unit) ? G.player : G.enemy;
  const hpBonus = getAuraBonus(ownerPl).hp;
  const afterCap = Math.min(amount, unitDamageCap(unit));
  const capped = cappedUnitDamage(unit, amount);
  const dealt = Math.max(0, Math.min(capped, unit.currentHp + hpBonus));
  unit.currentHp -= capped;
  const displayRemain = Math.max(0, unit.currentHp + hpBonus);
  const reductions = [];
  const immuneBelow = unitDamageImmuneBelow(unit);
  if (amount <= immuneBelow) reductions.push(`${immuneBelow}以下無効`);
  else {
    if (afterCap < amount) reductions.push(`上限で${amount - afterCap}点軽減`);
    if (capped < afterCap) reductions.push(`装甲で${afterCap - capped}点軽減`);
  }
  if (reductions.length > 0) {
    addLog(`「${unit.name}」に${capped}点ダメージ（${reductions.join('・')}） (残HP: ${displayRemain})`, 'damage');
  } else {
    addLog(`「${unit.name}」に${capped}点ダメージ (残HP: ${displayRemain})`, 'damage');
  }
  if (!(options && options.suppressAnim)) animDamage(unit); // ダメージフラッシュ

  // ユニット被ダメ時リスナー発火（そのユニットのオーナー側のリスナーを呼ぶ）。
  // 装甲等で実ダメージ0なら発火しない（必殺・ドレインと同じ実ダメージ基準）
  if (capped > 0) [...ownerPl.unitDamagedListeners].forEach(l => l.fn(unit));
  return dealt;
}

// 死亡時効果の文脈（元ユニットとその枠）。死亡時トークンの出現位置に使う。
// 連鎖する死亡時効果でも元ユニットを取り違えないようスタックで持つ。
const _deathrattleStack = [];
function triggerDeathrattle(unit, pl) {
  const opp = pl === G.player ? G.enemy : G.player;
  if (!unit.trigger || isEffectNullified(unit)) return;
  if (unit.trigger.includes('死亡時')) {
    _deathrattleStack.push({ unit, pl, slot: unit._slot, replacementUsed: false });
    try {
      if (runDeclaredEffects(pl, unit, 'deathrattle', null)) return;
    } finally {
      _deathrattleStack.pop();
    }
  }
}

function cleanDeadUnits() {
  [G.player, G.enemy].forEach(pl => {
    const hpBonus = getAuraBonus(pl).hp;
    const dead = pl.field.filter(c => c.type === 'ユニット' && c.currentHp + hpBonus <= 0);
    // まずフィールドから除去してリスナー解除（スロットを空ける）
    dead.forEach(u => { onCardLeaveField(pl, u.uid); sendToGraveyard(pl, u); });
    pl.field = pl.field.filter(c => c.type !== 'ユニット' || c.currentHp + hpBonus > 0);
    // その後に死亡時効果発動（フィールドに空きができた後なのでトークン召喚可能）
    dead.forEach(u => triggerDeathrattle(u, pl));
    // Keep shrines
  });
}

// 対戦終了の共通処理。playerWon は「この画面の自分（G.player側）」が勝ったか。
// G.winner は G.player/G.enemy のどちらが勝者かで、オンラインでは
// Host座標（player=Host / enemy=Guest）のままスナップショットで運ぶ。
function finishGame(playerWon, reason) {
  if (!G || G.gameOver) return false;
  G.gameOver = true;
  G.winner = playerWon ? 'player' : 'enemy';
  if (reason === 'surrender') addLog('降参した', 'important');
  if (reason === 'guest-surrender') addLog('相手が降参した', 'important');
  const overlay = document.getElementById('game-overlay');
  const title = document.getElementById('overlay-title');
  if (overlay && title) {
    title.textContent = playerWon ? 'VICTORY' : 'DEFEAT';
    title.className = playerWon ? 'win' : 'lose';
    overlay.classList.add('active');
  }
  const thinking = document.getElementById('ai-thinking');
  if (thinking && thinking.style) thinking.style.display = 'none';
  addLog(playerWon ? '勝利！' : '敗北...', 'important');
  return true;
}

function checkHp(pl) {
  if (pl.hp <= 0 && !G.gameOver) {
    // HP0時リスナー発火（不死鳥の揺籃など）。trueが返れば敗北を回避
    const saved = pl.hpZeroListeners.length > 0 && pl.hpZeroListeners[0].fn();
    if (saved) return;
    // Guest操作の適用中は盤面が反転していてG.player=Guest / G.enemy=Host（自分）。
    // そのまま pl === G.enemy で判定するとHost画面の勝敗が逆転する
    const playerWon = G._applyingGuestAction ? pl === G.player : pl === G.enemy;
    finishGame(playerWon);
  }
}

// 降参できる状態か：対戦開始後（どちらかのターンが始まってマナが付いた後）で、
// 終了しておらず、マリガン画面が開いていないこと。AIターン中も可
// （AI処理は各所で G.gameOver を見て止まる）。
function surrenderAvailable() {
  if (!G || G.gameOver || !G.player || !G.enemy) return false;
  if (!(G.player.maxMana > 0 || G.enemy.maxMana > 0)) return false;
  const modal = document.getElementById('modal-mulligan');
  if (modal && modal.style && modal.style.display === 'flex') return false;
  return true;
}

// 降参ボタン（下部バー、ターン終了の左）。誤タップ防止に確認を挟む。
function surrender(skipConfirm) {
  if (!surrenderAvailable()) return false;
  if (!skipConfirm && typeof confirm === 'function' &&
      !confirm('降参しますか？\nこの対戦は敗北になります。')) return false;
  if (G.onlineMode && typeof Online !== 'undefined' && Online.myRole === 'guest') {
    // Guest：Hostへ降参を送り、自分の画面は先に敗北表示にする
    // （Hostの最終スナップショットでも敗北として確定する）
    if (typeof sendAction === 'function') sendAction({type: 'surrender'});
    finishGame(false, 'surrender');
  } else if (G.onlineMode && typeof Online !== 'undefined' && Online.myRole === 'host') {
    // Host：敗北を確定し、勝者情報を含むスナップショットでGuestへ伝える
    finishGame(false, 'surrender');
    if (typeof hostPushSnapshot === 'function') hostPushSnapshot();
  } else {
    finishGame(false, 'surrender');
  }
  renderAll();
  return true;
}

// ===== ANIMATION HELPERS =====

// UIDからフィールド上のDOM要素を取得
function getCardEl(uid) {
  return document.querySelector(`[data-uid="${uid}"]`);
}

// クラスを一時的に付与してアニメーション発火
function animateCard(uid, cls, duration) {
  const el = getCardEl(uid);
  if (!el) return Promise.resolve();
  return new Promise(resolve => {
    el.classList.remove(cls);
    void el.offsetWidth; // reflow
    el.classList.add(cls);
    setTimeout(() => { el.classList.remove(cls); resolve(); }, duration);
  });
}

// 攻撃アニメーション（攻撃者が前進→戻る）
function animAttack(attacker, isPlayerAttacker) {
  const cls = isPlayerAttacker ? 'anim-attack-player' : 'anim-attack-enemy';
  return animateCard(attacker.uid, cls, 350);
}

// ダメージアニメーション
function animDamage(unit) {
  return animateCard(unit.uid, 'anim-damage', 400);
}

// バフアニメーション
function animBuff(unit) {
  return animateCard(unit.uid, 'anim-buff', 450);
}

// デバフアニメーション
function animDebuff(unit) {
  return animateCard(unit.uid, 'anim-debuff', 450);
}

// プレイヤーの顔面ダメージ（ポートレートを揺らす）
function animFaceDamage(isPlayer) {
  const el = document.getElementById(isPlayer ? 'player-portrait' : 'enemy-portrait');
  if (!el) return Promise.resolve();
  return new Promise(resolve => {
    el.classList.remove('anim-damage');
    void el.offsetWidth;
    el.classList.add('anim-damage');
    setTimeout(() => { el.classList.remove('anim-damage'); resolve(); }, 400);
  });
}

// ===== ダメージ数字ポップアップ／順次表示（animation-1） =====
// renderAll() はフィールドを innerHTML='' で作り直すため、ポップアップは
// 盤面要素の子にせず body 直下へ fixed 配置する。再描画やユニット死亡で
// 元要素が消えても、捕捉しておいた座標に数字が残る。
function captureElRect(el) {
  if (!el || !el.getBoundingClientRect) return null;
  const r = el.getBoundingClientRect();
  if (!r.width && !r.height) return null;
  return { left: r.left, top: r.top, width: r.width, height: r.height };
}

function showNumberPopup(rect, text, kind) {
  if (!rect || typeof document === 'undefined' || !document.body) return;
  const el = document.createElement('div');
  el.className = 'damage-popup ' + (kind || 'damage');
  el.textContent = text;
  el.style.left = (rect.left + rect.width / 2) + 'px';
  el.style.top = (rect.top + rect.height * 0.25) + 'px';
  document.body.appendChild(el);
  setTimeout(() => el.remove(), 900);
}

function portraitRect(pl) {
  return captureElRect(document.getElementById(pl === G.player ? 'player-portrait' : 'enemy-portrait'));
}

// 攻撃1回分を確定させ、その場で再描画してから数字とフラッシュを出す。
// AIターンでもプレイヤー攻撃でも共通。戻り値は被弾表示の待ち時間（600ms）を含む。
function resolveAttackWithRender(atkPl, attacker, defPl, target) {
  const defCard = target.type === 'unit' ? target.card : null;
  // 再描画・死亡で要素が消える前に座標とHPを捕捉する
  const rects = {
    attacker: captureElRect(getCardEl(attacker.uid)),
    defender: defCard ? captureElRect(getCardEl(defCard.uid)) : null,
    atkFace: portraitRect(atkPl),
    defFace: portraitRect(defPl),
  };
  const before = {
    attackerHp: attacker.currentHp,
    defenderHp: defCard ? defCard.currentHp : null,
    atkHp: atkPl.hp,
    defHp: defPl.hp,
    // 必殺でHPが0まで落ちても、数字は実際に与えたダメージ分だけ表示する
    atkVal: attacker.currentAtk + getAuraBonus(atkPl).atk,
    defVal: defCard ? defCard.currentAtk + getAuraBonus(defPl).atk : 0,
    atkDeathtouch: attacker.keyword.includes('必殺'),
    defDeathtouch: defCard ? defCard.keyword.includes('必殺') : false,
  };

  executeAttack(atkPl, attacker, defPl, target);
  cleanDeadUnits();
  checkHp(defPl);
  checkHp(atkPl);
  renderAll(); // ← 攻撃1回ごとにHP・死亡・本体HPを即時反映する

  const promises = [new Promise(r => setTimeout(r, 600))];
  const dmgText = (delta, fallback, deathtouch) => {
    const v = deathtouch ? Math.min(delta, fallback) : delta;
    return v > 0 ? '-' + v : null;
  };
  if (defCard) {
    const delta = before.defenderHp - defCard.currentHp;
    const text = dmgText(delta, before.atkVal, before.atkDeathtouch);
    if (text) { showNumberPopup(rects.defender, text, 'damage'); promises.push(animDamage(defCard)); }
    const counter = before.attackerHp - attacker.currentHp;
    const counterText = dmgText(counter, before.defVal, before.defDeathtouch);
    if (counterText) { showNumberPopup(rects.attacker, counterText, 'damage'); promises.push(animDamage(attacker)); }
  }
  const faceDelta = before.defHp - defPl.hp;
  if (faceDelta > 0) {
    showNumberPopup(rects.defFace, '-' + faceDelta, 'damage');
    promises.push(animFaceDamage(defPl === G.player));
  }
  // ドレイン等の本体回復（貫通と相殺された場合は純増分のみ表示）
  const healDelta = atkPl.hp - before.atkHp;
  if (healDelta > 0) showNumberPopup(rects.atkFace, '+' + healDelta, 'heal');
  const defHealDelta = defPl.hp - before.defHp;
  if (defHealDelta > 0) showNumberPopup(rects.defFace, '+' + defHealDelta, 'heal');

  return Promise.all(promises);
}

// シジル結果の順次表示：使用前に捕捉し、使用後に再描画＋数字／フラッシュ。
// owner=使用者、opp=相手。AI・プレイヤー共通（対象の意味は差分で判定する）。
function captureSigilSnapshot(owner, opp, target) {
  const card = target && target.card ? target.card : null;
  return {
    owner, opp, card,
    cardRect: card ? captureElRect(getCardEl(card.uid)) : null,
    cardHp: card ? card.currentHp : null,
    cardAtk: card ? card.currentAtk : null,
    ownerHp: owner.hp,
    oppHp: opp.hp,
    ownerFaceRect: portraitRect(owner),
    oppFaceRect: portraitRect(opp),
  };
}

function renderSigilResult(snap) {
  renderAll(); // ← シジル結果もその場で反映する
  if (!snap) return;
  if (snap.card) {
    const hpDelta = snap.card.currentHp - snap.cardHp;
    const atkDelta = snap.card.currentAtk - snap.cardAtk;
    if (hpDelta < 0) { showNumberPopup(snap.cardRect, String(hpDelta), 'damage'); animDamage(snap.card); }
    else if (hpDelta > 0) { showNumberPopup(snap.cardRect, '+' + hpDelta, 'heal'); animBuff(snap.card); }
    else if (atkDelta > 0) { showNumberPopup(snap.cardRect, '+' + atkDelta + ' ATK', 'buff'); animBuff(snap.card); }
    else if (atkDelta < 0) { showNumberPopup(snap.cardRect, atkDelta + ' ATK', 'debuff'); animDebuff(snap.card); }
  }
  const oppDelta = snap.opp.hp - snap.oppHp;
  if (oppDelta < 0) { showNumberPopup(snap.oppFaceRect, String(oppDelta), 'damage'); animFaceDamage(snap.opp === G.player); }
  const ownerDelta = snap.owner.hp - snap.ownerHp;
  if (ownerDelta > 0) showNumberPopup(snap.ownerFaceRect, '+' + ownerDelta, 'heal');
  else if (ownerDelta < 0) { showNumberPopup(snap.ownerFaceRect, String(ownerDelta), 'damage'); animFaceDamage(snap.owner === G.player); }
}

// スペルのダメージ・回復数字ポップアップ（演出・移行第四弾）
// 使用前に全ユニットと両本体のHP・座標を捕捉し、解決後の差分を数字で出す。
// 全体スペルは対象ごとに表示。障壁で吸収された分は差分0なので出ない。
// バフによるHP増加を回復と誤表示しないよう、回復数字は heal kind のスペルのみ、
// ダメージ数字はダメージ系kindのスペルのみ出す（リスナー誘発分も差分に含まれる）。
const SPELL_DAMAGE_KINDS = ['damage', 'chainDamage', 'damageThenDestroy'];
function captureSpellSnapshot(card) {
  if (typeof document === 'undefined') return null;
  const kinds = getCardEffects(card, 'play').map(e => e.kind);
  const showDamage = kinds.some(k => SPELL_DAMAGE_KINDS.includes(k));
  const showHeal = kinds.includes('heal');
  if (!showDamage && !showHeal) return null;
  const units = [...G.player.field, ...G.enemy.field]
    .filter(c => c.type === 'ユニット')
    .map(c => ({ card: c, rect: captureElRect(getCardEl(c.uid)), hp: c.currentHp }));
  const faces = [G.player, G.enemy].map(pl => ({ pl, rect: portraitRect(pl), hp: pl.hp }));
  return { showDamage, showHeal, units, faces };
}

// ===== 全体ダメージ演出の同時バッチ =====
// 全体ダメージでは、破壊される側のゴースト（renderAll の差分検出）と
// 生存側のフラッシュ／数字（スペルはカットイン後の遅延表示）のタイミングが
// ずれていた。対象全員の演出を1つのバッチに集め、同じタイミングで出す。
// ロジック（ダメージ・死亡・死亡時効果の順序）は従来どおりで、見せ方だけ変える。
let _aoeDamagePresentations = [];
const _aoeDamagePresentationByUid = new Map();

function isAoeDamageEffect(effect) {
  return !!(effect && effect.kind === 'damage' &&
    effect.target && effect.target.select === 'all');
}

function captureAoeDamagePresentation(targets) {
  if (typeof document === 'undefined' || G._applyingGuestAction) return null;
  return targets
    .filter(tgt => tgt && tgt.type === 'unit' && tgt.card)
    .map(tgt => {
      const el = getCardEl(tgt.card.uid);
      return {
        card: tgt.card,
        uid: tgt.card.uid,
        rect: captureElRect(el),
        clone: el && el.cloneNode ? el.cloneNode(true) : null,
        hp: tgt.card.currentHp,
        delta: 0,
        dead: false,
        ghostEntry: null,
      };
    });
}

function finalizeAoeDamagePresentation(entries, effect) {
  if (!entries || entries.length === 0) return null;
  entries.forEach(entry => {
    entry.delta = entry.hp - entry.card.currentHp;
    const ownerPl = G.player.field.includes(entry.card) ? G.player
      : G.enemy.field.includes(entry.card) ? G.enemy : null;
    entry.dead = !ownerPl ||
      entry.card.currentHp + getAuraBonus(ownerPl).hp <= 0;
  });
  const shown = entries.filter(entry => entry.delta > 0);
  if (shown.length === 0) return null;
  const pending = { trigger: effect.trigger, entries: shown, scheduled: false };
  _aoeDamagePresentations.push(pending);
  shown.filter(entry => entry.dead).forEach(entry => {
    _aoeDamagePresentationByUid.set(entry.uid, { pending, entry });
  });
  // スペル全体はカットインに合わせて showSpellNumberPopups 側で予約する。
  // 登場時全体などは、呼び元の cleanDeadUnits→renderAll が終わった直後に出す。
  if (effect.trigger !== 'play') scheduleAoeDamagePresentation(pending, 0);
  return pending;
}

function scheduleAoeDamagePresentation(pending, delayMs) {
  if (!pending || pending.scheduled) return;
  pending.scheduled = true;
  setTimeout(() => showAoeDamagePresentation(pending), delayMs || 0);
}

function showAoeDamagePresentation(pending) {
  _aoeDamagePresentations = _aoeDamagePresentations.filter(p => p !== pending);
  pending.entries.forEach(entry => {
    _aoeDamagePresentationByUid.delete(entry.uid);
    showNumberPopup(entry.rect, '-' + entry.delta, 'damage');
    if (entry.dead) {
      if (typeof presentationDeathGhost === 'function') {
        presentationDeathGhost(entry.ghostEntry || entry);
      }
    } else {
      animDamage(entry.card);
    }
  });
}

// renderAll の差分検出から呼ぶ。全体ダメージで倒れたユニットのゴーストは
// 即時表示せず、バッチ側へ渡して生存側と同時に出す。
function deferAoeDeathGhost(uid, prevEntry) {
  const found = _aoeDamagePresentationByUid.get(uid);
  if (!found) return false;
  found.entry.ghostEntry = prevEntry;
  return true;
}

// スペル全体ダメージのバッチをカットイン後の数字表示と同じ遅延で予約し、
// 対象uidを返す（通常のスペル数字ポップアップと二重に出さないため）。
function schedulePendingAoeDamagePresentations(delayMs) {
  const uids = new Set();
  _aoeDamagePresentations
    .filter(pending => pending.trigger === 'play')
    .forEach(pending => {
      pending.entries.forEach(entry => uids.add(entry.uid));
      scheduleAoeDamagePresentation(pending, delayMs);
    });
  return uids;
}

function showSpellNumberPopups(snap, delayMs) {
  const aoeUids = schedulePendingAoeDamagePresentations(
    delayMs === undefined ? 650 : delayMs);
  if (!snap) return;
  // 差分は解決直後の今確定させる（表示を遅らせても後の行動と混ざらない）
  const popups = [];
  snap.units.filter(u => !aoeUids.has(u.card.uid)).forEach(u => {
    const delta = u.hp - u.card.currentHp; // 正=ダメージ、負=回復
    if (delta > 0 && snap.showDamage) {
      popups.push({ rect: u.rect, text: '-' + delta, kind: 'damage', card: u.card });
    } else if (delta < 0 && snap.showHeal) {
      popups.push({ rect: u.rect, text: '+' + (-delta), kind: 'heal', card: u.card });
    }
  });
  snap.faces.forEach(f => {
    const delta = f.hp - f.pl.hp;
    if (delta > 0 && snap.showDamage) {
      popups.push({ rect: f.rect, text: '-' + delta, kind: 'damage', facePl: f.pl });
    } else if (delta < 0 && snap.showHeal) {
      popups.push({ rect: f.rect, text: '+' + (-delta), kind: 'heal', facePl: f.pl });
    }
  });
  if (popups.length === 0) return;
  // カットインが引く頃に表示して競合を避ける
  setTimeout(() => {
    popups.forEach(p => {
      showNumberPopup(p.rect, p.text, p.kind);
      if (p.card) {
        if (p.kind === 'damage') animDamage(p.card);
        else animBuff(p.card);
      } else if (p.facePl && p.kind === 'damage') {
        animFaceDamage(p.facePl === G.player);
      }
    });
  }, delayMs === undefined ? 650 : delayMs);
}

// スペルカットイン（durationMs省略時は従来の700ms）
function animSpellCutin(card, durationMs) {
  const duration = durationMs === undefined ? 700 : durationMs;
  return new Promise(resolve => {
    const el = document.getElementById('spell-cutin');
    document.getElementById('spell-cutin-name').textContent = card.name;
    document.getElementById('spell-cutin-effect').textContent = card.effect || '';

    // 画像があれば表示、なければアイコンにフォールバック
    const img = document.getElementById('spell-cutin-img');
    const icon = document.getElementById('spell-cutin-icon');
    img.src = `card/${card.id}.jpg`;
    img.style.display = 'none';
    icon.style.display = 'flex';
    icon.textContent = TYPE_ICON[card.type] || '✨';
    img.onload = () => { img.style.display = 'block'; icon.style.display = 'none'; };
    img.onerror = () => { img.style.display = 'none'; icon.style.display = 'flex'; };

    el.classList.remove('active');
    void el.offsetWidth;
    el.style.animationDuration = duration + 'ms';
    el.classList.add('active');
    setTimeout(() => { el.classList.remove('active'); resolve(); }, duration);
  });
}

// ===== ANIMATED ATTACK =====
function playerSelectFieldUnit(fieldIdx) {
  if (!G.isPlayerTurn || G.gameOver) return;
  document.getElementById('card-confirm-bar').classList.remove('active');
  const unit = G.player.field[fieldIdx];
  if (!unit) return;

  // 陣地カードはカード詳細表示のみ（攻撃選択には入らない）
  if (unit.type === '陣地') {
    // 同じカードを再タップで詳細を閉じる
    const panel = document.getElementById('card-detail-panel');
    const currentName = document.getElementById('cdt-name').textContent;
    if (!panel.classList.contains('hidden') && currentName === unit.name) {
      showCardDetail(null);
    } else {
      showCardDetail(unit, G.player);
    }
    renderAll();
    return;
  }

  // Cancel if clicking same unit again (in either main or attack-select phase)
  if (G.selectedCard && G.selectedCard.source === 'field' && G.selectedCard.idx === fieldIdx) {
    G.selectedCard = null;
    G.phase = 'main';
    const bar = document.getElementById('card-confirm-bar');
    bar.classList.remove('active');
    document.getElementById('confirm-play-btn').style.display = '';
    document.getElementById('confirm-cancel-btn').textContent = 'キャンセル';
    showCardDetail(null);
    setStatus('カードを選択してください');
    renderAll();
    return;
  }

  if (unit.sleeping || unit.hasAttacked) {
    // 攻撃不可でもタップでカード詳細は確認できるようにする（再タップで閉じる）
    const panel = document.getElementById('card-detail-panel');
    const currentName = document.getElementById('cdt-name').textContent;
    if (!panel.classList.contains('hidden') && currentName === unit.name) {
      showCardDetail(null);
    } else {
      showCardDetail(unit, G.player);
    }
    renderAll();
    return;
  }

  G.selectedCard = {source: 'field', idx: fieldIdx};
  G.phase = 'attack-select';
  showCardDetail(unit, G.player);
  showAttackCancelBar(unit.name);
  renderAll();
  setStatus(`「${unit.name}」の攻撃対象を選択`);
}

function playerAttackTarget(target) {
  if (!G.selectedCard || G.selectedCard.source !== 'field') return;
  const attacker = G.player.field[G.selectedCard.idx];
  if (!attacker) return;

  const opp = G.enemy;
  const attackerIsHidden = attacker.keyword?.includes('隠密');
  const hasGuard = opp.field.some(c => c.type === 'ユニット' && c.keyword && c.keyword.includes('守護'));

  if (!attackerIsHidden && hasGuard && target.type !== 'unit') {
    addLog('守護ユニットを先に倒してください', null); return;
  }
  if (!attackerIsHidden && hasGuard && target.type === 'unit' && !target.card.keyword.includes('守護')) {
    addLog('守護ユニットを先に倒してください', null); return;
  }

  G.selectedCard = null;
  G.phase = 'main';

  const defCard = target.type === 'unit' ? target.card : null;
  const attackerUid = attacker.uid;
  const GAtSend = G; // snapshotで盤面が差し替わったか判定用

  // オンライン：攻撃を送信
  if (G.onlineMode) {
    if (Online.myRole === 'host') {
      // Host: G適用後にpushするだけ（攻撃アニメーション後にpush）
    } else {
      const actionObj = {
        type: 'attack',
        attackerIdx: G.player.field.indexOf(attacker),
        targetType: target.type === 'face' ? 'face' : 'unit',
      };
      if (defCard) actionObj.targetIdx = G.enemy.field.indexOf(defCard);
      sendAction(actionObj);
    }
  }

  // 攻撃アニメーション→結果確定＋即時再描画＋ダメージ数字（animation-1）
  animAttack(attacker, true).then(() => {
    // オンラインGuest: Hostのsnapshotが先に届いて盤面が差し替わっていたら、
    // ローカル解決はしない（snapshotが正本。二重にダメージが入るのを防ぐ）。
    // uidはsnapshotでも同じなので、Gオブジェクト自体の差し替えで判定する。
    // 古い盤面オブジェクトで解決すると checkHp が相手を特定できず敗北表示になる
    if (G.onlineMode && Online.myRole !== 'host' &&
        (G !== GAtSend || !G.player.field.some(c => c.uid === attackerUid))) {
      renderAll();
      return;
    }
    return resolveAttackWithRender(G.player, attacker, opp, target);
  }).then(() => {
    if (G.onlineMode && Online.myRole === 'host') hostPushSnapshot();
    renderAll();
  });
}

function executeAttack(atkPl, attacker, defPl, target) {
  if (attacker.trigger === '攻撃時') {
    // 攻撃時リスナー発火
    [...atkPl.attackListeners].forEach(l => l.fn(attacker));
  }

  // オーラボーナス（c12 ホーリーベル +1/+1）を実ダメージに反映
  const atkBonus = getAuraBonus(atkPl);
  const atkVal = attacker.currentAtk + atkBonus.atk;

  if (target.type === 'face') {
    const hpBefore = defPl.hp;
    const actualFace = dealDamage(defPl, atkVal);
    addLog(`「${attacker.name}」がリーダーに${actualFace}点攻撃`, 'damage');
    // ドレイン：軽減後の実ダメージ分だけ回復（オーバーキル分は回復しない）
    const dealtFace = Math.max(0, Math.min(actualFace, hpBefore));
    if (attacker.keyword.includes('ドレイン') && dealtFace > 0) applyHeal(atkPl, dealtFace, attacker);

  } else if (target.type === 'unit') {
    const defender = target.card;
    const defBonus = getAuraBonus(defPl);
    const defVal = defender.currentAtk + defBonus.atk;

    // 先制のみ先攻扱い（速攻は召喚酔いなしのみ）
    const atkFirst = attacker.keyword.includes('先制');
    const defFirst = defender.keyword.includes('先制');

    // 1回の打撃：実ダメージ基準でドレイン回復と必殺を判定する。
    // 障壁で無効化されれば実ダメージ0で、ドレインも必殺も発動しない。
    const strike = (srcPl, src, dstPl, dst, val) => {
      const dealt = dealDamageToUnit(dst, val);
      if (src.keyword.includes('ドレイン') && dealt > 0) applyHeal(srcPl, dealt, src);
      // 必殺：ダメージを与えたときに相手を破壊する
      if (src.keyword.includes('必殺') && dealt > 0 &&
          dst.currentHp + getAuraBonus(dstPl).hp > 0) {
        dst.currentHp = -getAuraBonus(dstPl).hp; // 実効HPを0にする
      }
      return dealt;
    };

    const defHpBefore = defender.currentHp + defBonus.hp;
    let dealtToDef = 0;
    if (atkFirst && !defFirst) {
      dealtToDef = strike(atkPl, attacker, defPl, defender, atkVal);
      if (defender.currentHp + defBonus.hp > 0) {
        strike(defPl, defender, atkPl, attacker, defVal);
      }
    } else if (!atkFirst && defFirst) {
      strike(defPl, defender, atkPl, attacker, defVal);
      if (attacker.currentHp + atkBonus.hp > 0) {
        dealtToDef = strike(atkPl, attacker, defPl, defender, atkVal);
      }
    } else {
      // Simultaneous
      dealtToDef = strike(atkPl, attacker, defPl, defender, atkVal);
      strike(defPl, defender, atkPl, attacker, defVal);
    }

    // 貫通: 超過ダメージ分だけ本体へ（必殺によるHP0化は超過に含めない。
    // ケルベロス等の上限がある場合は上限後のダメージで超過を計算する）
    const cappedAtkVal = cappedUnitDamage(defender, atkVal);
    if (hasPenetrate(attacker, atkPl) && dealtToDef > 0 && cappedAtkVal > defHpBefore) {
      dealDamage(defPl, cappedAtkVal - defHpBefore);
      addLog('貫通ダメージ！', 'damage');
    }

    addLog(`「${attacker.name}」が「${defender.name}」を攻撃`, null);
  }

  attacker.hasAttacked = true;
  attacker.sleepAttacked = false; // 実際に攻撃したので睡眠由来ではない
  attacker.sleeping = false;
  G.selectedCard = null;
  G.phase = 'main';
  const bar = document.getElementById('card-confirm-bar');
  bar.classList.remove('active');
  document.getElementById('confirm-play-btn').style.display = '';
  document.getElementById('confirm-cancel-btn').textContent = 'キャンセル';
  showCardDetail(null);
}

// ===== SEARCH MODAL (アリアドネの糸 / パンドラの箱) =====
// 候補だけを同名まとめて表示する（デッキ全体は見せない）
// 選択モーダル共通：サーチ（c103/c104）／フギン上4枚（c113）／ムニン墓地回収（c114）
function choiceCandidates(effect) {
  if (effect.kind === 'lookTop') return G.player.deck.slice(0, effect.amount || 4);
  if (effect.kind === 'recoverSpell') return graveyardSpells(G.player);
  if (effect.kind === 'recoverUnit') return graveyardUnits(G.player);
  if (effect.kind === 'revive' || effect.kind === 'reviveMulti') return graveyardUnits(G.player);
  return searchCandidates(G.player, effect);
}
function cardTileHtml(card, count) {
  const kwTitle = (typeof glossaryLinesForCard === 'function')
    ? glossaryLinesForCard(card).join('\n') : '';
  const kw = card.keyword ? `<div style="font-size:0.68rem;color:#e2b4ff;padding:0 4px" title="${kwTitle}">${card.keyword}</div>` : '';
  const eff = card.effect ? `<div style="font-size:0.68rem;color:#aaa;padding:2px 5px 6px;line-height:1.35;text-align:left">${card.effect}</div>` : '';
  const countBadge = count > 1
    ? `<span style="position:absolute;top:3px;left:3px;background:rgba(0,0,0,0.72);color:#ffd76a;border-radius:999px;padding:0 6px;font-size:0.72rem;font-weight:bold">×${count}</span>`
    : '';
  const fallbackIcon = card.type === 'スペル' ? '✨' : card.type === '陣地' ? '🏯' : '⚔️';
  const stats = card.type === 'ユニット' ? `<div style="font-size:0.78rem;color:#ccc">${card.atk}/${card.hp}</div>` : '';
  return `<div style="position:relative;line-height:0">` +
      `<img class="search-card-img" src="card/${card.id}.jpg" alt="${card.name}" ` +
        `style="width:100%;aspect-ratio:1/1;object-fit:cover;display:block" ` +
        `onerror="this.style.display='none';this.nextElementSibling.style.display='flex'">` +
      `<div style="display:none;width:100%;aspect-ratio:1/1;align-items:center;justify-content:center;font-size:2rem;background:#23233d">${fallbackIcon}</div>` +
      countBadge +
      `<span style="position:absolute;top:3px;right:3px;background:var(--accent,#4a6cf7);color:#fff;border-radius:50%;width:20px;height:20px;line-height:20px;font-size:0.75rem;font-weight:bold">${card.cost}</span>` +
    `</div>` +
    `<div style="font-weight:bold;padding:4px 4px 0;line-height:1.3">${card.name}</div>` +
    `${stats}${kw}${eff}`;
}
const CARD_TILE_STYLE = 'background:#2d2d4e;border:2px solid #555;border-radius:8px;padding:0;color:#fff;cursor:pointer;width:108px;font-size:0.8rem;text-align:center;overflow:hidden;flex-shrink:0;';

function showSearchModal(effect, sourceName) {
  let modal = document.getElementById('modal-search');
  if (!modal) {
    modal = document.createElement('div');
    modal.id = 'modal-search';
    modal.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.75);display:flex;align-items:center;justify-content:center;z-index:9999;';
    modal.innerHTML = `
      <div style="background:#1a1a2e;border:2px solid #a855f7;border-radius:12px;padding:1rem 0.7rem;max-width:560px;width:94%;max-height:88vh;overflow-y:auto;text-align:center;">
        <div id="search-modal-title" style="font-size:1.1rem;color:#e2b4ff;margin-bottom:0.8rem;font-weight:bold;"></div>
        <div id="search-list" style="display:flex;flex-wrap:nowrap;overflow-x:auto;gap:0.55rem;justify-content:safe center;align-items:flex-start;margin-bottom:0.5rem;padding:2px 2px 8px;"></div>
        <button id="search-confirm-btn" style="display:none;background:#7c3aed;border:1px solid #a855f7;border-radius:6px;color:#fff;padding:0.5rem 1.6rem;cursor:pointer;font-size:0.95rem;font-weight:bold;">決定</button>
      </div>`;
    document.body.appendChild(modal);
  }
  let subtitle;
  if (effect.kind === 'lookTop') {
    subtitle = `デッキの上${Math.min(effect.amount || 4, G.player.deck.length)}枚から1枚選んでください（残りはデッキの下へ）`;
  } else if (effect.kind === 'recoverSpell') {
    subtitle = '墓地のスペルを1枚選んでください';
  } else if (effect.kind === 'recoverUnit') {
    subtitle = '墓地のユニットを1枚選んでください';
  } else if (effect.kind === 'revive') {
    subtitle = '墓地のユニットを1体選んでください（速攻を得て、相手ターン終了時に破壊されます）';
  } else if (effect.kind === 'reviveMulti') {
    const maxCount = (G.searchMode && G.searchMode.maxCount) || effect.count || 2;
    subtitle = `墓地のユニットを${maxCount}体まで選んで場に出してください（選ばずに決定もできます）`;
  } else {
    const f = effect.filter || {};
    const range = f.maxCost !== undefined ? `コスト${f.maxCost}以下の${f.type || 'ユニット'}`
      : f.minCost !== undefined ? `コスト${f.minCost}以上の${f.type || 'ユニット'}` : (f.type || 'ユニット');
    subtitle = `デッキから${range}を1枚選んでください`;
  }
  document.getElementById('search-modal-title').innerHTML =
    `${sourceName}<br><span style="font-size:0.85rem;color:#ccc;">${subtitle}</span>`;
  const list = document.getElementById('search-list');
  list.innerHTML = '';
  const candidates = choiceCandidates(effect);
  let tiles;
  if (effect.kind === 'lookTop') {
    // 上4枚はそのままの順序で1枚ずつ表示する
    tiles = candidates.map(card => ({card, count: 1}));
  } else {
    // 同名をまとめて枚数表示、コスト順
    const grouped = new Map();
    candidates.forEach(c => {
      if (!grouped.has(c.id)) grouped.set(c.id, {card: c, count: 0});
      grouped.get(c.id).count++;
    });
    tiles = [...grouped.values()]
      .sort((a, b) => a.card.cost - b.card.cost || a.card.name.localeCompare(b.card.name, 'ja'));
  }
  const isMulti = effect.kind === 'reviveMulti';
  const maxCount = isMulti
    ? Math.min((G.searchMode && G.searchMode.maxCount) || effect.count || 2,
        candidates.length)
    : 1;
  const selected = new Map(); // id -> 選択数（同名複数選択可）
  const confirmBtn = document.getElementById('search-confirm-btn');
  const selectedTotal = () => [...selected.values()].reduce((a, b) => a + b, 0);
  const updateMultiUi = () => {
    if (!isMulti) return;
    confirmBtn.style.display = 'inline-block';
    confirmBtn.textContent = `決定（${selectedTotal()}/${maxCount}体）`;
    list.querySelectorAll('button[data-card-id]').forEach(btn => {
      const n = selected.get(btn.dataset.cardId) || 0;
      btn.style.borderColor = n > 0 ? '#ffd76a' : '#555';
      btn.style.boxShadow = n > 0 ? '0 0 0 2px #ffd76a' : '';
      const badge = btn.querySelector('.multi-selected-badge');
      if (badge) {
        badge.textContent = n > 0 ? `選択中×${n}` : '';
        badge.style.display = n > 0 ? 'block' : 'none';
      }
    });
  };
  tiles.forEach(({card, count}) => {
    const btn = document.createElement('button');
    btn.style.cssText = CARD_TILE_STYLE;
    btn.dataset.cardId = card.id;
    btn.innerHTML = cardTileHtml(card, count) +
      (isMulti ? '<div class="multi-selected-badge" style="display:none;background:#ffd76a;color:#111;font-weight:bold;font-size:0.75rem;padding:2px 0"></div>' : '');
    btn.onclick = () => {
      if (!isMulti) { completeSearchChoice(card.id); return; }
      const n = selected.get(card.id) || 0;
      if (n >= count || selectedTotal() >= maxCount) {
        // 上限まで選んだタイルを再タップしたら1つ外す
        if (n > 0) selected.set(card.id, n - 1);
      } else {
        selected.set(card.id, n + 1);
      }
      if ((selected.get(card.id) || 0) === 0) selected.delete(card.id);
      updateMultiUi();
    };
    list.appendChild(btn);
  });
  if (confirmBtn) {
    confirmBtn.style.display = isMulti ? 'inline-block' : 'none';
    confirmBtn.onclick = isMulti
      ? () => completeMultiReviveChoice([...selected.entries()]
          .flatMap(([id, n]) => Array(n).fill(id)))
      : null;
  }
  updateMultiUi();
  modal.style.display = 'flex';
}

// 選択の確定（ローカル）。オンラインGuestは選択をHostへ送り、
// Hostは search-choice アクションで検証して適用する
function completeSearchChoice(cardId) {
  if (!G.searchMode) return;
  const effect = G.searchMode.effect;
  const slot = G.searchMode.slot;
  let picked = null;
  if (effect.kind === 'lookTop') {
    picked = G.player.deck.slice(0, effect.amount || 4).find(c => c.id === cardId);
  } else if (effect.kind === 'recoverSpell') {
    picked = graveyardSpells(G.player).find(c => c.id === cardId);
  } else if (effect.kind === 'recoverUnit') {
    picked = graveyardUnits(G.player).find(c => c.id === cardId);
  } else if (effect.kind === 'revive') {
    picked = graveyardUnits(G.player).find(c => c.id === cardId);
  } else {
    picked = G.player.deck.find(c => c.id === cardId && searchFilterMatch(c, effect.filter));
  }
  if (!picked) return;
  G.searchMode = null;
  G.phase = 'main';
  const modal = document.getElementById('modal-search');
  if (modal) modal.style.display = 'none';
  if (effect.kind === 'lookTop') resolveLookTopPick(G.player, effect.amount || 4, picked);
  else if (effect.kind === 'recoverSpell') recoverSpellFromGraveyard(G.player, picked);
  else if (effect.kind === 'recoverUnit') recoverFromGraveyard(G.player, picked);
  else if (effect.kind === 'revive') reviveUnitFromGraveyard(G.player, picked, slot);
  else resolveSearchPick(G.player, effect, picked);
  if (G.onlineMode && !G._applyingGuestAction) {
    if (Online.myRole === 'host') hostPushSnapshot();
    else sendAction({ type: 'search-choice', cardId, kind: effect.kind });
  }
  renderAll();
}

// アズラエル（c140）：墓地ユニットを最大2体まで選んで場に出す確定処理。
// 0体での決定も可（出さない選択）。オンラインGuestはID列をHostへ送り、
// Hostは search-choice アクションで検証して適用する。
function completeMultiReviveChoice(cardIds) {
  if (!G.searchMode || G.searchMode.effect.kind !== 'reviveMulti') return;
  const effect = G.searchMode.effect;
  const maxCount = Math.min(G.searchMode.maxCount || effect.count || 2,
    FIELD_SLOTS - G.player.field.length);
  const ids = (Array.isArray(cardIds) ? cardIds : []).slice(0, Math.max(0, maxCount));
  G.searchMode = null;
  G.phase = 'main';
  const modal = document.getElementById('modal-search');
  if (modal) modal.style.display = 'none';
  ids.forEach(id => {
    const entry = graveyardUnits(G.player).find(c => c.id === id);
    if (entry) reviveUnitFromGraveyard(G.player, entry, undefined,
      { grantHaste: false, returnAtOppEot: false });
  });
  if (G.onlineMode && !G._applyingGuestAction) {
    if (Online.myRole === 'host') hostPushSnapshot();
    else sendAction({ type: 'search-choice', cardIds: ids, kind: effect.kind });
  }
  renderAll();
}

// ===== 墓地一覧モーダル =====
function showGraveyardModal(side) {
  const pl = side === 'enemy' ? G.enemy : G.player;
  if (!pl) return;
  const grave = ensureGraveyard(pl);
  let modal = document.getElementById('modal-graveyard');
  if (!modal) {
    modal = document.createElement('div');
    modal.id = 'modal-graveyard';
    modal.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.75);display:flex;align-items:center;justify-content:center;z-index:9998;';
    modal.innerHTML = `
      <div style="background:#1a1a2e;border:2px solid #6b7280;border-radius:12px;padding:1rem 0.7rem;max-width:560px;width:94%;max-height:88vh;overflow-y:auto;text-align:center;">
        <div id="graveyard-modal-title" style="font-size:1.1rem;color:#e5e7eb;margin-bottom:0.8rem;font-weight:bold;"></div>
        <div id="graveyard-list" style="display:flex;flex-wrap:wrap;gap:0.55rem;justify-content:center;align-items:flex-start;margin-bottom:0.5rem;padding:2px;"></div>
        <button id="graveyard-close" style="background:#374151;border:1px solid #6b7280;border-radius:6px;color:#fff;padding:0.45rem 1.4rem;cursor:pointer;font-size:0.9rem;">閉じる</button>
      </div>`;
    document.body.appendChild(modal);
    modal.querySelector('#graveyard-close').onclick = () => { modal.style.display = 'none'; };
    modal.onclick = (e) => { if (e.target === modal) modal.style.display = 'none'; };
  }
  document.getElementById('graveyard-modal-title').textContent =
    `${side === 'enemy' ? '相手' : '自分'}の墓地（${grave.length}枚）`;
  const list = document.getElementById('graveyard-list');
  list.innerHTML = '';
  if (grave.length === 0) {
    list.innerHTML = '<div style="color:#9ca3af;font-size:0.9rem;padding:1rem;">墓地は空です</div>';
  } else {
    // 同名をまとめて枚数表示、コスト順
    const grouped = new Map();
    grave.forEach(c => {
      if (!grouped.has(c.id)) grouped.set(c.id, {card: c, count: 0});
      grouped.get(c.id).count++;
    });
    [...grouped.values()]
      .sort((a, b) => a.card.cost - b.card.cost || a.card.name.localeCompare(b.card.name, 'ja'))
      .forEach(({card, count}) => {
        const tile = document.createElement('div');
        tile.style.cssText = CARD_TILE_STYLE + 'cursor:default;';
        tile.innerHTML = cardTileHtml(card, count);
        list.appendChild(tile);
      });
  }
  modal.style.display = 'flex';
}

// ===== SIGIL CHOICE MODAL (天魔の魔女：追加時・使用時の種類選択) =====
// 使用できるシジル一覧（自分のシジル＋天魔の魔女で追加したもの）
function availableSigils(pl) {
  const ids = [pl.sigil.id, ...(pl.extraSigils || [])];
  return SIGIL_LIST.filter(s => ids.includes(s.id));
}
function addExtraSigil(pl, sigil) {
  pl.extraSigils = pl.extraSigils || [];
  if (sigil.id !== pl.sigil.id && !pl.extraSigils.includes(sigil.id)) {
    pl.extraSigils.push(sigil.id);
  }
  addLog(`天魔の魔女：シジル「${sigil.name}」が追加された`, 'important');
}
function showSigilChoiceModal(title, sigils, onChoose, cancelable) {
  let modal = document.getElementById('modal-sigil-choice');
  if (!modal) {
    modal = document.createElement('div');
    modal.id = 'modal-sigil-choice';
    modal.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.75);display:flex;align-items:center;justify-content:center;z-index:9999;';
    modal.innerHTML = `
      <div style="background:#1a1a2e;border:2px solid #a855f7;border-radius:12px;padding:1.5rem;max-width:420px;width:92%;text-align:center;">
        <div style="font-size:1.1rem;color:#e2b4ff;margin-bottom:1rem;font-weight:bold;">🧙‍♀️ 天魔の魔女<br><span style="font-size:0.85rem;color:#ccc;" id="sigil-choice-title"></span></div>
        <div id="sigil-choice-list" style="display:flex;flex-wrap:wrap;gap:0.6rem;justify-content:center;margin-bottom:1rem;"></div>
        <button id="sigil-choice-cancel" style="background:#2d2d4e;border:2px solid #555;border-radius:8px;padding:0.5rem 1.2rem;color:#fff;cursor:pointer;font-size:0.85rem;">キャンセル</button>
      </div>`;
    document.body.appendChild(modal);
  }
  document.getElementById('sigil-choice-title').textContent = title;
  const list = document.getElementById('sigil-choice-list');
  list.innerHTML = '';
  sigils.forEach(s => {
    const btn = document.createElement('button');
    const isOwn = G.player.sigil.id === s.id;
    btn.style.cssText = `background:${isOwn ? '#6d28d9' : '#2d2d4e'};border:2px solid ${isOwn ? '#a855f7' : '#555'};border-radius:8px;padding:0.6rem 0.8rem;color:#fff;cursor:pointer;min-width:100px;font-size:0.85rem;`;
    btn.innerHTML = `<div style="font-size:1.3rem">${s.icon}</div><div style="font-weight:bold">${s.name}</div><div style="font-size:0.75rem;color:#aaa;margin-top:2px">${s.desc}</div>`;
    btn.onclick = () => {
      modal.style.display = 'none';
      onChoose(s);
    };
    list.appendChild(btn);
  });
  const cancelBtn = document.getElementById('sigil-choice-cancel');
  cancelBtn.style.display = cancelable ? '' : 'none';
  cancelBtn.onclick = () => {
    modal.style.display = 'none';
  };
  modal.style.display = 'flex';
}

// ===== HERO POWER =====
function getSigilCost() {
  return Math.max(0, 2 - (G.player.sigilDiscount || 0));
}

// 対象選択中のシジル種類（天魔の魔女で選んだ種類。未選択なら自分のシジル）
function currentSigilId() {
  return G.pendingSigilId || (G.player.sigil || selectedSigil).id;
}

// シジル使用上限（基本上限＋オースティンのこのターン分）
function sigilUseLimit(pl) {
  return (pl.sigilMaxUse || 1) + (pl.sigilBonusUses || 0);
}

// ファミリア c143：場にいる間、相手の手札が見える（無効化で止まる）
function hasRevealHand(pl) {
  return (pl.field || []).some(c => c.type === 'ユニット' && !isEffectNullified(c) &&
    getCardEffects(c, 'aura').some(e => e.kind === 'revealHand'));
}

// フィル・ハイン c146：自分がシジルを使用するたび+1/+1（複製発動も1回分）
function onSigilUsed(pl) {
  (pl.field || []).forEach(c => {
    if (c.type !== 'ユニット' || isEffectNullified(c)) return;
    getCardEffects(c, 'sigilUse').forEach(e => {
      if (e.kind !== 'growOnSigil') return;
      c.currentAtk += e.atk || 0;
      c.currentHp += e.hp || 0;
      c.hp += e.hp || 0;
      if (typeof animBuff === 'function') animBuff(c);
      addLog(`${c.name}：シジルに呼応して+${e.atk || 0}/+${e.hp || 0}（${c.currentAtk}/${c.currentHp}）`, 'heal');
    });
  });
}

// フォルトゥナ c111：場にいる数だけシジル使用時に複製発動する
function fortunaCount(pl) {
  return (pl.field || []).filter(c =>
    c.aiRole === 'sigilSynergy' && c.type === 'ユニット' && !isEffectNullified(c)).length;
}

// フォルトゥナ複製の対象選択を離れたら、残りの複製は打ち切る。
// キューが残ると useSigil が永久に弾かれてシジルが使えなくなるため、
// 別の行動（手札選択・攻撃・ターン終了等）へ移る経路で必ず呼ぶ。
function clearSigilEcho() {
  G.sigilEchoQueue = 0;
  G.pendingSigilId = null;
  G.pendingSigilEcho = false;
  G.sigilPlaceSelect = null;
}

function useSigil() {
  if (!G.isPlayerTurn || G.gameOver) return;
  if ((G.sigilEchoQueue || 0) > 0) {
    // 複製発動の対象選択中なら弾く。対象選択フェーズでないのにキューが
    // 残っている場合は打ち切り漏れなので、自己回復して通常使用に戻す
    if (G.phase === 'hero-targeting' || G.phase === 'sigil-place-select') return;
    clearSigilEcho();
  }
  if (G.player.sigilUseCount >= sigilUseLimit(G.player)) return;
  const cost = getSigilCost();
  if (G.player.mana < cost) return;

  // 天魔の魔女でシジル追加済みなら、使うたびに種類を選ぶ
  if ((G.player.extraSigils || []).length > 0) {
    showSigilChoiceModal('使用するシジルを選んでください', availableSigils(G.player),
      chosen => proceedSigil(chosen), true);
    return;
  }
  proceedSigil(G.player.sigil);
}

function proceedSigil(hp, opts) {
  const echo = !!(opts && opts.echo); // フォルトゥナ複製発動（0コスト・回数不消費）
  const needsTarget = ['burn', 'heal', 'buff', 'debuff'].includes(hp.id);

  if (hp.id === 'mid') {
    // 召喚シジル：出す枠を選んでから確定する（キャンセル時は無消費）
    if (G.player.field.length >= FIELD_SLOTS) {
      document.getElementById('ctrl-status').textContent = 'フィールドが満員です';
      document.getElementById('ctrl-status').style.color = 'var(--gold)';
      if (echo) G.sigilEchoQueue = 0; // 複製分は満員で不発（残りも打ち切り）
      return;
    }
    G.phase = 'sigil-place-select';
    G.sigilPlaceSelect = { sigilId: hp.id, echo };
    G.selectedCard = null;
    document.getElementById('ctrl-status').textContent =
      echo ? '召喚する枠を選択（フォルトゥナ複製：召喚）' : '召喚する枠を選択（召喚）';
    document.getElementById('ctrl-status').style.color = 'var(--gold)';
    setCancelTargetVisible(true);
    renderAll();
    return;
  }

  if (needsTarget) {
    G.pendingSigilId = hp.id;
    G.pendingSigilEcho = echo;
    G.phase = 'hero-targeting';
    G.selectedCard = null;
    document.getElementById('ctrl-status').textContent =
      echo ? `シジル対象を選択 (フォルトゥナ複製：${hp.name})` : `シジル対象を選択 (${hp.name})`;
    document.getElementById('ctrl-status').style.color = 'var(--gold)';
    setCancelTargetVisible(true);
    renderAll();
    return;
  }

  executeSigil(null, hp, undefined, { echo });
}

// 召喚シジルの枠選択：タップした空き枠にフェアリーを召喚して確定する
function chooseSigilPlacementSlot(slot) {
  if (G.phase !== 'sigil-place-select' || !G.sigilPlaceSelect) return;
  const hp = SIGIL_LIST.find(s => s.id === G.sigilPlaceSelect.sigilId) || G.player.sigil;
  const echo = !!G.sigilPlaceSelect.echo;
  G.sigilPlaceSelect = null;
  executeSigil(null, hp, slot, { echo });
}

function executeSigil(target, sigilOverride, slot, opts) {
  const hp = sigilOverride
    || SIGIL_LIST.find(s => s.id === G.pendingSigilId)
    || G.player.sigil;
  const echo = !!(opts && opts.echo) || !!G.pendingSigilEcho;
  G.pendingSigilId = null;
  G.pendingSigilEcho = false;
  const onlineAction = buildOnlineAction('use-sigil', target,
    hp.id === 'mid' ? { sigilId: hp.id, slot, echo } : { sigilId: hp.id, echo });
  const sigilSnap = captureSigilSnapshot(G.player, G.enemy, target);
  if (!echo) {
    G.player.mana -= getSigilCost();
    G.player.sigilUseCount++;
  }
  const logPrefix = echo ? 'フォルトゥナ複製：シジル発動：' : 'シジル発動：';

  // 対象制限：マイナス効果（焦熱・衰弱）は相手側のみ、回復・バフ（治癒・鼓舞）は自軍側のみ
  const refundSigil = () => {
    if (!echo) {
      G.player.mana += getSigilCost();
      G.player.sigilUseCount--;
    }
    G.phase = 'main';
    clearTargetPrompt();
    renderAll();
    // 複製分の無効対象は複製を失わず対象選択に戻る（キャンセルで打ち切り可）
    if (echo && (G.sigilEchoQueue || 0) > 0 && !G.gameOver) proceedSigil(hp, { echo: true });
  };
  const targetInEnemy = target && target.card && G.enemy.field.includes(target.card);
  const targetInAlly = target && target.card && G.player.field.includes(target.card);

  switch(hp.id) {
    case 'burn':
      if (target && target.type === 'face') { dealDamage(G.enemy, 1); }
      else if (targetInEnemy) { dealDamageToUnit(target.card, 1); }
      else if (target && target.card) { refundSigil(); return; }
      else dealDamage(G.enemy, 1);
      addLog(logPrefix + '焦熱', 'damage');
      break;
    case 'mid':
      if (G.player.field.length >= FIELD_SLOTS) { refundSigil(); return; }
      spawnToken(G.player, {id:'tok_mid', name:'フェアリー', type:'ユニット', cost:1, atk:1, hp:1, keyword:'', trigger:'', effect:''}, slot);
      addLog(logPrefix + '召喚', 'important');
      break;
    case 'draw':
      drawCard(G.player);
      addLog(logPrefix + '叡智', 'important');
      break;
    case 'heal':
      if (target && target.type === 'ally') applyHeal(G.player, 2, null);
      else if (targetInAlly) target.card.currentHp = Math.min(target.card.hp, target.card.currentHp + 2);
      else if (target && target.card) { refundSigil(); return; }
      else applyHeal(G.player, 2, null);
      addLog(logPrefix + '治癒', 'heal');
      break;
    case 'buff':
      if (!targetInAlly) { refundSigil(); return; }
      target.card.currentAtk++;
      addLog(logPrefix + '鼓舞', 'heal');
      break;
    case 'debuff':
      if (!targetInEnemy) { refundSigil(); return; }
      applyDebuffToUnit(target.card, -1, 0);
      addLog(logPrefix + '衰弱', 'damage');
      break;
  }

  G.phase = 'main';
  clearTargetPrompt();
  cleanDeadUnits();
  onSigilUsed(G.player); // フィル・ハイン（複製発動も1回分）
  checkHp(G.enemy);

  // オンライン：シジル使用を送信
  if (G.onlineMode && !G._applyingGuestAction) {
    if (Online.myRole === 'host') {
      hostPushSnapshot();
    } else if (onlineAction) {
      sendAction(onlineAction);
    }
  }
  renderSigilResult(sigilSnap);

  // フォルトゥナ複製：通常使用なら場のフォルトゥナ数だけ、複製なら残り-1
  if (!echo) G.sigilEchoQueue = fortunaCount(G.player);
  else G.sigilEchoQueue = Math.max(0, (G.sigilEchoQueue || 0) - 1);
  if (G.sigilEchoQueue > 0 && !G.gameOver) {
    proceedSigil(hp, { echo: true });
  }
}
