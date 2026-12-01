-- Tijuco Promoções v1.4: métricas das ofertas
-- Rode UMA vez em Supabase > SQL Editor > New query > Run (depois do 005).
--
-- Conta, para cada oferta:
--   * visualizacao     — alguém abriu os detalhes da oferta;
--   * whatsapp         — alguém tocou em "WhatsApp" para falar com a loja;
--   * compartilhamento — alguém tocou em "Compartilhar".
--
-- Os eventos são anônimos: guardam só um código aleatório do navegador ou do
-- aparelho (visitante), sem nome, e-mail ou conta. As visitas do próprio
-- lojista às suas ofertas não contam. Cliques repetidos da mesma pessoa na
-- mesma oferta, em 30 minutos, contam uma vez só.


-- 1. Tabela de eventos -------------------------------------------------------

create table if not exists public.eventos_oferta (
  id bigint generated always as identity primary key,
  promocao_id uuid not null references public.promocoes(id) on delete cascade,
  loja_id uuid not null references public.lojas(id) on delete cascade,
  tipo text not null check (tipo in ('visualizacao', 'whatsapp', 'compartilhamento')),
  origem text not null check (origem in ('site', 'app')),
  visitante text not null check (char_length(visitante) between 8 and 64),
  created_at timestamptz not null default now()
);

create index if not exists eventos_oferta_loja_idx on public.eventos_oferta (loja_id, created_at);
create index if not exists eventos_oferta_promocao_idx on public.eventos_oferta (promocao_id, tipo, created_at);
create index if not exists eventos_oferta_visitante_idx on public.eventos_oferta (visitante, created_at);

-- Ninguém lê nem grava direto: tudo passa pelas funções abaixo.
alter table public.eventos_oferta enable row level security;

drop policy if exists "eventos_select_admin" on public.eventos_oferta;
create policy "eventos_select_admin" on public.eventos_oferta
  for select to authenticated using ((select public.is_admin()));


-- 2. Registrar um evento (site e aplicativo) ---------------------------------

create or replace function public.registrar_evento(
  p_promocao uuid, p_tipo text, p_origem text, p_visitante text
) returns void language plpgsql security definer set search_path = '' as $$
declare v_loja uuid;
begin
  if p_tipo not in ('visualizacao', 'whatsapp', 'compartilhamento')
     or p_origem not in ('site', 'app')
     or char_length(coalesce(p_visitante, '')) not between 8 and 64 then
    return;
  end if;

  -- Só ofertas visíveis ao público.
  select p.loja_id into v_loja
    from public.promocoes p
    join public.lojas l on l.id = p.loja_id
   where p.id = p_promocao and p.ativa and not p.bloqueada and not l.suspensa;
  if v_loja is null then return; end if;

  -- O lojista vendo a própria oferta não conta.
  if v_loja = (select auth.uid()) then return; end if;

  -- A mesma pessoa, na mesma oferta e ação, conta uma vez a cada 30 minutos.
  if exists (
    select 1 from public.eventos_oferta
     where visitante = p_visitante and promocao_id = p_promocao and tipo = p_tipo
       and created_at > now() - interval '30 minutes'
  ) then return; end if;

  -- Limite contra abuso: no máximo 200 eventos por visitante por hora.
  if (select count(*) from public.eventos_oferta
       where visitante = p_visitante and created_at > now() - interval '1 hour') >= 200 then
    return;
  end if;

  insert into public.eventos_oferta (promocao_id, loja_id, tipo, origem, visitante)
  values (p_promocao, v_loja, p_tipo, p_origem, p_visitante);
end $$;


-- 3. Relatório do lojista ----------------------------------------------------

create or replace function public.minhas_metricas(p_dias int default 30)
returns json language plpgsql stable security definer set search_path = '' as $$
declare
  v_loja uuid := (select auth.uid());
  v_dias int := least(greatest(coalesce(p_dias, 30), 1), 365);
  v_hoje date := (now() at time zone 'America/Sao_Paulo')::date;
  v_inicio timestamptz := ((v_hoje - (v_dias - 1))::timestamp at time zone 'America/Sao_Paulo');
  v_anterior timestamptz := ((v_hoje - (2 * v_dias - 1))::timestamp at time zone 'America/Sao_Paulo');
  r json;
begin
  if v_loja is null then raise exception 'Faça login para ver as métricas.'; end if;

  select json_build_object(
    'dias', v_dias,
    'totais', (
      select json_build_object(
        'visualizacoes', count(*) filter (where tipo = 'visualizacao'),
        'visitantes', count(distinct visitante) filter (where tipo = 'visualizacao'),
        'whatsapp', count(*) filter (where tipo = 'whatsapp'),
        'compartilhamentos', count(*) filter (where tipo = 'compartilhamento'))
        from public.eventos_oferta
       where loja_id = v_loja and created_at >= v_inicio),
    'anterior', (
      select json_build_object(
        'visualizacoes', count(*) filter (where tipo = 'visualizacao'),
        'whatsapp', count(*) filter (where tipo = 'whatsapp'))
        from public.eventos_oferta
       where loja_id = v_loja and created_at >= v_anterior and created_at < v_inicio),
    'diario', (
      select coalesce(json_agg(json_build_object('dia', d.dia, 'visualizacoes', coalesce(e.v, 0), 'whatsapp', coalesce(e.w, 0)) order by d.dia), '[]'::json)
        from (select generate_series(v_hoje - (v_dias - 1), v_hoje, interval '1 day')::date as dia) d
        left join (
          select (created_at at time zone 'America/Sao_Paulo')::date as dia,
                 count(*) filter (where tipo = 'visualizacao') as v,
                 count(*) filter (where tipo = 'whatsapp') as w
            from public.eventos_oferta
           where loja_id = v_loja and created_at >= v_inicio
           group by 1) e on e.dia = d.dia),
    'ofertas', (
      select coalesce(json_agg(x order by x.visualizacoes desc, x.whatsapp desc), '[]'::json) from (
        select p.id, p.titulo,
               count(e.id) filter (where e.tipo = 'visualizacao') as visualizacoes,
               count(e.id) filter (where e.tipo = 'whatsapp') as whatsapp,
               count(e.id) filter (where e.tipo = 'compartilhamento') as compartilhamentos
          from public.promocoes p
          left join public.eventos_oferta e on e.promocao_id = p.id and e.created_at >= v_inicio
         where p.loja_id = v_loja
         group by p.id, p.titulo) x)
  ) into r;
  return r;
end $$;


-- 4. Relatório do administrador ---------------------------------------------

create or replace function public.admin_metricas(p_dias int default 30)
returns json language plpgsql stable security definer set search_path = '' as $$
declare
  v_dias int := least(greatest(coalesce(p_dias, 30), 1), 365);
  v_hoje date := (now() at time zone 'America/Sao_Paulo')::date;
  v_inicio timestamptz := ((v_hoje - (v_dias - 1))::timestamp at time zone 'America/Sao_Paulo');
  v_anterior timestamptz := ((v_hoje - (2 * v_dias - 1))::timestamp at time zone 'America/Sao_Paulo');
  r json;
begin
  perform public.admin_exigir();

  select json_build_object(
    'dias', v_dias,
    'totais', (
      select json_build_object(
        'visualizacoes', count(*) filter (where tipo = 'visualizacao'),
        'visitantes', count(distinct visitante),
        'whatsapp', count(*) filter (where tipo = 'whatsapp'),
        'compartilhamentos', count(*) filter (where tipo = 'compartilhamento'),
        'site', count(*) filter (where origem = 'site'),
        'app', count(*) filter (where origem = 'app'))
        from public.eventos_oferta where created_at >= v_inicio),
    'anterior', (
      select json_build_object(
        'visualizacoes', count(*) filter (where tipo = 'visualizacao'),
        'whatsapp', count(*) filter (where tipo = 'whatsapp'))
        from public.eventos_oferta where created_at >= v_anterior and created_at < v_inicio),
    'diario', (
      select coalesce(json_agg(json_build_object('dia', d.dia, 'visualizacoes', coalesce(e.v, 0), 'whatsapp', coalesce(e.w, 0)) order by d.dia), '[]'::json)
        from (select generate_series(v_hoje - (v_dias - 1), v_hoje, interval '1 day')::date as dia) d
        left join (
          select (created_at at time zone 'America/Sao_Paulo')::date as dia,
                 count(*) filter (where tipo = 'visualizacao') as v,
                 count(*) filter (where tipo = 'whatsapp') as w
            from public.eventos_oferta where created_at >= v_inicio
           group by 1) e on e.dia = d.dia),
    'top_ofertas', (
      select coalesce(json_agg(x), '[]'::json) from (
        select p.id, p.titulo, l.nome_loja,
               count(*) filter (where e.tipo = 'visualizacao') as visualizacoes,
               count(*) filter (where e.tipo = 'whatsapp') as whatsapp
          from public.eventos_oferta e
          join public.promocoes p on p.id = e.promocao_id
          join public.lojas l on l.id = e.loja_id
         where e.created_at >= v_inicio
         group by p.id, p.titulo, l.nome_loja
         order by 4 desc, 5 desc
         limit 10) x),
    'top_lojas', (
      select coalesce(json_agg(x), '[]'::json) from (
        select l.id, l.nome_loja,
               count(*) filter (where e.tipo = 'visualizacao') as visualizacoes,
               count(*) filter (where e.tipo = 'whatsapp') as whatsapp
          from public.eventos_oferta e
          join public.lojas l on l.id = e.loja_id
         where e.created_at >= v_inicio
         group by l.id, l.nome_loja
         order by 3 desc, 4 desc
         limit 10) x)
  ) into r;
  return r;
end $$;


-- 5. Permissões --------------------------------------------------------------

revoke all on function public.registrar_evento(uuid, text, text, text) from public;
revoke all on function public.minhas_metricas(int) from public, anon;
revoke all on function public.admin_metricas(int) from public, anon;

grant execute on function public.registrar_evento(uuid, text, text, text) to anon, authenticated;
grant execute on function public.minhas_metricas(int) to authenticated;
grant execute on function public.admin_metricas(int) to authenticated;
