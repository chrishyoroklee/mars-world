// Where the hosted copy of the game keeps pilots, saved runs and the shared rankings.
//
// Both values are public by design. The key only lets a browser act as one signed-in player, and the
// database's own rules (supabase/migrations) decide what that player may read and write.
// Leave `url` empty to keep everything in the browser.
export const SUPABASE = {
  url: 'https://mgjnmwhygxglrgolzskb.supabase.co',
  key: 'sb_publishable_Hb0yqxzpgufLZGNIUpXTRg_dX9mBuQz',
  // The client library: one pinned build kept in this repository, loaded only when the hosted back end is used.
  client: './vendor/supabase-js-2.120.1.mjs',
};
