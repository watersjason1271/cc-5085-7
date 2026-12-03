// 引擎小型参照/自检程序（Node）：
//   node test/engine.check.mjs          运行全部断言
//   node test/engine.check.mjs tune     打印标准局烧成轨迹用于参数标定
// 另会把一份本局轨迹导出到 /tmp/kiln-trace-test.json 供 Python 参照程序复核。
import { writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import {
  createGame, runSim, reserveFuel, contestClaim, startFiring, inspectQC,
  reheatSameBatch, setDamper, setFire, toggleDoor, addWetBlanks, addColdPairBoundary,
  shutdownKiln, setMode, setShare, snapshotComparison, reconcile, buildExport,
  addFuelPortions, loadTwoLayers, fmtTime, I_TARGET, T_PEAK_PASS
} from '../src/engine.js';

let failures = 0;
function assert(cond, msg) {
  if (cond) {
    console.log(`  PASS  ${msg}`);
  } else {
    failures++;
    console.error(`  FAIL  ${msg}`);
  }
}
const approx = (a, b, tol = 1e-6) => Math.abs(a - b) <= tol * Math.max(1, Math.abs(a), Math.abs(b));

function fireStandard(opts = {}) {
  const g = createGame('standard');
  reserveFuel(g, 'A');
  setDamper(g, 'A', opts.damper ?? 0.55);
  setFire(g, 'A', opts.fire ?? 0.8);
  if (opts.door) toggleDoor(g, 'A');
  if (opts.wet) addWetBlanks(g, 'A', 2);
  startFiring(g, 'A');
  runSim(g, opts.seconds ?? 5400);
  return g;
}

function tune() {
  const g = fireStandard({ seconds: 7200 });
  const k = g.kilns.A;
  console.log(' t(min)  T_A     I(min)  peak    water   qRoute累计');
  for (let t = 0; t <= 7200; t += 300) {
    // 直接从 trace 取最近样本
    const s = g.trace.reduce((best, x) => Math.abs(x.t - t) < Math.abs(best.t - t) ? x : best, g.trace[0]);
    console.log(
      `${String(Math.round(s.t / 60)).padStart(6)}  ${String(s.TA.T.toFixed(1)).padStart(6)}  ${String(s.TA.I.toFixed(0)).padStart(7)}  ${String(s.TA.peak.toFixed(0)).padStart(6)}  ${s.TA.water.toFixed(2).padStart(6)}  ${s.TA.qRoute.toFixed(0).padStart(8)}`
    );
  }
  const qc = inspectQC(g, 'A');
  console.log('QC:', qc.verdict, qc.reasons);
  console.log('reconcile:', JSON.stringify(reconcile(g).plant), JSON.stringify(reconcile(g).mother));
}

if (process.argv[2] === 'tune') {
  tune();
  process.exit(0);
}

console.log('\n[1] 标准局：最优风门下应在 ~90 仿真分钟内达到质检放行');
{
  const g = fireStandard({ damper: 0.55, fire: 0.8, seconds: 5400 });
  const k = g.kilns.A;
  const qc = inspectQC(g, 'A');
  console.log(`  终态 T=${k.T.toFixed(1)} peak=${k.metrics.peakT.toFixed(1)} I=${k.metrics.I_min.toFixed(0)} target=${I_TARGET} qc=${qc.verdict}`);
  assert(qc.verdict === 'pass', '标准局 90min 后质检合格');
  assert(k.metrics.peakT >= T_PEAK_PASS, `峰值达到 ${T_PEAK_PASS}`);
  assert(g.deliveries.length === 1 && g.deliveries[0].count === 12, '首批可交货 = 12 件两层坯制品');
  const r = reconcile(g);
  assert(Math.abs(r.plant.residual) < 1e-6, `母源-各炉热量对账闭合（残差 ${r.plant.residual} kJ）`);
  assert(Math.abs(r.mother.fuelResidual) < 1e-6, '燃料化学能 = 转换损失 + 有效热');
  assert(Math.abs(r.kilns.A.balanceResidual) < 1e-4, `单炉能量平衡闭合（残差 ${r.kilns.A.balanceResidual} kJ）`);
}

console.log('\n[2] 欠烧 -> 复热必须接回原批次（批次号不变）');
{
  const g = createGame('standard');
  const r1 = reserveFuel(g, 'A');
  const batchId = g.kilns.A.batch.id;
  setDamper(g, 'A', 0.2); // 风门过小，燃烧不足
  startFiring(g, 'A');
  runSim(g, 900);
  let qc = inspectQC(g, 'A');
  assert(qc.verdict === 'under', '早期/差风门质检判定欠烧');
  assert(g.kilns.A.batch.id === batchId, '欠烧后批次号保持不变');
  const rh = reheatSameBatch(g, 'A');
  assert(rh.ok, '复热动作成功');
  assert(g.kilns.A.batch.id === batchId, '复热仍接回同一批次');
  assert(g.kilns.A.batch.reheatCount === 1, '复热计数 = 1');
  setDamper(g, 'A', 0.55);
  runSim(g, 6000);
  qc = inspectQC(g, 'A');
  assert(qc.verdict === 'pass', '原批次复热后最终合格');
  assert(g.deliveries.filter((d) => d.batchId === batchId).length === 1, '原批次只产生一条交货记录');
}

console.log('\n[3] 双窑争最后一份燃料：库存领料 vs 首批可交货');
{
  const g = createGame('contest');
  const c = contestClaim(g);
  assert(c.winner === 'A', '同时争抢由 A 认领最后一份（顺序原子认领）');
  assert(g.bunker.portions.length === 0, '燃料仓扣减为 0');
  assert(g.kilns.A.batch !== null && g.kilns.B.batch === null, 'A 有批次、B 无批次');
  const rb = reserveFuel(g, 'B');
  assert(rb.ok === false, 'B 再次预留被拒绝');
  assert(g.ledger.filter((l) => l.kind === 'RESERVE').length === 1, '领料台账只有 1 条领料');
  setDamper(g, 'A', 0.55);
  startFiring(g, 'A');
  runSim(g, 5400);
  const qc = inspectQC(g, 'A');
  assert(qc.verdict === 'pass', '抢到最后一份的 A 窑烧成放行');
  assert(g.deliveries.length === 1 && g.deliveries[0].kiln === 'A', '首批真正可交货来自 A');
  const r = reconcile(g);
  assert(r.inventory.lotsCount === 1 && r.inventory.bunkerLeft === 0 && r.inventory.residual === 0, '库存身份账闭合');
  console.log(`  领料 ${r.inventory.lotsCount} 份 / 交货 ${g.deliveries[0].count} 件；B 窑状态=${g.kilns.B.state}`);
}

console.log('\n[4] 共热源：即刻分流两炉同时烧 -> 能量/成熟度可比较');
{
  const g = createGame('sharing');
  reserveFuel(g, 'A'); reserveFuel(g, 'B');
  setMode(g, 'split'); setShare(g, 0.5);
  startFiring(g, 'A'); startFiring(g, 'B');
  runSim(g, 5400);
  const qA = inspectQC(g, 'A');
  const qB = inspectQC(g, 'B');
  snapshotComparison(g, '分流局');
  const row = g.comparisons[0];
  console.log(`  分流: A peak=${row.A.peakT} I=${row.A.I} verdict=${row.A.verdict} | B peak=${row.B.peakT} I=${row.B.I} verdict=${row.B.verdict}`);
  assert(row.A.qRoute + row.B.qRoute > 0, '两炉都收到分流热量');
  const r = reconcile(g);
  assert(Math.abs(r.plant.residual) < 1e-6, '分流模式母源对账闭合');
  assert(r.kilns.A.qRoute + r.kilns.B.qRoute === r.plant.sumQRoute, '各炉小计 = 分流总和');

  // 分流阀偏向 A（0.7）时，A 拿到接近满额功率，应能独立烧成放行
  const g2 = createGame('sharing');
  reserveFuel(g2, 'A'); reserveFuel(g2, 'B');
  setMode(g2, 'split'); setShare(g2, 0.7);
  startFiring(g2, 'A'); startFiring(g2, 'B');
  runSim(g2, 5400);
  const qA2 = inspectQC(g2, 'A');
  const qB2 = inspectQC(g2, 'B');
  console.log(`  偏流 A=0.7: A peak=${g2.kilns.A.metrics.peakT.toFixed(0)} I=${g2.kilns.A.metrics.I_min.toFixed(0)} verdict=${qA2.verdict} | B I=${g2.kilns.B.metrics.I_min.toFixed(0)} verdict=${qB2.verdict}`);
  assert(qA2.verdict === 'pass', '分流阀偏向的 A 窑可烧成放行');
  assert(qB2.verdict === 'under', '被分流压缩的 B 窑欠烧（分流权衡可见）');
}

console.log('\n[5] 蓄热错峰：先 A 后 B，罐体能量账闭合');
{
  const g = createGame('sharing');
  reserveFuel(g, 'A'); reserveFuel(g, 'B');
  setMode(g, 'storage');
  startFiring(g, 'A');
  runSim(g, 2400);
  inspectQC(g, 'A'); // A 可能尚未合格，仅记录
  shutdownKiln(g, 'A');
  startFiring(g, 'B');
  runSim(g, 5400);
  const qB = inspectQC(g, 'B');
  snapshotComparison(g, '蓄热错峰局');
  const r = reconcile(g);
  console.log(`  蓄热: store dU=${r.store.dU.toFixed(0)} qOut=${r.store.qOut.toFixed(0)} qLoss=${r.store.qLoss.toFixed(0)} B qc=${qB.verdict} B peak=${g.kilns.B.metrics.peakT.toFixed(0)} B I=${g.kilns.B.metrics.I_min.toFixed(0)}`);
  assert(Math.abs(r.plant.residual) < 1e-5, `蓄热模式对账闭合（残差 ${r.plant.residual}）`);
  assert(r.store.qChg > 0 && r.store.qOut > 0, '蓄热罐有充有放');
  assert(Math.abs(r.mother.fuelResidual) < 1e-6, '母源燃料账闭合');
  assert(qB.verdict === 'pass', '蓄热错峰顺序烧 B 可完成放行（错峰优势）');
}

console.log('\n[6] 关停 A 后 B 继续：逐炉热量小计与母源消耗对账');
{
  const g = createGame('shutdown');
  reserveFuel(g, 'A'); reserveFuel(g, 'B');
  startFiring(g, 'A'); startFiring(g, 'B');
  runSim(g, 1500);
  const qRouteABefore = g.kilns.A.metrics.qRoute;
  shutdownKiln(g, 'A');
  runSim(g, 3600);
  assert(g.kilns.A.state === 'shutdown', 'A 为关停状态');
  assert(Math.abs(g.kilns.A.metrics.qRoute - qRouteABefore) < 1e-9, '关停后 A 不再接收热量');
  assert(g.kilns.B.metrics.qRoute > qRouteABefore * 0 + 1000, 'B 在 A 关停后继续吸热');
  const qcB = inspectQC(g, 'B');
  const r = reconcile(g);
  console.log(`  A qRoute=${r.kilns.A.qRoute}（封存）, B qRoute=${r.kilns.B.qRoute}, 母源 burn=${r.mother.burnChem}, 残差=${r.plant.residual}`);
  assert(Math.abs(r.plant.residual) < 1e-6, '关停场景总对账闭合');
  assert(qcB.verdict === 'pass' || g.kilns.B.metrics.I_min > I_TARGET * 0.8, 'B 继续烧制取得充分温积');
}

console.log('\n[7] 冷坯边界：C×2 两件冷坯混合温差由热量差解释');
{
  const g = createGame('cold');
  reserveFuel(g, 'A');
  startFiring(g, 'A');
  runSim(g, 900); // 到达固定装入时刻 t=900，自动注入
  const ev = g.mixEvents ?? g.kilns.A.mixEvents;
  const mix = g.kilns.A.mixEvents.find((m) => m.scheduled) ?? g.kilns.A.lastMix;
  assert(!!mix, '固定时刻自动加入两件冷坯并产生混合记录');
  console.log(`  混合: Tb=${mix.beforeT.toFixed(1)} Tpred=${mix.Tpred.toFixed(1)} Tm=${mix.afterT.toFixed(1)} dT实测=${mix.dTmeas.toFixed(2)} 预测=${mix.dTpred.toFixed(2)}`);
  assert(Math.abs(mix.dTmeas - mix.dTpred) < 1e-6, '实测温降 = 混合公式预测');
  assert(Math.abs(mix.qHot - mix.qCold) < 1e-6 * Math.max(1, mix.qHot), `放热=吸热（残差 ${mix.heatResidual} kJ）`);
  assert(mix.Cadd === 2 * 2 * 1.6 || approx(mix.Cadd, 6.4, 1e-9), '冷坯总热容确为翻倍口径 6.4 kJ/K');
  assert(mix.dTmeas > 30, `温降显著（${mix.dTmeas.toFixed(1)}°C）`);
  const r = reconcile(g);
  assert(Math.abs(r.kilns.A.balanceResidual) < 1e-4, '含冷坯加入的单炉能量平衡闭合');
  // 手动再注入一次（同一局输入推进曲线）
  const m2 = addColdPairBoundary(g, 'A');
  assert(m2.ok && Math.abs(m2.mix.heatResidual) < 1e-6, '手动边界注入同样满足热差核对');
}

console.log('\n[8] 开门引入损失 + 湿坯蒸发耗热');
{
  const g = createGame('standard');
  reserveFuel(g, 'A');
  addWetBlanks(g, 'A', 2);
  startFiring(g, 'A');
  runSim(g, 1800);
  const k = g.kilns.A;
  assert(k.metrics.qEvap > 100, `湿坯蒸发耗热累计 >100kJ（实际 ${k.metrics.qEvap.toFixed(0)}）`);
  toggleDoor(g, 'A');
  const Tbefore = k.T;
  runSim(g, 120);
  assert(k.T < Tbefore - 5, `开门 120s 后炉温明显下降（${Tbefore.toFixed(1)} -> ${k.T.toFixed(1)}）`);
  assert(k.metrics.qDoor > 1000, `开门损失累计显著（${k.metrics.qDoor.toFixed(0)} kJ）`);
  toggleDoor(g, 'A');
  const r = reconcile(g);
  assert(Math.abs(r.kilns.A.balanceResidual) < 1e-4, '开门/蒸发后能量平衡仍闭合');
}

console.log('\n[9] 随机动作长序列：任意操作下全局守恒不破坏');
{
  const g = createGame('sharing');
  addFuelPortions(g, 4);
  reserveFuel(g, 'A'); reserveFuel(g, 'B');
  const actions = [
    () => setMode(g, 'storage'),
    () => setMode(g, 'split'),
    () => setShare(g, 0.3),
    () => setDamper(g, 'A', 0.3),
    () => setDamper(g, 'A', 0.6),
    () => setDamper(g, 'B', 0.7),
    () => toggleDoor(g, 'B'),
    () => addWetBlanks(g, 'A', 2),
    () => startFiring(g, 'A'),
    () => startFiring(g, 'B'),
    () => toggleDoor(g, 'B'),
    () => shutdownKiln(g, 'B'),
    () => addColdPairBoundary(g, 'A'),
    () => loadTwoLayers(g, 'B')
  ];
  for (let i = 0; i < 240; i++) {
    actions[i % actions.length]();
    runSim(g, 25);
  }
  const r = reconcile(g);
  assert(Math.abs(r.plant.residual) < 1e-4, `随机序列植物级对账闭合（残差 ${r.plant.residual}）`);
  assert(Math.abs(r.mother.fuelResidual) < 1e-6, '随机序列燃料账闭合');
  assert(Math.abs(r.kilns.A.balanceResidual) < 1e-3, `A 炉平衡闭合（残差 ${r.kilns.A.balanceResidual}）`);
  assert(Math.abs(r.inventory.residual) === 0, '库存身份账闭合');
  const exported = buildExport(g);
  writeFileSync('/tmp/kiln-trace-test.json', JSON.stringify(exported));
  console.log(`  轨迹样本 ${exported.samples.length} 条，事件 ${exported.events.length} 条 -> /tmp/kiln-trace-test.json`);
}

console.log('\n[10] Python 参照程序复核导出的曲线与热账');
{
  const py = spawnSync('python3', ['reference/verify_curve.py', '/tmp/kiln-trace-test.json'], { encoding: 'utf8' });
  if (py.status === 0) {
    console.log(py.stdout.trim().split('\n').map((l) => `  py| ${l}`).join('\n'));
    assert(true, 'Python verify_curve.py 校验通过');
  } else {
    console.error(py.stdout); console.error(py.stderr);
    assert(false, 'Python 参照程序校验通过（python3 可用时应执行）');
  }
}

console.log(`\n${failures === 0 ? 'ALL CHECKS PASSED' : failures + ' CHECK(S) FAILED'}`);
process.exit(failures === 0 ? 0 : 1);
