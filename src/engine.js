// 两层装坯陶窑 · 工坊沙盘核心仿真引擎
// 纯 ESM，不依赖 DOM；UI、Node 自测与 Python 参照程序都以这里的口径为准。
//
// 能量口径（全部使用 kJ / kJ·K^-1 / s / °C / min）：
//   燃料份 chemical energy -> 母源转换效率 ETA_SRC -> 母源有效热 Q_src
//   split  : Q_src 按分流请求分配到各窑路由热 qRoute
//   storage: Q_src 先入蓄热罐，再由罐向各窑放出 qRoute
//   窑内   : qIn = qRoute * fComb(风门/压力)
//            U 变化 = qIn - 壁面散热 - 烟道损失 - 炉门损失 - 漏风 - 水分蒸发
//   冷坯加入: 瞬时混合 U += Cadd*Tadd; C += Cadd; T = U/C（热账可核对温降）

export const SCHEMA = 'kiln-sandbox-trace/1';

export const AMB_T = 25;            // 环境温度 °C
export const STEP_H = 1;            // 固定仿真步长 1 秒
export const SAMPLE_DT = 5;         // 曲线采样间隔（仿真秒）

export const KILN_STRUCT_C = 42;   // 窑体/窑床热容 kJ/K
export const SHELF_C = 6;           // 两层棚板合计热容 kJ/K
export const DRY_ITEM_C = 1.6;      // 普通干坯每件热容 kJ/K
export const WET_ITEM_C = 2.4;      // 湿坯每件热容
export const COLD_ITEM_C = 3.2;     // 边界冷坯：热容翻倍 = 2 × DRY_ITEM_C
export const WET_WATER = 0.9;       // 每件湿坯含水量 kg
export const LATENT = 2257;         // 水蒸发潜热 kJ/kg
export const EVAP_RATE = 0.0014;    // 每件湿坯最大蒸发速率 kg/s

export const E_PORTION = 240000;    // 每份燃料化学能 kJ（约 66.7 kWh）
export const ETA_SRC = 0.9;         // 母源燃烧/转换效率

export const P_SRC_MAX = 70;        // 即刻分流时母源最大有效热功率 kW
export const P_CHARGE = 60;         // 蓄热模式母源充电功率 kW
export const P_KMAX = 55;           // 单窑路由请求上限 kW
export const STORE_C = 200;         // 蓄热罐热容 kJ/K
export const UA_STORE = 0.0025;     // 蓄热罐散热系数 kJ/(s·K)

export const UA_WALL = 0.012;       // 窑壁散热
export const UA_FLUE_BASE = 0.006;  // 烟道基础损失
export const UA_FLUE_D = 0.020;     // 风门开度带来的排烟损失
export const UA_DOOR_OPEN = 0.05;   // 开门损失
export const UA_DOOR_CLOSED = 0.0006;
export const UA_INF_MAX = 0.006;    // 负压漏风上限

export const T_INT_BASE = 1050;     // 炉温积分基准温度 °C
export const T_PEAK_PASS = 1160;    // 质检：峰值要求
export const I_TARGET = 1500;       // 质检：温区积分目标 °C·min
export const WET_TOL = 0.25;        // 质检：残余水容忍 kg

export const SPEEDS = [1, 10, 60, 120, 240];

export const SCENARIOS = {
  standard: {
    id: 'standard',
    name: '两层装坯 · 标准局',
    short: '标准局',
    bunker: 3,
    mode: 'split',
    coldAt: null,
    guide: [
      '1. 右侧窑卡确认两层各 6 件干坯，拖动「风门」、调节「火力」。',
      '2. 点「控制器预留本批热量」从燃料仓扣一份，再「点火」。',
      '3. 观察底部炉温积分曲线；可试「添加湿坯×2」或「开门」看损失。',
      '4. 到高温段后「质检判定」；若欠烧，点「复热接回原批次」。'
    ],
    kilns: {
      A: { pressure: 0, damper: 0.55, fire: 0.8, loaded: true },
      B: { pressure: 0, damper: 0.55, fire: 0.8, loaded: false }
    }
  },
  contest: {
    id: 'contest',
    name: '双窑争最后一份燃料',
    short: '争料局',
    bunker: 1,
    mode: 'split',
    coldAt: null,
    guide: [
      '燃料仓只剩最后 1 份。分别在 A/B 窑卡点「预留」，或用左栏「两窑同时争抢」。',
      '预留即扣库存、生成批次号；抢不到的窑只能待料。',
      '抢到料的窑保持风门约 55%、火力 80% 完成烧成并质检放行，右下方对比「库存领料」与「首批真正可交货」。'
    ],
    kilns: {
      A: { pressure: 0, damper: 0.55, fire: 0.8, loaded: true },
      B: { pressure: 0, damper: 0.55, fire: 0.8, loaded: true }
    }
  },
  sharing: {
    id: 'sharing',
    name: '共热源 · 分流与蓄热错峰',
    short: '共热源',
    bunker: 6,
    mode: 'split',
    coldAt: null,
    guide: [
      'A 窑 +150Pa 正压、B 窑 -60Pa 负压，共用母热源。',
      '「即刻分流」：两窑同时烧，用分流阀调整 A/B 份额，记录对比后点「记录本次对比」。',
      '切换「蓄热错峰」并重置局面：先烧 A 到质检，再关停 A、启动 B，记录第二次对比。',
      '在对比表与热量对账中逐批比较成熟度、温积与能源收支。'
    ],
    kilns: {
      A: { pressure: 150, damper: 0.55, fire: 0.8, loaded: true },
      B: { pressure: -60, damper: 0.55, fire: 0.8, loaded: true }
    }
  },
  shutdown: {
    id: 'shutdown',
    name: '关停一炉 · 继续另一炉',
    short: '关停对账',
    bunker: 4,
    mode: 'split',
    coldAt: null,
    guide: [
      '两窑均已两层装坯并预留燃料后点火。',
      '烧制一段时间后在 A 窑卡点「关停窑炉」，B 窑继续烧制并完成质检。',
      '查看左栏热量对账：各炉吸热小计之和 + 损失 = 母源消耗，逐炉可核。'
    ],
    kilns: {
      A: { pressure: 0, damper: 0.55, fire: 0.8, loaded: true },
      B: { pressure: 0, damper: 0.55, fire: 0.8, loaded: true }
    }
  },
  cold: {
    id: 'cold',
    name: '边界情形 · 两件冷坯中途加入',
    short: '冷坯边界',
    bunker: 3,
    mode: 'split',
    coldAt: 900,
    guide: [
      '点火后仿真时钟到 15:00（t=900s，装入时刻固定）自动加入两件 C 翻倍冷坯。',
      '也可随时点「注入两件 C×2 冷坯」立即复现。',
      '查看「热账核对」：混合前后热量差必须解释实测温降，Python 参照程序会独立复核。'
    ],
    kilns: {
      A: { pressure: 0, damper: 0.55, fire: 0.8, loaded: true },
      B: { pressure: 0, damper: 0.5, fire: 0.8, loaded: false }
    }
  }
};

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

let itemUid = 1;
const makeItem = (kind) => ({
  uid: itemUid++,
  kind,
  C: kind === 'wet' ? WET_ITEM_C : kind === 'cold' ? COLD_ITEM_C : DRY_ITEM_C,
  water: kind === 'wet' ? WET_WATER : 0
});

const defaultLayerItems = (n = 6) => Array.from({ length: n }, () => makeItem('dry'));

const freshMetrics = () => ({
  peakT: AMB_T,
  I_min: 0,
  dwell: { dry: 0, pre: 0, heat: 0, fire: 0 },
  waterLeft: 0,
  qRoute: 0,
  qIn: 0,
  qCombLoss: 0,
  qWall: 0,
  qFlue: 0,
  qDoor: 0,
  qInf: 0,
  qEvap: 0,
  burnChem: 0,
  overTempWarned: false
});

function makeKiln(id, cfg = {}) {
  const loaded = cfg.loaded !== false;
  const empty = cfg.empty === true || !loaded;
  const k = {
    id,
    name: cfg.name || (id === 'A' ? '一号两层窑' : '二号窑'),
    pressure: cfg.pressure ?? 0,
    layers: [
      { id: 'upper', label: '上层', cap: 8, items: empty ? [] : defaultLayerItems(6) },
      { id: 'lower', label: '下层', cap: 8, items: empty ? [] : defaultLayerItems(6) }
    ],
    damper: cfg.damper ?? 0.5,
    fire: cfg.fire ?? 0.8,
    doorOpen: false,
    state: empty ? 'empty' : 'loaded',
    batch: null,
    C: 0,
    U: 0,
    U0: 0,
    T: AMB_T,
    addedEnergy: 0,
    metrics: freshMetrics(),
    qc: null,
    mixEvents: [],
    lastMix: null
  };
  recomputeCapacity(k);
  k.U = k.C * AMB_T;
  k.U0 = k.U;
  return k;
}

export function recomputeCapacity(k) {
  let C = KILN_STRUCT_C + SHELF_C;
  for (const layer of k.layers) for (const it of layer.items) C += it.C;
  k.C = C;
}

export function kilnItemCount(k) {
  return k.layers.reduce((n, l) => n + l.items.length, 0);
}

export function batchLotLeft(batch) {
  if (!batch) return 0;
  return batch.lots.reduce((s, l) => s + Math.max(0, l.chemLeft), 0);
}

function currentLot(batch) {
  if (!batch) return null;
  return batch.lots.find((l) => l.chemLeft > 1e-9) ?? null;
}

function consumeLot(lot, e) {
  lot.chemLeft -= e;
  lot.burned += e;
  if (lot.chemLeft < 1e-7) lot.chemLeft = 0;
  return lot.chemLeft <= 0;
}

export function createGame(scenarioId = 'standard') {
  const sc = SCENARIOS[scenarioId] ?? SCENARIOS.standard;
  const g = {
    schema: SCHEMA,
    scenario: sc.id,
    scenarioName: sc.name,
    guide: sc.guide,
    time: 0,
    playing: false,
    speed: 120,
    acc: 0,
    mode: sc.mode ?? 'split',
    shareA: 0.5,
    bunkerInitial: sc.bunker,
    supplyCount: 0,
    bunker: { portions: Array.from({ length: sc.bunker }, (_, i) => ({ id: `F${i + 1}`, energy: E_PORTION })) },
    store: { C: STORE_C, T: AMB_T, U: STORE_C * AMB_T, qChg: 0, qOut: 0, qLoss: 0 },
    kilns: {},
    ledger: [],
    events: [],
    trace: [],
    comparisons: [],
    deliveries: [],
    totals: { burnChem: 0, srcLoss: 0, qSrcOut: 0, storeLoss: 0 },
    seq: 1,
    nextSample: SAMPLE_DT,
    coldAt: sc.coldAt ?? null,
    coldDone: { A: false, B: false }
  };
  g.kilns.A = makeKiln('A', { ...(sc.kilns.A ?? {}), name: '一号两层窑' });
  g.kilns.B = makeKiln('B', { ...(sc.kilns.B ?? {}), name: '二号窑' });
  g.trace.push(sampleAt(g));
  addEvent(g, { type: 'scenario', text: `进入局面「${sc.name}」，燃料仓 ${sc.bunker} 份` });
  return g;
}

function nextId(g, prefix) {
  return `${prefix}${String(g.seq++).padStart(3, '0')}`;
}

export function addLedger(g, entry) {
  g.ledger.unshift({ id: g.seq++, t: g.time, ...entry });
  if (g.ledger.length > 120) g.ledger.length = 120;
}

export function addEvent(g, e) {
  g.events.push({ id: g.seq++, t: g.time, ...e });
  if (g.events.length > 600) g.events.splice(0, g.events.length - 600);
}

const ok = (msg, extra = {}) => ({ ok: true, msg, ...extra });
const fail = (msg) => ({ ok: false, msg });

// ---------- 玩家动作 ----------

export function setSpeed(g, speed) {
  g.speed = SPEEDS.includes(speed) ? speed : g.speed;
  return ok(`仿真速度 ${g.speed}×`);
}

export function setPlaying(g, playing) {
  g.playing = !!playing;
  return ok(g.playing ? '沙盘时钟运行' : '沙盘时钟暂停');
}

export function setMode(g, mode) {
  if (mode !== 'split' && mode !== 'storage') return fail('未知热源模式');
  if (g.mode === mode) return ok('模式未变');
  g.mode = mode;
  addEvent(g, { type: 'mode', mode, text: mode === 'split' ? '热源路由切换为「即刻分流」' : '热源路由切换为「蓄热错峰」' });
  return ok(mode === 'split' ? '已切换：即刻分流' : '已切换：蓄热错峰');
}

export function setShare(g, v) {
  g.shareA = clamp(Number(v) || 0.5, 0.05, 0.95);
  return ok();
}

export function setDamper(g, kid, v) {
  const k = g.kilns[kid];
  if (!k) return fail('未知窑炉');
  k.damper = clamp(Number(v) / (v > 1 ? 100 : 1), 0, 1);
  return ok();
}

export function setFire(g, kid, v) {
  const k = g.kilns[kid];
  if (!k) return fail('未知窑炉');
  k.fire = clamp(Number(v) / (v > 1 ? 100 : 1), 0, 1);
  return ok();
}

export function toggleDoor(g, kid) {
  const k = g.kilns[kid];
  if (!k) return fail('未知窑炉');
  k.doorOpen = !k.doorOpen;
  addEvent(g, { type: 'door', kiln: kid, open: k.doorOpen, text: `${k.name}${k.doorOpen ? '打开炉门（引入散热损失）' : '关闭炉门'}` });
  return ok(k.doorOpen ? `${k.name} 炉门已开` : `${k.name} 炉门已关`, { open: k.doorOpen });
}

export function addFuelPortions(g, n = 2) {
  for (let i = 0; i < n; i++) g.bunker.portions.push({ id: `S${g.seq++}`, energy: E_PORTION });
  g.supplyCount += n;
  addLedger(g, { kind: 'SUPPLY', text: `燃料仓补入 ${n} 份燃料`, delta: `+${n} 份` });
  addEvent(g, { type: 'supply', n, text: `燃料补给入库 +${n} 份` });
  return ok(`燃料仓补入 ${n} 份`);
}

// 窑炉控制器向燃料仓预留下一批热量：扣库存、建批次、生成燃料份额台账
export function reserveFuel(g, kid) {
  const k = g.kilns[kid];
  if (!k) return fail('未知窑炉');
  if (kilnItemCount(k) === 0) return fail(`${k.name} 还没有坯体，请先装两层坯`);
  if (g.bunker.portions.length === 0) {
    addEvent(g, { type: 'reserve_denied', kiln: kid, text: `${k.name} 预留失败：燃料仓已空（最后一份已被领用）` });
    return fail('燃料仓已无燃料份，预留被拒绝');
  }
  let batch = k.batch;
  if (!batch) {
    batch = { id: `POT-${kid}-${String(g.seq).padStart(3, '0')}`, kiln: kid, lots: [], reservedCount: 0, reheatCount: 0, qcHistory: [] };
    k.batch = batch;
  }
  const portion = g.bunker.portions.pop();
  const lot = { id: `L${g.seq++}`, portionId: portion.id, chem0: E_PORTION, chemLeft: E_PORTION, burned: 0 };
  batch.lots.push(lot);
  batch.reservedCount += 1;
  addLedger(g, {
    kind: 'RESERVE',
    kiln: kid,
    batchId: batch.id,
    text: `${k.name} 控制器为批次 ${batch.id} 预留热量：领用燃料 1 份（${(E_PORTION / 1000).toFixed(0)} MJ，已扣库存）`,
    delta: '-1 份'
  });
  addEvent(g, { type: 'reserve', kiln: kid, batchId: batch.id, lotId: lot.id, text: `${k.name} 预留批次 ${batch.id} 的下一批热量（燃料已扣除）` });
  return ok(`已为批次 ${batch.id} 预留 1 份燃料（库存 ${g.bunker.portions.length} 份）`, { batchId: batch.id });
}

// 两窑同时申请最后一份：在一个原子动作里按 A→B 顺序认领
export function contestClaim(g) {
  const before = g.bunker.portions.length;
  const ra = reserveFuel(g, 'A');
  const rb = reserveFuel(g, 'B');
  const winner = ra.ok ? 'A' : rb.ok ? 'B' : null;
  addEvent(g, {
    type: 'contest', before, winner,
    aOk: ra.ok, bOk: rb.ok,
    text: winner ? `两窑争抢 ${before} 份燃料：${winner === 'A' ? '一号窑 A' : '二号窑 B'} 认领成功，另一窑待料` : '两窑争抢失败：燃料仓为空'
  });
  return { ok: true, winner, a: ra, b: rb, msg: winner ? `争抢结果：窑 ${winner} 拿到最后一份燃料` : '无燃料可争' };
}

export function loadWare(g, kid, layerId, n = 2, kind = 'dry') {
  const k = g.kilns[kid];
  if (!k) return fail('未知窑炉');
  const layer = k.layers.find((l) => l.id === layerId);
  if (!layer) return fail('未知层位');
  const room = layer.cap - layer.items.length;
  const count = Math.min(n, room);
  if (count <= 0) return fail(`${layer.label}已装满（${layer.cap} 件上限）`);
  const items = Array.from({ length: count }, () => makeItem(kind));
  insertItems(g, k, items, AMB_T, { tag: kind === 'wet' ? 'load_wet' : 'load_dry', layer: layer.id });
  if (k.state === 'empty') k.state = 'loaded';
  addEvent(g, { type: 'load', kiln: kid, layer: layer.id, n: count, kind, text: `${k.name} ${layer.label}装入 ${count} 件${kind === 'wet' ? '湿坯' : '干坯'}` });
  return ok(`${layer.label} +${count} 件${kind === 'wet' ? '湿坯' : '干坯'}`);
}

export function loadTwoLayers(g, kid) {
  const k = g.kilns[kid];
  if (!k) return fail('未知窑炉');
  let total = 0;
  for (const layer of k.layers) {
    const room = layer.cap - layer.items.length;
    const n = Math.min(6 - layer.items.length, room);
    if (n > 0) {
      const items = defaultLayerItems(n);
      insertItems(g, k, items, AMB_T, { tag: 'load_two_layers', layer: layer.id });
      total += n;
    }
  }
  if (k.state === 'empty') k.state = 'loaded';
  addEvent(g, { type: 'load_two', kiln: kid, n: total, text: `${k.name} 完成两层装坯（共 ${kilnItemCount(k)} 件）` });
  return ok(`两层装坯完成，共 ${kilnItemCount(k)} 件`);
}

// “滑动风门并添加湿坯”接到真实处理：湿坯带含水量与热容，蒸发耗热且依赖风门通风
export function addWetBlanks(g, kid, n = 2) {
  const k = g.kilns[kid];
  if (!k) return fail('未知窑炉');
  if (kilnItemCount(k) >= k.layers.reduce((s, l) => s + l.cap, 0)) return fail('窑内已装满');
  // 优先放入还有空位的上层
  const layer = k.layers.find((l) => l.items.length < l.cap) ?? k.layers[0];
  const count = Math.min(n, layer.cap - layer.items.length);
  const items = Array.from({ length: count }, () => makeItem('wet'));
  const mix = insertItems(g, k, items, AMB_T, { tag: 'add_wet', layer: layer.id });
  k.metrics.waterLeft += count * WET_WATER;
  addEvent(g, {
    type: 'wet_add', kiln: kid, n: count, layer: layer.id, mix,
    text: `${k.name} ${layer.label}加入 ${count} 件湿坯（含水 ${(count * WET_WATER).toFixed(1)}kg，蒸发耗热受风门控制）`
  });
  return ok(`已在${layer.label}加入 ${count} 件湿坯`, { mix });
}

// 边界情形：两件冷坯中途加入，热容量翻倍（COLD_ITEM_C = 2 × 干坯）
export function addColdPairBoundary(g, kid = 'A', scheduled = false) {
  const k = g.kilns[kid];
  if (!k) return fail('未知窑炉');
  if (kilnItemCount(k) + 2 > k.layers.reduce((s, l) => s + l.cap, 0)) return fail('窑内容量不足');
  const layer = k.layers.find((l) => l.items.length < l.cap) ?? k.layers[0];
  const items = [makeItem('cold'), makeItem('cold')];
  for (const it of items) layer.items.push(it);
  const mix = applyMix(k, items, AMB_T, { tag: 'boundary_cold_x2', doubled: true, scheduled });
  mix.t = g.time;
  addEvent(g, {
    type: 'cold_mix', kiln: kid, scheduled, mix,
    text: `${k.name} 中途加入两件 C×2 冷坯（t=${fmtTime(g.time)}）：温降 ${mix.dTmeas.toFixed(1)}°C，热账残差 ${Math.abs(mix.heatResidual).toExponential(1)} kJ`
  });
  return ok(`两件 C×2 冷坯已加入，实测温降 ${mix.dTmeas.toFixed(1)}°C`, { mix });
}

// 瞬时混合：能量守恒口径，返回可核对的热差
function applyMix(k, items, Tadd, meta) {
  const Cadd = items.reduce((s, it) => s + it.C, 0);
  const Cb = k.C;
  const Tb = k.T;
  k.U += Cadd * Tadd;
  k.C += Cadd;
  k.T = k.U / k.C;
  k.addedEnergy += Cadd * Tadd;
  const Tpred = (Cb * Tb + Cadd * Tadd) / (Cb + Cadd);
  const qHot = Cb * (Tb - k.T);            // 原窑内容物放出的热量
  const qCold = Cadd * (k.T - Tadd);       // 冷坯吸收的热量
  const mix = {
    ...meta,
    t: null,
    kiln: k.id,
    beforeT: Tb,
    afterT: k.T,
    Tadd,
    Cb,
    Cadd,
    Cafter: k.C,
    Tpred,
    dTmeas: Tb - k.T,
    dTpred: Tb - Tpred,
    qHot,
    qCold,
    heatResidual: qHot - qCold
  };
  k.mixEvents.push(mix);
  k.lastMix = mix;
  return mix;
}

function insertItems(g, k, items, Tadd, meta) {
  for (const it of items) {
    const layer = k.layers.find((l) => l.id === meta.layer && l.items.length < l.cap) ??
      k.layers.find((l) => l.items.length < l.cap);
    if (layer) layer.items.push(it);
  }
  const mix = applyMix(k, items, Tadd, meta);
  mix.t = g.time;
  return mix;
}

export function startFiring(g, kid, opts = {}) {
  const k = g.kilns[kid];
  if (!k) return fail('未知窑炉');
  if (kilnItemCount(k) === 0) return fail(`${k.name} 没有坯体，无法点火`);
  if (!k.batch) return fail('窑炉控制器尚未向燃料仓预留批次热量');
  if (batchLotLeft(k.batch) <= 1e-9) return fail(`批次 ${k.batch.id} 的预留燃料已用尽，请在同一批次上补领`);
  if (k.state === 'shutdown') return fail(`${k.name} 已关停，请使用「重试两层装坯」重置局面`);
  const reheat = opts.reheat === true || k.qc?.verdict === 'under';
  if (reheat) {
    k.batch.reheatCount += 1;
    addEvent(g, {
      type: 'reheat', kiln: kid, batchId: k.batch.id, reheatCount: k.batch.reheatCount,
      text: `欠烧复热接回原批次 ${k.batch.id}（第 ${k.batch.reheatCount} 次复热，批次号不变、不另开批次）`
    });
  } else {
    addEvent(g, { type: 'ignite', kiln: kid, batchId: k.batch.id, text: `${k.name} 点火，批次 ${k.batch.id} 开始烧成` });
  }
  k.state = 'firing';
  g.playing = true;
  return ok(reheat ? `复热已接回原批次 ${k.batch.id}` : `${k.name} 已点火`);
}

export const ignite = startFiring;

export function pauseKiln(g, kid) {
  const k = g.kilns[kid];
  if (!k) return fail('未知窑炉');
  if (k.state !== 'firing') return fail('该窑不在烧制中');
  k.state = 'paused';
  addEvent(g, { type: 'pause', kiln: kid, text: `${k.name} 暂停烧制（保温/待机）` });
  return ok(`${k.name} 已暂停`);
}

export function shutdownKiln(g, kid) {
  const k = g.kilns[kid];
  if (!k) return fail('未知窑炉');
  if (k.state === 'shutdown') return fail('该窑已经关停');
  k.state = 'shutdown';
  addEvent(g, { type: 'shutdown', kiln: kid, text: `${k.name} 已关停（本窑热流小计封存，另一窑可继续烧制）` });
  return ok(`${k.name} 已关停`);
}

// 质检：烧成程度（峰值 + 累计温区时长积分 + 湿坯水分）决定是否放行成品
export function inspectQC(g, kid) {
  const k = g.kilns[kid];
  if (!k) return fail('未知窑炉');
  if (kilnItemCount(k) === 0) return fail('窑内无坯体');
  const m = k.metrics;
  const reasons = [];
  let verdict = 'pass';
  if (m.peakT < T_PEAK_PASS) {
    verdict = 'under';
    reasons.push(`峰值 ${m.peakT.toFixed(0)}°C 低于放行线 ${T_PEAK_PASS}°C`);
  }
  if (m.I_min < I_TARGET) {
    verdict = 'under';
    reasons.push(`炉温积分 ${m.I_min.toFixed(0)} °C·min 低于目标 ${I_TARGET}`);
  }
  if (m.waterLeft > WET_TOL) {
    verdict = 'under';
    reasons.push(`湿坯余水 ${m.waterLeft.toFixed(2)} kg 超过 ${WET_TOL} kg`);
  }
  const rec = {
    at: g.time,
    verdict,
    ok: verdict === 'pass',
    peakT: m.peakT,
    I: m.I_min,
    water: m.waterLeft,
    dwell: { ...m.dwell },
    reasons,
    batchId: k.batch?.id ?? null,
    itemCount: kilnItemCount(k)
  };
  k.qc = rec;
  if (k.batch) k.batch.qcHistory.push(rec);
  if (verdict === 'pass') {
    k.state = 'qc_pass';
    if (k.batch && !g.deliveries.some((d) => d.batchId === k.batch.id)) {
      g.deliveries.push({
        batchId: k.batch.id, kiln: kid, count: kilnItemCount(k),
        t: g.time, peakT: m.peakT, I: m.I_min
      });
    }
    addEvent(g, { type: 'qc_pass', kiln: kid, batchId: rec.batchId, text: `质检放行：批次 ${rec.batchId} ${rec.itemCount} 件成品可交货（峰值 ${m.peakT.toFixed(0)}°C，温积 ${m.I_min.toFixed(0)}）` });
    return { ok: true, verdict: 'pass', qc: rec, msg: `质检合格：${rec.itemCount} 件成品放行` };
  }
  k.state = 'qc_under';
  addEvent(g, { type: 'qc_under', kiln: kid, batchId: rec.batchId, reasons, text: `质检欠烧：${reasons.join('；')}。燃料已扣，复热须接回 ${rec.batchId ?? '原批次'}` });
  return { ok: true, verdict: 'under', qc: rec, msg: `质检判定欠烧：${reasons.join('；')}` };
}

export function reheatSameBatch(g, kid) {
  const k = g.kilns[kid];
  if (!k || !k.batch) return fail('没有可复热的批次');
  if (!k.qc || k.qc.verdict !== 'under') return fail('仅在质检判定欠烧后可复热');
  return startFiring(g, kid, { reheat: true });
}

export function snapshotComparison(g, label) {
  const row = {
    id: g.seq++,
    label: label || `对比记录 ${g.comparisons.length + 1}`,
    scenario: g.scenarioName,
    mode: g.mode,
    t: g.time,
    A: kilnSnapshot(g, 'A'),
    B: kilnSnapshot(g, 'B')
  };
  g.comparisons.push(row);
  addEvent(g, { type: 'compare', label: row.label, text: `已记录对比「${row.label}」（${g.mode === 'split' ? '即刻分流' : '蓄热错峰'}）` });
  return ok(`已记录对比「${row.label}」`, { row });
}

function kilnSnapshot(g, id) {
  const k = g.kilns[id];
  const m = k.metrics;
  const delivery = g.deliveries.find((d) => d.batchId === k.batch?.id);
  return {
    batchId: k.batch?.id ?? '—',
    pressure: k.pressure,
    items: kilnItemCount(k),
    state: k.state,
    damper: +k.damper.toFixed(2),
    fire: +k.fire.toFixed(2),
    peakT: +m.peakT.toFixed(0),
    I: +m.I_min.toFixed(0),
    maturity: Math.min(1, m.I_min / I_TARGET),
    qRoute: +m.qRoute.toFixed(0),
    qIn: +m.qIn.toFixed(0),
    losses: +(m.qWall + m.qFlue + m.qDoor + m.qInf + m.qEvap).toFixed(0),
    burnChem: +m.burnChem.toFixed(0),
    verdict: k.qc?.verdict ?? null,
    delivery: delivery?.count ?? 0
  };
}

// ---------- 时间推进 ----------

export function advance(g, realDt) {
  if (!g.playing) return;
  g.acc += Math.min(Math.max(realDt, 0), 0.1) * g.speed;
  let n = 0;
  while (g.acc >= STEP_H && n < 4000) {
    step(g, STEP_H);
    g.acc -= STEP_H;
    n++;
  }
  if (n >= 4000) g.acc = 0;
}

// 测试/参照用：直接推进若干仿真秒
export function runSim(g, simSeconds) {
  const n = Math.max(0, Math.round(simSeconds / STEP_H));
  for (let i = 0; i < n; i++) {
    step(g, STEP_H);
    if ((i + 1) % SAMPLE_DT === 0) g.trace.push(sampleAt(g));
  }
  if (g.trace[g.trace.length - 1]?.t !== g.time) g.trace.push(sampleAt(g));
}

function step(g, dt) {
  g.time += dt;
  applyScheduledCold(g);

  const ks = [g.kilns.A, g.kilns.B];
  const firing = ks.filter((k) => k.state === 'firing');
  // 分流模式：没有剩余燃料份额的窑拿不到母源热；
  // 蓄热模式：窑可动用蓄热罐中已支付的存热，故取热名单只看 firing。
  const splitActive = firing.filter((k) => k.batch && batchLotLeft(k.batch) > 1e-9);
  const routes = { A: 0, B: 0 };

  if (g.mode === 'split') stepSplit(g, dt, splitActive, routes);
  else stepStorage(g, dt, firing, routes);

  for (const k of ks) stepKiln(g, k, dt, routes[k.id] ?? 0);
}

function applyScheduledCold(g) {
  if (g.coldAt == null || g.coldDone.A) return;
  if (g.time < g.coldAt) return;
  g.coldDone.A = true;
  if (g.kilns.A && kilnItemCount(g.kilns.A) > 0) {
    addColdPairBoundary(g, 'A', true);
  }
}

function stepSplit(g, dt, active, routes) {
  if (active.length === 0) return;
  const two = active.length === 2;
  const alloc = new Map();
  let eTotal = 0;
  let qSrc = 0;
  for (const k of active) {
    // 分流阀份额：两窑同时在烧时按 shareA 分配母源功率；单窑独占
    const share = two ? (k.id === 'A' ? g.shareA : 1 - g.shareA) : 1;
    const valveCap = P_SRC_MAX * share * dt;
    const request = P_KMAX * k.fire * dt;
    const qWant = Math.min(valveCap, request);
    alloc.set(k.id, qWant);
    const eWant = qWant / ETA_SRC;
    const lot = currentLot(k.batch);
    const e = Math.min(eWant, lot ? lot.chemLeft : 0);
    if (e <= 1e-9) continue;
    const exhausted = consumeLot(lot, e);
    const q = ETA_SRC * e;
    routes[k.id] = q;
    k.metrics.burnChem += e;
    eTotal += e;
    qSrc += q;
    if (exhausted) {
      addEvent(g, { type: 'fuel_empty', kiln: k.id, batchId: k.batch.id, text: `${k.name} 批次 ${k.batch.id} 的预留燃料已烧尽，可在同一批次补领` });
    }
  }
  g.totals.burnChem += eTotal;
  g.totals.srcLoss += eTotal - qSrc;
  g.totals.qSrcOut += qSrc;
}

function stepStorage(g, dt, firing, routes) {
  const s = g.store;
  // 1) 蓄热罐向各烧制中窑炉即时放出（可动用此前蓄存的热量）
  const drawWant = new Map();
  let sumDraw = 0;
  for (const k of firing) {
    const d = P_KMAX * k.fire * dt;
    drawWant.set(k.id, d);
    sumDraw += d;
  }
  const usable = Math.max(0, s.U - s.C * AMB_T);
  const drawScale = sumDraw > 1e-9 ? Math.min(1, usable / sumDraw) : 0;
  const draws = new Map();
  let totalDraw = 0;
  for (const k of firing) {
    const d = drawWant.get(k.id) * drawScale;
    draws.set(k.id, d);
    routes[k.id] = d;
    totalDraw += d;
  }
  s.U -= totalDraw;
  s.qOut += totalDraw;

  // 2) 罐体散热
  const qSL = UA_STORE * (s.T - AMB_T) * dt;
  s.U -= qSL;
  s.qLoss += qSL;
  g.totals.storeLoss += qSL;
  s.T = s.U / s.C;

  // 3) 母源向蓄热罐充电；燃料消耗按各窑取热比例归属到其批次份额
  const fueled = firing.filter((k) => k.batch && batchLotLeft(k.batch) > 1e-9);
  if (fueled.length > 0) {
    const qChgWant = P_CHARGE * dt;
    const eWant = qChgWant / ETA_SRC;
    let eTotal = 0;
    let qChg = 0;
    for (const k of fueled) {
      const weight = totalDraw > 1e-9 ? (draws.get(k.id) ?? 0) / totalDraw : 1 / fueled.length;
      const eA = eWant * weight;
      const lot = currentLot(k.batch);
      const e = Math.min(eA, lot ? lot.chemLeft : 0);
      if (e <= 1e-9) continue;
      const exhausted = consumeLot(lot, e);
      const q = ETA_SRC * e;
      k.metrics.burnChem += e;
      eTotal += e;
      qChg += q;
      if (exhausted) {
        addEvent(g, { type: 'fuel_empty', kiln: k.id, batchId: k.batch.id, text: `${k.name} 批次 ${k.batch.id} 的预留燃料已烧尽；蓄热罐存热仍可继续放热` });
      }
    }
    s.U += qChg;
    s.qChg += qChg;
    g.totals.burnChem += eTotal;
    g.totals.srcLoss += eTotal - qChg;
    g.totals.qSrcOut += qChg;
  }
  s.T = s.U / s.C;
}

function stepKiln(g, k, dt, qRoute) {
  const m = k.metrics;
  m.qRoute += qRoute;

  // 压力不同 -> draft 偏置（正压抽力略强、负压略易漏风），影响幅度保持温和
  const draft = clamp(k.damper + k.pressure / 2000, 0, 1);
  const fComb = clamp(0.3 + 0.7 * Math.min(1, draft / 0.6), 0.3, 1);
  const qIn = qRoute * fComb;
  const qCombLoss = qRoute - qIn;

  const dT = Math.max(0, k.T - AMB_T);
  const qWall = UA_WALL * dT * dt;
  const qFlue = (UA_FLUE_BASE + UA_FLUE_D * draft) * dT * dt;
  const qDoor = (k.doorOpen ? UA_DOOR_OPEN : UA_DOOR_CLOSED) * dT * dt;
  const qInf = clamp(-k.pressure / 6000, 0, UA_INF_MAX * 0.5) * dT * dt;

  let qEvap = 0;
  if (m.waterLeft > 0 && k.T > 50) {
    const zone = clamp((k.T - 50) / 70, 0, 1);
    const vent = 0.25 + 0.75 * draft;
    let evaporated = 0;
    for (const layer of k.layers) {
      for (const it of layer.items) {
        if (it.water <= 0) continue;
        const rate = EVAP_RATE * zone * vent;
        const me = Math.min(it.water, rate * dt);
        it.water -= me;
        m.waterLeft = Math.max(0, m.waterLeft - me);
        evaporated += me;
      }
    }
    qEvap = evaporated * LATENT;
  }

  k.U += qIn - (qWall + qFlue + qDoor + qInf + qEvap);
  k.T = k.U / k.C;

  m.qIn += qIn;
  m.qCombLoss += qCombLoss;
  m.qWall += qWall;
  m.qFlue += qFlue;
  m.qDoor += qDoor;
  m.qInf += qInf;
  m.qEvap += qEvap;

  if (k.T > m.peakT) m.peakT = k.T;
  m.I_min += Math.max(0, k.T - T_INT_BASE) * dt / 60;

  if (k.T >= 1050) m.dwell.fire += dt / 60;
  else if (k.T >= 600) m.dwell.heat += dt / 60;
  else if (k.T >= 200) m.dwell.pre += dt / 60;
  else if (k.T >= 40) m.dwell.dry += dt / 60;

  if (k.T > 1320 && !m.overTempWarned) {
    m.overTempWarned = true;
    addEvent(g, { type: 'overtemp', kiln: k.id, text: `${k.name} 炉温超过 1320°C，请关小火力或风门` });
  }
}

function sampleKiln(k) {
  return {
    T: +k.T.toFixed(2),
    I: +k.metrics.I_min.toFixed(2),
    peak: +k.metrics.peakT.toFixed(1),
    pressure: k.pressure,
    damper: +k.damper.toFixed(3),
    fire: +k.fire.toFixed(3),
    door: k.doorOpen,
    state: k.state,
    C: +k.C.toFixed(2),
    U: +k.U.toFixed(1),
    water: +k.metrics.waterLeft.toFixed(3),
    qIn: +k.metrics.qIn.toFixed(1),
    qRoute: +k.metrics.qRoute.toFixed(1)
  };
}

function sampleAt(g) {
  return {
    t: +g.time.toFixed(1),
    mode: g.mode,
    speed: g.speed,
    shareA: +g.shareA.toFixed(2),
    TA: sampleKiln(g.kilns.A),
    TB: sampleKiln(g.kilns.B),
    storeT: +g.store.T.toFixed(1),
    storeU: +g.store.U.toFixed(0),
    bunkerLeft: g.bunker.portions.length
  };
}

// ---------- 对账与导出 ----------

export function reconcile(g) {
  const kilns = {};
  for (const id of ['A', 'B']) {
    const k = g.kilns[id];
    const m = k.metrics;
    const losses = m.qWall + m.qFlue + m.qDoor + m.qInf + m.qEvap;
    const dU = k.U - k.U0;
    const balanceResidual = m.qIn - (dU - k.addedEnergy + losses);
    kilns[id] = {
      name: k.name,
      state: k.state,
      batchId: k.batch?.id ?? null,
      T: +k.T.toFixed(1),
      C: +k.C.toFixed(1),
      qRoute: +m.qRoute.toFixed(1),
      qIn: +m.qIn.toFixed(1),
      qCombLoss: +m.qCombLoss.toFixed(1),
      qWall: +m.qWall.toFixed(1),
      qFlue: +m.qFlue.toFixed(1),
      qDoor: +m.qDoor.toFixed(1),
      qInf: +m.qInf.toFixed(1),
      qEvap: +m.qEvap.toFixed(1),
      losses: +losses.toFixed(1),
      dU: +dU.toFixed(1),
      addedEnergy: +k.addedEnergy.toFixed(1),
      balanceResidual: +balanceResidual.toFixed(4),
      burnChem: +m.burnChem.toFixed(1),
      lotRemaining: +batchLotLeft(k.batch).toFixed(1)
    };
  }
  const storeDU = g.store.U - g.store.C * AMB_T;
  const sumQRoute = kilns.A.qRoute + kilns.B.qRoute;
  const plantResidual = g.totals.qSrcOut - (sumQRoute + storeDU + g.totals.storeLoss);
  const fuelResidual = g.totals.burnChem - (g.totals.srcLoss + g.totals.qSrcOut);

  const lots = [];
  let lotsCount = 0;
  let lotChemLeft = 0;
  let lotBurned = 0;
  for (const id of ['A', 'B']) {
    const b = g.kilns[id].batch;
    if (!b) continue;
    for (const l of b.lots) {
      lotsCount += 1;
      lotChemLeft += l.chemLeft;
      lotBurned += l.burned;
      lots.push({ batchId: b.id, kiln: id, lotId: l.id, chem0: l.chem0, burned: +l.burned.toFixed(1), left: +l.chemLeft.toFixed(1) });
    }
  }
  const inventoryResidual = g.bunkerInitial + g.supplyCount - (g.bunker.portions.length + lotsCount);

  return {
    time: g.time,
    mode: g.mode,
    mother: {
      burnChem: +g.totals.burnChem.toFixed(1),
      eta: ETA_SRC,
      srcLoss: +g.totals.srcLoss.toFixed(1),
      qSrcOut: +g.totals.qSrcOut.toFixed(1),
      fuelResidual: +fuelResidual.toFixed(4)
    },
    store: {
      C: g.store.C, T: +g.store.T.toFixed(1),
      dU: +storeDU.toFixed(1),
      qChg: +g.store.qChg.toFixed(1),
      qOut: +g.store.qOut.toFixed(1),
      qLoss: +g.store.qLoss.toFixed(1)
    },
    kilns,
    plant: {
      sumQRoute: +sumQRoute.toFixed(1),
      storeDU: +storeDU.toFixed(1),
      storeLoss: +g.totals.storeLoss.toFixed(1),
      residual: +plantResidual.toFixed(4)
    },
    inventory: {
      bunkerLeft: g.bunker.portions.length,
      bunkerInitial: g.bunkerInitial,
      supplyCount: g.supplyCount,
      lotsCount,
      lotChemLeft: +lotChemLeft.toFixed(1),
      lotBurned: +lotBurned.toFixed(1),
      residual: inventoryResidual
    },
    deliveries: g.deliveries.map((d) => ({ ...d })),
    comparisonCount: g.comparisons.length
  };
}

export function buildExport(g) {
  if (g.trace[g.trace.length - 1]?.t !== g.time) g.trace.push(sampleAt(g));
  return {
    schema: SCHEMA,
    exportedAt: new Date().toISOString(),
    scenario: g.scenario,
    scenarioName: g.scenarioName,
    inputs: {
      constants: {
        AMB_T, STEP_H, SAMPLE_DT, E_PORTION, ETA_SRC, P_SRC_MAX, P_CHARGE, P_KMAX,
        KILN_STRUCT_C, SHELF_C, DRY_ITEM_C, WET_ITEM_C, COLD_ITEM_C,
        UA_WALL, UA_FLUE_BASE, UA_FLUE_D, UA_DOOR_OPEN, UA_DOOR_CLOSED, UA_INF_MAX,
        STORE_C, UA_STORE, T_INT_BASE, T_PEAK_PASS, I_TARGET, WET_TOL,
        LATENT, EVAP_RATE, WET_WATER
      },
      mode: g.mode,
      shareA: g.shareA
    },
    samples: g.trace,
    events: g.events,
    mixChecks: [g.kilns.A, g.kilns.B].flatMap((k) => k.mixEvents.map((m) => ({ ...m, t: m.t ?? null }))),
    reconciliation: reconcile(g),
    deliveries: g.deliveries,
    comparisons: g.comparisons,
    ledger: g.ledger.slice(0, 80)
  };
}

export function fmtTime(sec) {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
}
