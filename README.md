# ggd-workflow

> **G**emini · **G**PT · **D**eepSeek — 多 Agent 协作通用 GitHub Reusable Workflows。

本仓库仅存放通用的 GitHub Actions 可复用工作流与审阅脚本，**不包含任何业务代码或密钥**。你的所有公开/私有仓库均可直接引用。

---

## 1. AI PR Review（OpenRouter，默认 `minimax/minimax-m4`）

特点：
- 仅检出本仓库固定 40 位不可变 commit SHA 中的受信脚本（`scripts/pr-review.mjs`），绝不执行业务 PR 中的未合并代码；
- 基于 `pull_request` 触发，**仅针对同仓库非 Draft PR 生效**（外部 fork PR 默认跳过，不暴露 Secret）；
- 输出 **评分（x/10）+ 结论（`LGTM` / `REQUEST_CHANGES`）+ Critical / Warning / Suggestion**；
- **Critical 一票否决**：存在任意 Critical 时强制 `REQUEST_CHANGES` 并返回非零状态；
- **原地更新同一条评论**，自动累计每一轮的审阅记录表（轮次 / Commit / 评分与结论 / 具体情况 / UTC+8 时间）。

### 业务仓库接入方式（`.github/workflows/pr-review.yml`）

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
    # 生产环境建议锁定为完整 40 位 commit SHA（例如 @<commit-sha> # v1.0.3），避免可变标签漂移
    uses: qyii/ggd-workflow/.github/workflows/pr-review.yml@v1
    with:
      model: minimax/minimax-m4
    secrets:
      OPENROUTER_API_KEY: ${{ secrets.OPENROUTER_API_KEY }}
```

在目标仓库的 **Settings → Secrets and variables → Actions** 中添加 `OPENROUTER_API_KEY` 即可生效。

---

## 2. PR 标题 Conventional Commits 校验

```yaml
jobs:
  pr-title:
    uses: qyii/ggd-workflow/.github/workflows/pr-title.yml@v1
```
