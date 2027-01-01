export const commonHeaders = {
  "cache-control": "no-store",
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "Authorization, Content-Type, MCP-Protocol-Version, Mcp-Method, Mcp-Name, Mcp-Session-Id, Last-Event-ID, Accept",
  "access-control-allow-methods": "GET, HEAD, POST, OPTIONS",
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff"
};
export const roomIdPattern = /^[a-f0-9]{24}$/;
export const keyPattern = /^[a-f0-9]{48}$/;
export const notationPattern = /^[A-K](?:[1-9]|10|11)>[A-K](?:[1-9]|10|11)$/;
const encode = new TextEncoder();
const hex = bytes => Array.from(bytes, n => n.toString(16).padStart(2, "0")).join("");
export const randomHex = n => hex(crypto.getRandomValues(new Uint8Array(n)));
export const hash = async value => hex(new Uint8Array(await crypto.subtle.digest("SHA-256", encode.encode(value))));
export const asJson = (data, status = 200) => new Response(JSON.stringify(data), {status, headers: {...commonHeaders, "content-type": "application/json; charset=utf-8"}});
export class GameError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
export async function smallJson(request,limit=8192) {
  const reader = request.body?.getReader();
  if (!reader) return {};
  const decoder = new TextDecoder();
  let total = 0, text = "";
  while (true) {
    const part = await reader.read();
    if (part.done) break;
    total += part.value.byteLength;
    if (total > limit) { await reader.cancel(); throw new GameError(413, "Request is too large."); }
    text += decoder.decode(part.value, {stream:true});
  }
  text += decoder.decode();
  if (!text) return {};
  try {
    const data = JSON.parse(text);
    if (data && typeof data === "object" && !Array.isArray(data)) return data;
  } catch {}
  throw new GameError(400, "Expected a JSON object.");
}
