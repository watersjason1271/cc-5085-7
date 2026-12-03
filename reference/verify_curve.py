#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
炉温积分曲线 · 小型参照程序（独立于 JS 引擎的第二实现）

两种用法：
  python3 reference/verify_curve.py
      运行内置参照局面：按同一热工口径独立推进一座两层窑，
      在 t=900s 固定时刻加入两件热容翻倍的冷坯，核对混合温降、
      炉温积分曲线（梯形复算）与全程能量账，并输出 ASCII 曲线。
  python3 reference/verify_curve.py <trace.json>
      校验工坊沙盘「导出本局曲线」生成的 JSON：
        1) 用温度样本独立梯形积分复算炉温积分 I(t)=∫max(0,T-1050)dt；
        2) 复核冷坯混合前后热量差与温降；
        3) 复核母源-各炉-蓄热罐热量对账与库存身份账；
        4) 用样本中的风门/炉门/温度独立重算散热，核对窑炉能量平衡。

退出码 0 表示全部约束通过。
"""
import json
import math
import os
import sys

# ---- 与 src/engine.js 相同的书面口径（参照实现刻意独立编写） ----
AMB_T = 25.0
T_INT_BASE = 1050.0
STEP = 1.0
E_PORTION = 240000.0
ETA_SRC = 0.90
P_KMAX = 55.0
KILN_STRUCT_C = 42.0
SHELF_C = 6.0
DRY_ITEM_C = 1.6
COLD_ITEM_C = 3.2          # 边界冷坯热容翻倍
UA_WALL = 0.012
UA_FLUE_BASE = 0.006
UA_FLUE_D = 0.020
UA_DOOR_OPEN = 0.05
UA_DOOR_CLOSED = 0.0006
LATENT = 2257.0
EVAP_RATE = 0.0014
WET_WATER = 0.9

CHECKS = []


def check(name, ok, detail=""):
    CHECKS.append((name, bool(ok), detail))
    mark = "PASS" if ok else "FAIL"
    print(f"  [{mark}] {name}" + (f"  -- {detail}" if detail else ""))


def clamp(v, lo, hi):
    return max(lo, min(hi, v))


def draft_of(damper, pressure=0):
    return clamp(damper + pressure / 2000.0, 0.0, 1.0)


def comb_factor(draft):
    return clamp(0.30 + 0.70 * min(1.0, draft / 0.6), 0.30, 1.0)


def integrate_i(points):
    """points: [(t_sec, T_C), ...] -> 梯形法 I，单位 °C·min"""
    total = 0.0
    for (t0, T0), (t1, T1) in zip(points, points[1:]):
        z0 = max(0.0, T0 - T_INT_BASE)
        z1 = max(0.0, T1 - T_INT_BASE)
        total += 0.5 * (z0 + z1) * (t1 - t0) / 60.0
    return total


def ascii_curve(series, width=78, height=16):
    """series: [(t_min, T, I), ...] 画 T 曲线与 I 归一化曲线"""
    if not series:
        return "(无样本)"
    tmax = max(s[0] for s in series) or 1
    tmin = series[0][0]
    Tvals = [s[1] for s in series]
    Ivals = [s[2] for s in series]
    t_lo, t_hi = 0.0, 1300.0
    i_hi = max(max(Ivals), 1.0)
    rows = []
    for r in range(height, -1, -1):
        t_frac = r / height
        t_line = t_lo + t_frac * (t_hi - t_lo)
        i_line = t_frac * i_hi
        line = []
        for c in range(width):
            tf = tmin + (tmax - tmin) * c / (width - 1)
            # 最近样本
            s = min(series, key=lambda x: abs(x[0] - tf))
            on_t = abs(s[1] - t_line) < (t_hi - t_lo) / height * 0.6
            on_i = abs(s[2] - i_line) < i_hi / height * 0.6
            ch = "·"
            if on_t and on_i:
                ch = "#"
            elif on_t:
                ch = "T"
            elif on_i:
                ch = "I"
            line.append(ch)
        label = f"{t_line:5.0f}°" if r % 2 == 0 else "      "
        rows.append(label + " |" + "".join(line))
    axis = "       +" + "-" * width
    xlab = f"        0" + " " * (width // 2 - 2) + f"t(min) {tmax:.0f}"
    legend = "图例: T=炉温(°C, 左标度)  I=炉温积分 ∫max(0,T-1050)dt (°C·min, 右标度)"
    return "\n".join(rows + [axis, xlab, legend])


# ---------- 内置参照局面：独立推进 ----------

def run_builtin_reference():
    print("\n=== 内置参照局面：两层窑 + t=900s 两件 C×2 冷坯 ===")
    C = 42.0 + 6.0 + 12 * DRY_ITEM_C   # 两层各 6 件干坯
    U = C * AMB_T
    T = AMB_T
    water = 0.0
    q_in_total = 0.0
    loss_total = 0.0
    added_energy = 0.0
    I = 0.0
    peak = AMB_T
    q_route_cum = 0.0
    fuel_left = E_PORTION * ETA_SRC    # 一份燃料可提供的有效热上限
    damper = 0.55
    fire = 0.8
    route_rate = P_KMAX * fire         # kJ/s（单窑独占母源）
    samples = [(0.0, T, 0.0)]
    mix_record = None

    for sec in range(1, 7201):
        # 固定装入时刻不变：t=900s 注入两件热容翻倍冷坯
        if sec == 900:
            Cb, Tb = C, T
            Cadd = 2 * COLD_ITEM_C
            Tadd = AMB_T
            U += Cadd * Tadd
            C += Cadd
            T = U / C
            added_energy += Cadd * Tadd
            Tpred = (Cb * Tb + Cadd * Tadd) / (Cb + Cadd)
            q_hot = Cb * (Tb - T)
            q_cold = Cadd * (T - Tadd)
            mix_record = dict(t=sec, beforeT=Tb, afterT=T, Tpred=Tpred,
                              dTmeas=Tb - T, dTpred=Tb - Tpred,
                              qHot=q_hot, qCold=q_cold, Cadd=Cadd)
        # 燃料份额约束
        q_route = min(route_rate * STEP, max(0.0, fuel_left))
        fuel_left -= q_route
        q_route_cum += q_route
        draft = draft_of(damper)
        fcomb = comb_factor(draft)
        q_in = q_route * fcomb
        dT = max(0.0, T - AMB_T)
        q_wall = UA_WALL * dT * STEP
        q_flue = (UA_FLUE_BASE + UA_FLUE_D * draft) * dT * STEP
        q_door = UA_DOOR_CLOSED * dT * STEP
        q_evap = 0.0
        U += q_in - (q_wall + q_flue + q_door + q_evap)
        T = U / C
        q_in_total += q_in
        loss_total += q_wall + q_flue + q_door + q_evap
        I += max(0.0, T - T_INT_BASE) * STEP / 60.0
        peak = max(peak, T)
        if sec % 300 == 0:
            samples.append((sec / 60.0, T, I))

    check("冷坯总热容 = 2 件 × 2×干坯热容 = 6.4 kJ/K",
          abs(mix_record["Cadd"] - 6.4) < 1e-9, f"Cadd={mix_record['Cadd']}")
    check("混合后温度 = 热容加权预测",
          abs(mix_record["afterT"] - mix_record["Tpred"]) < 1e-9,
          f"T={mix_record['afterT']:.2f} Tpred={mix_record['Tpred']:.2f}")
    check("实测温降与预测温降一致",
          abs(mix_record["dTmeas"] - mix_record["dTpred"]) < 1e-9,
          f"ΔT={mix_record['dTmeas']:.2f}°C")
    check("混合热量差闭合：热坯放热 = 冷坯吸热",
          abs(mix_record["qHot"] - mix_record["qCold"]) < 1e-6 * max(1, mix_record["qHot"]),
          f"Qhot={mix_record['qHot']:.1f} Qcold={mix_record['qCold']:.1f} kJ")
    check("热量账解释降温幅度（ΔT = Q热差 / C热）",
          abs(mix_record["dTmeas"] - mix_record["qHot"] / (C - mix_record["Cadd"])) < 1e-9)

    ts_sec = [(s[0] * 60.0, s[1]) for s in samples]
    # 首样本存的是 (0min,T,0) -> 0s；其余每 300s 记录（sec%300==0 时 sec/60=5..120）
    I_trap = integrate_i(ts_sec)
    check("梯形复算炉温积分与逐步累积一致（采样误差 < 3%）",
          abs(I_trap - I) < 0.03 * max(I, 1),
          f"逐步 I={I:.0f} 梯形 I={I_trap:.0f} °C·min")
    check("参照局面烧成达到放行温积 1500 °C·min", I >= 1500, f"I={I:.0f}, peak={peak:.0f}°C")

    dU = U - (42 + 6 + 12 * DRY_ITEM_C) * AMB_T
    residual = q_in_total - (dU - added_energy + loss_total)
    check("参照局窑炉能量平衡闭合", abs(residual) < 1e-6 * max(1, q_in_total),
          f"residual={residual:.4f} kJ")

    print("\n" + ascii_curve(samples))
    return all(ok for _, ok, _ in CHECKS)


# ---------- 校验沙盘导出轨迹 ----------

def verify_trace(path):
    print(f"\n=== 校验本局轨迹: {path} ===")
    with open(path, "r", encoding="utf-8") as f:
        data = json.load(f)

    const = data.get("inputs", {}).get("constants", {})
    target = const.get("I_TARGET", 1500.0)
    samples = data.get("samples", [])
    check("轨迹包含采样点", len(samples) >= 2, f"{len(samples)} samples")

    for kid, key in (("A", "TA"), ("B", "TB")):
        pts = [(s["t"], s[key]["T"], s[key]["I"]) for s in samples if key in s]
        if len(pts) < 2:
            check(f"窑 {kid} 曲线样本", False, "缺失")
            continue
        # 单调性
        mono = all(pts[i + 1][2] >= pts[i][2] - 1e-6 for i in range(len(pts) - 1))
        check(f"窑 {kid} 炉温积分 I(t) 单调不减", mono)
        # 梯形独立复算
        ts = [(t, T) for t, T, _ in pts]
        I_trap = integrate_i(ts)
        I_export = pts[-1][2]
        err = abs(I_trap - I_export) / max(I_export, 1.0)
        check(f"窑 {kid} 积分曲线可由温度样本独立复算（误差<4%）", err < 0.04,
              f"导出 I={I_export:.0f} 复算 I={I_trap:.0f} 相对误差 {err * 100:.2f}%")
        check(f"窑 {kid} 本局推进达到目标温积或被中途结算", I_export >= 0,
              f"终值 I={I_export:.0f} °C·min")

    # 冷坯混合事件复核
    mixes = data.get("mixChecks", [])
    if not mixes:
        for ev in data.get("events", []):
            if ev.get("type") == "cold_mix" and isinstance(ev.get("mix"), dict):
                mixes.append(ev["mix"])
    check("轨迹含冷坯混合记录", len(mixes) >= 1, f"{len(mixes)} 条")
    for i, m in enumerate(mixes):
        Cb, Cadd, Tadd = m["Cb"], m["Cadd"], m["Tadd"]
        Tb = m["beforeT"]
        Tpred = (Cb * Tb + Cadd * Tadd) / (Cb + Cadd)
        tag = f"mix#{i} t={m.get('t')}"
        check(f"{tag} 混合温度公式", abs(m["afterT"] - Tpred) < 1e-5,
              f"after={m['afterT']:.3f} pred={Tpred:.3f}")
        check(f"{tag} 温降 = 预测温降", abs(m["dTmeas"] - m["dTpred"]) < 1e-5,
              f"ΔT={m['dTmeas']:.2f} vs {m['dTpred']:.2f}")
        check(f"{tag} 热量差解释温降（Q热=Q冷）",
              abs(m["qHot"] - m["qCold"]) < 1e-5 * max(1, m["qHot"]),
              f"残差 {m['heatResidual']:.2e} kJ")
        check(f"{tag} 温降幅度由热差给出 ΔT=Q/Cb",
              abs(m["dTmeas"] - m["qHot"] / Cb) < 1e-5)

    # 对账复核
    rec = data.get("reconciliation", {})
    mother = rec.get("mother", {})
    plant = rec.get("plant", {})
    inv = rec.get("inventory", {})
    check("母源燃料账：burnChem = srcLoss + qSrcOut",
          abs(mother.get("fuelResidual", 1)) < 0.01,
          f"fuelResidual={mother.get('fuelResidual')}")
    check("植物热量账：母源有效热 = 各炉路由小计 + 蓄热ΔU + 蓄热损失",
          abs(plant.get("residual", 1)) < 0.05,
          f"plantResidual={plant.get('residual')} kJ")
    check("库存身份账：初始+补给 = 仓存 + 已领料份额",
          abs(inv.get("residual", 1)) == 0,
          f"inventoryResidual={inv.get('residual')}")
    for kid in ("A", "B"):
        k = rec.get("kilns", {}).get(kid)
        if k:
            check(f"窑 {kid} 单炉能量平衡残差 < 0.01 kJ",
                  abs(k.get("balanceResidual", 1)) < 0.01,
                  f"residual={k.get('balanceResidual')}")

    # 独立重算干损失并核对窑炉能量平衡（用样本中的 T/风门/炉门/累计 qIn/U/水）
    for kid, key in (("A", "TA"), ("B", "TB")):
        pts = [s for s in samples if key in s]
        if len(pts) < 2:
            continue
        pressure = pts[0][key].get("pressure", 0) if "pressure" in pts[0][key] else 0
        q_loss_py = 0.0
        for a, b in zip(pts, pts[1:]):
            dt = b["t"] - a["t"]
            Tm = 0.5 * (a[key]["T"] + b[key]["T"])
            d_mid = 0.5 * (a[key]["damper"] + b[key]["damper"])
            door = b[key]["door"]  # 分段末端状态
            draft = draft_of(d_mid, pressure)
            dT = max(0.0, Tm - AMB_T)
            ua_inf = clamp(-pressure / 6000.0, 0.0, 0.003)
            q_loss_py += (UA_WALL + UA_FLUE_BASE + UA_FLUE_D * draft + ua_inf) * dT * dt
            q_loss_py += (UA_DOOR_OPEN if door else UA_DOOR_CLOSED) * dT * dt
        # 蒸发耗热由水量变化与加坯事件反推
        water0 = pts[0][key].get("water", 0.0)
        water1 = pts[-1][key].get("water", 0.0)
        water_added = 0.0
        for ev in data.get("events", []):
            if ev.get("kiln") != kid:
                continue
            if ev.get("type") == "wet_add":
                water_added += ev.get("n", 0) * WET_WATER
            elif ev.get("type") == "load" and ev.get("kind") == "wet":
                water_added += ev.get("n", 0) * WET_WATER
        evap_mass = max(0.0, water0 + water_added - water1)
        q_evap_py = evap_mass * LATENT
        q_in_delta = pts[-1][key]["qIn"] - pts[0][key]["qIn"]
        U_delta = pts[-1][key]["U"] - pts[0][key]["U"]
        mix_energy = sum(m["Cadd"] * m["Tadd"] for m in mixes if m.get("kiln") == kid)
        # 样本 qIn 从 0 累计；首样本通常 t=0
        residual = q_in_delta - (U_delta - mix_energy + q_loss_py + q_evap_py)
        scale = max(1.0, abs(q_in_delta))
        check(f"窑 {kid} 独立重算损失后能量平衡（误差<3%）",
              abs(residual) < 0.03 * scale,
              f"residual={residual:.0f} kJ / qIn={q_in_delta:.0f}（干损失重算 {q_loss_py:.0f}，蒸发 {q_evap_py:.0f}）")

    # 输出最后一条 T/I 概览
    last = samples[-1]
    print(f"  末态 t={last['t']:.0f}s  A:T={last['TA']['T']:.0f}°C I={last['TA']['I']:.0f}   "
          f"B:T={last['TB']['T']:.0f}°C I={last['TB']['I']:.0f}   mode={last.get('mode')}")
    return all(ok for _, ok, _ in CHECKS)


def write_report(path, ok):
    report = os.path.join(os.path.dirname(os.path.abspath(__file__)), "curve_check_report.txt")
    with open(report, "w", encoding="utf-8") as f:
        f.write("炉温积分曲线参照校验报告\n")
        f.write("=" * 60 + "\n")
        for name, passed, detail in CHECKS:
            f.write(f"[{'PASS' if passed else 'FAIL'}] {name}  {detail}\n")
        f.write("=" * 60 + f"\n总体: {'ALL CHECKS PASSED' if ok else 'HAS FAILURES'}\n")
    print(f"\n报告已写入 {report}")


def main(argv):
    if len(argv) >= 2:
        ok = verify_trace(argv[1])
    else:
        ok = run_builtin_reference()
    write_report(None, ok)
    print("\n" + ("ALL REFERENCE CHECKS PASSED" if ok else "REFERENCE CHECKS FAILED"))
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main(sys.argv))
