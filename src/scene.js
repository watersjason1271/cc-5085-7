// 工坊沙盘 SVG 场景：搭建一次静态结构，每帧按 game 状态更新；
// 风门手柄可拖动、炉门/窑体/燃料仓/质检台可点击。
const SVGNS = 'http://www.w3.org/2000/svg';

function el(tag, attrs = {}, parent) {
  const node = document.createElementNS(SVGNS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'text') node.textContent = v;
    else if (v != null) node.setAttribute(k, v);
  }
  if (parent) parent.appendChild(node);
  return node;
}

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

const COLOR_STOPS = [
  [25, [176, 162, 138]],
  [200, [196, 150, 104]],
  [400, [201, 122, 74]],
  [600, [217, 110, 55]],
  [850, [236, 138, 52]],
  [1050, [255, 170, 64]],
  [1200, [255, 205, 102]],
  [1400, [255, 240, 184]]
];

function tempColor(T, kind) {
  if (kind === 'wet' && T < 180) return '#8fa6b2';
  if (kind === 'cold' && T < 120) return '#9fb6c9';
  let i = 0;
  while (i < COLOR_STOPS.length - 2 && T > COLOR_STOPS[i + 1][0]) i++;
  const [t0, c0] = COLOR_STOPS[i];
  const [t1, c1] = COLOR_STOPS[i + 1];
  const f = clamp((T - t0) / (t1 - t0), 0, 1);
  const c = c0.map((v, j) => Math.round(v + (c1[j] - v) * f));
  return `rgb(${c[0]},${c[1]},${c[2]})`;
}

const STATE_VISUAL = {
  empty: { text: '未装坯', fill: '#3a3127', ink: '#b9a98f' },
  loaded: { text: '已装两层坯', fill: '#3f4a3a', ink: '#bbf7d0' },
  firing: { text: '烧制中…', fill: '#7c2d12', ink: '#fed7aa' },
  paused: { text: '已暂停', fill: '#713f12', ink: '#fde68a' },
  shutdown: { text: '已关停', fill: '#334155', ink: '#cbd5e1' },
  qc_pass: { text: '质检合格 ✓', fill: '#14532d', ink: '#bbf7d0' },
  qc_under: { text: '质检欠烧', fill: '#7f1d1d', ink: '#fecaca' }
};

const GEO = {
  A: {
    chamber: { x: 660, y: 80, w: 260, h: 180 },
    shelfY: [158, 216],
    flue: { x: 884, y: 30, w: 22, h: 52 },
    track: { x: 928, y0: 34, y1: 72 },
    door: { x: 650, y: 190, w: 16, h: 48, hingeX: 650, hingeY: 190 },
    inletY: 250,
    nameY: 70,
    gauge: { cx: 712, cy: 112 }
  },
  B: {
    chamber: { x: 660, y: 380, w: 260, h: 180 },
    shelfY: [458, 516],
    flue: { x: 884, y: 330, w: 22, h: 52 },
    track: { x: 928, y0: 334, y1: 372 },
    door: { x: 650, y: 490, w: 16, h: 48, hingeX: 650, hingeY: 490 },
    inletY: 550,
    nameY: 370,
    gauge: { cx: 712, cy: 412 }
  }
};

export function mountWorkshop(svg, handlers) {
  svg.innerHTML = '';
  const defs = el('defs', {}, svg);
  const glowGrad = el('radialGradient', { id: 'kilnGlow', cx: '50%', cy: '55%', r: '65%' }, defs);
  el('stop', { offset: '0%', 'stop-color': '#ff9a3c', 'stop-opacity': '0.85' }, glowGrad);
  el('stop', { offset: '55%', 'stop-color': '#ff6b2c', 'stop-opacity': '0.35' }, glowGrad);
  el('stop', { offset: '100%', 'stop-color': '#ff6b2c', 'stop-opacity': '0' }, glowGrad);
  const flameGrad = el('linearGradient', { id: 'flameGrad', x1: '0', y1: '1', x2: '0', y2: '0' }, defs);
  el('stop', { offset: '0%', 'stop-color': '#b91c1c' }, flameGrad);
  el('stop', { offset: '55%', 'stop-color': '#ff6b2c' }, flameGrad);
  el('stop', { offset: '100%', 'stop-color': '#fde68a' }, flameGrad);
  const tankGrad = el('linearGradient', { id: 'tankGrad', x1: '0', y1: '0', x2: '1', y2: '0' }, defs);
  el('stop', { offset: '0%', 'stop-color': '#475569' }, tankGrad);
  el('stop', { offset: '50%', 'stop-color': '#64748b' }, tankGrad);
  el('stop', { offset: '100%', 'stop-color': '#334155' }, tankGrad);

  // 背景
  el('rect', { x: 0, y: 0, width: 1000, height: 640, fill: '#1c1712' }, svg);
  el('rect', { x: 0, y: 596, width: 1000, height: 44, fill: '#14100c' }, svg);
  el('line', { x1: 0, y1: 596, x2: 1000, y2: 596, stroke: '#3a3127', 'stroke-width': 2 }, svg);
  for (let x = 40; x < 1000; x += 80) {
    el('line', { x1: x, y1: 596, x2: x - 14, y2: 640, stroke: '#241d16', 'stroke-width': 2 }, svg);
  }

  // ---------- 燃料仓 ----------
  const bunker = el('g', { id: 'bunkerGroup', class: 'kiln-group', style: 'cursor:pointer' }, svg);
  el('polygon', { points: '48,118 188,118 172,84 64,84', fill: '#57493a', stroke: '#8a765e', 'stroke-width': 2 }, bunker);
  el('rect', { x: 54, y: 118, width: 128, height: 178, rx: 12, fill: '#332b22', stroke: '#8a765e', 'stroke-width': 2 }, bunker);
  el('rect', { x: 62, y: 128, width: 112, height: 158, rx: 8, fill: '#211b14' }, bunker);
  const fuelChunks = el('g', { id: 'fuelChunks' }, bunker);
  const fuelCountText = el('text', { x: 118, y: 322, 'text-anchor': 'middle', 'font-size': 22, 'font-weight': 800, fill: '#facc15', text: '0' }, bunker);
  el('text', { x: 118, y: 344, 'text-anchor': 'middle', 'font-size': 13, fill: '#b9a98f', text: '燃料仓（点击为所选窑预留）' }, bunker);
  el('path', { d: 'M182,212 C224,212 226,296 250,316', fill: 'none', stroke: '#6b5d4f', 'stroke-width': 9, 'stroke-linecap': 'round' }, svg);
  el('path', { d: 'M182,212 C224,212 226,296 250,316', fill: 'none', stroke: '#f0a35e', 'stroke-width': 2, 'stroke-dasharray': '4 10', opacity: 0.5 }, svg);
  bunker.addEventListener('click', () => handlers.onBunker?.());

  // ---------- 母热源 ----------
  const source = el('g', { id: 'sourceGroup' }, svg);
  el('rect', { x: 250, y: 270, width: 140, height: 108, rx: 14, fill: '#3b352e', stroke: '#7a6a58', 'stroke-width': 2 }, source);
  el('rect', { x: 262, y: 282, width: 116, height: 84, rx: 10, fill: '#241f19' }, source);
  el('text', { x: 320, y: 300, 'text-anchor': 'middle', 'font-size': 15, 'font-weight': 700, fill: '#f5efe6', text: '母热源' }, source);
  const flame = el('g', { id: 'flameGroup' }, source);
  el('path', { class: 'flame-flicker', d: 'M320,360 C300,344 306,326 320,312 C334,326 340,344 320,360 Z', fill: 'url(#flameGrad)' }, flame);
  el('path', { class: 'flame-flicker', style: 'animation-delay:.12s', d: 'M320,358 C310,348 313,338 320,330 C327,338 330,348 320,358 Z', fill: '#fde68a' }, flame);
  const sourceStatus = el('text', { x: 320, y: 374, 'text-anchor': 'middle', 'font-size': 11, fill: '#b9a98f', text: '母源待机' }, source);

  // ---------- 路由：即刻分流（直连） ----------
  const pipeSplit = el('g', { id: 'pipeSplit' }, svg);
  el('path', { d: 'M390,324 H600', fill: 'none', stroke: '#6b5d4f', 'stroke-width': 10, 'stroke-linecap': 'round' }, pipeSplit);
  const flowSplit = el('path', { id: 'flowSplit', class: 'pipe-flow', d: 'M390,324 H600', fill: 'none', stroke: '#ff8a3d', 'stroke-width': 4, 'stroke-linecap': 'round', opacity: 0.5 }, pipeSplit);
  el('circle', { cx: 470, cy: 324, r: 11, fill: '#2e271f', stroke: '#f0a35e', 'stroke-width': 2 }, pipeSplit);
  el('line', { x1: 470, y1: 314, x2: 470, y2: 334, stroke: '#f0a35e', 'stroke-width': 2 }, pipeSplit);
  el('line', { x1: 460, y1: 324, x2: 480, y2: 324, stroke: '#f0a35e', 'stroke-width': 2 }, pipeSplit);
  el('text', { x: 470, y: 300, 'text-anchor': 'middle', 'font-size': 11, fill: '#b9a98f', text: '分流阀' }, pipeSplit);
  const shareText = el('text', { id: 'shareText', x: 470, y: 352, 'text-anchor': 'middle', 'font-size': 12, 'font-weight': 700, fill: '#7dd3fc', text: 'A 50%' }, pipeSplit);

  // ---------- 路由：蓄热错峰（经蓄热罐） ----------
  const pipeStorage = el('g', { id: 'pipeStorage', opacity: 0.18 }, svg);
  el('path', { d: 'M390,352 H404 V470 H415', fill: 'none', stroke: '#6b5d4f', 'stroke-width': 9, 'stroke-linejoin': 'round' }, pipeStorage);
  const flowStoreIn = el('path', { class: 'pipe-flow', d: 'M390,352 H404 V470 H415', fill: 'none', stroke: '#ff8a3d', 'stroke-width': 3.5, opacity: 0.5 }, pipeStorage);
  const tank = el('g', { id: 'storeTank' }, pipeStorage);
  el('rect', { x: 415, y: 410, width: 110, height: 120, rx: 12, fill: 'url(#tankGrad)', stroke: '#7dd3fc', 'stroke-width': 2, 'stroke-opacity': 0.6 }, tank);
  el('rect', { x: 421, y: 416, width: 98, height: 108, rx: 8, fill: '#0f172a', opacity: 0.55 }, tank);
  const storeFill = el('rect', { id: 'storeFill', x: 421, y: 524, width: 98, height: 0, rx: 8, fill: '#ff7a18', opacity: 0.55 }, tank);
  el('text', { x: 470, y: 402, 'text-anchor': 'middle', 'font-size': 12.5, 'font-weight': 700, fill: '#bae6fd', text: '蓄热罐' }, tank);
  const storeTempText = el('text', { id: 'storeTempText', x: 470, y: 478, 'text-anchor': 'middle', 'font-size': 13, 'font-weight': 700, fill: '#e0f2fe', text: '25°C' }, tank);
  el('path', { d: 'M525,470 H560 V324 H600', fill: 'none', stroke: '#6b5d4f', 'stroke-width': 9, 'stroke-linejoin': 'round' }, pipeStorage);
  const flowStoreOut = el('path', { class: 'pipe-flow', d: 'M525,470 H560 V324 H600', fill: 'none', stroke: '#ff8a3d', 'stroke-width': 3.5, opacity: 0.5 }, pipeStorage);

  // ---------- 母总线与到两窑支管 ----------
  el('line', { x1: 600, y1: 250, x2: 600, y2: 550, stroke: '#6b5d4f', 'stroke-width': 10, 'stroke-linecap': 'round' }, svg);
  el('path', { d: 'M600,250 H672', fill: 'none', stroke: '#6b5d4f', 'stroke-width': 9, 'stroke-linecap': 'round' }, svg);
  const flowA = el('path', { id: 'flowA', class: 'pipe-flow', d: 'M600,250 H672', fill: 'none', stroke: '#fb923c', 'stroke-width': 4, opacity: 0.5 }, svg);
  el('path', { d: 'M600,550 H672', fill: 'none', stroke: '#6b5d4f', 'stroke-width': 9, 'stroke-linecap': 'round' }, svg);
  const flowB = el('path', { id: 'flowB', class: 'pipe-flow', d: 'M600,550 H672', fill: 'none', stroke: '#38bdf8', 'stroke-width': 4, opacity: 0.5 }, svg);

  // ---------- 质检台 ----------
  const qcGroup = el('g', { id: 'qcGroup', style: 'cursor:pointer' }, svg);
  el('rect', { x: 66, y: 520, width: 158, height: 12, rx: 4, fill: '#7a6a58', stroke: '#3a3127', 'stroke-width': 2 }, qcGroup);
  el('rect', { x: 78, y: 532, width: 10, height: 52, fill: '#57493a' }, qcGroup);
  el('rect', { x: 202, y: 532, width: 10, height: 52, fill: '#57493a' }, qcGroup);
  el('circle', { cx: 120, cy: 492, r: 19, fill: 'rgba(216,179,106,0.12)', stroke: '#d8b36a', 'stroke-width': 4 }, qcGroup);
  el('line', { x1: 134, y1: 506, x2: 150, y2: 522, stroke: '#d8b36a', 'stroke-width': 5, 'stroke-linecap': 'round' }, qcGroup);
  el('text', { x: 145, y: 560, 'text-anchor': 'middle', 'font-size': 13, 'font-weight': 700, fill: '#d8c9b0', text: '质检台' }, qcGroup);
  el('text', { x: 145, y: 578, 'text-anchor': 'middle', 'font-size': 10.5, fill: '#8a7b66', text: '点击对当前选中窑质检' }, qcGroup);
  qcGroup.addEventListener('click', () => handlers.onQC?.());

  // ---------- 两座窑 ----------
  const refs = {};
  for (const kid of ['A', 'B']) {
    refs[kid] = buildKiln(kid, GEO[kid], svg, handlers);
  }

  function buildKiln(kid, geo, root, handlers) {
    const c = geo.chamber;
    const g = el('g', { id: `kiln-${kid}`, class: 'kiln-group', 'data-kid': kid }, root);
    g.addEventListener('click', () => handlers.onSelect?.(kid));

    el('text', { x: c.x + c.w / 2, y: geo.nameY, 'text-anchor': 'middle', 'font-size': 15, 'font-weight': 800, fill: '#f3ead9', text: kid === 'A' ? '一号两层窑（A）' : '二号窑（B）' }, g);

    // 窑体与内腔
    el('rect', { x: c.x, y: c.y, width: c.w, height: c.h, rx: 10, fill: '#4b4036', stroke: '#9a8770', 'stroke-width': 3 }, g);
    el('rect', { x: c.x + 16, y: c.y + 16, width: c.w - 32, height: c.h - 32, rx: 7, fill: '#241f19' }, g);
    // 砖缝
    for (let yy = c.y + 26; yy < c.y + c.h - 10; yy += 24) {
      el('line', { x1: c.x + 2, y1: yy, x2: c.x + 14, y2: yy, stroke: '#332b22', 'stroke-width': 2 }, g);
      el('line', { x1: c.x + c.w - 14, y1: yy, x2: c.x + c.w - 2, y2: yy, stroke: '#332b22', 'stroke-width': 2 }, g);
    }
    const glow = el('rect', { id: `glow-${kid}`, x: c.x + 16, y: c.y + 16, width: c.w - 32, height: c.h - 32, rx: 7, fill: 'url(#kilnGlow)', opacity: 0 }, g);

    // 两层棚板
    const wareLayers = [];
    geo.shelfY.forEach((sy, li) => {
      el('rect', { x: c.x + 22, y: sy - 3, width: c.w - 44, height: 6, rx: 2, fill: '#7a6a58', stroke: '#4a3f33', 'stroke-width': 1 }, g);
      const wg = el('g', { id: `ware-${kid}-${li}` }, g);
      wareLayers.push({ g: wg, nodes: new Map() });
    });

    // 温度读数
    const tempText = el('text', { id: `temp-${kid}`, x: c.x + c.w - 20, y: c.y + c.h - 12, 'text-anchor': 'end', 'font-size': 19, 'font-weight': 800, fill: '#ffd9a8', text: '25°C' }, g);

    // 状态药丸
    const pill = el('rect', { id: `pill-${kid}`, x: c.x + 24, y: c.y + 22, width: 108, height: 20, rx: 10, fill: '#3a3127', stroke: '#57493a' }, g);
    const pillText = el('text', { id: `pillText-${kid}`, x: c.x + 78, y: c.y + 36, 'text-anchor': 'middle', 'font-size': 11, 'font-weight': 700, fill: '#b9a98f', text: '已装两层坯' }, g);

    // 压力表
    const gauge = geo.gauge;
    el('circle', { cx: gauge.cx, cy: gauge.cy, r: 15, fill: '#211c17', stroke: '#8a7a68', 'stroke-width': 2 }, g);
    const needle = el('line', { id: `needle-${kid}`, x1: gauge.cx, y1: gauge.cy, x2: gauge.cx, y2: gauge.cy - 10, stroke: '#f0a35e', 'stroke-width': 2, 'stroke-linecap': 'round' }, g);
    el('circle', { cx: gauge.cx, cy: gauge.cy, r: 2.4, fill: '#f0a35e' }, g);
    const pressureText = el('text', { id: `pressure-${kid}`, x: gauge.cx, y: gauge.cy + 28, 'text-anchor': 'middle', 'font-size': 10.5, fill: '#b9a98f', text: '0Pa' }, g);

    // 炉门（左侧铰链板，点击开合）
    const d = geo.door;
    const doorGroup = el('g', { id: `door-${kid}`, class: 'door-hit' }, g);
    el('rect', { x: d.x + 4, y: d.y + 2, width: 12, height: d.h - 4, rx: 3, fill: '#120e0a' }, doorGroup);
    const doorGlow = el('rect', { id: `doorGlow-${kid}`, x: d.x + 5, y: d.y + 4, width: 10, height: d.h - 8, rx: 3, fill: '#ff7a18', opacity: 0 }, doorGroup);
    const slab = el('g', { id: `doorSlab-${kid}` }, doorGroup);
    el('rect', { x: d.x, y: d.y, width: d.w, height: d.h, rx: 3, fill: '#8a765e', stroke: '#2e271f', 'stroke-width': 2 }, slab);
    el('circle', { cx: d.x + d.w - 4, cy: d.y + d.h / 2, r: 2.6, fill: '#e8c47a' }, slab);
    el('rect', { x: d.x - 12, y: d.y - 12, width: 44, height: d.h + 24, fill: 'transparent' }, doorGroup);
    doorGroup.addEventListener('click', (e) => { e.stopPropagation(); handlers.onDoor?.(kid); });

    // 烟道 + 烟气
    const f = geo.flue;
    el('rect', { x: f.x, y: f.y, width: f.w, height: f.h, fill: '#574d43', stroke: '#3a3127', 'stroke-width': 2 }, g);
    const smokeGroup = el('g', { id: `smoke-${kid}`, opacity: 0.2 }, g);
    el('circle', { class: 'smoke', cx: f.x + 7, cy: f.y - 4, r: 6, fill: '#c9c2b6' }, smokeGroup);
    el('circle', { class: 'smoke', style: 'animation-delay:1.4s', cx: f.x + 15, cy: f.y - 6, r: 5, fill: '#c9c2b6' }, smokeGroup);

    // 滑动风门（闸门 + 连杆 + 可拖手柄 + 轨道）
    const tr = geo.track;
    const trackLine = el('line', { x1: tr.x, y1: tr.y0, x2: tr.x, y2: tr.y1, stroke: '#6b5d4f', 'stroke-width': 4, 'stroke-linecap': 'round' }, g);
    el('circle', { cx: tr.x, cy: tr.y0, r: 3, fill: '#8a765e' }, g);
    el('circle', { cx: tr.x, cy: tr.y1, r: 3, fill: '#8a765e' }, g);
    const plate = el('rect', { id: `plate-${kid}`, x: f.x - 6, y: tr.y0 + 20, width: 36, height: 7, rx: 2, fill: '#d9a441', stroke: '#6b4e16', 'stroke-width': 1.5 }, g);
    const rod = el('line', { id: `rod-${kid}`, x1: f.x + f.w + 6, y1: tr.y0 + 23, x2: tr.x, y2: tr.y0 + 23, stroke: '#c9a227', 'stroke-width': 3 }, g);
    const handle = el('g', { id: `handle-${kid}`, class: 'damper-handle' }, g);
    el('circle', { cx: tr.x, cy: tr.y0 + 23, r: 8, fill: '#f0a35e', stroke: '#fff7ed', 'stroke-width': 2 }, handle);
    el('circle', { cx: tr.x, cy: tr.y0 + 23, r: 17, fill: 'transparent' }, handle);

    const drag = bindDamperDrag(handle, svg, trackLine, (opening) => handlers.onDamper?.(kid, opening));
    // 点轨道也可直接定位
    const trackHit = el('rect', { x: tr.x - 12, y: tr.y0 - 8, width: 24, height: tr.y1 - tr.y0 + 16, fill: 'transparent', style: 'cursor:pointer' }, g);
    trackHit.addEventListener('pointerdown', (e) => {
      const r = trackHit.getBoundingClientRect();
      const frac = clamp((e.clientY - r.top) / r.height, 0, 1);
      handlers.onDamper?.(kid, 1 - frac);
    });
    drag.attach(trackHit);

    return {
      geo, glow, tempText, pill, pillText, needle, pressureText,
      doorSlab: slab, doorGlow, smokeGroup, plate, rod, handle,
      wareLayers, drag
    };
  }

  // 燃料块节点
  const chunkNodes = [];
  function renderFuel(count) {
    const wanted = Math.min(count, 14);
    while (chunkNodes.length < wanted) {
      const i = chunkNodes.length;
      const col = i % 3;
      const row = Math.floor(i / 3);
      const x = 70 + col * 34;
      const y = 268 - row * 20;
      const n = el('rect', { x, y, width: 28, height: 15, rx: 3, fill: i % 2 ? '#4b3a2a' : '#5a4632', stroke: '#8a6a44', 'stroke-width': 1 }, fuelChunks);
      chunkNodes.push(n);
    }
    chunkNodes.forEach((n, i) => { n.style.display = i < wanted ? '' : 'none'; });
    fuelCountText.textContent = String(count);
  }

  function rateFromTrace(g, key) {
    const s = g.trace;
    if (s.length < 2) return 0;
    const a = s[s.length - 2], b = s[s.length - 1];
    const dt = Math.max(1, b.t - a.t);
    return Math.max(0, (b[key].qRoute - a[key].qRoute) / dt);
  }

  function renderWares(kid, k, R) {
    k.layers.forEach((layer, li) => {
      const layerRef = R.wareLayers[li];
      const sy = R.geo.shelfY[li];
      const items = layer.items;
      const alive = new Set();
      const n = items.length;
      items.forEach((it, i) => {
        alive.add(it.uid);
        let node = layerRef.nodes.get(it.uid);
        if (!node) {
          const root = el('g', {}, layerRef.g);
          const body = el('path', { d: 'M-8,-14 L8,-14 L5,0 L-5,0 Z', fill: '#b0a28a', stroke: '#2e271f', 'stroke-width': 1 }, root);
          const rim = el('rect', { x: -9, y: -17, width: 18, height: 4, rx: 2, fill: '#cbbfa8', stroke: '#2e271f', 'stroke-width': 0.8 }, root);
          const drop = el('circle', { cx: 0, cy: -8, r: 2.2, fill: '#7dd3fc', opacity: 0 }, root);
          node = { root, body, rim, drop };
          layerRef.nodes.set(it.uid, node);
        }
        const cx = cxCenter(R.geo.chamber) + (i - (n - 1) / 2) * 25;
        node.root.setAttribute('transform', `translate(${cx},${sy})`);
        const color = tempColor(k.T, it.kind);
        node.body.setAttribute('fill', color);
        node.rim.setAttribute('fill', it.kind === 'cold' ? '#bae6fd' : shade(color, 26));
        node.body.setAttribute('stroke', it.kind === 'cold' ? '#38bdf8' : '#2e271f');
        node.body.setAttribute('stroke-width', it.kind === 'cold' ? 1.6 : 1);
        node.drop.setAttribute('opacity', it.water > 0 ? clamp(it.water / 0.9, 0.25, 0.9) : 0);
      });
      for (const [uid, node] of layerRef.nodes) {
        if (!alive.has(uid)) { node.root.remove(); layerRef.nodes.delete(uid); }
      }
    });
  }

  function cxCenter(c) { return c.x + c.w / 2; }
  function shade(rgbLike, amt) {
    // rgb(...) 提亮
    const m = /rgb\((\d+),(\d+),(\d+)\)/.exec(rgbLike);
    if (!m) return rgbLike;
    const c = [1, 2, 3].map((j) => clamp(Number(m[j]) + amt, 0, 255));
    return `rgb(${c[0]},${c[1]},${c[2]})`;
  }

  function update(g) {
    renderFuel(g.bunker.portions.length);
    shareText.textContent = `A ${Math.round(g.shareA * 100)}%`;

    const anyFiring = ['A', 'B'].some((id) => g.kilns[id].state === 'firing');
    flame.style.opacity = anyFiring ? '1' : '0.12';
    sourceStatus.textContent = anyFiring ? '母源燃烧 · 热流分配中' : '母源待机';

    pipeSplit.setAttribute('opacity', g.mode === 'split' ? '1' : '0.16');
    pipeStorage.setAttribute('opacity', g.mode === 'storage' ? '1' : '0.16');

    // 蓄热罐
    const s = g.store;
    const usable = Math.max(0, s.U - s.C * 25);
    const level = clamp(usable / (s.C * 420), 0, 1);
    const innerTop = 416, innerH = 108;
    const fh = innerH * level;
    storeFill.setAttribute('y', innerTop + innerH - fh);
    storeFill.setAttribute('height', fh);
    storeFill.setAttribute('fill', tempColor(s.T, 'dry'));
    storeTempText.textContent = `${s.T.toFixed(0)}°C`;

    // 支管流量视觉
    const rA = rateFromTrace(g, 'TA');
    const rB = rateFromTrace(g, 'TB');
    setFlow(flowA, rA);
    setFlow(flowB, rB);
    setFlow(flowSplit, rA + rB);
    const sLast = g.trace.at(-1), sPrev = g.trace.at(-2);
    let rs = 0;
    if (sLast && sPrev) rs = Math.abs(sLast.storeU - sPrev.storeU) / Math.max(1, sLast.t - sPrev.t);
    setFlow(flowStoreIn, g.mode === 'storage' ? Math.max(rA + rB, rs * 0.5) : 0);
    setFlow(flowStoreOut, g.mode === 'storage' ? rA + rB : 0);

    for (const kid of ['A', 'B']) {
      const k = g.kilns[kid];
      const R = refs[kid];
      R.tempText.textContent = `${k.T.toFixed(0)}°C`;
      R.tempText.setAttribute('fill', k.T > 1000 ? '#ffe9b0' : '#ffd9a8');
      R.glow.setAttribute('opacity', clamp((k.T - 350) / 850, 0, 0.62).toFixed(3));

      const vis = STATE_VISUAL[k.state] ?? STATE_VISUAL.loaded;
      R.pill.setAttribute('fill', vis.fill);
      R.pillText.textContent = vis.text;
      R.pillText.setAttribute('fill', vis.ink);

      const angle = -70 + clamp((k.pressure + 60) / 210, 0, 1) * 140;
      R.needle.setAttribute('transform', `rotate(${angle.toFixed(1)} ${R.geo.gauge.cx} ${R.geo.gauge.cy})`);
      R.pressureText.textContent = `${k.pressure > 0 ? '+' : ''}${k.pressure}Pa`;

      // 炉门
      if (k.doorOpen) {
        R.doorSlab.setAttribute('transform', `rotate(62 ${R.geo.door.hingeX} ${R.geo.door.hingeY})`);
        R.doorGlow.setAttribute('opacity', clamp((k.T - 200) / 900, 0.15, 0.9));
      } else {
        R.doorSlab.removeAttribute('transform');
        R.doorGlow.setAttribute('opacity', 0);
      }

      // 风门手柄位置（opening=damper）
      const tr = R.geo.track;
      const cy = tr.y1 - k.damper * (tr.y1 - tr.y0);
      R.handle.setAttribute('transform', `translate(0,${cy - (tr.y0 + 23)})`);
      R.plate.setAttribute('y', cy - 3.5);
      R.rod.setAttribute('y1', cy);
      R.rod.setAttribute('y2', cy);

      R.smokeGroup.setAttribute('opacity', clamp((k.T - 150) / 1000, 0.05, 0.75).toFixed(2));
      renderWares(kid, k, R);
    }
  }

  function setFlow(path, rate) {
    const r = clamp(rate / 45, 0, 1.4);
    path.setAttribute('opacity', rate > 0.4 ? (0.35 + Math.min(0.55, r * 0.5)).toFixed(2) : 0.12);
    path.setAttribute('stroke-width', (3 + Math.min(4, r * 3)).toFixed(1));
    path.style.animationPlayState = rate > 0.4 ? 'running' : 'paused';
  }

  return { update };
}

// 指针拖动风门：返回可挂到额外命中区的 attach
function bindDamperDrag(handle, svg, track, onMove) {
  let active = false;
  const move = (e) => {
    if (!active) return;
    const rect = track.getBoundingClientRect();
    const frac = clamp((e.clientY - rect.top) / rect.height, 0, 1);
    onMove(1 - frac);
  };
  const up = () => {
    active = false;
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
  };
  const down = (e) => {
    active = true;
    e.preventDefault();
    e.stopPropagation();
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };
  handle.addEventListener('pointerdown', down);
  return { attach(node) { node.addEventListener('pointerdown', down); } };
}
