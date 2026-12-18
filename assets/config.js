// Public values only. The anon key is meant to ship in clients; RLS and
// require_admin() protect the data.
const IS_LOCAL = ['localhost', '127.0.0.1'].includes(location.hostname);
window.SPEEDY_CONFIG = {
  supabaseUrl: IS_LOCAL ? 'http://127.0.0.1:54421' : 'https://ubfeozcqtghaevecasyh.supabase.co',
  // Local key is the Supabase CLI's fixed demo key.
  supabaseAnonKey: IS_LOCAL
    ? 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6ImFub24iLCJleHAiOjE5ODM4MTI5OTZ9.CRXP1A7WOeoJeXxjNni43kdQwgnWNReilDMblYTn_I0'
    : 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InViZmVvemNxdGdoYWV2ZWNhc3loIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODc0ODkxNTgsImV4cCI6MjEwMzA2NTE1OH0.5zb071tqSWa6fg3yhagFLZFhwVyhhyFYFNMvcDzqm6w',
  supportEmail: 'support@speedymart.in',
  // The admin site's own address. Invite and reset emails link back here.
  adminSiteUrl: window.location.origin + window.location.pathname,
  // Turn on after the Google provider is set up in Supabase Auth (see README).
  googleSignIn: false,
  // "SpeedyMart Admin Web" key from Google Cloud project speedy-mart-8469c: Maps JavaScript API
  // only, restricted to this site's address. Public by design (it ships in the page). Empty: the
  // route map uses OpenStreetMap instead.
  googleMapsKey: 'AIzaSyB9e6FMALsHuRHf6G79HxOVpN4orPDNwnE',
};
