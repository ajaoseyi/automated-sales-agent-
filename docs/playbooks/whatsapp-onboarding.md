# Playbook: connecting a business's WhatsApp number

How a business connects its own WhatsApp number from the dashboard so the sales agent sends and receives messages on it. The business does this itself in **Connections → Connect your WhatsApp number** (Meta Embedded Signup); nobody on our side runs a command.

Not yet tried end to end against Meta. The code and unit tests are in place, but step 3 of Part 1 (Meta app review and Tech Provider status) has to be done before a real business can finish signup. Update this playbook after the first real run.

Three people are involved:

| Role | Who | Does |
|---|---|---|
| **Platform admin** | Us, once | Sets up the Meta app, the Embedded Signup configuration and the VPS env (Part 1) |
| **Owner** | Business owner or admin in the dashboard | Gets the number ready (Part 2) and connects it (Part 3) |
| **Teammates** | Everyone else on the business | Can see the number's status; can't connect, pause or disconnect |

---

## Choosing a mode: Nigeria means "Agent only"

Meta offers two ways to put a number on the API:

| Mode | What it means | Where |
|---|---|---|
| **Agent only** (`api_only`) | The number moves to the Cloud API. The WhatsApp Business app on the phone **stops working for that number** | Everywhere. **The only option for Nigerian (+234) numbers** |
| **Keep using the app** (`coexistence`) | The phone app and the agent share the number; a reply from the phone makes the agent step back | Only in countries where Meta supports coexistence, **not Nigeria**. Check Meta's current list before offering it |

The dashboard defaults to **Agent only** and says coexistence isn't available in Nigeria.

> **Known gap for Agent-only numbers:** when the agent hands a chat to a person (silent handoff), the sales person is told to continue it "from the same WhatsApp number". With Agent only, the phone app no longer works for that number and the dashboard has no reply box yet, so a handed-off chat can't be answered. Build a dashboard inbox (conversation list + reply box sending through the Cloud API) before onboarding Nigerian businesses that rely on handoff.

---

## Part 1: one-time platform setup (platform admin)

Do this once for the whole platform, not per business.

1. **Meta app.** In developers.facebook.com, use our existing business app with the WhatsApp product added (the one whose secret is `WHATSAPP_APP_SECRET`).
2. **Webhook.** App → WhatsApp → Configuration:
   - Callback URL: `https://<vps-domain>/api/whatsapp/webhook` (today `https://sales.57-129-139-194.sslip.io/api/whatsapp/webhook`)
   - Verify token: the value of `WHATSAPP_VERIFY_TOKEN`
   - Subscribe to the webhook fields **`messages`** and, if any business uses coexistence, **`smb_message_echoes`**
   This is app-wide. Each business's WABA (WhatsApp Business Account) is subscribed to the app automatically during signup.
3. **Become a Tech Provider** (or work through a Solution Partner) so businesses outside our Business Manager can onboard. This needs **business verification**, **App Review** with advanced access to `whatsapp_business_management` and `whatsapp_business_messaging`, and the app switched to **Live**. Until then, only people with a role on the app can complete signup, which is fine for testing.
4. **Embedded Signup configuration.** App → Facebook Login for Business → Configurations → Create → choose the **WhatsApp Embedded Signup** template. Copy its **Configuration ID**. Create a *new* configuration: Meta retired Embedded Signup v2 and v3 on 15 Oct 2026, and a new configuration is v4. (v5 has been out since 20 Oct 2026; review it before switching.)
5. **Allowed domains.** Facebook Login for Business → Settings: add the dashboard's domain under *Allowed domains for the JavaScript SDK*, and keep *Login with the JavaScript SDK* on. Signup only works on HTTPS.
6. **VPS env** (`/etc/sales-agent/app.env`, used by both web and worker):

   | Var | Value |
   |---|---|
   | `WHATSAPP_APP_ID` | App settings → Basic → App ID |
   | `WHATSAPP_ES_CONFIG_ID` | The Configuration ID from step 4 |
   | `WHATSAPP_APP_SECRET` | Already set; also used to exchange the signup code |
   | `WHATSAPP_GRAPH_VERSION` | e.g. `v23.0` (the SDK uses the same version) |
   | `STORAGE_MASTER_KEY` | Already set; seals each number's access token |

   With either of the first two missing, the Connections page hides the button and says "Contact support".
7. **Dashboard must be public.** Today nginx only exposes `/api/whatsapp/*` and `/api/health`. Owners need the dashboard over HTTPS, so rerun `infra/server/20-sslip-https.sh` with `SA_PUBLIC_PATHS=all` (see README).
8. **Migrate** the database (`pnpm db:migrate`, adds migration `0018_whatsapp_self_serve`), deploy, and restart web and worker.

**Check:** open `/b/<business>/connections` as an owner. You should see **Connect your WhatsApp number** with a **Connect with Facebook** button (not "Loading…").

---

## Part 2: getting the number ready (owner, before signup)

| Number is… | Do first |
|---|---|
| **On the WhatsApp Business app** (most common) | Back up the chats (app → Settings → Chats → Chat backup). Then app → Settings → Account → **Delete my account**. Wait a few minutes. Meta won't verify a number that's still registered in an app. Chats on the phone don't carry over to the agent |
| **On another provider's API** (Twilio, 360dialog, etc.) | Ask that provider to release the number, or **turn off two-step verification** in their WhatsApp Manager. If you can't, you'll need the existing 6-digit PIN |
| **New, never on WhatsApp** | Nothing. It must receive an SMS or voice call for the code |

Also have ready:
- The **Facebook account** that manages the business, or one that can create a Meta Business portfolio
- The phone, to receive the verification code
- The **display name** to show customers (Meta reviews it; it must match the business)
- A **6-digit PIN** for two-step verification (Agent only). Keep it safe; it's needed to move the number again

---

## Part 3: connecting in the dashboard (owner)

| # | Step | Where | What you should see |
|---|---|---|---|
| 1 | Open **Connections** | Dashboard nav | A *Channels* section, and the **Connect your WhatsApp number** card |
| 2 | Choose **Agent only** (Nigeria) | The card | The note about deleting the app account, and a PIN field |
| 3 | Enter a 6-digit PIN | PIN field | Digits only; the button checks the PIN before opening Facebook |
| 4 | Click **Connect with Facebook** | The card | A Facebook popup; the card says "Finish the steps in the Facebook window…" |
| 5 | Log in, then pick or create the **business portfolio** | Popup | |
| 6 | Pick or create the **WhatsApp Business Account**, set the **display name**, category and timezone | Popup | |
| 7 | Add the **phone number** and enter the code Meta sends by SMS or call | Popup | |
| 8 | Approve the permissions and finish | Popup closes | "Connecting your number…", then **"+234 … is connected. Send it a message from another phone to try it."** |
| 9 | Check the number's card | Channels | Chip **Live**, number and verified name, *How it works: <brand> only*, *Connected: From this dashboard* |
| 10 | Test | Another phone | Message the number. The chat appears in the dashboard and the agent replies within a few seconds |

**Coexistence** (only where Meta supports it): choose *Keep using the WhatsApp Business app* at step 2. There's no PIN. In the popup the owner scans a QR code with the WhatsApp Business app on the phone instead of verifying by SMS.

**Display name review:** a new display name can be *pending* for a while. Messages still work, but customers see the number until it's approved.

---

## What happens behind the button

So support can tell where a failure came from. Code: [whatsapp-actions.ts](../../apps/web/app/b/[businessId]/connections/whatsapp-actions.ts), [WhatsAppConnect.tsx](../../apps/web/app/b/[businessId]/connections/WhatsAppConnect.tsx), [onboarding.ts](../../packages/whatsapp/src/onboarding.ts).

1. **Browser:** the Facebook SDK runs Embedded Signup. It returns a one-time **code** (FB.login callback) and, through a `postMessage` from facebook.com, the **WABA id** and **phone number id** the owner picked.
2. **Server: exchange.** `GET /oauth/access_token` with app id, app secret and code returns a **business token** for that customer's WABA. The code is valid for 5 minutes. Embedded Signup v4: in v4 a signup always finishes with a verified number (no "WABA only" finish).
3. **Server: verify.** The ids came from the browser, so they aren't trusted. `GET /{waba_id}/phone_numbers` with the new token must list that number. If the browser sent no WABA id, `debug_token` tells us which WABA the token was granted. If no number id came, the WABA's only number is used.
4. **Server: ownership.** If the number is already linked to *another* business on our platform, signup is refused ("Contact support to move it"). Re-connecting a number to the *same* business updates it.
5. **Server: subscribe.** `POST /{waba_id}/subscribed_apps`, so Meta sends that WABA's messages to our webhook.
6. **Server: register** (Agent only). `POST /{phone_number_id}/register` with the PIN. Skipped for coexistence; the phone app keeps the registration.
7. **Save.** The `channel_accounts` row stores waba id, number, verified name and mode, with status `active` and `connected_via = embedded_signup`. The token is sealed with `STORAGE_MASTER_KEY`, bound to the business and row id.
8. **Messages.** The webhook routes by phone number id, as before. The worker sends replies, photos and handoff alerts with **that number's own token**. Numbers linked by hand have no token and keep using `WHATSAPP_ACCESS_TOKEN`.

---

## Pause, resume, disconnect (owner)

On the number's card in Connections:

- **Pause**: status `disabled`. The webhook ignores new messages on the number and nothing is sent. The token is kept. **Resume** turns it back on.
- **Disconnect**: our app unsubscribes from the WABA (unless another connected number of this business is in the same WABA), and the token is deleted. Status `disconnected`; chat history stays. Connecting the same number again restores it. If unsubscribing fails, the error shows on the card; the number is still disconnected on our side.

Disconnecting does **not** give the number back to the phone app. To use it in the WhatsApp Business app again, the owner deletes it in WhatsApp Manager (or turns off two-step verification), then registers it in the app.

---

## Troubleshooting

| What the owner sees | Cause | Fix |
|---|---|---|
| "Connecting a number from here isn't switched on yet" | `WHATSAPP_APP_ID` or `WHATSAPP_ES_CONFIG_ID` missing | Part 1, step 6; restart web |
| Button stuck on "Loading…" / "Couldn't load Facebook's signup" | SDK blocked (ad blocker, privacy extension, network) | Allow `connect.facebook.net`, or try another browser |
| Popup says the domain isn't allowed | Dashboard domain not in *Allowed domains* | Part 1, step 5 |
| Popup only works for us, not the business | App not Live / no advanced access yet | Part 1, step 3 |
| Popup won't verify the number / "already registered" | Number still on the WhatsApp Business app or another provider | Part 2 |
| "Signup was closed at …" | Owner closed the popup | Start again |
| "Meta didn't accept the signup … code is only valid for a few minutes" | Slow finish, or a reused code | Start again |
| "That number isn't in the WhatsApp Business Account you connected" | Ids from the popup don't match what the token can see | Start again; pick the account and number in one go |
| "That account has several numbers" | No number id reported and the WABA has several | Start again and pick the number explicitly |
| "That number already has a two-step verification PIN…" | The number had a PIN from before | Enter that PIN, or reset it in WhatsApp Manager → Phone numbers → Two-step verification |
| "…already connected to another business on <brand>" | Same number linked to a different business | Admin moves it with `pnpm db:link-whatsapp` after checking both owners agree |
| Connected, but test messages get no reply | Webhook field `messages` not subscribed, WABA subscribe didn't take, or the number is paused | Part 1, step 2; check web logs for `[whatsapp] message for unlinked number`; disconnect and connect again |
| Replies fail with code `131047` | Outside WhatsApp's 24-hour window | Expected; the agent only answers customers who wrote in the last 24 h |
| Replies fail with `190` / auth errors | Token revoked (the business removed our app in Meta Business settings) | Owner connects the number again |

---

## Manual fallback (platform admin)

For Meta's test number, or a business that can't do signup itself, the old command still works. It stores no token; the number sends with `WHATSAPP_ACCESS_TOKEN`, so that token's system user must have access to the WABA:

```bash
pnpm db:link-whatsapp --business "<name or id>" --phone-number-id <id> --waba-id <id> --display "+234 ..." --mode api_only
```

Cards for these numbers show *Connected: By the support team*.

---

## Still to do

- **Dashboard inbox** for Agent-only numbers (see the gap above). Needed before Nigerian businesses rely on handoff.
- **Handoff alert wording**: it says "continue from the same WhatsApp number", which only fits coexistence.
- **Coexistence sync**: we don't request contact or chat-history sync (`/{phone_number_id}/smb_app_data`) after coexistence signup. Not needed in Nigeria; revisit if we onboard where coexistence is offered.
- **Token health**: nothing notices a revoked token until a send fails. A daily `debug_token` check that writes `last_error` on the card would surface it earlier.
- **Meta webhook for app removal**: not handled; the number stays `active` until sends fail.
