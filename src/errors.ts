/** Error raised when the Doklado API answers with a non-2xx status or `success: false`. */
export class DokladoApiError extends Error {
  readonly status: number;
  readonly method: string;
  readonly path: string;
  readonly code: string | undefined;
  readonly reason: string | undefined;
  /** Parsed response body (JSON object) or raw text, if any. */
  readonly body: unknown;

  constructor(
    message: string,
    init: {
      status: number;
      method: string;
      path: string;
      code?: string;
      reason?: string;
      body?: unknown;
    },
  ) {
    super(message);
    this.name = "DokladoApiError";
    this.status = init.status;
    this.method = init.method;
    this.path = init.path;
    this.code = init.code;
    this.reason = init.reason;
    this.body = init.body;
  }
}

/** Error raised when credentials or configuration are missing or invalid. */
export class DokladoConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DokladoConfigError";
  }
}

export interface DokladoErrorDetails {
  code?: string;
  reason?: string;
  message?: string;
}

/** Extracts code, reason and a human-readable message from a Doklado error body. */
export function extractDokladoError(body: unknown): DokladoErrorDetails {
  if (typeof body === "string") {
    const trimmed = body.trim();
    return trimmed ? { message: trimmed } : {};
  }
  if (!body || typeof body !== "object") return {};
  const b = body as Record<string, unknown>;
  const details: DokladoErrorDetails = {};
  if (typeof b.code === "string" && b.code.trim()) details.code = b.code;
  if (typeof b.message === "string" && b.message.trim()) details.message = b.message;

  const data = b.data;
  if (data && typeof data === "object" && !Array.isArray(data)) {
    const d = data as Record<string, unknown>;
    if (typeof d.reason === "string" && d.reason.trim()) details.reason = d.reason;
    if (!details.message && typeof d.message === "string" && d.message.trim()) details.message = d.message;
  }
  if (!details.message && typeof b.error === "string" && b.error.trim()) details.message = b.error;
  return details;
}
