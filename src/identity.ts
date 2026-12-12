export interface CoordinatorIdentity {
  handle: string;
  runId: string;
  sessionId?: string;
  model: "gpt-6-luna";
}

export type IdentityResult =
  | { ok: true; identity: CoordinatorIdentity }
  | { ok: false; error: string };

export function validateCoordinatorIdentity(
  handle: string,
  runId: string,
): IdentityResult {
  if (!/^orca_session_id:[a-zA-Z0-9-]+$/.test(handle)) {
    return { ok: false, error: "Relay handle must be an orca_session_id handle" };
  }
  if (!/^run_[a-zA-Z0-9]+$/.test(runId)) {
    return { ok: false, error: "Invalid Run ID" };
  }
  return {
    ok: true,
    identity: {
      handle,
      runId,
      sessionId: handle.slice("orca_session_id:".length),
      model: "gpt-6-luna",
    },
  };
}
