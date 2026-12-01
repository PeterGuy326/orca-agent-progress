# Agent Progress — an Orca plugin

给 Orca 里的 agent 装一条**可验证的进度条**。不是"它觉得做了 63%"，而是：

- **进度** = 已验收的节点 / **当前**计划的节点（计划随时能改，改了留痕）
- **趋势** = 失败测试数在降、commit 在增、未决问题在收敛（过程自然产生，不依赖一开始猜对）
- **差分** = 距你上次查看之后发生了什么（这才是人感知进度的方式）

![面板在 Orca 里真实渲染：一张任务卡带着定价页预览图、commit 按钮和一条待你决定的审批](docs/panel-live.png)

不只是"做到哪了"——每张卡都摆出**能打开的东西**：产出截图直接缩略显示、PR/commit 一键跳
GitHub、需要你拍板的事给「同意 / 驳回」按钮。

计划被推翻时进度条会**掉下去**，但旁边会多出 `⟳` 和原因——那不是变慢，是变难了。这
恰恰是你需要的信息，而不是一个平滑撒谎的百分比。

## 为什么需要它

Agent 内部没有"完成度"这个变量。所有 `63%` 都是它猜的，会倒退，也会为了进度条好看
而按作废的计划硬走。所以这个插件不量猜测，只量证据：

| 信号 | 来源 | 可信度 |
| --- | --- | --- |
| 验收通过的节点 | agent 跑过验收命令后自己打点 | 高（前提是节点写成可执行条件） |
| 失败测试数趋势 | `progress tests --cmd "pnpm test"` 或手动 `--fail N` | 高 |
| commit 数 | Orca 工作区的 git 本身 | 高 |
| 计划变更 | `progress replan "<原因>"` | 高（原因由 agent 写，你能审） |
| agent 状态 | Orca 的 `agent.status.changed` | 高（Orca 自己的事实） |

## 它只看得到这个 host 的工作区

Orca 的插件跑在**安装它的那个 host** 上。你的 agent 在 WSL 远程 runtime 里，而那个 runtime
目前不带插件服务（`Plugin service is not available on this runtime`），所以插件只能装在 Windows
侧 —— 但 Windows 侧的 `workspace.list` / `project.list` 是空的（工作区登记在 WSL 那边）。

面板因此一开始是空的。两种办法：

1. 在面板空态里贴工作区路径（如 `\\wsl.localhost\Ubuntu-22.04\home\you\project`），点"加入这个路径"；
2. 或 **Settings → Plugins → Agent Progress → Extra roots**，一行一个路径。

`/home/you/project` 这样的 POSIX 路径会被自动映射到 WSL 共享路径，所以贴 WSL 里的原样路径也可以。
等远程 runtime 支持插件后，装在 WSL 侧就能自动发现，不再需要这一步。

## 安装

**1) 装插件**

Orca 里：**Settings → Plugins → Install from Git**，填
`https://github.com/PeterGuy326/orca-agent-progress`。

或者用 Orca CLI：

```bash
orca plugin install --git https://github.com/PeterGuy326/orca-agent-progress
```

它要三样只读权限：`agent:read`（读 agent 状态）、`workspace:read`（读工作区列表和路径）、
`settings:own`（插件自己的两个设置）。worker 是受信任代码，在你的 Orca host 上以你的账号跑，
只读 `<工作区>/.progress/tasks/*.json` 和 git 的 `rev-list` —— 不写工作区，除了你点"我看到了"
时改那条任务的 `last_seen`。

**2) 装写状态的 CLI**

```bash
mkdir -p ~/.local/bin
cp cli/progress ~/.local/bin/progress
chmod +x ~/.local/bin/progress
```

**3) 让 agent 打点**

把 [`docs/AGENTS-snippet.md`](docs/AGENTS-snippet.md) 贴进仓库或全局的 `AGENTS.md`。
三条硬规矩：节点必须可执行验证、跑过命令才准 `done`、改计划先 `replan` 写原因。

## 会话结果里也要直接可见（不是只有侧边栏）

侧边栏面板是给你"随时瞄一眼"的。但 agent 的**每一次会话结果**里，交付物也得直接摆出来，
而不是丢一句"已改好，文件在 xxx"。

Orca 有现成的内联机制：agent 回复里独立一行写 `::orca-visual{file="…" title="…"}`，
对应的 HTML 就渲染进会话结果。`progress report` 就是为它服务的：

```bash
progress report <slug>
```

它做三件事：

1. 生成一张自包含 HTML 卡片到当前会话的 scratch 目录（图片以 data URL 内嵌，不依赖外部文件）
2. 打印那行 `::orca-visual` 指令
3. 旁边附上终端文本视图，方便你自己核对

agent 只要把那行指令**原样**放进回复的独立一行（不要包在代码块里），这张卡就长在它自己的
回复里：进度条、失败测试趋势、产出截图缩略图、PR/commit/文档按钮、待你决定的事。

不在 Orca 会话里时（没有 `ORCA_CHAT_SCRATCH_DIR`），命令自动退化成终端视图，不会报错。

`docs/AGENTS-snippet.md` 已经写好了这条规矩：**这一轮只要产出了图、改了代码、建了 PR，
或者卡在需要人决定的事上，回复里就必须带上 `progress report` 的输出。**

## 交付物与审批：AI-native 的信息密度

进度条只回答"做到哪了"，人真正要看的是"**做出来什么、要不要我决定、代码在哪**"。
所以每个节点都可以挂上这三类东西：

| 参数 | 面板上长什么样 | 例子 |
| --- | --- | --- |
| `--deliverable "标题:路径"` | 一张缩略图（相对仓库根的图片），点开看大图 | `--deliverable "定价页预览:demo/pricing.png"` |
| `--pr 512` | `PR 512` 按钮，跳到仓库的 pull request | 仓库有 `origin` 时自动拼 URL |
| `--commit 88be102` | `88be102` 按钮，跳到那次提交 | 同上 |
| `--link "标题:https://…"` | `链接 标题` 按钮 | 设计稿、文档、外部 dashboard |
| `--decision "确认…"` | 琥珀色块 + **同意 / 驳回** 按钮 | 需要你拍板的事 |

```bash
progress add "三档价格正确渲染" \
  --deliverable "定价页预览:demo/deliverables/pricing.png" --commit 88be102
progress add "OAuth 回调走通" --pr 512
progress add "上线前确认价格文案" --decision "确认：¥9 / ¥29 / ¥99 三档文案能否上线"
progress attach 2 --deliverable "结算页:demo/deliverables/checkout.png"   # 补到已有节点
```

点「同意」后写回状态文件（`decided_at`），你的下一次 `progress log` 就能读到结论；
agent 不需要猜你点没点。

图片必须能被 Orca 读到（插件只在插件目录里显示图片），所以 worker 会把工作区里的图片**复制
一次**到插件自己的 `assets/deliverables/`，按内容哈希命名，不会重复复制。

## 每条任务在说什么

| 字段 | 读法 |
| --- | --- |
| `1/3` | 当前计划里已验收的节点 / 总节点。分母会变，因为计划会变 |
| `33%` | 上面那个比值的显示值。**不是** ETA |
| `计划 v3` + `⟳2` | 计划改过两次，`progress log` 看每次为什么改 |
| `失败测试 3（12→3↓）` | 最近一次上报的失败数，括号是第一帧到现在的走向 |
| `+4 commit` | 任务建立以来的提交数 |
| `未决 2` | agent 自己承认还没定的事，越做越少是好事 |
| `⚠ 阻塞` | 唯一需要你立刻介入的状态 |
| `距你上次查看` | 你上次点"我看到了"（或跑 `progress status`）之后的变化 |
| `agent 在等你` | Orca 自己的 pane 状态，不用你猜 |
| `▣ 定价页预览` | 节点产出的图片，直接缩略显示 |
| `PR 512` / `88be102` | 可点击跳到 GitHub 的 PR / 提交 |
| `需要你决定` | 琥珀色块，就地「同意 / 驳回」 |

排序：有阻塞的置顶，其余按最近更新。

## 设置

| 键 | 默认 | 作用 |
| --- | --- | --- |
| `stateDir` | `.progress` | 状态目录名，相对每个工作区根 |
| `extraRoots` | 空 | 要扫描的额外根路径，一行一个（WSL 工作区就靠它） |
| `rowLimit` | `8` | 面板一次列多少个任务 |

## 开发

```bash
orca plugin create ...          # 不用，仓库已就绪
orca plugin validate <dir>      # 清单校验
orca plugin test <dir>          # 6 个测试：面板渲染 + worker 数据通路
orca plugin check <dir>         # 清单校验 + 真渲染一遍面板
orca plugin dev load <dir>      # 边改边看
```

`plugin test` 用 Orca 自己 ship 的运行时跑，所以 `orca` / `orca/testing` 的导入是真的。

## 局限（说清楚）

![面板在 Orca 里真实渲染（读到一条 WSL 工作区任务）](docs/panel.png)

- 节点打点的真假取决于验收命令，不取决于 agent 的自述
- 失败测试趋势只有在你给了 `--cmd` 或 `--fail` 时才有
- 它不是 ETA。它告诉你"在往哪走、卡在哪、你上次看之后发生了什么"，不告诉你"还剩几分钟"
- 只有 worker 跑在 Orca host 上：Windows 上的工作区路径、WSL 的 `\\wsl.localhost\...` 都能读，
  但需要该 host 上的 `git`

## License

MIT
