// ─── ChronoAI CLI — Manifest Exporter ────────────────────────────────────────
//
// Agent → ChronoAIManifest（可执行声明 JSON）
//
// 函数 (compute / plan / when) 用 CodeStub 占位
// 其余所有字段完整序列化

import type { Agent } from '../Agent.js';
import { isReactionFrame } from '../utils.js';
import type {
  ChronoAIManifest,
  ManifestFeature,
  ManifestTimeline,
  ManifestAutoLink,
  ManifestCommand,
  ManifestFragment,
  ManifestFill,
  CodeStub,
} from './types.js';
import { resolveTriggerName, getAutoTriggers, normalizeTags } from './utils.js';

/**
 * 将 Agent 注册信息序列化为 Manifest JSON。
 * 不可序列化的函数（compute / plan / when）用 CodeStub 替代。
 */
export function exportManifest(agent: Agent): ChronoAIManifest {
  const registrations = agent.getRegistrations();
  const featureOrder = agent.getFeatureNames();

  const manifestFeatures: ManifestFeature[] = [];
  const manifestFragments: ManifestFragment[] = [];

  for (const featureName of featureOrder) {
    const reg = registrations.get(featureName);
    if (!reg) continue;

    const timelines: ManifestTimeline[] = [];
    const autoLinks: ManifestAutoLink[] = [];
    const reactions: ManifestCommand[] = [];

    // ── 时间轴 ────────────────────────────────────────
    for (const tlDef of reg.timelines) {
      const autoTriggers = getAutoTriggers(tlDef);
      let fill: ManifestTimeline['fill'] | undefined;

      if (autoTriggers) {
        const reactionFrame = tlDef.fill as any;
        const computeStub: CodeStub = {
          kind: 'function',
          ref: `${featureName}::timeline/${tlDef.name}/compute`,
          serializable: false,
        };
        const hasWhen = Boolean(reactionFrame.when);
        const fillEntry: ManifestFill = hasWhen
          ? {
              kind: 'auto',
              triggers: autoTriggers,
              compute: computeStub,
              when: {
                kind: 'function',
                ref: `${featureName}::timeline/${tlDef.name}/when`,
                serializable: false,
              },
            }
          : {
              kind: 'auto',
              triggers: autoTriggers,
              compute: computeStub,
            };
        fill = fillEntry;
      } else if (tlDef.fill !== undefined && !isReactionFrame(tlDef.fill)) {
        fill = { kind: 'static', value: tlDef.fill };
      }

      timelines.push({
        name: tlDef.name,
        ...(tlDef.retain != null ? { retain: String(tlDef.retain) } : {}),
        ...(tlDef.prompt != null ? { prompt: true } : {}),
        // Note: prompt template string stored in timeline metadata; boolean flag surfaced in manifest
        ...(tlDef.defaultValue !== undefined ? { defaultValue: tlDef.defaultValue } : {}),
        ...(fill !== undefined ? { fill } : {}),
        ...(tlDef.metadata ? { metadata: tlDef.metadata as Record<string, unknown> } : {}),
      });
    }

    // ── 显式 AutoLink ────────────────────────────────────
    for (const autoLinkConfig of reg.autoLinks) {
      const computeStub: CodeStub = {
        kind: 'function',
        ref: `${featureName}::autoLink/${autoLinkConfig.id ?? 'anon'}/compute`,
        serializable: false,
      };

      autoLinks.push({
        ...(autoLinkConfig.id ? { id: autoLinkConfig.id } : {}),
        triggers: autoLinkConfig.triggers.map(resolveTriggerName),
        ...(autoLinkConfig.to?.length ? { to: autoLinkConfig.to } : {}),
        ...(autoLinkConfig.priority !== undefined ? { priority: autoLinkConfig.priority } : {}),
        ...(autoLinkConfig.when
          ? {
              when: {
                kind: 'function',
                ref: `${featureName}::autoLink/${autoLinkConfig.id ?? 'anon'}/when`,
                serializable: false,
              } satisfies CodeStub,
            }
          : {}),
        compute: computeStub,
      });
    }

    // ── Reaction ─────────────────────────────────────
    for (const rxConfig of reg.commands) {
      const planStub: CodeStub = {
        kind: 'function',
        ref: `${featureName}::reaction/${rxConfig.id ?? 'anon'}/plan`,
        serializable: false,
      };

      reactions.push({
        ...(rxConfig.id ? { id: rxConfig.id } : {}),
        ...(rxConfig.watch ? { watch: rxConfig.watch.map(resolveTriggerName) } : {}),
        ...(rxConfig.runAt ? { runAt: String(rxConfig.runAt) } : {}),
        ...(rxConfig.priority !== undefined ? { priority: rxConfig.priority } : {}),
        // executor kind is determined at runtime by CommandSheet.kind; not available statically
        plan: planStub,
      });
    }

    // ── Fragments（附到顶层 fragments 数组）─────────
    for (const { id, definition } of reg.promptFragments) {
      manifestFragments.push({
        id,
        feature: featureName,
        ...(definition.priority !== undefined ? { priority: definition.priority } : {}),
        tags: normalizeTags(definition.tags),
        content:
          typeof definition.content === 'string'
            ? definition.content
            : {
                kind: 'function',
                ref: `${featureName}::fragment/${id}/content`,
                serializable: false,
              } satisfies CodeStub,
      });
    }

    manifestFeatures.push({
      name: featureName,
      ...(reg.package ? { package: reg.package } : {}),
      ...(timelines.length ? { timelines } : {}),
      ...(autoLinks.length ? { autoLinks } : {}),
      ...(reactions.length ? { reactions } : {}),
    });
  }

  return {
    $schema: 'chronoai-manifest/v1',
    version: 1,
    generatedAt: new Date().toISOString(),
    features: manifestFeatures,
    ...(manifestFragments.length ? { fragments: manifestFragments } : {}),
  };
}
