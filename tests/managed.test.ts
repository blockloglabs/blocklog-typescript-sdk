import { afterEach, expect, test, vi } from "vitest";
import { ManagedOperator } from "../src/api/managed";

afterEach(() => vi.unstubAllGlobals());
test("operator authentication, paths and failure handling", async () => {
  const id = "fb128210-eed2-4c86-856d-379dd7842351";
  const send = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ id }))
    .mockResolvedValueOnce(new Response(null, { status: 503 }));
  vi.stubGlobal("fetch", send);
  expect(() => new ManagedOperator("http://example.org", "operator")).toThrow();
  const client = new ManagedOperator("https://example.org", "operator");
  await expect(client.control(id, "../bad" as never)).rejects.toThrow();
  expect(await client.signal(id, "approval", "signal_123", 42)).toEqual({ id });
  expect(send).toHaveBeenCalledWith(
    "https://example.org/api/v1/managed/runs/" + id + "/signal",
    expect.objectContaining({
      redirect: "error",
      credentials: "omit",
      method: "POST",
      headers: {
        Authorization: "Bearer operator",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        step_id: "approval",
        event_id: "signal_123",
        value: 42,
      }),
    }),
  );
  await expect(client.run(id)).rejects.toMatchObject({ status: 503 });
  expect(send).toHaveBeenCalledTimes(2);
});

test("binds withdrawal to a release and signed event", async () => {
  const id = "fb128210-eed2-4c86-856d-379dd7842351";
  const event = "ab128210-eed2-4c86-856d-379dd7842352";
  const send = vi.fn().mockResolvedValueOnce(Response.json({ id }));
  vi.stubGlobal("fetch", send);
  const client = new ManagedOperator("https://example.org", "operator");
  await expect(client.incidentDecision(id, event, "../execute" as never)).rejects.toThrow();
  await client.incidentDecision(id, event, "withdraw");
  expect(send).toHaveBeenCalledTimes(1);
  expect(send).toHaveBeenCalledWith(
    `https://example.org/api/v1/managed/incidents/${id}/${event}/withdraw`,
    expect.objectContaining({ method: "POST", redirect: "error" }),
  );
});

test("binds a runbook decision to its current event", async () => {
  const event = "ab128210-eed2-4c86-856d-379dd7842352";
  const send = vi.fn().mockResolvedValueOnce(Response.json({}));
  vi.stubGlobal("fetch", send);
  const client = new ManagedOperator("https://example.org", "operator");
  await expect(client.runbookDecision("../test", 1, event, "execute")).rejects.toThrow();
  await client.runbookDecision("test", 1, event, "preview");
  expect(send).toHaveBeenCalledWith("https://example.org/api/v1/operations/runbooks/test/decision",
    expect.objectContaining({method:"POST",body:JSON.stringify({event,revision:1,action:"preview"})}));
});
