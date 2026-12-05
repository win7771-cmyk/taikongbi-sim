/* Deploy-time config. Leave these empty to keep the page as a local demo only.
   Free Supabase path (no always-on Node host): set supabaseUrl + supabaseAnonKey.
   Portable Node API (local or a later Taiwan VPS): set apiBase, e.g. "http://127.0.0.1:8787".
   If apiBase is set, it wins over the Supabase path. You can also pass ?api= or
   ?supabaseUrl=&supabaseAnonKey= when previewing. Never put the service_role key here.
*/
window.TKB_CONFIG = window.TKB_CONFIG || {
  apiBase: "",
  supabaseUrl: "",
  supabaseAnonKey: ""
};
