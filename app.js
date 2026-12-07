(() => {
  'use strict';

  const TABLE_DAYS = 14;
  const LS_LAST = 'dailystock.last';
  const WEEKDAYS = ['日', '一', '二', '三', '四', '五', '六'];
  const LIVE_MS = 60000;      // 交易時段內每分鐘更新即時報價

  const $ = (sel) => document.querySelector(sel);
  const state = {
    sym: null,                // 目前顯示的股票，例如 0005.HK
    match: null,              // 搜尋框目前的最佳配對 { sym, name }
    prices: { stocks: {} }, names: {},
    live: { ok: null, time: null }, liveBusy: false,
    chartDays: 14, chart: null,
  };

  // ---------- 數字及日期格式（阿拉伯數字） ----------
  const fmtCache = {};
  function fmt(v, digits) {
    if (v == null || Number.isNaN(v)) return '—';
    const d = digits ?? (Math.abs(v) < 10 ? 3 : 2);
    fmtCache[d] ||= new Intl.NumberFormat('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
    return fmtCache[d].format(v);
  }
  const signed = (v, digits) => (v > 0 ? '+' : '') + fmt(v, digits);
  function parseIso(iso) {
    const [y, m, d] = iso.split('-').map(Number);
    return { y, m, d, wd: WEEKDAYS[new Date(y, m - 1, d).getDay()] };
  }
  const fmtDateShort = (iso) => { const p = parseIso(iso); return `${p.m}/${p.d}（${p.wd}）`; };
  const fmtDateLong = (iso) => { const p = parseIso(iso); return `${p.y}年${p.m}月${p.d}日（${p.wd}）`; };
  const fmtAxisDate = (iso) => { const p = parseIso(iso); return `${p.m}/${p.d}`; };
  function fmtDateTime(isoTs) {
    const p = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Hong_Kong', month: 'numeric', day: 'numeric',
      hour: '2-digit', minute: '2-digit', hour12: false,
    }).formatToParts(new Date(isoTs)).reduce((a, x) => (a[x.type] = x.value, a), {});
    return `${p.month}月${p.day}日 ${p.hour}:${p.minute}`;
  }

  function normalizeSymbol(raw) {
    let s = String(raw || '').trim().toUpperCase().replace(/\s+/g, '');
    s = s.replace(/\.HK$/, '');
    if (!/^\d{1,5}$/.test(s)) return null;
    s = s.replace(/^0+/, '') || '0';
    return s.padStart(4, '0') + '.HK';
  }
  const shortCode = (sym) => sym.replace('.HK', '');
  const code5 = (sym) => shortCode(sym).padStart(5, '0');
  const tcCode = (sym) => 'hk' + code5(sym);

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  async function fetchStatic(path) {
    const res = await fetch(`${path}?t=${Date.now()}`, { cache: 'no-store' });
    if (!res.ok) throw new Error(`${path} ${res.status}`);
    return res.json();
  }

  function notice(text) {
    const el = $('#notice');
    el.textContent = text || '';
    el.hidden = !text;
  }

  // ---------- 價格資料 ----------
  const stockData = (sym) => state.prices.stocks?.[sym] || null;
  const hasCJK = (t) => /[㐀-鿿]/.test(t || '');
  // 名稱優先使用中文：港交所名稱 → 其他含中文名稱 → 代號
  function displayName(sym) {
    const all = [state.names[code5(sym)], stockData(sym)?.name].filter(Boolean);
    return all.find(hasCJK) || all[0] || shortCode(sym);
  }
  function priceOf(sym) {
    const d = stockData(sym);
    return d?.current ?? d?.history?.[d.history.length - 1]?.c ?? null;
  }

  // ---------- 即時報價（騰訊） ----------
  // 港股交易時段：週一至五 09:00–12:00、13:00–16:10（含收市競價）
  function marketOpen(date = new Date()) {
    const p = new Intl.DateTimeFormat('en-US', {
      timeZone: 'Asia/Hong_Kong', weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).formatToParts(date).reduce((a, x) => (a[x.type] = x.value, a), {});
    if (p.weekday === 'Sat' || p.weekday === 'Sun') return false;
    const m = Number(p.hour) * 60 + Number(p.minute);
    return (m >= 540 && m < 720) || (m >= 780 && m <= 970);
  }

  // 把一個報價放入該股票的歷史：同日則取代，較新則加在最後
  function mergeQuote(sym, d, h, l, c) {
    const all = (state.prices.stocks ||= {});
    const st = (all[sym] ||= { name: '', current: null, history: [] });
    const hist = st.history;
    const lastRow = hist[hist.length - 1];
    const row = { d, h, l, c };
    if (lastRow && lastRow.d === d) hist[hist.length - 1] = row;
    else if (!lastRow || lastRow.d < d) hist.push(row);
    else return;
    st.current = c;
  }

  async function fetchLiveQuote(sym) {
    try {
      const res = await fetch(`https://qt.gtimg.cn/q=${tcCode(sym)}`, { cache: 'no-store' });
      if (!res.ok) throw new Error(res.status);
      const text = new TextDecoder('gbk').decode(await res.arrayBuffer());
      const m = text.match(/v_hk(\d+)="([^"]*)"/);
      const f = m ? m[2].split('~') : [];
      const last = Number(f[3]);
      const h = Number(f[33]);
      const l = Number(f[34]);
      const t = f[30]; // 例如 2026/11/23 16:08:28
      if (f.length < 35 || !(last > 0) || !/^\d{4}\/\d{2}\/\d{2}/.test(t)) throw new Error('無資料');
      mergeQuote(sym, t.slice(0, 10).replace(/\//g, '-'), h > 0 ? h : last, l > 0 ? l : last, last);
      state.live = { ok: true, time: t };
    } catch (e) {
      console.warn('即時報價失敗', e);
      state.live = { ok: false, time: state.live.time };
    }
  }

  // 沒有歷史資料的股票，即時下載最近 100 日
  async function fetchHistory(sym) {
    try {
      const tc = tcCode(sym);
      const res = await fetch(`https://web.ifzq.gtimg.cn/appstock/app/kline/kline?param=${tc},day,,,100`, { cache: 'no-store' });
      const rows = (await res.json())?.data?.[tc]?.day || [];
      const history = rows
        .map((r) => ({ d: r[0], h: Number(r[3]), l: Number(r[4]), c: Number(r[2]) }))
        .filter((r) => r.h > 0 && r.l > 0 && r.c > 0);
      if (history.length) {
        (state.prices.stocks ||= {})[sym] = { name: state.names[code5(sym)] || '', current: history[history.length - 1].c, history };
      }
    } catch (e) {
      console.warn('歷史資料下載失敗', sym, e);
    }
  }

  async function refreshLive() {
    const sym = state.sym;
    if (!sym || state.liveBusy) return;
    state.liveBusy = true;
    try {
      if (!stockData(sym)?.history?.length) await fetchHistory(sym);
      await fetchLiveQuote(sym);
    } finally {
      state.liveBusy = false;
    }
    if (state.sym !== sym) return refreshLive(); // 載入期間已換股票
    render();
    if ($('#dlg-chart').open) renderChart();
  }

  // ---------- 顯示 ----------
  // 與前一交易日同一數值比較：紅升、藍跌
  const dirClass = (cur, prev) => (prev == null || cur == null ? '' : cur > prev ? 'up' : cur < prev ? 'down' : '');

  // 一日的四格：最高、最低、波幅、現價（與前一交易日比較：紅升藍跌）
  function cellsHtml(hist, current, i) {
    const r = hist[i];
    const prev = hist[i - 1] || null;
    const dg = r.l < 10 ? 3 : 2;
    const price = i === hist.length - 1 && current != null ? current : r.c;
    const range = r.h - r.l;
    const pct = r.l ? (range / r.l) * 100 : null;
    const pRange = prev ? prev.h - prev.l : null;
    const chgPct = prev?.c ? ((price - prev.c) / prev.c) * 100 : null;
    return `<td class="${dirClass(r.h, prev?.h)}">${fmt(r.h, dg)}</td>`
      + `<td class="${dirClass(r.l, prev?.l)}">${fmt(r.l, dg)}</td>`
      + `<td class="${dirClass(range, pRange)}">${fmt(range, dg)}<span class="sub">${fmt(pct, 2)}%</span></td>`
      + `<td class="${dirClass(price, prev?.c)}">${fmt(price, dg)}`
      + `<span class="sub">${chgPct == null ? '&nbsp;' : signed(chgPct, 2) + '%'}</span></td>`;
  }

  function renderUpdated() {
    const { ok, time } = state.live;
    let text = '';
    if (ok && time) {
      const [, mo, d, hms] = time.match(/^\d{4}\/(\d{2})\/(\d{2}) (\S+)/) || [];
      text = `${Number(mo)}月${Number(d)}日 ${hms}${marketOpen() ? '　每分鐘更新' : '　已收市'}`;
    } else if (ok === false && state.prices.updated_at) {
      text = `即時報價暫停，顯示 ${fmtDateTime(state.prices.updated_at)} 資料`;
    }
    $('#updated').textContent = text;
  }

  function render() {
    const sym = state.sym;
    const head = $('#stock-head');
    const thead = $('#grid thead');
    const tbody = $('#grid tbody');
    head.hidden = !sym;
    if (!sym) {
      thead.innerHTML = '';
      tbody.innerHTML = '<tr><td class="blank">請在上面輸入股票號碼，再按「搜尋」。</td></tr>';
      return;
    }

    const d = stockData(sym);
    const hist = (d?.history || []).slice(-TABLE_DAYS);
    $('#stock-name').textContent = `${displayName(sym)}　${shortCode(sym)}`;
    $('#stock-price').textContent = priceOf(sym) != null ? `現價 ${fmt(priceOf(sym))}` : '';
    renderUpdated();

    thead.innerHTML = '<tr><th class="date-col">日期</th><th>最高</th><th>最低</th><th>波幅</th><th>現價</th></tr>';
    if (!hist.length) {
      tbody.innerHTML = `<tr><td class="blank" colspan="5">${state.live.ok === false ? '找不到這隻股票的資料。' : '載入中…'}</td></tr>`;
      return;
    }
    const all = d.history;
    const start = all.length - hist.length;
    // 最新一日在最上
    tbody.innerHTML = hist.map((r, k) => `<tr${k === hist.length - 1 ? ' class="today"' : ''}>`
      + `<td class="date-col">${fmtDateShort(r.d)}</td>${cellsHtml(all, d.current, start + k)}</tr>`).reverse().join('');
  }

  // ---------- 搜尋 ----------
  // 數字：5 → 0005；中文：名稱開頭相符優先，其次包含
  function findMatch(q) {
    q = String(q || '').trim();
    if (!q) return null;
    const sym = normalizeSymbol(q.split(/\s+/)[0]);
    if (sym) {
      const name = state.names[code5(sym)];
      if (name || !Object.keys(state.names).length) return { sym, name: name || stockData(sym)?.name || '' };
      return null;
    }
    const norm = (t) => t.toLowerCase().replace(/滙/g, '匯'); // 滙／匯 同字
    const lower = norm(q);
    const entries = Object.entries(state.names);
    const hit = entries.find(([, n]) => norm(n).startsWith(lower))
      || entries.find(([, n]) => norm(n).includes(lower));
    return hit ? { sym: normalizeSymbol(hit[0]), name: hit[1] } : null;
  }

  function showMatch() {
    const q = $('#q').value.trim();
    state.match = findMatch(q);
    const el = $('#match');
    if (!q) el.textContent = '';
    else if (state.match) el.textContent = `${shortCode(state.match.sym)}　${state.match.name}`;
    else el.textContent = Object.keys(state.names).length ? '找不到這隻股票' : '股票名單載入中…';
    el.classList.toggle('err', Boolean(q) && !state.match);
  }

  function loadStock(sym) {
    state.sym = sym;
    state.live = { ok: null, time: null };
    try { localStorage.setItem(LS_LAST, sym); } catch (e) { /* 無法存取 */ }
    $('#q').value = '';
    $('#match').textContent = '';
    $('#q').blur();
    $('#wrap').scrollTop = 0;
    render();
    refreshLive();
  }

  // ---------- 走勢圖（全螢幕） ----------
  function renderChart() {
    const sym = state.sym;
    if (!sym) return;
    const d = stockData(sym);
    const hist = (d?.history || []).slice(-state.chartDays);
    const price = priceOf(sym);
    $('#chart-title').textContent = `${displayName(sym)}（${shortCode(sym)}）${price != null ? '　現價 ' + fmt(price) : ''}`;
    document.querySelectorAll('#chart-range button').forEach((b) =>
      b.classList.toggle('on', Number(b.dataset.days) === state.chartDays));

    if (typeof Chart === 'undefined') { $('#chart-title').textContent += ' — 圖表元件載入失敗'; return; }

    Chart.defaults.font.size = 22;
    Chart.defaults.font.family = getComputedStyle(document.body).fontFamily;

    const closes = hist.map((r, i) => (i === hist.length - 1 && d.current != null ? d.current : r.c));
    const data = {
      labels: hist.map((r) => fmtAxisDate(r.d)),
      datasets: [
        {
          label: '最高', data: hist.map((r) => r.h), borderColor: 'rgba(179,27,38,.7)', borderWidth: 2,
          pointRadius: 0, fill: '+1', backgroundColor: 'rgba(110,119,129,.15)', tension: 0,
        },
        {
          label: '最低', data: hist.map((r) => r.l), borderColor: 'rgba(5,80,174,.7)', borderWidth: 2,
          pointRadius: 0, fill: false, tension: 0,
        },
        {
          label: '收市／現價', data: closes, borderColor: '#111', borderWidth: 4,
          pointRadius: hist.length > 30 ? 0 : 5, pointBackgroundColor: '#111', fill: false, tension: 0,
        },
      ],
    };

    const options = {
      responsive: true,
      maintainAspectRatio: false,
      animation: false,
      interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: { position: 'top', align: 'end', labels: { boxWidth: 26, padding: 20 } },
        tooltip: {
          titleFont: { size: 24 },
          bodyFont: { size: 22 },
          padding: 14,
          callbacks: {
            title: (items) => fmtDateLong(hist[items[0].dataIndex].d),
            label: (c) => ` ${c.dataset.label}：${fmt(c.parsed.y)}`,
            afterBody: (items) => {
              const r = hist[items[0].dataIndex];
              return `波幅：${fmt(r.h - r.l)}`;
            },
          },
        },
      },
      scales: {
        x: { grid: { display: false }, ticks: { maxRotation: 0, autoSkipPadding: 16 } },
        y: { ticks: { callback: (v) => fmt(v) }, grid: { color: '#e3e7ea' } },
      },
    };

    if (state.chart) state.chart.destroy();
    state.chart = new Chart($('#chart'), { type: 'line', data, options });
  }

  // ---------- 事件 ----------
  function bindEvents() {
    $('#q').addEventListener('input', showMatch);
    $('#form-search').addEventListener('submit', (ev) => {
      ev.preventDefault();
      showMatch();
      if (state.match) loadStock(state.match.sym);
      else if ($('#q').value.trim()) notice(`找不到「${$('#q').value.trim()}」，請檢查號碼或名稱。`);
    });
    // 輸入時清除舊提示
    $('#q').addEventListener('input', () => notice(''));

    const dlgChart = $('#dlg-chart');
    $('#stock-name').addEventListener('click', () => {
      if (!state.sym) return;
      if (!dlgChart.open) dlgChart.showModal();
      renderChart();
    });
    $('#chart-range').addEventListener('click', (ev) => {
      const b = ev.target.closest('button[data-days]');
      if (!b) return;
      state.chartDays = Number(b.dataset.days);
      renderChart();
    });
    $('#chart-close').addEventListener('click', () => dlgChart.close());

    // 交易時段內每分鐘更新；iPad 由休眠／其他分頁返回時立即更新
    setInterval(() => {
      if (document.visibilityState === 'visible' && marketOpen()) refreshLive();
    }, LIVE_MS);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') refreshLive();
    });
  }

  async function load() {
    const [prices, names] = await Promise.all([
      fetchStatic('data/prices.json').catch(() => ({ stocks: {} })),
      fetchStatic('data/names.json').catch(() => ({})),
    ]);
    state.prices = prices;
    state.names = names;
    let last = null;
    try { last = localStorage.getItem(LS_LAST); } catch (e) { /* 無法存取 */ }
    if (last && normalizeSymbol(last)) state.sym = last;
    render();
    showMatch();
    refreshLive();
  }

  bindEvents();
  load();
})();
