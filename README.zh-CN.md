# strict-git-repo

[English](README.md) | [简体中文](README.zh-CN.md)

创建一个带严格版本管理的空 Git 仓库。

一条命令就能得到一个适合 AI 反复迭代的仓库：

- `main` 始终可发布：可以直接提交，也可以用短命分支 + squash 合并处理较大的改动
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
npx strict-git-repo@0.2.2 init
```

或者装成全局 CLI：

```bash
npm install -g strict-git-repo
strict-git-repo init
```

想从 Git 安装，就锁定一个发布 tag：

```bash
npm install -g github:carleft/strict-git-repo#v0.2.2
strict-git-repo init
```

把 `v0.2.2` 换成[发布页](https://github.com/carleft/strict-git-repo/releases)上的任意 tag。

以上方式都会初始化**当前目录**，该目录必须为空。想让它自己建目录：

```bash
strict-git-repo init my-project
strict-git-repo init my-project --initial-version 0.1.0
```

## Skill

从发布 tag 安装 agent skill：

```bash
npx skills add carleft/strict-git-repo@v0.2.2 -s strict-git-repo
```

之后直接让 agent「建一个带严格版本管理的新项目」，skill 跑的是同一个脚手架。

skill 也随 npm 包一起发布，所以可以跟着依赖版本走：

```bash
npm install -D strict-git-repo
npx skills sync -y
```

## `init` 做了什么

- 在目标目录生成全部治理文件
- `git init -b main`
- 把 `.githooks` 安装到 `.git/hooks`
- 提交一次：`chore: initial scaffold`
- 不打 tag、不建 remote；版本 `0.0.0` 表示「尚未发布」

第一次发布：

```bash
scripts/release.sh minor "first release"   # -> v0.1.0
```

发布脚本在以下情况会拒绝执行：不在 `main`、工作区有改动、与 `origin/main` 不同步、tag 已存在。它会更新 `VERSION` 和 `CHANGELOG.md`，提交 `chore(release): vX.Y.Z`，并在该提交落到 `main` 之后创建附注 tag。Node 项目还会同步 `package.json` 和 `package-lock.json`。如果 `main` 受保护，它会推送 `release/vX.Y.Z` 分支并开一个发布 PR；PR 被 squash 合并后，运行 `scripts/release.sh --tag "notes"` 创建并推送 tag。

## 环境要求

Node 18+ 和 git。`gh` 可选，只用于创建 GitHub Release。

## License

MIT
