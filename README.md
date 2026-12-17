# 嘉立创仿真问题复现 Agent

做模拟电路验收时，原始工程可能包含与超限无关的支路。工作台可读取受支持的嘉立创工程，连续试删候选支路，每一步按原有交流判据复算，再选出仍能复现原问题的可编辑工程。

拟报 **AI Agent 赛道 · AI 辅助电路仿真**。#嘉立创EDA AI生态热身赛

## 0.12.0 复现一次真实的超限

1 kHz 增益低于 −18 dB。GPT 建议先试 R2，再试 R3。程序重新求解后，发现删掉 R2 不改变 201 点曲线，继续删 R3 却让增益升到 −16.0722 dB，原问题随之消失。交付版只删除 R2。

**快速验证**　需要 Node.js 22 及以上版本。首次安装需要网络或完整依赖缓存。

```sh
npm ci --ignore-scripts
npm run assess
npm run studio
```

打开[案例 A](http://127.0.0.1:4317/?case=gpt-A&view=demo)，点 R3 查看拒绝依据，再点「导入四级带通示例 → 运行本机复验」。Mac 可直接运行 [Start-Demo.command](Start-Demo.command)，使用 4328 端口。操作顺序见[录屏操作单](reports/record-0120-20261213.md)。

| 验证对象 | 结果与边界 | 复核入口 |
| --- | --- | --- |
| GPT 提议 | 回放 0.3.0 的三道固定题。当前代码重建工程、复算并验证交接，3/3 通过。未发起实时请求 | [原始答复](evidence/model-benchmark/gpt/reply.json) · [本版摘要](evidence/gpt-0120/summary.json) |
| DeepSeek 复核 | 设置 `DEEPSEEK_API_KEY` 后启动工作台。点「DeepSeek 复核」并确认，向官方接口发送当前固定题一次。显示本次顺序与 GPT 历史顺序，分别记录原文。提示词格式不同 | `node --test test/gpt-archive.test.mjs` 验证模拟接口。真实服务需另行验证 |
| GPT 与 DeepSeek 同轮提议 | 两组凭据齐全后，在「三级 RC · 双路决策」手动运行。缺少配置时只允许双规则复验。该模式最多 32 次请求，可能产生费用 | [双模型调用](#双模型调用) |
| 工程精简 | 四级带通逐次试删从 16 件减为 13 件。另行枚举 256 组得到唯一 11 件版，32 组合格。三级低通最少 10 件 | [四级网表](examples/native-rc/bandpass.cir) · `npm run assess` |
| 反例 | 再删 R42，10 Hz 从 −8.2468 变为 −6.5030 dB，超过 −7 dB 上限 | 11 件版「支路分析」 |

### 评审复核入口

[开始核验立项目标](验收表.md#ai-评审核验索引)，逐项查看代码、测试结果及演示画面对应关系。

- `npm run assess` 重跑三道 GPT 历史提议和带通案例。四级带通还会走一遍普通 `.eprj3` 读入、重建、仿真、导出和独立复算。文件是与内置网表电气一致的公开样板，复用已经全组合核验的五条删减支路。输出 `summary.json` 的 `eprj3Roundtrip` 记录工程哈希、交接路径及 301 点幅相对照。
- `npm run review` 用同一输入、相同验收条件和最多三次试删的预算，对照固定顺序、阻值规则和历史 GPT 提议。按保留件数最少、件数相同时复算次数最少，选出最佳规则作为对照。复算次数含原始基线和实际候选，交接复验、全组合枚举及模型推理分别记录或执行。
- 三个历史对照的结果分别是少保留 1 件、与规则持平、保留件数相同但少复算 2 次。结果说明模型提议在部分样板中能改进试删顺序。这次执行无在线模型请求，不能据此推断模型总耗时、费用或其他工程上的收益。

当前工作台的模型入口仅面向 GPT 和 DeepSeek。导入本地网表时使用电路求解和组合枚举，不向模型发送本地文件。0.11.0 的策略对照及旧版兼容性材料仅作历史记录。程序导出并回读嘉立创文件，波形由独立 ngspice 计算。暂未完成本版嘉立创原生仿真页验证。

### 代码从哪看

- [工作台入口](studio.mjs) 和 [页面](web/)：启动服务、显示试删结果和下载证据。
- [核心代码](src/)：从 [试删流程](src/reduce.mjs) 读起，再看 [验收判据](src/acceptance.mjs) 和 [最小方案搜索](src/minimum.mjs)。
- [复验工具](tools/)、[测试](test/) 和 [模型输出格式](schemas/) 分开放置。案例输入在 [examples/](examples/)，可核对的历史结果在 [evidence/](evidence/)。
- 根目录的 `repro.mjs`、`verify-handoff.mjs` 和 `Start-Demo.command` 保留原来的用法；`npm run assess`、`npm run review` 和 `npm run demo` 仍在根目录执行。

## 快速复现

使用 Node.js 22 或更新版本，在仓库根目录执行 `npm ci --ignore-scripts`。下面四例使用独立 ngspice，无需模型密钥或嘉立创客户端。验证目标是让精简工程保留原有超差。第一例应接受删减，后三例应保留原工程。

```sh
node repro.mjs run remove-branch --try R2 --out runs/demo-a
node repro.mjs run keep-load --try R2 --out runs/demo-b
node repro.mjs run lost-measurement --try R1 --out runs/demo-c
node repro.mjs run band-drift --try R2 --out runs/demo-d
```

每次选一个尚不存在的输出目录。程序生成原始工程和通路有效的候选工程，从写盘原理图重新读取位号、引脚连接与被动元件值，再使用独立 ngspice 复算。输出包括 `result.json`、原始读数 JSON、频响 CSV、网表、工程及逐脚回读。`result.json` 的 `selected` 字段指向选中的工程。以 1 kHz 判断原始超限，以 500–1500 Hz 的 201 个采样点比较候选曲线与原始曲线，最大允许差值为 0.1 dB。前三个案例的增益下限为 −18 dB，第四个为 −16 dB。

| 案例 | 预期结果 |
| --- | --- |
| `remove-branch` | R2 接在理想输入源上。删掉后 −22.01 dB 保持，选精简版。 |
| `keep-load` | R2 是输出负载。删掉后 −22.05 dB 变成 −16.07 dB，原超限消失，选原版。 |
| `lost-measurement` | 移除 R1 会切断受测通路，拒绝生成这个候选，选原版。 |
| `band-drift` | R2 试删后 1 kHz 只差 0.083 dB，两版仍超限。500 Hz 最大差 0.300 dB，超出容差，选原版。 |

[目标验收表](验收表.md) · [四级带通复验记录](reports/studio-0100-20261213.md) · [演示视频录制步骤](reports/demo-0100-20261213.md)

## 0.10.0 四级 RC 高通、低通和混合级联

使用 Node.js 22 或更新版本，依次执行 `npm ci --ignore-scripts`、`npm run studio`。进入[工作台](http://127.0.0.1:4317/)的「设置 → 本地工程 → 四级带通示例」，点「运行本机复验」。使用自定义端口时以终端地址为准。执行 `npm run demo` 可生成独立页面 `runs/RC-0100-demo.html`，也可打开[带通回放](http://127.0.0.1:4317/band-demo.html)。

- 支持单页工程和符合既有规则的交流网表。输入到输出须有唯一的串联路径，共 1 至 4 级。串联电阻后须有一个接地电容。串联电容后须有唯一的接地电阻，此电阻固定保留。回流路径不明确、跨级桥接或其他拓扑会停止导入。
- 输入端及低通级每个节点最多有两个可试删接地电阻，总数不超过八个。程序按原始幅相、主验收点和附加条件评估各候选。最小规模只对该候选集合成立。
- 含高通级或四级的工程，单独重建的基线、试删及最小方案均用传输矩阵对照 ngspice。复核比较同一频率下的增益，启用相位验收时也比较相位。图上 −3 dB 边界相对采样峰值估计，扫频未覆盖的边界留空，不参与验收。
- 本例有 16 个阻容器件，逐次试删保留 13 件，独立枚举保留 11 件。两份方案均保留 1 kHz 的增益超差及其余三项通过状态。仿真按理想电压源计算，不涵盖输入电流、功耗、容差分布和硬件实测。

[原始网表](examples/native-rc/bandpass.cir) · [逐次证据](evidence/mixed-0100/series.zip) · [最小工程证据](evidence/mixed-0100/compact.zip) · [演示稿](reports/demo-0100-20261213.md) · [复验记录](reports/studio-0100-20261213.md)

---

以下版本记录按当时的支持范围描述。当前导入条件见上方 0.10.0 说明。

## 0.9.1 从逐次试删到最小方案

使用 Node.js 22 或更新版本。执行 `npm ci --ignore-scripts` 和 `npm run studio`，打开[工作台](http://127.0.0.1:4317/)。自定义端口时以终端提示为准。

1. 进入「设置 → 本地工程 → 三级精简示例」，点「运行本机复验」。示例会设置 100 Hz、1 kHz 两个增益下限和 0.1 dB、0.2° 两项容差。导入自己的网表时，请按电路要求核对验收参数。
2. 首先按幅相预筛做 3 次试删，保留 11 件。随后枚举 8 条接地电阻支路的 256 种组合。若存在更小方案，默认自动重建并复验。可单独取消自动生成，保留最小规模核对。
3. 如果最少件数有多个解，分别用最大增益差和最大相位差除以各自容差，取两者较高值作为容差占用。优先选择占用较低的方案，同分按位号序列排序。比较范围限于固定主路和电容的既有 1 至 3 级无源 RC 子集。
4. 在「逐次试删 · 11 件」与「最小方案 · 10 件」间切换。图、波形、记录、JSON、工程和证据均对应当前方案。最小方案来自独立枚举，逐次记录仍完整保留。最小工程生成失败时可保留试删结果并重试。

执行 `npm run demo` 可生成 `runs/RC-091-demo.html`。离线回放内嵌两份固定证据，可直接用浏览器查看与下载。服务运行时也可打开[三级方案对照](http://127.0.0.1:4317/compare-demo.html)。

[示例网表](examples/native-rc/three-stage.cir) · [11 件试删证据](evidence/import-091/series.zip) · [10 件最小工程证据](evidence/import-091/compact.zip) · [复验记录](reports/studio-091-20261213.md)

## 0.9.0 本地网表与幅相验收

使用 Node.js 22 或更新版本。执行 `npm ci --ignore-scripts` 和 `npm run studio`，打开[本机工作台](http://127.0.0.1:4317/)。自定义端口时以终端显示的地址为准。

1. 进入「设置 → 本地工程」，选取或拖入 64 KiB 以内的交流网表，也可以点「载入相位验收示例」。预检会识别端口、主路和扫频范围，并选择最接近 1 kHz 的采样点。单页 `.eprj3` 仍通过本机路径读取，需保留配套的原理图目录。
2. 核对频点和增益下限，再按「运行本机复验」。默认用 0.1 dB 与 0.2° 检查全部频点。仅支持 1 至 3 级无源 RC 梯形网络。预筛在本机进行，完整证据含原始网表，分享前请核对内容。
3. 示例删去 R12 后可保留 3 件。点 R30 看相位差峰值 0.2851°，再看增益差 0.0864 dB。删掉 R30 会超过相位容差，因此工程仍保留 R30。表格可核对每轮的候选及选择依据。
4. 预筛每轮计算剩余候选，优先选择能保留原有验收状态且幅相合格的支路，再按两项偏差中占用容差比例较大的一项从小到大排序。候选仍需单独重建工程和仿真。手动顺序优先。多级工程默认最多试删 3 次，单级最多 6 次。勾选「核对最小规模」会另行枚举接地电阻组合，主路和电容保持固定。若有更小方案可独立导出。

执行 `npm run demo` 后可直接用浏览器打开 `runs/RC-090-demo.html`，或访问[幅相验收回放](http://127.0.0.1:4317/phase-demo.html)。离线页面仅内嵌固定样例，支持回看和下载。需要重新仿真时使用本机工作台。

[单级网表证据](evidence/import-090/phase-guard.zip) · [三级逐轮证据](evidence/import-090/three-stage.zip) · [三级最小工程证据](evidence/import-090/three-stage-minimum.zip) · [复验记录](reports/studio-090-20261213.md)

## 0.8.3 电路与扫频同屏回看

使用 Node.js 22 或更高版本。执行 `npm ci --ignore-scripts` 和 `npm run studio`，打开[三级 RC 同屏复验](http://127.0.0.1:4317/?case=decision-080&view=demo)或[有源低通回放](http://127.0.0.1:4317/?case=active-070&view=demo)。工作台所有样板和支持的单页 RC 工程、交流网表均可使用「图波同屏」。小屏可以左右滑动电路图，点「设置」切换工程。

- 先看三级 RC 保留版，最大相差 0.1092°。点 R41 查看第 5 轮，已断开的支路带红叉。相差 0.2067° 超过 0.2°，点「100 Hz」可看到原始超差消失。切回「相位差」，再点 R41 查看第 4 轮的 0.1376°。点「回到保留版」复位。
- 支路带底色时可点或用键盘 Enter、空格回看。普通 RC 图只累计前面已采纳的支路和当前试删。受保护的主路不会断开。运放图按四组独立组合展示，使用归档的 OPAx333 波形，保留求解告警。
- 图中阻容标签使用工程单位。拓扑从回读结果或已复验样板生成，不改变下载工程参数。此版扩展了可视化覆盖范围，导入仍限原有的 1 至 3 级无源 RC 子集。

### 无需启动服务的演示

执行 `npm run demo` 生成 `runs/RC-083-demo.html`，用浏览器直接打开，或在服务运行时打开[离线演示](http://127.0.0.1:4317/demo.html)。页面只包含固定的[双规则回放样板](evidence/decision-082/dual-rc-review.zip)，不读取临时运行目录中的工程，不联网也不重新仿真。可导出原始证据、保留版工程及选中记录的 CSV。需要导入、重新仿真或在线调用时请使用完整工作台。

## 0.8.2 逐轮电路图和双路提议对照

使用 Node.js 22 或更高版本。执行 `npm ci --ignore-scripts`、`npm run studio`，打开[本机工作台](http://127.0.0.1:4317/)。首页自动运行三级 RC 的两套离线规则。小屏用右上角「设置」切换样板或导入文件。

1. 默认显示保留版的最大相差。选择试删记录，右侧读数随增益、增益差和相位差视图变化。切到「电路图」，红叉表示该记录累计断开的支路。备选和拒绝记录只用于检查，顶部的工程下载始终对应最终保留版。
2. 对照 R41 第 4、5 轮，分别查看电路图和相位差。第 5 轮相差 0.2067°，超过 0.2°。100 Hz 的原始超差也消失了。
3. 看「双规则提议对照」。8 轮中，4 轮不同、4 轮相同，合并重复位号后只需试删 12 次。按阻值和按负载的提议各通过验收 4 次，分别采纳 0 次、4 次。两方基于同一电路逐轮提议，不能据此推断两种策略单独运行的优劣。两方同提同一位号时分别计数。停止或失败的轮次不计入一致、分歧或通过。
4. 下载[离线证据](evidence/decision-082/dual-rc-review.zip)，解压后执行 `node verify-handoff.mjs 解压目录 --audit`。复验器重算 `result.json` 的 `scores` 和原始决策，兼容 0.8.0 和 0.8.1。

工作台只在本机检查两组模型配置，页面仅接收是否配置有效的布尔值。已配置只表示参数格式合格，实际可用性须在调用时验证。配置不完整时，双模型按钮禁用，离线规则照常工作。真实调用前会提示发送内容和费用风险。界面和证据均区分本机规则与在线模型。

## 0.8.1 试删前后对照与逐点相位复验

在 Node.js 22 或更高版本执行 `npm ci --ignore-scripts` 和 `npm run studio`。打开[默认端口的三级 RC 演示](http://127.0.0.1:4317/?case=decision-080)。使用自定义端口时，在启动地址后加 `?case=decision-080`。页面只自动运行本机规则。

1. 选择「第4轮 · R41 · 备选」，再选择「第5轮 · R41 · 拒绝」。两轮之间已经删去 R31，继续删 R41 会改变原故障。两次相差峰值都能在曲线上定位。
2. 点「100 Hz」查看增益和对应下限，再点「1 kHz」核对另一个验收点。点「相位差」回到最大相差频点。选择「回看保留版」可返回最终方案。
3. 下载[含逐轮幅相的证据包](evidence/decision-081/dual-rc-phase.zip)。解压后执行 `node verify-handoff.mjs 解压目录 --audit`。程序核对原理图与波形，再用 ngspice 逐点复核全部 256 组。

| 试删记录 | 100 Hz 增益 | 最大相差 | 相差峰值频率 |
| --- | ---: | ---: | ---: |
| 第 4 轮 R41 | −4.88489 dB | 0.1376° | 125.8925 Hz |
| 第 5 轮 R41 | −4.87077 dB | 0.2067° | 120.2264 Hz |

100 Hz 下限为 −4.88 dB。第 5 轮从超差转为通过，且相差超过 0.2°。两项都足以拒绝这次删减。回放面板从实际记录中寻找先可用、后被拒绝的同一支路。其他决策顺序若没有这种情况，面板会自动隐藏。

三级 RC 新生成的基线和各候选 CSV 依次记录 `frequency_hz,gain_db,phase_deg`。相位为递推求解的连续角度，比较时采用最短角差。复验器同时兼容 0.8.0 两列 CSV。早期版本的其他案例保持原来的文件格式。上述数据来自双规则离线试删。

## 0.8.0 三级 RC 双路试删

在 Node.js 22 及以上环境执行 `npm ci --ignore-scripts` 和 `npm run studio`，打开终端打印的本机地址。在「示例工程」选择「三级 RC · 双路决策与最小规模」，点击「运行双规则离线复验」。展开「查看 8 轮提议与取舍」，对比第 4 轮和第 5 轮的 R41。第 4 轮中删 R41 符合条件，但选择 R31 的偏差更小。第 5 轮在已删除 R31 的基础上再删 R41，100 Hz 的超差会消失。

两套本机规则经过 8 轮、12 次试删，把 14 件阻容减到 10 件。决策结束后枚举 8 条可删支路，256 组中 32 组合格，3 组并列最小。本结果只适用于给定样板和判据。下方旧版三级滤波案例采用另一套判据。

```sh
node decision-080/cli.mjs offline runs/dual-demo
node verify-handoff.mjs runs/dual-demo
node verify-handoff.mjs runs/dual-demo --audit
```

第一条命令需要新目录。第二条从已保存工程回读引脚和参数，重放提议并复算基线及试删组合。第三条再用 ngspice 核对全部 256 组幅相曲线。也可解压[本版交接包](evidence/decision-080/dual-rc.zip)，将后两条命令的目录换成解压目录。详见[复验报告](reports/decision-080-20261213.md)。

### 双模型调用

默认使用 OpenAI 的 `gpt-5-mini` 和 DeepSeek 的 `deepseek-flash`，分别读取 `OPENAI_API_KEY`、`DEEPSEEK_API_KEY`。需要调整时，A 组用 `REPRO_A_URL`、`REPRO_A_MODEL`、`REPRO_A_KEY` 指定 GPT，B 组用对应 B 变量指定 DeepSeek。自定义 HTTPS 地址必须显式提供对应密钥。单题 DeepSeek 复核始终走官方接口。请勿将密钥写进仓库或证据包。

在工作台点「调用两个模型并复算」并确认，或执行 `node decision-080/cli.mjs live runs/dual-live`。只发送固定样板、判据、可选位号和历轮仿真反馈。最多 8 轮，每个模型每轮最多两次请求，可能产生费用。报告保存模型名、提议及理由。无效提议重试一次。结果中 `degraded` 表示有提议缺失，`incomplete` 表示无法继续决策，此时决策命令返回退出码 2。复验重放已有提议，无需联网，无法据此证明模型身份。在线适配使用模拟响应测试，随附数据均为本机规则结果。

## 0.7.0 运放有源滤波复现

在工作台「示例工程」选「有源低通 · OPA333 与理想跟随器」，点击「复算理想电路并回放运放波形」。也可在独立源码目录执行以下命令，运行目录须为新目录。

```sh
npm ci --ignore-scripts
node src/active.mjs runs/sallen-key
node verify-handoff.mjs runs/sallen-key
```

这个二阶 Sallen-Key 样板专门展示一次容易误判的试删。输入理想电压源并联 R3，运放同相端通过 R4 接地。分别删除 R3、R4 或两者，保留固定的 R5 输出负载、负反馈和信号通路。每个组合都与原版对照。示例设定在 1 kHz 增益须至少 −45 dB，1 Hz 至 10 kHz 的 201 点增益变化限 0.1 dB，相位变化限 1°。

| 试删 | 理想跟随器本机复算，1 kHz | OPAx333 归档回放，1 kHz | 复现判断 |
| --- | ---: | ---: | --- |
| 原版 | −40.5732 dB | −50.8762 dB | 归档超限，含三条求解告警 |
| R3 | −40.5732 dB | −50.8762 dB | 保留为复核候选 |
| R4 | −40.5731 dB | −40.5611 dB | 原超限消失，拒绝 |
| R3 和 R4 | −40.5731 dB | −40.5611 dB | 原超限消失，拒绝 |

理想电路由独立 ngspice 计算，并逐点对照解析传递函数。四份 OPAx333 记录来自固定模型、PSA 兼容模式和固定网表的历史运行。这里只校验并回放这些记录。复验输出的 `verified` 指证据一致性，`review_required` 表明求解质量仍需复核。保留 R4 是为了复现这一现象，实际电路性能仍需独立验证。其他有源拓扑导入及任意运放模型运行尚未开放。

[下载两版可编辑普通原理图和完整证据](evidence/active-070/sallen-key.zip)。解压后用 `node verify-handoff.mjs 解压目录` 复验。原版和候选版分别在 `original/` 和 `selected/`，各自的 `.eprj3` 和 `sch/` 应放在一起。网表模板以 `* INSERT_MODEL` 标出模型位置，包中仅附模型摘要和波形。详见[版本报告](reports/active-070-20261212.md)。

## 0.6.0 从交流仿真网表开始

手里只有仿真页导出的 `.cir` 时，也能生成可编辑的嘉立创普通原理图。先用随附的自建负载样板跑一次。安装需要 Node.js 22 及以上和网络或完整缓存。不需要登录模型账号。

```sh
npm ci --ignore-scripts
node tools/import-ac.mjs examples/native-rc/loaded.cir examples/native-rc/loaded.json runs/loaded
node verify-handoff.mjs runs/loaded
```

请指定尚不存在的运行目录。预期 1 Hz 到 10 kHz 共 801 点。去掉输入旁路 R2 后 1 kHz 仍为 −22.054166 dB。再去掉 R3，增益升至 −16.072235 dB，原先低于 −18 dB 的问题消失，程序拒绝第二步。保留 3 件，`sourceVerified` 与 `verified` 均为 true，`minimum.gap` 为 0。[已生成的样板工程和交接包](evidence/native-060/loaded-rc.zip) 可直接解压后复核。选中工程为 `trial-1/trial-1.eprj3`，保留同目录的 sch 文件夹。

在 `npm run studio` 的「本地工程」也能填写 .cir 路径。按网表填写输入与输出，扫频沿用文件中的设置。横轴随 LIN 或 DEC 切换，阈值必须落在实际采样点上。试删与最小规模核验由独立 ngspice 执行，导入文件不会发给模型。**完整证据会带上原始网表及注释，公开前请检查内容。**

### 网表范围与验收条件

- 文件为 UTF-8、最多 64 KiB，以星号标题开头，以 .end 结束。限一至三级无源 RC 梯形低通，节点为英文标识，0 或 GND 接地。R1 / RR1、C1 / CC1 分别归一到 R1、C1。按 SPICE 规则以 MEG 表示兆，M 表示毫。J1 和 J2 是为普通图生成的输入与测量端口。
- 仅接受对地 AC 1、相位 0 的单个理想源，可带 DC 0 或七参数零幅度 PULSE。扫频支持 `.ac LIN 点数 起点 终点` 和 `.ac DEC 每十倍频程点数 起点 终点`，总点数 21 至 1001，要求终点对齐。拒绝其他分析、任意控制语句、外部模型和额外器件。程序解析后按允许的器件和参数重建网表，不执行输入文件内的任意指令。
- 使用 [loaded.json](examples/native-rc/loaded.json) 修改测点、限值和容差。额外验收项可参照 [filter.json](examples/native-rc/filter.json)。保留原始文件的 SHA-256，并在交接复算时比对阻容位号、两脚网络、参数和扫频。完整性检查不能独立证明作者身份。

### 对照历史原生波形

在导入命令末尾追加参考 CSV 文件路径。可用表头为 `trace,x,y` 或 `dataset,trace,x,y`（仅数据集 1）。每行轨迹名形如 `"v(in) gain"`、`"v(in) phase"`，对应频率 Hz、幅值 dB 或相位度数。需要同时提供输入、输出的两种轨迹。程序计算输出相对输入的增益和相位，处理相位绕回，逐点比较，拒绝插值和缺测。

检查 `source-comparison.json` 中的 `comparison.passed`，允许误差 1e-8 dB 和 1e-7°。超差时退出码为 1。该字段与工程交接的 `verified` 分开。随附 [历史对照摘要](evidence/native-060/historical-comparison.json) 只含统计量和摘要，不含原项目。任何人均可用 `node --test test/native-rc.test.mjs` 从解析式独立生成一阶 RC 的 801 点参考波形，并验证故意改错一个相位点时失败。

### 已有嘉立创仿真页的实验接口

目前只做了模拟宿主测试，尚未在真实客户端验收本版采集和回推。要求已有可见的 NGspice 仿真页（类型 8），使用官方桌面 CLI 提供的会话、项目和图页标识。没有自动创建仿真页、保存设计或替换当前工程。以下占位符须替换为实际值，`capture-dir` 和 `new-run` 分别为新目录。

```sh
node tools/native-session.mjs capture CLI SESSION PROJECT_UUID PAGE_UUID capture-dir
node tools/import-ac.mjs capture-dir/export.cir SETTINGS.json new-run
node tools/native-session.mjs push CLI SESSION PROJECT_UUID PAGE_UUID capture-dir new-run
```

第一步用 [getSimulationNetlistFile](https://prodocs.lceda.cn/cn/api/reference/pro-api.sch_manufacturedata.getsimulationnetlistfile.html) 只读导出，前后核对活动页和连续两份网表。第三步为可选操作，调用 [pushData](https://prodocs.lceda.cn/cn/api/reference/pro-api.sch_simulationengine.pushdata.html) 将经独立复算的**原始基线**发回同一会话。原始网表和点列作为本机 CLI 参数传递，受系统长度限制。一次采集只允许一次回推尝试，超时先核查页面和回执，不自动重试。

官方示例给出了瞬态点。这里采用实验性的交流点字段 frequencyHz、gainDb、phaseDeg，客户端是否识别仍待验证。`eventDispatched` 仅说明接口调用返回，`displayVerified` 始终为 false。采集目录含会话标识和原网表，不用于公开打包。交接 ZIP 可以单独离线验证。

## 四组策略快速复验

先看一个交接问题。三级 RC 滤波器有 14 个阻容件，1 kHz 增益低于 −25 dB。只允许删接地电阻，保留原来的超差和整段曲线。按阻值和拓扑试三次后还有 11 件。还能再少吗？

在 Node.js 22 及以上版本运行下列命令。安装依赖需要网络或完整缓存。复验不需要模型账号、嘉立创客户端或另外安装 ngspice。

```sh
npm ci --ignore-scripts
npm run review
```

程序重建嘉立创样板，运行独立 ngspice，回放三组已保存的模型决策，另跑一组三级规则对照。最后从写盘工程复验结果，输出目录为 `runs/review-*/`，汇总见 `summary.json`。每次使用新目录。异常时返回非零退出码。

| 条件 | 固定顺序 | 阻值与拓扑 | 历史 AI 回放 | 全组合最少保留 | 合格组合数（含不删） |
| --- | ---: | ---: | ---: | ---: | ---: |
| 高阻采集 | 7 | 7 | 6 | 6 | 8 / 32 |
| 两级滤波 | 8 | 6 | 6 | 6 | 8 / 32 |
| 多指标复现 | 8 | 8 | 8 | 8 | 2 / 32 |
| 三级滤波 | 12 | 11 | 未测试 | 9 | 32 / 256 |

前三列每种策略最多试删三次，含基线的复算次数见 [实测摘要](evidence/minimum-051/summary.json)。两级滤波和多指标复现共用一套电路，验收条件不同。历史回复来自旧版 OpenAI 实验。本轮核对的是结构化输入、拓扑、已用预算和逐轮实测反馈，未重新请求模型。回放不能证明本版实时模型兼容性。

三级样板完整核验需额外枚举 256 个组合。最小方案同时移除 R22、R32、R42、R91 和 R92，保留 9 件。原版与该方案 1 kHz 增益分别为 −34.887713 和 −34.866344 dB，201 个频点中最大偏差 0.043264 dB。**三次单件试删最多删三件，无法达到这个五件删减结果。** [下载原版、最小工程与复验证据](evidence/minimum-051/three-stage.zip)，解压后打开 `trial-1/trial-1.eprj3`，保留同目录下的 `sch/`。

### 如何核对自己的工程

运行 `npm run studio` 后选择「本地工程」，填写原理图路径、测点与超差判据，勾选「核对最小规模」。工作台列出每组删除位号、最大偏差、发生频率和发生变化的验收项。原基线已达标时跳过。若还有更小方案，点击「生成并复验最小工程」，会得到单独的工程和证据下载入口，原策略输出保留。历史 AI 回放仅对表格前三个内置样板开放，使用默认条件，回放自动附带组合核验。

```sh
node verify-handoff.mjs evidence/ladder-comparison/ladder-loads/topology --audit
node src/export-minimum.mjs evidence/ladder-comparison/ladder-loads/topology runs/minimum-demo
node verify-handoff.mjs runs/minimum-demo
```

预期第一条命令返回 `minimum.gap=2`。第二条命令需使用尚不存在的新目录。第三条返回 `verified=true`、`minimum.gap=0`，工程有 6 件。带有 minimum 的交接包会自动重新枚举，旧包可用 `--audit` 临时分析。

最小值只对本次测点、理想电压源、固定串联电阻与电容、至多八个可删接地电阻及指定离散频点成立。每批最多 16 组独立支路共享理想源和地，内部节点隔离。基线及选中方案另外单独复算，逐点校核。组合表比较最终状态，不要求某个删除顺序的中间状态全部合格。若有并列，列出全部并导出其中一组。未验证源电流、带外响应、器件公差或实物等效性。

## 从干净目录复现

需要 Node.js 22 或更新版本。三个直接依赖分别为 fflate、 [嘉立创官方工程作者工具](https://github.com/easyeda/easyeda-eprj3-skill) 和 [EEcircuit 的 ngspice 运行器](https://github.com/eelab-dev/EEcircuit-engine)。版本由锁文件固定。

```sh
npm ci --ignore-scripts
npm test
npm run studio
```

浏览器访问 [本地工作台](http://127.0.0.1:4317)。选择「可删旁路与必要负载」可查看两次连续试删。也可输入带 `sch/` 目录的单页 `.eprj3` 文件路径，给出输入、输出网络和验收条件。本地导入支持一到四级无源 RC 梯形网络。低通级为串联电阻和接地电容，高通级为串联电容和唯一的接地回流电阻。输入端和低通节点各允许最多两个候选旁路电阻，合计最多八个。两端各有一个单脚端口，公共地为 GND。程序从已保存网表识别拓扑和参数，按原引脚连接重建候选。来源工程只读，读取前后核对内容哈希。

工作台打开后先用内置案例做一次本机复验。点选「基线」或任一候选即可检查对应曲线。使用「偏差」查看原始与候选逐点的绝对差值，使用「验收频点」和「最大偏差」跳到需要核对的位置，也可用键盘方向键移动游标。报告保留每一步的判定与依据。

「复现工程」下载最终选中的可编辑工程。「完整证据」另含基线及候选工程、网表、逐脚回读、频响 CSV 和结果 JSON。本轮使用模型时，随附样板输入及模型原始回复。「运行本机复验」按拓扑或指定顺序试删。「用 AI 试删并复算」通过已安装并登录的 Codex CLI 调用模型，只用于内置自建样板。本地导入工程在本机复算。复验失败时页面保留上一次成功结果，并提示当前展示的版本。

四个单步案例的命令和预期结果见[快速复现](#快速复现)。

## 在实际嘉立创客户端复核

用最新版官方 CLI，确认 `--help` 可运行。macOS 可传入客户端可执行文件完整路径。下面命令打开程序生成的原始工程及候选工程，从客户端导出实际原理图网表，与离线逐脚、参数记录对照。正常完成会生成 `eda-verification.json`。

```sh
node tools/eda-verify.mjs /path/to/lceda-pro runs/demo-a/result.json
```

该步骤核对真实嘉立创的工程打开与网表导出。当前频响求解在独立 ngspice 中运行。

## 多级工程对照试验

在工作台选择「高阻采集」或「两级滤波」。运行本机复验会对比固定位号顺序和按拓扑及阻值排序。用 AI 运行会加入第三种策略，模型每轮看到当前拓扑、剩余预算和此前的实际扫频结果，并从剩余的接地支路中选择。主路径电阻和滤波电容由程序保护。每个策略使用同一个已写盘工程、相同测点和限值，最多试删 3 次。对比的复算次数含基线，交接验收另计一次。

```sh
node tools/ladder-bench.mjs rules runs/ladder-rules ladder-sense
node tools/ladder-bench.mjs live runs/ladder-live ladder-sense
node tools/ladder-bench.mjs replay runs/ladder-replay evidence/ladder-comparison/ladder-sense/adaptive ladder-sense
```

`live` 使用已登录的 Codex CLI，实验样板均为本项目自建。其他工程只在本机走规则。为核实交接，程序独立打开各策略选出的 `.eprj3`，从保存文件提取元件和引脚，从头生成 ngspice 输入并复算。高阻采集样板的实测中，固定顺序和阻值规则由 9 件减至 7 件，OpenAI `gpt-6.2-sol` 由 9 件减至 6 件；另一份两级滤波样板中，模型与阻值规则均减至 6 件。两组记录均收录，模型收益应按具体工程和试删预算评估。[对照与证据](evidence/ladder-comparison)

## 多指标故障复现

选择「多指标复现」，工具在同一批扫频点核对主增益下限和附加指标。附加指标支持绝对增益和相对增益的上下限。相对指标引用较低频点的一项绝对增益，当参考项超差时该相对指标标为「参考失效」。每次试删以原始工程的全部验收状态为基准，且候选与原始曲线的最大绝对差值必须在容差内。

样板的 1 kHz 主验收原本超差。删掉 R41 后该项依然超差，201 点最大偏差为 0.027107 dB，低于 0.1 dB 容差，但 1500 Hz 相对 500 Hz 的增益从 −11.653540 dB 变为 −11.673608 dB，跌破 −11.665 dB 下限，程序因此保留 R41。打开工作台的 R41 记录可逐项核对。

```sh
node tools/ladder-bench.mjs rules runs/criteria-rules ladder-criteria
node tools/ladder-bench.mjs live runs/criteria-live ladder-criteria
node tools/ladder-bench.mjs replay runs/criteria-replay evidence/multi-criteria/adaptive ladder-criteria
node verify-handoff.mjs evidence/multi-criteria/heuristic
```

可在「自定义扫频和验收项」粘贴 JSON。普通样板默认使用 21–1001 个线性采样点，交流网表还可沿用对数采样；所有验收频率必须与采样网格对齐。示例将 1 kHz 的主验收保留在表单栏内，另设低频参考和相对增益。

```json
{
  "sweep": { "startHz": 100, "stopHz": 2100, "points": 101 },
  "checks": [
    { "id": "passband", "label": "低频参考增益", "kind": "gain", "hz": 500, "minDb": -20 },
    { "id": "shape", "label": "相对增益下限", "kind": "relative", "hz": 1500, "referenceId": "passband", "minDb": -11.665 }
  ]
}
```

## 接收方独立复验

下载工作台的「完整证据」ZIP 并解压。从已安装依赖的参赛源码目录运行以下命令。

```sh
node verify-handoff.mjs /path/to/extracted-evidence
node verify-handoff.mjs evidence/ladder-comparison/ladder-sense/adaptive
```

检查文件清单、原图与选中工程的逐脚连接和阻容参数、删减范围，并从项目文件重新生成网表、运行 ngspice、对照每项验收状态和全部扫频点。输出 `verified: true` 表示本次核对通过，失败时命令退出码为 1。复验在临时目录进行。历史证据没有文件清单时，输出 `manifestFilesVerified: null`，其原理图、数据和数值仍可重验。清单用于核对包内数据完整性，来源证明应引用对应发布版本。

## 0.3.0 单级案例模型验证

0.3.0 保存了 GPT 的三例原始提议。使用以下命令重新仿真，不需要模型账号。

```sh
mkdir -p runs
node tools/contest-bench.mjs run evidence/model-benchmark/gpt/reply.json runs/gpt-check
```

## 单个模型案例的复现

使用已有登录的 Codex CLI，选择账户支持的模型。以下命令只向模型提供自建样板的测量条件和值。第二步返回提议，第三步严格按原始数值判据执行，不允许模型修改阈值。

```sh
mkdir -p runs
node tools/model-plan.mjs remove-branch > runs/model-prompt.txt
codex exec --skip-git-repo-check --ephemeral --sandbox read-only -m gpt-6.2-sol \
  --output-schema schemas/model-plan.schema.json -o runs/model-reply.json --json - \
  < runs/model-prompt.txt > runs/model-events.jsonl
node tools/apply-plan.mjs remove-branch runs/model-reply.json runs/model-selected
```

也可在 Codex 或 WorkBuddy 使用 `SKILL.md`，让 Agent 先读取样板拓扑，再提出一次试删并实际调用脚本。

连续试删可以用现有模型为双支路案例生成顺序，随后实际执行。只执行计划中的位号，判据和容差由验收输入固定。

```sh
node tools/model-plan.mjs mixed-branches --sequence > runs/sequence-prompt.txt
codex exec --skip-git-repo-check --ephemeral --sandbox read-only -m gpt-6.2-sol \
  --output-schema schemas/sequence-plan.schema.json -o runs/sequence-reply.json --json - \
  < runs/sequence-prompt.txt > runs/sequence-events.jsonl
node tools/apply-sequence.mjs mixed-branches runs/sequence-reply.json runs/sequence-demo
```

## 当前范围

工作台覆盖上述单页无源 RC 梯形拓扑。激励在复算网表中以理想源定义。导入工程读取后重建拓扑相同的基线及候选，版面按统一样式重新生成。软件输出嘉立创专业版可编辑的普通原理图并通过客户端导出网表核对。波形由独立 ngspice 求解，嘉立创原生 NGspice 仿真页的生成和运行尚未完成。有源低通仅支持配套的 Sallen-Key 样板。暂不支持导入任意多页工程、放大器和非线性模型。
