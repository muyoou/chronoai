# 第 12 章：快照与持久化

AI 对话应用有一个绕不开的需求：**刷新页面后恢复上下文**，或**跨进程保存会话**。ChronoAI 的 Timeline 本质上是时序数据库，它天然支持序列化——你只需调用 `agent.snapshot()` 和 `agent.restore()`。

本章介绍：

1. 快照机制的核心概念
2. `snapshot()` / `restore()` API 详解
3. 控制哪些时间轴被序列化
4. 实战：为第 11 章的角色扮演应用添加会话存档

---

## 12.1 两行代码完成存档与读档

**示例 12-1**
```ts
import { Agent, AgentSnapshot } from 'chronoai';

const agent = new Agent();
// ... 声明时间轴、注册 Feature、initialize() ...

// ── 存档 ─────────────────────────────────────────────────────────────────────

const snapshot: AgentSnapshot = agent.snapshot();
const json = JSON.stringify(snapshot);   // 可直接写入 localStorage / 文件 / 数据库

// ── 读档 ─────────────────────────────────────────────────────────────────────

const loaded: AgentSnapshot = JSON.parse(json);
agent.restore(loaded);                   // 恢复所有帧数据和时间点指针
```

`snapshot()` 返回一个**纯 JSON 可序列化对象**，不含任何函数或循环引用。`restore()` 接受同样的对象，将帧写回引擎并还原当前时间点。

> **建议时机**：在 `agent.initialize()` 之后、首次 `agent.write()` 之前调用 `restore()`，确保 DAG 已就绪。

---

## 12.2 快照对象结构

`AgentSnapshot` 是一个扁平的 JSON 对象，格式稳定、可版本化：

**示例 12-2**
```ts
// AgentSnapshot 类型定义（简化展示）
interface AgentSnapshot {
  version:          1;                              // 格式版本
  savedAt:          number;                         // 序列化时间戳（ms）
  currentTimepoint: number;                         // 存档时的当前时间点
  firstTimepoint:   number;                         // 存档时的起始时间点
  timelines: {
    [timelineName: string]: {
      frames: Array<{
        requestIndex: number;
        value:        unknown;                       // 原始帧值
        frameType:    'key' | 'auto' | 'tween';
        sourceType:   string;
        status:       'settled' | 'streaming' | 'error';
        createdAt:    number;
        updatedAt:    number;
        metadata?:    Record<string, unknown>;
      }>;
    };
  };
}
```

实际序列化结果示例：

**示例 12-3**
```json
{
  "version": 1,
  "savedAt": 1745000000000,
  "currentTimepoint": 4,
  "firstTimepoint": 0,
  "timelines": {
    "user-input": {
      "frames": [
        { "requestIndex": 1, "value": "你好，艾拉", "frameType": "key", ... },
        { "requestIndex": 2, "value": "给我讲个魔法故事", "frameType": "key", ... }
      ]
    },
    "output-parser/dialogue": {
      "frames": [
        { "requestIndex": 1, "value": "旅行者，欢迎来到魔法塔……", "frameType": "key", ... },
        { "requestIndex": 2, "value": "很久以前，有一颗陨落的星……", "frameType": "key", ... }
      ]
    }
  }
}
```

---

## 12.3 自动排除规则

不是每条时间轴都应该被序列化。ChronoAI 引擎按以下顺序决定一条时间轴是否进入快照：

| 条件 | 默认行为 | `persist: true` 覆盖 |
| --- | --- | --- |
| `persist: false` | 永不序列化 | 不可覆盖（`false` 优先） |
| `retain === 0`（ephemeral） | 跳过 | ✅ 强制序列化 |
| 动态提示词时间轴（`prompt` 字段非空） | 跳过 | ✅ 强制序列化 |
| 其余时间轴 | ✅ 序列化 | — |

典型的**应该跳过**的时间轴：

- `retain: 0` 的临时运行时状态（如流式中间输出）
- `prompt` 时间轴（它们是模板，还原后会惰性重新求值）
- 含敏感数据的时间轴（API Key、用户令牌）

**示例 12-4**：在声明时指定 `persist`
```ts
agent.defineTimeline({
  name:    'api-key',
  retain:  'all',
  persist: false,          // ← 绝不序列化，即使显式白名单也跳过
});

agent.defineTimeline({
  name:    'session-flags',
  retain:  0,              // 默认 ephemeral 会跳过
  persist: true,           // ← 强制序列化
});
```

---

## 12.4 SnapshotOptions：精细控制快照范围

`snapshot()` 接受可选参数，让你在调用时动态调整序列化范围：

**示例 12-5**
```ts
// 只序列化指定时间轴（白名单）
const snap1 = agent.snapshot({
  timelines: ['user-input', 'output-parser/dialogue', 'output-parser/status'],
});

// 排除特定时间轴（黑名单）
const snap2 = agent.snapshot({
  timelines: { exclude: ['request-diagnostics', 'llm/raw-stream'] },
});

// 同时序列化派生帧（默认只含 'key'，这样还原后跳过 DAG 重算）
const snap3 = agent.snapshot({
  frameTypes: ['key', 'auto'],
});

// 每条时间轴最多保留最新 10 帧（适合长对话截断）
const snap4 = agent.snapshot({
  maxFrames: 10,
});

// 组合使用
const snap5 = agent.snapshot({
  timelines: { exclude: ['request-diagnostics'] },
  maxFrames: 20,
  skipStreaming: true,     // 默认 true：跳过未完成的 streaming 帧
});
```

### SnapshotOptions 完整参数

| 参数 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `timelines` | `'*' \| string[] \| { exclude: string[] }` | `'*'` | 时间轴过滤器 |
| `frameTypes` | `Array<'key' \| 'auto' \| 'tween'>` | `['key']` | 要包含的帧类型 |
| `maxFrames` | `number` | — | 每条时间轴最多保留最新 N 帧 |
| `skipStreaming` | `boolean` | `true` | 是否跳过 `status: 'streaming'` 的未完成帧 |

---

## 12.5 RestoreOptions：控制还原行为

`restore()` 同样支持选项：

**示例 12-6**
```ts
// 只还原帧数据，不还原时间点指针（保持当前对话轮次）
agent.restore(snapshot, { restorePointer: false });

// 合并模式：只写入快照中有数据的帧，不清除现有数据
// 适合"增量同步"场景
agent.restore(snapshot, { merge: true });
```

### RestoreOptions 完整参数

| 参数 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `restorePointer` | `boolean` | `true` | 是否还原 `currentTimepoint` / `firstTimepoint` |
| `merge` | `boolean` | `false` | 合并模式（`true`）或全量覆盖（`false`） |

> **全量模式 vs 合并模式**
>
> - **全量**（`merge: false`）：先清空目标时间轴的所有帧，再写入快照数据。适合"加载存档"场景。
> - **合并**（`merge: true`）：只补写快照中有数据的帧，不清除现有数据，已有帧不被覆盖。适合多端同步、增量补丁场景。

---

## 12.6 实战：为角色扮演应用添加存档

沿用第 11 章的角色扮演应用，添加以下能力：

- 对话结束后自动写入 `localStorage`
- 页面加载时自动读档恢复上下文

### 目录结构（新增文件用 `+` 标注）

```
src/
  features/
    ...（第 11 章已有）
  setup.ts
  main.ts
+ persist.ts       ← 存档/读档工具函数
```

### 第一步：创建 persist.ts

**示例 12-7**
```ts
// src/persist.ts
import type { AgentSnapshot } from 'chronoai';

const STORAGE_KEY = 'roleplay-snapshot-v1';

/** 将快照写入 localStorage */
export function saveSnapshot(snapshot: AgentSnapshot): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(snapshot));
  } catch (e) {
    // localStorage 满了或被禁用时静默失败
    console.warn('[persist] 存档失败', e);
  }
}

/** 从 localStorage 读取快照，不存在则返回 null */
export function loadSnapshot(): AgentSnapshot | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    return JSON.parse(raw) as AgentSnapshot;
  } catch (e) {
    console.warn('[persist] 读档失败', e);
    return null;
  }
}

/** 清除存档 */
export function clearSnapshot(): void {
  localStorage.removeItem(STORAGE_KEY);
}
```

### 第二步：在 main.ts 接入

**示例 12-8**
```ts
// src/main.ts（片段，基于第 11 章）
import { saveSnapshot, loadSnapshot } from './persist.js';

// ── 初始化 ────────────────────────────────────────────────────────────────────
agent.initialize();

// ── 读档：在 initialize() 后、首次 write() 前还原 ───────────────────────────────
const savedSnapshot = loadSnapshot();
if (savedSnapshot) {
  agent.restore(savedSnapshot, {
    // 只还原帧数据，不还原时间点（让 agent 从最新位置继续）
    // 此处也可以 restorePointer: true 完全还原，根据需求选择
    restorePointer: true,
  });
  console.log(`[persist] 已恢复存档，当前时间点：${savedSnapshot.currentTimepoint}`);
}

// ── 发送消息 ───────────────────────────────────────────────────────────────────
async function sendMessage(userInput: string) {
  agent.advance();
  agent.write('user-input', userInput);
  await agent.run('llm-call');

  // 每轮对话结束后自动存档
  const snap = agent.snapshot({
    // 只保留对话和状态相关的时间轴，排除运行时诊断数据
    timelines: { exclude: ['request-diagnostics', 'llm/raw-stream'] },
    maxFrames: 50,   // 最多保留 50 轮历史，防止 localStorage 溢出
  });
  saveSnapshot(snap);
}

// ── 清除存档按钮 ──────────────────────────────────────────────────────────────
document.getElementById('clear-session')?.addEventListener('click', () => {
  clearSnapshot();
  location.reload();
});
```

### 效果

- 用户刷新页面后，对话历史和角色状态完整恢复
- 第 10 轮对话的 AI 回复、HP 数值、情绪标签一个不少
- 换一台设备时，可将 JSON 字符串通过云端同步恢复

---

## 12.7 进阶：服务端存档（Node.js）

在 Node.js 场景下，可将快照写入文件或数据库：

**示例 12-9**
```ts
// server-side: 写入文件
import { writeFileSync, readFileSync, existsSync } from 'node:fs';
import type { AgentSnapshot } from 'chronoai';

const SNAPSHOT_PATH = './data/session.json';

function saveToFile(snapshot: AgentSnapshot) {
  writeFileSync(SNAPSHOT_PATH, JSON.stringify(snapshot, null, 2), 'utf-8');
}

function loadFromFile(): AgentSnapshot | null {
  if (!existsSync(SNAPSHOT_PATH)) return null;
  return JSON.parse(readFileSync(SNAPSHOT_PATH, 'utf-8'));
}
```

> ChronoAI 引擎本身不依赖任何 I/O，`snapshot()` / `restore()` 只做纯内存操作。传输和存储完全由你控制，可以用 `localStorage`、`IndexedDB`、Redis、文件系统或任何数据库。

---

## 小结

| 功能 | API |
| --- | --- |
| 序列化当前状态 | `agent.snapshot()` → `AgentSnapshot` |
| 还原状态 | `agent.restore(snapshot)` |
| 控制哪些时间轴被序列化 | `TimelineDefinition.persist` / `SnapshotOptions.timelines` |
| 只保留最新 N 帧 | `SnapshotOptions.maxFrames` |
| 只还原帧数据不移动指针 | `RestoreOptions.restorePointer: false` |
| 增量合并而非全量覆盖 | `RestoreOptions.merge: true` |

引擎只负责序列化，I/O 完全由你掌控。下一章将介绍……（待续）
