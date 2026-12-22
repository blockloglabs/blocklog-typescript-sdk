import { z } from "zod";

const record = z.record(z.string(), z.unknown());
const collection = z.enum(["deployments", "runs", "workers", "incidents"]);
const transition = z.enum(["evaluate", "approve", "rollback", "shadow", "canary", "expand", "promote"]);
const control = z.enum(["pause", "resume", "cancel", "retry"]);
const uuid = z.guid();

export class ManagedOperatorError extends Error {
  constructor(readonly status: number) {
    super("Managed runtime HTTP " + status);
  }
}

/** Server-side only. Never share credentials with a runtime agent or browser. */
export class ManagedOperator {
  readonly #base: string;
  readonly #token: string;

  constructor(origin: string, sessionToken: string) {
    const url = new URL(origin);
    const local =
      url.protocol === "http:" && ["127.0.0.1", "[::1]"].includes(url.hostname);
    if ((!local && url.protocol !== "https:") || url.href !== url.origin + "/")
      throw new Error("Expected an HTTPS origin or loopback address");
    if (!sessionToken || /\s/.test(sessionToken))
      throw new Error("Expected an operator session");
    this.#base = url.origin + "/api/v1/";
    this.#token = sessionToken;
  }

  async #send(path: string, post = false, body?: unknown) {
    const result = await fetch(this.#base + (path.split("/")[0] === "runbooks" ? "operations/" : "managed/") + path, {
      method: post ? "POST" : "GET",
      redirect: "error",
      credentials: "omit",
      signal: AbortSignal.timeout(90000),
      cache: "no-store",
      headers: {
        Authorization: "Bearer " + this.#token,
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      body: JSON.stringify(body),
    });
    if (!result.ok) throw new ManagedOperatorError(result.status);
    return result.json() as Promise<unknown>;
  }

  async list(name: z.infer<typeof collection>, limit = 50, offset = 0) {
    if (
      !Number.isSafeInteger(limit) ||
      !Number.isSafeInteger(offset) ||
      limit < 1 ||
      limit > 100 ||
      offset < 0
    )
      throw new Error("Invalid page");
    return record
      .array()
      .parse(
        await this.#send(
          collection.parse(name) + "?limit=" + limit + "&offset=" + offset,
        ),
      );
  }
  async registerRunbook(spec: Record<string, unknown>) {
    return record.parse(await this.#send("runbooks", true, spec));
  }
  async runbookDecision(name: string, revision: number, event: string, action: "preview"|"approve"|"withdraw"|"execute"|"stop"|"compensate"|"reconcile") {
    z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,62}$/).parse(name);
    z.number().int().positive().parse(revision);
    uuid.parse(event);
    z.enum(["preview","approve","withdraw","execute","stop","compensate","reconcile"]).parse(action);
    return record.parse(await this.#send("runbooks/"+name+"/decision", true, {event, revision, action}));
  }
  async create(spec: Record<string, unknown>) {
    return record.parse(await this.#send("deployments", true, spec));
  }
  async transition(id: string, action: z.infer<typeof transition>) {
    return record.parse(
      await this.#send(
        "deployments/" + uuid.parse(id) + "/" + transition.parse(action),
        true,
      ),
    );
  }
  async incidentDecision(id: string, event: string, decision: "approve" | "withdraw" | "execute") {
    const action = z.enum(["approve", "withdraw", "execute"]).parse(decision);
    return record.parse(
      await this.#send(`incidents/${uuid.parse(id)}/${uuid.parse(event)}/${action}`, true),
    );
  }
  async drain(id: string) {
    return record.parse(
      await this.#send("workers/" + uuid.parse(id) + "/drain", true),
    );
  }
  async start(
    deployment_id: string,
    idempotency_key: string,
    input: number,
    delay_seconds = 0,
  ) {
    return record.parse(
      await this.#send("runs", true, {
        deployment_id,
        idempotency_key,
        input,
        delay_seconds,
      }),
    );
  }
  async run(id: string) {
    return record.parse(await this.#send("runs/" + uuid.parse(id)));
  }
  async evidence(id: string) {
    return record.parse(
      await this.#send("runs/" + uuid.parse(id) + "/evidence"),
    );
  }

  async releaseEvidence(id: string) {
    return record.parse(
      await this.#send("deployments/" + uuid.parse(id) + "/evidence"),
    );
  }
  async control(id: string, action: z.infer<typeof control>) {
    return record.parse(
      await this.#send(
        "runs/" + uuid.parse(id) + "/" + control.parse(action),
        true,
      ),
    );
  }
  async signal(id: string, step_id: string, event_id: string, value: number) {
    return record.parse(
      await this.#send("runs/" + uuid.parse(id) + "/signal", true, {
        step_id,
        event_id,
        value,
      }),
    );
  }
}
