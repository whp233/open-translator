# Agent 节点（agent-node）· 手机远程执行节点

把 Android 手机变成电脑上 Agent 的**常驻远程执行节点**：电脑跑 broker/CLI，手机 App 长轮询反连接任务、执行、回传结果。

- 手机端：`android/` —— 「Agent 节点」App（Kotlin + Compose，FilmRo\ 暖纸风格；扫码配对、specialUse 前台服务保活、任务日志）
- 电脑端：`pc/` —— 零依赖 Node（>=18）broker + CLI，一个文件 `agent-node.mjs`
- Agent 自动发现：技能说明 `SKILL.md`（MCode 技能）+ `docs/AGENTS_SNIPPET.md`（AGENTS.md / CLAUDE.md 片段）

## 3 步跑起来

1. **装 App**：安装 `agent-node-debug-apk`（GitHub Actions artifact / Release），打开后同意相机权限。
2. **电脑出码**：
   `bash
   node agent-node/pc/agent-node.mjs pair
   `
   （自动拉起后台 broker，监听 0.0.0.0:8770；Windows 首次弹防火墙请允许 Node.js）
3. **手机扫码** → App 显示 ONLINE → 电脑上：
   `bash
   node agent-node/pc/agent-node.mjs status
   node agent-node/pc/agent-node.mjs exec "uname -a; nproc"
   `

## 常用命令

`bash
node agent-node/pc/agent-node.mjs status [--json]        # broker + 手机状态
node agent-node/pc/agent-node.mjs exec "sha256sum big.bin" --timeout 300
node agent-node/pc/agent-node.mjs tool sysinfo --json
node agent-node/pc/agent-node.mjs tool bench --arg seconds=5 --json
node agent-node/pc/agent-node.mjs tool js --arg code='print(input.split("\n").length)' --arg stdin=...
node agent-node/pc/agent-node.mjs tool fetch --arg url=https://example.com --arg save=page.html
node agent-node/pc/agent-node.mjs push ./big.bin big.bin
node agent-node/pc/agent-node.mjs pull out.txt ./out.txt
node agent-node/pc/agent-node.mjs jobs | log <id> | cancel <id>
node agent-node/pc/agent-node.mjs install-autostart           # 登录 Windows 自启 broker
`

## 让 Agent 自动发现

把 `SKILL.md`（含 `scripts/`）放到 MCode 的 skills 目录（本工作区已放在 `.skills/agent-node/`）；
其他 Agent（Claude Code / Codex 等）把 `docs/AGENTS_SNIPPET.md` 贴进项目的 `AGENTS.md` / `CLAUDE.md` 即可。

## 测试

`bash
cd agent-node/pc && npm test        # 6 项 E2E：假手机节点 + broker + CLI
`

## 设计文档

见 `docs/DESIGN.md`（可行性、架构选型、任务路由、稳定性、安全与局限）。
