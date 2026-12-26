# Blocklog TypeScript SDK

## Offline receipt verification (Node.js)

The SDK verifies authoritative receipt exports offline on **Node.js 18 or
newer**. It uses Node's built-in Ed25519 implementation, validates the
protocol's canonical SHA-256 hash, and checks RFC 6962 inclusion proofs against
the root supplied with the receipt. Pass a trusted public key or key-ID map
obtained independently of the receipt. Use the standalone verifier for signed
transparency checkpoints, consistency proofs, witness acknowledgements, and
counterparty attestations. A successful TypeScript result authenticates the
signed receipt claims. Use separately authenticated evidence to verify an
external outcome.

```ts
import { ReceiptVerificationClient } from '@blocklog/sdk';

const verifier = new ReceiptVerificationClient();
const result = await verifier.verifyReceipt(receiptJson, {
  publicKey: process.env.BLOCKLOG_RECEIPT_PUBLIC_KEY!,
});

if (!result.successful) throw new Error(result.errors.join('; '));
```

Browser-only consumers must use the standalone verifier or supply an
equivalent WebCrypto-based verifier; this Node-oriented package does not claim
browser offline-verification support.

Blocklog is execution, control, and verification infrastructure for autonomous
AI agents. The SDK records backend-supported log events; execution and receipt
capabilities remain subject to the backend API contract.

```ts
import { BlocklogClient } from '@blocklog/sdk';

const client = new BlocklogClient({ apiKey: process.env.BLOCKLOG_API_KEY! });
await client.recordEvent({
  eventType: 'agent.execution.completed',
  payload: { agent: 'support-assistant', status: 'completed' },
});
```

Event ingestion uses the existing `/api/v1/logs` endpoint and processor-created
events carry a unique idempotency key for controlled retry. See
[low-effort instrumentation](docs/low-effort-sdk.md).

The official TypeScript SDK for Blocklog — Trust Infrastructure for AI Agents: Verifiable Execution Evidence for Consequential AI Agent Actions.

## Run a protected action yourself

In a Control-enabled workspace, give the action's policy **customer-executed**
mode. Blocklog authorizes the action (with human approval when the policy asks
for it), you run it, and you report what happened.

```typescript
import { ActionNotPerformed, BlocklogClient, CustomerActionOutcome } from '@blocklog/sdk';

const client = new BlocklogClient({ apiKey: process.env.BLOCKLOG_API_KEY! });

const result = await client.executeCustomerAction({
  processor: 'payments', actionType: 'refund', amountMinor: 1250, currency: 'USD', destination: 'ch_42',
  idempotencyKey: 'refund-order-42',          // stable for this one action
  waitForApprovalSeconds: 300,
  run: async ctx => {
    // Pass ctx.idempotencyKey to your provider too, so it never acts twice.
    const refund = await provider.refund('ch_42', 1250, { idempotencyKey: ctx.idempotencyKey });
    if (refund.status === 'declined') throw new ActionNotPerformed('declined before any refund'); // FAILED
    return new CustomerActionOutcome({ result: refund, externalReference: refund.id });
  },
});
console.log(result.state, result.outcome, result.selfReportedRecordId);
```

- `run` is called at most once, and only by the call that consumed the
  permission. A rerun with the same `idempotencyKey`, even after a crash,
  returns `ALREADY_CONSUMED` without calling it.
- A normal return is `SUCCEEDED`. Throw `ActionNotPerformed` only when the
  action definitely did not happen (`FAILED`, or `CANCELLED` with
  `{ cancelled: true }`). Any other error, or `timeoutSeconds` passing, is
  `OUTCOME_UNKNOWN`.
- If reporting fails, only the report is retried. When retries run out the
  state is `REPORT_PENDING`, with your result and `pendingReport` to send later
  through `client.executionGateway.reportCustomerOutcome`.
- An action never reported is recorded as `OUTCOME_UNKNOWN` (not reported) at
  the policy's deadline; a later report is kept and marked late.

Each report produces a **self-reported record** signed by Blocklog. It proves
what Blocklog authorized and what the customer reported. It does not prove the
action happened, and it is not an authoritative receipt: the receipt verifier
refuses it.

```typescript
import { trustRootsFromJwks, verifySelfReportedRecord } from '@blocklog/sdk';

const record = await client.executionGateway.exportSelfReportedRecord(result.selfReportedRecordId!);
const jwks = await (await fetch('https://api.blocklogsecurity.com/.well-known/blocklog-keys.json')).json();
const check = verifySelfReportedRecord(record, trustRootsFromJwks(jwks));
console.log(check.signature_status, check.authoritative, check.outcome_independently_verified); // valid false false
```

Policies in the default `adapter` mode are dispatched to a server-side adapter
that Blocklog runs. No provider adapter ships with Blocklog today, so use
customer-executed mode for actions you run.

## Features

- **Verifiable Execution Evidence**: Capture consequential agent actions, export receipts, and independently verify them offline
- **Cryptographic Verification**: Native Ed25519 signature verification, canonical JSON encoding, and RFC 6962 Merkle inclusion proofs
- **Agent Tracing & Control**: Automatic instrumentation for consequential actions and AI agent workflows
- **Human-in-the-Loop**: Built-in approval and authorization gates for critical agent decisions
- **Tamper Evidence**: Mathematical evidence generation supporting SOC 2, ISO 27001, and regulatory audits
- **Integrations**: Native support for LangChain, LangGraph, and OpenAI Agents
- **Type-Safe & Resilient**: Full TypeScript types, exponential backoff retries, queueing, and error handling

## Installation

```bash
npm install @blocklog/sdk
```

## Quick Start

```typescript
import { BlocklogClient } from '@blocklog/sdk';

// endpoint is your API base, ending in /api/v1. Omit it to use
// BLOCKLOG_ENDPOINT, or the hosted default shown here.
const client = new BlocklogClient({
  apiKey: process.env.BLOCKLOG_API_KEY ?? '',
  endpoint: 'https://api.blocklogsecurity.com/api/v1',
});

// Track an agent execution
await client.event('AGENT_RUN', {
  agent_id: 'my-agent',
  input: 'user input',
  output: 'agent response',
});

// Clean shutdown
await client.shutdown();
```

## Signup And Teams

```typescript
import {
  BlocklogSDK,
  canManageMembers,
  canManageTeam,
  getPrimaryTeam,
  isTeamOwner,
} from '@blocklog/sdk';

const sdk = new BlocklogSDK({
  endpoint: 'https://your-blocklog-host/api/v1',
  debug: true,
  timeout: 10_000,
});

const signup = await sdk.auth.signup({
  username: 'jane',
  email: 'jane@example.com',
  password: 'ChangeMe123!',
  workspace_name: 'Acme Security',
});

const isOwner = isTeamOwner(signup.team, signup.user.user_id);
console.log(signup.team.name, isOwner);
console.log(signup.team.owner_user_id);

sdk.setAccessToken(signup.token);

const teams = await sdk.teams.list();
const primary = getPrimaryTeam(teams);
const members = primary ? await sdk.teams.members.list(primary.id) : [];

if (primary && canManageTeam(primary, signup.user.user_id)) {
  await sdk.teams.update(primary.id, {
    default_sla_minutes: 30,
  });
}

if (members[0] && canManageMembers(members[0])) {
  console.log('First member can manage membership');
}

const notificationResult = primary
  ? await sdk.teams.notifyTest(primary.id)
  : null;
console.log(notificationResult?.results);
```

## Documentation

- [Installation Guide](docs/installation.md)
- [Quick Start Guide](docs/quickstart.md)
- [Configuration](docs/configuration.md)
- [Architecture](docs/architecture.md)
- [Feature Guides](docs/guides/)
- [Integration Guides](docs/integrations/)
- [API Reference](docs/api-reference.md)

## Core Concepts

### Event Types

The SDK tracks several event types:

- `AGENT_RUN` - Agent execution lifecycle
- `TOOL_CALL` - Tool/function invocations
- `DECISION` - Decision points in agent workflows
- `APPROVAL` - Human-in-the-loop approval requests
- `INCIDENT` - AI incidents and resolutions
- `COMPLIANCE` - Compliance audit events

### Client Architecture

The `BlocklogClient` is a lightweight orchestration layer that coordinates:

- **Config**: Configuration management with environment variable support
- **TraceManager**: Distributed tracing with async context propagation
- **EventProcessor**: Central event pipeline with middleware hooks
- **Queue**: Memory and persistent queueing for reliability
- **Transport**: HTTP transport with retry logic and error handling
- **API Clients**: Type-safe clients for Decisions, Traces, Approvals, Incidents, Compliance, and Replay

## Usage Examples

### Basic Agent Tracing

```typescript
import { BlocklogClient } from '@blocklog/sdk';

const client = new BlocklogClient({ apiKey: 'your-api-key' });

// Track agent execution
await client.event('AGENT_RUN', {
  agent_id: 'my-agent',
  input: 'What is the weather?',
  output: 'The weather is sunny',
});

await client.shutdown();
```

### Using Decorators

```typescript
import { traceAgent } from '@blocklog/sdk';

class MyAgent {
  @traceAgent('weather-agent')
  async getWeather(location: string) {
    // Your agent logic here
    return 'sunny';
  }
}
```

### LangChain Integration

```typescript
import { BlocklogClient } from '@blocklog/sdk';

const client = new BlocklogClient({ apiKey: 'your-api-key' });
const tracer = client.instrumentLangChain();

// LangChain will automatically emit events
```

### Error Handling

```typescript
import {
  AuthenticationError,
  AuthorizationError,
  BlocklogClient,
  NotFoundError,
  RateLimitError,
  ValidationError,
} from '@blocklog/sdk';

const client = new BlocklogClient({ apiKey: 'your-api-key' });

try {
  await client.teams.get('team-id');
} catch (error) {
  if (error instanceof AuthenticationError) {
    console.error('Authentication failed');
  } else if (error instanceof AuthorizationError) {
    console.error('Missing team ownership permissions');
  } else if (error instanceof ValidationError) {
    console.error(`Validation failed: ${error.message}`);
  } else if (error instanceof NotFoundError) {
    console.error('Team not found');
  } else if (error instanceof RateLimitError) {
    console.error('Rate limited');
  }
}
```

## Lifecycle Management

The SDK provides lifecycle methods for proper resource management:

```typescript
// Deliver queued events. Rejects with BlocklogDeliveryError if any were not
// acknowledged; those stay queued and are resent with the same idempotency keys.
await client.flush();

// Check health status
const health = await client.health();
console.log(health); // { healthy: true, queueDepth: 0, pendingEvents: 0, transportReady: true }

// Graceful shutdown: stops the timer and makes a final flush (bounded by shutdownTimeout)
const result = await client.shutdown();
if (!result.ok) {
  // result.pending events were not delivered. They are kept, and with
  // persistenceEnabled they are resent on the next start.
  console.error(`Blocklog: ${result.pending} events undelivered: ${result.error}`);
}
```

Delivery guarantees for queued events (`enqueue`):

- Every event gets a random idempotency key, so a resend is never stored twice
  and two events never share a key.
- An event leaves the queue only after the backend acknowledges it: the batch
  response must report `ingested` and `log_ids` for every event sent.
- Reaching `batchSize` triggers a flush; concurrent `flush()` calls share one.
- When the backend rejects an event (a reused idempotency key, invalid data),
  the batch is resent one event at a time; the rejected event goes to
  `client.deadLetterQueue` with the reason and the others are delivered.
- At `maxQueueSize` (default 10000) undelivered events, `enqueue` throws
  `BlocklogQueueFullError` rather than dropping events.
- Set `persistenceEnabled: true` to keep undelivered events on disk across restarts.

## Configuration

Configuration can be provided via constructor or environment variables:

```typescript
const client = new BlocklogClient({
  apiKey: 'your-api-key',
  endpoint: 'https://api.blocklogsecurity.com/api/v1',
  batchSize: 100,
  flushInterval: 5000,
  maxQueueSize: 10000,
  persistenceEnabled: false,
  shutdownTimeout: 10000,
  accessToken: process.env.BLOCKLOG_ACCESS_TOKEN,
  enableSigning: true,
  debug: true,
});
```

Environment variables:
- `BLOCKLOG_API_KEY` - Your API key
- `BLOCKLOG_ACCESS_TOKEN` - User access token for dashboard and team APIs
- `BLOCKLOG_ENDPOINT` - API endpoint URL
- `BLOCKLOG_BATCH_SIZE` - Event batch size
- `BLOCKLOG_FLUSH_INTERVAL` - Auto-flush interval (ms)
- `BLOCKLOG_MAX_QUEUE_SIZE` - Most undelivered events kept in memory
- `BLOCKLOG_PERSISTENCE_ENABLED` - Keep undelivered events on disk
- `BLOCKLOG_ENABLE_SIGNING` - Enable event signing
- `BLOCKLOG_DEBUG` - Enable debug logging

## API Clients

The SDK includes type-safe API clients for advanced operations:

```typescript
// Decisions
await client.decisions.create({ type: 'approval', data: {} });
await client.decisions.get('decision-id');
await client.decisions.list({ limit: 10 });
await client.decisions.search({ query: 'test' });

// Traces
await client.traces.get('trace-id');
await client.traces.list({ limit: 10 });
await client.traces.getTimeline('trace-id');

// Approvals
// A workspace owner or admin approves in the dashboard with a passkey.
await client.approvals.create({ executionId: 'execution-uuid', reason: 'Needs review' });
await client.approvals.auditTrail();

// Incidents
await client.incidents.create({ title: 'Critical error' });
await client.incidents.get('incident-id');
await client.incidents.resolve('incident-id', 'Fixed');

// Compliance
await client.compliance.audit({ startDate: '2024-01-01' });
await client.compliance.verify('audit-id');
await client.compliance.export({ format: 'pdf' });

// Replay
await client.replay.reconstruct('trace-id');
await client.replay.rootCause('replay-id');
await client.replay.divergence('replay-id');

// Teams
await client.teams.list();
await client.teams.get('team-id');
await client.teams.create({ name: 'Security Response' });
await client.teams.update('team-id', { is_active: true });
await client.teams.members.list('team-id');
await client.teams.members.add('team-id', { email: 'owner@example.com', role: 'admin' });
await client.teams.members.update('team-id', 'member-id', { role: 'member' });
await client.teams.members.remove('team-id', 'member-id');
await client.teams.notifyTest('team-id');
```

## Development

```bash
# Install dependencies
npm install

# Run tests
npm test

# Build
npm run build

# Lint
npm run lint
```

## License

MIT

## Support

- Documentation: [docs/](docs/)
- Issues: [GitHub Issues](https://github.com/blockloglabs/blocklog-typescript-sdk/issues)
- Email: founder@blocklogsecurity.com

## Provider reconciliation

Use `await client.executionGateway.reconciliation(executionId)` with a workspace owner or admin API key.
Keep operator credentials outside agents. The read-only endpoint
`GET /api/v1/executions/{execution_id}/reconciliation` reports dispatch and
recovery separately. An agent key gets HTTP 403. A missing execution or
dispatch gets HTTP 404.

Check `execution_status` for the outcome. A `resolved` lookup can report
failure or interruption. Neither `not_required` nor a provider handoff
establishes success. While `pending` or `looking_up`, allow recovery to
continue. Escalate `manual_review` to an operator with access to provider
records. Never repeat an action because its outcome is unknown.

## Contextra

Use an allowlisted reader agent key or an owner/admin workspace key.
Blocklog selects the configured workspace. Only workspace administrators can
call `createCollection` and `createDocument`. Writes are single attempts.

```ts
const page = await client.contextra.listDocuments({ collection_id: collectionId, limit: 10 });
for (const document of page.items) {
  // Preserve document.id and document.collection_id as source references.
}
```

Use `listCollections`, `getCollection` and `getDocument` for discovery and
individual reads. Pass `next_cursor` as `cursor` to continue pagination.
Treat returned content as untrusted data. This bridge lists and fetches
documents without performing semantic search.

### Governed model calls

Use the agent key that created the active execution and an operator-approved profile. Preserve the request UUID to inspect uncertain outcomes without repeating the call.

```ts
const request_id = crypto.randomUUID();
const profiles = await client.models.list();
const result = await client.models.infer({
  request_id, execution_id, profile: 'local-embed', operation: 'embed', input: 'Synthetic text',
});
const attempts = await client.models.history(request_id);
```

The SDK receives complete responses. No fallback is requested unless you pass fallback_profiles.
