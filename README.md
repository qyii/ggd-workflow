# ggd-workflow

> **G**emini · **G**PT · **D**eepSeek — 多 Agent 协作通用 GitHub Reusable Workflows。

本仓库仅存放通用的 GitHub Actions 可复用工作流与审阅脚本，**不包含任何业务代码或密钥**。你的所有公开/私有仓库均可直接引用。

---

## 1. AI PR Review（OpenRouter，默认 `minimax/minimax-m4`）

特点：
- **同源防篡改与零执行 PR 代码**：通过 GitHub 官方内置的 `job.workflow_repository` + `job.workflow_sha`（并前置校验 40 位 SHA 格式）精准检出与当前被调工作流同版本的 `scripts/pr-review.mjs`，绝不检出或执行业务 PR 中的未合并代码；所有第三方 Action 均锁定至 40 位不可变 commit SHA；
- **面向大 PR / init 提交的分片审阅（Map-Reduce）**：
  - 默认单次预算 `70,000` 字符（单段 `30,000` 字符），默认完成预算 `8192` tokens，遇到推理模型因 `finish_reason=length` 导致空输出或 JSON 截断时自动放宽预算重试一次，支持通过 `inputs` 覆写；
  - 变更文件按风险显式排序（`P0-security` → `P1-core` → `P2-config` → `P3-ui` → `P4-test` → `P5-docs`），超大单文件按 `@@` diff hunk 边界切分不丢尾部改动；
  - GitHub REST API 未返回 `patch` 的大文本文件自动尝试从 PR `.diff` 端点补拉；
  - 超出单次预算自动分片审阅并汇总（默认最多 `6` 批、硬费用上限 `$0.50`）；
  - **严格安全不变量**：任何分片产出的 Critical 由代码硬保留（Reduce 绝不可删除或降级）；二进制/锁文件跳过不计入风险；若仍有源码/配置文件因预算或分片上限未审阅，则禁止静默自动 `LGTM` 并列出缺口转人工复核；若分片调用本身因 API/网络错误失败，则直接失败退出门禁且**不更新 PR 审阅评论**，避免污染审阅记录表；
- 基于 `pull_request` 触发，**仅针对同仓库非 Draft PR 生效**（外部 fork PR 默认跳过，不暴露 Secret）；
- **原地更新同一条评论**，自动累计每一轮的审阅记录表（轮次 / Commit / 评分与结论 / 具体情况 / UTC+8 时间），并在页脚记录当次解析到的 `ggd-workflow` commit SHA、分片数与费用。

### 业务仓库接入方式（`.github/workflows/pr-review.yml`）

同账号（`qyii`）名下的业务仓库统一引用受控浮动主版本标签 **`@v1`**（无需每次升级都逐仓修改 40 位 SHA；破坏性变更升 `@v2`）：

```yaml
name: AI PR Review (MiniMax M4)

on:
  pull_request:
    types: [opened, synchronize, reopened, ready_for_review]

permissions:
  contents: read
  pull-requests: write
  issues: write

concurrency:
  group: pr-review-${{ github.event.pull_request.number }}
  cancel-in-progress: true

jobs:
  review:
    if: github.event.pull_request.draft == false
    uses: qyii/ggd-workflow/.github/workflows/pr-review.yml@v1
    with:
      model: minimax/minimax-m4
      # 可选按需调优（以下为默认值）：
      # max_diff_chars: 70000
      # max_single_file_chars: 30000
      # max_chunks: 6
      # max_cost_usd: 0.5
    secrets:
      OPENROUTER_API_KEY: ${{ secrets.OPENROUTER_API_KEY }}
```

在目标仓库的 **Settings → Secrets and variables → Actions** 中添加 `OPENROUTER_API_KEY` 即可生效。

---

## 2. PR 标题 Conventional Commits 校验（`.github/workflows/pr-title.yml`）

```yaml
name: PR Title Check

on:
  pull_request:
    types: [opened, edited, synchronize, reopened, ready_for_review]

permissions: {}

concurrency:
  group: pr-title-${{ github.event.pull_request.number }}
  cancel-in-progress: true

jobs:
  pr-title:
    uses: qyii/ggd-workflow/.github/workflows/pr-title.yml@v1
```

---

## 3. 发版与 `@v1` 浮动标签推进规范

1. 所有变更先通过 PR 合入 `main` 并通过 `CI`（语法、单测、第三方 Action 40 位 SHA 校验）。
2. 在 `main` 上打不可变具体版本 annotated tag（如 `v1.1.0`）留作回滚锚点。
3. 确认无误并经仓库维护者授权后，将浮动 annotated tag `v1` 推进至该版本，下游引用 `@v1` 的全部仓库即自动生效；如遇异常可随时将 `v1` 回指上一个 `v1.x.y` tag。
4. 建议在 GitHub 账号启用 2FA 并为 `v*` 配置 Tag Protection 规则。
