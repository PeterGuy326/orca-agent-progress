# Agent Progress — an Orca plugin

给 Orca 里的 agent 装一条**可验证的进度条**。不是"它觉得做了 63%"，而是：

- **进度** = 已验收的节点 / **当前**计划的节点（计划随时能改，改了留痕）
- **趋势** = 失败测试数在降、commit 在增、未决问题在收敛（过程自然产生，不依赖一开始猜对）
- **差分** = 距你上次查看之后发生了什么（这才是人感知进度的方式）

面板长这样（示意；文末"局限"一节有 Orca 真实渲染的空态截图）：

```
进度                                        2 阻塞  4 任务  [刷新]
┌────────────────────────────────────────────────────────────┐
│ 重构登录流程                          [阻塞] [⟳2] [1/3]      │
│ ████████░░░░░░░░░░░░░░░░  33%                              │
│ demo · 计划 v3 · 失败测试 3（12→3↓） · +4 commit · 未决 2    │
│ ⚠ 等你处理                                                  │
│   等 OAuth 测试环境审批                                     │
│ ○ OAuth 回调走通                                            │
│ ○ 为回调重写补回归测试                                       │
│ 距你上次查看：+1 节点 · 12→3↓ 失败测试 · 计划变更 2 次        │
│ agent 在等你                              [✓ 我看到了]      │
└────────────────────────────────────────────────────────────┘
```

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

![面板空态，Orca 真实渲染](docs/panel.png)

- 节点打点的真假取决于验收命令，不取决于 agent 的自述
- 失败测试趋势只有在你给了 `--cmd` 或 `--fail` 时才有
- 它不是 ETA。它告诉你"在往哪走、卡在哪、你上次看之后发生了什么"，不告诉你"还剩几分钟"
- 只有 worker 跑在 Orca host 上：Windows 上的工作区路径、WSL 的 `\\wsl.localhost\...` 都能读，
  但需要该 host 上的 `git`

## License

MIT
