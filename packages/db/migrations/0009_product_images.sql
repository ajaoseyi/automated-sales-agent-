-- Up Migration
-- Photos of a product, uploaded by the owner, that the agent can send on
-- WhatsApp. Stored encrypted like documents (storage_path = "<business>/<uuid>").
-- WhatsApp needs its own media id to send a file; the worker uploads the photo
-- once and caches that id here (Meta keeps media for 30 days).

create table product_images (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references businesses(id) on delete cascade,
  product_id uuid not null references products(id) on delete cascade,
  storage_path text not null,
  mime_type text not null check (mime_type in ('image/jpeg', 'image/png')),
  size_bytes integer not null,
  position integer not null default 0,
  uploaded_by text references "user"(id) on delete set null,
  wa_media_id text,
  wa_media_phone_number_id text,              -- media ids are per sending number
  wa_media_uploaded_at timestamptz,
  created_at timestamptz not null default now()
);
create index product_images_product_idx on product_images(business_id, product_id, position);

alter table product_images enable row level security;

create policy product_images_read on product_images for select using (app.can_read(business_id));
create policy product_images_insert on product_images for insert
  with check (app.can_write(business_id, '{owner,admin}', false));
-- The worker (system) only updates the WhatsApp media cache columns.
create policy product_images_update on product_images for update
  using (app.can_write(business_id, '{owner,admin}', true))
  with check (app.can_write(business_id, '{owner,admin}', true));
create policy product_images_delete on product_images for delete
  using (app.can_write(business_id, '{owner,admin}', false));

create trigger audit_product_images after insert or delete on product_images
  for each row execute function app.audit();

grant select, insert, update, delete on product_images to app_rw;

-- Down Migration
drop table if exists product_images;
