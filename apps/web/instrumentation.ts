// Next.js calls register() once per server process at startup.
export async function register() {
  // Node runtime only: the Langfuse exporter uses Node APIs (not the Edge runtime).
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { initTracing } = await import("@sa/llm");
    initTracing("web");
  }
}
