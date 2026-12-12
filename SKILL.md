---
name: jlc-sim-repro
description: Produce a smaller independently reproducible EasyEDA schematic for a failed RC AC check with explicit before and after evidence.
---

# 嘉立创仿真问题复现 Agent

从本目录执行 `npm ci --ignore-scripts`。三个单步案例为 `remove-branch`、`keep-load`、`lost-measurement`。连续案例为 `mixed-branches`；模型通过 README 的顺序生成命令提出候选，工具逐一实算并记录每一步，比较对象始终是原始基线。

1. 执行 `node repro.mjs inspect CASE`，核对测点、频率、增益下限和端点。
2. 根据线路提出一次支路试删并说明理由。用户指定试验支路时，同样先判断它是否可能切断测点。执行 `node repro.mjs run CASE --try R1` 或 `--try R2`。
3. 比较 `result.json` 的原始与候选增益、判据和决定。仅当原超限保留且整段扫频在容差内时选用候选。运行 `node repro.mjs run band-drift --try R2` 可复查单点接近但曲线偏离的反例。可以打开 `selected` 指向的 *.eprj3 工程复查。
4. 输出试删位号、判定理由、选中工程和原始波形。导入其他受支持的嘉立创 RC 工程时，在工作台里填写工程路径和验收条件，再录入计划的试删顺序。自动复算使用从写盘原理图读出的网表与阻容参数，求解器是独立 ngspice。

复现模型验收时保存模型标识、原始计划、执行命令与输出。公开样板可提交模型，密钥或账户信息不得写入案例。
