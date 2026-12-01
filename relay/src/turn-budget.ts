import { LIMITS } from "./limits";
import { countIssue } from "./turn";

/** One shared, persistent issuance counter across every device identity. */
export class TurnBudget {
  constructor(private readonly state: DurableObjectState) {}

  async fetch(request: Request): Promise<Response> {
    if (request.method !== "POST" || new URL(request.url).pathname !== "/issue") {
      return new Response(null, { status: 404 });
    }
    const allowed = await this.state.storage.transaction((txn) =>
      countIssue(txn, "turn:global", LIMITS.maxTurnIssuesPerDay, LIMITS.turnWindowMs, Date.now()),
    );
    return new Response(null, { status: allowed ? 204 : 429 });
  }
}
