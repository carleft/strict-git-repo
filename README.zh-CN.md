<div align="center">

# strict-git-repo

**管住 AI 乱提交、乱改版本号的轻量 Git 工具，零依赖，先检测再接入。**

[![npm](https://img.shields.io/npm/v/strict-git-repo?style=flat-square&color=0891b2&label=npm)](https://www.npmjs.com/package/strict-git-repo)
[![Node >=18](https://img.shields.io/badge/node-%3E%3D18-339933?style=flat-square)](package.json)
[![Zero Dependencies](https://img.shields.io/badge/dependencies-0-0891b2?style=flat-square)](package.json)
[![Agent Skills](https://img.shields.io/badge/Agent_Skills-compatible-8A2BE2?style=flat-square)](skills/strict-git-repo/SKILL.md)
[![License: MITNC-1.0](https://img.shields.io/badge/License-MITNC--1.0-red.svg?style=flat-square)](LICENSE)

```bash
npx strict-git-repo doctor
```

[快速检测](#check) · [为什么不用 husky？](#comparison) · [快速接入](#setup) · [命令速查](#commands) · [Agent 支持矩阵](#agent-support) · [Agent Skill](#agent-skill) · [English](README.md)

</div>

<a id="check"></a>
## 快速检测

在任意仓库里直接跑一行 `npx strict-git-repo doctor`，几秒钟扫出最近的提交习惯、本地 hook 配置、Agent 拦截状态，以及 GitHub 分支保护情况。

![strict-git-repo 快速检测报告示例](docs/assets/doctor-demo.svg)

> [!TIP]
> `doctor` 是纯只读的，不改任何文件，也不动 Git 配置，不需要 GitHub 账号或 `gh`。离线仓库、GitHub 免费私有库都能跑，每条问题都会直接标出对应的 commit、文件或缺失的检查。

<a id="comparison"></a>
## 为什么不用 husky + commitlint + rulesets？

用 AI 写代码时踩的坑跟自己写不太一样：对话长了会忘掉 `AGENTS.md`，写功能时会顺手改掉 `package.json` 版本号，遇到 hook 报错就直接加 `--no-verify` 绕过去。

| AI 常见翻车场景 | 传统配置 | `strict-git-repo` |
| --- | --- | --- |
| 直接在 `main` 上提交代码 | `AGENTS.md` 写了也容易忘 | 本地 `pre-commit` + `PreToolUse` 直接拦下，并提示 `git switch -c ...` |
| 写功能时顺手改了 `package.json` 版本号 | `commitlint` 和 Rulesets 管不到字段级 diff | 只锁 `version` 字段必须走 `release`，改依赖正常放行 |
| 加 `--no-verify` 或 `HUSKY=0` 跳过 hook | 本地 Git hook 直接失效 | Claude Code / Codex CLI / Cursor 原生命令拦截在命令执行前直接拦住 |
| 误提交 `.env` 或私钥文件 | 依赖额外的密钥扫描或 `.gitignore` 习惯 | 零配置按文件名拦截 `.env` / `.env.*` 和私钥（`id_rsa`、`id_ed25519`、`*.pem`、`*.key`、`*.p12`、`*.pfx`），在 `pre-commit`、`check`、`doctor` 三处生效（放行删除、`.env.example`/`.sample`/`.template`/`.dist`/`.defaults` 和 `*.pub`/`*.crt`/`*.cer`） |
| GitHub 免费版个人私有库 | 开不了服务端 Rulesets | 本地和 Agent 侧直接生效，`doctor` 会如实标注远端状态 |

<a id="setup"></a>
## 快速接入

```bash
# 已有仓库或当前目录（非 Git 目录会自动执行 git init）
npx strict-git-repo init

# 也可以传入相对或绝对路径，自动新建目录并初始化为 Git 仓库
npx strict-git-repo init ./my-app
```

![个人 AI Git 工作流：三层检查与自动发版](docs/assets/workflow-guardrails.svg)

运行 `init` 会配好五条 GitHub Flow 与安全红线。命令被拦下时会顺带打印 `Next step:` 提示，AI 照着改完重试就行：

1. 不在 `main` 上直接提交，先切分支；本地 hook 会拦住 `main` 直提交和强推。
2. 用短分支开发（`feat/*`、`fix/*`、`docs/*`、`chore/*`、`refactor/*`），写完合回主干。
3. 提交信息和 PR 标题遵循 Conventional Commits（`<type>(<scope>): <summary>`）。
4. `VERSION`、`package.json`、`package-lock.json`、`pyproject.toml`、`Cargo.toml` 里的版本号和 `v*` 标签只通过 `release` 更新，同时拦住 `--no-verify`、`HUSKY=0`、改写 `core.hooksPath` 等绕过方式。
5. 禁止提交 `.env` 与私钥文件：`.env` / `.env.*` 及常见私钥文件名（`id_rsa`、`id_ed25519`、`id_ecdsa`、`id_dsa`、`*.pem`、`*.key`、`*.p12`、`*.pfx`）会在 `pre-commit`、`check`、`doctor` 三处统一拦截，放行删除操作及模板/公钥文件（`.env.example`/`.sample`/`.template`/`.dist`/`.defaults`、`*.pub`/`*.crt`/`*.cer`、`*.example`/`.sample`/`.template`）。

<details>
<summary><strong>查看 <code>init</code> 写入的文件（可重复执行，支持 <code>--dry-run</code> 预览）</strong></summary>

| 路径 | 作用 |
| --- | --- |
| `AGENTS.md` | 写入一段 Git 规范区块，你原来写的内容原样保留。 |
| `.githooks/pre-commit`、`commit-msg`、`pre-push` | 轻量转发脚本调用 CLI，并设置 `git config core.hooksPath .githooks`。 |
| `.githooks/strict-git-repo-agent-guard`、`.claude/settings.json`、`.codex/hooks.json`、`.cursor/hooks.json` | 可选的 Agent 命令拦截转发脚本与配置，挡住绕过 hook 和直推 `main`，按 `--claude-hooks`、`--codex-hooks`、`--cursor-hooks` 生成。 |
| `.github/workflows/git-guard.yml` | 可选的 GitHub Actions PR 检查 workflow，只有传 `--github-ci` 时才生成。 |

把这些文件提交到短分支再合回主干即可。如果仓库里已有同名自定义脚本，传 `--force` 可覆盖；如果本地 `core.hooksPath` 已指向其他目录（例如 `.husky/_`），也要显式传 `--force` 才会改写，否则 `init` 会把它报成冲突并保留原值。

</details>

<a id="commands"></a>
## 命令速查

| 命令 | 作用 | 常用参数 |
| --- | --- | --- |
| `doctor [dir]` | 只读检查 Git 历史、本地/Agent 拦截与远端保护 | `--commits N`、`--since <ref>`、`--branch`、`--json`、`--offline`、`--strict` |
| `init [dir]` | 非 Git 目录自动建目录并 `git init`，安装工作流配置（空仓库自动生成首次提交）并跑一次 `doctor` | `--branch`、`--claude-hooks`、`--codex-hooks`、`--cursor-hooks`、`--github-ci`、`--no-commit`、`--dry-run`、`--force`、`--yes` |
| `release [bump]` | 同步更新版本号、写入 `CHANGELOG.md`、提交并打 `vX.Y.Z` 标签（不自动推送） | `patch\|minor\|major\|x.y.z`、`--dry-run`、`--no-changelog`、`--no-tag` |
| `check` | 开 PR 前检查提交记录、PR 标题、版本改动和标签 | `--base <ref>`、`--range <a..b>`、`--pr-title`、`--tag`、`--json` |

```bash
# 只检测，不改动任何文件
npx strict-git-repo doctor --offline

# 只检测某个基线标签之后的提交和标签
npx strict-git-repo doctor --since v0.4.0

# 预览下一次版本号和自动生成的 CHANGELOG.md
npx strict-git-repo release minor --dry-run

# 在本地生成发版提交和 annotated tag，检查完自己推
npx strict-git-repo release minor

# 开 PR 前本地检查当前分支
npx strict-git-repo check --base origin/main
```

<details>
<summary><strong><code>release</code> 如何生成 <code>CHANGELOG.md</code></strong></summary>

`release` 会读取上一个 `v*` 标签之后的 Conventional Commits，按 **Breaking Changes**、**Features**、**Fixes**、**Other** 分组（空分组自动省略），在 `CHANGELOG.md` 顶部写入 `## vX.Y.Z (YYYY-MM-DD)`；传 `--no-changelog` 可跳过。工作区有未提交改动、处于 detached HEAD、版本标题重复或版本号没有递增时都会拒绝执行。

</details>

<a id="agent-support"></a>
## Agent 支持矩阵

| Agent | `init` 参数 | 配置文件 | 说明 |
| --- | --- | --- | --- |
| Claude Code | `--claude-hooks` | `.claude/settings.json`（`PreToolUse`） | 通过 `$CLAUDE_PROJECT_DIR` 调用 `.githooks/strict-git-repo-agent-guard`。 |
| Codex CLI | `--codex-hooks` | `.codex/hooks.json`（`PreToolUse`） | 通过 `git rev-parse --show-toplevel` 定位仓库根目录；首次加载项目 hook 需在 `/hooks` 中确认信任。 |
| Cursor | `--cursor-hooks` | `.cursor/hooks.json`（`beforeShellExecution`） | 读取项目级 `.cursor/hooks.json`，拦截时向 `stdout` 返回 JSON `permission: "deny"`。 |

<a id="agent-skill"></a>
## Agent Skill

Claude Code、Codex、Cursor 等支持 Agent Skills 的工具可以直接一行安装：

```bash
npx skills add carleft/strict-git-repo
```

Skill 文件在 [`skills/strict-git-repo/SKILL.md`](skills/strict-git-repo/SKILL.md)。装好后，Agent 会先跑 `doctor`、自觉切短分支、按 Conventional Commits 提交、不手改版本号和标签，把发版留给你操作。

<a id="scope"></a>
> [!NOTE]
> ## 适用范围与局限
> - 本机有 shell 权限的人随时可以改 Git 配置关掉 hook。这套工具用来防个人开发时 AI 跑偏和走捷径，不是系统级沙箱。
> - GitHub 免费版私有库用不了服务端 Rulesets，此时主要靠本地和 Agent 侧拦截，`doctor` 会如实说明。
> - 版本号追踪支持 `json`、`toml`（`pyproject.toml` / `Cargo.toml`）和 `plain`（`VERSION`、`skills/*/VERSION`）。
> - 需要 Node 18+ 和 Git（`gh` 可选，仅用于 `doctor` 检查远端状态）。`release` 不会自动推送，请检查完提交和 tag 后手动推送。
> - 版本号统一为三段式 `MAJOR.MINOR.PATCH`，不接受 pre-release / build 后缀；`agent-guard` 会拦截手工创建或移动 `v*` 标签（包括 pre-release 名称），发版一律走 `release`。
> - Agent 命令拦截（`agent-guard`，适配 Claude Code、Codex CLI 与 Cursor）会先拆开 `env -S` / `--split-string`、子 shell、`$(...)` / 反引号、`eval`，以及 `GIT_CONFIG_*`、`-c alias.*`、`--config-env=alias.*` 等 Git 配置/别名绕过，并拦截删除主分支的 `git push`。这是启发式检查，不是完整 Shell 解析器。
> - 如果拦截器读不到或解析不了 stdin 输入，或内部异常，会 fail-open（`exit 0`），避免卡死 Agent 终端；因此畸形命令可能被放过。

## License

[MIT + NO CLAUDE License (MITNC-1.0)](LICENSE)
