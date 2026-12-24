# Approvals Guide

A policy can require a person to approve an action before an agent performs it.
The execution gateway enforces this: until a reviewer approves, the agent gets no
execution token.

## How approval works

1. The agent calls `executionGateway.authorize`. If the policy requires approval, the
   response has an `approval_id` and no `token`.
2. A workspace owner or admin reviews the request in the Blocklog dashboard and
   approves it with a passkey, or rejects it.
3. The agent sends the same action again, with the same `idempotency_key` and the
   `approval_id`. It receives the token once the request is approved.

```typescript
const action = {
  processor: 'internal_ledger',
  action_type: 'write',
  amount_minor: 1500000,
  currency: 'USD',
  idempotency_key: 'trade-42',
  subject_reference: 'account-7',
};

const first = await client.executionGateway.authorize(action);

if (first.token) {
  // The policy allowed the action without a reviewer.
} else if (first.approval_id) {
  // A person must decide. Store the ID and stop: do not perform the action.
  await saveForLater(action, first.approval_id);
}

// After the reviewer approves, send the same action with the approval ID.
const resumed = await client.executionGateway.authorize({
  ...action,
  approval_id: approvalId,
});
```

An agent cannot approve its own request. Approval needs a WebAuthn response from the
reviewer's registered passkey.

## API methods

| Method | Who can call it | Notes |
|--------|-----------------|-------|
| `approvals.create({ executionId, reason, reviewer })` | Agent API key | Requests approval for an execution that is waiting for one. Returns the open request if there is one. `executionId` is the execution's UUID. |
| `approvals.escalate({ approval_id, current_reviewer, escalation_target, escalation_reason })` | Agent API key | Reassigns an open request. The target must be the email or ID of an active workspace owner or admin. |
| `approvals.auditTrail()` | Agent API key | Lists approval events. |
| `approvals.status(id)` | Workspace member | Returns `PENDING`, `APPROVED` or `REJECTED` in `status`. |
| `approvals.reject(id, { reason })` | Workspace member | Rejects an open request. |
| `approvals.approve(id, { auth_response })` | Owner or admin | Needs the passkey response. Use the dashboard. |

"Workspace member" methods need a user access token, not an agent API key.

`authorize` creates the approval request itself, so most agents never call
`approvals.create`.

## Troubleshooting

- **422 from `approvals.create`**: `executionId` is missing.
- **409 from `approvals.create`**: the execution is not waiting for approval.
- **409 from `approvals.escalate`**: a reviewer already decided the request.
- **409 from `authorize` with an `approval_id`**: the request is not approved yet, was
  rejected, or the action fields differ from the first call.

## Related Guides

- [Decision Recording](decisions.md) - Record decision points
- [Agent Tracing](agents.md) - Trace agent executions
- [Incidents Guide](incidents.md) - Incident management
