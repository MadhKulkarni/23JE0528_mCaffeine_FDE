export class HttpError extends Error {
  constructor(status, message, details = {}) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

export function json(data, status = 200, headers = {}) {
  return Response.json(data, {
    status,
    headers: { "Cache-Control": "no-store", ...headers },
  });
}

export async function bytesFrom(request, limit, tooLarge) {
  const length = Number(request.headers.get("Content-Length") ?? 0);
  if (length > limit) throw new HttpError(413, tooLarge);
  if (!request.body) return new Uint8Array();
  const reader = request.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) {
        await reader.cancel();
        throw new HttpError(413, tooLarge);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const body = new Uint8Array(size);
  let offset = 0;
  for (const part of chunks) {
    body.set(part, offset);
    offset += part.byteLength;
  }
  return body;
}

export async function readJson(request, limit = 512 * 1024) {
  if (request.headers.get("Content-Type")?.split(";")[0].trim() !== "application/json") {
    throw new HttpError(415, "Send the form as JSON.");
  }
  const bytes = await bytesFrom(request, limit, "The submitted form is too large.");
  try {
    const value = JSON.parse(new TextDecoder().decode(bytes));
    if (value && typeof value === "object" && !Array.isArray(value)) return value;
  } catch {
    // Malformed or incomplete JSON is a client error.
  }
  throw new HttpError(400, "The submitted form could not be read.");
}

export function assertSameOrigin(request) {
  if (["GET", "HEAD"].includes(request.method)) return;
  const origin = request.headers.get("Origin");
  if ((origin && origin !== new URL(request.url).origin)
    || request.headers.get("Sec-Fetch-Site") === "cross-site") {
    throw new HttpError(403, "This request must come from the purchase order desk.");
  }
}

export function logError(requestId, event, error, details = {}) {
  console.error(JSON.stringify({
    timestamp: new Date().toISOString(), requestId, event,
    error: error instanceof Error ? error.message.slice(0, 500) : String(error).slice(0, 500),
    ...details,
  }));
}
