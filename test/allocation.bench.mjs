// 窑炉热量分配 · 基准测量（密集采样基准 vs 睡眠唤醒调度）
//   node test/allocation.bench.mjs
// 产出：
//   reference/allocation_benchmark.json   机器可读测量参数与逐炉误差
//   reference/allocation_benchmark.txt    人工可读报告（含两层装坯陶窑基准开销）
import { writeFileSync } from 'node:fs';
import {
  makePracticeInputs, runDenseFleet, runScheduledFleet, compareRuns, coldAccount,
  A_STEP, A_SAMPLE, ERR_T_MAX, ERR_T_MEAN, ERR_I_REL, ERR_CROSS_S
} from '../src/allocation.js';

const HORIZON = 7200;
const ROUNDS = 7;

function median(arr) {
  const a = [...arr].sort((x, y) => x - y);
  return a[Math.floor(a.length / 2)];
}

function timeIt(fn) {
  fn(); // 预热
  const ts = [];
  for (let i = 0; i < ROUNDS; i++) {
    const t0 = performance.now();
    fn();
    ts.push(performance.now() - t0);
  }
  return { median: median(ts), min: Math.min(...ts), max: Math.max(...ts), rounds: ROUNDS };
}

// ---------- 两层装坯陶窑（既有引擎）的基准开销 ----------
const engineMod = await import('../src/engine.js');
const twoLayerTiming = timeIt(() => {
  const g = engineMod.createGame('standard');
  engineMod.reserveFuel(g, 'A');
  engineMod.startFiring(g, 'A');
  engineMod.runSim(g, 5400);
  engineMod.inspectQC(g, 'A');
});
const twoLayerGame = engineMod.createGame('standard');
engineMod.reserveFuel(twoLayerGame, 'A');
engineMod.startFiring(twoLayerGame, 'A');
engineMod.runSim(twoLayerGame, 5400);
const twoLayerQC = engineMod.inspectQC(twoLayerGame, 'A');

// ---------- 窑炉热量分配：两套实现 ----------
const inputs = makePracticeInputs(HORIZON);
const denseTiming = timeIt(() => runDenseFleet(inputs));
const schedTiming = timeIt(() => runScheduledFleet(inputs));
const dense = runDenseFleet(inputs);
const sched = runScheduledFleet(inputs);
const cmp = compareRuns(dense, sched);

const denseKilnUpdates = dense.kilns.length * Math.round(HORIZON / A_STEP);
const schedWakes = sched.wakeLog.length;
const schedInvalidations = sched.ledger.filter((l) => l.kind === 'INVALIDATE').length;
const schedKilnCalcs = sched.kilns.reduce((n, k) => n + k.adaptSteps + k.samples.length, 0);

const result = {
  generatedAt: new Date().toISOString(),
  horizonSec: HORIZON,
  sampleIntervalSec: A_SAMPLE,
  baselineStepSec: A_STEP,
  tolerance: { maxAbsT: ERR_T_MAX, meanAbsT: ERR_T_MEAN, I_rel: ERR_I_REL, crossSec: ERR_CROSS_S },
  twoLayerKilnBaseline: {
    engine: 'src/engine.js 两层装坯陶窑（标准局，5400s，2 座窑逐秒更新）',
    timingMs: twoLayerTiming,
    qcVerdict: twoLayerQC.verdict,
    peakT: twoLayerGame.kilns.A.metrics.peakT,
    I: twoLayerGame.kilns.A.metrics.I_min,
    perSecondKilnUpdates: 2 * 5400
  },
  heatAllocation: {
    dense: {
      timingMs: denseTiming,
      kilnCount: dense.kilns.length,
      perSecondKilnUpdates: denseKilnUpdates,
      summary: dense.summary
    },
    scheduled: {
      timingMs: schedTiming,
      wakeEvents: schedWakes,
      invalidations: schedInvalidations,
      kilnCalculations: schedKilnCalcs,
      summary: sched.summary
    },
    speedup: {
      updateReduction: `${(100 * (1 - schedKilnCalcs / denseKilnUpdates)).toFixed(1)}% 炉级计算量`,
      timingRatio: +(schedTiming.median / denseTiming.median).toFixed(3)
    },
    curveError: {
      accepted: cmp.accepted,
      worst: cmp.worst,
      perKiln: cmp.perKiln.map((r) => ({
        kiln: r.kiln,
        maxAbsT: +r.maxAbsT.toFixed(4),
        meanAbsT: +r.meanAbsT.toFixed(4),
        I_dense: +r.I_dense.toFixed(3),
        I_sched: +r.I_sched.toFixed(3),
        I_relErr: +r.I_relErr.toExponential(3),
        overDense: r.overDense,
        overSched: r.overSched,
        crossErrSec: +r.crossErr.toFixed(3),
        discretBound: +r.discretBound.toFixed(4),
        quantBound: +r.quantBound.toFixed(4),
        aPrioriBound: +r.aPrioriBound.toFixed(4),
        boundRatio: +r.boundRatio.toFixed(3),
        adaptSteps: r.adaptSteps,
        flags: r.flags
      }))
    },
    coldAccount: coldAccount(sched).map((c) => ({
      kiln: c.kiln, t: c.t, dT: +c.dT.toFixed(3), dTfromHeat: +c.dTfromHeat.toFixed(3),
      qHot: +c.qHot.toFixed(2), qCold: +c.qCold.toFixed(2), residual: +c.residual.toExponential(2)
    })),
    ledgerKinds: [...new Set(sched.ledger.map((l) => l.kind))],
    markedInputs: cmp.perKiln.filter((r) => r.flags.length).map((r) => ({ kiln: r.kiln, flags: r.flags }))
  }
};

writeFileSync('reference/allocation_benchmark.json', JSON.stringify(result, null, 2));

const lines = [];
lines.push('窑炉热量分配 · 睡眠唤醒基准测量报告');
lines.push('='.repeat(64));
lines.push(`生成时间: ${result.generatedAt}`);
lines.push(`视界: ${HORIZON}s（${HORIZON / 60} 仿真分钟）· 基准步长 ${A_STEP}s · 采样间隔 ${A_SAMPLE}s`);
lines.push('');
lines.push('一、两层装坯陶窑（既有工程 src/engine.js）基准开销（保留为参考输出）');
lines.push('-'.repeat(64));
lines.push(`  场景: 标准局 5400s，两座两层窑逐秒更新（${result.twoLayerKilnBaseline.perSecondKilnUpdates} 次炉级更新）`);
lines.push(`  耗时: 中位 ${twoLayerTiming.median.toFixed(3)} ms（区间 ${twoLayerTiming.min.toFixed(3)}–${twoLayerTiming.max.toFixed(3)} ms，${ROUNDS} 轮）`);
lines.push(`  质检: ${twoLayerQC.verdict} · 峰值 ${twoLayerGame.kilns.A.metrics.peakT.toFixed(0)}°C · I=${twoLayerGame.kilns.A.metrics.I_min.toFixed(0)}`);
lines.push('');
lines.push('二、窑炉热量分配：密集采样基准 vs 睡眠唤醒调度');
lines.push('-'.repeat(64));
lines.push(`  密集逐拍 : 中位 ${denseTiming.median.toFixed(3)} ms，${denseKilnUpdates} 次炉级逐拍更新（10 炉 × ${HORIZON}s）`);
lines.push(`  睡眠唤醒 : 中位 ${schedTiming.median.toFixed(3)} ms，${schedWakes} 次唤醒 + ${schedInvalidations} 次撤销，约 ${schedKilnCalcs} 次炉级计算`);
lines.push(`  计算量削减: ${result.heatAllocation.speedup.updateReduction}`);
lines.push(`  耗时比 调度/密集 = ${result.heatAllocation.speedup.timingRatio}（含解析推进与逐批对账开销）`);
lines.push('');
lines.push('三、炉温积分曲线误差（以密集采样为基准，分列）');
lines.push('-'.repeat(64));
lines.push(`  验收界: 最大温度 ${ERR_T_MAX}°C / 平均 ${ERR_T_MEAN}°C / 温积相对 ${ERR_I_REL * 100}% / 过温点 ${ERR_CROSS_S}s`);
lines.push(`  总判定: ${cmp.accepted ? 'ACCEPTED（全部在界内）' : 'REJECTED（存在超差输入）'}`);
lines.push(`  炉号   最大ΔT°C  平均ΔT°C  I相对误差   过温点差s   先验界°C   实测/界`);
for (const r of cmp.perKiln) {
  lines.push(
            `  ${r.kiln.padEnd(5)} ${String(r.maxAbsT.toFixed(3)).padStart(8)} ${String(r.meanAbsT.toFixed(3)).padStart(9)} ` +
            `${(r.I_relErr * 100).toFixed(3).padStart(9)}% ${String(r.crossErr.toFixed(2)).padStart(10)} ${String(r.aPrioriBound.toFixed(3)).padStart(10)} ${String(r.boundRatio.toFixed(2)).padStart(8)}`
  );
}
const f1 = cmp.perKiln.find((r) => r.kiln === 'F1');
lines.push('');
lines.push(`  F1 首次过温点: 密集 ${f1.overDense?.toFixed(1)}s / 调度 ${f1.overSched?.toFixed(1)}s（差 ${f1.crossErr.toFixed(2)}s）`);
lines.push(`  F1 温积终值  : 密集 ${f1.I_dense.toFixed(1)} / 调度 ${f1.I_sched.toFixed(1)} °C·min`);
lines.push('');
lines.push('四、超差输入标记（超过可接受误差时标出对应输入）');
lines.push('-'.repeat(64));
if (!result.heatAllocation.markedInputs.length) {
  lines.push('  无：本次所有炉的曲线误差均在验收界内。');
} else {
  for (const m of result.heatAllocation.markedInputs) for (const fl of m.flags) lines.push(`  [${m.kiln}] ${fl}`);
}
lines.push('');
lines.push('五、两件冷坯中途加入：热量账解释降温幅度');
lines.push('-'.repeat(64));
for (const c of result.heatAllocation.coldAccount) {
  lines.push(`  ${c.kiln} @t=${c.t}s: 实测温降 ${c.dT}°C，热账折算 ${c.dTfromHeat}°C，Q热=${c.qHot} kJ，Q冷=${c.qCold} kJ，残差 ${c.residual}`);
}
lines.push('');
lines.push('六、逐批账目（练习场景开工记录，解释结果何时改变）');
lines.push('-'.repeat(64));
for (const l of sched.ledger) {
  const t = `${Math.floor(l.t / 60)}:${String(Math.round(l.t % 60)).padStart(2, '0')}`;
  lines.push(`  [${t}] ${l.kind.padEnd(9)} ${l.kiln.padEnd(3)} ${l.text ?? ''}`);
}
lines.push('');
lines.push('七、唤醒时刻与达温时刻（十炉只点一座）');
lines.push('-'.repeat(64));
for (const k of sched.kilns) {
  const wakes = k.ignitionWakes.map((w) => `${w.channel}@${Math.round(w.t)}s`).join(', ') || '—';
  lines.push(`  ${k.id} 状态=${k.state.padEnd(8)} 点火=${k.ignitionAt != null ? Math.round(k.ignitionAt) + 's' : '—'} ` +
             `过温=${k.overAt != null ? Math.round(k.overAt) + 's' : '—'} 交货=${k.doneAt != null ? Math.round(k.doneAt) + 's' : '—'} 唤醒=[${wakes}]`);
}
lines.push('='.repeat(64));
lines.push(cmp.accepted ? 'ALL BENCHMARK CHECKS ACCEPTED' : 'BENCHMARK HAS OUT-OF-TOLERANCE INPUTS');

const report = lines.join('\n');
writeFileSync('reference/allocation_benchmark.txt', report + '\n');
console.log(report);
if (!cmp.accepted) process.exit(1);
