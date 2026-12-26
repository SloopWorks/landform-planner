import { createDesk } from "./server.ts";
import { desktopOrigin, productionOrigin } from "../landscape/vision-contract.ts";
const api = process.argv.includes("--api");
if (api && !process.env.OPENAI_API_KEY)
  throw Error("Set OPENAI_API_KEY for the optional API mode or run without --api for Codex.");
const server = createDesk(api ? process.env.OPENAI_API_KEY : undefined);
server.on("error", (e) => {
  console.error(
    (e as NodeJS.ErrnoException).code === "EADDRINUSE"
      ? "Port 8796 is in use. Close the previous local reviewer before restarting."
      : e.message,
  );
  process.exitCode = 1;
});
server.listen(Number(new URL(desktopOrigin).port), "127.0.0.1", () => {
  console.log(
    `Landform review is ready on ${desktopOrigin} (${api ? "API billing" : "Codex account"}).\nOpen ${productionOrigin}/#online. Keep this window open. Press Ctrl+C to stop.`,
  );
});
// Closing loopback connections aborts outstanding tasks and lets the CLI
// runner finish removing temporary images before Node exits.
function shutdown() {
  server.close();
  server.closeAllConnections();
}
process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
