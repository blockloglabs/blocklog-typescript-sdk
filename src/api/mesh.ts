import { z } from "zod";

const record = z.record(z.string(), z.unknown());
const uuid = z.guid();

export class MeshClientError extends Error {
  constructor(readonly status: number) {
    super("Agent Mesh HTTP " + status);
  }
}

/** Server-side only. Never share credentials with a runtime agent or browser. */
export class MeshClient {
  readonly #base: string;
  readonly #token: string;

  constructor(origin: string, agentKey: string) {
    const url = new URL(origin);
    const local =
      url.protocol === "http:" && ["127.0.0.1", "[::1]"].includes(url.hostname);
    if ((!local && url.protocol !== "https:") || url.href !== url.origin + "/")
      throw new Error("Expected an HTTPS origin or loopback address");
    if (!agentKey.startsWith("bl_") || /\s/.test(agentKey))
      throw new Error("Expected an agent API key");
    this.#base = url.origin + "/api/v1/mesh/";
    this.#token = agentKey;
  }

  async #send(path: string, post = false, body?: unknown) {
    const result = await fetch(this.#base + path, {
      method: post ? "POST" : "GET",
      redirect: "error",
      credentials: "omit",
      signal: AbortSignal.timeout(90000),
      cache: "no-store",
      headers: {
        "X-API-Key": this.#token,
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      body: JSON.stringify(body),
    });
    if (!result.ok) throw new MeshClientError(result.status);
    return result.json() as Promise<unknown>;
  }

  async register(body: Record<string, unknown>) {
    return record.parse(await this.#send(`agents`, true, body));
  }
  async capability(id: string, body: Record<string, unknown>) {
    return record.parse(await this.#send(`agents/${uuid.parse(id)}/capabilities`, true, body));
  }
  async endpoint(id: string, body: Record<string, unknown>) {
    return record.parse(await this.#send(`agents/${uuid.parse(id)}/endpoints`, true, body));
  }
  async heartbeat(id: string, body: Record<string, unknown>) {
    return record.parse(await this.#send(`agents/${uuid.parse(id)}/heartbeat`, true, body));
  }
  async message(body: Record<string, unknown>) {
    return record.parse(await this.#send(`messages`, true, body));
  }
  async acknowledge(id: string) {
    return record.parse(await this.#send(`messages/${uuid.parse(id)}/ack`, true));
  }
  async delegate(body: Record<string, unknown>) {
    return record.parse(await this.#send(`delegations`, true, body));
  }
  async task(id: string) {
    return record.parse(await this.#send(`tasks/${uuid.parse(id)}`));
  }
  async cancel(id: string) {
    return record.parse(await this.#send(`tasks/${uuid.parse(id)}/cancel`, true));
  }
  async evidence(id: string) {
    return record.parse(await this.#send(`evidence?task_id=${uuid.parse(id)}`));
  }
  async grant(body: Record<string, unknown>) {
    return record.parse(await this.#send(`context/grants`, true, body));
  }
  async context(id: string) {
    return record.parse(await this.#send(`context/grants/${uuid.parse(id)}`));
  }
  async messages(id: string) {
    return record.parse(await this.#send(`conversations/${uuid.parse(id)}/messages`));
  }
  async discover(capability: string, version?: string) {
    const filter = version === undefined ? "" : "&capability_version=" + encodeURIComponent(version);
    return record.parse(await this.#send(`discovery?capability=${encodeURIComponent(capability)}${filter}`));
  }
}
