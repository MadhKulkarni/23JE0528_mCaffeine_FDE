export default {
  async fetch(request, env) {
    if (new URL(request.url).pathname === "/health") {
      try {
        await env.DB.prepare("SELECT 1").first();
        return Response.json({ status: "ok", database: "reachable" });
      } catch (error) {
        console.error(JSON.stringify({ timestamp: new Date().toISOString(), message: error.message }));
        return Response.json({ status: "unavailable", database: "unreachable" }, { status: 503 });
      }
    }
    return new Response("PEP Purchase Order Desk");
  },
};
