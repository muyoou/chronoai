// ─── ChronoAI Engine — Observer Manager ──────────────────────────────────────
//
// 管理事务级观察者和时间轴观察者的注册与分发。
// 纯通知机制，不参与 DAG，不修改状态。

import type {
  ObserveEvent,
  ObserveContext,
  Observer,
  TimelineFrame,
  TimelineObserverOptions,
  Timepoint,
} from './types.js';
import { resolveTimepoint, type TimepointContext } from './TimepointResolver.js';

// ─── 内部类型 ─────────────────────────────────────────────────────────────

interface TimelineObserverEntry {
  callback: (frame: TimelineFrame) => void;
  options: TimelineObserverOptions;
  featureName?: string;
}

// ─── ObserverManager ─────────────────────────────────────────────────────────

export class ObserverManager {
  /** 事件类型 → 回调列表 */
  private eventObservers = new Map<ObserveEvent, Observer[]>();

  /** timeline name → 观察者列表 */
  private timelineObservers = new Map<string, TimelineObserverEntry[]>();

  // ── 注册 ──────────────────────────────────────────────────────────────────

  /** 注册事件级观察者，返回取消函数 */
  observe(event: ObserveEvent, callback: Observer): () => void {
    const list = this.eventObservers.get(event) ?? [];
    list.push(callback);
    this.eventObservers.set(event, list);

    return () => {
      const idx = list.indexOf(callback);
      if (idx >= 0) list.splice(idx, 1);
    };
  }

  /** 注册时间轴观察者，返回取消函数 */
  observeTimeline(
    timelineName: string,
    callback: (frame: TimelineFrame) => void,
    options?: TimelineObserverOptions,
    featureName?: string
  ): () => void {
    const entry: TimelineObserverEntry = {
      callback,
      options: options ?? {},
      featureName,
    };
    const list = this.timelineObservers.get(timelineName) ?? [];
    list.push(entry);
    this.timelineObservers.set(timelineName, list);

    return () => {
      const idx = list.indexOf(entry);
      if (idx >= 0) list.splice(idx, 1);
    };
  }

  // ── 分发 ──────────────────────────────────────────────────────────────────

  /** 触发事件级观察者 */
  emit(event: ObserveEvent, requestIndex: number, data?: unknown): void {
    const ctx: ObserveContext = {
      event,
      requestIndex,
      timestamp: Date.now(),
      data,
    };
    const list = this.eventObservers.get(event);
    if (list) {
      for (const cb of list) {
        try {
          cb(ctx);
        } catch {
          // 观察者错误不应中断引擎
        }
      }
    }
  }

  /** 通知时间轴关键帧写入（非流式） */
  notifyKeyframeWrite(frame: TimelineFrame, ctx: TimepointContext): void {
    this.emit('keyframe:write', frame.requestIndex, frame);
    this.notifyTimelineObservers(frame, ctx, false);
  }

  /** 通知流式 feed/commit */
  notifyStreamingUpdate(frame: TimelineFrame, ctx: TimepointContext, isCommit: boolean): void {
    if (isCommit) {
      // commit 触发所有观察者
      this.notifyTimelineObservers(frame, ctx, false);
      this.emit('keyframe:write', frame.requestIndex, frame);
    }
    // feed 和 commit 均触发 streaming 观察者
    this.notifyTimelineObservers(frame, ctx, true);
  }

  private notifyTimelineObservers(
    frame: TimelineFrame,
    ctx: TimepointContext,
    streamingOnly: boolean
  ): void {
    const list = this.timelineObservers.get(frame.timeline);
    if (!list) return;

    for (const entry of list) {
      // 如果只通知 streaming 观察者（feed 场景），跳过非 streaming
      if (streamingOnly && !entry.options.streaming) continue;
      // 如果不是 streaming only（commit 场景），跳过 streaming 观察者（它们已在 streaming 分支被通知）
      if (!streamingOnly && entry.options.streaming) continue;

      // 检查 at 过滤
      if (entry.options.at !== undefined) {
        const targetAt = resolveTimepoint(entry.options.at, ctx);
        if (frame.requestIndex !== targetAt) continue;
      }

      try {
        entry.callback(frame);
      } catch {
        // 观察者错误不应中断引擎
      }
    }
  }

  /** 清理某个 Feature 注册的所有观察者 */
  removeByFeature(featureName: string): void {
    for (const [name, list] of this.timelineObservers) {
      this.timelineObservers.set(
        name,
        list.filter((e) => e.featureName !== featureName)
      );
    }
  }
}
