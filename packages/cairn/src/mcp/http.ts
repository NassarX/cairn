import { createHash, timingSafeEqual } from "node:crypto";
import { createServer as createHttpServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { createServer } from "./server.ts";

const MIN_TOKEN = 32;
const HEADERS_TIMEOUT = 5_000;
const REQUEST_TIMEOUT = 10_000;
const TIMEOUT_CHECK = 1_000;

const digest = (s: string): Buffer => createHash("sha256").update(s).digest();

const log = (what: string, e: unknown): void => {
  process.stderr.write(`cairn mcp: ${what}: ${e instanceof Error ? e.message : String(e)}\n`);
};

function refuse(res: ServerResponse, status: number, message: string, code = -32000): void {
  res.writeHead(status, {
    "Content-Type": "application/json",
    Connection: "close",
    ...(status === 405 ? { Allow: "POST" } : {}),
  });
  res.end(JSON.stringify({ jsonrpc: "2.0", error: { code, message }, id: null }));
}

async function handle(
  store: () => Promise<string>,
  expected: Buffer,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  if (!timingSafeEqual(digest(req.headers.authorization ?? ""), expected)) return refuse(res, 401, "unauthorized");
  if (req.url?.split("?")[0] !== "/mcp") return refuse(res, 404, "not found");
  if (req.method !== "POST") return refuse(res, 405, "method not allowed");
  const server = createServer(store);
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  transport.onerror = (e) => log("transport error", e);
  res.once("close", () => void server.close().catch((e: unknown) => log("close failed", e)));
  await server.connect(transport);
  await transport.handleRequest(req, res);
}

export async function serveHttp(store: () => Promise<string>, opts: { port: number; token: string }): Promise<Server> {
  if (opts.token.length < MIN_TOKEN)
    throw new Error(`the HTTP token (CAIRN_MCP_TOKEN) must be at least ${MIN_TOKEN} characters`);
  if (/\s/.test(opts.token)) throw new Error("the HTTP token (CAIRN_MCP_TOKEN) must not contain whitespace");
  const expected = digest(`Bearer ${opts.token}`);
  const limits = {
    headersTimeout: HEADERS_TIMEOUT,
    requestTimeout: REQUEST_TIMEOUT,
    connectionsCheckingInterval: TIMEOUT_CHECK,
  };
  const http = createHttpServer(limits, (req, res) => {
    handle(store, expected, req, res).catch((e: unknown) => {
      log("request failed", e);
      if (res.headersSent) res.destroy();
      else refuse(res, 500, "internal error", -32603);
    });
  });
  http.on("connection", (socket) => {
    socket.on("error", (e: NodeJS.ErrnoException) => log("dropped a connection", e.code ?? e));
  });
  await new Promise<void>((resolve, reject) => {
    http.once("error", reject);
    http.listen(opts.port, "0.0.0.0", () => {
      http.off("error", reject);
      resolve();
    });
  });
  return http;
}
