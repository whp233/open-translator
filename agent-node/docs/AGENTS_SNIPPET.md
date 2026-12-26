# AGENTS.md / CLAUDE.md 片段（复制到项目里即可）

```md
## 手机执行节点（agent-node）

本机有一台常驻安卓执行节点（骁龙 7+ Gen 3），通过零依赖 Node CLI 调用（MCode 技能 `.skills/agent-node/SKILL.md` 也写了同样的规则）：

```bash
node .skills/agent-node/scripts/agent-node.mjs status --json    # 先查 online
node .skills/agent-node/scripts/agent-node.mjs exec "<cmd>" --timeout 300
node .skills/agent-node/scripts/agent-node.mjs push ./in.dat in.dat
node .skills/agent-node/scripts/agent-node.mjs pull out.txt ./out.txt
```

- 只有 `online: true` 才用；`online: false` 或退出码 3 → **直接在本地做，不要重试**。
- 适合：纯计算、批处理、长任务、抓取（手机比 3 代 i5 电脑快 2–3 倍，且不占电脑）。
- 不适合：读写仓库/本机文件、git、依赖本机 python/node 包的脚本、需要浏览器的任务（留本地）。
- 手机只有 toybox shell（awk/sed/grep/sha256sum/tar/gzip/base64…）和 Rhino JS（`tool js`，ES5，`print()`/`input`）；没有 python/node。
- 工作区在手机 App 私有 `workspace/`；大输出写文件再 `pull`（stdout 上限约 400k 字符）。
```
