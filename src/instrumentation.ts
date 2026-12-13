/**
 * Next.js Server Lifecycle Instrumentation
 * On persistent hosts like Render, this runs once when the server boots.
 * It establishes the background reconciliation loop to auto-sweep and forward payouts.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    console.log("[VeilX] Server initialized in request-driven mode (Render Basic compatible).");

    // Pre-warm Rust WASM engine and enforce MongoDB unique indexes asynchronously on boot
    Promise.allSettled([
      import("@/lib/escrow/ufvk-watcher")
        .then((m) => m.getWasmEngine())
        .catch((err) => console.warn("[VeilX Boot] WASM pre-warm skipped:", err?.message || err)),
      import("@/lib/mongodb")
        .then((m) => m.ensureDatabaseIndexes())
        .catch((err) => console.warn("[VeilX Boot] Index check skipped:", err?.message || err)),
    ]).catch(() => {});
  }
}
