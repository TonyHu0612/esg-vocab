(() => {
  'use strict';

  const WORDS = Array.isArray(window.ESG_WORDS) ? window.ESG_WORDS : [];
  const WORD_MAP = new Map(WORDS.map(w => [w.id, w]));
  const STORAGE_KEY = 'esg_vocab_state_v1';
  const DAY_MS = 24 * 60 * 60 * 1000;

  // ==================== 状态与持久化 ====================
  const defaultState = () => ({
    progress: {}, // { [id]: { reps, interval, ease, due, status, lapses, lastReviewed } }
    stars: {},    // { [id]: true }
    notes: {},    // { [id]: string }
    history: {},  // { 'YYYY-MM-DD': count }
    streak: 0,
    lastStudyDate: null,
    settings: {
      theme: 'light',
      dir: 'en2zh', // 'en2zh' | 'zh2en'
      dailyGoal: 15,
      batchSize: 10,
      autoAudio: false,
      speechRate: 0.9,
      showNoteFront: true
    }
  });

  function loadState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return defaultState();
      const parsed = JSON.parse(raw);
      const base = defaultState();
      return {
        ...base,
        ...parsed,
        settings: { ...base.settings, ...(parsed.settings || {}) }
      };
    } catch {
      return defaultState();
    }
  }

  let state = loadState();

  function saveState() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch (e) {
      console.warn('Save failed:', e);
    }
  }

  function todayStr(offsetDays = 0) {
    const d = new Date(Date.now() + offsetDays * DAY_MS);
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }

  function getProgress(id) {
    return state.progress[id] || {
      reps: 0,
      interval: 0,
      ease: 2.5,
      due: 0,
      status: 'new', // 'new' | 'learning' | 'review' | 'mastered'
      lapses: 0,
      lastReviewed: 0
    };
  }

  function getNote(word) {
    if (Object.prototype.hasOwnProperty.call(state.notes, word.id)) {
      return state.notes[word.id];
    }
    return word.note || '';
  }

  function isStarred(id) {
    return Boolean(state.stars[id]);
  }

  function isDue(id) {
    const p = state.progress[id];
    if (!p) return true;
    return p.due <= Date.now();
  }

  // ==================== SM-2 间隔重复算法 ====================
  function computeNext(p, rating) {
    const now = Date.now();
    let reps = p.reps || 0;
    let interval = p.interval || 0;
    let ease = p.ease || 2.5;
    let lapses = p.lapses || 0;
    let status = p.status || 'new';
    let due = now;

    if (rating === 1) {
      // 重来
      reps = 0;
      interval = 0;
      lapses += 1;
      ease = Math.max(1.3, +(ease - 0.2).toFixed(2));
      status = 'learning';
      due = now + 10 * 60 * 1000;
    } else if (rating === 2) {
      // 模糊
      interval = reps === 0 ? 1 : Math.max(1, Math.round(interval * 1.2));
      ease = Math.max(1.3, +(ease - 0.15).toFixed(2));
      reps = Math.max(1, reps);
      status = 'learning';
      due = now + interval * DAY_MS;
    } else if (rating === 3) {
      // 认识
      if (reps === 0) interval = 1;
      else if (reps === 1) interval = 3;
      else interval = Math.max(4, Math.round(interval * ease));
      reps += 1;
      status = interval >= 7 ? 'mastered' : 'review';
      due = now + interval * DAY_MS;
    } else if (rating === 4) {
      // 掌握
      if (reps === 0) interval = 4;
      else interval = Math.max(7, Math.round(interval * ease * 1.3));
      ease = +(ease + 0.15).toFixed(2);
      reps += 1;
      status = 'mastered';
      due = now + interval * DAY_MS;
    }

    return { reps, interval, ease, due, status, lapses, lastReviewed: now };
  }

  function formatInterval(p, rating) {
    if (rating === 1) return '10分钟';
    const next = computeNext(p, rating);
    const d = next.interval;
    if (d < 1) return '今天';
    if (d < 30) return `${d}天`;
    const months = (d / 30).toFixed(1).replace(/\.0$/, '');
    return `${months}月`;
  }

  function recordStudyActivity() {
    const t = todayStr();
    const y = todayStr(-1);
    state.history[t] = (state.history[t] || 0) + 1;
    if (state.lastStudyDate !== t) {
      if (state.lastStudyDate === y) {
        state.streak = (state.streak || 0) + 1;
      } else {
        state.streak = 1;
      }
      state.lastStudyDate = t;
    }
  }

  // ==================== DOM 工具 ====================
  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => Array.from(document.querySelectorAll(sel));

  let toastTimer = null;
  function showToast(msg) {
    const el = $('#toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 1800);
  }

  function statusLabel(status) {
    if (status === 'mastered') return '已掌握';
    if (status === 'review') return '巩固中';
    if (status === 'learning') return '待强化';
    return '新词';
  }

  // ==================== 语音朗读 ====================
  let enVoice = null;
  function pickEnglishVoice() {
    if (!('speechSynthesis' in window)) return null;
    const voices = window.speechSynthesis.getVoices();
    if (!voices.length) return null;
    enVoice =
      voices.find(v => /en-US/i.test(v.lang) && /Samantha|Google|Microsoft|Natural|Daniel/i.test(v.name)) ||
      voices.find(v => /^en-US$/i.test(v.lang)) ||
      voices.find(v => /^en/i.test(v.lang)) ||
      null;
    return enVoice;
  }

  if ('speechSynthesis' in window) {
    pickEnglishVoice();
    window.speechSynthesis.onvoiceschanged = pickEnglishVoice;
  }

  function speakText(text) {
    if (!('speechSynthesis' in window)) {
      showToast('当前浏览器不支持语音朗读');
      return;
    }
    try {
      window.speechSynthesis.cancel();
      const clean = String(text || '')
        .replace(/\(CO2\)/g, 'C O 2')
        .replace(/\n+/g, '. ');
      const u = new SpeechSynthesisUtterance(clean);
      u.lang = 'en-US';
      u.rate = Number(state.settings.speechRate) || 0.9;
      if (enVoice) u.voice = enVoice;
      window.speechSynthesis.speak(u);
    } catch {
      showToast('朗读启动失败');
    }
  }

  // ==================== 主题与顶部栏 ====================
  function applyTheme() {
    document.documentElement.setAttribute('data-theme', state.settings.theme);
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) {
      meta.setAttribute('content', state.settings.theme === 'dark' ? '#0e1614' : '#1B7A68');
    }
  }

  function updateTopbar() {
    const today = state.history[todayStr()] || 0;
    const goal = Number(state.settings.dailyGoal) || 15;
    $('#topbarSub').textContent = `今日已学 ${today} / ${goal} 词`;
    const pct = Math.min(100, Math.round((today / goal) * 100));
    $('#dailyProgressFill').style.width = `${pct}%`;
    $('#dirLabel').textContent = state.settings.dir === 'en2zh' ? 'EN→中' : '中→EN';
  }

  function updateScopeCounts() {
    const dueCount = WORDS.filter(w => isDue(w.id)).length;
    const hlCount = WORDS.filter(w => w.highlight).length;
    const starCount = WORDS.filter(w => isStarred(w.id)).length;
    $('#cnt-due').textContent = dueCount;
    $('#cnt-highlight').textContent = hlCount;
    $('#cnt-starred').textContent = starCount;
    $('#cnt-all').textContent = WORDS.length;
  }

  // ==================== Tab 切换 ====================
  let currentTab = 'study';
  function switchTab(tab) {
    currentTab = tab;
    $$('.view').forEach(v => v.classList.toggle('active', v.id === `view-${tab}`));
    $$('.nav-item').forEach(b => b.classList.toggle('active', b.dataset.tab === tab));
    if (tab === 'list') renderWordList();
    if (tab === 'stats') renderStats();
    if (tab === 'study') {
      updateScopeCounts();
      if (!sessionQueue.length) buildStudyQueue(false);
    }
  }

  // ==================== 范围过滤工具 ====================
  function filterWordsByScope(scope) {
    if (scope === 'due') return WORDS.filter(w => isDue(w.id));
    if (scope === 'highlight') return WORDS.filter(w => w.highlight);
    if (scope === 'starred') return WORDS.filter(w => isStarred(w.id));
    if (scope === 'ESG概念' || scope === '金融词汇' || scope === '国际倡议') {
      return WORDS.filter(w => w.category === scope);
    }
    return WORDS.slice();
  }

  function shuffle(arr) {
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  }

  // ==================== 闪卡学习 ====================
  let currentScope = 'due';
  let shuffleMode = false;
  let sessionQueue = [];
  let sessionTotal = 0;
  let sessionDone = 0;
  let sessionRatings = { 1: 0, 2: 0, 3: 0, 4: 0 };
  let isFlipped = false;
  let currentWord = null;

  function buildStudyQueue(forceShuffle) {
    if (typeof forceShuffle === 'boolean') shuffleMode = forceShuffle;
    let pool = filterWordsByScope(currentScope);

    // 如果是待复习模式，优先排列“待强化/到期复习”，再排“新词”
    if (currentScope === 'due' && !shuffleMode) {
      pool.sort((a, b) => {
        const pa = getProgress(a.id);
        const pb = getProgress(b.id);
        const rank = (p) => (p.status === 'learning' ? 0 : p.status === 'review' ? 1 : p.status === 'new' ? 2 : 3);
        const ra = rank(pa);
        const rb = rank(pb);
        if (ra !== rb) return ra - rb;
        if (a.highlight !== b.highlight) return a.highlight ? -1 : 1; // 荧光笔重点词优先
        return a.id - b.id;
      });
    } else if (shuffleMode) {
      pool = shuffle(pool);
    }

    const batchSize = Number(state.settings.batchSize) || 10;
    sessionQueue = batchSize >= 999 ? pool : pool.slice(0, batchSize);
    sessionTotal = sessionQueue.length;
    sessionDone = 0;
    sessionRatings = { 1: 0, 2: 0, 3: 0, 4: 0 };
    renderCurrentCard();
  }

  function renderCurrentCard() {
    const card = $('#flashcard');
    const complete = $('#studyComplete');
    const actions = $('#studyActions');
    const sessionText = $('#sessionText');

    isFlipped = false;
    card.classList.remove('flipped', 'dragging');
    card.style.transform = '';
    $('#swipeLeftBadge').style.opacity = '0';
    $('#swipeRightBadge').style.opacity = '0';

    if (!sessionQueue.length) {
      currentWord = null;
      card.hidden = true;
      actions.hidden = true;
      complete.hidden = false;

      if (sessionTotal === 0) {
        $('#completeTitle').textContent =
          currentScope === 'starred' ? '还没有收藏词条' :
          currentScope === 'due' ? '今日复习已全部清空！' : '该分类暂无词条';
        $('#completeDesc').textContent =
          currentScope === 'starred' ? '在闪卡或词表中点亮星标即可加入收藏夹。' :
          currentScope === 'due' ? '你可以切换到「重点词」或「全部」继续预习。' : '换个范围试试吧。';
        $('#completeStats').innerHTML = '';
        $('#btnNextBatch').textContent = '去刷重点词';
      } else {
        $('#completeTitle').textContent = '本组学习完成！';
        $('#completeDesc').textContent = `已完成 ${sessionTotal} 个词条，碎片时间稳稳拿捏。`;
        $('#completeStats').innerHTML = `
          <div><b>${sessionRatings[4] + sessionRatings[3]}</b>认识/掌握</div>
          <div><b>${sessionRatings[2]}</b>模糊</div>
          <div><b>${sessionRatings[1]}</b>重来</div>
        `;
        $('#btnNextBatch').textContent = '再来一组';
      }
      sessionText.textContent = sessionTotal > 0 ? `已完成 ${sessionTotal} / ${sessionTotal}` : '0 个词条';
      return;
    }

    currentWord = sessionQueue[0];
    card.hidden = false;
    actions.hidden = false;
    complete.hidden = true;

    const p = getProgress(currentWord.id);
    const note = getNote(currentWord);
    const starred = isStarred(currentWord.id);
    const dir = state.settings.dir;

    sessionText.textContent = `本组 ${Math.min(sessionDone + 1, sessionTotal)} / ${sessionTotal}`;

    // 徽章
    $('#frontCat').textContent = currentWord.category;
    $('#frontCat').setAttribute('data-cat', currentWord.category);
    $('#backCat').textContent = currentWord.category;
    $('#backCat').setAttribute('data-cat', currentWord.category);
    $('#frontHl').hidden = !currentWord.highlight;
    $('#backHl').hidden = !currentWord.highlight;
    $('#frontStatus').textContent = statusLabel(p.status);
    $('#frontNum').textContent = `#${String(currentWord.id).padStart(3, '0')}`;

    // 正面内容
    if (dir === 'en2zh') {
      $('#frontWord').textContent = currentWord.term;
      $('#frontSub').textContent = '想一想中文释义与核心定义，再翻面核对';
    } else {
      $('#frontWord').textContent = currentWord.zh;
      $('#frontSub').textContent = '想一想对应的英文术语，再翻面核对';
    }

    const frontNoteEl = $('#frontNote');
    if (state.settings.showNoteFront && note) {
      frontNoteEl.textContent = `笔记：${note}`;
      frontNoteEl.hidden = false;
    } else {
      frontNoteEl.hidden = true;
    }

    // 背面内容
    $('#backTerm').textContent = currentWord.term;
    $('#backZh').textContent = currentWord.zh;
    $('#backEnDef').textContent = currentWord.enDef;
    $('#backZhDef').textContent = currentWord.zhDef;
    $('#backNote').textContent = note || '暂无笔记，点「编辑」添加';

    // 星标状态
    $('#btnStarFront').classList.toggle('starred', starred);
    $('#btnStarBack').classList.toggle('starred', starred);

    // 底部按钮状态
    $('#btnReveal').hidden = false;
    $('#rateRow').hidden = true;

    // 间隔预测文案
    $('#int-1').textContent = formatInterval(p, 1);
    $('#int-2').textContent = formatInterval(p, 2);
    $('#int-3').textContent = formatInterval(p, 3);
    $('#int-4').textContent = formatInterval(p, 4);

    // 滚动回顶部
    const scrollEl = card.querySelector('.card-body-scroll');
    if (scrollEl) scrollEl.scrollTop = 0;

    if (state.settings.autoAudio && dir === 'en2zh') {
      setTimeout(() => {
        if (currentWord && currentTab === 'study' && !isFlipped) {
          speakText(currentWord.term);
        }
      }, 220);
    }
  }

  function flipCard(forceState) {
    if (!currentWord) return;
    isFlipped = typeof forceState === 'boolean' ? forceState : !isFlipped;
    $('#flashcard').classList.toggle('flipped', isFlipped);
    $('#btnReveal').hidden = isFlipped;
    $('#rateRow').hidden = !isFlipped;
    if (isFlipped && state.settings.autoAudio && state.settings.dir === 'zh2en') {
      speakText(currentWord.term);
    }
  }

  function rateCurrent(rating) {
    if (!currentWord) return;
    const prev = getProgress(currentWord.id);
    const next = computeNext(prev, rating);
    state.progress[currentWord.id] = next;
    sessionRatings[rating] = (sessionRatings[rating] || 0) + 1;
    recordStudyActivity();
    saveState();

    const card = $('#flashcard');
    const dirX = rating === 1 ? -1 : 1;
    card.style.transition = 'transform 0.22s ease, opacity 0.22s ease';
    card.style.transform = `translateX(${dirX * 140}px) rotate(${dirX * 8}deg)`;
    card.style.opacity = '0';

    const ratedWord = sessionQueue.shift();
    if (rating === 1) {
      // 重来的词插回到后面再练一次
      const insertAt = Math.min(2, sessionQueue.length);
      sessionQueue.splice(insertAt, 0, ratedWord);
    } else {
      sessionDone += 1;
    }

    setTimeout(() => {
      card.style.transition = '';
      card.style.opacity = '';
      card.style.transform = '';
      updateTopbar();
      updateScopeCounts();
      renderCurrentCard();
    }, 180);
  }

  function toggleStar(id, fromBtn) {
    if (state.stars[id]) {
      delete state.stars[id];
      showToast('已取消收藏');
    } else {
      state.stars[id] = true;
      showToast('已加入收藏');
    }
    saveState();
    updateScopeCounts();
    if (currentWord && currentWord.id === id) {
      const s = isStarred(id);
      $('#btnStarFront').classList.toggle('starred', s);
      $('#btnStarBack').classList.toggle('starred', s);
    }
    if (detailWordId === id) {
      $('#btnDetailStar').classList.toggle('starred', isStarred(id));
    }
    if (fromBtn && currentTab === 'list') renderWordList();
  }

  // ==================== 闪卡滑动手势 ====================
  let dragStartX = 0;
  let dragStartY = 0;
  let dragging = false;
  let movedHorizontally = false;

  const cardEl = $('#flashcard');
  cardEl.addEventListener('pointerdown', (e) => {
    if (e.target.closest('button') || !currentWord) return;
    // 在背面滚动区域上下滚动时，避免误触翻卡
    dragStartX = e.clientX;
    dragStartY = e.clientY;
    dragging = true;
    movedHorizontally = false;
  });

  cardEl.addEventListener('pointermove', (e) => {
    if (!dragging || !currentWord) return;
    const dx = e.clientX - dragStartX;
    const dy = e.clientY - dragStartY;
    if (!movedHorizontally) {
      if (Math.abs(dx) > 12 && Math.abs(dx) > Math.abs(dy) * 1.2) {
        movedHorizontally = true;
        cardEl.classList.add('dragging');
      } else if (Math.abs(dy) > 14) {
        dragging = false;
        return;
      } else {
        return;
      }
    }
    const baseRot = isFlipped ? 180 : 0;
    const tilt = Math.max(-14, Math.min(14, dx / 18));
    cardEl.style.transform = `translateX(${dx}px) rotate(${tilt}deg) rotateY(${baseRot}deg)`;
    const ratio = Math.min(1, Math.abs(dx) / 90);
    if (dx < 0) {
      $('#swipeLeftBadge').style.opacity = String(ratio);
      $('#swipeRightBadge').style.opacity = '0';
    } else {
      $('#swipeRightBadge').style.opacity = String(ratio);
      $('#swipeLeftBadge').style.opacity = '0';
    }
  });

  function endDrag(e) {
    if (!dragging) return;
    const dx = e.clientX - dragStartX;
    dragging = false;
    cardEl.classList.remove('dragging');
    $('#swipeLeftBadge').style.opacity = '0';
    $('#swipeRightBadge').style.opacity = '0';

    if (movedHorizontally) {
      cardEl.style.transform = '';
      if (dx < -85) {
        rateCurrent(1);
      } else if (dx > 85) {
        rateCurrent(3);
      }
      // 阻止接下来的 click 误翻面
      cardEl.dataset.suppressClick = '1';
      setTimeout(() => { delete cardEl.dataset.suppressClick; }, 60);
    }
  }

  cardEl.addEventListener('pointerup', endDrag);
  cardEl.addEventListener('pointercancel', endDrag);

  cardEl.addEventListener('click', (e) => {
    if (e.target.closest('button')) return;
    if (cardEl.dataset.suppressClick) return;
    if (!currentWord) return;
    flipCard();
  });

  // ==================== 自测模式 ====================
  let quizScope = 'all';
  let quizMode = 'en2zh';
  let quizCount = 10;
  let quizQuestions = [];
  let quizIndex = 0;
  let quizCorrect = 0;
  let quizWrongItems = [];
  let quizAnswered = false;

  function maskTermInDef(def, term) {
    const clean = term.replace(/\([^)]*\)/g, '').trim();
    let masked = def;
    const parts = clean.split('/').map(s => s.trim()).filter(s => s.length >= 3);
    parts.forEach(part => {
      const esc = part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      masked = masked.replace(new RegExp(esc, 'gi'), '________');
    });
    const abbrMatch = term.match(/\(([A-Za-z0-9\s]+)\)/);
    if (abbrMatch && abbrMatch[1].trim().length >= 2) {
      const esc = abbrMatch[1].trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      masked = masked.replace(new RegExp(`\\b${esc}\\b`, 'g'), '___');
    }
    return masked;
  }

  function startQuiz() {
    let pool = filterWordsByScope(quizScope);
    if (pool.length < 4) {
      showToast('该范围词条不足 4 个，已自动切换为全部词库');
      pool = WORDS.slice();
    }
    const targetCount = Math.min(quizCount, pool.length);
    quizQuestions = shuffle(pool).slice(0, targetCount);
    quizIndex = 0;
    quizCorrect = 0;
    quizWrongItems = [];

    $('#quizSetup').hidden = true;
    $('#quizResult').hidden = true;
    $('#quizActive').hidden = false;
    renderQuizQuestion();
  }

  function renderQuizQuestion() {
    const w = quizQuestions[quizIndex];
    quizAnswered = false;

    $('#quizProgressText').textContent = `${quizIndex + 1} / ${quizQuestions.length}`;
    $('#quizScorePill').textContent = `${quizCorrect} 对`;
    $('#quizBarFill').style.width = `${((quizIndex) / quizQuestions.length) * 100}%`;
    $('#quizCat').textContent = w.category;
    $('#quizCat').setAttribute('data-cat', w.category);

    const qEl = $('#quizQuestion');
    const hintEl = $('#quizHint');
    qEl.classList.toggle('is-def', quizMode === 'def2term');

    if (quizMode === 'en2zh') {
      qEl.textContent = w.term;
      hintEl.textContent = '请选择正确的中文释义';
    } else if (quizMode === 'zh2en') {
      qEl.textContent = w.zh;
      hintEl.textContent = '请选择对应的英文术语';
    } else {
      qEl.textContent = maskTermInDef(w.enDef, w.term);
      hintEl.textContent = '根据英文定义，选择对应的词条';
    }

    // 构造 3 个干扰项（优先同类别提高辨识度）
    const sameCat = WORDS.filter(x => x.id !== w.id && x.category === w.category);
    const others = sameCat.length >= 3 ? sameCat : WORDS.filter(x => x.id !== w.id);
    const distractors = shuffle(others).slice(0, 3);
    const options = shuffle([w, ...distractors]);

    const optWrap = $('#quizOptions');
    optWrap.innerHTML = '';
    const keys = ['A', 'B', 'C', 'D'];

    options.forEach((opt, idx) => {
      const btn = document.createElement('button');
      btn.className = 'quiz-opt';
      btn.dataset.wordId = String(opt.id);
      const label = quizMode === 'en2zh' ? opt.zh : opt.term;
      btn.innerHTML = `<span class="quiz-opt-key">${keys[idx]}</span><span>${escapeHtml(label)}</span>`;
      btn.addEventListener('click', () => handleQuizAnswer(btn, opt, w, optWrap));
      optWrap.appendChild(btn);
    });

    $('#quizFeedback').hidden = true;
  }

  function handleQuizAnswer(btn, chosen, correct, optWrap) {
    if (quizAnswered) return;
    quizAnswered = true;

    const allBtns = Array.from(optWrap.querySelectorAll('.quiz-opt'));
    allBtns.forEach(b => (b.disabled = true));

    const isRight = chosen.id === correct.id;
    const prev = getProgress(correct.id);
    if (isRight) {
      btn.classList.add('correct');
      quizCorrect += 1;
      state.progress[correct.id] = computeNext(prev, 3);
      $('#quizFbText').innerHTML = `回答正确！<b>${escapeHtml(correct.term)}</b> — ${escapeHtml(correct.zh)}`;
    } else {
      btn.classList.add('wrong');
      quizWrongItems.push(correct);
      state.progress[correct.id] = computeNext(prev, 1);
      // 高亮正确选项
      const rightBtn = allBtns.find(b => b.dataset.wordId === String(correct.id));
      if (rightBtn) rightBtn.classList.add('correct');
      $('#quizFbText').innerHTML = `正确答案：<b>${escapeHtml(correct.term)}</b>（${escapeHtml(correct.zh)}）。已加入待强化复习。`;
    }

    recordStudyActivity();
    saveState();
    updateTopbar();
    updateScopeCounts();

    $('#quizScorePill').textContent = `${quizCorrect} 对`;
    $('#quizBarFill').style.width = `${((quizIndex + 1) / quizQuestions.length) * 100}%`;
    $('#btnQuizNext').textContent = quizIndex === quizQuestions.length - 1 ? '查看结果' : '下一题';
    $('#quizFeedback').hidden = false;
  }

  function finishQuiz() {
    $('#quizActive').hidden = true;
    $('#quizResult').hidden = false;
    const total = quizQuestions.length;
    const pct = Math.round((quizCorrect / total) * 100);
    $('#resultPercent').textContent = `${pct}%`;
    $('#resultSub').textContent = `答对 ${quizCorrect} / ${total} 题`;
    $('#resultTitle').textContent =
      pct === 100 ? '满分通关！' :
      pct >= 80 ? '掌握得很扎实！' :
      pct >= 60 ? '继续加油，错词已标红！' : '建议先用闪卡过一遍重点词';

    const ring = $('#resultRing');
    ring.style.borderColor = pct >= 80 ? 'var(--primary)' : pct >= 60 ? 'var(--hard)' : 'var(--again)';
    ring.style.color = pct >= 80 ? 'var(--primary)' : pct >= 60 ? 'var(--hard)' : 'var(--again)';

    const wl = $('#wrongList');
    if (!quizWrongItems.length) {
      wl.innerHTML = '';
    } else {
      wl.innerHTML = quizWrongItems
        .map(w => `<div class="wrong-item"><b>${escapeHtml(w.term)}</b><span>${escapeHtml(w.zh)}</span></div>`)
        .join('');
    }
  }

  // ==================== 词表检索 ====================
  let listFilter = 'all';
  let searchQuery = '';

  function renderWordList() {
    const q = searchQuery.trim().toLowerCase();
    const filtered = WORDS.filter(w => {
      if (listFilter === 'highlight' && !w.highlight) return false;
      if (listFilter === 'starred' && !isStarred(w.id)) return false;
      if (listFilter === 'new' && getProgress(w.id).status !== 'new') return false;
      if (listFilter === 'learning') {
        const s = getProgress(w.id).status;
        if (s !== 'learning' && s !== 'review') return false;
      }
      if (listFilter === 'mastered' && getProgress(w.id).status !== 'mastered') return false;
      if ((listFilter === 'ESG概念' || listFilter === '金融词汇' || listFilter === '国际倡议') && w.category !== listFilter) {
        return false;
      }
      if (!q) return true;
      const note = getNote(w).toLowerCase();
      return (
        w.term.toLowerCase().includes(q) ||
        w.zh.toLowerCase().includes(q) ||
        w.enDef.toLowerCase().includes(q) ||
        w.zhDef.toLowerCase().includes(q) ||
        note.includes(q)
      );
    });

    $('#listSummary').textContent = `共 ${filtered.length} 个词条`;
    const listEl = $('#wordList');
    if (!filtered.length) {
      listEl.innerHTML = `<div class="panel-card center"><p class="muted" style="margin:0;">没有找到匹配的词条</p></div>`;
      return;
    }

    const frag = document.createDocumentFragment();
    filtered.forEach(w => {
      const p = getProgress(w.id);
      const row = document.createElement('div');
      row.className = 'word-row';
      const stCls = p.status === 'mastered' ? 'mastered' : p.status === 'learning' ? 'learning' : '';
      const starMark = isStarred(w.id) ? ' ★' : '';
      const hlDot = w.highlight ? '<span class="hl-dot" title="手册荧光笔重点"></span>' : '';
      row.innerHTML = `
        <div class="word-row-main">
          <div class="word-row-term">${hlDot}<span>${escapeHtml(w.term)}</span><span style="color:var(--star);font-size:12px;">${starMark}</span></div>
          <div class="word-row-zh">${escapeHtml(w.zh)}</div>
        </div>
        <div class="word-row-right">
          <span class="cat-badge" data-cat="${escapeHtml(w.category)}">${escapeHtml(w.category)}</span>
          <span class="status-dot-tag ${stCls}">${statusLabel(p.status)}</span>
        </div>
      `;
      row.addEventListener('click', () => openDetailModal(w.id));
      frag.appendChild(row);
    });
    listEl.innerHTML = '';
    listEl.appendChild(frag);
  }

  // ==================== 详情弹层 & 笔记编辑 ====================
  let detailWordId = null;
  let editingNoteId = null;

  function openDetailModal(id) {
    const w = WORD_MAP.get(id);
    if (!w) return;
    detailWordId = id;
    const p = getProgress(id);

    $('#detailCat').textContent = w.category;
    $('#detailCat').setAttribute('data-cat', w.category);
    $('#detailHl').hidden = !w.highlight;
    $('#detailStatus').textContent = statusLabel(p.status);
    $('#detailTerm').textContent = w.term;
    $('#detailZh').textContent = w.zh;
    $('#detailEnDef').textContent = w.enDef;
    $('#detailZhDef').textContent = w.zhDef;
    $('#detailNote').textContent = getNote(w) || '暂无笔记，点「编辑」添加';
    $('#btnDetailStar').classList.toggle('starred', isStarred(id));

    $$('#detailModal [data-setstatus]').forEach(btn => {
      const target = btn.dataset.setstatus;
      btn.classList.toggle('active', (target === 'learning' && (p.status === 'learning' || p.status === 'review')) || p.status === target);
    });

    $('#detailModal').hidden = false;
  }

  function openNoteModal(id) {
    const w = WORD_MAP.get(id);
    if (!w) return;
    editingNoteId = id;
    $('#noteModalTitle').textContent = `笔记 · ${w.zh}`;
    $('#noteTextarea').value = getNote(w);
    $('#noteModal').hidden = false;
    setTimeout(() => $('#noteTextarea').focus(), 80);
  }

  // ==================== 统计页 ====================
  function renderStats() {
    let mastered = 0, review = 0, learning = 0, fresh = 0, due = 0;
    WORDS.forEach(w => {
      const p = getProgress(w.id);
      if (p.status === 'mastered') mastered++;
      else if (p.status === 'review') review++;
      else if (p.status === 'learning') learning++;
      else fresh++;
      if (isDue(w.id)) due++;
    });

    const total = WORDS.length || 1;
    const today = state.history[todayStr()] || 0;
    // 如果昨天没学且今天没学，连续天数展示为 0
    const streak =
      state.lastStudyDate === todayStr() || state.lastStudyDate === todayStr(-1)
        ? (state.streak || 0)
        : 0;

    $('#statStreak').textContent = streak;
    $('#statToday').textContent = today;
    $('#statMastered').textContent = mastered;
    $('#statDue').textContent = due;

    $('#barMastered').style.width = `${(mastered / total) * 100}%`;
    $('#barReview').style.width = `${(review / total) * 100}%`;
    $('#barLearning').style.width = `${(learning / total) * 100}%`;

    $('#legMastered').textContent = mastered;
    $('#legReview').textContent = review;
    $('#legLearning').textContent = learning;
    $('#legNew').textContent = fresh;

    // 分类进度
    const cats = ['ESG概念', '金融词汇', '国际倡议'];
    const catList = $('#catProgressList');
    catList.innerHTML = cats.map(cat => {
      const items = WORDS.filter(w => w.category === cat);
      const done = items.filter(w => getProgress(w.id).status !== 'new').length;
      const pct = Math.round((done / (items.length || 1)) * 100);
      return `
        <div class="cat-prog-item">
          <div class="cat-prog-head"><span>${cat}</span><span>${done} / ${items.length} (${pct}%)</span></div>
          <div class="cat-prog-track"><div class="cat-prog-fill" style="width:${pct}%"></div></div>
        </div>
      `;
    }).join('');

    // 近 7 天柱状图
    const days = [];
    for (let i = -6; i <= 0; i++) {
      const key = todayStr(i);
      const d = new Date(Date.now() + i * DAY_MS);
      days.push({
        key,
        label: i === 0 ? '今' : `${d.getMonth() + 1}/${d.getDate()}`,
        val: state.history[key] || 0,
        isToday: i === 0
      });
    }
    const maxVal = Math.max(10, ...days.map(d => d.val));
    $('#weekChart').innerHTML = days.map(d => {
      const h = Math.max(4, Math.round((d.val / maxVal) * 68));
      return `
        <div class="week-col">
          <div class="week-val">${d.val || ''}</div>
          <div class="week-bar ${d.isToday ? 'today' : ''}" style="height:${h}px"></div>
          <div class="week-day">${d.label}</div>
        </div>
      `;
    }).join('');
  }

  function escapeHtml(s) {
    return String(s || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  // ==================== 事件绑定 ====================
  function bindEvents() {
    // 底部导航
    $$('.nav-item').forEach(btn => {
      btn.addEventListener('click', () => switchTab(btn.dataset.tab));
    });

    // 顶部栏
    $('#btnTheme').addEventListener('click', () => {
      state.settings.theme = state.settings.theme === 'dark' ? 'light' : 'dark';
      applyTheme();
      saveState();
    });

    $('#btnDirToggle').addEventListener('click', () => {
      state.settings.dir = state.settings.dir === 'en2zh' ? 'zh2en' : 'en2zh';
      saveState();
      updateTopbar();
      renderCurrentCard();
      showToast(state.settings.dir === 'en2zh' ? '已切换：看英文回忆中文' : '已切换：看中文回忆英文');
    });

    $('#btnSettings').addEventListener('click', () => {
      $('#selDailyGoal').value = String(state.settings.dailyGoal);
      $('#selBatchSize').value = String(state.settings.batchSize);
      $('#chkAutoAudio').checked = Boolean(state.settings.autoAudio);
      $('#selSpeechRate').value = String(state.settings.speechRate);
      $('#chkShowNoteFront').checked = Boolean(state.settings.showNoteFront);
      $('#settingsModal').hidden = false;
    });

    $('#btnCloseSettings').addEventListener('click', () => ($('#settingsModal').hidden = true));
    $('#settingsModal').addEventListener('click', (e) => {
      if (e.target.id === 'settingsModal') $('#settingsModal').hidden = true;
    });

    $('#selDailyGoal').addEventListener('change', (e) => {
      state.settings.dailyGoal = Number(e.target.value);
      saveState();
      updateTopbar();
    });
    $('#selBatchSize').addEventListener('change', (e) => {
      state.settings.batchSize = Number(e.target.value);
      saveState();
      buildStudyQueue(shuffleMode);
    });
    $('#chkAutoAudio').addEventListener('change', (e) => {
      state.settings.autoAudio = e.target.checked;
      saveState();
    });
    $('#selSpeechRate').addEventListener('change', (e) => {
      state.settings.speechRate = Number(e.target.value);
      saveState();
    });
    $('#chkShowNoteFront').addEventListener('change', (e) => {
      state.settings.showNoteFront = e.target.checked;
      saveState();
      renderCurrentCard();
    });

    // 学习范围切换
    $$('.scope-row .chip').forEach(btn => {
      btn.addEventListener('click', () => {
        $$('.scope-row .chip').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        currentScope = btn.dataset.scope;
        buildStudyQueue(false);
      });
    });

    $('#btnShuffle').addEventListener('click', () => {
      shuffleMode = !shuffleMode;
      $('#btnShuffle').style.opacity = shuffleMode ? '1' : '0.75';
      buildStudyQueue(shuffleMode);
      showToast(shuffleMode ? '已随机打乱词序' : '已恢复顺序排列');
    });

    $('#btnQuickBatch').addEventListener('click', () => {
      buildStudyQueue(shuffleMode);
      showToast('已刷新一组词条');
    });

    // 卡片按钮
    $('#btnAudioFront').addEventListener('click', (e) => {
      e.stopPropagation();
      if (currentWord) speakText(currentWord.term);
    });
    $('#btnAudioBack').addEventListener('click', (e) => {
      e.stopPropagation();
      if (currentWord) speakText(currentWord.term);
    });
    $('#btnAudioDef').addEventListener('click', (e) => {
      e.stopPropagation();
      if (currentWord) speakText(currentWord.enDef);
    });
    $('#btnStarFront').addEventListener('click', (e) => {
      e.stopPropagation();
      if (currentWord) toggleStar(currentWord.id);
    });
    $('#btnStarBack').addEventListener('click', (e) => {
      e.stopPropagation();
      if (currentWord) toggleStar(currentWord.id);
    });
    $('#btnEditNote').addEventListener('click', (e) => {
      e.stopPropagation();
      if (currentWord) openNoteModal(currentWord.id);
    });

    $('#btnReveal').addEventListener('click', () => flipCard(true));
    $$('.rate-btn').forEach(btn => {
      btn.addEventListener('click', () => rateCurrent(Number(btn.dataset.rate)));
    });

    $('#btnNextBatch').addEventListener('click', () => {
      if (sessionTotal === 0 && currentScope === 'due') {
        currentScope = 'highlight';
        $$('.scope-row .chip').forEach(b => b.classList.toggle('active', b.dataset.scope === 'highlight'));
      }
      buildStudyQueue(shuffleMode);
    });
    $('#btnGoQuizFromDone').addEventListener('click', () => switchTab('quiz'));

    // 自测设置
    $$('#quizScopeGroup .seg').forEach(b => b.addEventListener('click', () => {
      $$('#quizScopeGroup .seg').forEach(x => x.classList.remove('active'));
      b.classList.add('active');
      quizScope = b.dataset.qscope;
    }));
    $$('#quizModeGroup .seg').forEach(b => b.addEventListener('click', () => {
      $$('#quizModeGroup .seg').forEach(x => x.classList.remove('active'));
      b.classList.add('active');
      quizMode = b.dataset.qmode;
    }));
    $$('#quizCountGroup .seg').forEach(b => b.addEventListener('click', () => {
      $$('#quizCountGroup .seg').forEach(x => x.classList.remove('active'));
      b.classList.add('active');
      quizCount = Number(b.dataset.qcount);
    }));

    $('#btnStartQuiz').addEventListener('click', startQuiz);
    $('#btnExitQuiz').addEventListener('click', () => {
      $('#quizActive').hidden = true;
      $('#quizSetup').hidden = false;
    });
    $('#btnQuizAudio').addEventListener('click', () => {
      const w = quizQuestions[quizIndex];
      if (w) speakText(quizMode === 'def2term' ? w.enDef : w.term);
    });
    $('#btnQuizNext').addEventListener('click', () => {
      if (quizIndex < quizQuestions.length - 1) {
        quizIndex += 1;
        renderQuizQuestion();
      } else {
        finishQuiz();
      }
    });
    $('#btnRetryQuiz').addEventListener('click', startQuiz);
    $('#btnQuizBackSetup').addEventListener('click', () => {
      $('#quizResult').hidden = true;
      $('#quizSetup').hidden = false;
    });

    // 词表检索
    const searchInput = $('#searchInput');
    searchInput.addEventListener('input', () => {
      searchQuery = searchInput.value;
      $('#btnClearSearch').hidden = !searchQuery;
      renderWordList();
    });
    $('#btnClearSearch').addEventListener('click', () => {
      searchInput.value = '';
      searchQuery = '';
      $('#btnClearSearch').hidden = true;
      renderWordList();
      searchInput.focus();
    });
    $$('#listFilters .chip').forEach(btn => {
      btn.addEventListener('click', () => {
        $$('#listFilters .chip').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        listFilter = btn.dataset.lfilter;
        renderWordList();
      });
    });

    // 详情弹层
    $('#btnCloseDetail').addEventListener('click', () => ($('#detailModal').hidden = true));
    $('#detailModal').addEventListener('click', (e) => {
      if (e.target.id === 'detailModal') $('#detailModal').hidden = true;
    });
    $('#btnDetailAudio').addEventListener('click', () => {
      const w = WORD_MAP.get(detailWordId);
      if (w) speakText(w.term);
    });
    $('#btnDetailStar').addEventListener('click', () => {
      if (detailWordId) toggleStar(detailWordId, true);
    });
    $('#btnDetailEditNote').addEventListener('click', () => {
      if (detailWordId) openNoteModal(detailWordId);
    });
    $$('#detailModal [data-setstatus]').forEach(btn => {
      btn.addEventListener('click', () => {
        if (!detailWordId) return;
        const st = btn.dataset.setstatus;
        if (st === 'new') {
          delete state.progress[detailWordId];
        } else if (st === 'learning') {
          state.progress[detailWordId] = { ...getProgress(detailWordId), status: 'learning', due: Date.now(), interval: 0 };
        } else if (st === 'mastered') {
          state.progress[detailWordId] = { ...getProgress(detailWordId), status: 'mastered', reps: 3, interval: 14, due: Date.now() + 14 * DAY_MS };
        }
        saveState();
        updateScopeCounts();
        openDetailModal(detailWordId);
        renderWordList();
        showToast(`已标记为「${statusLabel(st)}」`);
      });
    });

    // 笔记编辑弹层
    const closeNote = () => { $('#noteModal').hidden = true; editingNoteId = null; };
    $('#btnCloseNote').addEventListener('click', closeNote);
    $('#btnCancelNote').addEventListener('click', closeNote);
    $('#noteModal').addEventListener('click', (e) => {
      if (e.target.id === 'noteModal') closeNote();
    });
    $('#btnSaveNote').addEventListener('click', () => {
      if (editingNoteId == null) return;
      const val = $('#noteTextarea').value.trim();
      state.notes[editingNoteId] = val;
      saveState();
      if (currentWord && currentWord.id === editingNoteId) {
        $('#backNote').textContent = val || '暂无笔记，点「编辑」添加';
        const fn = $('#frontNote');
        if (state.settings.showNoteFront && val) {
          fn.textContent = `笔记：${val}`;
          fn.hidden = false;
        } else {
          fn.hidden = true;
        }
      }
      if (detailWordId === editingNoteId) {
        $('#detailNote').textContent = val || '暂无笔记，点「编辑」添加';
      }
      closeNote();
      showToast('笔记已保存');
    });

    // 导出 / 导入 / 重置
    $('#btnExport').addEventListener('click', () => {
      const blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `esg-vocab-backup-${todayStr()}.json`;
      a.click();
      URL.revokeObjectURL(url);
      showToast('已导出备份文件');
    });

    $('#importFile').addEventListener('change', (e) => {
      const file = e.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        try {
          const data = JSON.parse(String(reader.result));
          if (!data || typeof data !== 'object' || !data.progress) {
            throw new Error('格式不正确');
          }
          const base = defaultState();
          state = { ...base, ...data, settings: { ...base.settings, ...(data.settings || {}) } };
          saveState();
          applyTheme();
          updateTopbar();
          updateScopeCounts();
          buildStudyQueue(false);
          renderStats();
          showToast('进度导入成功');
        } catch {
          showToast('导入失败：文件格式不正确');
        } finally {
          e.target.value = '';
        }
      };
      reader.readAsText(file);
    });

    $('#btnResetProgress').addEventListener('click', () => {
      if (!confirm('确定要清空所有学习进度、收藏和打卡记录吗？（预设的手写笔记会保留）')) return;
      const keepTheme = state.settings.theme;
      state = defaultState();
      state.settings.theme = keepTheme;
      saveState();
      updateTopbar();
      updateScopeCounts();
      buildStudyQueue(false);
      renderStats();
      showToast('已重置全部学习进度');
    });

    // 电脑端快捷键
    document.addEventListener('keydown', (e) => {
      if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA' || e.target.tagName === 'SELECT') return;
      if (!$('#detailModal').hidden || !$('#noteModal').hidden || !$('#settingsModal').hidden) {
        if (e.key === 'Escape') {
          $('#detailModal').hidden = true;
          $('#noteModal').hidden = true;
          $('#settingsModal').hidden = true;
        }
        return;
      }
      if (currentTab !== 'study' || !currentWord) return;
      if (e.key === ' ') {
        e.preventDefault();
        flipCard();
      } else if (isFlipped && ['1', '2', '3', '4'].includes(e.key)) {
        rateCurrent(Number(e.key));
      } else if (e.key.toLowerCase() === 'a') {
        speakText(currentWord.term);
      } else if (e.key.toLowerCase() === 's') {
        toggleStar(currentWord.id);
      }
    });
  }

  // ==================== 启动 ====================
  function init() {
    if (!WORDS.length) {
      $('#frontWord').textContent = '词库加载失败';
      return;
    }
    applyTheme();
    updateTopbar();
    updateScopeCounts();
    bindEvents();
    buildStudyQueue(false);

    if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.protocol === 'http:')) {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    }
  }

  init();
})();
