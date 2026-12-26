# 漫画翻译项目 · 决策记录（2026-12-16）

> 状态：**已生效**。本文是项目架构与取舍的最高依据；任何架构变更前必须先读本文。
> 适用范围：open-translator 的浏览器端、Node 3210 网关、手机/PC 视觉节点、云端 OCR/翻译调用与后续里程碑。
> 维护规则：决策变更时新增一条 ADR 并注明日期，不直接改写既有结论。

## 0. 一页纸

- 换了目标函数：从“单页 ≤45s”改成 **每页人工分钟 ↓ + 一次通过率 ↑**。
- 换了架构定位：**手机不是“第二台电脑”，是只会算张量的板子；浏览器是唯一的几何与渲染真相源**。
- 换了修图策略：先分类填充类型，再路由（白→直填、纹理→MI-GAN、拟声→只遮字、精修→LaMa）。
- 结论：模型调用量 ↓60%+，单页 60–90s → 11–14s，PC 不再常驻任何模型。

## 1. 六个误解 → 六个决定

| 误解 | 决定 |
|---|---|
| M1 “手机算力”是目标 | 它是手段，且只对张量运算成立 |
| M2 4GB 需要极致工程 | 那套懒加载/gc/内存池是“本机跑模型”的症状，整层删除 |
| M3 越像专业软件越好 | 主界面是队列+复核，画布是详情页 |
| M4 质量靠人眼 | 质量是可计算的指标（见 M0） |
| M5 一个分支装下所有进展 | 工作单元必须能独立合并 |
| M6 先做底层再验证核心 | 先证明一页能翻好（R-09 未过，不加新功能） |

## 2. ADR 决策记录

| ID | 决策 | 关键理由 |
|---|---|---|
| ADR-01 | 白气泡几何 = 浏览器经典 CV（近白连通域 + 椭圆拟合 + 白描边环），全分辨率 | letterbox 下采样丢小假名；分块会切断气泡 |
| ADR-02 | 非白气泡 = CTD @1024，输入由浏览器缩好再发 | 检测不需要全页；信息注定要丢就早点丢 |
| ADR-03 | OCR = 云端 VLM 逐泡，不本地化 | 4GB + 拟声词准确率 |
| ADR-04 | 翻译 = 云端 LLM 整页一次 + 术语表 + id 回写 | 上下文决定质量 |
| ADR-05 | 修图按填充类型路由：白→直填(43ms)；纹理→MI-GAN@512；拟声→只遮字；LaMa 降级为“精修此框” | 调用量 ↓60%，白泡质量更高 |
| ADR-06 | 裁图/合成/排版/导出全部留在浏览器 | 渲染真相只在浏览器；排版引擎不可移植 |
| ADR-07 | 导出 = 浏览器分块（512 tile）→ JPEG 流 → PDF/ZIP | 峰值 200MB→1MB，4GB 够用，12GB 买不到东西 |
| ADR-08 | 运行时统一 ONNX Runtime；PC 不再跑模型，手机 = ORT-Android + XNNPACK（需验证分区回落） | 不用 QNN（FFT 不支持）/ NNAPI（废弃）/ OpenVINO（无 AVX2） |
| ADR-09 | 禁止 VLM 输出几何坐标 | 读字可交给模型，几何不能 |
| ADR-10 | PC Python worker 降级为 CI 预言机（同图比对 IoU ≥0.9/0.85） | 手机是唯一生产实现，消灭移植漂移 |
| ADR-11 | OCR = 云端逐泡裁切 + 本地“文字紧裁 + 单列无损拼版 + text_recognition 顺序回填”（一张拼版 = 1 个计费页）；仅当“段落数 == 格数”时按顺序回填，段落数不符/截断/空段一律整张退回逐泡；缺格/歧义不猜；裁图哈希缓存 | 官方按成功页数计费；真实 Key 实测：rich_layout 对拼版/整页只返回 image 区域拿不到文字，坐标归属不可行；文字紧裁 + 单列拼版 + text 识别三张样张均 1 次调用/1 页/0 退回，38/38 框归属正确。不缩小裁图、几何真相仍在本地 |
| ADR-12 | OCR 批量拼版降级为**实验性开关**（默认逐块单泡识别，接口 `batch:true` 才拼版，且只收“一框一块”的框） | 真实本子 8 页实测拼版段落不稳、与单框识别相似度仅 0.41–1.00、部分页输出截断；默认关闭以保证准确率 |
| ADR-13 | 视觉节点裁块只保留**列拆**（`_split_crop` 停用行拆）、`/crops` 支持 `split`（默认 `true`，`false` 仅调试）；单框 OCR 输出 `finish_reason=length` 或清理后 >4000 字一律判空并走 text/rich 兜底 |
| ADR-14 | 无对白页：检测到 0 框且本页无旧框时写 `page.noText=true`；阶段状态视为完成/跳过、批量处理不阻塞、导出保留原图；页面队列显示「无对白页」；手动画框或重跑检测到框即恢复。未打标记的空框页仍按“未开始”处理 | 用户确认真实本子第 7 页是纯拟声词、无对白的页面（0 框属正常）；但旧逻辑把 0 框页判为“未开始”，批量处理会停在该页（`runOcrStage` 返回 false）。保留 P0 保护：已有框的页检测 0 框不覆盖、不标 noText，避免把检测失败当无对白页 |
| ADR-15 | OCR 空结果重试策略：只有“保护判空”（`finish_reason=length` 或 >4000 字）且两种 purpose 均未读出时，才用首选 purpose 最多补 1 次（+1 调用，`stats.guardRetries`）；纯空白/模糊裁块的空返回不自动重试，由「补全空白原文气泡 / 重识此框」手动触发 | 真实本子第 4 页 box1 的一列曾出现 rich 截断 + text 复读（两次都被保护判空）而丢字；截断/复读是明确的模型单次异常，补 1 次有意义。而真空白/模糊裁块反复重试只会重复计费；失败/断连不自动重发（文件接收后仍计费）的原则不变 | 真实本子 8 页实测：旧行拆+列拆 29 框→58 块、78 次调用；只列拆 44 块、53 次（−32%）；整框不拆 35 次但少读约 20% 字、空框 4 个；复读保护把 8207 字失控输出判空后同框可正常读出 56 字 |
| ADR-16 | **手机算力懒人接入**（用户 2026-12-19 指示，部分取代第 5 节「❌ 配对/二维码/网关」）：电脑保持主机；新增「单节点」扫码配对 + 仅配对窗口开启的临时配对/模型分发通道（仅 `/pair/claim`、`/models/manifest`、`/models/<name>`、`/pair/done`，完成/过期即关）+ 手机 App 从电脑局域网下载模型并自动回填节点地址/令牌；手机仍只做无状态张量端点（`/health` `/detect` `/inpaint`）；调度层/多节点/故障转移/自适应选路/长期网关/手机全栈仍不做；手机 IP 变化重扫码，不做自动发现 | 用户要求懒人流程（手机装 App 扫码配对下模型推理，电脑跑前端）；上一版分支（`feat/phone-host`）错在手机当主机 + 调度层 + 独立网关 + 双跳 + 接口膨胀；本版电脑侧已实现并用假手机节点沙盒验证（单测 57/57、ui-smoke 24/24、E2E 13/13）；详见 `docs/PHONE_NODE_DESIGN.md`；安卓 App 裁剪移植与真机验证待做 |
| ADR-17 | **嵌字风格做成框级数据模型**（`textStyle`=solid/hollow/mixed、`emphasisText` 强调子串、`textDepth` 0/1/2、`hollowFillColor`/`hollowStrokeColor` 两套固定色），不做一次性渲染技巧；「空心字 + 普通文字结合」由 `emphasisText` 指定子串、其余实心 | 一次性渲染技巧无法在撤销栈、批量样式同步里复用；做成框级字段后，样式切换与撤回共用同一套 diff。空心固定「内部底色 + 外框墨色」两色，避免实心/空心切换后出现白字白底 |
| ADR-18 | **竖排标点分表处理**：按类别（旋转 / 角标 / 半格 / 开合）分流，优先取 Unicode 竖排呈现形（U+FE41 等），字体缺该字形时按像素比对豆腐块自动回退「原字 + 旋转 90°」；开括号贴格顶右缘、闭括号贴格底右缘、句读点贴右上角并挤半格。**横排规则独立**：保持水平形态，连续标点挤半格但按墨迹居中、不压扁字形 | 竖排引号沿用横排形态会压在字身右上、句读点不缩格导致整列歪斜；纯固定偏移换字体即失效，改用「分类表 + 像素墨迹对齐」随字体自适应 |
| ADR-19 | ~~**PSD 导出在浏览器端组装**（`web/js/psd-writer.js`，零依赖手写 PSD writer）：每气泡一个图层，写 `luni` 与 `TySh`，Photoshop 可直接改字~~ → **已撤回（2026-12-24，用户指示「先不做」）**，代码/脚本/测试/文档已全部撤下 → **修订（2026-12-27，重新评估后部分恢复）**：收录另一套零依赖实现 `web/js/psd-export.js`（PackBits RLE、ASCII + `luni` UTF-16BE 中文层名、**栅格化文字层不写 `TySh`**），**只收模块与单测，UI「导出 PSD」按钮仍不接**；产物经 Pillow 12.2.0 独立解析验证（4 图层、trim 边界、合成预览像素、层名/opacity/可见位全对） | 撤回前那版已用 GIMP 2.10.34 真实打开验证、psd-tools 与 Pillow 解析通过；但未在 Photoshop 真机验证，且 Photopea（网页版 PS）能解析图层与文字图层却画布不绘制（差异未定位）。新版绕开了 `TySh` 文字描述符这条雷区，且模块自包含、不接任何生产路径，可随时摘除；用户「先不做」的边界保持不变——**UI 接线仍未恢复**，真机验证仍缺。详见 `docs/PATCH_REVIEW_2026-12-27.md` |
| ADR-20 | **撤回粒度下沉到单框 + 结果复用**：撤销栈按 pageId 分组（切页不清空），记录带 `scope` 与逐框 `boxDiff`，气泡卡片给单框「撤回」按钮（Alt+Z）。OCR 缓存改为内容寻址（按裁图哈希命中，原文为空视为未人工改写），翻译缓存按「原文 + 上下文指纹（术语表/背景/风格/工程名）」命中，指纹变化即失效；整页重置先存页面存档（≤5 份）并提供一键恢复（0 次模型调用） | 用户要「只撤回这个框」而不动整页；撤回后重识/重翻若再调模型会重复计费。内容寻址 + 上下文指纹让复用既安全又可解释（上下文变了就失效） |
| ADR-21 | **质量门与自动质量闭环**：1) OCR 对话后处理（去振假名读音行 / 复读行 / 孤立单字行，助词保护防误删）接入 cleanOcrText，译文侧剥残留假名兜底；2) 翻译返回后按 punct-lint 逐框核对，标点不一致的框带「只修标点」反馈重译 1 次，仅当错误数严格减少才采纳（/api/translate 统计字段 punctuation*）；3) 质量门 src/pipeline/quality.js：译文覆盖率 / 标点一致率 / 假名残留 / 换行残留 / 噪声框，scripts/quality-report.mjs 一条命令出表 | 教程把标点一致列为校对硬要求，但提示词约束实测只有 77.8%；离线重译成本高且无法回归。后处理规则与质量门都是纯函数、可单测，把「翻译质量」从主观判断变成可回归门槛；第二轮 7 页测试稿质量门全过（标点 100%、假名/噪声 0） |
| ADR-22 | **修图 v2 与全自动质量优先**：修复 `segment.py` 多边形坐标偏移 + worker 双解释兼容；`_classify_bg` 加入离群像素空间分布判断（光晕/渐变/网点不整块填白）；`_complete_mask` 只补文字带内墨迹并排除放射线/分格线；复杂框上下文裁剪 + 羽化合成。修图模型按 `scripts/inpaint-eval.py` 24 样本评测：通用 LaMa 512（28.31dB/0.869）> 漫画微调动态 LaMa（26.63/0.849）> Telea（25.96/0.691）> MI-GAN（20.22/0.486），故首选通用 LaMa 512、漫画微调作备选、移除 MI-GAN 兜底。设置项 `inpaintMode` 默认 `full`：全自动修复跳过浏览器白泡直填，全部气泡走完整流程；`fast` 仅保留为旧路径 | 用户要求复杂背景不出现白块/残字且全自动修复优先最终质量而非省时间；以可复现表格而非外部文章或主观观感定模型；第 02 页实测裁形 8 框、残字补修 1、LaMa 2 框、20.7s（CPU）；第 04 页此前残字与白矩形已消除 |
| ADR-24 | **标点契约的「拖长音额度」**：原文的拖长音符号「ー」（前后均非片假名，即「わーい」「だー！」「面白ーい」这类拖长音，而非「コーヒー」这类片假名词内长音符）允许译文用破折号表达；原文与译文都比时，译文多出的破折号最多可被拖长音额度抵消。原文本身就是破折号（——/―）时，形状仍严格比对（― 与 — 仍判不一致） | 7 页 benchmark 实测：第 07 页 #6 原文「わーい/スイカだー！」→「哇—是西瓜—！」被误判为「多了『—』×2」——根因是原口径只统计译文侧标点、把原文的拖长音完全漏掉，导致译文侧多出的破折号无处抵扣；而第 04 页 #3「面白ーい♡」→「好有趣♡」证明拖长音也不能反过来要求译文必须有破折号。故采用「额度」而非硬性等价；单测见 test/punct-lint.test.js |
| ADR-25 | **排版列数改为代价择优 + 修图「重墨图形框平涂」与「掩码先膨胀后裁剪」**：排版侧去掉 layoutInShape 里「列数少优先」对代价函数的覆盖，改按代价择优（文字块胖瘦比与气泡可用区胖瘦比一致 + 孤字列惩罚）；修图侧对「掩码覆盖率高 + 笔画粗」的重墨图形框（封面刊头）改走纸面平涂而非 LaMa；复杂框的掩码构造顺序由「先裁后膨胀」改回「先膨胀再裁剪」（收尾裁到多边形外扩 2px），避免字形最外缘落在掩码外导致模型把整段文字「复原」 | 排版：7 页实测竖排框走单列比例由 30/65 降到 20/65，消除胖气泡里的瘦长单列；修图：LaMa 在大面积实心墨块上会补出竖条纹（封面刊头），在只盖住字形主体的掩码上会把半截文字复原成整段白块（同 crop 同模型对照：新旧掩码差 779px，旧掩码干净、新掩码文字可见）。修后第 07 页框内残字率 18.29%→12.23%、整体 8.01%→6.32%，掩码与旧流水线逐像素一致；详见 docs/INPAINT_V2_2026-12-25.md 第七节与 docs/PATCH_REVIEW_2026-12-25.md |
| ADR-23 | **智能框选撤回（对象级局部撤回）**：新增 `region-undo` 工具（框选撤回，快捷键 U，两套主题）；框选后按「中心在选区内或重叠≥35%」识别涉及的气泡对象，只回滚这些对象的译文/嵌字/修图层（自动修补层按框清空、人工精修层同框清空），保留对象锚点与 OCR 原文；用 `history.pushBatch` 组合为一条可 Ctrl+Z/Ctrl+Shift+Z 的批量历史，自动保存；对象标记 `needsInpaint` 让流程条显示「待重修」并在下次处理本页时重跑修图 | 用户要求智能局部撤回而不是把选区恢复成原图，必须保留区域外翻译/修图/排版成果；保留框与 OCR 原文便于撤回后重译重修而不重复识别 |

## 3. 职责分工

| 谁 | 做什么 | 不做什么 |
|---|---|---|
| 浏览器 | 解码/缩放/裁图/掩码/白泡 CV/合成/嵌字/导出 | 不跑模型 |
| Node 3210 | 工程存储 + 云代理（key 不出本机） | 不代理图片 |
| 手机（12GB） | 仅 2 个无状态端点：/detect、/inpaint（纯张量函数） | 不认识页、框、字体、几何 |
| 云 | OCR + 翻译 | — |

## 4. 传输三条路径

| 路径 | 载荷 | 格式 |
|---|---|---|
| 控制面 | 框/状态/设置 | 小 JSON |
| 数据面·检测 | 1024² 整页 | JPEG q≈85（~150KB） |
| 数据面·修图 | 512² 裁块 + 掩码 | 裸 RGBA（1MB）+ 裸 uint8 掩码 |
| 数据面·回传 | 补丁 | 裸 RGBA（浏览器直取） |
| 云 | 裁泡 JPEG | Node 代理 |

反直觉但重要：局域网上裸字节 > PNG（编码 40–80ms vs 传输 33ms）；分界线 = 带宽 15–20MB/s，实测一次就固定。
**必须删**：浏览器→Node→手机→Node→浏览器的双跳（含 60MB base64 JSON 双解析）。

## 5. 明确不做（提了直接否）

- ❌ 手机做全栈 / 手机 detect / 手机 crops / 手机排版 / 手机导出成品
- ❌ 手机全流程 UI（“操作”只能在电脑，手机是算力）
- ❌ 调度层 / 配对 / 二维码 / 网关 / 故障转移 / 自适应选路
- ❌ QNN·HTP / NNAPI / OpenVINO / 在 4GB 上跑 SD 类
- ❌ INT8 量化提速（老 Intel 无 VNNI，常更慢）——手机侧除外，需实测
- ❌ 让 VLM 输出框坐标
- ❌ R-09 通过前加任何新功能

## 6. 里程碑与决策门

| 步 | 内容 | 验收数字 |
|---|---|---|
| M0 度量 | 3 张样张 + 手标 + verify.js + 一条命令出表 | 能出“改前/改后”对照表 |
| M1 修图路由 | 气泡分类器（同时服务检测与修图） | 模型调用量 ↓60%，残字率不升 |
| M2 复核体验 | 队列 + 问题页 + 键盘判定 + 批量接受 | 单页人工 ≤30 秒 |
| M3 传输与手机 | 裸 RGBA 直连 + MI-GAN + 请求合并 | p95 ≤8s/页，第 20 页劣化 <2× |

**决策门（按内存，不按速度）**：手机能常驻全部模型且 PC 不跑 ONNX → 方案成立。

## 7. 关键数字

| 指标 | 现在 | 目标 |
|---|---|---|
| 单页端到端（4 泡） | 60–90s | 11–14s |
| 检测 | 6.9–9.0s | 1.5–2.0s |
| 修图 | 33–47s（LaMa） | <1s（MI-GAN） |
| 裁图 | 187ms(PC) / 987ms(手机) | 0（回浏览器） |
| 导出峰值内存 | 200–324MB | ≈1MB（分块） |

**M0 五指标**：回填率 ≥95%｜译文覆盖率 ≥95%｜残字率 ≤2%（仅 flat 类框，相对阈值）｜嵌字溢出率 ≤3%｜缺字率 0%（硬门槛）。

## 8. 未验证 / 待测（诚实清单）

- MI-GAN 在 A78 上的真实 p50/p95 —— 未测
- XNNPACK 对 CTD/MI-GAN 的分区回落比例 —— 未测
- 裸 RGBA vs PNG 的实际交叉点（取决于你的 Wi-Fi 实测带宽）
- 热降频曲线：200 页连续，第 20 页劣化多少
- 白气泡 CV 判据（阈值/判定顺序）—— 还没写（见 `web/js/white-bubble.js` 的首版实现与校准说明）
- MI-GAN 在高分辨率上的退化是否影响 512 裁块

## 9. 下一步三件事

1. **Step 0 仓库收口**：关 PR #1、拆 PR #3（只合 P0 数据丢失修复）、删两个 restore 分支、改 README。
2. **M0 跑通**：gallery-test/ 3 页 + 手标 → verify-report.mjs 出第一张基线表。
3. **第 1 步传输优化**：浏览器白泡 CV + 直填（零传输，先做“零传输”再做“少传输”）。

---

## 附录 A · 落地记录

| 日期 | 事项 | 对应位置 |
|---|---|---|
| 2026-12-18 | 决策记录归档、Agent 提示文档建立 | `docs/DECISIONS_2026-12-16.md`、`CLAUDE.md` |
| 2026-12-18 | Step 0 收口：PR #1 关闭、PR #3 只抽 P0 修复、旧 UI 分支清理 | 见 git 提交与 PR 记录 |
| 2026-12-18 | M0 度量体系：3 张合成样张 + 手标 + `npm run verify:m0` + 基线报告 | `gallery-test/`、`scripts/verify-report.mjs`、`docs/M0_METRICS.md` |
| 2026-12-18 | 传输优化第 0 步：浏览器白泡分类 + 纯白气泡直填（零传输） | `web/js/white-bubble.js`（接入修图阶段与 M0 校准） |
| 2026-12-18 | OCR 机制重设计（用户直接指令）：无损拼版批量识别、坐标归属、缺格补识、裁图缓存、空白跳过、200s 超时 | `src/ocr/png.js`、`src/ocr/batch.js`、`src/ocr/bubble-ocr.js`、`docs/OCR_PIPELINE.md` |
| 2026-12-18 | 真实 Key 实测推翻拼版+坐标归属（rich_layout 只返回 image 区域）；改为文字紧裁 + 单列拼版 + text_recognition 顺序回填、段落数不符整张退回逐泡；三张样张 1 次调用/1 页、归属 38/38 正确 | `src/ocr/batch.js`、`src/ocr/bubble-ocr.js`、`docs/OCR_PIPELINE.md`、`gallery-test/shots/real-ocr/`（本地） |
| 2026-12-18 | 真实本子 8 页实测：拼版段落不稳/与单框相似度 0.41–1.00；批量拼版降级为设置里的实验开关（默认关），默认逐块单泡识别；发现视觉节点 `_split_crop` 把竖排文字拆碎（29 框→58 块）是调用次数主因 | `src/ocr/bubble-ocr.js`、`src/server.js`、`web/index.html`、`web/app.js`、`docs/OCR_PIPELINE.md` |
| 2026-12-18 | 落实 ADR-13：`_split_crop` 停用行拆、只列拆（29 框→44 块），单框复读/截断保护；真实 Key 重跑列拆默认：53 次调用（旧 78，−32%）、空框 2、与整框相似度均值 0.933；真实本子测试数据与脚本已删除 | `worker/server.py`、`src/worker/vision-client.js`、`src/ocr/deepseek-ocr.js`、`docs/OCR_PIPELINE.md` |
| 2026-12-18 | 用户确认第 7 页为纯拟声词、无对白的空白页；落实 ADR-14/15：无对白页 `noText` 标记（不阻塞批量，检测接口持久化）+ 截断保护判空后自动补 1 次首选 purpose（`stats.guardRetries`），纯空返回不重试；抽离 `web/js/page-status.js`；单测 28→37 项全过，界面冒烟 15/15，`verify:m0` 无回退 | `web/js/page-status.js`、`web/js/state.js`、`web/js/ui.js`、`web/app.js`、`src/server.js`、`src/storage/project-store.js`、`src/ocr/{bubble-ocr,deepseek-ocr}.js`、`test/*.test.js` |
| 2026-12-18 | 提交 OCR 机制重设计（`fedc7a0`）；落实 M2 复核体验：左侧「待复核」队列筛选 + 每页存疑/未译/待校计数 + 点进定位问题框、键盘 J/K/A/Q/Shift+A 判定、翻校栏「接受」按钮批量接受本页（可撤销）；`ui.js` 去掉重复 stageStatusOf；单测 37→40 项全过，界面冒烟 15→21 项全过、0 报错；验收「单页人工 ≤30 秒」未计时实测 | `web/js/page-status.js`、`web/js/ui.js`、`web/app.js`、`web/index.html`、`web/styles.css`、`web/js/icons.js`、`scripts/ui-smoke.mjs`、`test/page-status.test.js`、`docs/UI_REDESIGN.md` |
| 2026-12-19 | 新增 Studio 主题为默认界面（`web/index.html` + `web/styles.css`：中性灰白底 + 靛蓝主色、流程条移到画布上方、气泡列表选中展开/未选中收起），旧版保留为可切换的「经典」主题（`web/classic.html` + `web/classic.css`），设置 →「界面风格」切换并存 localStorage；单测 40 项、界面冒烟 24/24（含经典主题 3 项）、`verify:m0` 无回退 | `web/index.html`、`web/styles.css`、`web/classic.html`、`web/classic.css`、`web/js/ui.js`、`web/app.js`、`scripts/ui-smoke.mjs`、`docs/UI_REDESIGN.md`、`docs/screenshots/*` |
| 2026-12-19 | 重写自动排版断行引擎（`web/js/typeset.js`）：分词（英文数字/成对标点整体 + Intl.Segmenter 中文词边界）+ 禁则 + 标点优先 + 动态规划列/行均衡 + 行尾标点挤压 + \n 强制断列；`drawTypesetText`/`autoFitBoxFont`/`scripts/lib/layout-metrics.mjs` 共用 `layoutMangaText`；翻译提示词补充短句与中文标点要求；长句基准 180 组：行首标点 30→0、拆词 204→0、孤字列 12→0、虚词开头 78→0；单测 40→51 项全过，`verify:m0` 无回退，界面冒烟 24/24；见 `docs/TYPESETTING.md` | `web/js/typeset.js`、`scripts/lib/layout-metrics.mjs`、`src/translate/deepseek-chat.js`、`test/typeset.test.js`、`docs/TYPESETTING.md`、`web/js/ui.js`、`web/index.html`、`web/classic.html` |
| 2026-12-19 | 手机算力懒人接入（电脑侧）：二维码配对 + 临时配对/模型分发通道 + 模型库 sha256/流式下载 + 设置入口/弹窗/自动回填；假手机节点沙盒端到端 13/13（含浏览器直连 CORS 预检）；单测 51→57、界面冒烟 24/24、M0 无回退；见 `docs/PHONE_NODE_DESIGN.md`、ADR-16 | `src/phone-pairing.js`、`src/phone-channel.js`、`src/phone-models.js`、`src/vendor/qrcode-generator.js`、`src/server.js`、`web/index.html`、`web/classic.html`、`web/app.js`、`web/styles.css`、`web/classic.css`、`test/phone-pairing.test.js`、`docs/PHONE_NODE_DESIGN.md` |
| 2026-12-23 | 落实 ADR-17~20：空心/混排字形风格（框级数据模型 `textStyle`/`emphasisText`/`textDepth`）、竖排标点分表与墨迹对齐（Unicode 竖排形 + 豆腐块回退旋转）、单框撤回 + 按 pageId 分组的撤销栈（气泡卡片「撤回」/ Alt+Z）、OCR 内容寻址缓存 + 翻译上下文指纹缓存、整页重置前存档（≤5 份）与一键恢复（0 次模型调用）；单测 57→72 项全过、界面冒烟 24→25/25、`verify:m0` 五指标无回退（其中 PSD 导出部分于 2026-12-24 撤回） | `web/js/typeset.js`、`web/js/history.js`、`web/js/canvas-engine.js`、`web/js/ui.js`、`web/app.js`、`web/index.html`、`web/classic.html`、`src/storage/model-cache.js`、`src/storage/project-store.js`、`src/ocr/bubble-ocr.js`、`src/server.js`、`test/*.test.js`、`docs/TYPESETTING.md`、`docs/UNDO_HISTORY.md` |
| 2026-12-24 | 撤下 PSD 工程导出（用户指示先不做，ADR-19 撤回）：删除 `web/js/psd-writer.js`、`scripts/psd-sample.mjs`、`scripts/psd-verify.mjs`、`test/psd-writer.test.js`、`docs/PSD_EXPORT.md`，移除 `web/app.js` 的导出接线与两套主题的「导出 PSD」按钮；单测 75→70 项全过、`ui-smoke` 25/25、`verify:m0` 无回退 | `web/js/psd-writer.js`、`scripts/psd-*.mjs`、`test/psd-writer.test.js`、`docs/PSD_EXPORT.md`、`web/app.js`、`web/index.html`、`web/classic.html`、`README.md`、`CLAUDE.md` |
| 2026-12-24 | 落实 ADR-21：OCR 对话后处理（ruby 读音行/复读行/孤立单字行清理，助词保护防误删）、标点闭环重译（不一致框只修标点 1 轮，严格更优才采纳）、质量门（覆盖率/标点/假名/换行/噪声框）+ scripts/quality-report.mjs、组字体接入 FONT_FAMILIES 栈；7 页测试稿第二轮：标点 77.8%→100%、假名残留 2→0、噪声框 4→0、覆盖 100%，渲染溢出 0/63；单测 75→86 项全过 | src/ocr/postprocess.js、src/translate/punct-loop.js、src/pipeline/quality.js、scripts/quality-report.mjs、src/ocr/deepseek-ocr.js、src/translate/deepseek-chat.js、src/server.js、web/js/typeset.js、test/ocr-postprocess.test.js、test/punct-loop.test.js、test/quality.test.js、docs/TESTPAGE_BENCHMARK_2026-12-24.md |
| 2026-12-25 | 第三轮（ADR-24/25 + 基准固化）：修图「重墨图形框 → 纸面平涂」（封面刊头不再出竖条纹）与「掩码先膨胀后裁剪」（黑底白字竖排不再被复原成白块）；排版列数改代价择优（竖排单列比例 30/65→20/65）；标点契约增加拖长音额度；7 页 benchmark 固化（manifest + 跑分/渲染/残字脚本），质量门标点一致率 97.1%→100%、渲染溢出 1→0、框内残字率 8.01%→6.32%；外部补丁 v2 逐模块审核（采纳排版打分，拒绝整包替换白泡模块与重复的框选撤回实现），见 docs/PATCH_REVIEW_2026-12-25.md | `worker/server.py`、`web/js/layout/shape.js`、`web/js/typeset-rules.js`、`src/translate/punct-lint.js`、`scripts/bench-*.{mjs,py}`、`benchmark/`、`docs/{INPAINT_V2_2026-12-25,TESTPAGE_BENCHMARK_2026-12-24,PATCH_REVIEW_2026-12-25}.md`、`test/{punct-lint,typeset-rules}.test.js` |
| 2026-12-25 | 落实 ADR-22/23：修图 v2（多边形坐标修复、空间离群背景分类、文字带掩码补全、上下文裁剪+羽化、LaMa 512 质量优先、移除 MI-GAN 兜底）、全自动修复默认完整流程（`inpaintMode=full`）、新增 `scripts/inpaint-eval.py` 24 样本基准与报告；新增智能框选撤回（对象级回滚+批量历史+待重修标记）；单测 86→98 全过；真实浏览器端到端：框选撤回 29/29、全自动修复 13/13；第 02 页 CPU 实测 20.7s（裁形 8、残字补修 1、LaMa 2） | `worker/server.py`、`worker/segment.py`、`scripts/inpaint-eval.py`、`gallery-test/reports/inpaint-eval/`、`web/app.js`、`web/js/{state,canvas-engine,history,icons,page-status,region-undo}.js`、`web/{index,classic}.html`、`web/{styles,classic}.css`、`test/{history,page-status,region-undo}.test.js`、`docs/INPAINT_V2_2026-12-25.md`、`docs/UNDO_HISTORY.md` |
| 2026-12-26 | 用户指示：AI 汉化允许在忠实原意基础上适度润色与本地化（可调整标点、用词、语序、语气，不得改意/漏信息/过度发挥）。更新翻译系统提示词（新增「润色与本地化：明确授权」块、改写标点条款；抽离可单测的 `buildTranslationSystemPrompt`）；默认不再自动触发「标点改回一一对应」重译（仅 `fixPunctuation: true` 显式开启严格标点模式）；质量门「标点对应率」降为参考指标不参与 PASS/FAIL；单测 146→149 全过（沙箱无 Key，未做真实模型译文效果实测） | `src/translate/deepseek-chat.js`、`src/server.js`、`src/pipeline/quality.js`、`src/translate/punct-loop.js`、`src/translate/punct-lint.js`、`test/quality.test.js`、`test/translate-prompt.test.js` |
| 2026-12-27 | 外部补丁 Workstream A 逐模块接入（见 `docs/PATCH_REVIEW_2026-12-27.md`）：① 翻译局部重翻——服务端新增 `force` 绕过缓存、局部重翻时把整页对白当上下文透传，**并补上前端接线**（此前「重翻此框」因缓存命中而 0 次调用、等于空操作），整页重跑仍复用缓存（ADR-20 不变）；② 保存竞态——`saveProjectNow` 串行化 + `editVer` 版本护栏，切页前保存失败不再静默跳页（留在当前页并报错）；③ 单框撤回改为取**最新**一次改动（与既有 `lastEntryForBox` 的「最近一条」语义对齐，此前用 `findIndex` 退回的是最旧一次）；④ 字号上限放宽（title/sfx/shout/大号气泡，仍受 `fitsInsideBox` 硬约束）；⑤ 字体缺竖排呈现形时的标点几何回退；⑥ 收录 `web/js/psd-export.js` 零依赖分层 PSD 模块（ADR-19 修订，**UI 不接**）。单测 185→198 全过；7 页 benchmark 渲染溢出 0/63、字号 0 处变化；M0 五指标与基线逐项相同；`ui-smoke` 与基准同为 25 检查/6 失败/0 JS 报错（失败项为既有环境问题）；PSD 产物经 Pillow 独立解析验证 | `src/server.js`、`web/app.js`、`web/js/history.js`、`web/js/typeset.js`、`web/js/psd-export.js`、`test/workstream-a.test.js`、`test/translate-context.test.js`、`docs/PATCH_REVIEW_2026-12-27.md` |

## 附录 B · 与当前代码的差距（诚实清单）

- **PR #3 里已有的调度层 / 手机配对 / 网关 / 安卓端 M0–M4 与本文第 5 节冲突**：已不并入 main；相关分支保留原处不再继续推进。后续如要恢复，须先修订 ADR。
- 当前 `worker/server.py` 仍可在 PC 本机跑 CTD/LaMa，属于过渡期的“旧路径”，**不得**再围绕它做性能工程；新功能一律按第 2、3 节边界判断。
- 白气泡 CV 首版只实现了“近白连通域 + 椭圆内直填”的保守判据，尚未做椭圆拟合与白描边环检测；阈值写在 `web/js/white-bubble.js` 顶部，需用真实样张校准（见第 8 节）。
- M0 的“改前”样本是校准用的确定性夹具（模拟旧路径的漏填/溢出/缺字），“改后”样本的白泡直填与自动适字号是浏览器真实算法输出；OCR/翻译仍沿用夹具文本（沙箱内无云端 Key），因此回填率/覆盖率数字不代表模型实测。
- MI-GAN、裸 RGBA 直连、手机端推理均未开始。
- OCR 机制已用真实 Key 实测（合成样张见 `docs/OCR_PIPELINE.md` 4.1；真实本子 8 页见 4.2）：真实页面上批量拼版不可靠、已降级为实验开关；真实页面没有人工标注原文，准确率只能靠方案互比（相似度/字数/空框数）；真实本子第 7 页已由用户确认为纯拟声词、无对白的空白页（0 框属正常），但无对白页会卡住批量流程（待做“跳过”标记）；真实本子测试数据已按要求删除，原始 JSON 与临时脚本未入库，无法复查。
- **PSD 导出（ADR-19）**：原方案已于 2026-12-24 撤回（用户指示先不做），撤回前 `web/js/psd-writer.js` 已用 GIMP 2.10.34 真实打开并渲染验证（3 图层、名称/偏移/尺寸全对、合成逐像素一致），`psd-tools` 1.28 与 `Pillow` 亦通过，并修掉了三处规范错误（分辨率资源 1005 字段顺序、通道声明长度与 RLE 内容自洽、文字描述符补 `EngineDict`/`ResourceDict`）。**始终未在 Photoshop 真机验证**；Photopea（网页版 PS）能解析图层与文字图层、像素逐字节一致，但画布不绘制（差异未定位）。2026-12-27 重新评估后收录了另一套实现 `web/js/psd-export.js`（栅格文字层、不写 `TySh`、PackBits RLE、`luni` 中文层名），**模块与单测已入库但 UI 未接**，产物用 Pillow 12.2.0 独立解析通过（仍**未在 Photoshop/Photopea 真机验证**）。空心字内部底色仍固定纯白，未按气泡底色自动取样。
- **单框撤回与结果复用（ADR-20，2026-12-23）**：撤销栈按 pageId 分组并保留跨页历史，单框撤回已实现且可再撤回；OCR/翻译缓存命中规则已实现并有单测，但**缓存命中率的真实收益未在真实 Key 上计量**（沙箱无云端 Key，只验证了不调用模型这一分支）。
- **修图 v2 与智能框选撤回（ADR-22/23，2026-12-25）**：24 样本基准中 gradient 全为合成、plain 仅 1 个真实样本，遮罩内 PSNR/SSIM 不等于主观观感；只对第 02/04 页做了目检，7 页批量耗时与手机真机耗时未测；框选撤回只按矩形重叠判定对象、修图层按整框清空，未按气泡轮廓/多边形拆分重叠区域；撤回历史不跨刷新持久化。
- **手机算力接入（ADR-16，2026-12-19）**：电脑侧扫码配对 / 模型分发 / 自动配置已实现并用假手机节点沙盒验证；`feat/phone-host` 分支保留为归档，只按文件裁剪移植（安卓 App + CI 出包 + 真机实测尚未做）；浏览器直连手机数据面尚未接入 `web/app.js`（当前仍走 Node 代理，使用配对时自动填好的节点地址与令牌）。
