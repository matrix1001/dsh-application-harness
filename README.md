# Application Harness

[![CI](https://github.com/matrix1001/dsh-application-harness/actions/workflows/ci.yml/badge.svg?branch=master)](https://github.com/matrix1001/dsh-application-harness/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![DSH](https://img.shields.io/badge/DSH-0.2.3--alpha.3-blue.svg)](https://github.com/deepseek-ai/deepseek-harness)
[![Release](https://img.shields.io/github/v/release/matrix1001/dsh-application-harness?label=release)](https://github.com/matrix1001/dsh-application-harness/releases)

## 让应用以同一种方式被人使用、被 AI 调用，并与其他应用协作

Application Harness 是一个面向人、AI 和应用协作的应用框架。它把“应用”看成一个完整单元：有自己的数据和业务规则，可以带页面，也可以只提供操作；人、会话 AI 和其他应用通过同一套业务能力和权限边界使用它。

<p align="center">
  <img src="docs/assets/readme/hero.svg" alt="示意图：左边是信息收件箱的阅读页，右边是同属这个应用的应用区会话；AI 读完 Vite 7.0 发布说明，整理出两条升级待办，写入前在同一入口弹出确认" width="100%">
</p>

左边的人在页面里读，右边的 AI 在同一个应用里整理；页面的「转任务」和 AI 调用的是同一个公开操作，写入前统一向你确认。

一个应用可以小到一个查询工具，也可以有完整页面、后台任务和跨应用协作。框架提供运行、存储、页面外壳、权限、确认和调用历史，应用只写自己的领域能力。

> 非官方项目，当前处于试验阶段，接口和应用集合仍可能变化。欢迎试用、反馈和贡献。

## 应用具备什么能力

应用按需使用下面的能力；没有页面或没有持久数据的应用仍可以被调用和管理。

| 能力 | 应用得到什么 |
|---|---|
| 业务数据 | 按应用分区的统一存储；也可以自己管理文件或外部系统。 |
| 公开操作 | 声明输入输出、读写和开放策略；一条路径完成参数校验、授权或确认、调用历史。 |
| 页面（可选） | 共享外壳、导航、主题和设置位置；页面内容与交互由应用决定。 |
| 后台任务 | 进度、取消、中断和任务归属；业务幂等与并发由应用负责。 |
| 跨应用协作 | 明确目标的应用调用、事件通知和对象引用。 |
| 平台能力 | 模型、网络和进程；按应用身份声明和授权。 |
| 设置与生命周期 | 可选的应用设置、启用/停用、启动/停止和健康状态。 |

这些能力共用一套规则：声明什么才能用什么，按应用声明和用户策略检查，需要确认的操作在调用时确认；应用不能自己授权，也不能借页面或会话绕过业务校验。

## 会话与入口

入口不同，范围和确认也不同。

| 入口 | 能用哪些应用 | 页面上下文 | 写入确认 |
|---|---|---|---|
| 普通会话 | 本轮通过 `@` 选择的应用 | 无 | 会话审批 |
| 应用区会话 | 所有已接入应用 | 当前页面；草稿需显式共享 | 会话审批 |
| 开发会话 | 绑定的一个应用 + 源码根 | 页面可见时 | 写操作逐次确认 |
| 页面 | 当前应用 | 当前页 | 页面内确认 |
| 其他应用 | 目标应用的公开操作 | 无 | 策略或页面确认 |

页面上下文只说明当前看到什么，不等于授权；执行时仍按声明、策略和确认检查。

## 应用与 AI 是双向的

AI 可以调用应用；应用也可以主动使用模型，或把工作交给会话。

| 方向 | 走什么 | 边界 |
|---|---|---|
| AI → 应用 | 公开操作 | 普通会话本轮 `@`；应用区会话全量；仍按声明、策略和确认 |
| 应用 → 模型 | 统一模型接口 | 模型能力授权与限额；应用自己处理提示词和结果 |
| 应用 → 会话 | 会话委托 | 应用准备内容，用户确认发送；结果由应用读取，用户确认写回 |

直接模型调用不创建会话；委托必须由用户发送，不扩大目标会话的权限。

跨应用协作也走公开操作：例如信息收件箱把条目存为笔记或创建待办，目标应用仍按自己的声明、授权、确认和业务校验处理。

## 和普通插件有什么不同

<p align="center">
  <img src="docs/assets/readme/difference.svg" alt="示意图：左边是普通插件，只有工具、面板或流程，人和会话 AI 接入，其他应用通常不接入；右边是 Application Harness，人、会话 AI 和其他应用通过页面或公开操作共享同一个应用的数据、页面和后台任务，平台统一处理权限、确认和调用历史" width="100%">
</p>

普通插件状态跟随会话或页面；应用有自己的数据、页面、后台工作和生命周期。

调用路径只有一条：应用声明 → 参数校验 → 开放策略 → 授权或确认 → 调用历史 → 应用及其数据。页面、会话和其他应用都走这一条。

写一个应用，就可以按需得到页面入口、AI 工具、跨应用接口和统一治理。

## 权限与连接

<p align="center">
  <img src="docs/assets/readme/permissions.svg" alt="示意图：应用声明能力和开放操作，用户设置长期授权和操作策略，每次调用检查身份、声明和授权并需要时确认，结果写入调用历史；下方是平台能力和公开操作两条入口" width="100%">
</p>

权限不是一张开关表：应用先声明能力和开放操作，用户再给长期授权或策略；每次调用仍检查身份、声明和授权，需要时确认，最后写入基本调用历史。应用不能自己授权。

在应用管理的「权限与连接」里调整；规则见[权限与调用](docs/architecture/3-权限与调用.md)。

## 内置应用

内置应用共享同一个运行时、存储、权限和页面外壳，可以通过公开操作互相协作；它们不享有绕过规则的权限，声明、确认和历史与其他应用相同。

| 应用 | 用途 |
|---|---|
| 主页 | 查看各应用的当前状态与最近变化。 |
| 笔记 | 管理 Markdown、标签、搜索、附件和草稿，并支持 AI 总结。 |
| 待办 | 管理待办、截止日、优先级和今天视图。 |
| 信息收件箱 | 汇总 GitHub Releases、RSS/Atom 与手动链接，稍后读、收藏并转为待办或笔记。 |
| Git 浏览 | 只读查看仓库状态、历史与差异。 |

## 安装前需要知道

- 需要已安装 DSH `0.2.3-alpha.3`；本项目以 bundle 形式装入一个独立 profile。
- 面向本机、单用户、可信应用作者；应用按 DSH 插件边界运行，**不是安全沙箱**。
- 不提供多用户、应用市场、云端托管或任意第三方代码隔离。
- 目前只在 Linux 上验证，macOS 和 Windows 尚未验证。
- 应用数据在 `$DSH_HOME/application-harness/`；卸载插件不会删除数据，升级前建议备份。
- 模型和会话能力需要 DSH 已配置模型或凭据；不依赖模型的应用仍可使用。

## 安装

### 安装已发布版本

从 GitHub Releases 安装时，需要独立的 DSH_HOME、profile 和启动目录，避免影响日常开发环境。平台默认以启动目录作为会话工作目录；`DSH_WORKSPACE` 只被本仓的 `pnpm start` 读取，所以这里用 `cd` 切换。

```bash
export DSH_HOME="$HOME/.dsh-application-harness-release"
mkdir -p "$HOME/dsh-workspaces/application-harness-release"
cd "$HOME/dsh-workspaces/application-harness-release"

dsh --profile application-harness --from-default-profile web --dump-config

dsh plugin --profile application-harness add \
  https://github.com/matrix1001/dsh-application-harness/releases/download/v0.1.3/matrix1001-dsh-application-harness-0.1.3.tgz

dsh --profile application-harness
```

当前 Release `0.1.3` 与 `dev` 源码线都基于 DSH `0.2.3-alpha.3`（顶部 DSH badge 表示这条已发布的 Release 平台线，不是源码线）。校验和、升级、卸载与数据路径见[操作手册](docs/DEVELOPMENT.md#3-安装-release)。

### 从源码运行

从源码运行本仓需要 DSH `0.2.3-alpha.3`、Node.js `^24.22.3 || >=26.13.1` 和 pnpm。当前已在 Linux 上验证，macOS 和 Windows 尚未验证。

第一次运行和开发流程见[上手](docs/START.md)。

## 开发一个应用

从最小模板开始：

```bash
node scripts/new-app.mjs my-app
```

模板生成一个 `ping` 操作和可选页面；按[应用开发指南](docs/APPLICATION_DEVELOPMENT.md)补齐部署行、客户端注入、测试和构建引用后，再构建并验证：

```bash
pnpm run build:dev
pnpm run validate:app --app my-app
```

## 文档

- 开始使用：[上手](docs/START.md)　第一次运行、开发和验证
- 开发应用：[应用开发指南](docs/APPLICATION_DEVELOPMENT.md)、[架构总览](docs/ARCHITECTURE.md)
- 查契约：[参考](docs/REFERENCE.md)　符号、错误码、宿主状态文件
- 运维与发布：[开发、安装与发布操作](docs/DEVELOPMENT.md)
- 全部文档：[文档地图](docs/README.md)　唯一索引与事实归属

修改仓库或选择验证范围前，请先阅读[工程规则](AGENTS.md)。

## 许可证

本项目使用 [MIT](LICENSE) 许可证。其中的 DeepSeek Harness 源码快照与 Typert 构建壳的来源、版本和许可证见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
