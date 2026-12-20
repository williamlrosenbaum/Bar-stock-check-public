# Bar Stock Check

An inventory website for a bar with a Claude-powered chat agent. A manager can ask what's low at each bar, get a restock estimate, compare counted use with sales to find unaccounted product, and record physical counts through the chat. Every change the agent proposes waits for a person to click **Approve**, and the agent can never place orders.

Built by [William Rosenbaum](https://williamlrosenbaum.com) as a course project, from a customer interview through a piloted prototype.

> **All data here is fictional.** "Copper Spur Rooftop Bar", its policy documents, products, counts, sales and prices are sample content made for this demo. Prices are illustrative, not supplier quotes.

**Stack:** plain browser JavaScript, Node.js 22 (built-in `node:sqlite`, no database server), the Anthropic SDK with Claude Haiku 5.5, Docker.

- **Database.** Inventory, snapshots and count sessions are saved in SQLite (`data/inventory.db`). The last 50 saved versions of each record are kept as a backup.
- **AI chat agent.** Claude looks up stock, estimates usage, runs the restock report, opens the matching page, answers from four policy documents (`agent-grounding/`), remembers nicknames and guides a physical count. The API key stays on the server.
- **Safety in code.** A physical count is saved only after the full review and a typed `SAVE`. Changes need an Approve click. The agent has no tool for orders or suppliers, and its SQL tool is read-only.

## Accounts, demo and limits

Every page and API route needs a signed-in account, except the sign-in page, its own files and `GET /api/health`. There is no sign-up page.

| Role | Created by | Can do |
| --- | --- | --- |
| `owner` | `node scripts/create-user.mjs --role owner --username <name>` on the server | Everything, including Admin mode in the chat, the **Users** page and **Data & testing** |
| `staff` | The owner, on the **Users** page (or the same script with `--role staff`) | Use the app and the agent in Standard mode |
| `demo` | `node scripts/reset-demo.mjs` (once) | The **Try the demo** button on the sign-in page. Each visit gets its own fresh sample database in `data/demo-visits/`. Standard mode only |

- **Passwords** are hashed with scrypt (`node:crypto`), at least 10 characters. Accounts, sessions and chat counters live in their own file, `data/auth.db`, which the agent's SQL tool cannot open.
- **Sessions** use a random token in an `HttpOnly`, `Secure`, `SameSite=Lax` cookie, signed with `SESSION_SECRET`. The server refuses to start without a secret of at least 32 characters.
- **Sign-in limit:** 5 failed attempts per visitor IP (and 10 per username) in 15 minutes. The IP comes from Cloudflare's `CF-Connecting-IP` header.
- **Writes** (sign-in included) are accepted only from the site's own address, listed in `BAR_INVENTORY_ALLOWED_ORIGINS`.
- **Demo:** every **Try the demo** click starts a new visit with its own empty database, which the page fills with the sample bar (79 products, 90 days of snapshots and simulated sales). Visitors can change anything; nobody else sees it, and the next visit starts fresh. A visit's database is deleted when it signs out or expires (2 hours), and only the newest 50 visits are kept.
- **Chat spend caps:** each account gets `BAR_CHAT_DAILY_USER` messages a day (200), each demo visitor IP gets `BAR_CHAT_DAILY_DEMO` (30), and the whole site gets `BAR_CHAT_DAILY_TOTAL` (1000). A message's follow-up tool calls do not count separately. When a cap is hit the chat says so politely and the rest of the app keeps working. Also set a monthly spend limit in the Claude Console.

To reset a forgotten password: `node scripts/create-user.mjs --reset --username <name>`.

## Layout

The site has a left menu with one page per job: **Dashboard** (stock health, service level by bar, items needing attention, fastest-moving products, 7-day restock estimate, count progress), **Inventory**, **Low stock**, **Count sheets**, **Snapshots**, **Usage trends**, **Restock**, and **Data & testing** (sample data, wiping data, storage notes).

The agent chat sits in a panel on the right on every page. Hide or show it with the **Agent** button at the top right, the × in the panel, or **Ctrl + .**. Drag the panel's left edge to make it wider or narrower. The page you were on, and whether the panel is open, are remembered in this browser. On a narrow window the panel slides over the page instead.

Layout files: `app-shell.css` (styles) and `app-shell.js` (page switching, dashboard, agent panel).
## Sales import and leakage

The **Sales import** page takes nightly sales usage files in one standard format, `barstock.sales-usage.v1`. A future receipt agent will read every receipt from the night and write one of these per business date. The page explains each field, and it has a CSV template and a JSON example to download. Rows for products that are not in inventory are skipped and listed. Importing a date that is already saved replaces it.

Until the receipt agent exists, **Simulate 90 nights** (and **Load sample inventory**) builds realistic sales from your snapshot history. Most products sell 1–5% less than their counted use, a few sell 12–22% less, and a couple sell more than counted, so the analysis has something to find. Supplies (napkins, straws) are not sold on receipts and are left out.

The **Usage & leakage** page compares, for the last 7, 30 or 90 business dates:

- **Counted use**: usage estimated from physical counts (snapshots).
- **Sales use**: items sold converted to inventory units with standard servings (16.9 pours per 750 ml spirits bottle, 5 glasses per wine bottle, 24 per beer case).
- **Unaccounted use** = counted minus sold, as units, a percentage, and a value at sample prices. Under 3% is Normal, 3–8% is Watch, and 8% or more is Investigate. "Sales > counts" usually means a missed delivery or a count error.

Click a product to see counted use against sales day by day. The Dashboard shows the 30-day total, and the agent can answer leakage questions (`get_leakage`). Sales data is saved in the database under `bar-stock-check-sales-usage-v1`. Clearing all inventory also clears it.
## Standard and Admin modes

The agent's main job is helping the manager read and understand the data. In **both** modes it can read everything: current inventory, full snapshots and usage history, count sessions, the sample price list, saved notes, and (through read-only SQL) the database's saved-version history and audit log. SQL runs on a read-only connection, so a query can never change data.

A Standard / Admin switch in the chat panel changes modes. **Only the owner account gets Admin mode**; staff and the demo always use Standard. If Admin is greyed out, hover over it to see why. Switching starts a new conversation.

- **Standard mode**: reads and analyzes everything. It can make small corrections one at a time: one product's recorded count at one location (`set_quantity`), or items sold for one product at one bar on one night (`set_sales_figure`). Each correction shows an **Approve / Reject / Request changes** card first, and at most 3 corrections are allowed per conversation. A guided physical count is still saved only after the review and `SAVE`.
- **Admin mode** (owner only, the owner's default) adds actions: set a recorded quantity, transfer stock, edit product settings and thresholds, add or delete a product, save or delete a snapshot, **load the sample test data**, and **wipe data** (inventory only, or everything including notes, history and the audit log).

Every admin action shows an **Approve / Reject / Request changes** card in the chat with the exact change. Nothing changes until you click Approve; that check is in code (`claude-provider.js`), so the model cannot skip it. Orders and supplier contact are never possible.

To remove Admin mode completely, even for the owner, add `BAR_AGENT_ADMIN=off` to `.env` and restart.
## Human oversight

The agent's autonomy is split into three levels, enforced in `claude-provider.js` and `server.mjs`:

- **Autonomous**: reading and analyzing data, the restock estimate, leakage, policies, count drafts, notes, and escalating to a manager.
- **Approval required**: every data change. The card offers **Approve**, **Reject** and **Request changes** (a short note goes back to the agent, which proposes a revised card). Approved count and sales corrections get an **Undo** button. Guided counts still need the review and `SAVE`.
- **Prohibited**: orders, supplier contact and spending (no tool exists), writing through SQL (read-only connection), and anything a mode does not allow.

Extra limits on Standard-mode corrections: the new number must appear in the user's own message; values above a safety cap are blocked; an unusual value (more than twice the usual level for that location, or a drop of more than half) is flagged and Approve stays disabled until a reason is typed; at most 3 corrections per conversation. In Admin mode, wiping everything requires typing `WIPE` on the card.

When information is missing or conflicting, or a request is out of scope, the agent calls `escalate_to_manager`. The escalation is saved in the `escalations` table, shown on the Dashboard under **Open escalations** until someone clicks **Mark resolved**, and no further changes are made for that request. Refused requests are recorded with `block_request`. A status line above the chat input shows Ready, Working, Waiting for your approval, Approved and saved, Rejected, Changes requested, Escalated or Blocked. Every decision (approve, reject, request changes, undo, blocked) is written to the audit log as `oversight_*`.

## Run with Docker

The app runs in a container on a home server and is published at `https://bar.williamlrosenbaum.com` through a Cloudflare Tunnel. Cloudflare handles HTTPS; the container serves plain HTTP on port 4173, published only on the server's loopback (`127.0.0.1:4173`), so nothing reaches it except through the tunnel.

1. On the server (Ubuntu with Docker Engine and the compose plugin), clone the repository:

    ```bash
    git clone https://github.com/williamlrosenbaum/bar-stock-check-online.git
    cd bar-stock-check-online
    mkdir -p data && sudo chown 1000:1000 data   # the container runs as the non-root node user (uid 1000)
    ```

2. Create `.env` from the example and fill in the three required values:

    ```bash
    cp .env.example .env
    openssl rand -hex 32          # paste the result as SESSION_SECRET
    nano .env                     # SESSION_SECRET, ANTHROPIC_API_KEY, BAR_INVENTORY_ALLOWED_ORIGINS
    chmod 600 .env
    ```

3. Build and start it, then check the health endpoint:

    ```bash
    docker compose up -d --build
    curl http://127.0.0.1:4173/api/health      # {"ok":true}
    ```

4. Create your owner account and the demo account:

    ```bash
    docker compose exec -it bar-stock node scripts/create-user.mjs --role owner --username will
    docker compose exec bar-stock node scripts/reset-demo.mjs
    ```

5. Point the tunnel at the app. In the Cloudflare dashboard (Zero Trust > Networks > Tunnels), add a public hostname `bar.williamlrosenbaum.com` with service `http://localhost:4173` if `cloudflared` runs on the server itself. To run `cloudflared` in Docker instead, uncomment the `cloudflared` service in `compose.yaml`, use service `http://bar-stock:4173`, and put the tunnel token in `.env` as `CLOUDFLARE_TUNNEL_TOKEN`.

6. Open `https://bar.williamlrosenbaum.com`, sign in, and try the demo button in a private window.

Everyday commands:

```bash
docker compose exec bar-stock node scripts/reset-demo.mjs   # end all demo visits in progress (each new visit is fresh anyway)
docker compose exec bar-stock node backup.mjs               # copy inventory.db and auth.db to data/backups/
git pull && docker compose up -d --build                    # update to the latest code
docker compose logs -f bar-stock                             # watch the logs
```

For a nightly backup, add to the server's crontab (`crontab -e`), with your folder:

```cron
15 4 * * * cd /home/will/bar-stock-check-online && docker compose exec -T bar-stock node backup.mjs
```

All databases live in `./data` on the server (mounted at `/app/data`): `inventory.db`, `auth.db` and the `demo-visits/` folder. Secrets come only from `.env`; the image never contains `.env`, `data/` or `node_modules` from your machine.

## Run it locally for development

Node.js 22.13 or newer is needed.

```bash
npm install
cp .env.example .env     # set SESSION_SECRET and ANTHROPIC_API_KEY; set BAR_COOKIE_SECURE=off if you open it by IP other than 127.0.0.1/localhost
node scripts/create-user.mjs --role owner --username will
node scripts/reset-demo.mjs
npm start                # http://127.0.0.1:4173
```

Without an API key the app still works and the chat falls back to the offline rules-based assistant.

## Settings

Every setting, with a short comment, is in [`.env.example`](.env.example). The required ones are `SESSION_SECRET`, `ANTHROPIC_API_KEY` and `BAR_INVENTORY_ALLOWED_ORIGINS`.

## How it fits together

| File | Role |
| --- | --- |
| `server.mjs` | Serves the site, checks sign-ins, stores data in SQLite, relays chat to Claude with the API key, enforces chat caps |
| `auth.mjs` | Accounts (scrypt), sessions, sign-in limits and chat counters |
| `scripts/create-user.mjs`, `scripts/reset-demo.mjs` | Account and demo commands run on the server |
| `login.html`, `login.css`, `login.js` | Sign-in page |
| `session.js`, `session.css` | Signed-in controls, the owner's Users page and the demo banner |
| `agent/system-prompt.md`, `agent/admin-prompt.md` | The agent's instructions |
| `agent/tools.mjs` | The tools Claude may call |
| `agent-grounding/` | The four sample policy documents the agent answers from |
| `claude-provider.js` | Runs those tools in the page against the app's own functions; holds the SAVE gate and approval cards |
| `db-storage.js` | Routes the app's saved data to the server database |
| `location-chat.js` | Chat panel; also the offline assistant |
| `app-shell.js`, `app-shell.css` | Page menu, dashboard and the hideable agent panel |
| `sales-usage.js` | Sales usage format, import, simulator and leakage analysis |
| `Dockerfile`, `compose.yaml` | Container setup |
| `backup.mjs` | Safe copy of the databases while the app runs |

## Tests

```bash
npm test
```

Runs the restock engine test and the server tests: sign-in, sessions, roles, per-visit demo databases, chat caps, storage, security checks and the chat relay with a stand-in for Claude. They do not call the Claude API.

