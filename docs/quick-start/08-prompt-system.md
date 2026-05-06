# 第 7 章：提示词系统

> **前置阅读**：[第 7 章：Feature 模块化](./07-features.md)

AI 应用的核心竞争力往往在于提示词（Prompt）。ChronoAI 提供了一套完整的提示词管理方案：用 `.prompt` 文件编写片段，用 Feature 注册和组装，用模板语法动态生成最终提示词。

## .prompt 文件格式

一个 `.prompt` 文件由 **YAML 前置元数据** + **正文内容** 两部分组成：

**示例 8-1**
```
---
name: system_identity
tags: [system, identity]
priority: 100
---
你是一个简洁、友好的 AI 助手。用中文回答问题，回答要简短清晰。
```

### 前置元数据字段

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `name` | string | 片段的唯一标识 |
| `tags` | string[] | 标签列表，用于筛选和分组 |
| `priority` | number | 优先级（数字越大越优先） |

### 更多示例

带动态引用的提示词：

**示例 8-2**
```
---
name: system_context
tags: [system, context]
priority: 50
---
当前对话轮次：{{ request-index }}
引擎版本：ChronoAI Engine v4
```

`{{ request-index }}` 是**模板语法**——它会被替换为 `request-index` 时间轴的当前值。

## parsePromptFile()：解析 .prompt 文件

`parsePromptFile()` 将原始文本解析为结构化对象：

**示例 8-3**
```ts
import { parsePromptFile } from 'chronoai';

const raw = `---
name: greeting
tags: [system]
priority: 90
---
你好！我是你的 AI 助手。`;

const result = parsePromptFile(raw);
// result = {
//   id: 'greeting',
//   definition: {
//     content: '你好！我是你的 AI 助手。',
//     tags: ['system'],
//     priority: 90,
//   }
// }
```

这是一个**纯解析函数**——不涉及文件系统 I/O。文件读取由你自己处理：

**示例 8-4**
```ts
import { readFileSync } from 'node:fs';
import { parsePromptFile } from 'chronoai';

function loadPromptFile(filePath: string) {
  const raw = readFileSync(filePath, 'utf-8');
  return parsePromptFile(raw, filePath);  // 第二个参数是可选的提示信息
}
```

## usePromptFragment()：注册片段

在 Feature 内用 `usePromptFragment()` 将片段注册到引擎的全局注册表中：

**示例 8-5**
```ts
import { defineFeature, usePromptFragment } from 'chronoai';

const PromptFeature = defineFeature('prompts', () => {
  // 从 .prompt 文件加载
  const fragments = loadPromptFiles(['./prompts/identity.prompt', './prompts/rules.prompt']);
  for (const { id, definition } of fragments) {
    usePromptFragment(id, definition);
  }

  // 也可以内联注册
  usePromptFragment('extra', {
    content: '请用 Markdown 格式回答。',
    tags: ['system', 'format'],
    priority: 80,
  });
});
```

注册后的片段可以被模板时间轴引用。

## 模板时间轴：动态提示词

ChronoAI 支持两种模板语法来动态组装提示词。

### {{ }} — 引用时间轴值

**示例 8-6**
```ts
useTimeline<string>({
  name: 'greeting-prompt',
  prompt: '你好 {{ user-name }}，这是第 {{ request-index }} 轮对话。',
});
```

`{{ user-name }}` 会在运行时被替换为 `user-name` 时间轴的当前值。

语法格式：`{{ 时间轴名称[时间点].路径 }}`

**示例 8-7**
```
{{ user-name }}              → 当前时间点的值
{{ user-name[current] }}     → 同上
{{ user-name[prev] }}        → 上一个时间点的值
{{ user-name[0] }}           → 时间点 0 的值
{{ config[current].model }}  → 当前值的 .model 属性
```

### {% select %} — 聚合提示词片段

**示例 8-8**
```ts
useTimeline<string>({
  name: 'system-prompt',
  prompt: `{% select "system" sort="priority:desc" %}`,
});
```

`{% select %}` 从注册表中筛选匹配标签的片段，按规则排序后拼接成一个字符串。

语法：`{% select "标签" sort="字段:方向" limit=N %}`

| 参数 | 说明 | 示例 |
| --- | --- | --- |
| 标签 | 要匹配的标签名 | `"system"` |
| `sort` | 排序规则 | `"priority:desc"` |
| `limit` | 最大数量限制（可选） | `limit=3` |

### 实际效果

假设注册表中有这些片段：

| name | tags | priority | content |
| --- | --- | --- | --- |
| `identity` | `[system, identity]` | 100 | 你是一个 AI 助手。 |
| `rules` | `[system, output-rule]` | 90 | 使用 Markdown 格式。 |
| `context` | `[system, context]` | 50 | 当前轮次：{{ request-index }} |

当模板时间轴执行 `{% select "system" sort="priority:desc" %}` 时：

1. 筛选包含 `system` 标签的片段 → 全部命中
2. 按 `priority` 降序排列 → identity(100), rules(90), context(50)
3. 拼接内容 → `"你是一个 AI 助手。\n使用 Markdown 格式。\n当前轮次：1"`

## 完整示例：从文件到提示词

下面是一个完整的流程，展示如何从 `.prompt` 文件构建动态系统提示词：

### 1. 创建 .prompt 文件

`prompts/identity.prompt`：
**示例 8-9**
```
---
name: system_identity
tags: [system, identity]
priority: 100
---
你是一个简洁、友好的 AI 助手。用中文回答问题。
```

`prompts/rules.prompt`：
**示例 8-10**
```
---
name: system_rules
tags: [system, output-rule]
priority: 90
---
回答时请遵守以下格式要求：
- 使用 Markdown 格式
- 代码块需标注语言
```

### 2. 创建 Feature

**示例 8-11**
```ts
import { defineFeature, useTimeline, usePromptFragment } from 'chronoai';
import { readFileSync } from 'node:fs';
import { parsePromptFile } from 'chronoai';

interface PromptConfig {
  promptFiles: string[];
}

const SystemPromptFeature = defineFeature<PromptConfig>(
  'system-prompt',
  (config) => {
    // 加载并注册所有 .prompt 文件
    for (const filePath of config.promptFiles) {
      const raw = readFileSync(filePath, 'utf-8');
      const { id, definition } = parsePromptFile(raw, filePath);
      usePromptFragment(id, definition);
    }

    // 模板时间轴：自动聚合所有 system 标签的片段
    useTimeline<string>({
      name: 'system-prompt',
      prompt: `{% select "system" sort="priority:desc" %}`,
    });
  }
);
```

### 3. 使用

**示例 8-12**
```ts
const agent = new Agent();
agent.use(RequestLifecycleFeature);  // 提供 request-index 时间轴
agent.use(SystemPromptFeature, {
  promptFiles: ['./prompts/identity.prompt', './prompts/rules.prompt'],
});
agent.initialize();

agent.advance();

// system-prompt 时间轴自动包含所有片段内容
const prompt = agent.read('system-prompt')?.value;
console.log(prompt);
// → "你是一个简洁、友好的 AI 助手。用中文回答问题。
//    回答时请遵守以下格式要求：
//    - 使用 Markdown 格式
//    - 代码块需标注语言"
```

## selectFragments() 和 selectAndJoin()

除了模板语法，你也可以在代码中手动筛选和组装片段：

**示例 8-13**
```ts
import { selectFragments, selectAndJoin } from 'chronoai';

// 获取 Agent 的注册信息后筛选
const fragments = selectFragments(allFragments, {
  tags: ['system'],
  sort: 'priority:desc',
  limit: 5,
});

// 或者直接筛选并拼接为字符串
const text = selectAndJoin(allFragments, {
  tags: ['system'],
  sort: 'priority:desc',
});
```

这在 `reactionFrame()` 的 `compute()` 中特别有用——当你需要更灵活的提示词组装逻辑时。

## 小结

| API / 概念 | 作用 |
| --- | --- |
| `.prompt` 文件 | YAML 前置元数据 + 正文内容 |
| `parsePromptFile(raw)` | 解析 .prompt 文件为结构化对象 |
| `usePromptFragment(id, def)` | 向注册表注册提示词片段 |
| `{{ timeline }}` 语法 | 在模板中引用时间轴值 |
| `{% select "tag" %}` 语法 | 在模板中聚合匹配标签的片段 |
| `selectFragments()` | 按条件从片段集合中筛选 |
| `selectAndJoin()` | 筛选并拼接为字符串 |

## 下一步

掌握了提示词系统之后，接着来看如何让时间轴的数据直接驱动浏览器界面的更新——[第 9 章：实时渲染](./09-realtime-rendering.md)。
