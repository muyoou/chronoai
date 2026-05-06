# ChronoAI 教程

欢迎来到 ChronoAI 教程！ChronoAI 是一个以**模块化 Feature** 为核心扩展机制的 AI Agent 引擎——官方工具包（`@chronoai/toolkit`）提供开箱即用的 AI 场景 Feature，一行 `agent.use()` 即可组合多轮对话、LLM 调用、历史消息构建等能力；需要自定义时，用 `defineFeature` 创建自己的模块与官方 Feature 自由搭配。本教程将带你从零开始掌握它的全部能力。

## 快速入门

从这里开始，了解核心概念并写出你的第一个 Agent。

| 章节 | 主题 | 你将学到 |
| --- | --- | --- |
| [第 1 章](./quick-start/01-introduction.md) | 什么是 ChronoAI | 核心理念与三个关键概念 |
| [第 2 章](./quick-start/02-first-agent.md) | 安装与第一个 Agent | 创建 Agent、写入和读取数据 |
| [第 3 章](./quick-start/03-timeline-basics.md) | 时间轴基础 | 寻址指针、补间策略与时间轴生命周期 |
| [第 4 章](./quick-start/04-auto-derive.md) | 自动派生 | reactionFrame计算、自动链接与容量上限 (maxFrames) |
| [第 5 章](./quick-start/05-lazy-frame.md) | 惰性帧与高级填充策略 | lazyFrame、intervalFill 与 customFill：读取时按需插值计算，不参与 DAG |
| [第 6 章](./quick-start/06-reactions.md) | 命令系统 | 声明命令、两阶段机制、副作用处理 |
| [第 7 章](./quick-start/07-features.md) | Feature 模块化 | 用 Feature 组织代码、多次包命名空间隔离 |
| [第 8 章](./quick-start/08-prompt-system.md) | 提示词系统 | .prompt 文件、模板语法、片段聚合 |
| [第 9 章](./quick-start/09-realtime-rendering.md) | 实时渲染 | 使用 toolkit/dom 将时间轴内容挂载到 DOM |
| [第 10 章](./quick-start/10-streaming.md) | 流式写入 | status: 'streaming' 机制、feed 与 commit 的区别 |
| [第 11 章](./quick-start/11-roleplay-status-bar.md) | 实战：角色扮演与状态面板 | 综合运用 6 个 Toolkit 构建带实时状态栏的 RPG 对话应用 |

## 高级指南

深入引擎内部机制，掌握高级功能。

| 章节 | 主题 | 你将学到 |
| --- | --- | --- |
| [第 12 章](./advanced/05-building-chatbot.md) | 实战：AI 聊天机器人 | 从零构建完整的多轮对话应用 |

## 适合谁

- 想要构建 AI Agent 应用的 TypeScript 开发者
- 希望用声明式方式管理复杂 AI 状态流的工程师
- 对时间轴数据模型感兴趣的技术爱好者

## 前置要求

- 基本的 TypeScript 知识
- Node.js 18+ 环境
- 包管理器（npm / pnpm / yarn）
