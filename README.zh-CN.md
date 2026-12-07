<h1 align="center">strict-git-repo</h1>

<p align="center"><strong>给 coding agent 用的服务端 Git 护栏和体检工具。</strong></p>

<p align="center">
  <a href="https://www.npmjs.com/package/strict-git-repo"><img alt="npm version" src="https://img.shields.io/npm/v/strict-git-repo?color=0891b2&label=npm"></a>
  <a href="https://github.com/carleft/strict-git-repo/actions/workflows/guard.yml"><img alt="guard" src="https://github.com/carleft/strict-git-repo/actions/workflows/guard.yml/badge.svg"></a>
  <a href="https://github.com/carleft/strict-git-repo/blob/main/LICENSE"><img alt="license" src="https://img.shields.io/github/license/carleft/strict-git-repo"></a>
</p>

<p align="center">
  <a href="README.md">English</a>
</p>

<p align="center">
  <img src="https://raw.githubusercontent.com/carleft/strict-git-repo/main/docs/assets/guard-flow.svg" alt="init 写入 guard.yml、CODEOWNERS 和 AGENTS.md 区块；GitHub 运行 guard；分支保护阻止合并" width="960">
</p>

`strict-git-repo` 往仓库里写三个文件，在 GitHub Actions 里运行检查，并告诉你
这些检查到底有没有被强制。它不安装本地 hook。

## 它拦什么

| agent 行为 | 在哪拦截 | 对抗测试 |
| --- | --- | --- |
| 在 `chore(release): vX.Y.Z` 之外改 `VERSION`、`package.json`、`package-lock.json`、`pyproject.toml` 或 `Cargo.toml` 里的版本字段 | `guard.yml` 和 `strict-git-repo check` | `check rejects a hand-edited version`、`check rejects a non-release VERSION change` |
| 打的 tag 没指向 main 上可达的 release commit | `guard.yml` 和 `strict-git-repo check --tag` | `check rejects a tag on a non-release commit`、`check rejects a tag that does not match version fields` |
| 放宽 `guard.yml`、`CODEOWNERS` 或删掉 `AGENTS.md` 受管区块 | `strict-git-repo check`、`doctor` 和 CODEOWNERS 审批 | `check rejects guard.yml drift`、`check rejects CODEOWNERS drift`、`check rejects AGENTS.md block drift` |
| PR 标题或 commit message 不符合 Conventional Commits | `guard.yml` 和 `strict-git-repo check` | `check rejects a non-Conventional commit`、`check rejects a non-Conventional PR title` |
| 没有 review 就合并以上改动 | GitHub 分支保护要求 `guard` 检查和 CODEOWNERS 审批 | `doctor reports NOT-ENFORCED without branch protection` |

每条 guard 规则都有变异验证：测试会关掉对应检查，断言用例从红变绿。如果这条
检查不是必要的，`npm test` 会失败。

## 快速开始

```bash
npx strict-git-repo init
```

`init` 会探测主分支和 GitHub owner，只写三个文件，然后自动运行 `doctor`：

```text
.github/workflows/guard.yml
.github/CODEOWNERS
AGENTS.md                  # 只加一段带标记的区块，原有内容保留
```

它不会创建 `VERSION`、`CHANGELOG.md`、`scripts/`、`.githooks/` 或
`GIT_RULES.md`，也不会覆盖已有的 `guard.yml`，除非传 `--force`。

```bash
npx strict-git-repo init --owner @acme/maintainers
```

如果装了 `gh` 且有管理员权限，`init` 会在修改分支保护前询问。非交互模式下
不会写 GitHub，除非显式传 `--protect`。

## Doctor

`doctor` 只读。它分别报告分支保护、CODEOWNERS 覆盖和线上 guard 状态：
`ENFORCED`、`NOT-ENFORCED` 或 `UNKNOWN`。只要有 `NOT-ENFORCED`，退出码非零。

```text
$ npx strict-git-repo doctor
strict-git-repo doctor
repo              carleft/strict-git-repo (main)
branch protection NOT-ENFORCED  branch protection is off
CODEOWNERS        ENFORCED      guard.yml, CODEOWNERS, AGENTS.md
guard workflow    NOT-ENFORCED  remote guard.yml differs from this checkout
```

## Check、release、migrate

```bash
npx strict-git-repo check --base origin/main
npx strict-git-repo check --pr-title "feat: add billing"
npx strict-git-repo check --tag v1.2.3

npx strict-git-repo release patch        # 只在本地提交并打 annotated tag，不推送
npx strict-git-repo migrate --dry-run    # 删除旧脚手架，写入三个文件
```

`release` 只更新它认识的版本字段：`VERSION`（包括存在的
`skills/*/VERSION`）、`package.json`、`package-lock.json`、`pyproject.toml`
的 `[project]`、以及 `Cargo.toml` 的 `[package]`。工作区不干净、处于
detached HEAD 或版本没有变大时会拒绝执行；推送由你自己完成。

## 手动配置分支保护

没有 `gh` 或没有权限时，`init` 会打印下面的清单，并明确标记 **NOT ENFORCED**：

1. Settings → Branches → 为主分支添加分支保护规则。
2. 要求合并前必须走 pull request。
3. 要求 1 个审批，并开启 **Require review from Code Owners**。
4. 要求名为 `guard` 的状态检查，并要求分支保持最新。
5. 禁止强推和删除分支。
6. 规则覆盖管理员。

## 已知限制

- 没开分支保护时，guard 只是提示，不会阻止合并；`doctor` 会如实报
  `NOT-ENFORCED`。
- CODEOWNERS 审批需要第二个 reviewer；单人维护者无法自己批准自己的 PR。
- 没有本地 hook。`--no-verify` 没有东西可绕，但 push 之前也不会在本地拒绝。
- 版本适配器只有 `json`、`toml`、`plain`。YAML、XML、INI、Gradle、标记行和
  README 安装示例不会更新。
- TOML 只支持 `pyproject.toml` 的 `[project]` 和 `Cargo.toml` 的 `[package]`；
  其他 TOML 布局不会被跟踪。
- guard 跑在 GitHub Actions 上。其他 Git 托管需要等价的 CI 作业和自己的分支保护。
- `guard.yml` 固定在写入它的 CLI 版本上；升级后运行
  `npx strict-git-repo init --force` 刷新。
- 依赖 Node 18+ 和 Git。`gh` 是可选的，只用于初始化和 doctor。

## License

MIT
