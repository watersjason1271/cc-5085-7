// 窑炉热量分配 · 图形视图（沿用工坊沙盘的深色主题与 Canvas 曲线）
// 与两层装坯陶窑同页：顶栏入口切换，曲线与炉温积分曲线采用同一套坐标口径，
// 可同时核对“密集采样基准”与“睡眠唤醒调度”两条 T(t)/I(t)。
import {
  makePracticeInputs, runDenseFleet, runScheduledFleet, compareRuns, coldAccount,
  A_T_PEAK, A_I_TARGET, A_T_INT_BASE, A_ZONES
} from './allocation.js';

const COLOR_DENSE = '#fb923c';   // 密集基准 T
const COLOR_SCHED = '#38bdf8';   // 调度 T
const COLOR_I_DENSE = '#facc15';
const COLOR_I_SCHED = '#a78bfa';

function fmt(sec) {
  const s = Math.max(0, Math.round(sec));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

export function mountAllocation(root) {
  root.innerHTML = `
    <div class="alloc-toolbar">
      <button type="button" class="btn btn-primary" id="allocRunBtn">▶ 运行十炉练习（只点一座）</button>
      <span class="alloc-hint">同一输入分别跑密集采样基准与睡眠唤醒调度，曲线叠加核对</span>
      <span class="alloc-status" id="allocStatus">尚未运行</span>
    </div>
    <div class="alloc-grid">
      <section class="card alloc-fleet-card">
        <h2>炉组状态 · 唤醒时刻 / 达温时刻</h2>
        <div id="allocFleet" class="alloc-fleet"><div class="empty-note">点上方按钮开始练习。</div></div>
      </section>
      <section class="card alloc-chart-card">
        <div class="chart-head">
          <h2>炉温积分曲线 <span class="chart-sub">橙=密集基准 T · 蓝=睡眠唤醒 T（金/紫为对应 I）</span></h2>
          <label class="chart-toggle"><input type="checkbox" id="allocShowT" checked /> 炉温 T</label>
          <label class="chart-toggle"><input type="checkbox" id="allocShowI" checked /> 温积 I</label>
        </div>
        <canvas id="allocChart" height="300"></canvas>
        <div class="chart-foot">
          <span class="rule-chip">红线 ${A_T_PEAK}°C 达温线 · 金线 I=${A_I_TARGET} · 绿点唤醒 · 红三角达温 · 蓝虚线冷坯</span>
        </div>
      </section>
    </div>
    <div class="alloc-grid alloc-grid-2">
      <section class="card">
        <h2>误差与耗时（密集基准 vs 睡眠唤醒）</h2>
        <div id="allocMetrics" class="alloc-metrics"><div class="empty-note">运行后显示逐炉误差与基准耗时。</div></div>
      </section>
      <section class="card">
        <h2>逐批账目（开工记录解释结果何时改变）</h2>
        <ul class="ledger-list" id="allocLedger"><li class="empty-note">暂无账目。</li></ul>
      </section>
    </div>`;

  const flags = { T: true, I: true };
  root.querySelector('#allocShowT').addEventListener('change', (e) => { flags.T = e.target.checked; draw(); });
  root.querySelector('#allocShowI').addEventListener('change', (e) => { flags.I = e.target.checked; draw(); });

  let state = null;

  root.querySelector('#allocRunBtn').addEventListener('click', () => {
    const inputs = makePracticeInputs(7200);
    const t0 = performance.now();
    const dense = runDenseFleet(inputs);
    const t1 = performance.now();
    const sched = runScheduledFleet(inputs);
    const t2 = performance.now();
    const cmp = compareRuns(dense, sched);
    state = { dense, sched, cmp, denseMs: t1 - t0, schedMs: t2 - t1 };
    root.querySelector('#allocStatus').textContent =
      `密集 ${state.denseMs.toFixed(1)}ms · 调度 ${state.schedMs.toFixed(1)}ms · ${cmp.accepted ? '误差验收通过' : '存在超差输入'}`;
    root.querySelector('#allocStatus').className = `alloc-status ${cmp.accepted ? 'ok' : 'bad'}`;
    renderFleet(state);
    renderMetrics(state);
    renderLedger(state);
    draw();
  });

  function renderFleet(s) {
    const html = s.sched.kilns.map((k) => {
      const wakes = k.ignitionWakes.map((w) => `<span class="wake-chip wake-${w.channel}">${w.channel}@${fmt(w.t)}</span>`).join('');
      const stateCls = k.state === 'done' ? 'ok' : k.state === 'rejected' ? 'bad' : 'dim';
      return `<div class="fleet-row" data-kid="${k.id}">
        <b class="fleet-id">${k.id}</b>
        <span class="fleet-state ${stateCls}">${stateLabel(k.state)}</span>
        <span class="fleet-time">点火 ${k.ignitionAt != null ? fmt(k.ignitionAt) : '—'}</span>
        <span class="fleet-time">达温 ${k.overAt != null ? fmt(k.overAt) : '—'}</span>
        <span class="fleet-time">交货 ${k.doneAt != null ? fmt(k.doneAt) : '—'}</span>
        <span class="fleet-wakes">${wakes || '<i class="dim-text">无唤醒</i>'}</span>
      </div>`;
    }).join('');
    root.querySelector('#allocFleet').innerHTML = html;
  }

  function renderMetrics(s) {
    const { cmp } = s;
    const f1 = cmp.perKiln.find((r) => r.kiln === 'F1');
    const cold = coldAccount(s.sched)[0];
    const denseUpdates = s.dense.kilns.length * 7200;
    const schedCalcs = s.sched.kilns.reduce((n, k) => n + k.adaptSteps + k.samples.length, 0);
    const rows = [
      ['密集基准耗时', `${s.denseMs.toFixed(2)} ms（${denseUpdates.toLocaleString('zh-CN')} 次逐拍更新）`],
      ['睡眠唤醒耗时', `${s.schedMs.toFixed(2)} ms（${s.sched.wakeLog.length} 次唤醒 / ${s.sched.ledger.filter((l) => l.kind === 'INVALIDATE').length} 次撤销 / ${schedCalcs.toLocaleString('zh-CN')} 次炉级计算）`],
      ['F1 温度最大误差', `${f1.maxAbsT.toFixed(3)} °C（界 ${cmp.tolerance.tolT}°C）`, f1.maxAbsT <= cmp.tolerance.tolT],
      ['F1 温度平均误差', `${f1.meanAbsT.toFixed(3)} °C（界 ${cmp.tolerance.tolMean}°C）`, f1.meanAbsT <= cmp.tolerance.tolMean],
      ['F1 温积相对误差', `${(f1.I_relErr * 100).toFixed(3)} %（界 ${cmp.tolerance.tolI * 100}%）`, f1.I_relErr <= cmp.tolerance.tolI],
      ['F1 首次过温点差', `${f1.crossErr.toFixed(2)} s（密集 ${fmt(f1.overDense)} / 调度 ${fmt(f1.overSched)}，界 ${cmp.tolerance.tolCross}s）`, f1.crossErr <= cmp.tolerance.tolCross],
      ['先验误差界（离散+量化）', `${f1.aPrioriBound.toFixed(3)} °C，实测/界 = ${f1.boundRatio.toFixed(2)}`, f1.boundRatio <= 1 + cmp.tolerance.boundRel],
      ['冷坯温降 / 热账折算', cold ? `${cold.dT.toFixed(2)}°C / ${cold.dTfromHeat.toFixed(2)}°C（残差 ${cold.residual.toExponential(1)} kJ）` : '—', cold ? Math.abs(cold.residual) < 1e-6 : true],
      ['总判定', cmp.accepted ? 'ACCEPTED（全部在误差界内）' : 'REJECTED（见超差输入标记）', cmp.accepted]
    ];
    root.querySelector('#allocMetrics').innerHTML = rows.map(([k, v, ok]) => `
      <div class="rec-row"><span class="k">${k}</span><span class="v ${ok === false ? 'rec-bad' : ok === true ? 'rec-ok' : ''}">${v}</span></div>`).join('');
  }

  function renderLedger(s) {
    root.querySelector('#allocLedger').innerHTML = s.sched.ledger.map((l) => `
      <li class="ledger-item kind-${l.kind.toLowerCase()}">
        <span class="lt">${fmt(l.t)}</span>${l.kind} · ${l.kiln} · ${l.text ?? ''}
      </li>`).join('');
  }

  function draw() {
    const canvas = root.querySelector('#allocChart');
    if (!state || !canvas) return;
    const ctx = canvas.getContext('2d');
    const dpr = window.devicePixelRatio || 1;
    const W = canvas.clientWidth || canvas.parentElement.clientWidth;
    const H = canvas.clientHeight || 300;
    if (canvas.width !== Math.round(W * dpr)) { canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr); }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);

    const pad = { l: 54, r: 60, t: 16, b: 28 };
    const iw = W - pad.l - pad.r, ih = H - pad.t - pad.b;
    const horizon = state.dense.horizon;
    const tMax = Math.max(120, horizon);
    const T_MAX = 1300;
    let iMax = A_I_TARGET * 1.6;
    for (const s of state.dense.kilns[0].samples) iMax = Math.max(iMax, s.I);
    iMax = Math.ceil(iMax / 500) * 500;
    const x = (t) => pad.l + (t / tMax) * iw;
    const yT = (T) => pad.t + ih - Math.min(T, T_MAX) / T_MAX * ih;
    const yI = (I) => pad.t + ih - Math.min(I, iMax) / iMax * ih;

    // 温区背景
    const zones = [[40, 200, 'rgba(74,222,128,0.10)'], [200, 600, 'rgba(250,204,21,0.08)'], [600, 1050, 'rgba(249,115,22,0.10)'], [1050, T_MAX, 'rgba(220,38,38,0.12)']];
    for (const [lo, hi, c] of zones) { ctx.fillStyle = c; ctx.fillRect(pad.l, yT(hi), iw, yT(lo) - yT(hi)); }

    ctx.font = '11px ui-monospace, Menlo, monospace';
    ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
    for (let T = 0; T <= T_MAX; T += 200) {
      ctx.strokeStyle = 'rgba(255,255,255,0.07)';
      ctx.beginPath(); ctx.moveTo(pad.l, yT(T)); ctx.lineTo(pad.l + iw, yT(T)); ctx.stroke();
      ctx.fillStyle = '#8a7b66'; ctx.fillText(`${T}`, pad.l - 7, yT(T));
    }
    ctx.textAlign = 'center'; ctx.textBaseline = 'top';
    for (let i = 0; i <= 6; i++) {
      const t = tMax * i / 6;
      ctx.fillStyle = '#8a7b66'; ctx.fillText(fmt(t), x(t), pad.t + ih + 7);
    }

    // 阈值线
    ctx.setLineDash([6, 5]); ctx.lineWidth = 1.4;
    ctx.strokeStyle = 'rgba(248,113,113,0.75)';
    ctx.beginPath(); ctx.moveTo(pad.l, yT(A_T_PEAK)); ctx.lineTo(pad.l + iw, yT(A_T_PEAK)); ctx.stroke();
    ctx.strokeStyle = 'rgba(250,204,21,0.8)';
    ctx.beginPath(); ctx.moveTo(pad.l, yI(A_I_TARGET)); ctx.lineTo(pad.l + iw, yI(A_I_TARGET)); ctx.stroke();
    ctx.setLineDash([]);

    // 冷坯事件竖线
    for (const c of coldAccount(state.sched)) {
      ctx.strokeStyle = 'rgba(56,189,248,0.8)'; ctx.setLineDash([3, 4]);
      ctx.beginPath(); ctx.moveTo(x(c.t), pad.t); ctx.lineTo(x(c.t), pad.t + ih); ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = '#7dd3fc'; ctx.textAlign = 'center'; ctx.textBaseline = 'top';
      ctx.fillText('冷坯×2', x(c.t), pad.t + 2);
    }

    const dSamples = state.dense.kilns[0].samples;
    const sSamples = state.sched.kilns[0].samples;
    function line(samples, key, color, width, isI) {
      ctx.strokeStyle = color; ctx.lineWidth = width; ctx.lineJoin = 'round'; ctx.lineCap = 'round';
      ctx.beginPath();
      samples.forEach((s, i) => { const xx = x(s.t), yy = isI ? yI(s[key]) : yT(s[key]); if (i === 0) ctx.moveTo(xx, yy); else ctx.lineTo(xx, yy); });
      ctx.stroke();
    }
    if (flags.I) {
      line(dSamples, 'I', COLOR_I_DENSE, 1.6, true);
      line(sSamples, 'I', COLOR_I_SCHED, 1.4, true);
    }
    if (flags.T) {
      line(dSamples, 'T', COLOR_DENSE, 2.2, false);
      line(sSamples, 'T', COLOR_SCHED, 1.8, false);
    }

    // 唤醒点（绿）与达温点（红三角），标在调度曲线上
    const f1 = state.sched.kilns[0];
    if (flags.T) {
      for (const w of f1.ignitionWakes) {
        const near = sSamples.reduce((best, s) => Math.abs(s.t - w.t) < Math.abs(best.t - w.t) ? s : best, sSamples[0]);
        ctx.fillStyle = '#4ade80';
        ctx.beginPath(); ctx.arc(x(near.t), yT(near.T), 3.2, 0, Math.PI * 2); ctx.fill();
      }
      if (f1.overAt != null) {
        const near = sSamples.reduce((best, s) => Math.abs(s.t - f1.overAt) < Math.abs(best.t - f1.overAt) ? s : best, sSamples[0]);
        ctx.fillStyle = '#f87171';
        const px = x(near.t), py = yT(near.T);
        ctx.beginPath(); ctx.moveTo(px, py - 7); ctx.lineTo(px - 5, py + 2); ctx.lineTo(px + 5, py + 2); ctx.closePath(); ctx.fill();
      }
    }

    // 图例
    ctx.textAlign = 'left'; ctx.textBaseline = 'middle'; ctx.font = '11px sans-serif';
    const legend = [];
    if (flags.T) legend.push(['密集 T', COLOR_DENSE], ['调度 T', COLOR_SCHED]);
    if (flags.I) legend.push(['密集 I', COLOR_I_DENSE], ['调度 I', COLOR_I_SCHED]);
    legend.push(['唤醒', '#4ade80'], ['达温', '#f87171']);
    let lx = pad.l + 10;
    for (const [text, color] of legend) {
      ctx.fillStyle = color; ctx.fillRect(lx, pad.t + 8, 14, 3);
      ctx.fillStyle = '#e7dcc6'; ctx.fillText(text, lx + 18, pad.t + 10);
      lx += ctx.measureText(text).width + 44;
    }
  }

  window.addEventListener('resize', draw);
  return { run: () => root.querySelector('#allocRunBtn').click(), redraw: draw };
}

function stateLabel(s) {
  return { sleeping: '睡眠', firing: '烧制中', done: '已交货', rejected: '逾期拒火' }[s] ?? s;
}
