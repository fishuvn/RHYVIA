export const MAX_MEDIA_REQUEST_BODY_BYTES = 16_384;

/**
 * Reads a Request body as UTF-8 text with a strict byte ceiling, enforcing both
 * an early Content-Length fast-path and a bounded ReadableStream reader so
 * chunked / HTTP/2 requests without Content-Length cannot cause unbounded buffering.
 */
export async function readBoundedTextBody(
  request: Request,
  maxBytes: number = MAX_MEDIA_REQUEST_BODY_BYTES
): Promise<{ ok: true; text: string } | { ok: false; tooLarge: boolean }> {
  const contentLengthHeader = request.headers.get('content-length');
  if (contentLengthHeader) {
    const declared = Number(contentLengthHeader);
    if (Number.isFinite(declared) && declared > maxBytes) {
      return { ok: false, tooLarge: true };
    }
  }
  if (!request.body) {
    return { ok: true, text: '' };
  }
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        try {
          await reader.cancel();
        } catch {
          // Best-effort stream cancellation
        }
        return { ok: false, tooLarge: true };
      }
      chunks.push(value);
    }
  } catch {
    return { ok: false, tooLarge: false };
  }
  const combined = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { ok: true, text: new TextDecoder('utf-8').decode(combined) };
}
