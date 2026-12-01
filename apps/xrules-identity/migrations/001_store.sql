-- The xRules IdP store (src/store.mjs, src/adapter-pg.mjs): what oidc-provider keeps (sessions, interactions, grants,
-- codes, refresh tokens). Ids are sha256 only and payloads are AES-256-GCM under IDP_STORE_KEY.

create schema if not exists xrules_identity;
revoke all on schema xrules_identity from public;

create table if not exists xrules_identity.oidc_store (
  model        text        not null check (model ~ '^[A-Za-z]{1,40}$'),
  id_hash      bytea       not null check (octet_length(id_hash) = 32),
  payload      bytea       not null,
  grant_hash   bytea       check (grant_hash is null or octet_length(grant_hash) = 32),
  uid_hash     bytea       check (uid_hash is null or octet_length(uid_hash) = 32),
  account_id   text        check (account_id is null or length(account_id) <= 128),
  sid_hashes   bytea[]     not null default '{}',
  expires_at   timestamptz,
  consumed_at  timestamptz,
  primary key (model, id_hash)
);

create index if not exists oidc_store_grant on xrules_identity.oidc_store (model, grant_hash) where grant_hash is not null;
create index if not exists oidc_store_uid on xrules_identity.oidc_store (model, uid_hash) where uid_hash is not null;
create index if not exists oidc_store_sids on xrules_identity.oidc_store using gin (sid_hashes);
create index if not exists oidc_store_account on xrules_identity.oidc_store (account_id, model) where account_id is not null;
create index if not exists oidc_store_expires on xrules_identity.oidc_store (expires_at) where expires_at is not null;
