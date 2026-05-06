# 第 1 章：什么是 ChronoAI

## 一句话介绍

ChronoAI 是一个用于构建 AI Agent 应用的 TypeScript 引擎。官方工具包（`@chronoai/toolkit`）提供丰富的开箱即用 Feature，`agent.use()` 一行即可组合出多轮对话、LLM 调用、历史消息构建等完整能力；需要自定义时，用 `defineFeature` 创建自己的 Feature 与官方模块自由搭配。底层统一把所有运行时数据建模为**「时间轴上的帧」**，引擎自动处理依赖传播和副作用调度。

## 它解决什么问题？

当你构建一个 AI 应用（比如聊天机器人）时，你需要管理很多状态：

- 用户的输入
- 组装好的提示词
- LLM 的响应
- 对话历史
- 请求状态（进行中？完成了？出错了？）
- **实时更新的界面 DOM（数据流向前端）**

这些状态之间还有复杂的依赖关系——用户输入变了，提示词要重新组装，提示词变了，LLM 要重新调用……

传统做法是用各种变量、回调、事件拼凑在一起。ChronoAI 提供了一种更优雅的方式：**把所有这些数据统一建模为「时间轴上的帧」**，然后让引擎自动处理依赖传播和副作用调度。

## 核心理念：一切皆时间轴

想象你在使用一个多轨录音机：

**示例 1-1**

![时间轴示例](/diagrams/timeline-1-1.png)


- **时间轴**就是一条「音轨」——每条轨道记录一类信息
- **帧**就是音轨上某个时间点的值——一个具体的数据快照
- **时间点**就是一个逻辑时刻——在 AI 对话场景中，通常对应一轮对话

这就是 ChronoAI 的统一数据模型：无论是用户输入、AI 响应、请求状态还是调试信息，全部以「某条时间轴上的某一帧」存在。

## 三个核心概念

### 1. 时间轴 (Timeline)

时间轴是一个**命名的存储通道**。你声明一条时间轴，就像在录音机上添加一条新音轨。

**示例 1-2**

![时间轴示例 1-2](/diagrams/timeline-1-2.png)

时间轴上的每个值叫做一个**帧 (Frame)**。显式写入的帧叫**关键帧**，引擎自动推算出的帧叫**补间帧**或**反应帧**。

### 2. Feature（特性模块）

Feature 是 ChronoAI 的**核心扩展机制**。每个 Feature 封装一组时间轴和行为，`agent.use(SomeFeature, config)` 一行即可将其能力合并到 Agent 中，多个 Feature 可以自由组合。

官方工具包 [`@chronoai/toolkit`](../../toolkit/README.md) 提供了开箱即用的 AI 场景 Feature：

| Feature | 导入路径 | 功能 |
|---|---|---|
| `LlmFeature` | `@chronoai/toolkit/llm` | OpenAI 兼容的流式 LLM 调用 |
| `HistoryFeature` | `@chronoai/toolkit/history` | 从多条时间轴收集历史帧，组装消息数组 |
| `PromptLoaderFeature` | `@chronoai/toolkit/prompt` | 加载并注册 `.prompt` 动态提示词文件 || `OutputParserFeature` | `@chronoai/toolkit/output-parser` | 解析和提取大模型输出的结构化数据，拆分到不同时间轴 |
| `DomMountFeature` | `@chronoai/toolkit/dom-mount` | 实时监听时间轴数据并增量更新/挂载到界面的 DOM 元素 |
| … | [查看全部官方模块 →](../advanced/03-prompt-system.md) | |
将 `LlmFeature` 与 `HistoryFeature` 组合，只需几行代码即可搭出一个完整的多轮对话 Agent：

**示例 1-3**

![特性模块示例 1-3](/diagrams/timeline-1-3.png)

```ts
import { Agent } from 'chronoai';
import { LlmFeature } from '@chronoai/toolkit/llm';
import { HistoryFeature } from '@chronoai/toolkit/history';

const agent = new Agent();
agent.use(LlmFeature, { apiKey: 'sk-xxx' });
agent.use(HistoryFeature, {
  sources: [
    { timeline: 'user-input', role: 'user' },
    { timeline: 'ai-response', role: 'assistant' },
  ],
});
agent.initialize();
```

你也可以用 `defineFeature` 创建完全自定义的 Feature，与官方 Feature 自由组合。Feature 内部通过**声明式钩子**注册时间轴、自动派生规则和反应，每个模块只关心自己的职责，互不干扰。

### 3. 命令 (Command)

反应是引擎的**副作用机制**。当所有状态计算完毕、达到稳定后，引擎才会执行命令。

典型的反应包括：
- 调用 LLM API
- 发送 HTTP 响应
- 写入日志

这里有一个关键设计原则：**先状态收敛，再执行命令**。引擎保证在触发任何副作用之前，所有依赖链上的自动计算都已完成。这避免了传统事件系统中常见的竞态和重复触发问题。

## 引擎的工作节奏

一个典型的 ChronoAI 工作循环是这样的：

**示例 1-4**

![引擎循环示例 1-4](/diagrams/timeline-1-4.png)

你只需要写步骤 1 和 2 的代码，步骤 3-4 由引擎自动完成。

## 小结

| 概念 | 一句话解释 |
| --- | --- |
| 时间轴 (Timeline) | 命名的存储通道，记录某类数据随时间的变化 |
| 帧 (Frame) | 时间轴上某个时间点的值 |
| Feature | 可插拔的功能模块；官方工具包提供开箱即用的 AI Feature，也支持完全自定义 |
| 命令 (Command) | 状态稳定后执行的副作用 |
| Agent | 引擎主实例，管理所有时间轴和 Feature |

## 下一步

准备好动手了吗？[第 2 章](./02-first-agent.md) 将带你安装 ChronoAI 并写出第一个可运行的例子。
