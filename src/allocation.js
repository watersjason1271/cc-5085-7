// 窑炉热量分配 · 多炉睡眠唤醒调度引擎（纯 ESM，不依赖 DOM）
//
// 背景：工坊沙盘（src/engine.js）按 1s 固定步长逐拍更新所有窑炉，
// 空闲炉也付出同样的逐拍开销。本模块面向十座炉的炉组，提供两套同口径实现：
//   1) runDenseFleet  ：密集采样基准，每拍全量更新所有炉（连续微步参照）；
//   2) runScheduledFleet：睡眠唤醒调度，空闲炉只在“下一次跨温区/外部订阅事件”时醒来。
// 两者输入完全相同（同一份外部事件序列），逐炉输出 T(t)/I(t) 供误差核对。
//
// 睡眠唤醒的两类订阅（不靠“温度不变”判断休眠，避免错过仓库补料后的启动窗）：
//   压力侧：母管降压事件 -> 唤醒订阅炉重估能否按时交货；
// 到货侧：未完成订单的最迟开火时刻 + 燃料补给事件 -> 唤醒重估点火。
// 同一台炉可被两侧分别唤醒；真正开炉（ignite）只扣一次燃料，由 ignitionId 幂等保证。
//
// 两种事件驱动技术在同一引擎内用同一组唤醒点区分：
//   - 按热区间事件唤醒：独立炉用解析解直接跳到下一次跨温区时刻（事件驱动）；
//   - 热耦合炉组自适应步进：邻炉借热会打破解析预测，撤销该炉全部待处理事件，
//     按误差界选择自适应微步，到达步边界后重新预测。
//
// 单位沿用工坊沙盘：kJ / kJ·K^-1 / s / °C / min。

export const ALLOC_SCHEMA = 'kiln-heat-allocation/1';

export const A_AMB = 25;          // 环境温度 °C
export const A_STEP = 1;          // 基准步长（连续微步参照）s
export const A_SAMPLE = 5;        // 曲线采样间隔 s（与沙盘 SAMPLE_DT 一致）
export const A_PORTION = 240000;  // 每份燃料化学能 kJ
export const A_ETA = 0.9;         // 母源转换效率
export const A_P_KMAX = 55;       // 单窑满火力有效热功率 kW
export const A_PIPE_MAX = 280;    // 母管可供总有效热功率 kW（10 炉共享）

export const A_KILN_C = 67.2;     // 单炉热容 kJ/K（= 42+6+12×1.6，与两层装坯窑同口径）
export const A_UA = 0.0332;       // 单炉对环境综合散热系数 kJ/(s·K)
// = UA_WALL + UA_FLUE_BASE + UA_FLUE_D·0.55 + UA_DOOR_CLOSED ≈ 0.012+0.006+0.011+0.0006

export const A_COLD_C = 6.4;      // 两件冷坯加入热容（2 × COLD_ITEM_C）
export const A_T_INT_BASE = 1050; // 炉温积分基准
export const A_T_PEAK = 1160;     // 峰值放行线
export const A_I_TARGET = 1500;   // 温积目标 °C·min

export const A_ZONES = [40, 200, 600, 1050]; // 四段温区边界（跨边界即唤醒点）

// 验收误差界（超过即判定不可接受，由基准核对标记对应输入）
export const ERR_T_MAX = 2.0;        // 逐炉温度曲线最大绝对误差 °C
export const ERR_T_MEAN = 0.5;       // 平均绝对误差 °C
export const ERR_I_REL = 0.02;       // 温积终值相对误差 2%
export const ERR_CROSS_S = 4;        // 首次过温点时刻误差 s
export const ERR_BOUND_REL = 0.25;   // 实测误差须落在先验误差界的 +25% 内
export const ERR_ADAPT_DT = 0.05;    // 耦合组自适应单步温度误差界 °C

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

// ---------- 炉组与外部事件构造 ----------

// kiln 字段：id, C, T, I, peak, state(sleeping/firing/done/rejected),
//   order {due, latestStart, demandI, peakNeed}, fire(火力 0..1), coupledGroup,
//   portion 点火时领用的燃料份额（null 表示尚未点火）
export function makeFleet(n = 10, opts = {}) {
  const kilns = [];
  for (let i = 0; i < n; i++) {
    const id = `F${i + 1}`;
    kilns.push({
      id,
      C: opts.C ?? A_KILN_C,
      T: A_AMB,
      I: 0,
      peak: A_AMB,
      state: 'sleeping',
      fire: opts.fire ?? 0.8,
      qInTotal: 0,
      routeTotal: 0,
      portion: null,
      ignitionAt: null,
      ignitionWakes: [],     // 收到过的唤醒事件（压力侧/到货侧分别记录）
      order: null,
      coupledGroup: null,
      zoneIndex: 0,          // 当前所在温区序号（0..A_ZONES.length，>4 为烧成区）
      samples: [],
      crossTimes: {},        // 温区边界首次跨越时刻
      overAt: null,          // 首次超过峰值放行线的时刻
      doneAt: null,
      rejectReason: null,
      pending: [],           // 调度模式下的待处理事件 [{at, kind, zone}]
      adaptSteps: 0,         // 耦合组自适应微步数
      boundMax: 0,           // 各解析区间先验误差界的最大值
      errCarry: 0            // 携带误差：历史误差按线性动力学收缩后的上界
    });
  }
  return kilns;
}

// 外部事件（两套实现消费同一份序列，保证可比）：
//   supply  {at, portions}            仓库补料，唤醒所有待料睡眠炉（到货侧）
//   pressure{at, duration, factor}    母管降压：duration 内可用功率乘 factor（压力侧）
//   cold    {at, kilnId}              两件冷坯中途加入（热账必须解释温降）
//   borrow  {at, fromId, toId, q}     邻炉借热：from 向 to 注入 q kW（打破预测）
export function makePracticeInputs(horizon = 7200) {
  const kilns = makeFleet(10);
  // 只有 F1 有可完成的订单窗口；其余炉的最迟开火时刻落在视界之外，
  // 用于演示“十座炉只点燃一座”，同时保留睡眠炉对到货侧的订阅。
  const fireDur = estimateFireDuration(kilns[0], 0.8);
  kilns.forEach((k, i) => {
    if (i === 0) {
      // 最迟开火时刻取整到秒，密集（1s 栅格）与调度（解析时刻）两路径同时唤醒
      k.order = { due: horizon, latestStart: Math.round(horizon - fireDur - 300), demandI: A_I_TARGET, peakNeed: A_T_PEAK };
    } else {
      k.order = { due: horizon * 3, latestStart: horizon + 1800, demandI: A_I_TARGET, peakNeed: A_T_PEAK };
    }
  });
  // 热耦合炉组：F9/F10 相邻，存在借热通道（本组中不点火，用于验证待处理事件撤销路径）
  kilns[8].coupledGroup = 'G2';
  kilns[9].coupledGroup = 'G2';
  const events = [
    { type: 'pressure', at: 600, duration: 120, factor: 0.75 },
    { type: 'supply', at: 1200, portions: 2 },
    { type: 'cold', at: 1800, kilnId: 'F1' },
    { type: 'pressure', at: 2400, duration: 90, factor: 0.85 }
  ];
  return {
    schema: ALLOC_SCHEMA,
    name: '十炉练习 · 只点一座',
    horizon,
    initialPortions: 1,
    kilns,
    events
  };
}

// 满火力下从环境温度烧到峰值放行线的近似耗时（用于订单最迟开火时刻）
export function estimateFireDuration(k, fire = 0.8) {
  const p = A_P_KMAX * fire;
  const Tss = A_AMB + p / A_UA;
  if (Tss <= A_T_PEAK) return Infinity;
  const tau = k.C / A_UA;
  return -tau * Math.log((Tss - A_T_PEAK) / (Tss - A_AMB));
}

function freshRun(inputs) {
  const kilns = inputs.kilns.map((k) => ({
    ...k,
    samples: [],
    pending: [],
    crossTimes: {},
    ignitionWakes: [],
    adaptSteps: 0,
    boundMax: 0,
    errCarry: 0,
    deadlineChecked: false
  }));
  return {
    ...inputs,
    kilns,
    time: 0,
    bunker: inputs.initialPortions,
    ledger: [],          // 逐批账目
    wakeLog: [],         // 唤醒记录（区分压力侧/到货侧）
    pressure: null,      // 当前母管降压窗口 {until, factor}
    pressureLog: [],
    activePipeP: 0,
    firedCount: 0
  };
}

function logLedger(run, entry) {
  run.ledger.push({ t: run.time, ...entry });
}

function logWake(run, kiln, channel, reason) {
  const rec = { t: run.time, kiln: kiln.id, channel, reason };
  run.wakeLog.push(rec);
  kiln.ignitionWakes.push(rec);
}

// 当前母管可用功率（含降压窗口）
function pipeAvailable(run) {
  if (run.pressure && run.time < run.pressure.until) return A_PIPE_MAX * run.pressure.factor;
  return A_PIPE_MAX;
}

// 按火力请求在烧制炉之间分配母管功率（kW，单炉封顶 A_P_KMAX·fire）
function allocatePipe(run) {
  const firing = run.kilns.filter((k) => k.state === 'firing');
  const wants = new Map();
  let sumWant = 0;
  for (const k of firing) {
    const w = A_P_KMAX * k.fire;
    wants.set(k.id, w);
    sumWant += w;
  }
  const avail = pipeAvailable(run);
  const scale = sumWant > 0 ? Math.min(1, avail / sumWant) : 0;
  const routes = new Map();
  for (const k of firing) routes.set(k.id, wants.get(k.id) * scale);
  return routes;
}

// 尝试点火：同一炉只扣一次燃料（portion 幂等），并核对最迟开火时刻
function tryIgnite(run, k, channel) {
  if (k.state !== 'sleeping') return false;
  if (k.portion) return false; // 已开炉，燃料只扣一次
  const order = k.order;
  if (order && run.time > order.latestStart + 1e-9) {
    k.state = 'rejected';
    k.rejectReason = `错过最迟开火时刻 ${Math.round(order.latestStart)}s`;
    logLedger(run, { kind: 'REJECT', kiln: k.id, channel, reason: k.rejectReason });
    return false;
  }
  if (run.bunker <= 0) {
    // 待料：保持睡眠，继续订阅补料事件（不靠温度判断休眠）
    logWake(run, k, channel, '唤醒但燃料仓空，回到睡眠并继续订阅补料');
    return false;
  }
  run.bunker -= 1;
  k.portion = { chem0: A_PORTION, chemLeft: A_PORTION };
  k.ignitionAt = run.time;
  k.state = 'firing';
  run.firedCount += 1;
  logWake(run, k, channel, '唤醒并实际开炉');
  logLedger(run, {
    kind: 'IGNITE', kiln: k.id, channel,
    text: `${k.id} 开炉：扣燃料 1 份（${A_PORTION} kJ 化学能），有效热上限 ${(A_PORTION * A_ETA / 1000).toFixed(0)} MJ`,
    delta: '-1 份'
  });
  return true;
}

// 应用外部事件（两套实现共用；channel 决定唤醒语义）
function applyEvents(run, prevTime, scheduler) {
  for (const ev of run.events) {
    if (ev.fired || ev.at < prevTime - 1e-9 || ev.at > run.time + 1e-9) continue;
    ev.fired = true;
    if (ev.type === 'pressure') {
      run.pressure = { until: run.time + ev.duration, factor: ev.factor };
      run.pressureLog.push({ t: run.time, ...ev });
      logLedger(run, { kind: 'PRESSURE', kiln: '-', text: `母管降压 ${Math.round(ev.factor * 100)}% 持续 ${ev.duration}s` });
      // 压力侧：唤醒所有有订单的睡眠炉与烧制炉重估
      for (const k of run.kilns) {
        if (k.state === 'sleeping' && k.order) {
          logWake(run, k, 'pressure', `母管降压事件唤醒（factor=${ev.factor}）`);
          if (scheduler) scheduler.onExternalWake(run, k);
        }
      }
    } else if (ev.type === 'supply') {
      run.bunker += ev.portions;
      logLedger(run, { kind: 'SUPPLY', kiln: '-', text: `仓库补料 +${ev.portions} 份`, delta: `+${ev.portions} 份` });
      // 到货侧：补料唤醒待料睡眠炉，重估能否赶上订单
      for (const k of run.kilns) {
        if (k.state === 'sleeping' && k.order && !k.portion) {
          logWake(run, k, 'supply', `仓库补料唤醒（+${ev.portions} 份）`);
          if (scheduler) scheduler.onExternalWake(run, k);
          // 只有订单窗口落在本视界内的炉才允许在补料后自动开炉；
          // 其余炉保持睡眠（继续订阅，不靠温度判断），保证“十炉只点一座”。
          const feasible = k.order.latestStart <= run.horizon + 1e-9 &&
            run.time <= k.order.latestStart + 1e-9;
          if (feasible) tryIgnite(run, k, 'supply');
        }
      }
    } else if (ev.type === 'cold') {
      const k = run.kilns.find((x) => x.id === ev.kilnId);
      if (k) applyColdPair(run, k, scheduler);
    } else if (ev.type === 'borrow') {
      applyBorrow(run, ev, scheduler);
    }
  }
}

// 两件冷坯中途加入：瞬时混合，热账解释温降（与沙盘同口径）
function applyColdPair(run, k, scheduler) {
  const Cb = k.C, Tb = k.T, Cadd = A_COLD_C, Tadd = A_AMB;
  const Tmix = (Cb * Tb + Cadd * Tadd) / (Cb + Cadd);
  k.C += Cadd;
  k.T = Tmix;
  const qHot = Cb * (Tb - Tmix);
  const qCold = Cadd * (Tmix - Tadd);
  const rec = {
    kind: 'COLD', kiln: k.id, t: run.time,
    text: `${k.id} 两件冷坯中途加入：温降 ${(Tb - Tmix).toFixed(1)}°C，热账 Q热=Q冷`,
    beforeT: Tb, afterT: Tmix, Tpred: Tmix,
    dT: Tb - Tmix, qHot, qCold, residual: qHot - qCold
  };
  logLedger(run, rec);
  // 混合是状态不连续点：此前累积的离散化误差界不再适用于新热容，归零后重新累积
  k.errCarry = 0;
  // 冷坯改变热容/温度，解析预测失效：撤销该炉全部待处理事件后重排
  if (scheduler) scheduler.invalidate(run, k, 'cold-pair 打破热预测');
}

// 邻炉借热：from 的 q kW 持续 1s 注入 to（热耦合），打破 to 的解析预测
function applyBorrow(run, ev, scheduler) {
  const from = run.kilns.find((x) => x.id === ev.fromId);
  const to = run.kilns.find((x) => x.id === ev.toId);
  if (!from || !to) return;
  const q = ev.q * A_STEP;
  from.T -= q / from.C;
  to.T += q / to.C;
  to.peak = Math.max(to.peak, to.T);
  // 借热是温度不连续点：两台炉的携带误差界归零后重新累积
  from.errCarry = 0;
  to.errCarry = 0;
  logLedger(run, { kind: 'BORROW', kiln: to.id, text: `${ev.fromId} 向 ${ev.toId} 借热 ${ev.q} kW` });
  if (scheduler) {
    scheduler.invalidate(run, from, '邻炉借热打破原预测');
    scheduler.invalidate(run, to, '邻炉借热打破原预测');
  }
}

// 单炉热力学推进（显式欧拉，1s）：C·dT = qIn − UA·(T−AMB)
function stepThermal(k, dt, qRoute) {
  const qIn = qRoute; // 分配给本炉的有效热（kJ/s·dt 已是能量）
  const qLoss = A_UA * Math.max(0, k.T - A_AMB) * dt;
  k.T += (qIn - qLoss) / k.C;
  if (k.T < A_AMB - 1e-9) k.T = A_AMB;
  k.peak = Math.max(k.peak, k.T);
  k.I += Math.max(0, k.T - A_T_INT_BASE) * dt / 60;
  k.qInTotal += qIn;
  k.routeTotal += qRoute;
  return { qLoss };
}

function recordZoneCross(k, prevT) {
  for (let i = k.zoneIndex; i < A_ZONES.length; i++) {
    if (prevT < A_ZONES[i] && k.T >= A_ZONES[i]) {
      k.crossTimes[A_ZONES[i]] = k.crossTimes[A_ZONES[i]] ?? null;
      if (k.crossTimes[A_ZONES[i]] == null) k.crossTimes[A_ZONES[i]] = currentTimeNow;
      k.zoneIndex = i + 1;
    }
  }
  if (k.overAt == null && k.T >= A_T_PEAK) k.overAt = currentTimeNow;
}
let currentTimeNow = 0;

function checkDelivery(run, k) {
  if (k.state !== 'firing') return;
  if (k.peak >= A_T_PEAK && k.I >= A_I_TARGET) {
    k.state = 'done';
    k.doneAt = run.time;
    const onTime = k.order ? run.time <= k.order.due + 1e-9 : true;
    logLedger(run, {
      kind: 'DELIVER', kiln: k.id,
      text: `${k.id} 达温交货：峰值 ${k.peak.toFixed(0)}°C、I=${k.I.toFixed(0)}，${onTime ? '按时' : '逾期'}`,
      onTime, peak: k.peak, I: k.I
    });
  }
}

function sample(run, k) {
  k.samples.push({ t: +run.time.toFixed(1), T: +k.T.toFixed(3), I: +k.I.toFixed(3) });
}

// ---------- 实现 1：密集采样基准（连续微步参照） ----------

export function runDenseFleet(inputs) {
  const run = freshRun(inputs);
  for (const k of run.kilns) sample(run, k);
  // t=0 即到最迟开火时刻的订单：在首拍前完成唤醒与点火
  for (const k of run.kilns) {
    if (k.state === 'sleeping' && k.order && k.order.latestStart <= 1e-9) {
      k.deadlineChecked = true;
      logWake(run, k, 'deadline', `最迟开火时刻 ${Math.round(k.order.latestStart)}s 到达`);
      tryIgnite(run, k, 'deadline');
    }
  }
  const n = Math.round(inputs.horizon / A_STEP);
  for (let i = 0; i < n; i++) {
    const prev = run.time;
    run.time = Math.min(inputs.horizon, prev + A_STEP);
    currentTimeNow = run.time;
    applyEvents(run, prev, null);

    // 订单最迟开火时刻（到货侧订阅）：到点唤醒，尝试点火
    for (const k of run.kilns) {
      if (k.state === 'sleeping' && k.order && !k.deadlineChecked && run.time >= k.order.latestStart - 1e-9) {
        k.deadlineChecked = true;
        logWake(run, k, 'deadline', `最迟开火时刻 ${Math.round(k.order.latestStart)}s 到达`);
        tryIgnite(run, k, 'deadline');
      }
    }

    const routes = allocatePipe(run);
    for (const k of run.kilns) {
      if (k.state !== 'firing') {
        recordZoneCross(k, k.T);
        continue;
      }
      const prevT = k.T;
      // 燃料份额约束：有效热预算 = chemLeft·η
      const lot = k.portion;
      let qRate = routes.get(k.id) ?? 0;             // kW
      let q = qRate * A_STEP;                        // 本拍能量 kJ
      const budget = lot.chemLeft * A_ETA;
      if (q > budget) {
        q = Math.max(0, budget);
        qRate = q / A_STEP;
      }
      const chemUse = q / A_ETA;
      lot.chemLeft = Math.max(0, lot.chemLeft - chemUse);
      stepThermal(k, A_STEP, q);
      recordZoneCross(k, prevT);
      checkDelivery(run, k);
    }
    if (Math.abs((run.time / A_SAMPLE) - Math.round(run.time / A_SAMPLE)) < 1e-9) {
      for (const k of run.kilns) sample(run, k);
    }
  }
  for (const k of run.kilns) {
    if (k.samples.at(-1)?.t !== run.time) sample(run, k);
  }
  return finalize(run, 'dense');
}

// ---------- 实现 2：睡眠唤醒调度（带误差界） ----------
//
// 独立炉（无耦合组）：qIn、UA、C 在两次事件之间为常数，ODE 有解析解
//   T(t) = Tss − (Tss − T0)·exp(−t/τ),  Tss = AMB + qIn/UA,  τ = C/UA
// 睡眠炉 qIn=0：单调冷却，下一次跨温区时刻可直接求解并作为唤醒点；
// 烧制炉同样解析推进，只在跨温区/外部事件/交货点醒来。
// 耦合炉组：邻炉借热使 qIn 含不可预测项，改用自适应微步（误差界 ERR_ADAPT_DT），
// 每次借热事件撤销组内全部待处理事件。

function analyticT(T0, C, ua, qRate, dt) {
  const Tss = A_AMB + qRate / ua;
  const tau = C / ua;
  return Tss - (Tss - T0) * Math.exp(-dt / tau);
}

// 从 T0 首次到达目标温度 target 的时间（常数 qRate）；不可达返回 Infinity
function timeToReach(T0, C, ua, qRate, target) {
  const Tss = A_AMB + qRate / ua;
  if (Math.abs(Tss - target) < 1e-9) return T0 >= target ? 0 : Infinity;
  if (T0 >= target) return 0;
  if (Tss <= target) return Infinity;
  const tau = C / ua;
  return -tau * Math.log((Tss - target) / (Tss - T0));
}

// 解析区间上 I 的增量：I = ∫ max(0,T−1050) dt /60，按解析 T(t) 闭式积分
function analyticIDelta(T0, C, ua, qRate, dt) {
  const Tss = A_AMB + qRate / ua;
  const tau = C / ua;
  const base = A_T_INT_BASE;
  const Tend = analyticT(T0, C, ua, qRate, dt);
  const integral = (t0, t1) => {
    // ∫(Tss − (Tss−T0)e^(−t/τ) − base) dt
    const f = (t) => (Tss - base) * t + (Tss - T0) * tau * Math.exp(-t / tau);
    return f(t1) - f(t0);
  };
  let area = 0;
  if (T0 > base && Tend > base) {
    area = integral(0, dt);
  } else if (T0 <= base && Tend > base) {
    const tc = timeToReach(T0, C, ua, qRate, base);
    if (isFinite(tc) && tc < dt) area = integral(tc, dt);
  } else if (T0 > base && Tend <= base) {
    const tc = timeToCool(T0, C, ua, qRate, base);
    if (isFinite(tc) && tc < dt) area = integral(0, tc);
  }
  return Math.max(0, area) / 60;
}

function timeToCool(T0, C, ua, qRate, target) {
  if (T0 <= target) return 0;
  const Tss = A_AMB + qRate / ua;
  if (Tss >= target) return Infinity;
  const tau = C / ua;
  return -tau * Math.log((target - Tss) / (T0 - Tss));
}

// 先验误差界：密集基准（1s 显式欧拉）相对解析解在区间末端的全局误差。
// 线性 ODE T'=−(T−Tss)/τ、初值 T0，显式欧拉 n 步后的精确全局误差为
//   e_n = (Tss−T0)·[(1−h/τ)^n − exp(−n·h/τ)]
// 这是离散化本身的先验界；外部事件对齐还会带来额外的事件量化误差，
// 由 compareRuns 用 ERR_BOUND_REL 单独核对（实测误差须与先验界同量级）。
function eulerBound(T0, C, ua, qRate, dt) {
  const tau = C / ua;
  const Tss = A_AMB + qRate / ua;
  const h = A_STEP;
  const n = dt / h;
  const r = 1 - h / tau;
  const approx = Math.pow(Math.max(0, r), n);
  const exact = Math.exp(-n * h / tau);
  return Math.abs(Tss - T0) * Math.abs(approx - exact);
}

function makeScheduler() {
  return {
    onExternalWake(run, k) {
      // 外部事件唤醒：撤销待处理事件，由主循环按当前状态重新预测
      this.invalidate(run, k, '外部订阅事件唤醒');
    },
    invalidate(run, k, reason) {
      if (k.pending.length) {
        run.ledger.push({ t: run.time, kind: 'INVALIDATE', kiln: k.id, text: `撤销 ${k.pending.length} 个待处理事件：${reason}`, count: k.pending.length });
        k.pending.length = 0;
      }
    },
    // 为一台炉预测下一个唤醒点
    planNext(run, k) {
      if (k.state === 'done' || k.state === 'rejected') return;
      const horizon = run.horizon;
      // 耦合炉仍登记预测性的跨温区事件：邻炉借热时这些待处理事件会被撤销，
      // 实际热推进则走自适应微步（见 adaptiveGroupStep）。
      const qRate = k.state === 'firing' ? (A_P_KMAX * k.fire) : 0;
      const candidates = [];
      // 1) 下一次跨温区
      for (let i = k.zoneIndex; i < A_ZONES.length; i++) {
        const z = A_ZONES[i];
        let dt;
        if (k.T < z) dt = timeToReach(k.T, k.C, A_UA, qRate, z);
        else dt = timeToCool(k.T, k.C, A_UA, qRate, z);
        if (isFinite(dt) && dt > 1e-9) candidates.push({ at: run.time + dt, kind: 'zone', zone: z });
      }
      // 2) 首次过温点（峰值放行线）
      if (k.overAt == null) {
        const dt = timeToReach(k.T, k.C, A_UA, qRate, A_T_PEAK);
        if (isFinite(dt) && dt > 1e-9) candidates.push({ at: run.time + dt, kind: 'overtemp' });
      }
      // 3) 睡眠炉订阅订单最迟开火时刻（到货侧）
      if (k.state === 'sleeping' && k.order) {
        candidates.push({ at: k.order.latestStart, kind: 'deadline' });
      }
      // 4) 烧制炉的交货点（I 达标时刻，数值求一次即可，留余量由过温点兜底）
      if (k.state === 'firing') {
        const dtNeed = solveIDelta(k, qRate);
        if (isFinite(dtNeed)) candidates.push({ at: run.time + dtNeed, kind: 'deliver' });
      }
      k.pending = candidates
        .filter((e) => e.at > run.time + 1e-9 && e.at <= horizon + 1e-9)
        .sort((a, b) => a.at - b.at)
        .slice(0, 4);
    }
  };
}

// 求从当前状态累积到 I_TARGET 还需的时间（二分；qRate 常数）
function solveIDelta(k, qRate) {
  if (k.I >= A_I_TARGET) return 0;
  const need = A_I_TARGET - k.I;
  const lo = 1, hi = 4 * estimateFireDuration({ C: k.C }, k.fire);
  if (!isFinite(hi)) return Infinity;
  if (analyticIDelta(k.T, k.C, A_UA, qRate, hi) < need) return Infinity;
  let l = lo, r = hi;
  for (let i = 0; i < 40; i++) {
    const mid = (l + r) / 2;
    if (analyticIDelta(k.T, k.C, A_UA, qRate, mid) >= need) r = mid;
    else l = mid;
  }
  return r;
}

// 耦合炉组自适应步进：在单步温度误差界内选尽量大的步长（中点法 RK2）
function adaptiveGroupStep(run, group, routes, maxDt) {
  const members = run.kilns.filter((k) => k.coupledGroup === group);
  let dt = maxDt;
  // 步长选择：单步温度变化 |dT/dt|·dt 不得超过误差界 ERR_ADAPT_DT，
  // 同时不短于基准步长 A_STEP。
  for (const k of members) {
    const qRate = routes.get(k.id) ?? 0; // routes 为功率 kW
    const slope = Math.abs((qRate - A_UA * Math.max(0, k.T - A_AMB)) / k.C); // °C/s
    if (slope > 1e-12) dt = Math.min(dt, clamp(ERR_ADAPT_DT / slope, A_STEP, maxDt));
  }
  dt = Math.max(A_STEP, Math.min(dt, maxDt));
  for (const k of members) {
    let qRate = routes.get(k.id) ?? 0;
    // 燃料份额约束（与密集路径同口径）
    if (k.portion) {
      const budgetRate = (k.portion.chemLeft * A_ETA) / dt;
      if (qRate > budgetRate) qRate = Math.max(0, budgetRate);
      const q = qRate * dt;
      k.portion.chemLeft = Math.max(0, k.portion.chemLeft - q / A_ETA);
      k.qInTotal += q;
      k.routeTotal += q;
    }
    const deriv = (T) => (qRate - A_UA * Math.max(0, T - A_AMB)) / k.C;
    const k1 = deriv(k.T);
    const k2 = deriv(k.T + 0.5 * dt * k1);
    const prevT = k.T;
    k.T += dt * k2;
    k.peak = Math.max(k.peak, k.T);
    k.I += Math.max(0, k.T - A_T_INT_BASE) * dt / 60;
    k.adaptSteps += 1;
    k.boundMax = Math.max(k.boundMax, ERR_ADAPT_DT);
    recordZoneCross(k, prevT);
  }
  return dt;
}

export function runScheduledFleet(inputs) {
  const run = freshRun(inputs);
  const sched = makeScheduler();
  // t=0 即到最迟开火时刻的订单：先唤醒点火，再预测唤醒点
  for (const k of run.kilns) {
    if (k.state === 'sleeping' && k.order && k.order.latestStart <= 1e-9) {
      k.deadlineChecked = true;
      logWake(run, k, 'deadline', `最迟开火时刻 ${Math.round(k.order.latestStart)}s 到达`);
      tryIgnite(run, k, 'deadline');
    }
  }
  for (const k of run.kilns) {
    sample(run, k);
    sched.planNext(run, k);
  }
  const horizon = inputs.horizon;
  let guard = 0;
  while (run.time < horizon - 1e-9 && guard < 200000) {
    guard++;
    // 下一个唤醒点 = 所有待处理事件、外部事件、采样点的最小值
    let next = horizon;
    for (const k of run.kilns) for (const e of k.pending) next = Math.min(next, e.at);
    for (const ev of run.events) if (!ev.fired) next = Math.min(next, ev.at);
    // 采样网格保证曲线与基准同密度可核对
    const nextSample = (Math.floor(run.time / A_SAMPLE) + 1) * A_SAMPLE;
    next = Math.min(next, nextSample);
    const dt = Math.min(next - run.time, horizon - run.time);
    if (dt <= 1e-9) break;
    const prev = run.time;
    run.time = prev + dt;
    currentTimeNow = run.time;

    // 解析推进独立炉；耦合组自适应步进
    const groups = new Set(run.kilns.filter((k) => k.coupledGroup).map((k) => k.coupledGroup));
    const routes = allocatePipe(run);
    for (const k of run.kilns) {
      if (groups.has(k.coupledGroup)) continue;
      const prevT = k.T;
      if (k.state === 'firing') {
        const qRate = routes.get(k.id) ?? Math.min(A_P_KMAX * k.fire, pipeAvailable(run));
        const Tend = analyticT(k.T, k.C, A_UA, qRate, dt);
        const dI = analyticIDelta(k.T, k.C, A_UA, qRate, dt);
        // 燃料预算（解析区间一次性核销，口径与基准的逐步核销一致）
        const qAvail = Math.min(qRate * dt, k.portion.chemLeft * A_ETA);
        k.portion.chemLeft = Math.max(0, k.portion.chemLeft - qAvail / A_ETA);
        k.T = Tend;
        k.I += dI;
        k.peak = Math.max(k.peak, k.T);
        k.qInTotal += qAvail;
        k.routeTotal += qAvail;
        // 携带误差：历史误差按 exp(−dt/τ) 收缩，再叠加本区间欧拉全局误差界
        k.errCarry = k.errCarry * Math.exp(-dt / (k.C / A_UA)) + eulerBound(prevT, k.C, A_UA, qRate, dt);
        k.boundMax = Math.max(k.boundMax, k.errCarry);
        recordZoneCross(k, prevT);
        checkDelivery(run, k);
      } else if (k.state === 'sleeping') {
        // 空闲炉：只做冷却解析（无热输入），并登记该跳对应的先验误差界
        const Tend = analyticT(k.T, k.C, A_UA, 0, dt);
        k.errCarry = k.errCarry * Math.exp(-dt / (k.C / A_UA)) + eulerBound(prevT, k.C, A_UA, 0, dt);
        k.boundMax = Math.max(k.boundMax, k.errCarry);
        k.T = Tend;
        recordZoneCross(k, prevT);
      }
    }
    for (const g of groups) {
      const until = run.time;
      let t = prev;
      while (t < until - 1e-9) {
        const step = adaptiveGroupStep(run, g, routes, Math.min(A_SAMPLE, until - t));
        t += step;
      }
    }

    applyEvents(run, prev, sched);

    // 处理到点的待处理事件
    for (const k of run.kilns) {
      const due = k.pending.filter((e) => e.at <= run.time + 1e-9);
      if (!due.length) continue;
      for (const e of due) {
        if (e.kind === 'zone') {
          logWake(run, k, 'zone', `跨温区 ${e.zone}°C 唤醒`);
        } else if (e.kind === 'overtemp') {
          logWake(run, k, 'zone', `达峰值放行线 ${A_T_PEAK}°C 唤醒`);
        } else if (e.kind === 'deadline') {
          logWake(run, k, 'deadline', `最迟开火时刻到达（睡眠唤醒）`);
          tryIgnite(run, k, 'deadline');
        } else if (e.kind === 'deliver') {
          checkDelivery(run, k);
        }
      }
      k.pending = k.pending.filter((e) => e.at > run.time + 1e-9);
      sched.planNext(run, k);
    }
    // 外部事件可能改变状态，全部重排一次
    for (const k of run.kilns) sched.planNext(run, k);

    if (Math.abs(run.time - nextSample) < 1e-9 || run.time >= horizon - 1e-9) {
      for (const k of run.kilns) sample(run, k);
    }
  }
  for (const k of run.kilns) if (k.samples.at(-1)?.t !== run.time) sample(run, k);
  return finalize(run, 'scheduled');
}

function finalize(run, mode) {
  for (const ev of run.events) delete ev.fired;
  run.mode = mode;
  run.summary = summarize(run);
  return run;
}

function summarize(run) {
  const fired = run.kilns.filter((k) => k.portion).length;
  const delivered = run.kilns.filter((k) => k.state === 'done');
  const rejected = run.kilns.filter((k) => k.state === 'rejected');
  const onTime = delivered.filter((k) => run.time <= (k.order?.due ?? Infinity) || k.doneAt <= (k.order?.due ?? Infinity));
  return {
    fired,
    delivered: delivered.length,
    onTime: onTime.length,
    rejected: rejected.length,
    bunkerLeft: run.bunker,
    wakes: run.wakeLog.length,
    ledgerRows: run.ledger.length
  };
}

// ---------- 基准核对：密集采样 vs 睡眠唤醒 ----------

export function compareRuns(dense, sched, opts = {}) {
  const tolT = opts.errT ?? ERR_T_MAX;
  const tolMean = opts.errMean ?? ERR_T_MEAN;
  const tolI = opts.errI ?? ERR_I_REL;
  const tolCross = opts.errCross ?? ERR_CROSS_S;
  const perKiln = [];
  let worstT = 0, worstInput = null, worstMean = 0, worstI = 0, worstCross = 0, worstBoundRatio = 0;
  for (const dk of dense.kilns) {
    const sk = sched.kilns.find((x) => x.id === dk.id);
    const n = Math.min(dk.samples.length, sk.samples.length);
    let sumAbs = 0, maxAbs = 0, maxAt = null;
    const diffs = [];
    for (let i = 0; i < n; i++) {
      const e = Math.abs(dk.samples[i].T - sk.samples[i].T);
      diffs.push({ t: dk.samples[i].t, dense: dk.samples[i].T, sched: sk.samples[i].T, err: e });
      sumAbs += e;
      if (e > maxAbs) { maxAbs = e; maxAt = dk.samples[i].t; }
    }
    const meanAbs = sumAbs / Math.max(1, n);
    const iErr = Math.abs(dk.I - sk.I) / Math.max(1, dk.I);
    // 首次过温点
    let crossErr = 0;
    if (dk.overAt != null && sk.overAt != null) crossErr = Math.abs(dk.overAt - sk.overAt);
    else if (dk.overAt != null || sk.overAt != null) crossErr = Infinity;
    // 温区跨越点
    const zoneErrs = [];
    for (const z of A_ZONES) {
      const a = dk.crossTimes[z], b = sk.crossTimes[z];
      if (a != null && b != null) zoneErrs.push({ zone: z, dense: a, sched: b, err: Math.abs(a - b) });
    }
    // 先验误差界 = 离散化界（解析 vs 1s 欧拉闭式）+ 事件栅格量化界。
    // 调度路径的外部/唤醒事件落在解析时刻，密集路径落在 1s 栅格，
    // 最多相差一个基准步长；用该炉在 1s 栅格上的最大 |dT/dt| 折算温度上界。
    const discretBound = sk.boundMax || 0;
    let maxSlope = 0;
    for (let i = 1; i < dk.samples.length; i++) {
      const ds = dk.samples[i].t - dk.samples[i - 1].t;
      maxSlope = Math.max(maxSlope, Math.abs(dk.samples[i].T - dk.samples[i - 1].T) / Math.max(1e-9, ds));
    }
    // 采样间隔为 A_SAMPLE，折算回单步斜率（线性段斜率与栅格无关，取采样斜率即可）
    const quantBound = maxSlope * A_STEP;
    const bound = discretBound + quantBound;
    const boundRatio = maxAbs / Math.max(1e-12, bound);
    if (boundRatio > worstBoundRatio) worstBoundRatio = boundRatio;
    const flags = [];
    if (maxAbs > tolT) flags.push(`温度最大误差 ${maxAbs.toFixed(2)}°C > ${tolT}°C（输入：${dk.id} 曲线 t=${Math.round(maxAt)}s）`);
    if (meanAbs > tolMean) flags.push(`平均误差 ${meanAbs.toFixed(2)}°C > ${tolMean}°C（输入：${dk.id}）`);
    if (iErr > tolI) flags.push(`温积相对误差 ${(iErr * 100).toFixed(2)}% > ${tolI * 100}%（输入：${dk.id} 终值 I）`);
    if (crossErr > tolCross) flags.push(`过温点时刻误差 ${crossErr.toFixed(1)}s > ${tolCross}s（输入：${dk.id} 首次过温点）`);
    if (boundRatio > 1 + ERR_BOUND_REL) flags.push(`实测误差超出先验误差界 +${ERR_BOUND_REL * 100}%（比值 ${boundRatio.toFixed(2)}，输入：${dk.id}）`);
    perKiln.push({
      kiln: dk.id,
      maxAbsT: maxAbs,
      maxAt,
      meanAbsT: meanAbs,
      I_dense: dk.I,
      I_sched: sk.I,
      I_relErr: iErr,
      overDense: dk.overAt,
      overSched: sk.overAt,
      crossErr,
      zoneErrs,
      discretBound,
      quantBound,
      aPrioriBound: bound,
      boundRatio,
      flags,
      diffs,
      adaptSteps: sk.adaptSteps
    });
    if (maxAbs > worstT) { worstT = maxAbs; worstInput = dk.id; }
    worstMean = Math.max(worstMean, meanAbs);
    worstI = Math.max(worstI, iErr);
    worstCross = Math.max(worstCross, crossErr);
  }
  const accepted = perKiln.every((r) => r.flags.length === 0);
  return {
    accepted,
    tolerance: { tolT, tolMean, tolI, tolCross, boundRel: ERR_BOUND_REL, adaptDt: ERR_ADAPT_DT },
    worst: { maxAbsT: worstT, kiln: worstInput, meanAbsT: worstMean, I_relErr: worstI, crossErr: worstCross, boundRatio: worstBoundRatio },
    perKiln
  };
}

// 冷坯热账核对：热量账必须解释降温幅度（ΔT = Q热 / Cb）
export function coldAccount(run) {
  return run.ledger
    .filter((e) => e.kind === 'COLD')
    .map((e) => ({
      kiln: e.kiln,
      t: e.t,
      dT: e.dT,
      dTfromHeat: e.qHot / (run.kilns.find((k) => k.id === e.kiln).C - A_COLD_C),
      qHot: e.qHot,
      qCold: e.qCold,
      residual: e.residual
    }));
}
