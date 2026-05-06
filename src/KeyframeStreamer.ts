// ─── ChronoAI Engine — KeyframeStreamer ───────────────────────────────────────
//
// 流式写入支持。feed() 仅通知流式观察者，commit() 触发完整 DAG 传播。

import type { TimelineFrame, KeyframeStreamer } from './types.js';
import { StreamConflictError } from './errors.js';
import { TimelineStore } from './TimelineStore.js';
import { ObserverManager } from './ObserverManager.js';
import type { TimepointContext } from './TimepointResolver.js';
import { uid, inferValueType } from './utils.js';

// ─── StreamerManager ─────────────────────────────────────────────────────────

export class StreamerManager {
  /** 活跃的 streamer: `${timeline}:${requestIndex}` → streamer */
  private active = new Map<string, ActiveStreamer>();

  constructor(
    private store: TimelineStore,
    private observers: ObserverManager
  ) {}

  createStreamer<T>(
    timelineName: string,
    requestIndex: number,
    ctx: TimepointContext,
    onCommit: (frame: TimelineFrame<T>) => void,
    onFeed?: (frame: TimelineFrame<T>, feedCount: number) => void
  ): KeyframeStreamer<T> {
    const key = `${timelineName}:${requestIndex}`;
    if (this.active.has(key)) {
      throw new StreamConflictError(timelineName, requestIndex);
    }

    // 创建 streaming 状态的帧
    const frame: TimelineFrame<T> = {
      id: uid('sf'),
      timeline: timelineName,
      requestIndex,
      version: 1,
      value: null as T,
      valueType: 'text',
      frameType: 'key',
      sourceType: 'external',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      status: 'streaming',
    };

    // 写入存储（streaming 状态）
    this.store.writeKeyframe(timelineName, frame.value, requestIndex, {
      sourceType: 'external',
      status: 'streaming',
    });

    const activeStreamer: ActiveStreamer = { frame: frame as TimelineFrame, aborted: false, feedCount: 0 };
    this.active.set(key, activeStreamer);

    const streamer: KeyframeStreamer<T> = {
      feed: (value: T) => {
        if (activeStreamer.aborted) return;
        activeStreamer.feedCount++;
        frame.value = value;
        frame.valueType = inferValueType(value);
        frame.updatedAt = Date.now();

        // 更新存储中的值
        this.store.writeKeyframe(timelineName, value, requestIndex, {
          sourceType: 'external',
          status: 'streaming',
        });

        // 仅通知流式观察者
        this.observers.notifyStreamingUpdate(frame as TimelineFrame, ctx, false);

        // 触发 streaming 传播回调（如果有下游 reactionFrame 返 streaming: true）
        if (onFeed) {
          onFeed(frame as TimelineFrame<T>, activeStreamer.feedCount);
        }
      },

      commit: (value?: T) => {
        if (activeStreamer.aborted) return;
        if (value !== undefined) {
          frame.value = value;
          frame.valueType = inferValueType(value);
        }
        frame.status = 'settled';
        frame.updatedAt = Date.now();

        // 最终写入（settled 状态）
        const written = this.store.writeKeyframe(timelineName, frame.value, requestIndex, {
          sourceType: 'external',
          status: 'settled',
        });

        this.active.delete(key);

        // 通知所有观察者（含流式）
        this.observers.notifyStreamingUpdate(frame as TimelineFrame, ctx, true);

        // 触发 DAG 传播
        if (written) {
          onCommit(written as TimelineFrame<T>);
        }
      },

      abort: (error?: unknown) => {
        if (activeStreamer.aborted) return;
        activeStreamer.aborted = true;
        this.active.delete(key);

        // 从存储中移除
        this.store.removeFrame(timelineName, requestIndex);

        // 通知流式观察者（带 error 信息）
        frame.status = 'settled'; // 标记为结束但不触发 DAG
        frame.metadata = { ...frame.metadata, abortError: String(error) };
        this.observers.notifyStreamingUpdate(frame as TimelineFrame, ctx, false);
      },
    };

    return streamer;
  }

  /** 中止所有活跃的 streamer */
  abortAll(error?: unknown): void {
    for (const [key, active] of this.active) {
      if (!active.aborted) {
        active.aborted = true;
        this.store.removeFrame(
          key.split(':')[0],
          parseInt(key.split(':')[1])
        );
      }
    }
    this.active.clear();
  }

  hasActiveStreamer(timelineName: string, requestIndex: number): boolean {
    return this.active.has(`${timelineName}:${requestIndex}`);
  }
}

interface ActiveStreamer {
  frame: TimelineFrame;
  aborted: boolean;
  feedCount: number;
}
