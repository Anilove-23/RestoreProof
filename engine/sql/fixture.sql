CREATE ROLE restoreproof_reader LOGIN PASSWORD :'reader_password' NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
CREATE ROLE restoreproof_writer LOGIN PASSWORD :'writer_password' NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;

CREATE TABLE public.orders_archive (id integer PRIMARY KEY, amount_cents integer NOT NULL, currency text NOT NULL, status text NOT NULL);
CREATE TABLE public.orders_recent (id integer PRIMARY KEY, amount_cents integer NOT NULL, currency text NOT NULL, status text NOT NULL);
CREATE TABLE public.scratch (marker text NOT NULL);
CREATE VIEW public.shop_orders AS
 SELECT id, amount_cents, currency, status FROM public.orders_archive
 UNION ALL
 SELECT id, amount_cents, currency, status FROM public.orders_recent;
GRANT USAGE ON SCHEMA public TO restoreproof_reader;
GRANT SELECT ON public.shop_orders TO restoreproof_reader;
GRANT INSERT, UPDATE, DELETE ON public.orders_archive, public.orders_recent, public.scratch TO restoreproof_writer;
