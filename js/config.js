/* Deploy-time config. Leave apiBase empty to use the free Supabase path.
   Portable Node API (local or a later Taiwan VPS): set apiBase, e.g. "http://127.0.0.1:8787".
   If apiBase is set, it wins over the Supabase path. Never put the service_role key here.
   The anon key is a public client key.
*/
window.TKB_CONFIG = window.TKB_CONFIG || {
  apiBase: "",
  supabaseUrl: "https://husewqguvmiojyhxhtti.supabase.co",
  supabaseAnonKey: "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Imh1c2V3cWd1dm1pb2p5aHhodHRpIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTY0NTk0OTMsImV4cCI6MjExMjAzNTQ5M30.YQTSW77OqrTqOQ_NWtzqGAYxk0--EdFaCy8XqsBJKhw"
};
