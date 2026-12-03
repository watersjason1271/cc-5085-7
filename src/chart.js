// 炉温积分曲线 Canvas 组件：曲线完全由 engine.trace（本局输入推进）绘制。
import { T_PEAK_PASS, I_TARGET } from './engine.js';

const COLORS = {
  TA: '#fb923c',
  TB: '#38bdf8',
  IA: '#facc15',
  IB: '#a78bfa'
};

export function createCurveChart(canvas) {
  const ctx = canvas.getContext('2d');
  const flags = { T: true, I: true };

  function resize() {
    const dpr = window.devicePixelRatio || 1;
    const w = canvas.clientWidth || canvas.parentElement.clientWidth;
    const h = canvas.clientHeight || 260;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { w, h };
  }

  function draw(g) {
    const { w: W, h: H } = resize();
    ctx.clearRect(0, 0, W, H);

    const pad = { l: 54, r: 60, t: 16, b: 28 };
    const iw = W - pad.l - pad.r;
    const ih = H - pad.t - pad.b;
    const samples = g.trace;
    if (!samples.length) return;

    const tMax = Math.max(120, g.time, samples.at(-1).t);
    const T_MAX = 1300;
    let iMax = I_TARGET * 1.6;
    for (const s of samples) iMax = Math.max(iMax, s.TA.I, s.TB.I);
    iMax = Math.ceil(iMax / 500) * 500;

    const x = (t) => pad.l + (t / tMax) * iw;
    const yT = (T) => pad.t + ih - Math.min(T, T_MAX) / T_MAX * ih;
    const yI = (I) => pad.t + ih - Math.min(I, iMax) / iMax * ih;

    // 温区背景带
    const zones = [
      [40, 200, 'rgba(74,222,128,0.10)'],
      [200, 600, 'rgba(250,204,21,0.08)'],
      [600, 1050, 'rgba(249,115,22,0.10)'],
      [1050, T_MAX, 'rgba(220,38,38,0.12)']
    ];
    for (const [lo, hi, color] of zones) {
      ctx.fillStyle = color;
      ctx.fillRect(pad.l, yT(hi), iw, yT(lo) - yT(hi));
    }

    // 网格与左轴（温度）
    ctx.font = '11px ui-monospace, Menlo, monospace';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (let T = 0; T <= T_MAX; T += 200) {
      const y = yT(T);
      ctx.strokeStyle = 'rgba(255,255,255,0.07)';
      ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(pad.l, y); ctx.lineTo(pad.l + iw, y); ctx.stroke();
      ctx.fillStyle = '#8a7b66';
      ctx.fillText(`${T}`, pad.l - 7, y);
    }
    ctx.save();
    ctx.translate(14, pad.t + ih / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.fillStyle = '#b9a98f';
    ctx.textAlign = 'center';
    ctx.fillText('炉温 T (°C)', 0, 0);
    ctx.restore();

    // 右轴（积分）
    ctx.textAlign = 'left';
    for (let i = 0; i <= iMax; i += iMax / 4) {
      const y = yI(i);
      ctx.fillStyle = '#a08c5a';
      ctx.fillText(`${Math.round(i)}`, pad.l + iw + 7, y);
    }
    ctx.save();
    ctx.translate(W - 12, pad.t + ih / 2);
    ctx.rotate(Math.PI / 2);
    ctx.fillStyle = '#d4b84a';
    ctx.textAlign = 'center';
    ctx.fillText('温积 I (°C·min)', 0, 0);
    ctx.restore();

    // X 轴时间刻度
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    const ticks = 6;
    for (let i = 0; i <= ticks; i++) {
      const t = (tMax * i) / ticks;
      const xx = x(t);
      ctx.strokeStyle = 'rgba(255,255,255,0.08)';
      ctx.beginPath(); ctx.moveTo(xx, pad.t + ih); ctx.lineTo(xx, pad.t + ih + 4); ctx.stroke();
      const m = Math.floor(t / 60), s = Math.floor(t % 60);
      ctx.fillStyle = '#8a7b66';
      ctx.fillText(`${m}:${String(s).padStart(2, '0')}`, xx, pad.t + ih + 7);
    }

    // 放行阈值线
    ctx.setLineDash([6, 5]);
    ctx.lineWidth = 1.4;
    ctx.strokeStyle = 'rgba(248,113,113,0.75)';
    ctx.beginPath(); ctx.moveTo(pad.l, yT(T_PEAK_PASS)); ctx.lineTo(pad.l + iw, yT(T_PEAK_PASS)); ctx.stroke();
    ctx.fillStyle = '#fca5a5';
    ctx.textAlign = 'left'; ctx.textBaseline = 'bottom';
    ctx.fillText(`峰值放行线 ${T_PEAK_PASS}°C`, pad.l + 6, yT(T_PEAK_PASS) - 2);

    ctx.strokeStyle = 'rgba(250,204,21,0.8)';
    ctx.beginPath(); ctx.moveTo(pad.l, yI(I_TARGET)); ctx.lineTo(pad.l + iw, yI(I_TARGET)); ctx.stroke();
    ctx.fillStyle = '#fde68a';
    ctx.fillText(`温积目标 ${I_TARGET}`, pad.l + iw - 118, yI(I_TARGET) - 2);
    ctx.setLineDash([]);

    // 冷坯加入事件标记
    for (const ev of g.events) {
      if (ev.type !== 'cold_mix') continue;
      const t = ev.t;
      if (t > tMax) continue;
      const xx = x(t);
      ctx.strokeStyle = 'rgba(56,189,248,0.8)';
      ctx.lineWidth = 1.2;
      ctx.setLineDash([3, 4]);
      ctx.beginPath(); ctx.moveTo(xx, pad.t); ctx.lineTo(xx, pad.t + ih); ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = '#7dd3fc';
      ctx.textAlign = 'center'; ctx.textBaseline = 'top';
      ctx.fillText('冷坯×2', xx, pad.t + 2);
    }

    function line(keyT, keyI, color, width, isI) {
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      ctx.beginPath();
      samples.forEach((s, idx) => {
        const xx = x(s.t);
        const yy = isI ? yI(s[keyT].I) : yT(s[keyT].T);
        if (idx === 0) ctx.moveTo(xx, yy); else ctx.lineTo(xx, yy);
      });
      ctx.stroke();
    }

    if (flags.I) {
      // I 曲线下淡填充（A）
      ctx.beginPath();
      samples.forEach((s, i) => {
        const xx = x(s.t), yy = yI(s.TA.I);
        if (i === 0) ctx.moveTo(xx, yy); else ctx.lineTo(xx, yy);
      });
      ctx.lineTo(x(samples.at(-1).t), pad.t + ih);
      ctx.lineTo(x(samples[0].t), pad.t + ih);
      ctx.closePath();
      ctx.fillStyle = 'rgba(250,204,21,0.10)';
      ctx.fill();
      line('TA', null, COLORS.IA, 2.2, true);
      line('TB', null, COLORS.IB, 1.8, true);
    }
    if (flags.T) {
      line('TA', null, COLORS.TA, 2.4, false);
      line('TB', null, COLORS.TB, 2.4, false);
    }

    // 当前时刻游标 + 端点
    const nowX = x(Math.min(g.time, tMax));
    ctx.strokeStyle = 'rgba(243,234,217,0.5)';
    ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(nowX, pad.t); ctx.lineTo(nowX, pad.t + ih); ctx.stroke();
    const last = samples.at(-1);
    if (flags.T) {
      for (const [key, color] of [['TA', COLORS.TA], ['TB', COLORS.TB]]) {
        ctx.fillStyle = color;
        ctx.beginPath(); ctx.arc(x(last.t), yT(last[key].T), 3.6, 0, Math.PI * 2); ctx.fill();
      }
    }
    if (flags.I) {
      ctx.fillStyle = COLORS.IA;
      ctx.beginPath(); ctx.arc(x(last.t), yI(last.TA.I), 3.2, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = COLORS.IB;
      ctx.beginPath(); ctx.arc(x(last.t), yI(last.TB.I), 3.2, 0, Math.PI * 2); ctx.fill();
    }

    // 图例（画布内右上角，HTML 图例之外的兜底）
    ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
    const legend = [];
    if (flags.T) legend.push(['T_A 一号窑', COLORS.TA], ['T_B 二号窑', COLORS.TB]);
    if (flags.I) legend.push(['I_A 温积', COLORS.IA], ['I_B 温积', COLORS.IB]);
    let lx = pad.l + 10;
    const ly = pad.t + 10;
    ctx.font = '11px sans-serif';
    for (const [text, color] of legend) {
      ctx.fillStyle = color;
      ctx.fillRect(lx, ly - 5, 14, 3);
      ctx.fillStyle = '#e7dcc6';
      ctx.fillText(text, lx + 18, ly);
      lx += ctx.measureText(text).width + 42;
    }
  }

  return {
    draw,
    setFlag(key, value) { flags[key] = value; }
  };
}
