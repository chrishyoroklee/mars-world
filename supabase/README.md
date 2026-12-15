# Supabase

The database behind the public copy of Red Foothold: the shared rankings, each pilot's profile, and their run in progress.

- `migrations/` is the whole schema. Apply it to a project with `npx supabase db push`, or paste the SQL into the dashboard's SQL Editor.
- `config.jsonc` is the Supabase CLI's local settings. Anonymous sign-ins are switched on there, as the game needs them.

Nothing secret lives here. Local CLI state (`.temp/`) and env files are ignored by `.gitignore`.
See "The Supabase back end" in the top-level README for how the game uses it.
