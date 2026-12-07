# Blocklog TypeScript SDK — Run AI agents in production

Integrate existing agents with Blocklog execution telemetry, controls and evidence workflows. The project is under active development; validate the backend contract and deployment readiness before consequential use.

## First integration: record an agent event

Install with `npm install @blocklog/sdk`. Set `BLOCKLOG_ENDPOINT` to your accessible deployment's API base URL and `BLOCKLOG_API_KEY` to an authorised workspace credential.

```typescript
import { BlocklogClient } from '@blocklog/sdk';

const client = new BlocklogClient({
  apiKey: process.env.BLOCKLOG_API_KEY!,
  endpoint: process.env.BLOCKLOG_ENDPOINT!,
});
try {
  const result = await client.recordEvent({
    eventType: 'agent.execution.completed',
    payload: { agent: 'support-assistant', status: 'completed' },
  });
  console.log(result);
} finally {
  await client.shutdown();
}
```

This example records a reported event; it does not authorize an external action or independently prove that an external outcome occurred. The API calls below require a configured deployment. See [Blocklog documentation](https://github.com/blockloglabs/blocklog-docs) for integration context.

---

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

const client = new BlocklogClient({
  apiKey: 'your-api-key',
  endpoint: 'base_url',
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
// Flush pending events
await client.flush();

// Check health status
const health = await client.health();
console.log(health); // { healthy: true, queueDepth: 0, pendingEvents: 0, transportReady: true }

// Graceful shutdown
await client.shutdown();
```

## Configuration

Configuration can be provided via constructor or environment variables:

```typescript
const client = new BlocklogClient({
  apiKey: 'your-api-key',
  endpoint: 'base_url',
  batchSize: 100,
  flushInterval: 5000,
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
await client.approvals.create({ decisionId: '123', reason: 'Needs review' });
await client.approvals.approve('approval-id', 'Approved');
await client.approvals.reject('approval-id', 'Rejected');
await client.approvals.status('approval-id');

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
await client.replay.verify('replay-id');
await client.replay.replay('replay-id', { speed: 2 });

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
