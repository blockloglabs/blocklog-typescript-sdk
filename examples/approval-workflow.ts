import { BlocklogClient } from '../src/index';

// Run once to request the action. If a policy requires approval, the example prints an
// approval ID. After a workspace owner or admin approves it in the dashboard, run:
//   APPROVAL_ID=<id> npx tsx examples/approval-workflow.ts
const client = new BlocklogClient({
  apiKey: process.env.BLOCKLOG_API_KEY || 'your-api-key',
  endpoint: process.env.BLOCKLOG_ENDPOINT || 'https://api.blocklogsecurity.com',
});

// Both runs must send the same fields and the same idempotency key.
const action = {
  processor: 'internal_ledger',
  action_type: 'write',
  amount_minor: 1500000,
  currency: 'USD',
  idempotency_key: process.env.IDEMPOTENCY_KEY || 'approval-example-1',
  subject_reference: 'account-7',
};

async function main() {
  const approvalId = process.env.APPROVAL_ID;
  const result = await client.executionGateway.authorize(
    approvalId ? { ...action, approval_id: approvalId } : action
  );

  if (result.token) {
    console.log('Authorized. Execution:', result.execution_id);
  } else if (result.approval_id) {
    console.log('Waiting for a reviewer. Approval ID:', result.approval_id);
  } else {
    console.log('Not authorized:', result.outcome.reasons);
  }
}

main()
  .catch((error) => {
    console.error('Error:', error);
    process.exitCode = 1;
  })
  .finally(() => client.shutdown());
