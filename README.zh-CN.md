<h1 align="center">strict-git-repo</h1>

<p align="center"><strong>给 agent 用的 git 工作流。</strong></p>

<p align="center">
  为你的项目初始化一套适合 Agent 开发的 Git 工作流。
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/strict-git-repo"><img alt="npm version" src="https://img.shields.io/npm/v/strict-git-repo?color=0891b2&label=npm"></a>
  <a href="https://www.npmjs.com/package/strict-git-repo"><img alt="npm downloads" src="https://img.shields.io/npm/dm/strict-git-repo?color=0891b2"></a>
  <a href="https://github.com/carleft/strict-git-repo/actions/workflows/guard.yml"><img alt="CI" src="https://github.com/carleft/strict-git-repo/actions/workflows/guard.yml/badge.svg"></a>
  <a href="https://github.com/carleft/strict-git-repo/blob/main/LICENSE"><img alt="license" src="https://img.shields.io/github/license/carleft/strict-git-repo"></a>
  <a href="https://github.com/carleft/strict-git-repo/blob/main/package.json"><img alt="node" src="https://img.shields.io/node/v/strict-git-repo"></a>
</p>

<p align="center">
  <a href="README.md">English</a> |
  <a href="README.zh-CN.md">简体中文</a>
</p>

<p align="center">
  <img src="https://raw.githubusercontent.com/carleft/strict-git-repo/main/docs/assets/overview.zh-CN.png" alt="strict-git-repo 一览：一条命令、AGENTS.md 说明、hooks 和 CI 兜底" width="900">
</p>

<p align="center">
  <a href="https://raw.githubusercontent.com/carleft/strict-git-repo/main/docs/assets/init-demo.mp4">
    <img src="https://raw.githubusercontent.com/carleft/strict-git-repo/main/docs/assets/init-demo.gif" alt="strict-git-repo 交互式初始化" width="860">
  </a>
</p>

<p align="center"><sub>17 秒演示 · 点击图片打开 MP4</sub></p>

## 为什么需要它

AI agent 提交代码很快，也很快把仓库弄乱：随手改版本号、凭空打 tag、
commit message 不按约定。只在 prompt 里叮嘱一句，迟早会被跳过。

`strict-git-repo` 把流程落进仓库本身：`AGENTS.md` 告诉 agent 怎么提交、
怎么开分支、怎么改版本、怎么发布；hooks 和 CI 拦下没照做的提交——包括
agent 自己。

| | |
| --- | --- |
| **AGENTS.md 说清流程** | 一条命令生成 `AGENTS.md` 和 `GIT_RULES.md`，agent 知道怎么提交、怎么开分支、怎么发版。 |
| **不靠自觉，靠拦截** | `commit-msg`、`pre-commit`、`pre-push` 和 CI 拦下格式不对的提交、手改的版本号和手打的 tag。 |
| **版本只在发布时变** | `VERSION` 只能通过 `scripts/release.sh` 变化，所有声明的清单文件跟着它走。 |
| **兼容已有项目** | 保留历史、remote、tag、README、changelog 和项目文件。规则文件冲突时会在写入前停止。 |
| **跨语言版本同步** | 一份 manifest 同步 JSON、TOML、YAML、XML、INI、Gradle、纯文本 `VERSION`、README 安装示例和标记行。 |
| **默认交互式** | 在终端里选择开发模式、发布主分支、版本基线、推送策略和合并策略。 |
| **保持简单** | hooks 和发布脚本都是普通 shell，除 Node 和 Git 外没有运行时依赖。 |

## 快速开始

不安装直接运行：

```bash
npx strict-git-repo init
```

固定版本：

```bash
npx strict-git-repo@0.2.3 init
```

或者全局安装：

```bash
npm install -g strict-git-repo
strict-git-repo init
```

从 Git tag 安装：

```bash
npm install -g github:carleft/strict-git-repo#v0.2.3
strict-git-repo init
```

以上方式都会直接配置当前目录。也可以指定目录：

```bash
strict-git-repo init my-project
```

非交互环境默认使用快速初始化。明确想跳过提问时，可以加 `--quick`。

## 工作方式

<p align="center">
  <img src="https://raw.githubusercontent.com/carleft/strict-git-repo/main/docs/assets/workflow.png" alt="strict-git-repo 初始化、提交和发布流程" width="100%">
</p>

三个阶段，一套策略：

1. **初始化。** 选择分支模型、发布主分支和版本基线，已有项目文件保持不变。
2. **提交。** 按所选工作流直接提交，或通过短命分支和 Pull Request 合并。
3. **发布。** `scripts/release.sh` 只计算一次新版本，同步所有声明文件、写入 changelog、创建发布提交并打 tag。

## 开发模式

| 预设 | 适合 | 默认行为 |
| --- | --- | --- |
| **Trunk-Based + Release Tags** | 小团队和快速迭代 | 允许直接提交和推送；squash 合并 |
| **GitHub Flow + Release Tags** | 需要保护分支和 PR review | 必须走 PR；squash 合并 |
| **Custom** | 已有分支或合并习惯 | 单独选择推送策略和合并策略 |

已有仓库会保留自己的发布主分支名称。输入不存在的分支时会立即校验，并可当场创建。

<p align="center">
  <img src="https://raw.githubusercontent.com/carleft/strict-git-repo/main/docs/assets/workflow-presets.zh-CN.png" alt="工作流预设：Trunk-Based、GitHub Flow 与自定义分支形态对比" width="100%">
</p>

## `init` 会生成什么

```text
your-repo/
├── .githooks/
│   ├── commit-msg
│   ├── pre-commit
│   └── pre-push
├── .github/workflows/guard.yml
├── .strict-git-repo.conf
├── .version-sync.json
├── AGENTS.md
├── CHANGELOG.md
├── GIT_RULES.md
├── VERSION
└── scripts/
    ├── changelog.sh
    ├── check-commits.sh
    ├── release.sh
    ├── setup-hooks.sh
    ├── sync-version.mjs
    └── sync-version.sh
```

这个工具刻意**不生成** `README.md`。它负责 Git 工作流，不是项目脚手架模板。

已有 `.gitignore`、`.gitattributes`、`CHANGELOG.md` 和 `AGENTS.md` 会保留；
已有 Git 历史、remote 和 tag 不会被改写。

## 发布流程

```bash
# 正常提交
git commit -m "feat: add billing"

# 创建发布
scripts/release.sh minor "billing"
```

发布脚本会：

- 拒绝在错误分支、脏工作区、与远端不同步或目标 tag 已存在时执行
- 只计算一次新版本，然后把该版本交给所有版本适配器
- 创建 `chore(release): vX.Y.Z` 提交和附注 `vX.Y.Z` tag
- 暂存修改，并在交互式终端里暂停，方便运行 `git diff --cached` 检查提交内容
- 在禁止直接推送或分支受保护时，回退到 `release/vX.Y.Z` 分支和 PR 流程

自动化场景可设置 `RELEASE_REVIEW=0` 跳过交互暂停。

## 版本同步

`VERSION` 是唯一版本来源。`scripts/sync-version.sh` 会更新 `.version-sync.json`
声明的文件：

```json
{
  "files": [
    { "path": "VERSION", "type": "plain" },
    { "path": "package.json", "type": "json" },
    { "path": "pyproject.toml", "type": "toml", "section": "project" },
    { "path": "pom.xml", "type": "xml", "depth": 1 },
    { "path": "README.md", "type": "npm-pin", "names": ["my-package"] }
  ]
}
```

| 类型 | 常见文件 | 说明 |
| --- | --- | --- |
| `plain` | `VERSION` | 写入版本号并保留结尾换行 |
| `json` | `package.json`、`package-lock.json`、`composer.json` | 可用 `pointers`；保留原格式 |
| `toml` | `pyproject.toml`、`Cargo.toml` | 定位指定 `section` 和 `key` |
| `yaml` | `pubspec.yaml`、`Chart.yaml` | 保留 `+build` 后缀 |
| `xml` | `pom.xml`、`*.csproj`、`*.props` | 按深度匹配 `<version>` |
| `ini` | `setup.cfg`、`tox.ini` | 定位指定 `section` |
| `gradle` | `build.gradle`、`build.gradle.kts` | 改写 `version` 声明 |
| `marker` | 任意文本文件 | 替换带有 `x-sync-version` 标记的版本号 |
| `npm-pin` | README | 只更新声明包名的 `pkg@1.2.3` 和 `pkg#v1.2.3` |

manifest 归用户所有，`init` 不会覆盖。删掉一条就停止同步该文件；新增版本文件时手动加一条。

没有结构化清单的文件，可以标记版本所在行：

```yaml
image: ghcr.io/acme/app:1.2.3  # x-sync-version
```

```markdown
<!-- x-sync-version-start -->
Install v1.2.3
<!-- x-sync-version-end -->
```

也支持 `x-release-please-version` 标记。

## CLI

```text
strict-git-repo init [dir] [options]
```

| 选项 | 说明 |
| --- | --- |
| `--quick`、`--yes` | 使用推荐默认值，不提问 |
| `--customize` | 询问完整工作流配置 |
| `--workflow <name>` | `trunk`、`github-flow` 或 `custom` |
| `--branch <name>` | 指定发布主分支 |
| `--create-branch` | 分支不存在时创建 |
| `--version <x.y.z>` | 指定初始版本基线 |
| `--allow-direct-push` | 允许直接推送到发布分支 |
| `--pull-request-only` | 策略上要求走 PR |
| `--merge-strategy <name>` | `squash`、`merge` 或 `rebase` |
| `--force` | 替换内容不同的生成类规则文件 |
| `--dry-run` | 只展示计划，不写入 |

不带参数运行 `strict-git-repo` 会输出帮助。

## 防护层

| 层 | 保护内容 |
| --- | --- |
| `commit-msg` | Conventional Commits 提交格式 |
| `pre-commit` | 禁止手改 `VERSION` 或 `package.json` 版本；检查直接推送策略 |
| `pre-push` | 禁止手动推送 tag；策略关闭时禁止直接推送发布分支 |
| `guard.yml` | 版本格式、声明文件漂移、PR 标题、发布提交和 tag 祖先关系 |
| `release.sh` | 一次版本计算、一个发布提交、一个附注 tag |

这一层不依赖 agent 读过任何东西：每次提交都会触发 hook，每次 push 和 PR
都会跑 CI。

这些检查刻意保持精简。如果你已经在用 `husky`、`pre-commit`、`lefthook`、
`commitlint`、`release-please` 或 `changesets`，可以继续使用。`strict-git-repo`
扮演初始化器和策略层的角色，不替代所有专业工具。

## Agent Skill

从发布 tag 安装 skill：

```bash
npx skills add carleft/strict-git-repo@v0.2.3 -s strict-git-repo
```

skill 也随 npm 包一起发布：

```bash
npm install -D strict-git-repo
npx skills sync -y
```

然后让 Agent 用严格版本管理配置项目。Skill 会调用同一个初始化器，并在修改前读取 `GIT_RULES.md`。

## 开发

```bash
npm test
npm link
```

仓库自己的 hooks 和 CI 会执行与生成项目相同的规则。`npm test` 会在临时目录里跑完整测试。

README 媒体存放在 [`docs/assets`](https://github.com/carleft/strict-git-repo/tree/main/docs/assets)。

## 文档

- [GIT_RULES.md](https://github.com/carleft/strict-git-repo/blob/main/GIT_RULES.md) — 生成到项目里的规则
- [SKILL.md](https://github.com/carleft/strict-git-repo/blob/main/skills/strict-git-repo/SKILL.md) — Agent 使用说明
- [CHANGELOG.md](https://github.com/carleft/strict-git-repo/blob/main/CHANGELOG.md) — 发布历史
- [Releases](https://github.com/carleft/strict-git-repo/releases)
- [Issues](https://github.com/carleft/strict-git-repo/issues)

## 环境要求

Node 18+ 和 Git。`gh` 可选，用于创建 GitHub Release。

## License

MIT
