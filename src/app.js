// 工坊沙盘前端主接线：状态来自 src/engine.js（纯逻辑），
// 场景由 src/scene.js 渲染，曲线由 src/chart.js 绘制；本文件只做 DOM 绑定与面板渲染。
import {
  SCENARIOS, createGame, advance, setSpeed, setPlaying, setMode, setShare,
  setDamper, setFire, toggleDoor, addFuelPortions, reserveFuel, contestClaim,
  loadTwoLayers, addWetBlanks, addColdPairBoundary, startFiring, pauseKiln,
  shutdownKiln, inspectQC, reheatSameBatch, snapshotComparison,
  reconcile, buildExport, fmtTime, kilnItemCount, batchLotLeft
} from './engine.js';
import { mountWorkshop } from './scene.js';
import { createCurveChart } from './chart.js';
import { mountAllocation } from './allocation-view.js';

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

const STATE_LABEL = {
  empty: '未装坯',
  loaded: '已装两层坯',
  firing: '烧制中',
  paused: '已暂停',
  shutdown: '已关停',
  qc_pass: '质检合格 ✓',
  qc_under: '质检欠烧'
};

let game = createGame('standard');
let selected = 'A';
const compareRows = []; // 跨局面保留的逐批对比记录

// ---------- Toast ----------
function toast(msg, kind = 'info') {
  if (!msg) return;
  const box = $('#toastContainer');
  const node = document.createElement('div');
  node.className = `toast kind-${kind === 'ok' ? 'ok' : kind === 'bad' ? 'bad' : ''}`;
  node.textContent = msg;
  box.appendChild(node);
  setTimeout(() => {
    node.classList.add('leave');
    setTimeout(() => node.remove(), 280);
  }, 3800);
}

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
}[c]));
const kj = (v) => `${Math.round(v).toLocaleString('zh-CN')} kJ`;
const mj = (v) => `${(v / 1000).toFixed(1)} MJ`;

// ---------- 窑卡骨架（一次性注入，后续按 id 更新） ----------
function kilnCardHTML(kid, title) {
  return `
  <article class="kiln-card" id="card-${kid}" data-kid="${kid}">
    <div class="kc-head">
      <div class="kc-title">
        <span class="kc-dot"></span>
        <h3>${title}</h3>
        <span class="pressure-tag" id="pressure-${kid}">0Pa</span>
      </div>
      <span class="state-badge s-loaded" id="state-${kid}">已装两层坯</span>
    </div>
    <div class="kc-batch" id="batch-${kid}">批次：未预留热量</div>
    <div class="kc-load" id="load-${kid}"></div>

    <div class="kc-row">
      <label>滑动风门（燃烧 / 排烟 / 蒸发通风）<b id="damperVal-${kid}">55%</b></label>
      <input type="range" min="0" max="100" value="55" data-kid="${kid}" data-ctrl="damper" id="damper-${kid}" aria-label="${kid} 窑风门开度" />
    </div>
    <div class="kc-row">
      <label>火力请求 <b id="fireVal-${kid}">80%</b></label>
      <input type="range" min="0" max="100" value="80" data-kid="${kid}" data-ctrl="fire" id="fire-${kid}" aria-label="${kid} 窑火力" />
    </div>

    <div class="kc-btns">
      <button type="button" class="btn btn-warm" data-act="reserve" data-kid="${kid}">控制器预留本批热量</button>
      <button type="button" class="btn fire-btn" data-act="ignite" data-kid="${kid}">🔥 点火</button>
      <button type="button" class="btn" data-act="door" data-kid="${kid}" id="doorBtn-${kid}">炉门：关闭</button>
      <button type="button" class="btn" data-act="load2" data-kid="${kid}">补齐两层装坯</button>
      <button type="button" class="btn" data-act="wet" data-kid="${kid}">添加湿坯×2</button>
      <button type="button" class="btn" data-act="cold" data-kid="${kid}">注入冷坯×2</button>
      <button type="button" class="btn qc-btn span2" data-act="qc" data-kid="${kid}">✔ 质检判定（放行 / 欠烧）</button>
      <button type="button" class="btn danger-btn" data-act="shutdown" data-kid="${kid}">关停窑炉</button>
      <button type="button" class="btn" data-act="pause" data-kid="${kid}">暂停 / 继续</button>
    </div>

    <div class="qc-box" id="qc-${kid}">尚未质检：放行条件为峰值 ≥1160°C、温积 I ≥1500 °C·min、余水 ≤0.25kg。</div>
    <button type="button" class="reheat-btn" id="reheat-${kid}" data-act="reheat" data-kid="${kid}" hidden>↻ 复热接回原批次（批次号不变）</button>

    <div class="kc-metrics">
      <div class="kc-metric"><b id="mT-${kid}">25°C</b><span>炉温 T</span></div>
      <div class="kc-metric"><b id="mI-${kid}">0</b><span>温积 I</span></div>
      <div class="kc-metric"><b id="mPeak-${kid}">25°C</b><span>峰值</span></div>
      <div class="kc-metric"><b id="mDwell-${kid}">0′</b><span>≥1050 时长</span></div>
      <div class="kc-metric"><b id="mWater-${kid}">0kg</b><span>余水</span></div>
      <div class="kc-metric"><b id="mC-${kid}">0</b><span>热容 kJ/K</span></div>
    </div>
    <button type="button" class="retry-link" data-act="reset-scenario">↻ 重试两层装坯（重置本局面）</button>
  </article>`;
}

$('#kilnCards').innerHTML = kilnCardHTML('A', '一号两层窑 A') + kilnCardHTML('B', '二号窑 B');

const cardRefs = {};
for (const kid of ['A', 'B']) {
  cardRefs[kid] = {
    card: $(`#card-${kid}`),
    state: $(`#state-${kid}`),
    pressure: $(`#pressure-${kid}`),
    batch: $(`#batch-${kid}`),
    load: $(`#load-${kid}`),
    damper: $(`#damper-${kid}`),
    damperVal: $(`#damperVal-${kid}`),
    fire: $(`#fire-${kid}`),
    fireVal: $(`#fireVal-${kid}`),
    doorBtn: $(`#doorBtn-${kid}`),
    qc: $(`#qc-${kid}`),
    reheat: $(`#reheat-${kid}`),
    mT: $(`#mT-${kid}`),
    mI: $(`#mI-${kid}`),
    mPeak: $(`#mPeak-${kid}`),
    mDwell: $(`#mDwell-${kid}`),
    mWater: $(`#mWater-${kid}`),
    mC: $(`#mC-${kid}`)
  };
}

// ---------- 场景与曲线挂载 ----------
const sceneApi = mountWorkshop($('#scene'), {
  onDamper: (kid, v) => setDamper(game, kid, v),
  onDoor: (kid) => runAction('door', kid),
  onSelect: (kid) => { selected = kid; syncSelectedCards(); },
  onBunker: () => runAction('reserve', selected),
  onQC: () => runAction('qc', selected)
});
const chart = createCurveChart($('#curveChart'));

$('#showT').addEventListener('change', (e) => chart.setFlag('T', e.target.checked));
$('#showI').addEventListener('change', (e) => chart.setFlag('I', e.target.checked));

// ---------- 局面标签 ----------
const tabsEl = $('#scenarioTabs');
for (const sc of Object.values(SCENARIOS)) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'scenario-tab';
  b.dataset.id = sc.id;
  b.textContent = sc.short;
  b.title = sc.name;
  b.addEventListener('click', () => loadScenario(sc.id));
  tabsEl.appendChild(b);
}

function loadScenario(id) {
  game = createGame(id);
  game.comparisons = compareRows; // 对比记录跨局面保留（行内带局面名）
  selected = 'A';
  for (const b of $$('.scenario-tab')) b.classList.toggle('active', b.dataset.id === id);
  for (const b of $$('#speedGroup button')) b.classList.toggle('active', Number(b.dataset.speed) === game.speed);
  $('#guideBanner').innerHTML = `<ol>${game.guide.map((line) => `<li>${esc(line)}</li>`).join('')}</ol>`;
  syncModeButtons();
  const share = $('#shareRange');
  share.value = Math.round(game.shareA * 100);
  $('#shareValue').textContent = `${share.value}%`;
  syncSelectedCards();
  renderPanels();
  toast(`已进入局面：${game.scenarioName}`, 'ok');
}

function syncSelectedCards() {
  for (const kid of ['A', 'B']) cardRefs[kid].card.classList.toggle('selected', selected === kid);
}

function syncModeButtons() {
  $('#modeSplit').classList.toggle('active', game.mode === 'split');
  $('#modeStorage').classList.toggle('active', game.mode === 'storage');
}

// ---------- 动作分发 ----------
function runAction(act, kid) {
  let res;
  switch (act) {
    case 'reserve': res = reserveFuel(game, kid); break;
    case 'ignite': res = startFiring(game, kid); break;
    case 'door': res = toggleDoor(game, kid); break;
    case 'load2': res = loadTwoLayers(game, kid); break;
    case 'wet': res = addWetBlanks(game, kid, 2); break;
    case 'cold': res = addColdPairBoundary(game, kid); break;
    case 'qc': res = inspectQC(game, kid); break;
    case 'reheat': res = reheatSameBatch(game, kid); break;
    case 'shutdown': res = shutdownKiln(game, kid); break;
    case 'pause': {
      const k = game.kilns[kid];
      res = k.state === 'firing' ? pauseKiln(game, kid) : startFiring(game, kid);
      break;
    }
    case 'reset-scenario':
      loadScenario(game.scenario);
      return;
    default:
      return;
  }
  if (res && res.msg) toast(res.msg, res.ok === false ? 'bad' : res.verdict === 'under' ? 'bad' : 'ok');
  if (act === 'qc' && res?.verdict === 'pass') toast(`批次 ${res.qc.batchId} 质检放行，${res.qc.itemCount} 件成品进入交货`, 'ok');
  renderPanels();
}

$('#kilnCards').addEventListener('click', (e) => {
  const card = e.target.closest('.kiln-card');
  if (card) { selected = card.dataset.kid; syncSelectedCards(); }
  const btn = e.target.closest('button[data-act]');
  if (btn) { e.stopPropagation(); runAction(btn.dataset.act, btn.dataset.kid); }
});

$('#kilnCards').addEventListener('input', (e) => {
  const range = e.target.closest('input[type="range"][data-ctrl]');
  if (!range) return;
  const kid = range.dataset.kid;
  const frac = Number(range.value) / 100;
  if (range.dataset.ctrl === 'damper') {
    setDamper(game, kid, frac);
    cardRefs[kid].damperVal.textContent = `${Math.round(game.kilns[kid].damper * 100)}%`;
  } else {
    setFire(game, kid, frac);
    cardRefs[kid].fireVal.textContent = `${Math.round(game.kilns[kid].fire * 100)}%`;
  }
});

// ---------- 顶栏 / 左栏控件 ----------
$('#speedGroup').addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-speed]');
  if (!btn) return;
  setSpeed(game, Number(btn.dataset.speed));
  for (const b of $$('#speedGroup button')) b.classList.toggle('active', b === btn);
});

$('#playBtn').addEventListener('click', () => {
  setPlaying(game, !game.playing);
});

$('#resetBtn').addEventListener('click', () => loadScenario(game.scenario));

$('#contestBtn').addEventListener('click', () => {
  const r = contestClaim(game);
  toast(r.msg, r.winner ? 'ok' : 'bad');
  renderPanels();
});

$('#supplyBtn').addEventListener('click', () => {
  const r = addFuelPortions(game, 2);
  toast(r.msg, 'ok');
  renderPanels();
});

$('#modeSplit').addEventListener('click', () => {
  const r = setMode(game, 'split');
  if (r.msg) toast(r.msg);
  syncModeButtons();
  renderPanels();
});
$('#modeStorage').addEventListener('click', () => {
  const r = setMode(game, 'storage');
  if (r.msg) toast(r.msg);
  syncModeButtons();
  renderPanels();
});

$('#shareRange').addEventListener('input', (e) => {
  const v = Number(e.target.value);
  setShare(game, v / 100);
  $('#shareValue').textContent = `${v}%`;
});

$('#snapshotBtn').addEventListener('click', () => {
  const label = `对比 ${compareRows.length + 1} · ${game.mode === 'split' ? '即刻分流' : '蓄热错峰'} · ${game.scenarioName}`;
  const r = snapshotComparison(game, label);
  toast(`已记录对比：${label}`, 'ok');
  renderPanels();
});

$('#clearCompareBtn').addEventListener('click', () => {
  compareRows.length = 0;
  game.comparisons.length = 0;
  renderPanels();
  toast('对比记录已清空');
});

$('#exportBtn').addEventListener('click', () => {
  const data = buildExport(game);
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  const ts = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  a.href = url;
  a.download = `kiln-curve-${game.scenario}-${ts}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
  toast(`已导出本局轨迹：${data.samples.length} 个采样点、${data.events.length} 条事件；可用 python3 reference/verify_curve.py <文件> 独立复核`, 'ok');
});

// ---------- 操作标注图弹窗 ----------
const mapModal = $('#mapModal');
$('#mapBtn').addEventListener('click', () => { mapModal.hidden = false; });
$('#mapClose').addEventListener('click', () => { mapModal.hidden = true; });
mapModal.addEventListener('click', (e) => { if (e.target === mapModal) mapModal.hidden = true; });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') mapModal.hidden = true; });

// ---------- 面板渲染（4Hz） ----------
function recRow(k, v, cls = '') {
  return `<div class="rec-row"><span class="k">${esc(k)}</span><span class="v ${cls}">${v}</span></div>`;
}

function renderReconcile(rc) {
  const inv = rc.inventory;
  const resCls = (v) => (Math.abs(v) < 0.01 ? 'rec-ok' : 'rec-bad');
  let html = `<div class="rec-sub">母源燃料账（化学能，η=${rc.mother.eta}）</div>`;
  html += recRow('燃料燃烧化学能', kj(rc.mother.burnChem));
  html += recRow('转换损失（10%）', kj(rc.mother.srcLoss));
  html += recRow('母源有效热输出', kj(rc.mother.qSrcOut));
  html += recRow('燃料账残差', `${rc.mother.fuelResidual.toFixed(2)} kJ`, resCls(rc.mother.fuelResidual));

  html += `<div class="rec-sub">植物级热分配（母源 ↔ 各炉小计）</div>`;
  html += recRow('各炉路由热小计 ΣqRoute', kj(rc.plant.sumQRoute));
  html += recRow('蓄热罐内能增量', kj(rc.plant.storeDU));
  html += recRow('蓄热罐散热损失', kj(rc.plant.storeLoss));
  html += recRow('闭合残差', `${rc.plant.residual.toFixed(3)} kJ`, resCls(rc.plant.residual));

  html += `<div class="rec-sub">蓄热罐</div>`;
  html += recRow('罐温 / 热容', `${rc.store.T.toFixed(0)}°C / ${rc.store.C} kJ·K⁻¹`);
  html += recRow('充电 qChg / 放出 qOut', `${kj(rc.store.qChg)} / ${kj(rc.store.qOut)}`);
  html += recRow('罐损失 qLoss', kj(rc.store.qLoss));

  for (const kid of ['A', 'B']) {
    const k = rc.kilns[kid];
    html += `<div class="rec-kiln"><h4><span>窑 ${kid} · ${esc(k.name)}</span><span class="state-badge s-${k.state}" style="padding:1px 8px">${STATE_LABEL[k.state] ?? k.state}</span></h4>`;
    html += recRow('批次 / 温度 / 热容', `${k.batchId ?? '—'} · ${k.T.toFixed(0)}°C · ${k.C.toFixed(0)} kJ/K`);
    html += recRow('路由热 qRoute（小计）', kj(k.qRoute));
    html += recRow('有效入炉 qIn（已扣燃烧折算）', kj(k.qIn));
    html += recRow('壁面 / 烟道 / 炉门 / 漏风', `${kj(k.qWall)} / ${kj(k.qFlue)} / ${kj(k.qDoor)} / ${kj(k.qInf)}`);
    html += recRow('湿坯蒸发耗热 qEvap', kj(k.qEvap));
    html += recRow('损失合计', kj(k.losses));
    html += recRow('内能增量 ΔU + 加入焓', `${kj(k.dU)} + ${kj(k.addedEnergy)}`);
    html += recRow('单炉平衡残差', `${k.balanceResidual.toFixed(3)} kJ`, resCls(k.balanceResidual));
    html += recRow('批次已烧 / 剩余燃料', `${mj(k.burnChem)} / ${mj(k.lotRemaining)}`);
    html += `</div>`;
  }

  html += `<div class="rec-sub">库存身份账（份数）</div>`;
  html += recRow('初始 + 补给', `${inv.bunkerInitial} + ${inv.supplyCount} = ${inv.bunkerInitial + inv.supplyCount}`);
  html += recRow('仓存 / 已领批次份额', `${inv.bunkerLeft} / ${inv.lotsCount}`);
  html += recRow('身份残差', String(inv.residual), inv.residual === 0 ? 'rec-ok' : 'rec-bad');
  $('#reconcileBody').innerHTML = html;
}

function renderLedger() {
  const items = game.ledger.slice(0, 24);
  $('#ledgerList').innerHTML = items.length
    ? items.map((l) => `
      <li class="ledger-item kind-${l.kind}">
        <span class="lt">${fmtTime(l.t)}</span>${esc(l.text)}<span class="ld">${esc(l.delta ?? '')}</span>
      </li>`).join('')
    : '<li class="empty-note">暂无领料记录：在窑卡点「控制器预留本批热量」，或点左栏争抢/入库。</li>';
}

function renderKilnCards() {
  for (const kid of ['A', 'B']) {
    const k = game.kilns[kid];
    const r = cardRefs[kid];
    r.card.classList.toggle('selected', selected === kid);
    r.state.textContent = STATE_LABEL[k.state] ?? k.state;
    r.state.className = `state-badge s-${k.state}`;
    r.pressure.textContent = `${k.pressure > 0 ? '+' : ''}${k.pressure}Pa`;
    const n = kilnItemCount(k);
    r.load.textContent = `两层共 ${n} 件（上层 ${k.layers[0].items.length} / 下层 ${k.layers[1].items.length}）· 总热容 ${k.C.toFixed(0)} kJ/K`;
    if (k.batch) {
      r.batch.textContent = `批次 ${k.batch.id} · 领料 ${k.batch.lots.length} 份 · 复热 ${k.batch.reheatCount} 次 · 燃料余 ${mj(batchLotLeft(k.batch))}`;
    } else {
      r.batch.textContent = '批次：未向燃料仓预留热量（预留即扣库存、生成批次号）';
    }
    if (k.qc) {
      const q = k.qc;
      r.qc.className = `qc-box ${q.verdict === 'pass' ? 'qc-pass' : 'qc-under'}`;
      r.qc.innerHTML = q.verdict === 'pass'
        ? `✓ 质检合格 @${fmtTime(q.at)}：峰值 ${q.peakT.toFixed(0)}°C（线 1160）、I=${q.I.toFixed(0)}（目标 1500）、余水 ${q.water.toFixed(2)}kg。${q.itemCount} 件成品可交货。`
        : `✗ 质检欠烧 @${fmtTime(q.at)}：<ul class="qc-reasons">${q.reasons.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>`;
    } else {
      r.qc.className = 'qc-box';
      r.qc.textContent = '尚未质检：放行条件 峰值 ≥1160°C 且 I ≥1500 °C·min 且余水 ≤0.25kg。';
    }
    r.reheat.hidden = !(k.qc?.verdict === 'under');
    r.reheat.textContent = k.batch
      ? `↻ 复热接回原批次 ${k.batch.id}（已复热 ${k.batch.reheatCount} 次，批次号不变）`
      : '↻ 复热接回原批次';
  }
}

function renderBatchList() {
  let html = '';
  for (const kid of ['A', 'B']) {
    const k = game.kilns[kid];
    const b = k.batch;
    if (!b) {
      html += `<div class="batch-row"><div class="br-top"><span>窑 ${kid} · ${esc(k.name)}</span><span class="br-tag wait">待预留</span></div>
        <div class="br-desc">两层 ${kilnItemCount(k)} 件坯体已就位；控制器预留燃料后生成批次号。</div></div>`;
      continue;
    }
    const delivery = game.deliveries.find((d) => d.batchId === b.id);
    const tag = delivery
      ? '<span class="br-tag pass">已交货</span>'
      : k.qc?.verdict === 'under'
        ? '<span class="br-tag under">欠烧 · 保留复热入口</span>'
        : k.state === 'firing'
          ? '<span class="br-tag running">烧成中</span>'
          : '<span class="br-tag wait">已预留 · 待点火</span>';
    const qcDesc = k.qc ? `最近质检：峰值 ${k.qc.peakT.toFixed(0)}°C / I=${k.qc.I.toFixed(0)} / ${k.qc.verdict === 'pass' ? '合格' : '欠烧'}` : '尚未质检';
    html += `<div class="batch-row">
      <div class="br-top"><span>窑 ${kid} · <span class="br-id">${b.id}</span></span>${tag}</div>
      <div class="br-desc">领料 ${b.lots.length} 份（燃料已扣）· 复热 ${b.reheatCount} 次 · 坯 ${kilnItemCount(k)} 件 · 燃料余 ${mj(batchLotLeft(b))}<br>${qcDesc}</div>
    </div>`;
  }
  for (const d of game.deliveries) {
    html += `<div class="delivery-banner">✓ 首批真正可交货：批次 <span class="br-id">${esc(d.batchId)}</span>（窑 ${d.kiln}）${d.count} 件成品 @${fmtTime(d.t)} · 峰值 ${d.peakT.toFixed(0)}°C · I=${d.I.toFixed(0)}</div>`;
  }
  $('#batchList').innerHTML = html || '<div class="empty-note">还没有批次。</div>';
}

function renderMixChecks() {
  const mixes = ['A', 'B'].flatMap((kid) => game.kilns[kid].mixEvents.map((m) => ({ ...m, kid })));
  if (!mixes.length) {
    $('#mixCheckBody').innerHTML = '<div class="empty-note">暂无混合记录。冷坯局面点火到 15:00（t=900s）会自动加入两件 C×2 冷坯；也可在窑卡点「注入冷坯×2」随时复现。</div>';
    return;
  }
  const latest = mixes.slice(-6).reverse();
  $('#mixCheckBody').innerHTML = latest.map((m) => `
    <div class="mix-card">
      <div class="mix-title">
        <span>窑 ${m.kid} · 冷坯混合 @${fmtTime(m.t ?? 0)}${m.scheduled ? ' · 定时装入' : ''}${m.doubled ? ' · C 翻倍' : ''}</span>
        <span class="mix-ok">热差残差 ${Math.abs(m.heatResidual) < 1e-6 ? '≈0 ✓' : m.heatResidual.toExponential(1)}</span>
      </div>
      <div class="mix-grid">
        <span class="mk">混合前炉温 Tb</span><span class="mv">${m.beforeT.toFixed(1)} °C</span>
        <span class="mk">加入物温度 Tadd</span><span class="mv">${m.Tadd} °C</span>
        <span class="mk">原窑热容 Cb</span><span class="mv">${m.Cb.toFixed(1)} kJ/K</span>
        <span class="mk">加入热容 Cadd（2×3.2）</span><span class="mv">${m.Cadd.toFixed(2)} kJ/K</span>
        <span class="mk">公式预测 Tmix</span><span class="mv">${m.Tpred.toFixed(2)} °C</span>
        <span class="mk">实测温降 / 预测温降</span><span class="mv" style="color:#7dd3fc">${m.dTmeas.toFixed(2)} / ${m.dTpred.toFixed(2)} °C</span>
        <span class="mk">热坯放热 Q热 = Cb·ΔT</span><span class="mv">${m.qHot.toFixed(0)} kJ</span>
        <span class="mk">冷坯吸热 Q冷 = Cadd·(Tmix−Tadd)</span><span class="mv">${m.qCold.toFixed(0)} kJ</span>
      </div>
    </div>`).join('');
}

function verdictCell(v) {
  if (v === 'pass') return '<td class="verdict-pass">合格</td>';
  if (v === 'under') return '<td class="verdict-under">欠烧</td>';
  return '<td class="verdict-none">—</td>';
}

function renderComparisons() {
  if (!compareRows.length) {
    $('#comparisonBody').innerHTML = '<div class="empty-note">还没有对比记录。在「共热源」局面分别跑即刻分流（含偏流）与蓄热错峰，每轮点「📸 记录当前对比」，逐批比较成熟度与能源收支。</div>';
    return;
  }
  const head = `<thead><tr>
    <th>记录</th><th>模式</th><th>时间</th>
    <th>A 峰值</th><th>A I</th><th>A 判定</th><th>A 交货</th><th>A 热 kJ</th>
    <th>B 峰值</th><th>B I</th><th>B 判定</th><th>B 交货</th><th>B 热 kJ</th>
  </tr></thead>`;
  const body = `<tbody>${compareRows.map((r) => `<tr>
    <td title="${esc(r.scenario)}">${esc(r.label)}</td>
    <td class="cmode">${r.mode === 'split' ? '即刻分流' : '蓄热错峰'}</td>
    <td>${fmtTime(r.t)}</td>
    <td>${r.A.peakT}</td><td>${r.A.I}</td>${verdictCell(r.A.verdict)}<td>${r.A.delivery || '—'}</td><td>${r.A.qRoute.toLocaleString('zh-CN')}</td>
    <td>${r.B.peakT}</td><td>${r.B.I}</td>${verdictCell(r.B.verdict)}<td>${r.B.delivery || '—'}</td><td>${r.B.qRoute.toLocaleString('zh-CN')}</td>
  </tr>`).join('')}</tbody>`;
  $('#comparisonBody').innerHTML = `<table class="compare-table">${head}${body}</table>`;
}

function renderEvents() {
  const events = game.events.slice(-42).reverse();
  $('#eventList').innerHTML = events.map((e) => `
    <li class="event-item ev-${e.type}"><span class="et">${fmtTime(e.t)}</span>${esc(e.text)}</li>`).join('');
}

function renderPanels() {
  const rc = reconcile(game);
  $('#fuelMeta').textContent = `每份 240 MJ · 入库 ${game.bunkerInitial + game.supplyCount} 份 · 已领 ${rc.inventory.lotsCount} 份`;
  $('#storeStat').textContent = game.mode === 'storage'
    ? `蓄热罐：${rc.store.T.toFixed(0)}°C · 存热增量 ${mj(rc.store.dU)} · 充 ${mj(rc.store.qChg)} / 放 ${mj(rc.store.qOut)} / 损 ${mj(rc.store.qLoss)}`
    : `蓄热罐：旁路（分流模式）· 罐温 ${rc.store.T.toFixed(0)}°C（切到「蓄热错峰」可见充放）`;
  renderReconcile(rc);
  renderLedger();
  renderKilnCards();
  renderBatchList();
  renderMixChecks();
  renderComparisons();
  renderEvents();
}

// ---------- 每帧轻量同步 ----------
function tickFrame() {
  $('#clockLabel').textContent = `t = ${fmtTime(game.time)}`;
  $('#playBtn').textContent = game.playing ? '⏸ 暂停时钟' : '▶ 运行时钟';
  $('#fuelCount').textContent = String(game.bunker.portions.length);
  for (const kid of ['A', 'B']) {
    const k = game.kilns[kid];
    const r = cardRefs[kid];
    r.mT.textContent = `${k.T.toFixed(0)}°C`;
    r.mI.textContent = k.metrics.I_min.toFixed(0);
    r.mPeak.textContent = `${k.metrics.peakT.toFixed(0)}°C`;
    r.mDwell.textContent = `${k.metrics.dwell.fire.toFixed(0)}′`;
    r.mWater.textContent = `${k.metrics.waterLeft.toFixed(2)}kg`;
    r.mC.textContent = `${k.C.toFixed(0)}`;
    r.damper.value = String(Math.round(k.damper * 100));
    r.damperVal.textContent = `${Math.round(k.damper * 100)}%`;
    r.fire.value = String(Math.round(k.fire * 100));
    r.fireVal.textContent = `${Math.round(k.fire * 100)}%`;
    r.doorBtn.textContent = k.doorOpen ? '炉门：已开 · 损失中' : '炉门：关闭';
  }
}

// ---------- 主循环 ----------
let lastTs = performance.now();
let panelAcc = 0;
function frame(now) {
  const dt = Math.min(0.1, Math.max(0, (now - lastTs) / 1000));
  lastTs = now;
  advance(game, dt);
  chart.draw(game);
  sceneApi.update(game);
  tickFrame();
  panelAcc += dt;
  if (panelAcc >= 0.25) {
    panelAcc = 0;
    renderPanels();
  }
  requestAnimationFrame(frame);
}

// ---------- 窑炉热量分配视图（与陶窑同页，顶栏入口切换） ----------
const allocApi = mountAllocation($('#allocRoot'));
const kilnLayout = $('.layout');
const bottomWrap = $('.bottom-wrap');
let allocVisible = false;
function setAllocVisible(visible) {
  allocVisible = visible;
  $('#allocWrap').hidden = !visible;
  kilnLayout.hidden = visible;
  bottomWrap.hidden = visible;
  $('#allocEntryBtn').classList.toggle('active', visible);
  if (visible) allocApi.redraw();
}
$('#allocEntryBtn').addEventListener('click', () => setAllocVisible(true));
$('#allocBackBtn').addEventListener('click', () => setAllocVisible(false));

loadScenario('standard');
requestAnimationFrame(frame);
