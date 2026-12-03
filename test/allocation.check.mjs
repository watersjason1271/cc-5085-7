// 窑炉热量分配 · 睡眠唤醒调度自检（Node）
//   node test/allocation.check.mjs
// 覆盖边界：
//   [1] 十炉练习只点一座 + 按时交货 + 逐批账目
//   [2] 压力侧 / 到货侧分别唤醒同一台炉，实际开炉只扣一次燃料
//   [3] 只靠温度不变判断休眠会错过补料启动窗（订阅式唤醒的必要性）
//   [4] 热耦合炉组：邻炉借热撤销待处理事件 + 自适应步进
//   [5] 密集采样基准核对首次过温点与炉温积分曲线（误差界）
//   [6] 冷坯“两件冷坯中途加入”：热量账解释降温幅度
//   [7] 超过可接受误差时标出对应输入（紧公差构造用例）
//   [8] 基准开销：密集逐拍 vs 睡眠唤醒的步数/耗时
import {
  makeFleet, makePracticeInputs, runDenseFleet, runScheduledFleet,
  compareRuns, coldAccount, estimateFireDuration,
  A_PORTION, A_ETA, A_T_PEAK, A_I_TARGET, A_ZONES, A_SAMPLE, A_AMB,
  ERR_T_MAX, ERR_CROSS_S
} from '../src/allocation.js';

let failures = 0;
function assert(cond, msg) {
  if (cond) console.log(`  PASS  ${msg}`);
  else { failures++; console.error(`  FAIL  ${msg}`); }
}

function buildInputs(overrides = {}) {
  const base = makePracticeInputs(overrides.horizon ?? 7200);
  return {
    ...base,
    kilns: overrides.kilns ?? base.kilns,
    events: overrides.events ?? base.events,
    initialPortions: overrides.initialPortions ?? base.initialPortions,
    name: overrides.name ?? base.name
  };
}

// ---------- [1] 十炉练习：只点一座、按时交货、逐批账目 ----------
console.log('\n[1] 十炉练习：十座炉只点燃一座，保留逐批账目并按时交货');
{
  const inputs = makePracticeInputs(7200);
  const dense = runDenseFleet(inputs);
  const sched = runScheduledFleet(inputs);
  for (const [tag, run] of [['密集', dense], ['调度', sched]]) {
    const f1 = run.kilns[0];
    assert(run.summary.fired === 1, `[${tag}] 十座炉只点燃 1 座（实际 ${run.summary.fired}）`);
    assert(f1.portion !== null && f1.state === 'done', `[${tag}] 唯一开炉的 F1 完成交货`);
    assert(f1.doneAt <= f1.order.due, `[${tag}] F1 按时交货（doneAt=${Math.round(f1.doneAt)}s ≤ due=${f1.order.due}s）`);
    const otherFired = run.kilns.slice(1).filter((k) => k.portion !== null).length;
    assert(otherFired === 0, `[${tag}] 其余 9 座始终未开炉`);
    const ignites = run.ledger.filter((l) => l.kind === 'IGNITE');
    assert(ignites.length === 1 && ignites[0].kiln === 'F1', `[${tag}] 逐批账目中 IGNITE 恰好 1 条且属于 F1`);
    assert(run.ledger.some((l) => l.kind === 'DELIVER' && l.onTime === true), `[${tag}] 账目含按时 DELIVER 记录`);
    assert(run.ledger.some((l) => l.kind === 'SUPPLY'), `[${tag}] 账目保留 SUPPLY 入库记录`);
    // 库存身份：初始 1 + 补 2 = 余 2 + 已领 1
    assert(run.bunker === 2, `[${tag}] 库存账闭合：1+2−1=2（余 ${run.bunker}）`);
  }
  const cmp = compareRuns(dense, sched);
  assert(cmp.accepted, `[1] 两条实现曲线在全部误差界内一致（最差 ${cmp.worst.maxAbsT.toFixed(2)}°C）`);
}

// ---------- [2] 双侧唤醒同一台炉，开炉只扣一次燃料 ----------
console.log('\n[2] 压力侧与到货侧分别唤醒同一台炉，实际开炉只扣一次燃料');
{
  const kilns = makeFleet(3);
  const dur = estimateFireDuration(kilns[0], 0.8);
  kilns[0].order = { due: 7200, latestStart: Math.round(7200 - dur - 300), demandI: A_I_TARGET, peakNeed: A_T_PEAK };
  const inputs = {
    schema: 'alloc-test/1', name: '双侧唤醒', horizon: 7200, initialPortions: 0,
    kilns,
    events: [
      { type: 'pressure', at: 300, duration: 60, factor: 0.7 },   // 压力侧先唤醒：无燃料，回睡
      { type: 'supply', at: 900, portions: 1 }                    // 到货侧再唤醒：开炉
    ]
  };
  const dense = runDenseFleet(inputs);
  const sched = runScheduledFleet(inputs);
  for (const [tag, run] of [['密集', dense], ['调度', sched]]) {
    const f1 = run.kilns[0];
    const pressureWakes = run.wakeLog.filter((w) => w.kiln === 'F1' && w.channel === 'pressure');
    const supplyWakes = run.wakeLog.filter((w) => w.kiln === 'F1' && w.channel === 'supply');
    assert(pressureWakes.length >= 1, `[${tag}] F1 收到过压力侧唤醒`);
    assert(supplyWakes.length >= 1, `[${tag}] F1 收到过到货侧（补料）唤醒`);
    assert(f1.portion !== null, `[${tag}] F1 最终开炉`);
    // 幂等：只有一份燃料被领用，账目中只有一次扣减
    const ignites = run.ledger.filter((l) => l.kind === 'IGNITE' && l.kiln === 'F1');
    assert(ignites.length === 1, `[${tag}] 实际开炉只扣一次燃料（IGNITE 记录 ${ignites.length} 条）`);
    assert(run.bunker === 0, `[${tag}] 仅领用 1 份后仓存为 0`);
    const chemBurned = A_PORTION - f1.portion.chemLeft;
    assert(chemBurned > 0 && chemBurned <= A_PORTION, `[${tag}] 燃料核销在份额额度内（${(chemBurned / 1000).toFixed(1)} MJ / 240 MJ）`);
  }
}

// ---------- [3] 温度不变睡眠会错过补料启动窗 ----------
console.log('\n[3] 只靠“温度不变”判断休眠会错过仓库补料后的启动窗');
{
  const kilns = makeFleet(2);
  const dur = estimateFireDuration(kilns[0], 0.8);
  kilns[0].order = { due: 7200, latestStart: Math.round(7200 - dur - 300), demandI: A_I_TARGET, peakNeed: A_T_PEAK };
  const inputs = {
    schema: 'alloc-test/1', name: '补料启动窗', horizon: 7200, initialPortions: 0,
    kilns,
    events: [{ type: 'supply', at: 1000, portions: 1 }]
  };
  const run = runScheduledFleet(inputs);
  const f1 = run.kilns[0];
  // 睡眠期间温度恒为环境温度（温度不变），但补料事件仍把它唤醒并开炉
  const wokeBySupply = run.wakeLog.some((w) => w.kiln === 'F1' && w.channel === 'supply');
  assert(wokeBySupply, '补料事件唤醒了温度始终不变的睡眠炉（订阅式，而非温度轮询）');
  assert(f1.ignitionAt === 1000, `F1 在补料时刻 t=1000s 开炉（实际 ${Math.round(f1.ignitionAt)}s）`);
  assert(f1.state === 'done', '补料启动窗被抓住，F1 完成交货');
}

// ---------- [4] 热耦合炉组：借热撤销待处理事件 + 自适应步进 ----------
console.log('\n[4] 热耦合炉组：邻炉借热打破原预测，撤销待处理事件并自适应步进');
{
  const kilns = makeFleet(4);
  kilns[2].coupledGroup = 'G1';
  kilns[3].coupledGroup = 'G1';
  // 给两台耦合炉一个升温过程（点火），使它们有待处理的跨温区事件
  for (const k of [kilns[2], kilns[3]]) {
    k.order = { due: 7200, latestStart: 7000, demandI: A_I_TARGET, peakNeed: A_T_PEAK };
  }
  const inputs = {
    schema: 'alloc-test/1', name: '耦合借热', horizon: 3600, initialPortions: 2,
    kilns,
    events: [
      { type: 'supply', at: 100, portions: 2 },
      { type: 'borrow', at: 1200, fromId: 'F3', toId: 'F4', q: 18 },
      { type: 'borrow', at: 1800, fromId: 'F4', toId: 'F3', q: 12 }
    ]
  };
  // 让 F3/F4 在 t=0 即可点火（最迟开火时刻已到）
  kilns[2].order.latestStart = 0;
  kilns[3].order.latestStart = 0;
  const dense = runDenseFleet(inputs);
  const sched = runScheduledFleet(inputs);
  const invalidations = sched.ledger.filter((l) => l.kind === 'INVALIDATE');
  assert(invalidations.some((l) => l.kiln === 'F3') && invalidations.some((l) => l.kiln === 'F4'),
    '两次借热分别撤销 F3/F4 的待处理事件');
  assert(sched.kilns[2].adaptSteps > 0 && sched.kilns[3].adaptSteps > 0,
    `耦合组走自适应微步（F3=${sched.kilns[2].adaptSteps} 步、F4=${sched.kilns[3].adaptSteps} 步）`);
  const cmp = compareRuns(dense, sched);
  const g1 = cmp.perKiln.filter((r) => ['F3', 'F4'].includes(r.kiln));
  assert(g1.every((r) => r.maxAbsT <= ERR_T_MAX), `耦合组自适应步进温度误差 ≤ ${ERR_T_MAX}°C（实测最大 ${Math.max(...g1.map((r) => r.maxAbsT)).toFixed(2)}°C）`);
  // 借热能量守恒：F3/F4 的温度变化与基准一致
  for (const id of ['F3', 'F4']) {
    const d = dense.kilns.find((k) => k.id === id), s = sched.kilns.find((k) => k.id === id);
    assert(Math.abs(d.T - s.T) <= ERR_T_MAX, `${id} 借热后终温与基准一致（${d.T.toFixed(1)} vs ${s.T.toFixed(1)}）`);
  }
}

// ---------- [5] 密集基准核对首次过温点与积分曲线 ----------
console.log('\n[5] 以密集采样为基准，核对首次过温点与炉温积分曲线误差');
{
  const inputs = makePracticeInputs(7200);
  const dense = runDenseFleet(inputs);
  const sched = runScheduledFleet(inputs);
  const cmp = compareRuns(dense, sched);
  const f1 = cmp.perKiln.find((r) => r.kiln === 'F1');
  assert(f1.overDense != null && f1.overSched != null, '两条路径都记录了 F1 首次过温点');
  assert(f1.crossErr <= ERR_CROSS_S, `首次过温点时刻误差 ${f1.crossErr.toFixed(2)}s ≤ ${ERR_CROSS_S}s`);
  assert(f1.I_relErr <= 0.02, `温积终值相对误差 ${(f1.I_relErr * 100).toFixed(3)}% ≤ 2%`);
  assert(f1.maxAbsT <= ERR_T_MAX, `温度曲线最大误差 ${f1.maxAbsT.toFixed(2)}°C ≤ ${ERR_T_MAX}°C`);
  // 温区跨越点全部可对照
  const zonesCovered = f1.zoneErrs.map((z) => z.zone);
  assert(A_ZONES.every((z) => zonesCovered.includes(z)), `四个温区边界都有跨越记录（${zonesCovered.join('/')}）`);
  assert(f1.zoneErrs.every((z) => z.err <= ERR_CROSS_S), '各温区跨越时刻误差均在界内');
  // 采样密度一致（曲线可同时核对）
  assert(dense.kilns[0].samples.length === sched.kilns[0].samples.length,
    `两路径采样点数相同（${dense.kilns[0].samples.length}，间隔 ${A_SAMPLE}s）`);
}

// ---------- [6] 两件冷坯中途加入：热量账解释降温幅度 ----------
console.log('\n[6] 工坊沙盘重做“两件冷坯中途加入”，热量账解释降温幅度');
{
  const inputs = makePracticeInputs(7200);
  const dense = runDenseFleet(inputs);
  const sched = runScheduledFleet(inputs);
  for (const [tag, run] of [['密集', dense], ['调度', sched]]) {
    const acct = coldAccount(run);
    assert(acct.length === 1, `[${tag}] 恰好一次冷坯混合记录`);
    const c = acct[0];
    assert(Math.abs(c.residual) < 1e-6, `[${tag}] 热坯放热 = 冷坯吸热（残差 ${c.residual.toExponential(1)} kJ）`);
    assert(Math.abs(c.dT - c.dTfromHeat) < 1e-9, `[${tag}] 热量账解释降温幅度：ΔT=${c.dT.toFixed(2)}°C = Q热/Cb=${c.dTfromHeat.toFixed(2)}°C`);
    assert(c.dT > 15, `[${tag}] 温降显著（${c.dT.toFixed(1)}°C）`);
  }
  // 冷坯后两路径仍吻合（混合事件对齐）
  const cmp = compareRuns(dense, sched);
  const f1 = cmp.perKiln.find((r) => r.kiln === 'F1');
  assert(f1.maxAbsT <= ERR_T_MAX, '冷坯加入后温度曲线误差仍在界内');
}

// ---------- [7] 超差时标出对应输入 ----------
console.log('\n[7] 超过可接受误差时标出对应输入（紧公差构造）');
{
  const inputs = makePracticeInputs(7200);
  const dense = runDenseFleet(inputs);
  const sched = runScheduledFleet(inputs);
  const tight = compareRuns(dense, sched, { errT: 0.01, errMean: 0.01, errI: 1e-6, errCross: 0.01 });
  assert(!tight.accepted, '紧公差下验收不通过（如预期标出超差）');
  const f1 = tight.perKiln.find((r) => r.kiln === 'F1');
  assert(f1.flags.some((f) => f.includes('输入：F1')), '超差标记明确指出对应输入 F1 与具体时刻/指标');
  const normal = compareRuns(dense, sched);
  assert(normal.accepted, '同一组数据在工程误差界下仍通过（界是显式、可配置的）');
}

// ---------- [8] 基准开销：逐拍更新 vs 睡眠唤醒 ----------
console.log('\n[8] 基准开销：密集逐拍更新 vs 睡眠唤醒（步数与耗时）');
{
  const inputs = makePracticeInputs(7200);
  // 预热（JIT/缓存）后计时，重复 5 轮取中位数
  const timeIt = (fn) => {
    fn();
    const ts = [];
    for (let i = 0; i < 5; i++) {
      const t0 = performance.now();
      fn();
      ts.push(performance.now() - t0);
    }
    return ts.sort((a, b) => a - b)[2];
  };
  const denseMs = timeIt(() => runDenseFleet(inputs));
  const schedMs = timeIt(() => runScheduledFleet(inputs));
  const dense = runDenseFleet(inputs);
  const sched = runScheduledFleet(inputs);
  const denseUpdates = dense.kilns.length * Math.round(7200); // 每炉每秒一拍
  const schedWakes = sched.wakeLog.length + sched.ledger.filter((l) => l.kind === 'INVALIDATE').length;
  const schedJumps = sched.kilns.reduce((n, k) => n + k.adaptSteps + k.samples.length, 0);
  console.log(`  密集：${denseUpdates} 次炉级逐拍更新，中位耗时 ${denseMs.toFixed(2)} ms`);
  console.log(`  调度：${schedWakes} 次唤醒/撤销，约 ${schedJumps} 次炉级计算，中位耗时 ${schedMs.toFixed(2)} ms`);
  console.log(`  耗时比 调度/密集 = ${(schedMs / denseMs).toFixed(2)}（十炉九睡场景下睡眠唤醒应显著更省）`);
  assert(schedWakes < denseUpdates / 20, `睡眠唤醒事件数远少于逐拍数（${schedWakes} vs ${denseUpdates}）`);
  assert(schedMs <= denseMs * 1.5, '调度路径耗时不劣于密集路径的 1.5 倍（含解析/对账开销）');
}

console.log(`\n${failures === 0 ? 'ALL ALLOCATION CHECKS PASSED' : failures + ' ALLOCATION CHECK(S) FAILED'}`);
process.exit(failures === 0 ? 0 : 1);
