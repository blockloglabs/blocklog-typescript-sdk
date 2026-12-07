import { describe, expect, it } from 'vitest';

import { agentSession } from '../../src/context/managers';
import { getContext } from '../../src/context/vars';

describe('Agent session context', () => {
  it('isolates concurrent sessions and restores the caller context', async () => {
    const contexts = await Promise.all(['agent-a', 'agent-b'].map(agentId =>
      agentSession({ agent_id: agentId }, async (context) => {
        await Promise.resolve();
        expect(getContext()).toEqual(context);
        expect(context.agent_id).toBe(agentId);
        return context;
      }),
    ));

    expect(contexts[0].trace_id).not.toBe(contexts[1].trace_id);
    expect(contexts[0].session_id).not.toBe(contexts[1].session_id);
    expect(getContext()).toBeUndefined();
  });
});
