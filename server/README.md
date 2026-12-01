# I Have a Game Idea: Pro server

A Supabase Edge Function plus two database tables. It checks the user's sign-in, counts their monthly runs, and passes their requests to Claude with your Anthropic key.

| Route | What it does |
|---|---|
| `GET /pro/usage` | This month's usage meters for the plugin's settings |
| `POST /pro/start` | Counts a new interview (`interview`) or Deepen / Update idea run (`ai_run`) and returns its `run_id`, or refuses when the limit is reached |
| `POST /pro/chat` | One Claude request. Interviews must carry a `run_id` from `/start`; summaries don't |
| `POST /pro/checkout` | A Stripe payment link for `monthly` or `yearly` |
| `POST /pro/portal` | A Stripe link to manage, switch or cancel the subscription |
| `POST /stripe-webhook` | Called by Stripe (a separate function). Keeps `pro_subscriptions` up to date |

The server picks the model (Claude Sonnet 5.5 for interviews, Claude Haiku 5.5 for summaries), caches the prompt and conversation, and caps output tokens. Game content is passed straight through and never stored or logged. Logs hold only the user ID, task, status and token counts.

There are no secrets in these files, so this folder is safe in a public repo.

## Files

```
server/
  supabase/
    migrations/20261127000000_pro.sql   tables, security rules, start_pro_run()
    functions/pro/index.ts              the HTTP routes
    functions/pro/logic.ts              limits, periods, request checks (tested)
  test/logic.test.ts
```

## Set it up (about 15 minutes)

1. **Install the Supabase CLI**

   ```bash
   brew install supabase/tap/supabase
   ```

2. **Initialize and link** (from this `server` folder). `init` only adds `supabase/config.toml`; it leaves the function and migration alone.

   ```bash
   cd server
   supabase init
   supabase login
   supabase link --project-ref kigbjqunjqhiiblnlkof
   ```

3. **Create the tables** in your live project. `--remote` matters: without it, newer versions of the CLI push to a local test database, which needs Docker.

   ```bash
   supabase db push --remote
   ```

   It lists the `pro` migration and asks you to confirm. Type `Y`.

4. **Add your Anthropic key.** Make a separate key in the Anthropic Console just for Pro, and set a monthly spend limit on it.

   ```bash
   supabase secrets set ANTHROPIC_API_KEY=sk-ant-...
   ```

5. **Deploy the function.** `--no-verify-jwt` is needed because the function checks sign-in tokens itself.

   ```bash
   supabase functions deploy pro --no-verify-jwt
   ```

6. **Make yourself Pro to test.** Sign in once from the plugin first (that creates your user), then run this in the Supabase dashboard's SQL Editor:

   ```sql
   insert into public.pro_subscriptions (user_id, status)
   select id, 'active' from auth.users where email = 'you@example.com'
   on conflict (user_id) do update set status = 'active';
   ```

   With no billing dates set, your usage resets on the 1st of each month. Stripe will fill in real billing dates later.

7. **Test in the plugin.** Select Pro in the settings (you should see your meters at 0 of 10 and 0 of 40), start a new idea, and watch the meters count it.

## Change the limits

The defaults are 4 new game interviews and 20 Deepen or Update idea runs a month. To change them, without touching the plugin:

```bash
supabase secrets set PRO_INTERVIEWS_PER_MONTH=6 PRO_AI_RUNS_PER_MONTH=30
```

New requests use the new numbers. If they don't show up, run the deploy command again. Then update the pricing card, FAQ and Docs on the website.

## Watch costs

In the Supabase dashboard, open Edge Functions, then `pro`, then Logs. Each Claude request logs its input, cached and output token counts, so you can see what a real interview costs. The Anthropic Console shows the same in its usage page.

## Run the tests

```bash
npx tsx --test test/*.test.ts
```

## Payments (Stripe)

Do this in Stripe's **Test mode** first, then repeat with live keys.

1. In Stripe, create the product "I Have a Game Idea Pro" with two recurring prices: **$9.99 monthly** and **$96 yearly**. Turn on the **customer portal** (cancel, switch plans, update card).

2. **Database and functions:**

   ```bash
   supabase db push --remote
   supabase functions deploy pro --no-verify-jwt
   supabase functions deploy stripe-webhook --no-verify-jwt
   ```

3. **Webhook:** in Stripe, open Developers, then Webhooks, and add an endpoint:
   - URL: `https://kigbjqunjqhiiblnlkof.supabase.co/functions/v1/stripe-webhook`
   - Events: `checkout.session.completed`, `customer.subscription.created`, `customer.subscription.updated`, `customer.subscription.deleted`

   Copy its **signing secret** (`whsec_...`).

4. **Secrets** (one command; use your own values):

   ```bash
   supabase secrets set \
     STRIPE_SECRET_KEY=sk_test_... \
     STRIPE_WEBHOOK_SECRET=whsec_... \
     STRIPE_PRICE_MONTHLY=price_... \
     STRIPE_PRICE_YEARLY=price_... \
     SITE_URL=https://www.ihaveagameidea.com
   ```

   `SITE_URL` is your website. After paying, Stripe sends people to `SITE_URL/pro/welcome/`, which links back to Obsidian.

5. **Test:** sign in to Pro in the plugin, choose a plan, and pay with Stripe's test card `4242 4242 4242 4242` (any future date, any CVC). Back in Obsidian, the settings should show your plan and meters. Then try **Manage subscription**: switch plans and cancel.

6. **Go live:** repeat steps 1, 3 and 4 in Live mode with live keys (`sk_live_...`, a new `whsec_...`, the live price IDs).

If you made yourself Pro by hand with SQL, your row has no Stripe customer, so **Manage subscription** says there's nothing to manage. To test payments, set your row back first:

```sql
update public.pro_subscriptions set status = 'inactive' where user_id = (select id from auth.users where email = 'you@example.com');
```
