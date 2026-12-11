<h1 align="center">strict-git-repo</h1>

<p align="center"><strong>零依赖的个人 Git 工作流护栏 + 只读仓库体检，为你和你的 coding agent 而做。</strong></p>

<p align="center">
  <a href="https://www.npmjs.com/package/strict-git-repo"><img alt="npm version" src="https://img.shields.io/npm/v/strict-git-repo?color=0891b2&label=npm"></a>
  <a href="https://github.com/carleft/strict-git-repo/blob/main/LICENSE"><img alt="license" src="https://img.shields.io/github/license/carleft/strict-git-repo"></a>
</p>

<p align="center">
  <a href="README.md">English</a>
</p>

## 先跑一次只读体检

在任意仓库里直接运行，不需要初始化、GitHub 账号或 `gh`。

```bash
npx strict-git-repo doctor
```

![strict-git-repo 只读体检报告示例](docs/assets/doctor-demo.svg)

`doctor` 严格只读：不写文件、不改 Git 配置，也不需要 remote。离线、纯本地仓库、
没有 GitHub Pro 或 `gh` 的私有库都能完整运行。每条结论都会指出具体的 commit、
文件或缺失的防护层，拿到报告就能直接处理。

## 快速开始：装上护栏

```bash
npx strict-git-repo init
```

![个人 AI Git 工作流：三层护栏与原子发版](docs/assets/workflow-guardrails.svg)

`init` 会安装四条个人 GitHub Flow 规则，且每次拦截都会返回明确的 `Next step:`
恢复指令，让 coding agent 立刻回到正轨，而不是反复尝试绕过：

1. **`main` 上不直接提交** —— 先切分支；本地 hook 会拦截直接提交 `main` 和强推。
2. **短生命周期分支** —— 使用 `feat/*`、`fix/*`、`docs/*`、`chore/*`、
   `refactor/*`，完成后合回。
3. **Conventional Commits** —— commit 和 PR 标题都使用
   `<type>(<scope>): <summary>`。
4. **版本字段和标签只由发版修改** —— `VERSION`、`package.json`、
   `package-lock.json`、`pyproject.toml`、`Cargo.toml` 只能在
   `chore(release): vX.Y.Z` 提交里改动；`v*` 标签只能由 `release` 创建。
   `--no-verify`、`HUSKY=0`、改写 `core.hooksPath` 等绕过方式会被拦截。

`init` 写入少量清晰文件，然后自动运行 `doctor`：

| 路径 | 作用 |
| --- | --- |
| `AGENTS.md` | 只维护一段 Git 工作流区块，其他内容原样保留。 |
| `.githooks/pre-commit`、`commit-msg`、`pre-push` | 极薄的转发脚本，调用 CLI，并设置 `git config core.hooksPath .githooks`。 |
| `.githooks/strict-git-repo-agent-guard` 和 `.claude/settings.json` | 合并写入 `PreToolUse` Bash hook，阻止 agent 绕过 Git 规则；传 `--agent none` 可跳过。 |
| `.github/workflows/git-guard.yml` | 可选的 PR 检查，仅在 `--ci` 时生成。 |

在短分支上提交这套脚手架，再合回主线。`init` 可重复执行：升级后重跑即可，
也可以用 `--dry-run` 预览、用 `--force` 替换不一致的未受管 hook 或 workflow。

## 命令

| 命令 | 作用 |
| --- | --- |
| `doctor [dir]` | 只读检查 Git 历史、本地/agent 防护和远端保护。支持 `--commits N`、`--branch`、`--json`、`--offline`、`--strict`。 |
| `init [dir]` | 安装个人工作流脚手架。支持 `--branch`、`--agent claude\|none`、`--ci`、`--dry-run`、`--force`。 |
| `release [patch\|minor\|major\|x.y.z]` | 更新版本字段、写入 `CHANGELOG.md`、提交 `chore(release): vX.Y.Z` 并创建 annotated tag。从不推送。 |
| `check` | 校验 commit、PR 标题、版本改动和标签。开 PR 前运行。 |

```bash
# 只体检，不改任何东西
npx strict-git-repo doctor --offline

# 预览发版，包括自动生成的 changelog 段落
npx strict-git-repo release minor --dry-run

# 真正发版：本地提交 + 标签，准备好后自己推送
npx strict-git-repo release minor
npx strict-git-repo release patch --no-changelog --no-tag

# 开 PR 前检查分支
npx strict-git-repo check --base origin/main
```

`release` 会把上一个 `v*` 标签之后的 Conventional Commits 按 Breaking Changes、Features、Fixes、
Other 汇总进 `CHANGELOG.md`（空分组自动省略）；传 `--no-changelog` 可跳过。工作区不干净、处于
detached HEAD 或版本没有变大时会拒绝执行。

## Agent Skill

Skill 位于 `skills/strict-git-repo`，包含 `SKILL.md` 和零依赖 CLI。把 agent
指过去即可：

```bash
# Codex：安装到全局
mkdir -p ~/.codex/skills
ln -sfn "$PWD/skills/strict-git-repo" ~/.codex/skills/strict-git-repo

# Claude Code：项目级 skill
mkdir -p .claude/skills
ln -sfn "$PWD/skills/strict-git-repo" .claude/skills/strict-git-repo
```

Codex 和 Claude Code 也可以直接读取 `skills/strict-git-repo/SKILL.md`。Skill
会要求 agent 先跑 `doctor`、在分支上工作、使用 Conventional Commits、不手改
版本字段或标签，并把发版留给你。

## 诚实的边界

- 本地和 agent hook 是给个人开发者的工作流护栏，不是防恶意管理员的 OS 沙箱。
- GitHub 免费版私有库没有服务端 ruleset。此时真正生效的是本地和 agent 层，
  `doctor` 会如实说明，而不是假装已保护。
- 版本适配器只有 `json`、`toml`、`plain`，其他格式不会被跟踪。
- 需要 Node 18+ 和 Git。`gh` 是可选的，只用于 `doctor` 的远端检查。
- 有 Git 配置权限的人可以关掉 hook。这是刻意的：它保护诚实的工作流，不保护
  已被攻陷的机器。
- `release` 从不推送。请先检查 commit 和 tag，再自己推送。

## License

MIT
