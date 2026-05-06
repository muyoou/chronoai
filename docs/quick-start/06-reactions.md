# 第 6 章：命令系统

上一章介绍了自动派生——它是**纯计算**，根据时间轴的值自动推算出新值并写入。但有些事情不是纯计算：

- 调用外部 API
- 发送网络请求
- 写入文件
- 打印日志

这些**副作用**由**命令 (Command)** 处理。命令在状态完全收敛后才执行，保证它看到的是一致的最终状态。

## 命令三件套

命令系统由三个部分组成：

### 1. defineCommandKind：定义命令种类

**示例 6-1**
```ts
import { defineCommandKind } from 'chronoai';

// 约定大模型消息的类型
export type Message = { role: 'system' | 'user' | 'assistant'; content: string };

// 定义一个「大模型网络请求」命令种类，约定 payload 必须包含 messages 数组
const LlmCallAction = defineCommandKind<{ messages: Message[] }>('llm-call');
```

`defineCommandKind` 创建一个类型安全的命令种类标识。泛型参数定义了这个种类的命令需要携带什么数据（payload）。

### 2. agent.defineCommand()：声明命令规则

**示例 6-2**
```ts
agent.defineCommand({
  id: 'trigger-llm',
  runAt: 'after-settle',
  when({ read }) {                  // 触发条件（可选）
    // 有新的用户动作时触发大模型请求
    return read('user-action')?.value !== undefined;
  },
  plan({ read, collect }) {         // 规划函数：生成命令单
    // 收集历史记录并通过 map 转化为标准 Message 格式
    const history = collect<Message>({
      select: ['user-action', 'ai-response'],
      from: 'first',
      to: 'prev',
      map: {
        'user-action': (v) => ({ role: 'user', content: v }),
        'ai-response': (v) => ({ role: 'assistant', content: v }),
      },
    });
    
    // 当前帧的新消息
    const currentMsg: Message = { role: 'user', content: read('user-action')!.value };
    
    return LlmCallAction.plan({ messages: [...history, currentMsg] });
  },
});
```

| 参数 | 说明 |
| --- | --- |
| `when` | 守卫条件（可选）。状态收敛后引擎会评估每条命令的 `when`，返回 `true` 才会执行 `plan` |
| `plan` | 规划函数。读取当前状态，返回一个命令单（`CommandSheet`） |

### 3. agent.defineCommandExecutor()：注册执行器

**示例 6-3**
```ts
agent.defineCommandExecutor(LlmCallAction, async (command) => {
  // command.payload 的类型安全检查，直接推断为 { messages: Message[] }
  console.log(`[API 请求] 准备发送给大模型的历史+最新消息数：${command.payload.messages.length}`);
  // 这里可以执行实际的网络请求 fetch()
});
```

执行器负责**真正执行副作用**。它接收命令单，读取 payload，然后做具体的事情。

## 完整示例：结合时间轴提取历史记录并调用大模型

把前两章的概念串起来，构建一个带历史记录的对话场景：

**示例 6-4**
```ts
import { Agent, defineCommandKind, reactionFrame } from 'chronoai';

type Message = { role: 'system' | 'user' | 'assistant'; content: string };
const LlmCallAction = defineCommandKind<{ messages: Message[] }>('llm-call');

const agent = new Agent();

const worldState = agent.defineTimeline<string>({ name: 'world-state', fill: 'hold' });
const userAction = agent.defineTimeline<string>({ name: 'user-action' });
const aiResponse = agent.defineTimeline<string>({ name: 'ai-response' });

// 自动派生：根据世界状态生成 System Prompt
const systemPrompt = agent.defineTimeline<string>({
  name: 'system-prompt',
  fill: reactionFrame({
    triggers: { world: worldState },
    compute({ world }) {
      const w = world?.value ?? '世界很平静';
      return `你是一个文字向导。当前世界：${w}。根据玩家动作回复结果。`;
    },
  }),
});

// 命令：当有新的用户动作时，提取所有历史并规划大模型请求
agent.defineCommand({
  id: 'trigger-llm',
  runAt: 'after-settle',
  watch: [userAction],
  when({ read }) {
    // 只有当用户真的行动了，才触发大模型
    return read(userAction)?.value !== undefined;
  },
  plan({ read, collect }) {
    // 1. 系统提示词
    const sysMsg: Message = { role: 'system', content: read(systemPrompt)!.value };

    // 2. 收集之前的对话历史（截止到上一个时间点），并按时间顺序返回
    const history = collect<Message>({
      select: [userAction, aiResponse],
      from: 'first',
      to: 'prev',
      map: {
        [userAction.name]: (v) => ({ role: 'user', content: v }),
        [aiResponse.name]: (v) => ({ role: 'assistant', content: v }),
      },
    });

    // 3. 截取最新帧的用户动作
    const currentMsg: Message = { role: 'user', content: read(userAction)!.value };

    // 4. 返回拼接好的完整消息数组
    return LlmCallAction.plan({
      messages: [sysMsg, ...history, currentMsg],
    });
  },
});

// 执行器：收到命令单后发请求，并把结果写回时间轴
agent.defineCommandExecutor(LlmCallAction, async (command, { write }) => {
  console.log(`\n[发送 API 请求] 携带 ${command.payload.messages.length} 条消息：`);
  command.payload.messages.forEach(m => console.log(`  [${m.role}] ${m.content}`));
  
  // 模拟大模型异步响应，并写回 ai-response 时间轴
  const mockReply = '你打开了宝箱，金光闪瞎了你的眼！';
  await write(aiResponse.name, mockReply);
});

agent.initialize();

console.log('\\n--- 回合 1 ---');
// 回合 1：初始状态 + 用户动作
await agent.write('world-state', '森林深处，迷雾重重');
await agent.write('user-action', '我四处张望');
/*
[发送 API 请求] 携带 2 条消息：
  [system] 你是一个文字向导。当前世界：森林深处，迷雾重重。根据玩家动作回复结果。
  [user] 我四处张望
*/

// 时光推演，前进到下一帧
await agent.advance();

console.log('\\n--- 回合 2 ---');
// 回合 2：新的动作（由于 fill: 'hold'，世界状态自动继承）
await agent.write('user-action', '我走向前去打开前面的宝盖');
/*
[发送 API 请求] 携带 4 条消息：
  [system] 你是一个文字向导。当前世界：森林深处，迷雾重重。根据玩家动作回复结果。
  [user] 我四处张望
  [assistant] 你打开了宝箱，金光闪瞎了你的眼！
  [user] 我走向前去打开前面的宝盖
*/
```

> **提示**：以上示例是为了演示命令（Command）的定义、`plan`、`collect` 历史提取等核心机制。如果你的目标是搭建多轮对话应用，可以组合使用 `@chronoai/toolkit/llm` 中的 `LlmFeature` 与 `@chronoai/toolkit/history` 中的 `HistoryFeature`，它们共同提供了消息历史收集、流式 LLM 调用等能力，无需手动实现这些流程。

## 两阶段原则

ChronoAI 的 `write()` 内部自动执行两个阶段：

> **先状态收敛，再执行命令。**

- **阶段 1（纯计算）**：写入时间轴 → 所有反应帧按拓扑序依次计算，直到没有更多变化
- **阶段 2（副作用）**：状态收敛后自动评估并执行所有命令（默认行为 `autoExecute: true`）

**示例 6-5**
```
await agent.write('world-state', '森林深处，迷雾重重')
  → 阶段 1：状态收敛（systemPrompt 自动派生更新）
  → 阶段 2：评估命令（user-action 还没值，when 返回 false，跳过）

await agent.write('user-action', '我四处张望')
  → 阶段 1：状态收敛
  → 阶段 2：when 返回 true → plan 生成命令单 → 执行器触发 API 请求
```

这种分离带来的好处：
- 命令看到的永远是**一致的状态**（不会看到计算到一半的中间值）
- 避免了传统事件系统中的**重复触发**问题
- 命令的规划基于确定的最终状态，而非变化过程

> **手动模式**：如果你需要精确控制命令执行时机（例如测试或批写场景），
> 可以传入 `new Agent({ autoExecute: false })`，此时只有显式调用
> `.execute()` 才会执行命令。

## 小结

| API | 作用 |
| --- | --- |
| `defineCommandKind<T>(name)` | 定义命令种类 |
| `agent.defineCommand(config)` | 声明命令规则（when + plan） |
| `agent.defineCommandExecutor(kind, fn)` | 注册命令执行器 |
| `autoExecute` | Agent 配置项，默认 `true`，write 结束后自动执行命令 |

## 下一步

到目前为止，我们所有代码都写在一个文件里。当应用变复杂时——十几条时间轴、多个自动派生和命令——你需要一种方式来组织代码。[第 7 章：Feature 模块化](./07-features.md) 将介绍如何用 Feature 把逻辑拆分为独立、可复用的模块。
