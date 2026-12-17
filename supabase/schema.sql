-- Oramia · schema database (Supabase / Postgres)
-- Da eseguire in: SQL Editor → New query → Run

create extension if not exists pgcrypto;

-- ===== SALONI =====
create table if not exists saloni (
  id text primary key,                              -- slug: 'barberia-dalupi'
  nome text not null,
  brand text not null default 'family' check (brand in ('barber','beauty','family','studio','classic')),
  stato text not null default 'prova' check (stato in ('prova','attivo','sospeso')),
  piano text not null default 'sito_prenotazioni',
  codice_crm text,                                  -- riferimento al vostro CRM
  gruppo text,                                      -- stesso valore = stesso titolare con più punti vendita
  dati jsonb not null default '{}',                 -- claim, intro, teamLead, cta, addr, phone, foot, est, cats, staff
  config jsonb not null default '{}',               -- services, hours, closures, lead, remind, recall, depNew, depAmt, accent, logo, photos
  creato_il timestamptz not null default now(),
  aggiornato_il timestamptz not null default now()
);

-- ===== UTENTI DEI SALONI (titolari e collaboratori) =====
create table if not exists utenti_salone (
  user_id uuid references auth.users(id) on delete cascade,
  salone_id text references saloni(id) on delete cascade,
  ruolo text not null default 'titolare' check (ruolo in ('titolare','operatore')),
  primary key (user_id, salone_id)
);

-- ===== AMMINISTRATORI ORAMIA (solo tu) =====
create table if not exists admin_oramia (
  user_id uuid primary key references auth.users(id) on delete cascade,
  nota text
);

-- ===== PRENOTAZIONI =====
create table if not exists prenotazioni (
  id text primary key default encode(gen_random_bytes(5),'hex'),
  salone_id text not null references saloni(id) on delete cascade,
  data date not null,
  inizio int not null,                              -- minuti da mezzanotte
  durata int not null,
  servizi text[] not null,                          -- id servizi del salone
  operatore text not null,                          -- id staff
  nome text not null,
  telefono text not null,
  note text,
  stato text not null default 'ok' check (stato in ('ok','done','noshow','cancel')),
  online boolean not null default true,
  token text not null default encode(gen_random_bytes(12),'hex'),  -- per il link "la tua prenotazione"
  creata_il timestamptz not null default now()
);
create index if not exists prenotazioni_salone_data on prenotazioni (salone_id, data);

-- ===== CLIENTI (note del salone sul cliente) =====
create table if not exists clienti (
  salone_id text references saloni(id) on delete cascade,
  telefono text,
  nome text,
  note text,
  primary key (salone_id, telefono)
);

-- ===== MESSAGGI (coda WhatsApp: inviati dal server, qui solo il registro) =====
create table if not exists messaggi (
  id uuid primary key default gen_random_uuid(),
  salone_id text not null references saloni(id) on delete cascade,
  telefono text not null,
  nome text,
  testo text not null,
  tipo text not null check (tipo in ('conferma','promemoria','spostamento','disdetta','richiamo')),
  programmato_il timestamptz,
  inviato_il timestamptz,
  creato_il timestamptz not null default now()
);

-- ===== SICUREZZA =====
alter table saloni enable row level security;
alter table utenti_salone enable row level security;
alter table admin_oramia enable row level security;
alter table prenotazioni enable row level security;
alter table clienti enable row level security;
alter table messaggi enable row level security;

create or replace function is_admin() returns boolean language sql stable as $$
  select exists (select 1 from admin_oramia where user_id = auth.uid());
$$;
create or replace function miei_saloni() returns setof text language sql stable as $$
  select salone_id from utenti_salone where user_id = auth.uid();
$$;

-- Saloni: il sito pubblico legge solo i saloni attivi o in prova (dati e config servono per mostrarlo)
create policy saloni_pubblici on saloni for select using (stato in ('attivo','prova') or is_admin() or id in (select miei_saloni()));
create policy saloni_modifica on saloni for update using (is_admin() or id in (select miei_saloni()));
create policy saloni_crea on saloni for insert with check (is_admin());
create policy saloni_elimina on saloni for delete using (is_admin());

create policy utenti_vedi on utenti_salone for select using (user_id = auth.uid() or is_admin());
create policy utenti_admin on utenti_salone for all using (is_admin()) with check (is_admin());
create policy admin_self on admin_oramia for select using (user_id = auth.uid());

-- Prenotazioni: chiunque può crearne una (il sito pubblico); legge solo il salone, l'admin, o chi ha il token
create policy pren_crea on prenotazioni for insert with check (true);
create policy pren_salone on prenotazioni for select using (is_admin() or salone_id in (select miei_saloni()));
create policy pren_modifica on prenotazioni for update using (is_admin() or salone_id in (select miei_saloni()));

create policy clienti_salone on clienti for all using (is_admin() or salone_id in (select miei_saloni())) with check (is_admin() or salone_id in (select miei_saloni()));
create policy msg_salone on messaggi for select using (is_admin() or salone_id in (select miei_saloni()));
create policy msg_crea on messaggi for insert with check (true);

-- ===== DISPONIBILITÀ (calcolata dal server: il sito non vede le prenotazioni altrui) =====
create or replace function occupazioni(p_salone text, p_data date)
returns table (operatore text, inizio int, durata int)
language sql security definer stable as $$
  select operatore, inizio, durata from prenotazioni
  where salone_id = p_salone and data = p_data and stato <> 'cancel';
$$;
grant execute on function occupazioni(text, date) to anon, authenticated;

-- ===== LA TUA PRENOTAZIONE (accesso con token dal link WhatsApp) =====
create or replace function prenotazione_da_token(p_token text)
returns setof prenotazioni language sql security definer stable as $$
  select * from prenotazioni where token = p_token;
$$;
create or replace function disdici_da_token(p_token text) returns void language plpgsql security definer as $$
begin
  update prenotazioni set stato = 'cancel' where token = p_token and stato = 'ok' and data >= current_date;
end $$;
create or replace function sposta_da_token(p_token text, p_data date, p_inizio int, p_operatore text) returns void language plpgsql security definer as $$
declare r prenotazioni%rowtype;
begin
  select * into r from prenotazioni where token = p_token and stato = 'ok';
  if r.id is null then raise exception 'Prenotazione non trovata'; end if;
  if exists (select 1 from prenotazioni p where p.salone_id = r.salone_id and p.data = p_data and p.operatore = p_operatore and p.stato <> 'cancel' and p.id <> r.id
             and p_inizio < p.inizio + p.durata and p_inizio + r.durata > p.inizio) then
    raise exception 'Orario non più disponibile';
  end if;
  update prenotazioni set data = p_data, inizio = p_inizio, operatore = p_operatore where id = r.id;
end $$;
grant execute on function prenotazione_da_token(text) to anon, authenticated;
grant execute on function disdici_da_token(text) to anon, authenticated;
grant execute on function sposta_da_token(text, date, int, text) to anon, authenticated;

-- ===== FOTO E LOGHI =====
insert into storage.buckets (id, name, public) values ('saloni','saloni',true) on conflict do nothing;
create policy foto_lettura on storage.objects for select using (bucket_id = 'saloni');
create policy foto_scrittura on storage.objects for insert with check (bucket_id = 'saloni' and (is_admin() or (storage.foldername(name))[1] in (select miei_saloni())));
create policy foto_cancella on storage.objects for delete using (bucket_id = 'saloni' and (is_admin() or (storage.foldername(name))[1] in (select miei_saloni())));

-- ===== v2: funzioni per il sito pubblico e per l'attivatore =====
create or replace function occupazioni_periodo(p_salone text, p_da date, p_a date)
returns table (data date, operatore text, inizio int, durata int)
language sql security definer stable as $$
  select data, operatore, inizio, durata from prenotazioni
  where salone_id = p_salone and data between p_da and p_a and stato <> 'cancel';
$$;
grant execute on function occupazioni_periodo(text, date, date) to anon, authenticated;

create or replace function prenota(p_salone text, p_data date, p_inizio int, p_durata int, p_servizi text[], p_operatore text, p_nome text, p_telefono text, p_note text, p_online boolean)
returns table (id text, token text) language plpgsql security definer as $$
declare nid text; ntok text;
begin
  if not exists (select 1 from saloni s where s.id = p_salone and s.stato in ('attivo','prova')) then raise exception 'Salone non disponibile'; end if;
  if p_data < current_date then raise exception 'Data passata'; end if;
  if exists (select 1 from prenotazioni p where p.salone_id = p_salone and p.data = p_data and p.operatore = p_operatore and p.stato <> 'cancel'
             and p_inizio < p.inizio + p.durata and p_inizio + p_durata > p.inizio) then
    raise exception 'Orario non più disponibile';
  end if;
  insert into prenotazioni (salone_id, data, inizio, durata, servizi, operatore, nome, telefono, note, online)
  values (p_salone, p_data, p_inizio, p_durata, p_servizi, p_operatore, p_nome, p_telefono, nullif(p_note,''), p_online)
  returning prenotazioni.id, prenotazioni.token into nid, ntok;
  return query select nid, ntok;
end $$;
grant execute on function prenota(text, date, int, int, text[], text, text, text, text, boolean) to anon, authenticated;

create or replace function collega_titolare(p_email text, p_salone text) returns text language plpgsql security definer as $$
declare uid uuid;
begin
  if not is_admin() then raise exception 'Solo amministratore'; end if;
  select id into uid from auth.users where lower(email) = lower(trim(p_email));
  if uid is null then return 'Nessun account con questa email: il titolare deve prima creare l''account dalla pagina di accesso.'; end if;
  insert into utenti_salone (user_id, salone_id, ruolo) values (uid, p_salone, 'titolare') on conflict do nothing;
  return 'ok';
end $$;
grant execute on function collega_titolare(text, text) to authenticated;

-- L'account con questa email diventa amministratore Oramia appena si registra
create or replace function oramia_nuovo_utente() returns trigger language plpgsql security definer as $$
begin
  if lower(new.email) = 'danielelupi59@gmail.com' then
    insert into admin_oramia (user_id, nota) values (new.id, 'Titolare Oramia') on conflict do nothing;
  end if;
  return new;
end $$;
drop trigger if exists oramia_nuovo_utente on auth.users;
create trigger oramia_nuovo_utente after insert on auth.users for each row execute function oramia_nuovo_utente();

-- ===== v3: richieste di attivazione dalla vetrina =====
create table if not exists richieste (
  id uuid primary key default gen_random_uuid(),
  salone text not null, tipo text[] not null default '{}', citta text, nome text, telefono text not null,
  gestita boolean not null default false,
  creato_il timestamptz not null default now()
);
alter table richieste enable row level security;
create policy richieste_crea on richieste for insert with check (true);
create policy richieste_admin on richieste for select using (is_admin());
create policy richieste_admin_upd on richieste for update using (is_admin());

-- ===== v4: licenze (prova 30 giorni, pagato fino al) =====
alter table saloni add column if not exists prova_fino date not null default (current_date + 30);
alter table saloni add column if not exists pagato_fino date;
create or replace function salone_attivo(s saloni) returns boolean language sql immutable as $$
  select (s.stato = 'attivo' and (s.pagato_fino is null or s.pagato_fino >= current_date))
      or (s.stato = 'prova' and s.prova_fino >= current_date);
$$;
create or replace function prenota(p_salone text, p_data date, p_inizio int, p_durata int, p_servizi text[], p_operatore text, p_nome text, p_telefono text, p_note text, p_online boolean)
returns table (id text, token text) language plpgsql security definer as $$
declare nid text; ntok text;
begin
  if not exists (select 1 from saloni s where s.id = p_salone and salone_attivo(s)) then raise exception 'Il salone non accetta prenotazioni online in questo momento'; end if;
  if p_data < current_date then raise exception 'Data passata'; end if;
  if exists (select 1 from prenotazioni p where p.salone_id = p_salone and p.data = p_data and p.operatore = p_operatore and p.stato <> 'cancel'
             and p_inizio < p.inizio + p.durata and p_inizio + p_durata > p.inizio) then
    raise exception 'Orario non più disponibile';
  end if;
  insert into prenotazioni (salone_id, data, inizio, durata, servizi, operatore, nome, telefono, note, online)
  values (p_salone, p_data, p_inizio, p_durata, p_servizi, p_operatore, p_nome, p_telefono, nullif(p_note,''), p_online)
  returning prenotazioni.id, prenotazioni.token into nid, ntok;
  return query select nid, ntok;
end $$;
-- Solo l'amministratore può toccare stato e date di licenza (il titolare può aggiornare solo dati/config)
create or replace function licenza(p_salone text, p_stato text, p_mesi int) returns saloni language plpgsql security definer as $$
declare r saloni;
begin
  if not is_admin() then raise exception 'Solo amministratore'; end if;
  update saloni set stato = coalesce(p_stato, stato),
    pagato_fino = case when p_mesi > 0 then (greatest(coalesce(pagato_fino, current_date), current_date) + (p_mesi || ' months')::interval)::date else pagato_fino end
  where id = p_salone returning * into r;
  return r;
end $$;
grant execute on function licenza(text, text, int) to authenticated;

-- ===== v9: coda WhatsApp (esito, tentativi) + cron ogni 5 minuti =====
alter table messaggi add column if not exists esito text;
alter table messaggi add column if not exists tentativi int not null default 0;
create extension if not exists pg_cron;
create extension if not exists pg_net;
-- il cron chiama la funzione "wa" (il token è la chiave pubblicabile: la funzione usa internamente la service key)
select cron.schedule('oramia-wa', '*/5 * * * *', $$
  select net.http_post(url := 'https://qlcjwilewgrdbwkmrwih.supabase.co/functions/v1/wa',
    headers := '{"Content-Type":"application/json","Authorization":"Bearer sb_publishable_LmkrU2t8eSP3siDSgyUL8w_yGeOH2Fk"}'::jsonb, body := '{}'::jsonb);
$$);

-- v10: fix ricorsione RLS su utenti_salone (il titolare non vedeva i propri saloni)
create or replace function public.e_titolare_di(p_salone text) returns boolean language sql stable security definer set search_path=public as $$ select exists(select 1 from utenti_salone where user_id=auth.uid() and salone_id=p_salone and ruolo='titolare') $$;
create or replace function public.miei_ruoli() returns table(salone_id text, ruolo text) language sql stable security definer set search_path=public as $$ select salone_id, ruolo from utenti_salone where user_id=auth.uid() $$;
create or replace function public.miei_saloni() returns setof text language sql stable security definer set search_path=public as $$ select salone_id from utenti_salone where user_id=auth.uid() $$;
drop policy if exists utenti_vedi on utenti_salone;
create policy utenti_vedi on utenti_salone for select using (user_id=auth.uid() or is_admin() or e_titolare_di(salone_id));
drop policy if exists utenti_rimuovi on utenti_salone;
create policy utenti_rimuovi on utenti_salone for delete using (is_admin() or (ruolo='operatore' and e_titolare_di(salone_id)));
grant execute on function public.e_titolare_di(text), public.miei_ruoli(), public.miei_saloni() to anon, authenticated;

-- v11: 2FA admin — is_admin() vale solo con sessione aal2 se l'utente ha un fattore TOTP verificato
create or replace function public.is_admin() returns boolean language sql stable security definer set search_path=public as $$
  select exists(select 1 from admin_oramia where user_id=auth.uid())
     and (coalesce(auth.jwt()->>'aal','aal1')='aal2'
          or not exists(select 1 from auth.mfa_factors f where f.user_id=auth.uid() and f.status='verified'));
$$;
grant execute on function public.is_admin() to anon, authenticated;

-- ===== v12: notifiche push (FCM) =====
create table if not exists dispositivi (
  token text primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  app text not null check (app in ('pro','admin')),
  piattaforma text, aggiornato_il timestamptz not null default now()
);
alter table dispositivi enable row level security;
create policy dispositivi_mio on dispositivi for all using (user_id = auth.uid()) with check (user_id = auth.uid());
-- impostazioni private: URL funzione e segreto condiviso con la funzione push
create table if not exists impostazioni_private (chiave text primary key, valore text not null);
alter table impostazioni_private enable row level security; -- nessuna policy: solo service role e trigger (security definer)
insert into impostazioni_private values ('push_url','https://qlcjwilewgrdbwkmrwih.supabase.co/functions/v1/push') on conflict do nothing;
insert into impostazioni_private values ('push_secret', encode(gen_random_bytes(24),'hex')) on conflict do nothing;
create or replace function public.notifica_push(p_app text, p_salone text, p_titolo text, p_testo text, p_dati jsonb default '{}'::jsonb) returns void language plpgsql security definer set search_path=public as $$
declare u text; s text; begin
  select valore into u from impostazioni_private where chiave='push_url';
  select valore into s from impostazioni_private where chiave='push_secret';
  if u is null then return; end if;
  perform net.http_post(url := u, headers := jsonb_build_object('Content-Type','application/json','x-push-secret',coalesce(s,'')),
    body := jsonb_build_object('app',p_app,'salone_id',p_salone,'titolo',p_titolo,'testo',p_testo,'dati',p_dati));
exception when others then null; end $$;
-- titolari/operatori: nuove prenotazioni, spostamenti, disdette
create or replace function public.pren_push() returns trigger language plpgsql security definer set search_path=public as $$
declare nome_s text; quando text; begin
  select nome into nome_s from saloni where id = new.salone_id;
  quando := to_char(new.data,'DD/MM') || ' ore ' || lpad((new.inizio/60)::text,2,'0') || ':' || lpad((new.inizio%60)::text,2,'0');
  if tg_op = 'INSERT' and new.online then
    if new.stato = 'pending' then perform notifica_push('pro', new.salone_id, 'Richiesta da confermare · '||nome_s, new.nome||' chiede '||quando, jsonb_build_object('salone',new.salone_id,'pren',new.id));
    else perform notifica_push('pro', new.salone_id, 'Nuova prenotazione · '||nome_s, new.nome||' · '||quando, jsonb_build_object('salone',new.salone_id,'pren',new.id)); end if;
  elsif tg_op = 'UPDATE' then
    if new.stato = 'cancel' and old.stato <> 'cancel' and auth.uid() is null then
      perform notifica_push('pro', new.salone_id, 'Disdetta · '||nome_s, new.nome||' ha disdetto '||quando, jsonb_build_object('salone',new.salone_id,'pren',new.id));
    elsif (new.data <> old.data or new.inizio <> old.inizio) and auth.uid() is null then
      perform notifica_push('pro', new.salone_id, 'Spostamento · '||nome_s, new.nome||' ora '||quando, jsonb_build_object('salone',new.salone_id,'pren',new.id));
    end if;
  end if;
  return new;
end $$;
drop trigger if exists pren_push on prenotazioni;
create trigger pren_push after insert or update on prenotazioni for each row execute function pren_push();
-- amministratore: richieste di demo/attivazione dalla vetrina
create or replace function public.richiesta_push() returns trigger language plpgsql security definer set search_path=public as $$
begin
  perform notifica_push('admin', null, 'Richiesta di attivazione', coalesce(new.salone,'')||' · '||coalesce(new.citta,'')||' · '||coalesce(new.nome,'')||' '||new.telefono, jsonb_build_object('richiesta',new.id::text));
  return new;
end $$;
drop trigger if exists richiesta_push on richieste;
create trigger richiesta_push after insert on richieste for each row execute function richiesta_push();

-- v13: i trigger di protezione decidono in base al ruolo della RICHIESTA (anon/authenticated), non all'utente del database
-- (prima, essendo security definer, si auto-esentavano: un titolare poteva cambiare stato/piano del proprio salone)
create or replace function public.richiesta_api() returns boolean language sql stable as $$ select coalesce(auth.role(),'') in ('anon','authenticated') $$;
create or replace function public.saloni_protezione() returns trigger language plpgsql security definer set search_path=public as $$
begin
  if not richiesta_api() or is_admin() then return new; end if;
  if new.stato is distinct from old.stato or new.prova_fino is distinct from old.prova_fino or new.pagato_fino is distinct from old.pagato_fino or new.id <> old.id or new.gruppo is distinct from old.gruppo or new.codice_crm is distinct from old.codice_crm or new.addon_look is distinct from old.addon_look or new.addon_custom is distinct from old.addon_custom or new.piano is distinct from old.piano or new.dominio is distinct from old.dominio or new.codice is distinct from old.codice then
    raise exception 'Campo riservato a Oramia';
  end if;
  return new;
end $$;
create or replace function public.pren_protezione() returns trigger language plpgsql security definer set search_path=public as $$
declare r text; begin
  if not richiesta_api() or is_admin() then return new; end if;
  select ruolo into r from utenti_salone where user_id = auth.uid() and salone_id = old.salone_id;
  if r = 'operatore' and (new.data <> old.data or new.inizio <> old.inizio or new.durata <> old.durata or new.servizi <> old.servizi or new.operatore <> old.operatore or new.nome <> old.nome or new.telefono <> old.telefono or new.salone_id <> old.salone_id) then
    raise exception 'Gli operatori possono solo accettare, rifiutare o chiudere gli appuntamenti';
  end if;
  return new;
end $$;

-- v14: anteprima del look allegata alla prenotazione (bucket pubblico "look" + colonna look_url)
alter table prenotazioni add column if not exists look_url text;
insert into storage.buckets (id, name, public) values ('look','look', true) on conflict (id) do nothing;
create policy look_upload on storage.objects for insert to anon, authenticated with check (bucket_id = 'look');
create policy look_read on storage.objects for select to anon, authenticated using (bucket_id = 'look');
create or replace function public.allega_look(p_token text, p_url text) returns void language sql security definer set search_path=public as $$
  update prenotazioni set look_url = p_url where token = p_token and look_url is null and p_url like 'https://%';
$$;
grant execute on function public.allega_look(text,text) to anon, authenticated;

-- v15: caparra / carta a garanzia (Stripe)
alter table prenotazioni add column if not exists caparra_cents int, add column if not exists caparra_stato text, add column if not exists stripe_pi text, add column if not exists stripe_cust text, add column if not exists stripe_pm text;
create or replace function public.cliente_nuovo(p_salone text, p_telefono text) returns boolean language sql stable security definer set search_path=public as $$
  select not exists (select 1 from prenotazioni where salone_id = p_salone and regexp_replace(telefono,'\D','','g') = regexp_replace(p_telefono,'\D','','g') and stato = 'done');
$$;
grant execute on function public.cliente_nuovo(text,text) to anon, authenticated;
