# Milestone: industry-standard WhatsApp connection and a team inbox

**Status: Phase 1 built (24 Nov 2026), except inbound media (customers' photos show as "[image]").** Self-serve number connection (Embedded Signup) is built; see [the playbook](../playbooks/whatsapp-onboarding.md). Not yet tried against a real WhatsApp number.

Phase 1 as built: migration `0019_inbox`; `packages/db/src/inbox.ts`; the webhook stores delivery ticks; `/b/<id>/inbox` and `/b/<id>/inbox/<conversationId>`; handoff alerts link straight to the chat. Differences from the plan below: no "Take over?" prompt (the composer says replying turns the AI off), and no `paused_by` column yet (it comes with the 14-hour sweep).

## Why

Meta doesn't offer coexistence (one number shared by the WhatsApp Business app and the API) in Nigeria. Our businesses therefore connect numbers as **Agent only**, and the WhatsApp Business app stops working for that number. Today that leaves two holes:

1. **Nobody can answer a handed-off chat.** The silent handoff tells the sales person to continue "from the same WhatsApp number", but there's no phone app any more and no reply box in the dashboard.
2. **The team can't see conversations at all.** The overview only shows a count.

Every comparable platform (WATI, respond.io, SleekFlow, Interakt, Siteti, Wetarseel) solves this with a shared team inbox that works on a phone. That inbox is what makes giving up the WhatsApp Business app acceptable, so it's the centre of this milestone. The connection flow gets the onboarding lessons from the same research.

## Decisions

| Question | Choice | Why / what we give up |
|---|---|---|
| Build an inbox, or use Chatwoot / respond.io? | **Build** | The tables, tenancy, tokens and agent are already ours; the agent and humans share one conversation record. A third-party inbox means two systems, a second webhook hop, per-seat fees, and splitting handoff logic across them. We give up ready-made native apps (see next row) |
| Native apps or a web app? | **Installable web app (PWA) with Web Push** | One codebase; installs from the browser; push works on Android and on iPhone (iOS 16.4+, once added to the home screen). Native apps come later only if push reliability on iPhone becomes a real complaint |
| Live updates: polling, Server-Sent Events, WebSockets? | **Polling first, then SSE fed by Postgres `LISTEN/NOTIFY`** | One web process on the VPS, so SSE needs no extra service. WebSockets buy two-way traffic we don't need: sending is a normal request |
| Send human replies from the web app or through a worker job? | **Directly from the web action**, with a visible "Failed · Retry" | The sender sees the result at once, like WhatsApp itself. No silent retries for human messages (a retry hours later is worse than a clear failure). It also avoids the local worker picking up jobs meant for the VPS. Agent replies stay in the worker |
| Who controls a chat? | **One owner at a time, shown as an "AI replies in this chat" checkbox** | The server unticks it on escalation; a person replying unticks it; anyone can tick it again. After 12 h without a business-side reply, a reminder suggests handing back; 2 h later the AI takes over (14 h in total), unless the chat has clearly ended. See [AI on/off per chat](#ai-onoff-per-chat-and-automatic-hand-back). No mixed mode: with it, the agent and a person can talk over each other |
| Outside WhatsApp's 24-hour window | **Templates only, in phase 3** | Meta only allows approved template messages more than 24 h after the customer's last message. Until phase 3 the composer explains why it's locked; that's acceptable because the agent and team mostly answer customers who just wrote |
| Who can reply? | **Every member, team members included** | RLS already allows it (`messages_insert` includes `team_member`). Owners and admins keep the settings |

## AI on/off per chat and automatic hand-back

Each conversation has one control at the top of the chat: **☑ AI replies in this chat**. It is the conversation's status made visible: ticked = `agent`, unticked = `paused_for_human`. No second flag that could disagree with it.

**Who changes it**

| Event | Checkbox | Recorded as |
|---|---|---|
| The agent escalates (handoff tool, order needs approval, ready to pay with no checkout tool) | Unticked by the server | `paused_by = 'escalation'`, reason kept in `escalation_reason` |
| A person sends a reply from the inbox (or from the phone, with coexistence) | Unticked | `paused_by = 'person'` |
| A person unticks it by hand | Unticked | `paused_by = 'person'` |
| A person ticks it | Ticked: the AI answers the next customer message, and at once if the customer's last message is unanswered | Audit log |
| The 14-hour rule (below) | Ticked by the server | `paused_by` cleared, audit log `auto_handback` |

**The clock.** It measures **time since the last business-side activity**: the later of when the chat was paused and the last human message in it. A person replying, or pressing *Keep it with me* on the reminder, restarts it.

**The rule.** A sweep job runs every 10 minutes (pg-boss schedule) over paused conversations:

1. **At 12 h**, look at the last few messages and decide if the chat has **clearly ended**: the customer said thanks or goodbye, confirmed the deal is done, or the person closed it off.
   - **Clearly ended:** do nothing. No reminder, no take-over; the chat stays with the person. If the customer writes again later, the clock starts again from that new message, and the rule runs again.
   - **Not ended:** send a **hand-back reminder** and record `handback_reminded_at`.
2. **The reminder** goes the way handoff alerts already go: the chat's assignee if set, else the handoff contacts from setup, else owners/admins; plus a push notification once phase 2 lands. It says the chat with *customer* has had no reply for 12 hours, quotes the last message, and suggests: **"Turn the AI back on"** (one tap) or **"Keep it with me"**.
3. **At 14 h** (2 h after the reminder), if nobody replied, kept it, or ticked the box, the server ticks it: the AI takes over. If the customer's last message is unanswered and still inside WhatsApp's 24-hour window, the AI answers it now. Its prompt gets one note: a colleague was helping and you're picking up; don't repeat questions already answered. Everyone the reminder went to gets a short "The AI has taken over the chat with *customer*" line.

**Detecting a clear ending.** Cheap model call on the last ~6 messages, returning `ended | open` plus a one-line reason (kept for the audit log). It errs towards `open`: a wrong `open` costs one reminder, a wrong `ended` leaves a customer waiting. Heuristic shortcut before the model: if the last message is the customer's and it ends in a question, it's `open`.

**Build**
- Migration: `conversations.paused_by` (`escalation`/`person`), `handback_reminded_at`. The webhook's lazy 12 h return in `recordInboundMessage` (`HANDOFF_WINDOW_HOURS`) is **removed**. The sweep replaces it, so the hand-back happens on time instead of on the customer's next message.
- `handback-sweep` job (scheduled), `ending-check` in the worker (with tests on sample endings and non-endings), reminder and takeover messages reusing the `notify-handoff` routing.
- Inbox: the checkbox, plus the reminder's deep link landing on the chat with *Turn AI back on* and *Keep it with me*.

**Caveats**
- WhatsApp alerts to staff phones are subject to the same 24-hour rule: a staff number that hasn't messaged the business number recently won't get them. Email is the fallback today; Web Push (phase 2) is the reliable path.
- The rule applies whether the AI was turned off by escalation or by hand (decision pending; see the open questions).

## Phase 0: connection polish (small, do first)

Lessons from competitors, mapped to our flow:

| Pro we copy | From | Change in our flow |
|---|---|---|
| Try before connecting | Interakt's sandbox number | Make the test chat the step right after business setup; "Connect WhatsApp" is the last step, not a prerequisite. Our test chat already exists |
| Sort the number type before Meta's popup | WATI and SleekFlow's separate guides | Add a "Where is your number now?" step: *WhatsApp Business app* / *another provider* / *new number*, each with its own checklist (back up and delete the app account; turn off two-step verification at the old provider; nothing). Most failed signups are a number that isn't ready, and the signup code only lasts 5 minutes |
| Don't block on verification | Meta's 250-conversation start; WATI's guide | Never ask for business verification at signup. Show the limit only when it's close (phase 2) |
| Clear failure page | WATI's Account Status page | Record failed attempts too (not only connected numbers) with Meta's error translated, and a "Try again" that starts a fresh popup |
| Migration as a first-class path | respond.io, SleekFlow | The *another provider* branch explains what carries over (display name, open chats) and what doesn't (weak templates) |
| Human help on hand | Wetarseel | "Stuck? We'll do it with you", which opens a WhatsApp chat or booking link to our team |

Cons we avoid:
- **Losing chat history silently** (SleekFlow warns about it): the *WhatsApp Business app* branch makes backing up chats an explicit checkbox before Meta's popup opens.
- **Stale Meta flows:** Embedded Signup v2 and v3 are retired; we're on v4. Review v5 (released 20 Oct 2026) before switching.
- **Phone-number-only identity:** handoff alerts link straight to the chat in the inbox instead of saying "continue on your phone".

Also: change the handoff alert wording for Agent-only numbers, and make the alert link open the conversation.

## Phase 1: inbox, first version

**What people get**
- `/b/<id>/inbox`: conversation list, newest first, with filters **Needs a person** (paused for human), **Mine**, **All**, and search by name or number. Unread dot.
- Conversation view: the whole thread (customer, agent and human messages, labelled), the case summary and facts the agent keeps, the order if any, and who controls the chat.
- Reply box: text, plus product photos from the catalogue. Sending while the agent controls the chat asks "Take over from the agent?"
- **Take over** / **Hand back to agent** buttons. Handing back gives the agent the human messages as context, so it doesn't repeat questions.
- 24-hour window shown on the chat ("You can reply for 3 h more"); after it, the box explains that a template is needed.
- Delivery ticks: sent, delivered, read, failed (with a short reason).
- Works one-handed on a phone: list and chat are separate screens under ~700 px.

**Build**

| Piece | Notes |
|---|---|
| Migration `0019_inbox` | `messages`: `status` (`pending`/`sent`/`delivered`/`read`/`failed`), `error`, `updated_at`; a system-only update policy for status changes. `conversations`: `last_inbound_at` (24 h window; backfilled from messages). `conversation_reads (user_id, conversation_id, last_read_at)` for unread counts. Index for the list query `(business_id, status, last_message_at desc)` |
| Webhook | Parse `statuses` (today they're ignored) and update the message by `channel_message_id`. Store inbound media ids (already kept as `media_ref`) |
| Send action | Insert message `pending` (sender `human`, `sender_user_id`), take over if needed, send with the number's own token (same lookup as the worker), mark `sent` or `failed`. Refuse outside the 24 h window |
| Media | Inbound images: fetch from Graph with the number's token on first view, store encrypted like product photos, show inline. Other types show as a labelled attachment |
| Live updates | Poll the open conversation every 3 s and the list every 15 s (the alerts already poll every 20 s) |
| Handoff alerts | Deep-link to the conversation; the in-app alert opens the inbox |
| Audit | Taking over, handing back and every human send go to `audit_log` (who saw and wrote what matters under Nigeria's Data Protection Act) |

**Done when:** a teammate on a phone gets the handoff alert, opens the chat, replies, the customer gets it on WhatsApp with ticks, and "Hand back to agent" lets the agent carry on with context. Tested end to end with Meta's test number, plus unit tests for status parsing, the window check and take-over rules.

## Phase 2: real time and mobile

- SSE stream per business (`/api/b/<id>/events`), fed by Postgres `LISTEN/NOTIFY` on new messages and status changes; polling stays as the fallback.
- PWA: manifest, icons, offline shell, "Add to home screen" prompt in the inbox.
- Web Push (VAPID keys in env): notify on handoff, and on new customer messages in chats a person controls. Per-user settings (all / mine / handoffs only). This replaces the browser-tab-only alerts.
- Messaging-limit banner when the business nears Meta's daily limit, linking to the verification guide.

## Phase 3: templates and re-engagement

- Sync and create message templates through the Graph API (Meta approves each one; we show status).
- In the reply box outside the 24 h window: pick a template, fill variables, send. Show that Meta charges for business-started templates, while replies inside the window are free.
- Quick replies (saved snippets) for the team inside the window.

## Phase 4: team features

- Assign chats to a teammate; "being viewed / typing" indicator to avoid two people answering.
- Internal notes on a chat (never sent to the customer).
- Basic numbers: first-response time for handed-off chats, chats resolved by agent vs person.

## Open questions

1. **Are pushes on iPhone good enough?** A PWA must be installed for iOS push. Decide on native apps after phase 2, from real use.
2. **Unanswered handoffs:** if nobody answers a paused chat, should the agent send a holding message after N minutes ("A colleague will reply shortly")? Today the handoff is silent by design. The 12 h reminder / 14 h take-over covers long silences, not the first hour.
4. **Manual "AI off":** should the 14-hour hand-back also apply when a person deliberately unticked the box (not an escalation)? Current plan: yes, since the reminder gives them the chance to keep it. Alternative: manual off stays off until someone ticks it.
6. **Handoff-only topics:** some escalations exist because the owner said "always give these to me" (refunds, approvals, complaints). Should the 14-hour hand-back skip them, or take over but only acknowledge and keep it for the team? Without one of these, the AI takes over and the next message escalates it again, in a loop. The rubric case `to-handoff-only-topic` checks the AI never promises a refund either way.
5. **Customer silent, person replied last:** at 14 h, if the person's reply was the last message and the customer never answered, the take-over only means the AI answers the customer's *next* message. Fine, or should those chats skip the reminder entirely?
3. **Coexistence later:** if Meta opens it in Nigeria, the inbox still matters (it's the shared view), and phone replies already show up as human messages through echoes.
