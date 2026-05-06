// ─── ChronoAI CLI — Schema Exporter ──────────────────────────────────────────
//
// Agent → ChronoAISchema (静态结构描述 JSON)
// 用于 chronoai inspect 命令

import type { Agent } from '../Agent.js';
import { isReactionFrame } from '../utils.js';
import type {
  ChronoAISchema,
  FeatureSchema,
  TimelineSchema,
  FragmentSchema,
  AutoLinkSchema,
  CommandSchema,
  DagSchema,
  DagEdge,
} from './types.js';
import { resolveTriggerName, getAutoTriggers, topologicalSort, normalizeTags } from './utils.js';

export function exportSchema(agent: Agent): ChronoAISchema {
  const registrations = agent.getRegistrations();
  const featureOrder = agent.getFeatureNames();

  // ── 收集各类型的对象 ──────────────────────────────
  const features: FeatureSchema[] = [];
  const timelines: Record<string, TimelineSchema> = {};
  const fragments: Record<string, FragmentSchema> = {};
  const autoLinks: AutoLinkSchema[] = [];
  const reactions: CommandSchema[] = [];
  const dagEdges: DagEdge[] = [];

  for (const featureName of featureOrder) {
    const reg = registrations.get(featureName);
    if (!reg) continue;

    const ownedTimelines: string[] = [];
    const autoLinkIds: string[] = [];
    const commandIds: string[] = [];
    const fragmentIds: string[] = [];

    // ── 时间轴 ────────────────────────────────────────
    for (const tlDef of reg.timelines) {
      ownedTimelines.push(tlDef.name);

      const autoTriggers = getAutoTriggers(tlDef);
      const fillStrategy: TimelineSchema['fillStrategy'] = autoTriggers
        ? 'auto'
        : tlDef.fill !== undefined && !isReactionFrame(tlDef.fill)
          ? 'static'
          : 'none';

      timelines[tlDef.name] = {
        name: tlDef.name,
        ownerFeature: featureName,
        fillStrategy,
        ...(autoTriggers ? { autoTriggers } : {}),
        ...(fillStrategy === 'static' ? { staticValue: tlDef.fill } : {}),
        retain: tlDef.retain != null ? String(tlDef.retain) : 'single',
        isPrompt: tlDef.prompt != null,
        ...(tlDef.prompt ? { promptTemplate: tlDef.prompt } : {}),
        ...(tlDef.defaultValue !== undefined ? { defaultValue: tlDef.defaultValue } : {}),
        ...(tlDef.metadata ? { metadata: tlDef.metadata as Record<string, unknown> } : {}),
      };

      // Auto autoLink 边（内联 fill=auto）
      if (autoTriggers) {
        const autoId = `__autoLink_${tlDef.name}`;
        autoLinkIds.push(autoId);

        autoLinks.push({
          id: autoId,
          ownerFeature: featureName,
          kind: 'auto',
          triggers: autoTriggers,
          outputs: [tlDef.name],
          when: isReactionFrame(tlDef.fill) && (tlDef.fill as any).when ? 'has-function' : 'none',
          compute: 'has-function',
        });

        for (const trigger of autoTriggers) {
          dagEdges.push({ from: trigger, to: tlDef.name, via: autoId, kind: 'auto' });
        }
      }
    }

    // ── 显式 AutoLink ────────────────────────────────────
    for (const autoLinkConfig of reg.autoLinks) {
      const id = autoLinkConfig.id ?? `__autoLink_anon_${autoLinks.length}`;
      autoLinkIds.push(id);

      const triggerNames = autoLinkConfig.triggers.map(resolveTriggerName);
      const outputNames = autoLinkConfig.to ?? [];

      autoLinks.push({
        id,
        ownerFeature: featureName,
        kind: 'global',
        triggers: triggerNames,
        outputs: outputNames,
        ...(autoLinkConfig.priority !== undefined ? { priority: autoLinkConfig.priority } : {}),
        when: autoLinkConfig.when ? 'has-function' : 'none',
        compute: 'has-function',
      });

      for (const trigger of triggerNames) {
        for (const output of outputNames) {
          dagEdges.push({ from: trigger, to: output, via: id, kind: 'global' });
        }
      }
    }

    // ── Reaction ─────────────────────────────────────
    for (const rxConfig of reg.commands) {
      const id = rxConfig.id ?? `__reaction_anon_${reactions.length}`;
      commandIds.push(id);

      const watchNames = rxConfig.watch?.map(resolveTriggerName);
      reactions.push({
        id,
        ownerFeature: featureName,
        ...(watchNames ? { watch: watchNames } : {}),
        runAt: String(rxConfig.runAt ?? 'after-settle'),
        ...(rxConfig.priority !== undefined ? { priority: rxConfig.priority } : {}),
        plan: 'has-function',
      });
    }

    // ── Fragments ──────────────────────────────────
    for (const { id, definition } of reg.promptFragments) {
      fragmentIds.push(id);
      fragments[id] = {
        id,
        ownerFeature: featureName,
        ...(definition.priority !== undefined ? { priority: definition.priority } : {}),
        tags: normalizeTags(definition.tags),
        contentType: typeof definition.content === 'string' ? 'static' : 'dynamic',
      };
    }

    features.push({
      name: featureName,
      ...(reg.package ? { package: reg.package } : {}),
      ownedTimelines,
      refTimelines: reg.timelineRefs,
      autoLinkIds,
      commandIds,
      fragmentIds,
      hooks: {
        onInitialize: reg.onInitializeHooks.length > 0,
        onAdvance: reg.onAdvanceHooks.length > 0,
        onRewind: reg.onRewindHooks.length > 0,
      },
    });
  }

  // ── 构建 DAG（拓扑排序） ──────────────────────────
  const autoLinkIdList = autoLinks.map((d) => d.id);
  const topoEdges: Array<[string, string]> = [];
  for (const edge of dagEdges) {
    const upstreamIds = autoLinks.filter((d) => d.outputs.includes(edge.from)).map((d) => d.id);
    const downstreamIds = autoLinks.filter((d) => d.triggers.includes(edge.from)).map((d) => d.id);
    for (const up of upstreamIds) {
      for (const down of downstreamIds) {
        if (up !== down) topoEdges.push([up, down]);
      }
    }
  }
  const topologicalOrder = topologicalSort(autoLinkIdList, topoEdges);

  const dag: DagSchema = {
    edges: dagEdges,
    topologicalOrder,
  };

  return {
    $schema: 'chronoai-schema/v1',
    version: 1,
    generatedAt: new Date().toISOString(),
    features,
    timelines,
    fragments,
    autoLinks,
    reactions,
    dag,
  };
}
