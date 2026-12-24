# Replay Guide

A replay reconstructs a recorded trace so you can inspect it. It does not run the
agent or its tools again.

## Create a replay

```typescript
import { BlocklogClient } from '@blocklog/sdk';

const client = new BlocklogClient({ apiKey: 'your-api-key' });

const replay = await client.replay.create({ traceId: 'trace-id' });
console.log(replay.id, replay.timeline);
```

`client.replay.reconstruct(traceId)` does the same. The response has these fields:
`id`, `mode`, `trace_id`, `timeline`, `graph_edges`, `lineage_summary` and `analysis`.

## Inspect a replay

```typescript
const id = replay.id;

await client.replay.get(id);
await client.replay.list();
await client.replay.timeline(id);
await client.replay.rootCause(id);
await client.replay.causalGraph(id);
await client.replay.staleness(id);
await client.replay.divergence(id);
```

## Evaluate changed inputs

```typescript
await client.replay.counterfactual(id, {
  token_id: 'token-id',
  modified_inputs: { amount: 100 },
});
```

## Compare two replays

`compare` takes replay session IDs, not trace IDs.

```typescript
const before = await client.replay.create({ traceId: 'trace-before' });
const after = await client.replay.create({ traceId: 'trace-after' });

const comparison = await client.replay.compare(before.id, after.id);
console.log(comparison.differences);
```

## Deprecated methods

The API has no routes for `replay.verify` and `replay.replay`, so both always fail. Use
`divergence` or `decisions.verify` to check a replay or a decision, and
`counterfactual` to evaluate changed inputs.

## Related Guides

- [Agent Tracing](agents.md) - Trace agent executions
- [Tool Tracing](tools.md) - Trace tool calls
- [Tracing Overview](tracing.md) - Understand tracing concepts
