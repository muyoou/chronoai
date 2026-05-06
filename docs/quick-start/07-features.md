# 第 6 章：Feature 模块化

前面的章节里，我们直接在 Agent 上操作：`agent.defineTimeline()`、`agent.defineCommand()`、`agent.write()`……当应用只有几条时间轴时这没问题。但当你构建一个真实的 AI 应用时，可能有十几条时间轴、多种 AutoLink 规则和命令——全写在一起会很快变得难以维护。

**Feature** 是 ChronoAI 的核心扩展机制。官方工具包 `@chronoai/toolkit` 提供了一批开箱即用的 AI 场景 Feature，`agent.use()` 一行即可引入完整能力；你也可以用 `defineFeature` 创建自己的 Feature，与官方模块自由组合。

## 什么是 Feature

Feature 是一个**独立的功能单元**，封装了一组时间轴和行为。`agent.use(SomeFeature, config)` 一行即可将其能力注入到 Agent 中，多个 Feature 之间可以自由组合。

## 使用官方 Feature

官方工具包 [`@chronoai/toolkit`](../../toolkit/README.md) 提供了以下开箱即用的 AI 场景 Feature：

| Feature | 导入路径 | 功能 |
|---|---|---|
| `LlmFeature` | `@chronoai/toolkit/llm` | OpenAI 兼容的流式 LLM 调用 |
| `HistoryFeature` | `@chronoai/toolkit/history` | 从多条时间轴收集历史帧，组装消息数组 |
| `PromptLoaderFeature` | `@chronoai/toolkit/prompt` | 加载并注册 `.prompt` 动态提示词文件 || `OutputParserFeature` | `@chronoai/toolkit/output-parser` | 解析和提取大模型输出的结构化数据，拆分到不同时间轴 |
| `DomMountFeature` | `@chronoai/toolkit/dom-mount` | 实时监听时间轴数据并增量更新/挂载到界面的 DOM 元素 |
组合 `LlmFeature` 与 `HistoryFeature`，就能搭出一个完整的多轮对话 Agent：

**示例 7-1**
```ts
import { Agent } from 'chronoai';
import { LlmFeature } from '@chronoai/toolkit/llm';
import { HistoryFeature } from '@chronoai/toolkit/history';

const agent = new Agent();
agent.use(LlmFeature, { apiKey: 'sk-xxx', model: 'gpt-4o' });
agent.use(HistoryFeature, {
  sources: [
    { timeline: 'user-input', role: 'user' },
    { timeline: 'ai-response', role: 'assistant' },
  ],
});
agent.initialize();
```

### 传入 Feature 配置

许多官方 Feature 需要在使用时传入参数（如数据源、API Key 等）。在 `agent.use()` 的第二个参数中传入即可，TypeScript 会提供完整的类型提示：

**示例 7-2**
```ts
import { HistoryFeature } from '@chronoai/toolkit/history';

agent.use(HistoryFeature, {
  // 告诉 HistoryFeature 从哪里收集历史消息
  sources: [
    { timeline: 'qa::question', role: 'user' },
    { timeline: 'qa::answer', role: 'assistant' }
  ]
});
```

### 访问或引用外部时间轴

官方 Feature 会在内部自动声明并暴露它专属的时间轴（如 `LlmFeature` 暴露 `llm::result`）。你不需要额外去 `defineTimeline`，直接通过名称即可读写或引用：

**直接读写：**
**示例 7-3**
```ts
// 直接向官方 Feature 暴露的时间轴写入数据以触发流程
await agent.write('llm::user-input', 'Hello');
```

**在配置中引用：**
**示例 7-4**
```ts
agent.use(HistoryFeature, {
  sources: [
    // 引用 LlmFeature 声明的时间轴
    { timeline: 'llm::user-input', role: 'user' },
    { timeline: 'llm::result', role: 'assistant' }
  ]
});
```

### 链式与批量注册

`agent.use()` 返回 `agent` 本身，支持链式调用：

**示例 7-5**
```ts
agent
  .use(LlmFeature, { apiKey: 'sk-xxx' })
  .use(HistoryFeature, { /* config */ })
  .use(MyQAFeature);
```

也可以用 `useAll` 批量注册：

**示例 7-6**
```ts
agent.useAll([
  [LlmFeature, { apiKey: 'sk-xxx' }],
  [HistoryFeature, { /* config */ }]
]);
```

### 同一 Feature 多次注册（包命名空间）

有时你需要在一个 Agent 中多次使用同一个 Feature。比如用两个 `PromptLoaderFeature` 分别加载不同目录的提示词文件。

如果直接 `use()` 两次，第二次会覆盖第一次（因为内部注册的 Feature 名称相同）。此时你可以使用 `withPackage` 工具，为每一次注册分配不同的**包命名空间**：

**示例 7-7**
```ts
import { withPackage } from 'chronoai';
import { PromptLoaderFeature } from '@chronoai/toolkit/prompt';

agent
  // 注册为 identity 命名空间
  .use(withPackage(PromptLoaderFeature, 'identity'), { files: ['identity.prompt'] })
  // 注册为 rules 命名空间
  .use(withPackage(PromptLoaderFeature, 'rules'),    { files: ['rules.prompt'] });
```

两次注册不会冲突。同时，它们在内部产生的时间轴或片段也会自动带上包前缀（如 `identity/system-prompt` 和 `rules/system-prompt`），引擎会自动将它们严格隔离。


## 创建自定义 Feature

当官方 Feature 不满足需求时，你可以用 `defineFeature` 封装自己的能力模块。比如将一个 AI 助手按职责拆分：

**示例 7-8**
```
SystemPromptFeature   → 管理系统提示词
MessageBuilderFeature → 组装聊天消息
LLMCallFeature        → 调用大语言模型
ResponseFeature       → 处理 AI 响应
```

每个 Feature 只关心自己的职责，与官方 Feature 互不干扰、自由搭配。

### defineFeature 与 useTimeline

创建 Feature 并在工厂函数内部用 `useTimeline` 声明它专属的时间轴：

**示例 7-9**
```ts
import { Agent, defineFeature, useTimeline } from 'chronoai';

// 定义一个 Feature
const GreetingFeature = defineFeature('greeting', () => {
  // 在 Feature 内部声明时间轴
  const name = useTimeline<string>({ name: 'user-name' });
  const greeting = useTimeline<string>({ name: 'greeting-text', fill: 'hold' });
});

// 创建 Agent 并注册 Feature
const agent = new Agent();
agent.use(GreetingFeature);
agent.initialize();

// 操作时间轴（和之前一样）
agent.write('user-name', 'Alice');
agent.write('greeting-text', '你好 Alice！');

console.log(agent.read('greeting-text')?.value);
// → "你好 Alice！"
```

> **提示**：如果是带有配置的 Feature，可以通过泛型声明：`defineFeature<GreeterConfig>('greeter', (config) => { ... })`。TypeScript 会确保在 `agent.use` 时必须传入正确类型的配置。

### Feature 内的 useTimeline 与 Agent 上的 defineTimeline

这二者作用一样，区别在于**代码是否被模块化封装**：

**示例 7-10**
```ts
// 方式 A：直接在 Agent 上定义（适合简单场景）
const name = agent.defineTimeline<string>({ name: 'user-name' });

// 方式 B：在 Feature 内定义（适合复杂场景）
const MyFeature = defineFeature('my-feature', () => {
  const name = useTimeline<string>({ name: 'user-name' });
});
```

当应用超过 3-4 条时间轴时，强烈推使用 Feature 方式。

### 引用其他 Feature 的时间轴

如果你的 Feature 需要引用别的模块产生的时间轴，可以通过传入名称在内部建立引用：

**示例 7-11**
```ts
const ConsumerFeature = defineFeature('consumer', () => {
  // 不创建新时间轴，而是以字符串名称引用已存在时间轴
  const data = useTimeline<string>('llm/result');
  // 获得的 TimelineRef<string> 可用于内部计算 (如 AutoLink) 或读写
});
```

### dependsOn：声明模块依赖

当你的功能引用了别的时间轴，你应该通过 `dependsOn` **显式声明依赖关系**：

**示例 7-12**
```ts
const InputFeature = defineFeature('input', () => {
  useTimeline<string>({ name: 'user-input' });
});

const ProcessFeature = defineFeature(
  'process',
  () => {
    // 引用 InputFeature 声明的时间轴
    const input = useTimeline<string>('user-input');
    useTimeline<string>({ name: 'processed' });
  },
  { dependsOn: ['input'] }  // ← 声明依赖
);
```

`dependsOn` 的作用：
1. **文档化**：明确表达 Feature 之间的关系
2. **排序保证**：确保依赖的 Feature 先被初始化
引擎会依此确保初始化排序正确。如果有循环依赖会在启动时抛出报错，便于调试。

### 完整示例：模块化的提示词组装器

下面把之前的代码抽离为两个互不干涉的 Feature 模块：

**示例 7-13**
```ts
import { Agent, defineFeature, useTimeline, reactionFrame } from 'chronoai';

// Feature 1：负责收集用户动作与世界状态
const InputFeature = defineFeature('input', () => {
  useTimeline<string>({ name: 'user-action' });
  useTimeline<string>({ name: 'world-state', fill: 'hold' });
});

// Feature 2：负责生成给大模型的提示词（依赖 input 的时间轴）
const PromptFeature = defineFeature(
  'prompt',
  () => {
    // 获取由 InputFeature 创建的时间轴引用
    const action = useTimeline<string>('user-action');
    const world = useTimeline<string>('world-state');
    
    // 派生最终结果
    useTimeline<string>({
      name: 'final-prompt',
      fill: reactionFrame({
        triggers: { action, world },
        compute({ action, world }) {
          if (!action?.value) return undefined;
          return `当前世界：${world?.value ?? '平静'}。玩家行动：${action.value}`;
        },
      }),
    });
  },
  { dependsOn: ['input'] } // 声明对 input 模块的依赖
);

// 组装并运行
const agent = new Agent();
agent.use(InputFeature);
agent.use(PromptFeature);
agent.initialize();

await agent.write('world-state', '森林深处，迷雾重重');
await agent.write('user-action', '我四处张望');

console.log(agent.read('final-prompt')?.value);
// → "当前世界：森林深处，迷雾重重。玩家行动：我四处张望"
```

这能保证 `InputFeature` 专注管理用户数据，而 `PromptFeature` 完全只管数据派生。

### 包命名空间规范

如果你的 Agent 需要集成几十个 Feature 或者不同团队维护的功能，“重名”就成了问题：如果你们都用了 `data` 或 `result` 会互相覆盖。

**包别名规范**能将其避免：

**示例 7-14**
```ts
// 推荐写法：名称自带包前缀
const MyFeature = defineFeature('llm/message-builder', () => {
  // 你写的名称，引擎会透明地将其注册为全称：'llm/final-prompt'
  const prompt = useTimeline<string>({ name: 'final-prompt' });
});

// 另外一种：通过显式选项配置
const OtherFeature = defineFeature('message-builder', () => {
  const prompt = useTimeline<string>({ name: 'final-prompt' });
}, { package: 'llm' });
```

在这个 Feature 内部通过 `useTimeline`、`useAutoLink` 等声明的所有实体，**统统都会被自动打上 `llm/` 前缀。** 引擎在执行这些钩子时会自动进行名称重写。

当跨包互相引用时，请注意写完整名称。但在 Agent 顶层操作他们时，请务必带有该包名进行交互：

**示例 7-15**
```ts
agent.write('llm/final-prompt', value);
agent.read('chat/user-input');

// 旧代码无包名限定仍按原逻辑工作
agent.write('player-state', value);
```

## 小结

| API / 概念 | 作用 |
| --- | --- |
| `defineFeature(name, factory)` | 定义一个 Feature 模块 |
| `useTimeline(definition)` | 在 Feature 内声明时间轴 |
| `useTimeline('name')` | 引用已有的时间轴 |
| `defineFeature<Config>` | 声明 Feature 支持的配置类型 |
| `{ dependsOn: [...] }` | 声明 Feature 间的依赖 |
| `{ package: 'pkg' }` | 声明包命名空间，内部实体自动加前缀 |
| `withPackage(feature, pkg)` | 为 Feature 分配包命名空间，允许同一 Feature 多次注册 |
| `agent.use(feature, config?)` | 注册 Feature（附带配置） |

## 下一步

快速入门还有最后一章。[第 8 章：提示词系统](./08-prompt-system.md) 将介绍如何用 `.prompt` 文件管理 AI 提示词，实现灵活的片段聚合。
