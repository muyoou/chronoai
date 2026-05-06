# 第 2 章：安装与第一个 Agent

## 安装

**示例 2-1**
```bash
npm install chronoai
```

ChronoAI 是一个纯 TypeScript 库，无需任何原生依赖。

## 最小示例：5 行代码

先来看最简单的用法——创建一个 Agent，写入一条数据，再读出来：

**示例 2-2**
```ts
import { Agent } from 'chronoai';

// 1. 创建引擎实例
const agent = new Agent();

// 2. 声明一条时间轴
const greeting = agent.defineTimeline<string>({ name: 'greeting' });

// 3. 初始化（构建内部依赖图）
agent.initialize();

// 4. 写入一帧数据
agent.write(greeting, 'Hello ChronoAI!');

// 5. 读取
console.log(agent.read(greeting)?.value);
// → "Hello ChronoAI!"
```

![示例 2-2：基础时间轴操作](/diagrams/timeline-2-2.png)

就这么简单。让我们逐行理解。

## 逐行解析

### Agent：引擎主实例

**示例 2-3**
```ts
const agent = new Agent();
```

`Agent` 是 ChronoAI 的核心类。它扮演两个角色：

- **容器**：管理所有时间轴的数据存储
- **调度器**：负责依赖传播和命令执行

一个 `Agent` 实例就是一个完整的运行时环境。

### defineTimeline：声明时间轴

**示例 2-4**
```ts
const greeting = agent.defineTimeline<string>({ name: 'greeting' });
```

`defineTimeline` 在 Agent 上声明一条新的时间轴。你需要提供：

- `name`：时间轴的唯一名称
- 泛型参数 `<string>`：这条时间轴上存储的数据类型

返回值 `greeting` 是一个 `TimelineRef<string>`——一个类型安全的句柄。后续所有对这条时间轴的操作都通过它来进行。

### initialize：初始化

**示例 2-5**
```ts
agent.initialize();
```

在所有时间轴和 Feature 注册完成后，调用 `initialize()` 让引擎构建内部的依赖关系图（DAG）。这一步会做环检测和拓扑排序。

> 💡 如果你忘记调用 `initialize()`，首次 `write()` 时引擎会自动触发。但显式调用是个好习惯。

### write：写入帧

**示例 2-6**
```ts
agent.write(greeting, 'Hello ChronoAI!');
```

`write()` 向时间轴写入一个关键帧。第一个参数可以是 `TimelineRef` 或时间轴名称字符串，第二个参数是要写入的值。

### read：读取帧

**示例 2-7**
```ts
agent.read(greeting)?.value;
```

`read()` 从时间轴读取当前时间点的帧。返回一个 `TimelineFrame` 对象（或 `null`），通过 `.value` 获取实际值。

## 用字符串名称操作

除了用 `TimelineRef` 句柄，你也可以直接用字符串名称：

**示例 2-8**
```ts
agent.write('greeting', 'Hello!');
console.log(agent.read('greeting')?.value);
// → "Hello!"
```

两种方式功能相同。`TimelineRef` 的好处是类型安全——TypeScript 会自动推断值的类型。

## 多条时间轴

一个 Agent 可以管理任意数量的时间轴：

**示例 2-9**
```ts
import { Agent } from 'chronoai';

const agent = new Agent();

const name = agent.defineTimeline<string>({ name: 'user-name' });
const age = agent.defineTimeline<number>({ name: 'user-age' });
const active = agent.defineTimeline<boolean>({ name: 'is-active' });

agent.initialize();

agent.write(name, 'Alice');
agent.write(age, 30);
agent.write(active, true);

console.log(agent.read(name)?.value);    // → "Alice"
console.log(agent.read(age)?.value);     // → 30
console.log(agent.read(active)?.value);  // → true
```

![示例 2-9：多条独立的时间轴](/diagrams/timeline-2-9.png)

每条时间轴是独立的存储通道，互不干扰。

## TimelineFrame 对象

`read()` 返回的不是原始值，而是一个 `TimelineFrame` 对象，包含更多元信息：

**示例 2-10**
```ts
const frame = agent.read(name);

if (frame) {
  frame.value;         // "Alice" — 实际值
  frame.requestIndex;  // 1       — 所在时间点序号（第几次 advance）
}
```

当时间轴上没有值时，`read()` 返回 `null`。所以推荐使用可选链 `?.` 来安全访问。

## 小结

本章你学到了：

| API | 作用 |
| --- | --- |
| `new Agent()` | 创建引擎实例 |
| `agent.defineTimeline({ name })` | 声明一条时间轴，返回类型安全句柄 |
| `agent.initialize()` | 初始化依赖图 |
| `agent.write(ref, value)` | 写入一帧关键帧 |
| `agent.read(ref)` | 读取当前时间点的帧 |

目前我们只操作了单个时间点。下一章将介绍如何用 `advance()` 推进时间，管理多个时间点的数据。

## 下一步

[第 3 章：时间轴基础](./03-timeline-basics.md) — 学习多时间点、补间策略和历史数据收集。
