export const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-service-key, x-bot-user",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};

export function json(status, body, extra) {
  return new Response(JSON.stringify(body), {
    status,
    headers: Object.assign({ "Content-Type": "application/json; charset=utf-8" }, CORS, extra || {}),
  });
}
