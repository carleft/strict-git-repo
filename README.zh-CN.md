# strict-git-repo

[English](README.md) | [简体中文](README.zh-CN.md)

为新项目或已有项目配置严格的 Git 版本管理。

一条命令就能得到一个适合 AI 反复迭代的仓库：

- 可选择 **Trunk-Based + Release Tags**（允许直接提交）、**GitHub Flow + Release Tags**（必须走 PR），或自定义策略
- 只有一个发布主分支，tag 作为发布节点
- `VERSION` 是唯一版本来源，与语言无关
- Node 项目保持同步：发布时 `package.json` 和 `package-lock.json` 会更新到与 `VERSION` 一致
- 本地 hook 强制 Conventional Commits
- hook 和 CI 强制「只有发布才能改版本号、打 tag」
- Git 规则写在 `GIT_RULES.md`，由 `AGENTS.md` 引用，项目自己的 agent 规则单独放

## 安装与运行

不安装，直接运行：

```bash
npx strict-git-repo init
```

锁定具体版本：

```bash
npx strict-git-repo@0.2.3 init
```

或者装成全局 CLI：

```bash
npm install -g strict-git-repo
strict-git-repo init
```

想从 Git 安装，就锁定一个发布 tag：

```bash
npm install -g github:carleft/strict-git-repo#v0.2.3
strict-git-repo init
```

把版本号换成[发布页](https://github.com/carleft/strict-git-repo/releases)上的任意 tag。

以上方式都会在**当前目录**直接配置 Git 规则，已有项目文件会保留；不会生成 `README.md`。如果规则文件路径已有不同内容，会列出冲突并停止，不会覆盖或静默跳过。也可以指定一个目录：

```bash
strict-git-repo init my-project
```

交互式终端会启动引导式向导：彩色标题、树状进度线、方向键选择开发模式，并在首次提交前展示配置摘要。之后询问使用**快速初始化**（推荐默认项）还是**自定义流程**。快速初始化默认选择 **Trunk-Based + Release Tags**，并优先识别仓库远端默认分支，其次选择已有的 `main`/`master`；新项目使用 `main`。版本基线从项目版本文件或当前分支可达的 tag 推断，新项目默认 `0.0.0`；项目文件已有版本时，向导会要求使用该基线，并提示通过发布流程升级。已有仓库无法推断版本时会询问，不会猜测。输入不存在的发布分支时会立即校验，并可当场选择创建。最终的 **Review** 页面保留标题，清掉向导过程，每一项配置都可以直接选中；光标移动时会提示回车能修改什么，最后一行是提交。非交互运行默认走快速初始化。也可以通过 `--workflow trunk|github-flow|custom`、`--branch`、`--create-branch`、`--version`、`--allow-direct-push`、`--pull-request-only` 和 `--merge-strategy` 显式指定；修改预设的推送或合并策略时，模式会记录为 `custom`。

## Skill

从发布 tag 安装 agent skill：

```bash
npx skills add carleft/strict-git-repo@v0.2.3 -s strict-git-repo
```

之后直接让 agent「建一个带严格版本管理的新项目」，skill 跑的是同一个脚手架。

skill 也随 npm 包一起发布，所以可以跟着依赖版本走：

```bash
npm install -D strict-git-repo
npx skills sync -y
```

## `init` 做了什么

- 在目标目录生成 Git 治理文件，不生成 `README.md`
- 普通项目默认以 `main` 初始化；已有仓库保留历史和 remote，并指定一个已有分支作为发布主分支
- 写入 `.strict-git-repo.conf`，让发布脚本和 hooks 共用开发模式、主分支及推送策略
- 写入 `.version-sync.json`，声明哪些文件携带版本号
- 把 `.githooks` 安装到仓库的 hooks 目录（linked worktree 也支持）
- 自动生成英文 Conventional Commit：新仓库使用 `chore: initialize project`，已有仓库使用 `chore: configure strict-git-repo`
- 保留已有项目文件；规则文件冲突时先列出路径并停止
- 从 `VERSION`、Node 包版本和可达的版本 tag 推断版本基线
- 不新建 tag 或 remote；已有 tag 和 remote 会保留。版本 `0.0.0` 表示「尚未发布」
- 已有 Git 仓库必须工作区干净；若无法从版本文件或可达 tag 推断基线，会停止并要求先明确版本

第一次发布：

```bash
scripts/release.sh minor "first release"   # -> v0.1.0
```

发布脚本使用配置中的发布主分支。工作区有改动、与远端不同步或 tag 已存在时会拒绝执行。它只计算一次新版本号，然后交给 `scripts/sync-version.sh` 按 `.version-sync.json` 改写所有声明的文件；随后提交 `chore(release): vX.Y.Z` 并创建附注 tag。关闭直接推送或分支受保护时，会推送 `release/vX.Y.Z` 分支以供 PR 合并。

## 版本同步

`VERSION` 是唯一版本来源。其他清单文件无法在构建时读取它，所以 `scripts/sync-version.sh` 会把发布版本写入 `.version-sync.json` 声明的文件：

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

`init` 只在 `.version-sync.json` 不存在时生成这份清单。清单归用户所有，不会被覆盖：`sync-version.sh` 不会自行追加文件，所以从清单里删掉一条，就等于停止同步该文件。新增版本文件时手动加一条。清单声明的文件必须存在；文件缺失会让同步失败，而不是被静默跳过。适配器是结构化的，不是全文搜索替换：

| 类型 | 覆盖 | 说明 |
| --- | --- | --- |
| `plain` | `VERSION` | 写入版本号并保留结尾换行 |
| `json` | `package.json`、`package-lock.json`、`composer.json`、`deno.json` | 可用 `pointers` 指向嵌套字段；保留原格式 |
| `toml` | `pyproject.toml`、`Cargo.toml` | 定位指定 `section` 和 `key` |
| `yaml` | `pubspec.yaml`、`Chart.yaml` | 保留 `+build` 后缀 |
| `xml` | `pom.xml`、`*.csproj`、`*.props` | 按深度匹配 `<version>` |
| `ini` | `setup.cfg`、`tox.ini` | 定位指定 `section` |
| `gradle` | `build.gradle`、`build.gradle.kts` | 改写 `version` 声明 |
| `marker` | 任意文本文件 | 替换带有 `x-sync-version` 标记的那一行上的版本号（行内或区块） |
| `npm-pin` | README | 只改声明过的包名，支持 `pkg@1.2.3` 与 `pkg#v1.2.3` |

`marker` 用于没有结构化清单的文件，比如文档、Helm values、Docker Compose。给持有版本号的那一行加标记，标记会保留，所以每次发版都能再次更新：

```yaml
image: ghcr.io/acme/app:1.2.3  # x-sync-version
```

```markdown
<!-- x-sync-version-start -->
Install v1.2.3
<!-- x-sync-version-end -->
```

没有标记的行永远不会被改动。这沿用了 release-please 的 `x-release-please-version` 约定，两种标记都支持。

## Changelog 与提交校验

`release.sh` 会根据上一个 tag 到 `HEAD` 之间的 Conventional Commits 自动生成发布说明，分组方式与 `conventional-changelog` 一致：破坏性变更、新功能、修复、性能、重构、回滚。`docs`、`test`、`ci`、`build` 类型的提交会被省略，避免噪音。你作为第二个参数传入的 notes 会打印在最前面。

```bash
scripts/changelog.sh v1.1.0 HEAD 1.2.0 "可选说明"
scripts/check-commits.sh origin/main..HEAD
```

`check-commits.sh` 与本地 `commit-msg` hook 使用完全相同的规则，所以本地能过的提交在 CI 也能过。guard workflow 会在 PR 上运行它。

## 与其他工具的关系

这是一个初始化器和编排层，不替代专业工具：

- **Hooks**：生成的是纯 shell，不依赖 Node、Python 或包管理器。如果你已经在用 `husky`、`pre-commit`、`lefthook`，继续用；我们会备份已有 hook，而不是删除。
- **提交校验**：内置检查刻意保持简单。需要自定义规则时，接入 `commitlint` 并让 `commit-msg` hook 调用它。
- **发版**：`release.sh` 是本地优先。`release-please` 和 `changesets` 是 PR 驱动；如果采用它们，可以保留本工具做仓库初始化，关闭本地发版步骤。
- **版本文件**：`.version-sync.json` 对应 `standard-version` 的 `packageFiles`/`bumpFiles`，以及 `commitizen` 的 `version_files`。

随时可以检查和修复版本漂移：

```bash
scripts/sync-version.sh --check        # 有漂移时退出码 1 并列出文件
scripts/sync-version.sh --write 0.3.0  # 改写声明的文件
```

`release.sh` 会打印本次改写的文件并暂存；在交互式终端里会先暂停，方便运行 `git diff --cached` 复查，确认后再生成发布提交。自动化场景可设置 `RELEASE_REVIEW=0` 跳过暂停。

对已有规则文件的仓库再跑 `init` 就是升级：默认拒绝覆盖任何不同的文件，并提示加 `--force`。`--force` 会替换生成类文件（`GIT_RULES.md`、`.githooks/*`、workflow、`scripts/*` 和配置），但永远不会覆盖 `VERSION`、`.version-sync.json`、`CHANGELOG.md`、`AGENTS.md`。历史、remote、tag 和项目文件都会保留。

## 环境要求

Node 18+ 和 git。`gh` 可选，只用于创建 GitHub Release。

## License

MIT
