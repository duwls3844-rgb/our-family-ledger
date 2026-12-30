/* 이안이네 가계부 - 프론트엔드 로직 (외부 라이브러리 없음) */
(function () {
  'use strict';

  const STORE_KEY = 'our-family-ledger-v1';
  const SEED = window.SEED_DATA;
  const PEOPLE = SEED.meta.people;
  const LEGACY_YEAR = '2026';
  function validMonth(key) { return typeof key === 'string' && /^[1-9]\d{3}-(0[1-9]|1[0-2])$/.test(key); }
  function localDate(d=new Date()) { return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0'); }
  // Salary received on the 21st funds the period through the following 20th.
  function periodForDate(date) {
    if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return '';
    const key=date.slice(0,7), day=Number(date.slice(8));
    if (!validMonth(key) || day<1 || day>new Date(Number(key.slice(0,4)),Number(key.slice(5)),0).getDate()) return '';
    return day<=20 ? shiftMonth(key,-1) : key;
  }
  function todayMonth() { return periodForDate(localDate()); }
  function periodBounds(key) { return {start:key+'-21',end:shiftMonth(key,1)+'-20'}; }
  function periodDates(key) {
    const bounds=periodBounds(key), out=[];
    const d=new Date(Number(key.slice(0,4)),Number(key.slice(5))-1,21,12);
    while(localDate(d)<=bounds.end) { out.push(localDate(d)); d.setDate(d.getDate()+1); }
    return out;
  }
  function shortDate(date) { return Number(date.slice(5,7))+'.'+Number(date.slice(8,10)); }
  function periodLabel(key) { const {start,end}=periodBounds(key); return shortDate(start)+' ~ '+(key.slice(0,4)!==end.slice(0,4)?end.slice(0,4)+'.':'')+shortDate(end); }
  function periodDefaultDate(key) { const now=localDate(); return periodForDate(now)===key?now:periodBounds(key).start; }
  function yearMonths(year) { return Array.from({length:12}, (_,i)=>String(year)+'-'+String(i+1).padStart(2,'0')); }
  function shiftMonth(key,delta) {
    const d = new Date(Number(key.slice(0,4)),Number(key.slice(5))-1+delta,1);
    return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0');
  }
  function availableMonths(data) {
    const current = Number(todayMonth().slice(0,4));
    const years = new Set([2026,current,current+1]);
    const keys = [...Object.keys(data.transactions||{}), ...Object.keys(data.settlement||{}),
      ...Object.values(data.transactions||{}).flatMap(rows=>Array.isArray(rows)?rows.map(row=>periodForDate(row.date)):[]),
      ...(data.requests||[]).flatMap(r=>[r.period,periodForDate(r.date),periodForDate(String(r.createdAt||'').slice(0,10))]),data.selectedMonth];
    keys.filter(validMonth).forEach(k=>years.add(Number(k.slice(0,4))));
    return [...years].filter(y=>y>=1000&&y<=9999).sort((a,b)=>a-b).flatMap(yearMonths);
  }
  function ensureSettlement(key) {
    return state.settlement[key] || (state.settlement[key]=defaultSettlement());
  }
  function ensureTransactions(key) {
    return state.transactions[key] || (state.transactions[key]=[]);
  }
  const CATEGORIES = ['아이(이안)', '배달·외식', '장보기', '관리비·공과금', '의료', '반려묘', '수입·정산', '기타'];
  const CATEGORY_COLORS = {
    '아이(이안)': '#e08a70', '배달·외식': '#d8a13c', '장보기': '#5a9d7e',
    '관리비·공과금': '#6f8fbd', '의료': '#b47fb4', '반려묘': '#c08b62',
    '수입·정산': '#7b9aa1', '기타': '#9aa7a1'
  };

  const PAGE_INFO = {
    dashboard: ['대시보드', ''],
    calendar: ['달력', '날짜별 수입과 지출'],
    analysis: ['통계', ''],
    fixed: ['고정지출 관리', '매월 빠지는 고정지출을 등록하고 관리하세요'],
    settlement: ['월별 결산', '수입·고정지출·용돈·생활비를 월 단위로 정리하세요'],
    monthly: ['월별 생활비 내역', '날짜·금액·내용을 입력하면 잔액이 자동으로 계산됩니다'],
    requests: ['정산 요청', '각자 카드로 쓴 생활비를 요청하고, 받으면 월별 내역에 자동으로 등록됩니다'],
    data: ['데이터 관리', '입력한 내용은 자동으로 저장되고 다른 기기와 동기화됩니다']
  };

  let state = loadState();
  let currentView = 'dashboard';
  let calendarDay = '';
  let calendarBook = 'main';
  let editingId = null;
  let ledgerFilter = 'main';
  let requestFilter = '전체';
  let analysisMode = 'month';
  let requestCategoryTouched = false;
  let installPrompt = null;

  const REMOTE = window.LEDGER_CONFIG || {};
  let cloud = null;
  let cloudUser = null;
  let cloudReady = false;
  let cloudTimer = null;
  let cloudLastUpdated = null;
  let cloudPoll = null;
  let appStarted = false;

  /* ---------- 유틸 ---------- */
  function uid() {
    return 'id-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
  }
  function clone(obj) { return JSON.parse(JSON.stringify(obj)); }
  function num(value) { return typeof value === 'number' && isFinite(value) ? value : 0; }
  function fmt(value) { return num(value).toLocaleString('ko-KR'); }
  function parseMoney(value) {
    if (value === null || value === undefined) return null;
    const cleaned = String(value).replace(/[^\d-]/g, '');
    if (cleaned === '' || cleaned === '-') return null;
    const parsed = Number(cleaned);
    return isFinite(parsed) ? parsed : null;
  }
  function won(value) { return fmt(value) + '원'; }
  function signed(value) { return (value > 0 ? '+' : value < 0 ? '−' : '') + fmt(Math.abs(value)); }
  function esc(text) {
    return String(text == null ? '' : text)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function monthLabel(key) { return Number(key.slice(5)) + '월'; }
  function detectCategory(note) {
    const text = String(note || '');
    if (/이안|유아식|이유식|기저귀|오트밀|분유|젖병|장난감|어린이집|얼집|돌잔치|유산균/.test(text)) return '아이(이안)';
    if (/병원|약값|약값|진료|치료/.test(text)) return '의료';
    if (/고양이|사료|넥카라|모래/.test(text)) return '반려묘';
    if (/관리비|재산세|자동차세|지방세|충전|하이패스|주민세|음쓰기/.test(text)) return '관리비·공과금';
    if (/배달|점심|저녁|족발|치킨|스시|회 |횟집|샤브|곱창|삼겹살|김밥|햄버거|중식|포장|카페|커피|음료|아이스크림|식당|레스토랑|만찬/.test(text)) return '배달·외식';
    if (/마트|쿠팡|트레이더스|이마트|노브랜드|델리마트|장 본|장보기|쌀|계란|달걀|우유|햇반|간식|과일|포도|빵/.test(text)) return '장보기';
    if (/입금|용돈|전달 잔액|이월|잔액|이자|환불|취소|정산 취소|인증/.test(text)) return '수입·정산';
    return '기타';
  }

  /* ---------- 상태 ---------- */
  function defaultSettlement() {
    return {
      income: { '서강현': null, '송여진': null },
      allowance: null, budget: null, actual: null
    };
  }
  function seedState() {
    const fresh = clone(SEED);
    Object.keys(fresh.fixed).forEach(function (person) {
      fresh.fixed[person] = fresh.fixed[person].map(function (item) {
        return { id: uid(), name: item.name, amount: item.amount };
      });
    });
    Object.keys(fresh.transactions).forEach(function (key) {
      fresh.transactions[key] = fresh.transactions[key].map(function (row) {
        return Object.assign({ id: uid(), category: detectCategory(row.note) }, row);
      });
    });
    fresh.selectedMonth = todayMonth();
    fresh.requests = [];
    return fresh;
  }
  function normalizeState(parsed) {
    const fresh = seedState();
    const result = Object.assign({}, parsed);
    result.meta = fresh.meta;
    result.fixed = result.fixed || fresh.fixed;
    PEOPLE.forEach(function (person) {
      if (!Array.isArray(result.fixed[person])) result.fixed[person] = [];
      result.fixed[person].forEach(function (item) { if (!item.id) item.id = uid(); });
    });
    // Legacy monthly keys 1–12 belong to 2026. Keep full year-month keys independently.
    const savedSettlement = result.settlement || {};
    result.settlement = {};
    Object.entries(savedSettlement).forEach(function ([key,saved]) {
      const destination = validMonth(key) ? key : /^(?:[1-9]|1[0-2])$/.test(key)
        ? LEGACY_YEAR + '-' + key.padStart(2,'0') : key;
      if (!validMonth(destination)) { result.settlement[key]=saved; return; }
      // An already migrated record takes priority over any duplicate old key.
      if (destination !== key && Object.prototype.hasOwnProperty.call(savedSettlement,destination)) return;
      if (!saved || typeof saved !== 'object') { result.settlement[destination]=defaultSettlement(); return; }
      result.settlement[destination] = Object.assign(defaultSettlement(), saved, {
        income: Object.assign(defaultSettlement().income, saved.income || {}),
        balanceOverride: saved.balanceOverride ?? null
      });
    });
    result.transactions = result.transactions || {};
    Object.keys(result.transactions).forEach(function (key) {
      if (!Array.isArray(result.transactions[key])) return;
      result.transactions[key] = result.transactions[key].map(function (row) {
        return Object.assign({ category: detectCategory(row.note), ledger: 'main', flag: '', date: '' }, row, { id: row.id || uid() });
      });
    });
    result.requests = Array.isArray(result.requests) ? result.requests.map(function (request) {
      return Object.assign({
        status: '요청', payer: PEOPLE[0], target: '서강현', amount: 0,
        category: '기타', note: '', date: '', ledger: 'main'
      }, request, { id: request.id || uid() });
    }) : [];
    result.selectedMonth = validMonth(result.selectedMonth) ? result.selectedMonth : todayMonth();
    result.meta = Object.assign({}, parsed.meta || {}, fresh.meta, {months:availableMonths(result)});
    result.schemaVersion = 2;
    result.meta.periodStartDay=21;
    return result;
  }
  function encodeState() {
    const settlement = {};
    Object.entries(state.settlement).forEach(([key,value])=>{
      settlement[key.startsWith(LEGACY_YEAR+'-')&&validMonth(key)?String(Number(key.slice(5))):key]=value;
    });
    return Object.assign({},state,{settlement});
  }
  function loadState() {
    try {
      const raw = localStorage.getItem(STORE_KEY);
      if (raw) return normalizeState(JSON.parse(raw));
    } catch (error) {
      console.warn('저장된 데이터를 읽지 못했습니다.', error);
    }
    return normalizeState(seedState());
  }
  let saveTimer = null;
  function saveState() {
    try {
      state.meta.months = availableMonths(state);
      localStorage.setItem(STORE_KEY, JSON.stringify(encodeState()));
      const indicator = document.getElementById('saveState');
      if (indicator) {
        indicator.classList.add('saving');
        clearTimeout(saveTimer);
        saveTimer = setTimeout(function () { indicator.classList.remove('saving'); }, 600);
      }
      scheduleCloudSave();
    } catch (error) {
      toast('저장 공간이 부족해 저장하지 못했습니다.');
    }
  }
  let toastTimer = null;
  function toast(message) {
    const element = document.getElementById('toast');
    element.textContent = message;
    element.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { element.classList.remove('show'); }, 2400);
  }

  /* ---------- 클라우드 동기화 ---------- */
  let ledgerPushMessage = '알림 등록 도우미 v33';
  let ledgerPushBusy = false;
  function ledgerPushStatus(message) { ledgerPushMessage = message; const status = document.getElementById('ledgerPushStatus'); if (status) status.textContent = message; }
  function pushTimeout(promise, ms = 15000) { let timer; return Promise.race([promise,new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error('응답 시간 초과')),ms);})]).finally(()=>clearTimeout(timer)); }
  async function enableLedgerPush() {
    let step = '알림 권한';
    ledgerPushStatus(step + ' 확인 중…');
    try {
      if (!cloudUser || !cloudReady) throw new Error('로그인이 필요합니다');
      if (!('serviceWorker' in navigator) || !('Notification' in window)) throw new Error('이 브라우저는 웹 알림을 지원하지 않습니다');
      const permission = Notification.permission === 'granted' ? 'granted' : await pushTimeout(Notification.requestPermission(),30000);
      if (permission !== 'granted') throw new Error('웹사이트 알림 권한: ' + permission);
      step = '알림 앱 연결'; ledgerPushStatus(step + ' 중…');
      const registration = await Promise.race([navigator.serviceWorker.ready, new Promise((_,reject)=>setTimeout(()=>reject(new Error('서비스 워커 연결 시간 초과')),12000))]);
      if (!registration.pushManager) throw new Error('이 브라우저에서 푸시 구독을 지원하지 않습니다');
      step = '서버 키 조회'; ledgerPushStatus(step + ' 중…');
      const keyResult = await pushTimeout(cloud.functions.invoke('send-push', {body:{action:'public-key'}}));
      if (keyResult.error || !keyResult.data?.publicKey) throw new Error('알림 서버 키 조회 실패');
      const key = keyResult.data.publicKey;
      const raw = atob(key.replace(/-/g,'+').replace(/_/g,'/') + '='.repeat((4-key.length%4)%4));
      step = '브라우저 푸시 등록'; ledgerPushStatus(step + ' 중…');
      let sub = await pushTimeout(registration.pushManager.getSubscription());
      if (!sub) sub = await pushTimeout(registration.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:Uint8Array.from(raw, c=>c.charCodeAt(0))}));
      step = '서버 기기 등록'; ledgerPushStatus(step + ' 중…');
      const result = await pushTimeout(cloud.from('push_subscriptions').upsert({user_id:cloudUser.id,endpoint:sub.endpoint,subscription:sub.toJSON()},{onConflict:'endpoint'}));
      if (result.error) throw new Error(result.error.code || '서버 오류');
      const verified = await pushTimeout(cloud.from('push_subscriptions').select('id').eq('user_id',cloudUser.id).eq('endpoint',sub.endpoint).maybeSingle());
      if (verified.error || !verified.data) throw new Error('서버 등록 확인 실패');
      ledgerPushStatus('이 기기의 알림 등록 완료');
      toast('이 기기의 알림 등록 완료');
      return true;
    } catch(e) {
      const message = step + ' 실패: ' + (e.name && e.name !== 'Error' ? e.name + ' ' : '') + (e.message || '알 수 없는 오류');
      ledgerPushStatus(message);
      toast(message);
      return false;
    }
  }
  async function notifyLedgerPartner(kind, requestId) {
    if (!cloud || !cloudReady) return;
    try {
      clearTimeout(cloudTimer);
      cloudTimer = null;
      if (!await pushCloudState()) return;
      const result = await cloud.functions.invoke('send-push', {body:{action:'send',kind,requestId}});
      if (result.error) console.warn('알림 발송 실패');
    } catch(e) { console.warn('알림 발송 실패'); }
  }
  function cloudConfigured() {
    return !!(REMOTE.supabaseUrl && REMOTE.supabaseAnonKey);
  }
  function setSyncLabel(text) {
    const indicator = document.getElementById('saveState');
    if (indicator) indicator.innerHTML = '<span class="dot"></span> ' + text;
  }
  function scheduleCloudSave() {
    if (!cloud || !cloudReady) return;
    clearTimeout(cloudTimer);
    cloudTimer = setTimeout(function () {
      cloudTimer = null;
      pushCloudState();
    }, 700);
  }
  async function pushCloudState() {
    if (!cloud || !cloudReady) return false;
    const stamp = new Date().toISOString();
    const result = await cloud.from('ledger_state')
      .upsert({ id: 'shared', data: encodeState(), updated_at: stamp }, { onConflict: 'id' })
      .select('updated_at')
      .single();
    if (result.error) {
      console.error(result.error);
      setSyncLabel('동기화 오류 · 인터넷 연결 확인');
      return false;
    }
    cloudLastUpdated = (result.data && result.data.updated_at) || stamp;
    setSyncLabel('클라우드에 자동 저장됨');
    return true;
  }
  async function loadCloudState() {
    if (!cloud) return false;
    const result = await cloud.from('ledger_state')
      .select('data, updated_at')
      .eq('id', 'shared')
      .maybeSingle();
    if (result.error) {
      console.error(result.error);
      setSyncLabel('동기화 오류');
      showAuthError('데이터베이스를 불러오지 못했습니다. SQL Editor에서 테이블 생성 SQL을 실행했는지 확인해 주세요.');
      return false;
    }
    if (result.data && result.data.data) {
      state = normalizeState(result.data.data);
      cloudLastUpdated = result.data.updated_at;
      localStorage.setItem(STORE_KEY, JSON.stringify(encodeState()));
    } else {
      showAuthError('먼저 기존 PC 가계부에서 로그인하여 데이터를 올려 주세요.'); return false;
    }
    cloudReady = true;
    setSyncLabel('클라우드에 자동 저장됨');
    return true;
  }
  function startCloudPolling() {
    if (!cloudReady || cloudPoll) return;
    cloudPoll = setInterval(pollCloud, 8000);
  }
  async function pollCloud() {
    if (!cloud || !cloudReady || cloudTimer) return;
    const active = document.activeElement;
    if (active && /^(INPUT|SELECT|TEXTAREA)$/.test(active.tagName)) return;
    const result = await cloud.from('ledger_state')
      .select('data, updated_at')
      .eq('id', 'shared')
      .maybeSingle();
    if (result.error || !result.data) return;
    const remoteTime = new Date(result.data.updated_at).getTime();
    const localTime = cloudLastUpdated ? new Date(cloudLastUpdated).getTime() : 0;
    if (remoteTime <= localTime + 300) return;
    const selected = state.selectedMonth;
    state = normalizeState(result.data.data);
    if (validMonth(selected)) state.selectedMonth=selected;
    cloudLastUpdated = result.data.updated_at;
    localStorage.setItem(STORE_KEY, JSON.stringify(encodeState()));
    render();
    toast('다른 기기에서 수정한 내용을 불러왔습니다.');
  }
  function showAuthError(message) {
    const error = document.getElementById('authError');
    if (error) error.textContent = message || '';
  }
  function showAuthGate(message) {
    const gate = document.getElementById('authGate');
    if (gate) gate.classList.remove('hidden');
    const shell = document.querySelector('.app-shell');
    if (shell) shell.style.display = 'none';
    showAuthError(message);
  }
  function hideAuthGate() {
    const gate = document.getElementById('authGate');
    if (gate) gate.classList.add('hidden');
    const shell = document.querySelector('.app-shell');
    if (shell) shell.style.display = '';
  }
  const AUTH_EMAIL_KEY = 'our-family-ledger-remembered-email';
  const AUTH_EMAIL_PREF = 'our-family-ledger-remember-email';
  function setupRememberEmail(emailInput, checkbox) {
    if (!emailInput || !checkbox) return function () {};
    try {
      checkbox.checked = localStorage.getItem(AUTH_EMAIL_PREF) !== 'off';
      if (checkbox.checked && !emailInput.value) emailInput.value = localStorage.getItem(AUTH_EMAIL_KEY) || '';
    } catch (_) { /* Login must work even if device storage is unavailable. */ }
    checkbox.addEventListener('change', function () {
      try {
        localStorage.setItem(AUTH_EMAIL_PREF, checkbox.checked ? 'on' : 'off');
        if (!checkbox.checked) localStorage.removeItem(AUTH_EMAIL_KEY);
      } catch (_) {}
    });
    return function (email) {
      try {
        if (checkbox.checked) {
          localStorage.setItem(AUTH_EMAIL_PREF, 'on');
          localStorage.setItem(AUTH_EMAIL_KEY, email);
        } else {
          localStorage.setItem(AUTH_EMAIL_PREF, 'off');
          localStorage.removeItem(AUTH_EMAIL_KEY);
        }
      } catch (_) {}
    };
  }
  function bindAuthEvents() {
    const form = document.getElementById('authForm');
    if (!form || form.dataset.bound === '1') return;
    form.dataset.bound = '1';
    const rememberEmail = setupRememberEmail(document.getElementById('authEmail'), document.getElementById('authRememberEmail'));

    form.addEventListener('submit', async function (event) {
      event.preventDefault();
      const emailInput = document.getElementById('authEmail');
      const passwordInput = document.getElementById('authPassword');
      const button = document.getElementById('authSubmit');
      const email = emailInput.value.trim();
      const password = passwordInput.value;
      showAuthError('');
      if (!email || !password) {
        showAuthError('이메일과 비밀번호를 모두 입력해 주세요.');
        return;
      }
      button.disabled = true;
      button.textContent = '로그인 중...';
      try {
        const result = await cloud.auth.signInWithPassword({ email: email, password: password });
        if (result.error) {
          showAuthError('로그인에 실패했습니다. 이메일과 비밀번호를 확인해 주세요.');
          return;
        }
        cloudUser = result.data.user;
        rememberEmail(email);
        passwordInput.value = '';
        setSyncLabel('클라우드 불러오는 중...');
        const loaded = await loadCloudState();
        if (!loaded) return;
        hideAuthGate();
        startApp();
        toast('로그인했습니다. 다른 기기와 자동으로 동기화됩니다.');
      } catch (error) {
        console.error(error);
        showAuthError('로그인 중 오류가 발생했습니다. 인터넷 연결을 확인해 주세요.');
      } finally {
        button.disabled = false;
        button.textContent = '로그인';
      }
    });

    const reset = document.getElementById('authReset');
    if (reset) {
      reset.addEventListener('click', async function () {
        const email = document.getElementById('authEmail').value.trim();
        if (!email) {
          showAuthError('비밀번호 재설정 메일을 받을 이메일을 먼저 입력해 주세요.');
          return;
        }
        const result = await cloud.auth.resetPasswordForEmail(email);
        if (result.error) {
          showAuthError('재설정 메일을 보내지 못했습니다. 잠시 후 다시 시도해 주세요.');
          return;
        }
        showAuthError('');
        toast('비밀번호 재설정 메일을 보냈습니다. 메일함을 확인해 주세요.');
      });
    }
  }

  /* ---------- 계산 ---------- */
  function fixedTotal(person) {
    return (state.fixed[person] || []).reduce(function (sum, item) { return sum + num(item.amount); }, 0);
  }
  // A settlement period is determined by the actual transaction date, not its legacy storage bucket.
  function transactionLocation(id, viewKey) {
    for (const [bucket, rows] of Object.entries(state.transactions || {})) {
      if (!Array.isArray(rows)) continue;
      const row = rows.find(r=>r.id===id && (!viewKey || (periodForDate(r.date)||bucket)===viewKey));
      if (row) return {bucket, row};
    }
    return null;
  }
  function filterMonthRows(rows, filter) {
    return (!filter || filter === 'all') ? rows : rows.filter(row=>(row.ledger||'main')===filter);
  }
  function getMonthRows(key, filter) {
    const rows = Object.values(state.transactions || {}).flatMap(bucket=>
      Array.isArray(bucket) ? bucket.filter(row=>periodForDate(row.date)===key) : []);
    rows.sort(function (a, b) { return a.date.localeCompare(b.date); });
    return filterMonthRows(rows,filter);
  }
  // Keep undated/invalid legacy records editable, but never include them in dated totals.
  function getUnassignedRows(key, filter) {
    const bucket = state.transactions[key];
    return filterMonthRows(Array.isArray(bucket) ? bucket.filter(row=>!periodForDate(row.date)) : [],filter);
  }
  function getMonthStats(key, filter) {
    const rows = getMonthRows(key, filter);
    const opening = filter === 'asanpay' ? 0 : num(state.settlement[key]?.budget);
    let income = 0, expense = 0, balance = opening;
    const categories = {};
    rows.forEach(function (row) {
      income += num(row.income);
      expense += num(row.expense);
      balance += num(row.income) - num(row.expense);
      if (num(row.expense) > 0) {
        const category = row.category || detectCategory(row.note);
        categories[category] = (categories[category] || 0) + num(row.expense);
      }
    });
    return { rows: rows, income: income, expense: expense, balance: balance, count: rows.length, categories: categories };
  }
  function getSettlement(month) {
    const saved = state.settlement[month] || defaultSettlement();
    const income = {
      '서강현': num(saved.income['서강현']),
      '송여진': num(saved.income['송여진'])
    };
    const fixed = { '서강현': fixedTotal('서강현'), '송여진': fixedTotal('송여진') };
    const incomeTotal = income['서강현'] + income['송여진'];
    const fixedTotalAll = fixed['서강현'] + fixed['송여진'];
    const afterFixed = incomeTotal - fixedTotalAll;
    const allowance = num(saved.allowance);
    const available = afterFixed - allowance * 2;
    const deposit = {
      '서강현': income['서강현'] - fixed['서강현'] - allowance,
      '송여진': income['송여진'] - fixed['송여진'] - allowance
    };
    const hasActual = saved.actual !== null && saved.actual !== undefined && saved.actual !== '';
    const actual = num(saved.actual);
    const budget = num(saved.budget);
    return {
      income: income, incomeTotal: incomeTotal, fixed: fixed, fixedTotal: fixedTotalAll,
      afterFixed: afterFixed, allowance: allowance, available: available,
      deposit: deposit, budget: budget, actual: actual, hasActual: hasActual,
      diff: hasActual ? budget - actual : null,
      saved: saved
    };
  }
  function settlementTableData() {
    return yearMonths(state.selectedMonth.slice(0,4)).map(function (month) {
      const row = getSettlement(month);
      row.month = month;
      row.livingBalance = row.saved.balanceOverride ?? row.available;
      return row;
    });
  }
  function settlementFor(month) {
    const row = getSettlement(month);
    row.month = month;
    row.livingBalance = row.saved.balanceOverride ?? row.available;
    return row;
  }

  /* ---------- 렌더링 공통 ---------- */
  function render() {
    const info = PAGE_INFO[currentView];
    document.getElementById('pageTitle').textContent = info[0];
    document.getElementById('pageSubtitle').textContent = info[1];
    Object.keys(PAGE_INFO).forEach(function (view) {
      document.getElementById('view-' + view).classList.toggle('hidden', view !== currentView);
    });
    document.querySelectorAll('.nav-item').forEach(function (item) {
      item.classList.toggle('active', item.getAttribute('data-view') === currentView);
    });
    const pendingCount = requestsInPeriod(state.selectedMonth).filter(function (request) { return request.status === '요청'; }).length;
    document.querySelectorAll('[data-nav-badge="requests"]').forEach(function (badge) {
      badge.textContent = pendingCount;
      badge.hidden = pendingCount === 0;
    });
    const globalMonth = document.getElementById('globalMonth');
    refreshMonthOptions();
    const monthBadge=document.querySelector('[data-view="monthly"] .nav-badge');
    if(monthBadge) monthBadge.textContent=monthLabel(state.selectedMonth);
    refreshSidebarBudget();

    if (currentView === 'dashboard') renderDashboard();
    if (currentView === 'calendar') renderCalendar();
    if (currentView === 'analysis') renderAnalysis();
    if (currentView === 'fixed') renderFixed();
    if (currentView === 'settlement') renderSettlement();
    if (currentView === 'monthly') renderMonthly();
    if (currentView === 'requests') renderRequests();
    if (currentView === 'data') renderData();
  }
  function refreshMonthOptions() {
    const el = document.getElementById('globalMonth');
    const months = availableMonths(state);
    const signature = months.join(',');
    if (el.getAttribute('data-months') !== signature) {
      el.innerHTML = months.map(k=>'<option value="'+k+'">'+k.slice(0,4)+'년 '+monthLabel(k)+'</option>').join('');
      el.setAttribute('data-months',signature);
    }
    el.value=state.selectedMonth;
  }
  function selectMonth(key) {
    if (!validMonth(key)) return;
    state.selectedMonth=key; editingId=null;
    // Choosing a view is not a shared financial edit.
    try { localStorage.setItem(STORE_KEY,JSON.stringify(encodeState())); } catch (_) {}
    render();
  }
  function refreshSidebarBudget() {
    const remaining = getMonthStats(state.selectedMonth, 'main').balance;
    document.getElementById('sideBudget').textContent = won(remaining);
    document.getElementById('sideBudgetFoot').textContent = monthLabel(state.selectedMonth) + ' 기준 · 생활비 통장 남은 예산';
  }
  function numberClass(value) { return value < 0 ? 'negative' : value > 0 ? 'positive' : ''; }
  function valueOrDash(value, hasValue) { return hasValue ? fmt(value) : '—'; }

  /* ---------- 대시보드 ---------- */

  function visualCard(title, sub, body, action) {
    return '<div class="card visual-card"><div class="visual-head"><div><h3>'+title+'</h3>'+(sub?'<div class="visual-sub">'+sub+'</div>':'')+'</div>'+(action||'')+'</div>'+body+'</div>';
  }
  function visualLink(view,label) { return '<button type="button" class="visual-link" data-goto="'+view+'">'+label+' ›</button>'; }
  function visualMonth() {
    const k=state.selectedMonth;
    return '<div class="visual-month"><button type="button" data-vmonth="-1" '+(!validMonth(shiftMonth(k,-1))?'disabled':'')+' aria-label="이전 달">‹</button><div class="period-center"><strong>'+esc(k.slice(0,4))+'년 '+monthLabel(k)+' 결산</strong><small>'+periodLabel(k)+'</small></div><button type="button" data-vmonth="1" '+(!validMonth(shiftMonth(k,1))?'disabled':'')+' aria-label="다음 달">›</button></div>';
  }
  function visualRows(rows) {
    return rows.length ? '<div class="visual-rows">'+rows.map(r=>{
      const inc=num(r.income), exp=num(r.expense);
      return '<div class="visual-row"><div><strong>'+esc(r.note||'내용 없음')+'</strong><small>'+esc(r.date||'날짜 미입력')+' · '+esc(r.category||'기타')+(r.ledger==='asanpay'?' · 아산페이':'')+'</small></div><div class="visual-amount">'+(inc?'<span class="positive">+'+won(inc)+'</span>':'')+(exp?'<span class="negative">−'+won(exp)+'</span>':'')+'</div></div>';
    }).join('')+'</div>' : '<div class="visual-empty">등록된 내역이 없어요</div>';
  }
  function visualCategories(stats) {
    const names=Object.keys(stats.categories).sort((a,b)=>stats.categories[b]-stats.categories[a]);
    return names.length ? '<div class="visual-ranks">'+names.map((n,i)=>'<div class="visual-rank"><span class="rank-num">'+(i+1)+'</span><div><div class="rank-line"><strong>'+esc(n)+'</strong><strong>'+won(stats.categories[n])+'</strong></div><div class="visual-track"><span style="width:'+Math.min(100,stats.categories[n]/stats.expense*100)+'%;background:'+ (CATEGORY_COLORS[n]||'#3182f6')+'"></span></div><small>'+Math.round(stats.categories[n]/stats.expense*100)+'%</small></div></div>').join('')+'</div>' : '<div class="visual-empty">아직 지출이 없어요</div>';
  }
  function visualFlow(settle) {
    const income=Math.max(0,settle.incomeTotal), fixed=Math.max(0,settle.fixedTotal), allowance=Math.max(0,settle.allowance*2), available=Math.max(0,settle.available), total=fixed+allowance+available;
    if(!income&&!total)return '<div class="visual-empty">월결산에 수입과 고정지출을 입력하면 흐름이 표시돼요</div>';
    const parts=[['고정지출',fixed,'#e28e92'],['부부 용돈',allowance,'#e8b875'],['생활비 입금 가능액',available,'#70ae91']].filter(p=>p[1]>0);
    let y=22;
    const paths=parts.map((p,i)=>{const h=total?118*p[1]/total:0, top=22+i*12+(y-22); const path='<path d="M 91 '+y+' C 138 '+y+' 151 '+top+' 194 '+top+' L 194 '+(top+h)+' C 151 '+(top+h)+' 138 '+(y+h)+' 91 '+(y+h)+' Z" fill="'+p[2]+'" opacity=".33"/><rect x="194" y="'+top+'" width="8" height="'+h+'" rx="3" fill="'+p[2]+'"/>';y+=h;return path;}).join('');
    return '<div class="visual-flow"><svg viewBox="0 0 300 174" role="img" aria-label="월결산 수입과 배분 흐름"><rect x="80" y="22" width="11" height="118" rx="5" fill="#3182f6"/>'+paths+'<text x="5" y="67" fill="#6b7684" font-size="11">총수입</text><text x="5" y="84" fill="#191f28" font-size="12" font-weight="bold">'+fmt(income/10000)+'만</text></svg><div class="flow-legend">'+parts.map(p=>'<div><span style="background:'+p[2]+'"></span>'+p[0]+'<strong>'+won(p[1])+'</strong></div>').join('')+'</div></div>'+(settle.available<0?'<div class="visual-warning">수입 대비 부족액 '+won(-settle.available)+'</div>':'');
  }
  function visualTrend(key,stats) {
    const dates=periodDates(key), days=dates.length, daily=Array(days).fill(0);
    stats.rows.forEach(r=>{const i=dates.indexOf(r.date);if(i>=0)daily[i]+=num(r.expense);});
    const other=stats.rows.filter(r=>!dates.includes(r.date)).reduce((sum,r)=>sum+num(r.expense),0);
    let sum=0; const totals=[0,...daily.map(v=>(sum+=v))], max=Math.max(1,...totals);
    const points=totals.map((v,i)=>[5+i*290/days,100-90*v/max]);
    const line=points.map(p=>p.join(',')).join(' ');
    return '<svg class="visual-trend" viewBox="0 0 300 110" role="img" aria-label="일별 누적 지출"><polygon points="5,100 '+line+' 295,100" fill="#e8f1fe"/><polyline points="'+line+'" fill="none" stroke="#3182f6" stroke-width="3" stroke-linejoin="round" stroke-linecap="round"/></svg><div class="visual-axis"><span>'+shortDate(dates[0])+'</span><span>'+shortDate(dates.at(-1))+'</span></div>'+(other?'<small class="historic-note">기간 외·날짜 미입력 지출 '+won(other)+' (합계에 포함)</small>':'');
  }
  function visualBudget(settle,stats,compact=false) {
    const budget=settle.budget, used=Math.max(0,stats.expense-stats.income), percent=budget>0?Math.round(used/budget*100):0;
    return '<div class="visual-budget"><div class="rank-line"><span>시작 예산 '+won(budget)+'</span><strong>잔액 '+won(stats.balance)+'</strong></div>'+(budget>0?'<div class="visual-track"><span style="width:'+Math.min(100,percent)+'%;background:'+(percent>100?'#f04452':'#3182f6')+'"></span></div><small>'+(compact?'':'순지출 기준 ')+percent+'% 사용</small>':'<small>월결산에서 생활비 예산을 설정해 주세요</small>')+'</div>';
  }
  function dashboardMetric(label,value) {
    return '<div class="dash-metric"><span>'+label+'</span><strong>'+value+'</strong></div>';
  }
  function renderDashboard() {
    const key=state.selectedMonth, main=getMonthStats(key,'main'), settle=settlementFor(key);
    const pending=requestsInPeriod(key).filter(r=>r.status==='요청'), total=pending.reduce((s,r)=>s+num(r.amount),0);
    const percent=settle.budget>0?Math.round(Math.max(0,main.expense-main.income)/settle.budget*100):0;
    const hasBudget=settle.saved.budget!=null && settle.saved.budget!=='';
    const recent=main.rows.slice().sort((a,b)=>(b.date||'').localeCompare(a.date||'')).slice(0,3);
    const distribution=PEOPLE.map(person=>{const matches=pending.filter(r=>r.payer===person);return dashboardMetric(esc(person)+' · '+matches.length+'건',won(matches.reduce((sum,r)=>sum+num(r.amount),0)));}).join('');
    document.getElementById('view-dashboard').innerHTML='<div class="stack visual-stack dashboard-v40">'+visualMonth()+
      '<section class="balance-card"><div class="balance-head"><span>생활비 통장 잔액</span><button type="button" data-goto="settlement">예산 설정 ›</button></div>'+
      '<div class="balance-number">'+won(main.balance)+'</div>'+
      '<div class="balance-progress"><span>'+ (hasBudget?percent+'% 사용':'예산 미설정')+'</span><span>'+ (hasBudget?'예산 '+won(settle.budget):'')+'</span></div>'+
      (hasBudget?'<div class="balance-track"><span style="width:'+Math.min(100,percent)+'%;background:'+(percent>100?'#ffb4b4':'#fff')+'"></span></div>':'')+
      '<div class="balance-metrics">'+dashboardMetric('사용한 생활비',won(main.expense))+dashboardMetric('추가 입금',won(main.income))+'</div></section>'+
      '<div class="dashboard-actions"><button type="button" class="dash-primary" data-goto="monthly"><span aria-hidden="true">＋</span> 내역 입력</button><button type="button" class="dash-secondary" data-goto="requests"><span aria-hidden="true">⇄</span> 정산 요청</button></div>'+
      '<section class="card visual-card pending-overview"><div class="visual-head"><h3>정산 대기 <span class="pending-count">'+pending.length+'건</span></h3>'+visualLink('requests','확인')+'</div>'+
      '<div class="pending-total">'+won(total)+'</div><div class="dash-grid">'+distribution+'</div></section>'+
      '<section class="card visual-card"><div class="visual-head"><h3>부부 월결산</h3>'+visualLink('settlement','입력·수정')+'</div><div class="dash-grid">'+
      dashboardMetric('부부 총수입',won(settle.incomeTotal))+dashboardMetric('고정지출',won(settle.fixedTotal))+
      dashboardMetric('생활비 입금 가능액',won(settle.available))+dashboardMetric('1인 용돈',won(settle.allowance))+'</div>'+
      '<div class="dashboard-mini-actions"><button type="button" data-goto="fixed">고정지출 관리 ›</button><button type="button" data-goto="settlement">월결산 ›</button></div></section>'+
      visualCard('최근 생활비 내역','',visualRows(recent),visualLink('monthly','전체'))+
      visualCard('아산페이','', '<div class="dash-grid">'+dashboardMetric('지출',won(getMonthStats(key,'asanpay').expense))+dashboardMetric('잔액',won(getMonthStats(key,'asanpay').balance))+'</div>',visualLink('calendar','달력'))+
      '</div>';
  }
  function annualData(year) {
    const rows=yearMonths(year).map(key=>({key,stats:getMonthStats(key,'main'),settle:settlementFor(key),recorded:!!getMonthRows(key,'all').length||Object.values(state.settlement[key]?.income||{}).some(v=>v!=null)||state.settlement[key]?.budget!=null||state.settlement[key]?.actual!=null}));
    return {rows,expense:rows.reduce((sum,r)=>sum+r.stats.expense,0),income:rows.reduce((sum,r)=>sum+r.settle.incomeTotal,0),budget:rows.reduce((sum,r)=>sum+r.settle.budget,0)};
  }
  function annualView(year) {
    const data=annualData(year), max=Math.max(1,...data.rows.map(r=>r.stats.expense));
    const bars=data.rows.map(r=>'<button type="button" class="annual-row" data-annual-month="'+r.key+'"><span>'+monthLabel(r.key)+'</span><span class="annual-bar"><i style="width:'+r.stats.expense/max*100+'%"></i></span><strong>'+(r.recorded?won(r.stats.expense):'—')+'</strong><span class="annual-arrow">›</span></button>').join('');
    return '<section class="card visual-card"><div class="visual-head"><h3>'+year+'년 생활비 지출</h3></div><div class="visual-big">'+won(data.expense)+'</div><div class="dash-grid">'+dashboardMetric('부부 총수입',won(data.income))+dashboardMetric('생활비 예산 합계',won(data.budget))+'</div></section>'+
      visualCard('월별 지출','', '<div class="annual-list">'+bars+'</div>');
  }
  function renderAnalysis() {
    const key=state.selectedMonth, stats=getMonthStats(key,'main'), settle=settlementFor(key);
    const previous=shiftMonth(key,-1), prev=getMonthRows(previous,'all').length?getMonthStats(previous,'main').expense:null;
    const diff=prev===null?'':(stats.expense>=prev?'지난 결산보다 '+won(stats.expense-prev)+' 더 썼어요':'지난 결산보다 '+won(prev-stats.expense)+' 덜 썼어요');
    const tabs='<div class="visual-segments analysis-tabs"><button type="button" data-analysis-mode="month" class="'+(analysisMode==='month'?'active':'')+'">월별</button><button type="button" data-analysis-mode="year" class="'+(analysisMode==='year'?'active':'')+'">연도별</button></div>';
    const year=key.slice(0,4);
    const yearNav='<div class="visual-month"><button type="button" data-vmonth="-12" aria-label="이전 연도">‹</button><strong>'+year+'년</strong><button type="button" data-vmonth="12" aria-label="다음 연도">›</button></div>';
    document.getElementById('view-analysis').innerHTML='<div class="stack visual-stack">'+tabs+(analysisMode==='year'?yearNav+annualView(year):visualMonth()+
      visualCard('생활비 지출','생활비 통장','<div class="visual-big">'+won(stats.expense)+'</div>'+(diff?'<div class="visual-sub">'+diff+'</div>':'')+visualTrend(key,stats))+
      visualCard('예산','',visualBudget(settle,stats,true),visualLink('settlement','설정'))+
      visualCard('지출 카테고리','',visualCategories(stats))+
      visualCard('월결산','',visualFlow(settle),visualLink('settlement','입력·수정')))+'</div>';
  }
  function renderCalendar() {
    const key=state.selectedMonth, dates=periodDates(key), stats=getMonthStats(key,calendarBook);
    if(!dates.includes(calendarDay)) calendarDay=periodDefaultDate(key);
    const byDate={}; stats.rows.forEach(r=>{(byDate[r.date]||(byDate[r.date]=[])).push(r);});
    const first=new Date(Number(key.slice(0,4)),Number(key.slice(5))-1,21);
    let cells=['일','월','화','수','목','금','토'].map(d=>'<div class="cal-week">'+d+'</div>').join('')+'<div></div>'.repeat(first.getDay());
    dates.forEach(date=>{const rows=byDate[date]||[], income=rows.reduce((s,r)=>s+num(r.income),0), expense=rows.reduce((s,r)=>s+num(r.expense),0);cells+='<button type="button" class="cal-cell '+(date===calendarDay?'selected':'')+'" data-cal-day="'+date+'" aria-label="'+date+'" aria-pressed="'+(date===calendarDay)+'"><span>'+((date.endsWith('-01')||date===dates[0])?shortDate(date):Number(date.slice(8)))+'</span>'+(income?'<small class="positive">+'+fmt(income)+'</small>':'')+(expense?'<small class="negative">−'+fmt(expense)+'</small>':'')+'</button>';});
    const outside=stats.rows.filter(r=>!dates.includes(r.date));
    document.getElementById('view-calendar').innerHTML='<div class="stack visual-stack">'+visualMonth()+'<div class="card visual-card"><div class="visual-pair"><div><small>수입</small><strong class="positive">'+won(stats.income)+'</strong></div><div><small>지출</small><strong>'+won(stats.expense)+'</strong></div></div><div class="visual-segments">'+[['main','생활비'],['asanpay','아산페이'],['all','전체']].map(p=>'<button type="button" data-cal-book="'+p[0]+'" class="'+(calendarBook===p[0]?'active':'')+'">'+p[1]+'</button>').join('')+'</div><div class="calendar-grid">'+cells+'</div></div>'+visualCard(esc(calendarDay),'',visualRows(byDate[calendarDay]||[]),'<button type="button" class="visual-link" data-cal-add>＋ 추가</button>')+(outside.length?visualCard('기존 기간 외·날짜 미입력 내역','',visualRows(outside),visualLink('monthly','내역')):'')+'</div>';
  }
  document.addEventListener('click',function(e){
    const mode=e.target.closest('[data-analysis-mode]'), annual=e.target.closest('[data-annual-month]');
    if(mode){analysisMode=mode.dataset.analysisMode;renderAnalysis();return;}
    if(annual){analysisMode='month';selectMonth(annual.dataset.annualMonth);return;}
    const m=e.target.closest('[data-vmonth]'), d=e.target.closest('[data-cal-day]'), b=e.target.closest('[data-cal-book]'), add=e.target.closest('[data-cal-add]');
    if(m) selectMonth(shiftMonth(state.selectedMonth,Number(m.dataset.vmonth)));
    if(d){calendarDay=d.dataset.calDay;renderCalendar();}
    if(b){calendarBook=b.dataset.calBook;renderCalendar();}
    if(add){currentView='monthly';editingId=null;ledgerFilter=calendarBook==='asanpay'?'asanpay':'main';render();document.getElementById('fDate').value=calendarDay;document.getElementById('fLedger').value=ledgerFilter;document.getElementById('entryCard').scrollIntoView({block:'start'});}
  });
  function kpi(label, value, foot, tone) {
    return '<div class="kpi ' + tone + '"><div class="kpi-label">' + label + '</div>' +
      '<div class="kpi-value">' + value + '</div><div class="kpi-foot">' + foot + '</div></div>';
  }
  function miniStat(label, value) {
    return '<div style="background:var(--surface-soft);border-radius:11px;padding:12px 14px">' +
      '<div class="muted" style="font-size:10.5px">' + label + '</div>' +
      '<div class="strong" style="font-size:15px;margin-top:4px">' + value + '</div></div>';
  }

  /* ---------- 고정지출 ---------- */
  let settlementFixedOpen = false;
  function renderActiveFixedEditor() {
    if (currentView === 'settlement') {
      settlementFixedOpen = true;
      renderSettlement();
    } else renderFixed();
  }
  function refreshFixedAmounts() {
    document.querySelectorAll('[data-fixed-total]').forEach(function (el) {
      el.textContent = won(fixedTotal(el.getAttribute('data-fixed-total')));
    });
    document.querySelectorAll('[data-fixed-grand]').forEach(function (el) {
      el.textContent = won(PEOPLE.reduce((sum, person) => sum + fixedTotal(person), 0));
    });
    document.querySelectorAll('[data-fixed-annual]').forEach(function (el) {
      el.textContent = won(PEOPLE.reduce((sum, person) => sum + fixedTotal(person), 0) * 12);
    });
    if (currentView === 'settlement') updateSettlementCalc();
  }
  function addFixedItem(person) {
    const id = uid();
    state.fixed[person].push({ id: id, name: '', amount: null });
    saveState();
    renderActiveFixedEditor();
    const scope = document.getElementById(currentView === 'settlement' ? 'view-settlement' : 'view-fixed');
    const field = scope && scope.querySelector('[data-fixed-name="' + id + '"]');
    if (field) field.focus();
  }
  document.addEventListener('keydown', function (event) {
    if (event.key !== 'Enter' || event.isComposing || !event.target.matches('input[data-fixed-amount]')) return;
    event.preventDefault();
    if (!event.repeat) addFixedItem(event.target.dataset.person);
  });
  function renderFixed() {
    const totalA = fixedTotal('서강현');
    const totalB = fixedTotal('송여진');
    const grand = totalA + totalB;
    document.getElementById('view-fixed').innerHTML =
      '<div class="stack">' +
        '<div class="summary-strip"><div><div class="label">매월 고정으로 빠지는 돈</div>' +
          '<div class="value" data-fixed-grand>' + won(grand) + '</div></div>' +
          '<div style="text-align:right"><div class="label">연간 합계</div>' +
          '<div class="strong" style="font-size:17px;margin-top:5px" data-fixed-annual>' + won(grand * 12) + '</div></div></div>' +
        '<div class="grid grid-2">' +
          PEOPLE.map(function (person, index) {
            const items = state.fixed[person] || [];
            const total = fixedTotal(person);
            return '<div class="card"><div class="card-head"><div class="fixed-person-head">' +
              '<div class="avatar ' + (index ? 'pink' : '') + '">' + esc(person.slice(0, 1)) + '</div>' +
              '<div><h3 class="card-title">' + person + ' 고정지출</h3>' +
              '<div class="card-sub">' + items.length + '개 항목</div></div></div>' +
              '<button class="btn btn-sm btn-soft" data-add-fixed="' + person + '">+ 항목 추가</button></div>' +
              '<div class="table-wrap"><table><thead><tr><th>내역</th><th class="num">금액</th><th style="width:42px"></th></tr></thead><tbody>' +
              items.map(function (item) {
                return '<tr><td><input class="name-input" type="text" value="' + esc(item.name) + '" ' +
                  'data-fixed-name="' + item.id + '" data-person="' + person + '" aria-label="내역명"></td>' +
                  '<td><input class="cell-input" type="text" inputmode="numeric" value="' + (item.amount == null ? '' : fmt(item.amount)) + '" ' +
                  'data-fixed-amount="' + item.id + '" data-person="' + person + '" aria-label="금액"></td>' +
                  '<td><button class="btn-ghost" data-del-fixed="' + item.id + '" data-person="' + person + '" title="삭제">✕</button></td></tr>';
              }).join('') +
              (items.length ? '' : '<tr><td colspan="3" class="muted">등록된 항목이 없습니다.</td></tr>') +
              '</tbody></table></div>' +
              '<div class="fixed-total"><span>' + person + ' 합계</span><span class="value" data-fixed-total="' + esc(person) + '">' + won(total) + '</span></div></div>';
          }).join('') +
        '</div>' +
        '<div class="card"><div class="card-head"><div><h3 class="card-title">생활비 계산에 반영되는 방식</h3></div></div>' +
          '<div class="settle-note">고정지출은 매월 같은 금액으로 <code>월결산 → 고정지출 차감</code>에 자동 반영됩니다. ' +
          '항목을 추가·수정·삭제하면 모든 달의 잔액이 함께 바뀝니다.<br>' +
          '보험료처럼 실제 청구 금액이 달라지는 항목은 그 달에 월별 내역으로 따로 기록해 주세요.</div></div>' +
      '</div>';
  }

  // The settlement editor uses the same saved fixed items as the dedicated fixed-expense view.
  function settlementFixedEditor() {
    const total = PEOPLE.reduce((sum, person) => sum + fixedTotal(person), 0);
    return '<div class="card settlement-fixed-card"><div class="card-head"><div><h3 class="card-title">고정지출 입력·수정</h3><div class="card-sub">매월 공통으로 차감되는 금액</div></div><strong data-fixed-grand>'+won(total)+'</strong></div>'+
      '<div class="settlement-fixed-totals">'+PEOPLE.map(person=>'<div><span>'+esc(person)+'</span><strong data-fixed-total="'+esc(person)+'">'+won(fixedTotal(person))+'</strong></div>').join('')+'</div>'+
      '<button type="button" class="btn btn-soft visual-full" id="settlementFixedToggle" aria-expanded="'+settlementFixedOpen+'" aria-controls="settlementFixedPanel">'+(settlementFixedOpen?'고정지출 접기':'고정지출 항목 입력·수정')+'</button>'+
      '<div id="settlementFixedPanel"'+(settlementFixedOpen?'':' hidden')+'><div class="settlement-fixed-editor">'+
        PEOPLE.map(person=>{
          const items=state.fixed[person]||[];
          return '<section class="settlement-fixed-person"><div class="settlement-fixed-person-head"><strong>'+esc(person)+' · '+items.length+'개</strong><button type="button" class="btn btn-sm btn-soft" data-add-fixed="'+esc(person)+'">＋ 항목 추가</button></div>'+
            '<div class="settlement-fixed-labels"><span>항목명</span><span>월 금액 (원)</span><span></span></div>'+
            (items.length?items.map(item=>'<div class="settlement-fixed-row"><input type="text" class="name-input" value="'+esc(item.name)+'" data-fixed-name="'+esc(item.id)+'" data-person="'+esc(person)+'" aria-label="'+esc(person)+' 고정지출 항목명" placeholder="항목명">'+
              '<input type="text" inputmode="numeric" class="cell-input" value="'+(item.amount==null?'':esc(fmt(item.amount)))+'" data-fixed-amount="'+esc(item.id)+'" data-person="'+esc(person)+'" aria-label="'+esc(item.name||'고정지출')+' 금액" placeholder="0">'+
              '<button type="button" class="btn-ghost" data-del-fixed="'+esc(item.id)+'" data-person="'+esc(person)+'" aria-label="'+esc(item.name||'고정지출')+' 삭제">✕</button></div>').join(''):'<div class="visual-empty">등록된 항목이 없어요</div>')+
            '</section>';
        }).join('')+'</div><p class="card-sub">수정된 금액은 모든 월의 결산에 공통 적용됩니다.</p></div></div>';
  }

  /* ---------- 월결산 ---------- */
  function renderSettlement() {
    const tableData = settlementTableData();
    const byMonth = {};
    tableData.forEach(function (row) { byMonth[row.month] = row; });
    const visibleMonths = [state.selectedMonth];
    const header = '<colgroup><col class="settlement-label-col"><col class="settlement-value-col"></colgroup><thead><tr><th scope="col">항목</th><th scope="col" class="num">금액 (원)</th></tr></thead>';

    const selectedMonth = state.selectedMonth;
    function inputCell(field, month, person, value) {
      const display = value === null || value === undefined || value === '' ? '' : fmt(value);
      const highlight = month === selectedMonth ? ' highlight-cell' : '';
      return '<td class="' + highlight.trim() + '"><input class="cell-input" type="text" inputmode="numeric" placeholder="" ' +
        'data-field="' + field + '" data-month="' + month + '"' + (person ? ' data-person="' + person + '"' : '') +
        ' value="' + display + '" aria-label="' + esc((person ? person+' ' : '')+({income:'수입',allowance:'1인 용돈',budget:'예산',actual:'실제 사용',balanceOverride:'생활비 통장 잔액'}[field]||field)) + '"></td>';
    }
    function calcCell(value, options, key, month) {
      const dash = options && options.dash;
      const cls = 'num' + (month === selectedMonth ? ' highlight-cell' : '') + (value < 0 ? ' negative' : value > 0 ? ' positive' : '');
      return '<td class="' + cls + '" data-calc="' + key + '|' + month + '">' + (dash ? '—' : fmt(value)) + '</td>';
    }
    function row(label, cells, className) {
      const content = Array.isArray(cells) ? cells.join('') : cells;
      return '<tr' + (className ? ' class="' + className + '"' : '') + '><td class="strong">' + label + '</td>' + content + '</tr>';
    }
    function section(label) {
      return '<tr class="section-row"><td colspan="' + (visibleMonths.length + 1) + '">' + label + '</td></tr>';
    }

    let body = '';
    body += section('수입');
    PEOPLE.forEach(function (person) {
      body += row(person, visibleMonths.map(function (m) {
        return inputCell('income', m, person, byMonth[m].saved.income[person]);
      }));
    });
    body += row('합계', visibleMonths.map(function (m) { return calcCell(byMonth[m].incomeTotal, null, 'incomeTotal', m); }), 'total-row');

    body += section('<div class="settlement-section-head"><span>고정지출 차감</span><button type="button" class="settlement-edit-link" data-settle-fixed>입력·수정 ›</button></div>');
    PEOPLE.forEach(function (person) {
      const key = person === PEOPLE[0] ? 'fixedA' : 'fixedB';
      body += row(esc(person) + ' 고정지출', visibleMonths.map(function (m) {
        return calcCell(byMonth[m].fixed[person], null, key, m);
      }));
    });
    body += row('고정지출 차감 후 잔액', visibleMonths.map(function (m) {
      return calcCell(byMonth[m].afterFixed, null, 'after', m);
    }), 'total-row');

    body += section('월별 배분');
    body += row('용돈 (각자)', visibleMonths.map(function (m) {
      return inputCell('allowance', m, '', byMonth[m].saved.allowance);
    }));
    body += row('생활비 입금 가능액', visibleMonths.map(function (m) {
      return calcCell(byMonth[m].available, null, 'available', m);
    }), 'total-row');
    PEOPLE.forEach(function (person) {
      const key = person === '서강현' ? 'depositA' : 'depositB';
      body += row(person + ' 입금', visibleMonths.map(function (m) {
        return calcCell(byMonth[m].deposit[person], null, key, m);
      }));
    });

    body += section('생활비 관리');
    body += row('예산', visibleMonths.map(function (m) { return inputCell('budget', m, '', byMonth[m].saved.budget); }));
    body += row('실제 사용', visibleMonths.map(function (m) {
      return inputCell('actual', m, '', byMonth[m].saved.actual);
    }));
    body += row('차이 (예산 − 사용)', visibleMonths.map(function (m) {
      return calcCell(byMonth[m].diff, { dash: byMonth[m].diff === null }, 'diff', m);
    }));
    body += row('생활비 통장 잔액', visibleMonths.map(function (m) {
      return inputCell('balanceOverride', m, '', byMonth[m].livingBalance);
    }), 'total-row');

    const focus = byMonth[selectedMonth];
    const budgetRatio = focus.budget > 0 ? Math.max(0, Math.round(focus.actual / focus.budget * 100)) : 0;

    document.getElementById('view-settlement').innerHTML =
      '<div class="stack settlement-stack">' +
        '<div class="card settlement-main-card">' +
          '<div class="settlement-title-row"><div class="settlement-title"><h2>' + selectedMonth.slice(0,4) + '년 ' + monthLabel(selectedMonth) + ' 결산</h2>' +
            '<span>'+periodLabel(selectedMonth)+'</span></div>' +
            '<button type="button" class="btn btn-sm btn-soft settlement-fill" id="fillActual">사용액 불러오기</button></div>' +
          '<div class="insight-grid">' +
            insight('수입 합계', focus.incomeTotal, 'incomeTotal') +
            insight('고정지출', focus.fixedTotal, 'fixedTotal') +
            insight('생활비 입금 가능액', focus.available, 'available') +
            insight('생활비 통장 잔액', focus.livingBalance, 'living') +
          '</div>' +
          '<div class="insight-budget"><div><span>생활비 예산 사용률</span>' +
            '<strong data-insight="budgetText">' + (focus.budget > 0 ? fmt(focus.actual) + ' / ' + fmt(focus.budget) + '원' : '예산 미입력') + '</strong></div>' +
            '<div class="bar-track"><div class="bar-fill" data-insight="budgetBar" style="width:' + Math.min(100,budgetRatio) + '%;background:' +
            (budgetRatio > 100 ? 'var(--expense)' : 'var(--primary)') + '"></div></div></div>' +
          '<div class="table-wrap settlement-table-wrap"><table class="settle-table" aria-label="'+esc(monthLabel(selectedMonth)+' 결산표')+'">' + header + '<tbody>' + body + '</tbody></table></div></div>' +
        settlementFixedEditor() +
      '</div>';
  }

  function insight(label, value, key) {
    return '<div class="insight-item"><span class="insight-label">' + label + '</span>' +
      '<strong class="insight-value ' + numberClass(value) + '" data-insight="' + key + '">' + (typeof value === 'string' ? esc(value) : won(value)) + '</strong></div>';
  }
  function updateSettlementCalc() {
    const byMonth = {};
    settlementTableData().forEach(function (row) { byMonth[row.month] = row; });
    const selected = state.selectedMonth;
    document.querySelectorAll('#view-settlement [data-calc]').forEach(function (cell) {
      const parts = cell.getAttribute('data-calc').split('|');
      const key = parts[0];
      const month = parts[1];
      const row = byMonth[month];
      if (!row) return;
      const values = {
        incomeTotal: row.incomeTotal, fixedTotal: row.fixedTotal, fixedA: row.fixed['서강현'], fixedB: row.fixed['송여진'],
        after: row.afterFixed, available: row.available,
        depositA: row.deposit['서강현'], depositB: row.deposit['송여진'],
        diff: row.diff, living: row.livingBalance
      };
      const value = values[key];
      const dash = key === 'diff' && row.diff === null;
      cell.textContent = dash ? '—' : fmt(value);
      cell.className = 'num' + (month === selected ? ' highlight-cell' : '') +
        (value < 0 ? ' negative' : value > 0 ? ' positive' : '');
    });
    const focus = byMonth[selected];
    if (!focus) return;
    const set = function (key, text) {
      const element = document.querySelector('#view-settlement [data-insight="' + key + '"]');
      if (element) element.textContent = text;
    };
    set('incomeTotal', won(focus.incomeTotal));
    set('fixedTotal', won(focus.fixedTotal));
    set('available', won(focus.available));
    set('living', won(focus.livingBalance));
    const balanceInput = document.querySelector('[data-field="balanceOverride"]');
    if (balanceInput && balanceInput !== document.activeElement) balanceInput.value = fmt(focus.livingBalance);
    set('budgetText', focus.budget > 0 ? fmt(focus.actual) + ' / ' + fmt(focus.budget) + '원' : '예산 미입력');
    const bar = document.querySelector('#view-settlement [data-insight="budgetBar"]');
    if (bar) {
      const ratio = focus.budget > 0 ? Math.max(0, Math.round(focus.actual / focus.budget * 100)) : 0;
      bar.style.width = Math.min(100,ratio) + '%';
      bar.style.background = ratio > 100 ? 'var(--expense)' : 'var(--primary)';
    }
  }

  /* ---------- 월별 내역 ---------- */
  function renderMonthly() {
    const key = state.selectedMonth;
    const stats = getMonthStats(key, ledgerFilter);
    const displayedRows = stats.rows.concat(getUnassignedRows(key,ledgerFilter));
    const tableRows = displayedRows.map(function (row) {
      const isIncome = num(row.income) > 0;
      return '<tr data-row-id="' + row.id + '"><td>' + esc(row.date || '—') + '</td>' +
        '<td>'+(!periodForDate(row.date)?'<span class="tag">날짜 미확인 · 합계 제외</span> ':'')+'<span class="tag ' + (isIncome ? 'income' : 'expense') + '">' + (isIncome ? '수입' : '지출') + '</span> ' +
        '<span class="tag">' + esc(row.category || '기타') + '</span> ' +
        (row.ledger === 'asanpay' ? '<span class="tag asanpay">아산페이</span> ' : '') +
        esc(row.note || '내용 없음') + '</td>' +
        '<td class="num ' + (isIncome ? 'positive' : '') + '">' + (isIncome ? '+' + fmt(row.income) : '—') + '</td>' +
        '<td class="num ' + (!isIncome ? 'negative' : '') + '">' + (!isIncome ? '−' + fmt(row.expense) : '—') + '</td>' +
        '<td><div class="row-actions">' +
          '<button class="btn-ghost" data-edit="' + row.id + '" title="수정">✎</button>' +
          '<button class="btn-ghost" data-delete="' + row.id + '" title="삭제">✕</button>' +
        '</div></td></tr>';
    }).join('');

    const tableHtml = displayedRows.length === 0
      ? '<div class="empty"><span class="empty-icon">✎</span><div class="empty-title">' + monthLabel(key) + '에 기록된 내역이 없습니다</div>' +
        '<div>아래 입력칸에 날짜·금액·내용을 넣고 추가해 보세요.</div></div>'
      : '<div class="table-wrap"><table><thead><tr><th style="width:110px">날짜</th><th>내용</th>' +
        '<th class="num">수입</th><th class="num">지출</th><th style="width:80px"></th></tr></thead>' +
        '<tbody>' + tableRows + '</tbody></table></div>';

    const today = new Date();
    const todayKey = today.getFullYear() + '-' + String(today.getMonth() + 1).padStart(2, '0') + '-' + String(today.getDate()).padStart(2, '0');
    const defaultDate = periodDefaultDate(key);

    document.getElementById('view-monthly').innerHTML =
      '<div class="stack">' +
        '<div class="card">' +
          '<div class="stat-chips">' +
            statChip('수입', '+' + fmt(stats.income), 'positive') +
            statChip('지출', '−' + fmt(stats.expense), 'negative') +
            statChip('잔액', won(stats.balance), numberClass(stats.balance)) +
            statChip('내역 수', stats.count + '건', '') +
          '</div></div>' +

        '<div class="card form-card" id="entryCard"><div class="card-head"><div><h3 class="card-title">' +
          (editingId ? '내역 수정' : monthLabel(key) + ' 내역 입력') + '</h3>' +
          '<div class="card-sub">'+periodLabel(key)+'</div></div>' +
          (editingId ? '<span class="edit-mode">수정 중</span>' : '') + '</div>' +
          '<form id="entryForm" autocomplete="off">' +
            '<div class="form-grid">' +
              '<label class="field"><span>날짜</span><input type="date" id="fDate" value="' + defaultDate + '" required></label>' +
              '<label class="field"><span>구분</span><select id="fType"><option value="expense">지출</option><option value="income">수입</option></select></label>' +
              '<label class="field"><span>금액 (원)</span><input type="text" id="fAmount" inputmode="numeric" placeholder="0" required></label>' +
              '<label class="field"><span>카테고리</span><select id="fCategory">' + CATEGORIES.map(function (category) {
                return '<option value="' + category + '">' + category + '</option>';
              }).join('') + '</select></label>' +
              '<label class="field span-2"><span>내용</span><input type="text" id="fNote" placeholder="예: 저녁 배달 치킨, 이안이 기저귀" required></label>' +
              '<label class="field"><span>장부</span><select id="fLedger">' +
                '<option value="main">생활비 통장</option><option value="asanpay">아산페이</option></select></label>' +
            '</div>' +
            '<div class="form-actions"><button class="btn btn-primary" type="submit">' + (editingId ? '수정 저장' : '내역 추가') + '</button>' +
              '<button class="btn" type="button" id="fCancel"' + (editingId ? '' : ' hidden') + '>입력 취소</button>' +
              '<span class="muted" style="font-size:11px">Enter 키로도 추가할 수 있습니다</span></div>' +
          '</form></div>' +

        '<div class="card excel-compact"><div class="card-title">엑셀 가져오기</div>' +
          '<button type="button" class="btn btn-soft" data-excel-open>엑셀 선택</button> <a class="btn" style="display:inline-block;text-decoration:none" href="월별내역_입력양식.xlsx" download="월별내역_입력양식.xlsx" data-excel-template>빈 양식 받기</a><div class="card-sub" data-template-status role="status"></div>' +
          '<input type="file" id="excelFile" accept=".xlsx,.xls" hidden></div>' +
        '<div class="card"><div class="card-head"><div><h3 class="card-title">' + monthLabel(key) + ' 내역</h3>' +
          '<div class="card-sub">선택한 장부: ' + (ledgerFilter === 'main' ? '생활비 통장' : ledgerFilter === 'asanpay' ? '아산페이' : '전체') + '</div></div>' +
          '<div class="ledger-switch">' +
            '<button data-ledger="main" class="' + (ledgerFilter === 'main' ? 'active' : '') + '">생활비 통장</button>' +
            '<button data-ledger="asanpay" class="' + (ledgerFilter === 'asanpay' ? 'active' : '') + '">아산페이</button>' +
            '<button data-ledger="all" class="' + (ledgerFilter === 'all' ? 'active' : '') + '">전체</button>' +
          '</div></div>' + tableHtml + '</div>' +
      '</div>';

    if (editingId) fillFormForEdit(key);
  }
  let excelLoader;
  function excelTools() {
    const script = src => new Promise((resolve,reject) => {
      const tag = document.createElement('script'); tag.src = src;
      tag.onload = resolve; tag.onerror = () => reject(Error('엑셀 도구를 불러오지 못했습니다.')); document.head.appendChild(tag);
    });
    if (!excelLoader) excelLoader = Promise.resolve().then(() => window.XLSX || script('xlsx.full.min.js')).then(() => window.LedgerExcel || script('excel-import.js?v=40')).catch(err => {excelLoader = null; throw err;});
    return excelLoader;
  }
  document.addEventListener('click', async event => {
    if (event.target.closest('[data-excel-open]')) document.getElementById('excelFile').click();
    if (event.target.closest('[data-excel-template]')) {
      document.querySelector('[data-template-status]').textContent = '양식 파일을 열거나 저장한 뒤 작성해 주세요. 다운로드 목록에서도 확인할 수 있어요.';
    }
  });
  document.addEventListener('change', async event => {
    if (event.target.id !== 'excelFile') return;
    const file = event.target.files[0]; event.target.value = ''; if (!file) return;
    try {
      await excelTools();
      const rows = window.LedgerExcel.read(await file.arrayBuffer());
      const sign = r => JSON.stringify([r.date,num(r.income),num(r.expense),String(r.note || '').trim()]);
      const book = ledgerFilter === 'asanpay' ? 'asanpay' : 'main';
      const existing = new Map();
      Object.values(state.transactions).flat().filter(r => (r.ledger || 'main') === book).forEach(r => existing.set(sign(r),(existing.get(sign(r)) || 0)+1));
      const fresh = rows.filter(r => { const k=sign(r), n=existing.get(k); if (!n) return true; existing.set(k,n-1); return false; });
      if (!fresh.length) { window.alert('모두 이미 등록된 거래입니다.'); return; }
      const counts = {}; fresh.forEach(r => { const k=periodForDate(r.date); counts[k]=(counts[k]||0)+1; });
      const summary = Object.keys(counts).sort().map(k => k+' : '+counts[k]+'건').join('\n');
      if (!window.confirm((book === 'main' ? '생활비 통장' : '아산페이')+'에 다음 거래를 추가할까요?\n'+summary+'\n기존 거래 제외: '+(rows.length-fresh.length)+'건')) return;
      fresh.forEach(r => ensureTransactions(periodForDate(r.date)).push(Object.assign({id:uid(),ledger:book,flag:'',category:detectCategory(r.note)},r)));
      if (!counts[state.selectedMonth]) state.selectedMonth = periodForDate(fresh[0].date);
      editingId=null; ledgerFilter=book; saveState(); render(); toast(fresh.length+'건을 가져왔습니다.');
    } catch (err) { window.alert('엑셀 가져오기 실패\n'+err.message); }
  });
  function statChip(label, value, cls) {
    return '<div class="stat-chip"><div class="label">' + label + '</div>' +
      '<div class="value ' + cls + '">' + value + '</div></div>';
  }
  function fillFormForEdit(key) {
    const row = transactionLocation(editingId,key)?.row;
    if (!row) { editingId = null; return; }
    document.getElementById('fDate').value = row.date || '';
    document.getElementById('fType').value = num(row.income) > 0 ? 'income' : 'expense';
    document.getElementById('fAmount').value = fmt(num(row.income) > 0 ? row.income : row.expense);
    document.getElementById('fNote').value = row.note || '';
    document.getElementById('fCategory').value = row.category || detectCategory(row.note);
    document.getElementById('fLedger').value = row.ledger || 'main';
    document.getElementById('entryCard').scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  /* ---------- 정산 요청 ---------- */
  function requestPeriod(request) {
    if (request.entryId) {
      const found=Object.keys(state.transactions).find(k=>Array.isArray(state.transactions[k]) && state.transactions[k].some(r=>r.id===request.entryId));
      if (validMonth(found)) return found;
    }
    return periodForDate(request.date)||(validMonth(request.period)?request.period:state.selectedMonth);
  }
  // Report by actual request date without moving legacy linked transactions.
  function requestSummaryPeriod(request) {
    const dated = periodForDate(request.date);
    if (validMonth(dated)) return dated;
    if (validMonth(request.period)) return request.period;
    if (request.entryId) {
      const linked = Object.keys(state.transactions).find(key=>validMonth(key)&&Array.isArray(state.transactions[key])&&state.transactions[key].some(row=>row.id===request.entryId));
      if (linked) return linked;
    }
    return periodForDate(String(request.createdAt||'').slice(0,10));
  }
  function requestsInPeriod(key) {
    return state.requests.filter(request=>requestSummaryPeriod(request)===key);
  }
  function otherPerson(person) { return PEOPLE.filter(function (name) { return name !== person; })[0] || PEOPLE[1]; }
  function renderRequests() {
    requestCategoryTouched = false;
    const periodRequests = requestsInPeriod(state.selectedMonth);
    const pending = periodRequests.filter(function (request) { return request.status === '요청'; });
    const done = periodRequests.filter(function (request) { return request.status === '완료'; });
    const sum = function (list) { return list.reduce(function (total, request) { return total + num(request.amount); }, 0); };
    const visible = (requestFilter === '전체' ? periodRequests : periodRequests.filter(function (request) { return request.status === requestFilter; }))
      .slice().sort(function (a, b) { return (b.date || '').localeCompare(a.date || ''); });

    const today = new Date();
    const todayKey = today.getFullYear() + '-' + String(today.getMonth() + 1).padStart(2, '0') + '-' + String(today.getDate()).padStart(2, '0');
    const defaultDate = periodDefaultDate(state.selectedMonth);

    const listHtml = visible.length === 0
      ? '<div class="empty"><div class="empty-title">해당 상태의 정산 요청이 없습니다</div></div>'
      : '<div class="request-items">' + visible.map(function (request) {
          const monthKey = requestSummaryPeriod(request);
          const complete = request.status === '완료';
          const id = esc(request.id);
          const period = validMonth(monthKey) ? monthKey.slice(0,4)+'년 '+monthLabel(monthKey)+' 결산' : monthKey;
          return '<article class="request-item" aria-label="정산 요청 '+esc(request.note || request.category || '내역')+'">' +
            '<div class="request-item-top"><div class="request-item-title"><strong>'+esc(request.note || request.category || '내용 없음')+'</strong></div>' +
            '<strong class="request-item-amount">'+won(request.amount)+'</strong></div>' +
            '<div class="request-item-meta"><span>'+esc(request.date || '날짜 미입력')+'</span><span>'+esc(period)+'</span></div>' +
            '<div class="request-item-info"><span class="request-payer"><strong>'+esc(request.payer)+'</strong><span class="request-arrow"> → </span>'+esc(request.target || otherPerson(request.payer))+'</span>' +
            '<div class="request-tags"><span class="tag">'+esc(request.category || '기타')+'</span><span class="tag '+(complete?'done':'wait')+'">'+(complete?'완료':'요청 대기')+'</span></div></div>' +
            '<div class="request-item-actions">' +
            (request.entryId?'<span class="request-linked">내역 등록됨</span>':'<span></span>')+
            (complete ? '<button type="button" class="btn btn-sm request-action" data-view-entry="'+id+'">내역 보기</button>' :
              '<button type="button" class="btn btn-sm btn-soft request-action" data-complete-request="'+id+'">완료 처리</button>') +
            '<button type="button" class="btn-ghost request-delete" data-delete-request="'+id+'" aria-label="정산 요청 삭제">삭제</button></div></article>';
        }).join('') + '</div>';

    document.getElementById('view-requests').innerHTML =
      '<div class="stack">' +
        '<div class="insight-strip">' +
          '<div class="insight-head"><div><span class="insight-month">'+state.selectedMonth.slice(0,4)+'년 '+monthLabel(state.selectedMonth)+' 정산 요청 현황</span>' +
            '<span class="insight-hint">'+periodLabel(state.selectedMonth)+'</span></div></div>' +
          '<div class="insight-grid">' +
            insight('요청 대기', pending.length + '건', 'requestPending') +
            insight('받을 금액', won(sum(pending)), 'requestPendingAmount') +
            insight('완료 건수', done.length + '건', 'requestDone') +
            insight('완료 금액', won(sum(done)), 'requestDoneAmount') +
          '</div></div>' +

        '<div class="card form-card" id="requestCard"><div class="card-head"><div><h3 class="card-title">새 정산 요청</h3>' +
          '</div></div>' +
          '<form id="requestForm" autocomplete="off"><div class="form-grid">' +
            '<label class="field"><span>날짜</span><input type="date" id="rDate" value="' + defaultDate + '" required></label>' +
            '<label class="field"><span>카드 결제자</span><select id="rPayer">' + PEOPLE.map(function (person) {
              return '<option value="' + person + '">' + person + '</option>';
            }).join('') + '</select></label>' +
            '<label class="field"><span>금액 (원)</span><input type="text" id="rAmount" inputmode="numeric" placeholder="0" required></label>' +
            '<label class="field"><span>카테고리</span><select id="rCategory">' + CATEGORIES.map(function (category) {
              return '<option value="' + category + '">' + category + '</option>';
            }).join('') + '</select></label>' +
            '<label class="field span-2"><span>내용</span><input type="text" id="rNote" placeholder="예: 이안이 기저귀 쿠팡 결제"></label>' +
          '</div><div class="form-actions"><button class="btn btn-primary" type="submit">요청하기</button>' +
            '<span class="muted" style="font-size:11px" id="rNoteHint" aria-live="polite"></span></div></form></div>' +

        '<div class="card request-list-card"><div class="request-list-heading"><h3 class="card-title">정산 요청 목록</h3></div>' +
          '<div class="ledger-switch request-filter-tabs" aria-label="정산 요청 상태 필터">' +
            [['전체', periodRequests.length], ['요청', pending.length], ['완료', done.length]].map(function (item) {
              const filter = item[0];
              const label = filter === '요청' ? '요청 대기' : filter;
              return '<button data-request-filter="' + filter + '" class="' + (requestFilter === filter ? 'active' : '') + '">' +
                label + ' <span class="filter-count">' + item[1] + '</span></button>';
            }).join('') +
          '</div>' + listHtml + '</div>' +

      '</div>';
    updateRequestSubmitState();
  }
  function updateRequestSubmitState() {
    const form = document.getElementById('requestForm');
    if (!form) return;
    const category = document.getElementById('rCategory');
    const note = document.getElementById('rNote');
    const button = form.querySelector('button[type="submit"]');
    const hint = document.getElementById('rNoteHint');
    const needsNote = category && category.value === '기타';
    if (button) button.disabled = !!(needsNote && !note.value.trim());
    if (hint) hint.textContent = needsNote ? '기타는 내용을 꼭 입력해 주세요' : '';
  }
  function completeRequest(id) {
    const request = state.requests.filter(function (item) { return item.id === id; })[0];
    if (!request || request.status === '완료') return;
    const monthKey = requestPeriod(request);
    if (!validMonth(monthKey)) { toast('정산 날짜를 확인해 주세요.'); return; }
    if (!state.transactions[monthKey]) state.transactions[monthKey] = [];
    const entry = {
      id: uid(), date: request.date, income: 0, expense: num(request.amount),
      note: '정산 · ' + request.note + ' (' + request.payer + ' 카드)',
      category: request.category || detectCategory(request.note),
      ledger: 'main', flag: '정산', requestId: request.id
    };
    state.transactions[monthKey].push(entry);
    request.period = monthKey;
    request.status = '완료';
    request.completedAt = new Date().toISOString();
    request.entryId = entry.id;
    requestFilter = '완료';
    saveState();
    render();
    toast('완료 목록으로 이동했습니다 · ' + monthLabel(monthKey) + ' 생활비 내역에 지출 등록 완료');
    void notifyLedgerPartner('complete', request.id);
  }
  function deleteRequest(id) {
    const request = state.requests.filter(function (item) { return item.id === id; })[0];
    if (!request) return;
    const message = request.entryId
      ? '완료된 정산 요청을 삭제할까요? 연결된 월별 내역도 함께 삭제됩니다.'
      : '이 정산 요청을 삭제할까요?';
    if (!window.confirm(message)) return;
    if (request.entryId) {
      const monthKey = requestPeriod(request);
      state.transactions[monthKey] = (state.transactions[monthKey] || []).filter(function (row) { return row.id !== request.entryId; });
    }
    state.requests = state.requests.filter(function (item) { return item.id !== id; });
    saveState();
    render();
    toast('정산 요청을 삭제했습니다.');
  }
  function viewRequestEntry(id) {
    const request = state.requests.filter(function (item) { return item.id === id; })[0];
    if (!request || !request.entryId) return;
    const linked = transactionLocation(request.entryId);
    const monthKey = periodForDate(linked?.row.date)||requestPeriod(request);
    state.selectedMonth = monthKey;
    ledgerFilter = 'main';
    currentView = 'monthly';
    saveState();
    render();
    const row = document.querySelector('[data-row-id="' + request.entryId + '"]');
    if (row) { row.classList.add('flash-row'); row.scrollIntoView({ behavior: 'smooth', block: 'center' }); }
  }

  /* ---------- 데이터 관리 ---------- */
  // Read-only overview: include every stored month and both ledgers.
  let dataDetailOpen = false;
  let dataMonth = 'all';
  let dataBook = 'all';
  let dataQuery = '';
  function allStoredTransactions() {
    return Object.keys(state.transactions || {}).flatMap(function (key) {
      return Array.isArray(state.transactions[key])
        ? state.transactions[key].map(function (row) { return { month: periodForDate(row.date)||key, row: row }; }) : [];
    }).sort(function (a, b) {
      return String(b.month).localeCompare(String(a.month)) ||
        String(b.row.date || '').localeCompare(String(a.row.date || ''));
    });
  }
  function dataBookLabel(row) {
    return row.ledger === 'asanpay' ? '아산페이' : row.ledger === 'main' || !row.ledger ? '생활비 통장' : String(row.ledger);
  }
  function dataAmount(value) {
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    if (typeof value === 'string' && /^-?\d+(?:\.\d+)?$/.test(value.replace(/,/g, '').trim())) return Number(value.replace(/,/g, ''));
    return null;
  }
  let fixedDetailOpen = false;
  function allStoredFixed() {
    return Object.keys(state.fixed || {}).flatMap(person => Array.isArray(state.fixed[person])
      ? state.fixed[person].map(item => ({ person, item })) : []);
  }
  function fixedDetailsHtml() {
    const rows = allStoredFixed();
    if (!rows.length) return '<div class="visual-empty">등록된 고정지출이 없어요</div>';
    return [...new Set(rows.map(r => r.person))].map(person => {
      const items = rows.filter(r => r.person === person);
      const total = items.reduce((sum, r) => sum + (dataAmount(r.item.amount) || 0), 0);
      return '<h4 class="data-month-heading">'+esc(person)+' · '+items.length+'개 · 월 '+won(total)+'</h4>'+
        items.map(({item}) => {
          const value = dataAmount(item.amount);
          const shown = value !== null ? won(value) : item.amount == null || item.amount === '' ? '금액 미입력' : esc(item.amount);
          return '<div class="visual-row data-fixed-row"><div><strong>'+esc(item.name || '항목명 미입력')+'</strong></div><div class="visual-amount">'+shown+'</div></div>';
        }).join('');
    }).join('');
  }
  function dataDetailsHtml() {
    const all = allStoredTransactions();
    const query = dataQuery.trim().toLowerCase();
    const found = all.filter(function (item) {
      const r = item.row;
      return (dataMonth === 'all' || item.month === dataMonth) &&
        (dataBook === 'all' || (r.ledger || 'main') === dataBook) &&
        (!query || [item.month, r.date, r.note, r.category, dataBookLabel(r), r.income, r.expense].join(' ').toLowerCase().includes(query));
    });
    const income = found.reduce((sum, x) => sum + (dataAmount(x.row.income) || 0), 0);
    const expense = found.reduce((sum, x) => sum + (dataAmount(x.row.expense) || 0), 0);
    let lastMonth = '';
    const html = found.map(function (item) {
      const r = item.row;
      const heading = lastMonth !== item.month ? '<h4 class="data-month-heading">'+esc(item.month)+'</h4>' : '';
      lastMonth = item.month;
      const inc = dataAmount(r.income), exp = dataAmount(r.expense);
      const amounts = (inc ? '<span class="positive">수입 '+won(inc)+'</span>' : '') +
        (exp ? '<span class="negative">지출 '+won(exp)+'</span>' : '') ||
        '<span>'+((inc === 0 || exp === 0) ? '0원' : '금액 미입력')+'</span>';
      return heading+'<div class="visual-row data-transaction"><div><strong>'+esc(r.note || '내용 없음')+'</strong><small>'+esc(r.date || '날짜 미입력')+' · '+esc(dataBookLabel(r))+' · '+esc(r.category || '기타')+'</small></div><div class="visual-amount">'+amounts+'</div></div>';
    }).join('');
    return '<div class="data-result-count" role="status">'+found.length+' / '+all.length+'건 · 수입 '+won(income)+' · 지출 '+won(expense)+'</div>'+
      (html || '<div class="visual-empty">조건에 맞는 내역이 없어요</div>');
  }
  function renderData() {
    const saved = localStorage.getItem(STORE_KEY);
    const size = saved ? (new Blob([saved]).size / 1024).toFixed(1) + ' KB' : '0 KB';
    const count = allStoredTransactions().length;
    const fixedRows = allStoredFixed();
    const fixedAmount = fixedRows.reduce((sum, r) => sum + (dataAmount(r.item.amount) || 0), 0);
    document.getElementById('view-data').innerHTML =
      '<div class="stack">' +
        '<div class="card"><div class="card-head"><div><h3 class="card-title">저장 상태</h3>' +
          '<div class="card-sub">' + (cloudUser ? '로그인한 두 사람의 기기에서 자동으로 동기화됩니다' : '모든 입력은 이 브라우저에 자동으로 저장됩니다') + '</div></div></div>' +
          '<div class="stat-chips data-storage-grid">' +
            statChip('저장된 내역', count + '건', '') +
            statChip('저장 용량', size, '') +
            statChip('고정지출 항목', fixedRows.length + '개', '') +
            statChip('정산 요청', state.requests.length + '건', '') +
            (cloudUser ? statChip('동기화 계정', cloudUser.email || '로그인됨', '') : '') +
          '</div>' +
          '<div class="settle-note">' + (cloudUser
            ? 'PC·폰에서 입력한 내용이 클라우드에 저장되어 서로 자동으로 반영됩니다. 그래도 중요한 시기에는 JSON 백업을 받아 두세요.'
            : '다른 브라우저나 PC에서는 볼 수 없습니다. 정기적으로 JSON 백업을 받아 두세요.') +
          ' 백업 파일은 아래 «JSON 복원»으로 다시 불러올 수 있습니다.</div></div>' +
        '<div class="card"><div class="card-head"><div><h3 class="card-title">전체 데이터 내보내기</h3><div class="card-sub">거래 · 고정지출 · 월결산 · 정산 요청을 하나의 CSV로 저장</div></div></div><button type="button" class="btn btn-primary visual-full" data-data-action="all-data-csv">전체 데이터 CSV 다운로드</button></div>' +
        '<div class="card data-all-card"><div class="card-head"><div><h3 class="card-title">전체 거래 내역 · '+count+'건</h3><div class="card-sub">기간과 장부 전체 · 기준 월과 무관</div></div></div>' +
          '<div class="data-overview-actions"><button type="button" class="btn btn-primary" id="dataDetailToggle" aria-expanded="'+dataDetailOpen+'">'+(dataDetailOpen?'내역 접기':'전체 내역 보기')+'</button><button type="button" class="btn" data-data-action="transactions-csv">거래만 CSV</button></div>' +
          '<div id="dataDetailPanel"'+(dataDetailOpen?'':' hidden')+'><div class="data-filter-grid">' +
          '<label class="field"><span>기간</span><select id="dataAllMonth"><option value="all">전체 기간</option>'+[...new Set(allStoredTransactions().map(x=>x.month))].map(key=>'<option value="'+esc(key)+'"'+(key===dataMonth?' selected':'')+'>'+esc(key)+'</option>').join('')+'</select></label>' +
          '<label class="field"><span>장부</span><select id="dataAllBook"><option value="all">전체 장부</option><option value="main"'+(dataBook==='main'?' selected':'')+'>생활비 통장</option><option value="asanpay"'+(dataBook==='asanpay'?' selected':'')+'>아산페이</option></select></label>' +
          '<label class="field"><span>검색</span><input type="search" id="dataAllQuery" placeholder="내용, 카테고리, 날짜, 금액" value="'+esc(dataQuery)+'"></label></div><div id="dataDetailRows"></div></div></div>' +
        '<div class="card data-all-card"><div class="card-head"><div><h3 class="card-title">고정지출 · '+fixedRows.length+'개</h3><div class="card-sub">월 합계 '+won(fixedAmount)+'</div></div></div>' +
          '<div class="data-overview-actions"><button type="button" class="btn btn-primary" id="fixedDetailToggle" aria-expanded="'+fixedDetailOpen+'">'+(fixedDetailOpen?'항목 접기':'고정지출 전체 보기')+'</button><button type="button" class="btn" data-data-action="fixed-csv">고정지출 CSV</button></div>' +
          '<div id="fixedDetailPanel"'+(fixedDetailOpen?'':' hidden')+'>'+(fixedDetailOpen?fixedDetailsHtml():'')+'</div>' +
          '<button type="button" class="visual-link" data-goto="fixed">고정지출 수정</button></div>' +
        '<div class="data-actions">' +
          dataAction('install', '▣', '앱으로 설치', '홈화면에 아이콘으로 설치해 앱처럼 엽니다. (주소를 https로 열었을 때 표시)') +
          (cloudUser ? dataAction('logout', '⎋', '로그아웃', '이 기기에서 로그아웃합니다. 데이터는 클라우드에 그대로 남습니다.') : '') +
          dataAction('backup', '↓', 'JSON 백업 받기', '지금까지 입력한 전체 데이터를 파일로 저장합니다.') +
          dataAction('restore', '↑', 'JSON 복원', '백업 파일을 선택해 이전 데이터로 되돌립니다.') +
          dataAction('csv', '▤', '거래·정산요청 CSV', '거래와 정산 요청을 함께 내보냅니다. 정산 완료 내역은 중복 집계에 주의하세요.') +
          dataAction('reset', '↺', '초기 데이터로 되돌리기', '엑셀에서 가져온 원래 상태로 초기화합니다.') +
        '</div>' +
        '<div class="card" id="pushSettingsCard"><div class="card-head"><h3 class="card-title">알림 설정</h3></div><div class="push-settings-actions"></div><div class="app-version">앱 버전 v48</div></div>' +
        '<input type="file" id="restoreFile" accept="application/json,.json" hidden>' +
      '</div>';

    const panel = document.getElementById('dataDetailPanel');
    const toggle = document.getElementById('dataDetailToggle');
    const detailRows = document.getElementById('dataDetailRows');
    const updateDetails = function () { if (dataDetailOpen) detailRows.innerHTML = dataDetailsHtml(); };
    toggle.addEventListener('click', function () {
      dataDetailOpen = !dataDetailOpen; panel.hidden = !dataDetailOpen;
      toggle.textContent = dataDetailOpen ? '내역 접기' : '전체 내역 보기';
      toggle.setAttribute('aria-expanded', String(dataDetailOpen)); updateDetails();
    });
    document.getElementById('dataAllMonth').addEventListener('change', function (event) { dataMonth = event.target.value; updateDetails(); });
    document.getElementById('dataAllBook').addEventListener('change', function (event) { dataBook = event.target.value; updateDetails(); });
    document.getElementById('dataAllQuery').addEventListener('input', function (event) { dataQuery = event.target.value; updateDetails(); });
    updateDetails();

    const fixedToggle = document.getElementById('fixedDetailToggle');
    const fixedPanel = document.getElementById('fixedDetailPanel');
    fixedToggle.addEventListener('click', function () {
      fixedDetailOpen = !fixedDetailOpen;
      fixedPanel.hidden = !fixedDetailOpen;
      fixedToggle.textContent = fixedDetailOpen ? '항목 접기' : '고정지출 전체 보기';
      fixedToggle.setAttribute('aria-expanded', String(fixedDetailOpen));
      if (fixedDetailOpen) fixedPanel.innerHTML = fixedDetailsHtml();
    });

    const pushButton = document.createElement('button');
    pushButton.type = 'button'; pushButton.className = 'btn btn-sm'; pushButton.textContent = '이 기기 알림 켜기';
    pushButton.addEventListener('click', async function () { pushButton.disabled = true; try { if (await enableLedgerPush()) pushButton.textContent = '이 기기 알림 등록 완료'; } finally { pushButton.disabled = false; } });
    if (cloudUser) {
      const card = document.getElementById('pushSettingsCard');
      card.querySelector('.push-settings-actions').appendChild(pushButton);
      const testButton = document.createElement('button');
      testButton.type = 'button'; testButton.className = 'btn btn-sm'; testButton.textContent = '내 폰에 테스트 알림 보내기';
      testButton.addEventListener('click', async function () {
        testButton.disabled = true;
        try {
          if (!await enableLedgerPush()) return;
          ledgerPushStatus('테스트 알림 발송 중…');
          const result = await pushTimeout(cloud.functions.invoke('send-push', {body:{action:'test-self'}}),30000);
          if (result.error) throw new Error('테스트 발송 오류');
          const sent = Number(result.data?.sent || 0);
          const failed = Number(result.data?.failed || 0);
          const message = sent ? '푸시 서버 전송 성공 ' + sent + '건 · 알림 센터를 확인해 주세요' : '전송 실패 또는 등록 기기 없음 (' + failed + '건 실패)'; ledgerPushStatus(message); toast(message);
        } catch(e) { ledgerPushStatus(e.message || '테스트 실패'); toast(e.message || '테스트 실패'); }
        finally { testButton.disabled = false; }
      });
      card.querySelector('.push-settings-actions').appendChild(testButton);
      const pushStatus = document.createElement('div'); pushStatus.id = 'ledgerPushStatus'; pushStatus.className = 'muted'; pushStatus.style.cssText = 'font-size:12px;padding:8px;overflow-wrap:anywhere'; pushStatus.textContent = ledgerPushMessage; card.appendChild(pushStatus);
    }
    const installButton = document.querySelector('[data-data-action="install"]');
    if (installButton) installButton.hidden = !installPrompt;
  }
  function dataAction(action, icon, name, desc) {
    return '<button class="data-action" data-data-action="' + action + '">' +
      '<div class="ico">' + icon + '</div><div class="name">' + name + '</div><div class="desc">' + desc + '</div></button>';
  }

  /* ---------- 이벤트 ---------- */
  document.addEventListener('click', function (event) {
    const nav = event.target.closest('[data-view]');
    if (nav) { currentView = nav.getAttribute('data-view'); editingId = null; render(); return; }

    const goto = event.target.closest('[data-goto]');
    if (goto) { currentView = goto.getAttribute('data-goto'); render(); return; }

    const tab = event.target.closest('[data-month-tab]');
    if (tab) {
      selectMonth(tab.getAttribute('data-month-tab')); return;
    }

    const ledger = event.target.closest('[data-ledger]');
    if (ledger) { ledgerFilter = ledger.getAttribute('data-ledger'); renderMonthly(); return; }

    const requestFilterButton = event.target.closest('[data-request-filter]');
    if (requestFilterButton) { requestFilter = requestFilterButton.getAttribute('data-request-filter'); renderRequests(); return; }
    const complete = event.target.closest('[data-complete-request]');
    if (complete) { completeRequest(complete.getAttribute('data-complete-request')); return; }
    const deleteRequestButton = event.target.closest('[data-delete-request]');
    if (deleteRequestButton) { deleteRequest(deleteRequestButton.getAttribute('data-delete-request')); return; }
    const viewEntry = event.target.closest('[data-view-entry]');
    if (viewEntry) { viewRequestEntry(viewEntry.getAttribute('data-view-entry')); return; }

    const fixedJump = event.target.closest('[data-settle-fixed]');
    if (fixedJump) {
      settlementFixedOpen = true;
      const panel = document.getElementById('settlementFixedPanel');
      const toggle = document.getElementById('settlementFixedToggle');
      if (panel) { panel.hidden = false; panel.scrollIntoView({behavior:'smooth',block:'start'}); }
      if (toggle) { toggle.setAttribute('aria-expanded','true'); toggle.textContent='고정지출 접기'; }
      return;
    }
    const fixedToggle = event.target.closest('#settlementFixedToggle');
    if (fixedToggle) {
      settlementFixedOpen = !settlementFixedOpen;
      document.getElementById('settlementFixedPanel').hidden = !settlementFixedOpen;
      fixedToggle.setAttribute('aria-expanded', String(settlementFixedOpen));
      fixedToggle.textContent = settlementFixedOpen ? '고정지출 접기' : '고정지출 항목 입력·수정';
      return;
    }
    const addFixed = event.target.closest('[data-add-fixed]');
    if (addFixed) {
      const person = addFixed.getAttribute('data-add-fixed');
      addFixedItem(person); return;
    }
    const delFixed = event.target.closest('[data-del-fixed]');
    if (delFixed) {
      const id = delFixed.getAttribute('data-del-fixed');
      const person = delFixed.getAttribute('data-person');
      const item = (state.fixed[person] || []).find(entry => entry.id === id);
      if (!item || !window.confirm((item.name || '고정지출 항목') + '을(를) 삭제할까요? 모든 월의 결산에 반영됩니다.')) return;
      state.fixed[person] = state.fixed[person].filter(function (entry) { return entry.id !== id; });
      saveState(); renderActiveFixedEditor(); toast('고정지출 항목을 삭제했습니다.'); return;
    }

    const edit = event.target.closest('[data-edit]');
    if (edit) { editingId = edit.getAttribute('data-edit'); renderMonthly(); return; }
    const del = event.target.closest('[data-delete]');
    if (del) {
      const id = del.getAttribute('data-delete');
      const found = transactionLocation(id,state.selectedMonth);
      if (!found) return;
      state.transactions[found.bucket] = state.transactions[found.bucket].filter(row=>row.id!==id);
      if (editingId === id) editingId = null;
      saveState(); render(); toast('내역을 삭제했습니다.'); return;
    }

    if (event.target.closest('#fCancel')) { editingId = null; renderMonthly(); return; }
    if (event.target.closest('#fillActual')) {
      const month = state.selectedMonth;
      const stats = getMonthStats(state.selectedMonth,'main');
      const prior = state.settlement[month]?.actual;
      if (prior != null && prior !== '' && prior !== stats.expense && !window.confirm('실제 사용 금액 '+won(prior)+'을(를) 생활비 통장 지출 합계 '+won(stats.expense)+'으로 바꿀까요?')) return;
      const saved = ensureSettlement(month);
      saved.actual = stats.expense;
      saveState();
      const actualInput = document.querySelector('#view-settlement [data-field="actual"]');
      if (actualInput) actualInput.value = fmt(stats.expense);
      updateSettlementCalc();
      toast(monthLabel(state.selectedMonth) + ' 실제 사용액을 ' + fmt(stats.expense) + '원으로 채웠습니다.');
      return;
    }

    const dataActionButton = event.target.closest('[data-data-action]');
    if (dataActionButton) {
      const action = dataActionButton.getAttribute('data-data-action');
      if (action === 'install') {
        if (!installPrompt) {
          toast('주소창의 https 주소를 열면 설치 버튼이 나타납니다. 아이폰은 Safari 공유 → «홈 화면에 추가»를 사용하세요.');
          return;
        }
        installPrompt.prompt();
        installPrompt.userChoice.then(function () {
          installPrompt = null;
          renderData();
        });
        return;
      }
      if (action === 'logout') {
        if (!cloud) return;
        cloud.auth.signOut().then(function () {
          cloudUser = null;
          cloudReady = false;
          clearInterval(cloudPoll);
          cloudPoll = null;
          showAuthGate('로그아웃했습니다.');
        });
        return;
      }
      if (action === 'backup') {
        download('이안이네 가계부_백업_' + new Date().toISOString().slice(0, 10) + '.json',
          JSON.stringify(state, null, 2), 'application/json');
        toast('백업 파일을 받았습니다.');
      }
      if (action === 'restore') document.getElementById('restoreFile').click();
      if (action === 'csv') { exportCsv(); toast('CSV 파일을 받았습니다.'); }
      if (action === 'transactions-csv') { exportTransactionsCsv(); toast('전체 거래 내역 CSV 파일을 받았습니다.'); }
      if (action === 'fixed-csv') { exportFixedCsv(); toast('고정지출 CSV 파일을 받았습니다.'); }
      if (action === 'all-data-csv') { exportAllDataCsv(); toast('전체 데이터 CSV 파일을 받았습니다.'); }
      if (action === 'reset') {
        if (window.confirm('엑셀에서 가져온 원래 데이터로 되돌릴까요? 지금 입력한 내용은 사라집니다.')) {
          state = normalizeState(seedState()); saveState(); render(); toast('초기 데이터로 되돌렸습니다.');
        }
      }
    }
  });

  document.addEventListener('input', function (event) {
    const target = event.target;
    if (target.id === 'fNote' && !editingId) {
      document.getElementById('fCategory').value = detectCategory(target.value);
    }
    if (target.id === 'rNote') {
      const categoryField = document.getElementById('rCategory');
      if (target.value.trim() && !requestCategoryTouched) categoryField.value = detectCategory(target.value);
      updateRequestSubmitState();
    }
    if (target.hasAttribute('data-fixed-name')) {
      const person = target.getAttribute('data-person');
      const item = (state.fixed[person] || []).filter(function (entry) { return entry.id === target.getAttribute('data-fixed-name'); })[0];
      if (item) { item.name = target.value; saveState(); }
      return;
    }
    if (target.hasAttribute('data-fixed-amount')) {
      const person = target.getAttribute('data-person');
      const item = (state.fixed[person] || []).filter(function (entry) { return entry.id === target.getAttribute('data-fixed-amount'); })[0];
      if (item) { const value = parseMoney(target.value); item.amount = value; saveState(); refreshFixedAmounts(); }
      return;
    }
    if (target.hasAttribute('data-field')) {
      const month = target.getAttribute('data-month');
      const field = target.getAttribute('data-field');
      const person = target.getAttribute('data-person');
      const value = parseMoney(target.value);
      if (!validMonth(month)) return;
      const saved=ensureSettlement(month);
      if (field === 'income') saved.income[person] = value;
      else saved[field] = value;
      saveState();
      updateSettlementCalc();
      if (month === state.selectedMonth) refreshSidebarBudget();
    }
  });

  document.addEventListener('focusout', function (event) {
    const target = event.target;
    if (!target.hasAttribute || !(target.hasAttribute('data-field') || target.hasAttribute('data-fixed-amount') ||
        target.id === 'fAmount' || target.id === 'rAmount')) return;
    const value = parseMoney(target.value);
    if (target.dataset.field === 'balanceOverride' && value === null) {
      target.value = fmt(settlementFor(target.dataset.month).livingBalance);
    } else target.value = value === null ? '' : fmt(value);
  });

  document.addEventListener('change', function (event) {
    if (event.target.id === 'fDate' || event.target.id === 'rDate') {
      const key=periodForDate(event.target.value);
      if(validMonth(key)&&key!==state.selectedMonth) toast(key.slice(0,4)+'년 '+monthLabel(key)+' 결산에 등록됩니다.');
    }
    if (event.target.id === 'rCategory') {
      requestCategoryTouched = true;
      updateRequestSubmitState();
      return;
    }
    if (event.target.id === 'globalMonth') {
      selectMonth(event.target.value); return;
    }
    if (event.target.id === 'restoreFile') {
      const file = event.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = function () {
        try {
          const parsed = JSON.parse(String(reader.result).replace(/^\uFEFF/, ''));
          if (!parsed.fixed || !parsed.transactions || !parsed.settlement) throw new Error('형식 오류');
          state = normalizeState(parsed);
          saveState(); render(); toast('백업 데이터를 복원했습니다.');
        } catch (error) {
          toast('올바른 백업 파일이 아닙니다.');
        }
        event.target.value = '';
      };
      reader.readAsText(file, 'utf-8');
    }
  });

  document.addEventListener('submit', function (event) {
    if (event.target.id === 'requestForm') {
      event.preventDefault();
      const date = document.getElementById('rDate').value;
      const payer = document.getElementById('rPayer').value;
      const amount = parseMoney(document.getElementById('rAmount').value);
      const note = document.getElementById('rNote').value.trim();
      const category = document.getElementById('rCategory').value;
      if (!validMonth(periodForDate(date)) || !amount || amount <= 0) { toast('날짜와 금액을 입력해 주세요.'); return; }
      if (category === '기타' && !note) { toast('카테고리가 기타일 때는 내용을 입력해 주세요.'); return; }
      const newRequestId = uid();
      state.requests.push({
        id: newRequestId, date: date, period:periodForDate(date), payer: payer, target: '서강현',
        amount: amount, category: category, note: note,
        status: '요청', createdAt: new Date().toISOString(), entryId: null
      });
      state.selectedMonth = periodForDate(date);
      requestFilter = '요청';
      saveState();
      render();
      const pendingCard = document.querySelector('#view-requests .request-list-card');
      if (pendingCard) pendingCard.scrollIntoView({ behavior: 'smooth', block: 'start' });
      toast('요청 대기에 등록했습니다. 받은 뒤 «완료 처리»를 눌러 주세요.');
      void notifyLedgerPartner('request', newRequestId);
      return;
    }
    if (event.target.id !== 'entryForm') return;
    event.preventDefault();
    const sourceKey = state.selectedMonth;
    const type = document.getElementById('fType').value;
    const amount = parseMoney(document.getElementById('fAmount').value);
    const note = document.getElementById('fNote').value.trim();
    const date = document.getElementById('fDate').value;
    const location=editingId?transactionLocation(editingId,sourceKey):null;
    if (editingId && !location) { toast('수정할 내역을 찾을 수 없습니다.'); return; }
    const key=periodForDate(date);
    if (!validMonth(key)) { toast('날짜를 확인해 주세요.'); return; }
    if (!amount || amount < 0 || !note) { toast('금액과 내용을 모두 입력해 주세요.'); return; }
    const payload = {
      date: date, income: type === 'income' ? amount : 0,
      expense: type === 'expense' ? amount : 0,
      note: note, category: document.getElementById('fCategory').value,
      ledger: document.getElementById('fLedger').value, flag: ''
    };
    if (editingId) {
      const row = location.row;
      if (row) {
        // Keep linked completed requests in their original month to preserve the connection.
        if (row.requestId && key!==sourceKey) { toast('정산 연결 내역의 월은 변경할 수 없습니다.'); return; }
        Object.assign(row,payload);
        if (key!==sourceKey) {
          state.transactions[location.bucket]=state.transactions[location.bucket].filter(item=>item.id!==editingId);
          ensureTransactions(key).push(row);
        }
      }
      editingId = null;
      toast('내역을 수정했습니다.');
    } else {
      ensureTransactions(key).push(Object.assign({ id: uid() }, payload));
      toast(monthLabel(key) + ' 내역을 추가했습니다.');
    }
    state.selectedMonth=key;
    saveState();
    ledgerFilter = payload.ledger;
    render();
    document.getElementById('fAmount').value = '';
    document.getElementById('fNote').value = '';
    document.getElementById('fAmount').focus();
  });

  /* ---------- 파일 내보내기 ---------- */
  function download(filename, content, type, bom) {
    const blob = new Blob([(bom ? '\uFEFF' : '') + content], { type: type + ';charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url; anchor.download = filename;
    document.body.appendChild(anchor);
    anchor.click();
    document.body.removeChild(anchor);
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
  }
  function csvText(value) {
    // Protect spreadsheet users from formula injection in imported text.
    const text = String(value == null ? '' : value);
    return '"' + (/^[\s]*[=+@-]/.test(text) ? "'" + text : text).replace(/"/g, '""') + '"';
  }
  function exportTransactionsCsv() {
    const lines = ['기준월,장부,날짜,수입,지출,카테고리,내용'];
    allStoredTransactions().forEach(function (item) {
      const r = item.row;
      const row = [csvText(item.month), csvText(dataBookLabel(r)), csvText(r.date),
        dataAmount(r.income) ?? '', dataAmount(r.expense) ?? '', csvText(r.category || '기타'), csvText(r.note)];
      lines.push(row.join(','));
    });
    download('이안이네 가계부_전체거래내역.csv', lines.join('\r\n'), 'text/csv', true);
  }
  // Preserve numeric zero and leave genuinely missing values blank.
  function csvAmount(value) {
    const amount = dataAmount(value);
    return amount === null ? csvText(value) : amount;
  }
  function exportFixedCsv() {
    const lines = ['담당자,고정지출 항목,월 금액(원)'];
    allStoredFixed().forEach(({person, item}) => lines.push([csvText(person), csvText(item.name), csvAmount(item.amount)].join(',')));
    download('이안이네 가계부_고정지출.csv', lines.join('\r\n'), 'text/csv', true);
  }
  function exportAllDataCsv() {
    const lines = ['자료구분,기준월,날짜,장부,담당자,정산대상,항목,수입(원),지출(원),설정·요청금액(원),카테고리,내용,상태'];
    function add(type, month, date, book, person, target, name, income, expense, value, category, note, status) {
      lines.push([csvText(type),csvText(month),csvText(date),csvText(book),csvText(person),csvText(target),
        csvText(name),csvAmount(income),csvAmount(expense),csvAmount(value),csvText(category),csvText(note),csvText(status)].join(','));
    }
    allStoredTransactions().forEach(({month, row:r}) => {
      add('거래',month,r.date,dataBookLabel(r),'','','',r.income,r.expense,null,r.category,r.note,'');
    });
    allStoredFixed().forEach(({person,item}) => {
      add('고정지출','','','',person,'',item.name,null,null,item.amount,'','','매월 고정 금액');
    });
    Object.keys(state.settlement || {}).sort().forEach(key => {
      const saved = state.settlement[key];
      if (!saved || typeof saved !== 'object') return;
      const month = key;
      const write = (person, name, value) => {
        if (value !== null && value !== undefined && value !== '') add('월결산',month,'','',person,'',name,null,null,value,'','','저장값');
      };
      Object.entries(saved.income || {}).forEach(([person,value]) => write(person,'수입',value));
      write('','용돈(각자)',saved.allowance);
      write('','생활비 예산',saved.budget);
      write('','실제 사용',saved.actual);
      write('','생활비 통장 잔액(직접 입력)',saved.balanceOverride);
    });
    state.requests.forEach(r => {
      add('정산요청',requestPeriod(r),r.date,dataBookLabel(r),r.payer,r.target,'정산 요청',null,null,r.amount,r.category,r.note,r.status);
    });
    download('이안이네 가계부_전체데이터.csv', lines.join('\r\n'), 'text/csv', true);
  }
  function exportCsv() {
    const lines = ['월,장부,날짜,구분,금액,카테고리,내용'];
    allStoredTransactions().slice().reverse().forEach(function ({month:key,row}) {
        const type = num(row.income) > 0 ? '수입' : '지출';
        const amount = num(row.income) > 0 ? num(row.income) : num(row.expense);
        const cells = [
          key,
          row.ledger === 'asanpay' ? '아산페이' : '생활비 통장',
          row.date || '', type, amount, row.category || '기타', row.note || ''
        ];
        lines.push(cells.map(function (cell) { return '"' + String(cell).replace(/"/g, '""') + '"'; }).join(','));
    });
    state.requests.forEach(function (request) {
      const monthKey = requestPeriod(request);
      const cells = [
        monthKey,
        '정산요청', request.date || '', request.status === '완료' ? '정산완료' : '정산대기',
        num(request.amount), request.category || '기타',
        request.payer + ' → ' + (request.target || otherPerson(request.payer)) + ' ' + request.note
      ];
      lines.push(cells.map(function (cell) { return '"' + String(cell).replace(/"/g, '""') + '"'; }).join(','));
    });
    download('이안이네 가계부_전체내역.csv', lines.join('\r\n'), 'text/csv', true);
  }

  /* ---------- 시작 ---------- */
  function startApp() {
    if (appStarted) { render(); startCloudPolling(); return; }
    appStarted = true;
    state.selectedMonth=todayMonth();
    render();
    // Migration is local until the next intentional financial edit.
    try { localStorage.setItem(STORE_KEY,JSON.stringify(encodeState())); } catch (_) {}
    startCloudPolling();
  }

  async function boot() {
    window.addEventListener('beforeinstallprompt', function (event) {
      event.preventDefault();
      installPrompt = event;
      if (currentView === 'data') renderData();
    });
    window.addEventListener('appinstalled', function () {
      installPrompt = null;
      if (currentView === 'data') renderData();
      toast('앱으로 설치했습니다.');
    });

    if (!cloudConfigured()) {
      startApp();
      return;
    }
    if (!window.supabase) {
      showAuthGate('인터넷 연결을 확인해 주세요. 로그인 라이브러리를 불러오지 못했습니다.');
      return;
    }

    cloud = window.supabase.createClient(REMOTE.supabaseUrl, REMOTE.supabaseAnonKey, {
      auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true }
    });
    bindAuthEvents();

    cloud.auth.onAuthStateChange(function (event) {
      if (event === 'SIGNED_OUT') {
        cloudUser = null;
        cloudReady = false;
        clearInterval(cloudPoll);
        cloudPoll = null;
        showAuthGate('로그아웃했습니다.');
      }
    });

    try {
      const sessionResult = await cloud.auth.getSession();
      const session = sessionResult.data && sessionResult.data.session;
      if (!session) {
        showAuthGate('');
        return;
      }
      cloudUser = session.user;
      const loaded = await loadCloudState();
      if (!loaded) {
        showAuthGate('데이터베이스를 불러오지 못했습니다. SQL Editor에서 테이블 생성 SQL을 실행했는지 확인해 주세요.');
        return;
      }
      hideAuthGate();
      startApp();
    } catch (error) {
      console.error(error);
      showAuthGate('로그인 상태를 확인하지 못했습니다. 인터넷 연결을 확인해 주세요.');
    }
  }

  boot();
})();





