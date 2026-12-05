# Daypair

Daypair is a two-person activity tracker with shared daily history, a timeline, and individual activity editing. Each person chooses a display name when creating or joining the workspace.

## Deploy on Cloudflare Workers and D1

Use a Cloudflare account on the Workers Free plan. D1 usage is subject to the plan's limits. This deployment runs independently of ChatGPT.

1. Run `npx wrangler login`.
2. Run `npx wrangler d1 create daypair`.
3. Replace `REPLACE_WITH_YOUR_DATABASE_ID` in `wrangler.toml` with the database ID Wrangler returns.
4. Run `npx wrangler d1 migrations apply daypair --remote`.
5. Run `npx wrangler deploy` and open the URL Wrangler prints.

## Join a workspace

1. Enter your name and create the workspace. Save your private recovery key.
2. Copy the one-use invite link and share it with your friend.
3. Your friend opens the link, enters their own name, and saves their own recovery key.
4. Use the recovery key to open the workspace on another device. Anyone with the key can act as that user, so keep it private.

The D1 database stores hashed account keys and the two participants' logs. A new deployment starts with an empty database. Logs from the original ChatGPT Site stay in its original database.
