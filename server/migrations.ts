// Dusun Bambu's database schema, one migration per entry, applied in order at start-up.
// Kept as TypeScript so the bundled server carries it without reading files from disk.

export const MIGRATIONS: { name: string; sql: string }[] = [
  {
    name: '001_init',
    sql: `
-- Dusun Bambu's database. The booth server is the only writer; every device reads and writes
-- through its API. Sales records keep the JSON shape the app already uses (records.data), with
-- views below for reading them as plain columns.

-- ---------- the business, people and sign-in ----------

create table workspace (
  id text primary key,
  business text not null,
  created_at bigint not null
);

create table users (
  id text primary key,
  email text not null unique,
  name text not null,
  role text not null default 'operator',
  status text not null,
  -- The whole credential as the account layer keeps it: hash, salt, invite code, lock counters.
  data jsonb not null,
  updated_at timestamptz not null default now()
);

create table sessions (
  token text primary key,
  user_id text not null references users (id) on delete cascade,
  -- Who works the device now: the signed-in person, or whoever took over with their PIN.
  actor_id text not null,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);
create index sessions_user on sessions (user_id);

create table auth_events (
  id text primary key,
  user_id text not null,
  name text not null,
  kind text not null,
  at bigint not null,
  device text not null,
  by_name text
);
create index auth_events_at on auth_events (at desc);

create table idempotency (
  key text primary key,
  value jsonb,
  at bigint not null
);

-- ---------- roles and what each may do ----------

create table roles (
  id text primary key,
  label text not null,
  detail text not null
);

create table role_permissions (
  role_id text not null references roles (id) on delete cascade,
  permission text not null,
  primary key (role_id, permission)
);

-- Wrong supervisor PINs per device, so guessing pauses wherever the PIN is typed.
create table pin_attempts (
  device text primary key,
  misses integer not null,
  paused_until bigint not null
);

-- ---------- locations and booths ----------

create table locations (
  id text primary key,
  name text not null,
  city text not null,
  address text not null default '',
  created_at bigint not null
);

create table points (
  id text primary key,
  location_id text not null references locations (id) on delete cascade,
  name text not null,
  code text not null unique,
  active boolean not null,
  created_at bigint not null
);

-- ---------- the business records ----------

-- The small document (settings, staff, catalogue, counters, branding), the revision every save
-- checks, and each list's chunk count.
create table documents (
  name text primary key,
  data jsonb not null,
  updated_at timestamptz not null default now(),
  updated_by text
);

-- One row per order, ticket, voucher, session, refund, shift, alert, notification, face and
-- activity entry.
create table records (
  collection text not null,
  id text not null,
  data jsonb not null,
  updated_at timestamptz not null default now(),
  updated_by text,
  primary key (collection, id)
);

-- The order of each list, oldest first, in chunks of 500 ids.
create table record_lists (
  collection text not null,
  chunk integer not null,
  ids jsonb not null,
  primary key (collection, chunk)
);

-- Every activity entry ever made. The app keeps the newest 2000; this table keeps them all.
create table activity_log (
  id text primary key,
  at bigint not null,
  kind text not null,
  message text not null,
  staff_id text,
  branch_id text,
  amount bigint
);
create index activity_log_at on activity_log (at desc);

-- Logos, frames and ads. The bytes live in the data folder; this is what they are.
create table blobs (
  id text primary key,
  type text not null,
  size integer not null,
  created_at timestamptz not null default now(),
  created_by text
);

-- ---------- reading sales without JSON ----------

create view v_orders as
select
  id,
  data ->> 'number' as number,
  data ->> 'status' as status,
  data ->> 'channel' as channel,
  data ->> 'branchId' as branch_id,
  data ->> 'boothId' as booth_id,
  data ->> 'staffId' as staff_id,
  (data ->> 'subtotal')::bigint as subtotal,
  (data ->> 'discount')::bigint as discount,
  (data ->> 'total')::bigint as total,
  data ->> 'voucherCode' as voucher_code,
  to_timestamp((data ->> 'createdAt')::bigint / 1000.0) as created_at,
  to_timestamp((data ->> 'paidAt')::bigint / 1000.0) as paid_at
from records
where collection = 'orders';

create view v_payments as
select
  r.id as order_id,
  r.data ->> 'number' as order_number,
  p ->> 'id' as id,
  p ->> 'method' as method,
  p ->> 'status' as status,
  (p ->> 'amount')::bigint as amount,
  p ->> 'reference' as reference,
  to_timestamp((p ->> 'createdAt')::bigint / 1000.0) as created_at
from records r, jsonb_array_elements(r.data -> 'payments') p
where r.collection = 'orders';

create view v_refunds as
select
  id,
  data ->> 'orderId' as order_id,
  (data ->> 'amount')::bigint as amount,
  data ->> 'reason' as reason,
  data ->> 'method' as method,
  data ->> 'staffId' as staff_id,
  data ->> 'supervisorId' as supervisor_id,
  to_timestamp((data ->> 'at')::bigint / 1000.0) as at
from records
where collection = 'refunds';
`,
  },
  {
    name: '002_booth_taps',
    sql: `
-- Every tap on Photobooth Biasa or Photobooth AI on a booth's first screen, so Laporan can set the
-- taps beside the payments. No guest is named: only when, which booth and which service.
create table booth_taps (
  id bigint generated always as identity primary key,
  at bigint not null,
  booth_id text not null,
  service text not null
);
create index booth_taps_at on booth_taps (at);
`,
  },
];
