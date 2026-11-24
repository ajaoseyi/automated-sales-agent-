# Future features

Features we have decided are worth building, but not yet. Each entry says why it waits, the signal to start, and how we'd build it, so nobody has to rediscover the reasoning.

To add an entry, copy the layout of an existing one: **Why** · **Why not yet** · **When to start** · **Approach** · **Risks**. When work starts, move the entry to its own milestone file in this folder.

| Feature | Status | When to start |
|---|---|---|
| [Semantic search](#semantic-search) | Not started (partial plumbing exists) | A business passes 60 products, or about 50 owner rules |

---

## Semantic search

*Added 2026-11-22.*

### Why
Search by meaning instead of exact words, so the agent finds the right product, rule or answer however the customer phrases it.

### Where it's needed
1. **Product search in large catalogs.** This is the main reason.
   - Above 60 products (`FULL_LIST_MAX` in [prompt.ts](../../apps/worker/src/agent/prompt.ts)), descriptions leave the prompt and the agent depends on `search_catalog`. That tool only matches words ([sales.ts](../../apps/worker/src/agent/sales.ts), `searchCatalog`).
   - It misses misspellings ("escalde"), synonyms and local phrasing ("jeep", "owambe dress", pidgin, Yoruba), and needs described instead of named ("fits 7 with luggage").
   - Each miss becomes "we don't have that" or a handover: a lost sale.
2. **Owner rule cards.** All cards go into every prompt. With 100+ rules, every call gets bloated, and smaller models start to skip or confuse rules. Retrieving only the rules relevant to the message would fix both.
3. **FAQs.** Same problem and same fix as rule cards.
4. **Learning from past chats.** Find conversations where a teammate handled a similar situation (haggling, late payment) and show them to the agent as examples.
5. **Onboarding.**
   - The interview could flag a new rule that repeats or contradicts an existing one.
   - Document extraction could match "LX 600" in a price list to the existing "Lexus LX600" product instead of creating a duplicate.

### Why not yet
All current businesses have 60 products or fewer (Carlot has 42). Their whole catalog, descriptions included, is in the prompt, so the model already matches by meaning. Rule cards and FAQs are still small enough to send in full.

### When to start
- Any business passes 60 products.
- Or a business has about 50 or more rule cards.
- Or traces show `search_catalog` returning nothing for products the business does sell.

### What already exists
| Piece | Where |
|---|---|
| pgvector extension | [0001_helpers_and_auth.sql](../../packages/db/migrations/0001_helpers_and_auth.sql) |
| `protocol_cards.embedding` and `embedding_model` columns | [0002_core_tables.sql](../../packages/db/migrations/0002_core_tables.sql) |
| `embed-cards` job: embeds cards after onboarding saves them (queued by `merge-profile`) | [embed-cards.ts](../../apps/worker/src/handlers/embed-cards.ts) |
| `app.set_card_embedding()`: lets system jobs write embeddings under row-level security | [0011_interview_review.sql](../../packages/db/migrations/0011_interview_review.sql) |
| Full-text column `products.search` (tsvector over name, variant and description) | [0002_core_tables.sql](../../packages/db/migrations/0002_core_tables.sql) |
| Embedding model config (`LLM_EMBEDDING`, `LLM_EMBEDDING_DIMENSIONS`) | [.env.example](../../.env.example) |

Card embeddings are computed, but **nothing reads them yet**: there is no similarity query anywhere in the code.

### Approach
1. **Hybrid product search first.**
   - Add `products.embedding` and `embedding_model`, filled by an `embed-products` job modelled on `embed-cards`. Re-embed when a product's name, variant or description changes.
   - Move `search_catalog` from in-memory word matching into SQL that ranks by full-text match (`products.search`) plus vector similarity, so exact names and meaning both count.
   - Fall back to today's word matching when no embedding model is configured.
2. **Then rule cards and FAQs, only when they outgrow the prompt.**
   - Always send rules marked as always-on (payment, safety, handover).
   - Add the top-k most similar to the customer's message.
   - Keep sending all cards while they fit.
3. **Past-chat examples and onboarding duplicate checks** come after that, on the same plumbing.

### Risks and costs
- **A missed rule is a broken rule.** If a relevant card isn't retrieved, the agent breaks an owner rule without knowing it existed. Keep rules in the prompt for as long as they fit, and always send the critical ones.
- **Request budget.** Each search needs one embedding call for the query, and every product or card change needs a re-embed. On free tiers these count against the daily request limit (`LLM_DAILY_LIMIT_*`).
- **Latency.** Each search adds one embedding call.
- **Model changes.** Switching the embedding model means re-embedding everything. `embedding_model` exists so stale vectors can be found and redone, as `embed-cards` already does.
