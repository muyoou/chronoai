# ChronoAI

**Timeline-based AI engine.** Manage state with timelines, drive computation with a DAG, trigger side effects with commands.

[![npm](https://img.shields.io/npm/v/@chronoai/core)](https://www.npmjs.com/package/@chronoai/core)
[![license](https://img.shields.io/npm/l/@chronoai/core)](./LICENSE)

---

## Install

```bash
npm install @chronoai/core
```

## Quick Start

```typescript
import { Agent, defineFeature, useTimeline, reactionFrame } from '@chronoai/core';

const MyFeature = defineFeature('my-feature', () => {
  const input = useTimeline<string>({ name: 'user-input' });
  const output = useTimeline<string>({
    name: 'output',
    fill: reactionFrame({
      triggers: { input },
      compute: ({ input }) => input?.value?.trim().toUpperCase(),
    }),
  });
});

const agent = new Agent();
agent.use(MyFeature);

await agent.write('user-input', 'hello');
console.log(agent.read('output')?.value); // "HELLO"
```

## Core Concepts

| Concept | Description |
|---|---|
| **Timeline** | A directed axis; each timepoint holds a frame |
| **Frame** | A value at a timepoint — `key` (manual), `auto` (reaction), or `tween` (interpolated) |
| **ReactionFrame** | A computation recipe that re-runs whenever its triggers change |
| **AutoLink** | A DAG node that reads from and writes to multiple timelines |
| **Command** | A side effect (e.g. LLM call) planned after DAG convergence |
| **Feature** | An encapsulated unit of timelines, reactions, and commands |

## Propagation Model

```
write(timeline, value)
  → Phase 1: DAG settles (reactions cascade)
  → Phase 2: Commands planned
  → Commands execute (streaming writes trigger re-propagation)
```

## CLI

```bash
chronoai inspect    # export schema.json for editor tooling
chronoai export     # export declarative manifest
chronoai graph      # output Mermaid DAG diagram
chronoai validate   # validate manifest
```

## Links

- **Website** — [www.muyoo.com.cn/chronoai](https://www.muyoo.com.cn/chronoai)
- **Documentation** — [www.muyoo.com.cn/chronoai/doc](https://www.muyoo.com.cn/chronoai/doc)
