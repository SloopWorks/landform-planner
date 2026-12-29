import type { ExecutionContext } from "@cloudflare/workers-types";
import type { Bindings } from "./platform/http.ts";

export interface Env extends Bindings {
  ASSETS: { fetch(request: Request): Promise<Response> };
  RASTER_RATE?: Bindings["WRITE_RATE"];
  GEOCODER_RATE?: Bindings["WRITE_RATE"];
  ADDRESS_SEARCH?: string;
}

export type Context = Pick<ExecutionContext, "waitUntil">;

// Worker extensions to the standard WebWorker APIs used by these handlers.
declare global {
  interface CacheStorage {
    readonly default: Cache;
  }
  const FixedLengthStream: new (length: number) => {
    readable: ReadableStream<Uint8Array>;
    writable: WritableStream<Uint8Array>;
  };
}
