# Playbook: connecting a business's MCP server

How a business with its own booking or order system gets the sales agent to look things up live (availability, exact prices, a customer's booking). Written from a simulated run with Carlot on 19 Nov 2026: a scripted Chrome session played Carlot's owner through the real dashboard against Carlot's live server. All 10 steps passed. The scripted run took 89 s; a person should allow about 10 minutes, plus the developer's part.

Two people are involved:

| Role | Who | Does |
|---|---|---|
| **Developer** | Whoever runs the business's system | Prepares the MCP server, hands over the URL and a token |
| **Owner** | Business owner or admin in the dashboard | Connects the server, reviews and turns on tools |

Team members can see the page but can't connect or change anything.

---

## Part 1: what the developer prepares

The server must meet all of these, or connecting fails or the tools stay unusable:

1. **MCP over Streamable HTTP**, one endpoint, e.g. `POST https://api.example.com/v1/mcp`. Stateless is fine.
2. **Public HTTPS address.** `http://`, `localhost` and private IPs are refused (dev only: `MCP_ALLOW_LOCAL=true` on our side).
3. **Bearer token auth.** A request without a valid token must get `401`. Give the owner one token, 32+ random characters (`openssl rand -base64 36`). Use one token per integration, so it can be revoked on its own.
4. **Tools marked read-only.** Set `annotations.readOnlyHint: true` on every tool that only reads. Tools without it show as "changes data · later" and can't be turned on yet.
5. **Clear tool descriptions and input schemas.** The agent reads these to decide when and how to call a tool. Say what the tool returns, what inputs mean, and valid values (Carlot: `quote_rental` explains plans, zones and the 168-hour cap).
6. **Lookups that need proof.** Anything personal (a booking, an order) must require two matching facts, e.g. a reference **and** the phone number on it, and return the same "not found" for either being wrong.
7. **Limits:** at most 50 tools per server; each call answers within 15 s; results over 6,000 characters are cut. Rate limiting per IP is recommended.

**Developer's check before handing over** (step 1 of the run):
```bash
curl -s -o /dev/null -w "%{http_code}\n" -X POST -H "content-type: application/json" -d '{}' https://api.example.com/v1/mcp
# 401 = switched on and protected. 404 usually means no tokens are configured (Carlot's server turns MCP off then).
```

**Handover:** send the owner the server URL and the token through a private channel, not the WhatsApp group.

---

## Part 2: what the owner does in the dashboard

| # | Step | Where | What you should see |
|---|---|---|---|
| 1 | Sign in | `/login`, emailed link | Your businesses |
| 2 | Open the business, click the **live lookups** tile | Business overview | "0 live lookups", then the **Connected systems** page |
| 3 | Fill in **Connect a server**: a name (e.g. "Bookings system"), the server URL, the token | Connected systems | — |
| 4 | Click **Connect and find tools** | — | `Connected. Found N tools (K read-only). Turn on the ones the agent may use.` |
| 5 | Read each tool's description | Tool list | Each tool is marked **read-only** or **changes data · later**, and all start off |
| 6 | Click **Turn on** for each read-only tool the agent should use | Tool list | Button changes to **Turn off** |
| 7 | Click **Check for changes** | Under the tool list | Tools stay on; "Last checked" updates |
| 8 | Go back to the overview | Business overview | "N live lookups" |

Turning a tool on approves its current definition. If the developer later changes a tool's name, description or inputs, it stops being used and shows **Approve change** until the owner reviews it again. The token is stored encrypted and never shown again; to change it, remove the connection and connect again.

Carlot's result: 4 tools, all read-only, all on: `find_booking`, `get_car`, `list_cars`, `quote_rental`.

---

## Errors the owner can hit

| What the owner sees | Cause | Fix |
|---|---|---|
| `The server URL must start with https://` | Pasted `http://…` or no scheme | Use the `https://` address |
| `Couldn't connect to the server: Streamable HTTP error: … "Unauthorized" … Check the URL and token.` | Wrong, incomplete or revoked token | Paste the token again, whole; or ask the developer for a new one |
| `Couldn't connect to the server: …` (other text) | Server down, wrong path, not Streamable HTTP, or slower than 10 s to answer | Developer checks the endpoint with the curl above |
| `That server is already connected.` | Same URL connected twice | Use the existing connection |
| `You can connect up to 5 servers.` | Limit reached | Remove one first |
| `The server didn't list any tools.` | Server exposes no tools | Developer adds tools |
| Tool shows **changes data · later** | No `readOnlyHint: true` | Developer marks it read-only if it truly only reads; tools that change data aren't supported yet |
| Red error under a connection after **Check for changes** | Server unreachable or token revoked since connecting | Developer checks the server; reconnect with a new token if it was rotated |

After any failed attempt, the form clears all three fields, so the owner has to fill them in again (known issue below).

---

## After connecting

- **Recent lookups** on the same page lists the agent's calls (tool, time, duration, first part of the result). Check it after the first real customer chats.
- **Pause** stops the agent using the server without losing the setup; **Remove** deletes the connection and its token.
- When the developer **rotates tokens**, the old one stops working at once: remove the connection and connect again with the new token, or lookups fail until then.
- When the developer **changes a tool**, click **Check for changes** and approve the changed tools.

---

## Known issues found in the simulation

1. **Wrong-token message is protocol text.** It shows the raw JSON-RPC error. It should read: "The server rejected the access token. Check it, or ask your developer for a new one." (`friendly()` in `apps/web/app/b/[businessId]/connections/actions.ts`.)
2. **The form clears on every error.** Name, URL and token are emptied after a failed attempt.
3. **No way to try a tool before customers do.** A "Try it" button per tool, with sample inputs, would let the owner check a lookup works.

## Checklist per business

- [ ] Developer: endpoint returns 401 without a token
- [ ] Developer: read-only tools carry `readOnlyHint: true`; descriptions say what each returns
- [ ] Developer: personal lookups need two matching facts
- [ ] Developer: URL and token sent privately to the owner
- [ ] Owner: connected; "Found N tools" matches what the developer expected
- [ ] Owner: read-only tools reviewed and turned on
- [ ] Owner: overview shows the right number of live lookups
- [ ] First customer chats: calls appear under **Recent lookups** without errors
