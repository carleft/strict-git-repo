<div align="center">

# strict-git-repo

**零依赖的个人 Git 工作流护栏与只读仓库体检，为你和你的 coding agent 而做。**

[![npm](https://img.shields.io/npm/v/strict-git-repo?style=flat-square&color=0891b2&label=npm)](https://www.npmjs.com/package/strict-git-repo)
[![Node >=18](https://img.shields.io/badge/node-%3E%3D18-339933?style=flat-square)](package.json)
[![Zero Dependencies](https://img.shields.io/badge/dependencies-0-0891b2?style=flat-square)](package.json)
[![Agent Skills](https://img.shields.io/badge/Agent_Skills-compatible-8A2BE2?style=flat-square)](skills/strict-git-repo/SKILL.md)
[![License: MIT](https://img.shields.io/github/license/carleft/strict-git-repo?style=flat-square)](LICENSE)

```bash
npx strict-git-repo doctor
```

[只读体检](#doctor) · [快速开始](#quick-start) · [对比传统工具](#comparison) · [命令速查](#commands) · [Agent Skill](#agent-skill) · [English](README.md)

</div>

<a id="doctor"></a>
## 先跑一次只读体检

在任意仓库里运行 `npx strict-git-repo doctor`，3 秒扫出近期 Git 历史、本地/Agent 护栏状态和可选的 GitHub 分支保护情况。

![strict-git-repo 只读体检报告示例](docs/assets/doctor-demo.svg)

> [!TIP]
> **严格只读，零入侵。** `doctor` 不写文件、不改 Git 配置，也不需要 GitHub 账号或 `gh`。离线、纯本地仓库以及 GitHub 免费版私有库都能完整运行，每条结论都会精确定位到具体 commit、文件或缺失的防护层。

<a id="comparison"></a>
## 为什么不用 husky + commitlint + rulesets？

Coding agent 踩的坑和人类不同：长对话里会忘掉 `AGENTS.md`，写功能时会顺手改掉 `package.json` 版本号，遇到 hook 报错会直接加 `--no-verify` 强过。

| AI 常见翻车行为 | 传统方案 | `strict-git-repo` |
| --- | --- | --- |
| 直接在 `main` 上提交代码 | `AGENTS.md` 软提示容易遗忘 | 本地 `pre-commit` + `PreToolUse` 双层拦下，并给出 `git switch -c ...` |
| 在普通功能提交里偷改 `package.json` 版本号 | `commitlint` / Rulesets 无法做字段级 diff | 字段级检查：放行改依赖，只把 `version` 锁定给 `release` |
| 用 `--no-verify` 或 `HUSKY=0` 跳过钩子 | 本地 Git hook 直接失效 | Claude Code `PreToolUse` 在命令执行前直接拦截 |
| GitHub 免费版个人私有库 | 无法开启服务端 Rulesets | 离线优先的本地 + Agent 防护，`doctor` 如实报告状态 |

<a id="quick-start"></a>
## 快速开始：装上护栏

```bash
npx strict-git-repo init
```

![个人 AI Git 工作流：三层护栏与原子发版](docs/assets/workflow-guardrails.svg)

`init` 会落地下述四条个人 GitHub Flow 规则，每次拦截都会返回确定的 `Next step:` 恢复指令，让 coding agent 立刻回到正轨：

1. **禁止在 `main` 直接提交** —— 先切分支；本地 hook 拦截直提交 `main` 与强推。
2. **短生命周期分支** —— 在 `feat/*`、`fix/*`、`docs/*`、`chore/*`、`refactor/*` 上开发，完成后合回。
3. **Conventional Commits** —— commit 和 PR 标题统一遵循 `<type>(<scope>): <summary>`。
4. **版本字段和标签只由发版改动** —— `VERSION`、`package.json`、`package-lock.json`、`pyproject.toml`、`Cargo.toml` 只能在 `chore(release): vX.Y.Z` 中变更；`--no-verify`、`HUSKY=0`、`core.hooksPath` 绕过会被拦截。

<details>
<summary><strong>查看 <code>init</code> 写入的文件清单（幂等，可先 <code>--dry-run</code> 预览）</strong></summary>

| 路径 | 作用 |
| --- | --- |
| `AGENTS.md` | 只维护一段 Git 工作流区块，你原有的其他规则原样保留。 |
| `.githooks/pre-commit`、`commit-msg`、`pre-push` | 极薄的转发脚本调用 CLI，并设置 `git config core.hooksPath .githooks`。 |
| `.githooks/strict-git-repo-agent-guard` 和 `.claude/settings.json` | 合并写入 `PreToolUse` Bash 护栏，阻止绕过 hook 或直推 `main`；传 `--agent none` 可跳过。 |
| `.github/workflows/git-guard.yml` | 可选的 PR 检查，仅在传 `--ci` 时生成。 |

在短分支上提交这套脚手架并合回主干。传 `--force` 可替换不一致的未受管 hook 或 workflow。

</details>

<a id="commands"></a>
## 命令速查

| 命令 | 作用 | 常用参数 |
| --- | --- | --- |
| `doctor [dir]` | 只读体检 Git 历史、本地/Agent 护栏与远端保护 | `--commits N`、`--branch`、`--json`、`--offline`、`--strict` |
| `init [dir]` | 安装个人工作流脚手架并自动跑一次 `doctor` | `--branch`、`--agent claude\|none`、`--ci`、`--dry-run`、`--force`、`--yes` |
| `release [bump]` | 同步更新版本字段、写入 `CHANGELOG.md`、提交并打 `vX.Y.Z` 标签（从不推送） | `patch\|minor\|major\|x.y.z`、`--dry-run`、`--no-changelog`、`--no-tag` |
| `check` | 开 PR 前校验 commit、PR 标题、版本 diff 与标签 | `--base <ref>`、`--range <a..b>`、`--pr-title`、`--tag`、`--json` |

```bash
# 只体检，不改动任何文件
npx strict-git-repo doctor --offline

# 预览发版版本号和自动生成的 CHANGELOG.md 段落
npx strict-git-repo release minor --dry-run

# 在本地完成发版提交与 annotated tag，确认无误后再自行推送
npx strict-git-repo release minor

# 开 PR 前本地检查当前分支
npx strict-git-repo check --base origin/main
```

<details>
<summary><strong><code>release</code> 如何自动生成 <code>CHANGELOG.md</code></strong></summary>

`release` 会汇总上一个 `v*` 标签之后的 Conventional Commits，按 **Breaking Changes**、**Features**、**Fixes**、**Other** 分组（自动省略空分组），并将带日期的 `## vX.Y.Z (YYYY-MM-DD)` 段落插入 `CHANGELOG.md` 顶部；传 `--no-changelog` 可跳过。工作区不干净、处于 detached HEAD、存在重复版本标题或版本号未递增时都会拒绝执行。

</details>

<a id="agent-skill"></a>
## Agent Skill

仓库在 [`skills/strict-git-repo`](skills/strict-git-repo/SKILL.md) 内置了完整的 Agent Skill 与零依赖 CLI，引导 agent 先跑 `doctor`、在短分支上工作、遵循 Conventional Commits、不手改版本或标签，并将发版留给你操作。

```bash
# Codex（全局安装）
mkdir -p ~/.codex/skills
ln -sfn "$PWD/skills/strict-git-repo" ~/.codex/skills/strict-git-repo

# Claude Code（项目级安装）
mkdir -p .claude/skills
ln -sfn "$PWD/skills/strict-git-repo" .claude/skills/strict-git-repo
```

<a id="scope"></a>
> [!NOTE]
> ## 诚实的边界
> - **工作流护栏，不是操作系统沙箱：** 拥有本机 shell 权限的人可以改 Git 配置关掉 hook。它保护的是诚实的个人开发流不被 AI 跑偏或走捷径破坏，不防恶意管理员。
> - **GitHub 免费版私有库：** 无法启用服务端 Rulesets；此时本地与 Agent 护栏是实际生效层，`doctor` 会如实说明。
> - **支持的版本格式：** `json`、`toml`（`pyproject.toml` / `Cargo.toml`）和 `plain`（`VERSION`、`skills/*/VERSION`）。
> - **依赖与安全：** 仅需 Node 18+ 和 Git（`gh` 可选，仅用于 `doctor` 远端检查）。`release` 从不推送，请确认 commit 和 tag 后再手动推送。

## License

[MIT](LICENSE)
