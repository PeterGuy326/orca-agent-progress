# 进度打点约定（给 agent）

本仓库用 `progress`（Agent Progress 插件的 CLI）记录进度。**不要报告百分比**，只记录证据。

## 三条硬规矩

1. **先有可验收节点，才有进度。**
   接到任务先 `progress init "<任务名>"`，然后 `progress add "<节点>"`，
   节点文本必须是**能执行验证**的条件：
   - 好：`定价表迁移可回滚：pnpm db:migrate && pnpm test pricing 全绿`
   - 差：`完善定价逻辑`
   - 好：`/pricing 渲染三档价格：截图含 ¥9/¥29/¥99`
   - 差：`优化页面`

2. **只有跑过验收命令、确认通过，才允许 `progress done <id>`。**
   不许因为"我觉得写完了"就打点。节点失败就留着，别挪分母。

3. **计划变了，先 `progress replan "<为什么变>"`，再增删节点。**
   发现要重写、要加依赖、原方案不成立——这些**必须留痕**，不要偷偷改节点。
   `progress drop <id>` 也算计划变更，会自动记。

## 每轮该做的事

- 干完一段活：`progress done <id>` / `progress tests --fail N`
- 发现新问题：`progress q + 1`；解决了：`progress q - 1`
- 停下来等人/等环境：`progress block "<原因>"`；恢复：`progress unblock`
- 不确定下一步：不要沉默，`progress q + 1` 把不确定写出来

## 别做的事

- 不要为了进度条好看而调节点顺序，或拆/并节点凑数
- 不要在没跑命令的情况下写 `--fail 0`
- 不要在 `replan` 里写"调整"、"优化"这种没信息量的原因

## 你自己看进度

```bash
progress status     # 看一次（交互式下自动重置差分基准）
progress ps         # 所有任务一屏
progress log        # 每次改计划的原因
progress watch --tests-cmd "<测试命令>"   # 自动采失败数趋势
```

Orca 里打开 **Agent Progress** 面板，看的就是同一份状态文件。

## 交付物：让卡片说清楚"做出来什么"

只写文字节点，人还是看不出成果。每个节点**尽量带上能打开的东西**：

```bash
# 截图 / 设计稿（路径相对仓库根，面板会显示缩略图）
progress add "定价页三档价格正确渲染" \
  --deliverable "定价页预览:demo/deliverables/pricing.png" \
  --commit 88be102

# PR / issue / 文档
progress add "OAuth 回调走通" --pr 512
progress add "接口约定" --link "设计文档:https://example.com/doc"

# 已经做完的节点也能补
progress attach 2 --deliverable "结算页:demo/deliverables/checkout.png"

# 需要人拍板的事：面板上会出现「同意 / 驳回」按钮
progress add "上线前确认价格文案" --decision "确认：¥9 / ¥29 / ¥99 三档文案能否上线"
```

**什么时候必须用 `--decision`**：凡是需要人做选择、给凭证、点发布、确认文案的，都不要只在
`--blocked` 里写一句话——那种只能看，不能点。写成 decision，人就地在面板上同意/驳回，
你的下一次 turn 用 `progress log` 就能看到结论。
