import { createServer } from "node:http";
import { randomBytes } from "node:crypto";
import { desktopOrigin, maxRequestBytes, visionJob } from "../landscape/vision-contract.ts";
import { consentPage } from "./consent.ts";
import { runReview } from "./runner.ts";

export function createDesk(key?: string, run = runReview) {
  let busy = false;
  const nonces = new Map<string, number>();
  return createServer(async (req, res) => {
    res.setHeader("Content-Type", "application/json");
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Referrer-Policy", "no-referrer");
    const fail = (status: number, error: string) => {
      res.statusCode = status;
      res.end(JSON.stringify({ error }));
    };
    if (req.headers.host !== new URL(desktopOrigin).host) return fail(403, "Local access only.");
    if (req.method === "GET" && req.url === "/") {
      const nonce = randomBytes(24).toString("hex");
      for (const [n, time] of nonces) if (time < Date.now() || nonces.size >= 24) nonces.delete(n);
      nonces.set(nonce, Date.now() + 15 * 60_000);
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      res.setHeader(
        "Content-Security-Policy",
        `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; img-src data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`,
      );
      res.end(consentPage(nonce, !!key));
      return;
    }
    if (req.method !== "POST" || req.url !== "/review") return fail(404, "Unknown review path.");
    const token = req.headers["x-review"];
    if (
      req.headers.origin !== desktopOrigin ||
      typeof token !== "string" ||
      (nonces.get(token) ?? 0) < Date.now()
    )
      return fail(403, "Reopen the review from the planner.");
    if (req.headers["content-type"] !== "application/json") return fail(415, "Choose an exported job.");
    if (Number(req.headers["content-length"]) > maxRequestBytes) return fail(413, "Job too large.");
    if (busy) return fail(409, "A review is still running. Retry when it finishes.");
    busy = true;
    const abort = new AbortController();
    res.on("close", () => {
      if (!res.writableFinished) abort.abort();
    });
    const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(180000)]);
    try {
      const bytes: Buffer[] = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > maxRequestBytes) return fail(413, "Job too large.");
        bytes.push(chunk);
      }
      const parsed = visionJob.safeParse(JSON.parse(Buffer.concat(bytes).toString("utf8")));
      if (!parsed.success) return fail(400, "The prepared grid or evidence is invalid.");
      const result = await run(parsed.data, signal, key);
      nonces.delete(token);
      res.end(JSON.stringify(result));
    } catch (e) {
      if (e instanceof SyntaxError) return fail(400, "Invalid review format.");
      if (signal.aborted) return fail(504, "The review timed out or was canceled.");
      const message =
        e instanceof Error && /^(Codex |Install Codex|OpenAI API|The model )/.test(e.message)
          ? e.message
          : "The review failed. Check the account and retry.";
      fail(502, message);
    } finally {
      busy = false;
    }
  });
}
