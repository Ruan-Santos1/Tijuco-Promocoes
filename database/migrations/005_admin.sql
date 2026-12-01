-- Tijuco Promoções v1.3: painel do administrador
-- Rode UMA vez em Supabase > SQL Editor > New query > Run (depois do 004).
--
-- O que este script cria:
--   * tabela admins (quem é administrador) e a função is_admin();
--   * suspensão de lojas e bloqueio de ofertas pela moderação;
--   * registro de ações dos administradores (admin_log);
--   * funções admin_* usadas pela página web/admin.html.
--
-- Toda ação do administrador passa por uma função do banco que confere
-- se a pessoa é admin e grava o registro. O lojista não consegue
-- desfazer uma suspensão ou um bloqueio pelo site ou pelo aplicativo.
--
-- Para tornar alguém administrador (só pelo SQL Editor):
--   insert into public.admins (user_id)
--   select id from auth.users where email = 'email-do-admin@exemplo.com';


-- 1. Administradores ---------------------------------------------------------

create table if not exists public.admins (
  user_id uuid primary key references auth.users(id) on delete cascade,
  created_at timestamptz not null default now()
);

alter table public.admins enable row level security;

drop policy if exists "admins_select_proprio" on public.admins;
create policy "admins_select_proprio" on public.admins
  for select to authenticated using ((select auth.uid()) = user_id);

create or replace function public.is_admin()
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.admins where user_id = (select auth.uid()));
$$;

revoke all on function public.is_admin() from public;
grant execute on function public.is_admin() to authenticated;


-- 2. Suspensão de lojas e bloqueio de ofertas --------------------------------

alter table public.lojas add column if not exists suspensa boolean not null default false;
alter table public.lojas add column if not exists suspensa_motivo text;

alter table public.promocoes add column if not exists bloqueada boolean not null default false;
alter table public.promocoes add column if not exists bloqueio_motivo text;

alter table public.denuncias add column if not exists resolvida_em timestamptz;
-- status da denúncia: pendente | procedente | descartada


-- 3. Registro de ações -------------------------------------------------------

create table if not exists public.admin_log (
  id bigint generated always as identity primary key,
  admin_id uuid references auth.users(id) on delete set null,
  acao text not null,
  alvo_tipo text not null,
  alvo_id text,
  alvo_nome text,
  detalhe text,
  created_at timestamptz not null default now()
);

alter table public.admin_log enable row level security;

drop policy if exists "admin_log_select_admin" on public.admin_log;
create policy "admin_log_select_admin" on public.admin_log
  for select to authenticated using ((select public.is_admin()));

create index if not exists admin_log_admin_id_idx on public.admin_log (admin_id);
create index if not exists admin_log_created_at_idx on public.admin_log (created_at desc);


-- 4. O público não vê ofertas bloqueadas nem de lojas suspensas -------------

drop policy if exists "promocoes_select_ativas_ou_proprias" on public.promocoes;
create policy "promocoes_select_ativas_ou_proprias" on public.promocoes
  for select using (
    (
      ativa and not bloqueada
      and not exists (select 1 from public.lojas l where l.id = promocoes.loja_id and l.suspensa)
    )
    or loja_id = (select auth.uid())
  );

-- Loja suspensa não publica ofertas novas.
drop policy if exists "promocoes_insert_proprio" on public.promocoes;
create policy "promocoes_insert_proprio" on public.promocoes
  for insert with check (
    (select auth.uid()) = loja_id
    and not exists (select 1 from public.lojas l where l.id = promocoes.loja_id and l.suspensa)
  );


-- 5. Só a moderação muda suspensão e bloqueio --------------------------------
-- Pelo site e pelo aplicativo (papéis anon e authenticated) esses campos não
-- podem ser alterados. As funções admin_* rodam como dono do banco e passam.

create or replace function public.proteger_moderacao_promocao()
returns trigger language plpgsql set search_path = '' as $$
begin
  if current_user in ('anon', 'authenticated') then
    if tg_op = 'INSERT' then
      new.bloqueada := false;
      new.bloqueio_motivo := null;
    elsif new.bloqueada is distinct from old.bloqueada
       or new.bloqueio_motivo is distinct from old.bloqueio_motivo then
      raise exception 'Esta oferta foi bloqueada pela moderação e só o administrador pode liberá-la.';
    end if;
  end if;
  return new;
end $$;

drop trigger if exists trg_bloquear_reativacao on public.promocoes;
drop function if exists public.bloquear_reativacao();

drop trigger if exists trg_proteger_moderacao on public.promocoes;
create trigger trg_proteger_moderacao before insert or update on public.promocoes
  for each row execute function public.proteger_moderacao_promocao();

create or replace function public.proteger_moderacao_loja()
returns trigger language plpgsql set search_path = '' as $$
begin
  if current_user in ('anon', 'authenticated') then
    if tg_op = 'INSERT' then
      new.suspensa := false;
      new.suspensa_motivo := null;
    elsif new.suspensa is distinct from old.suspensa
       or new.suspensa_motivo is distinct from old.suspensa_motivo then
      raise exception 'A suspensão da loja só pode ser alterada pelo administrador.';
    end if;
  end if;
  return new;
end $$;

drop trigger if exists trg_proteger_moderacao on public.lojas;
create trigger trg_proteger_moderacao before insert or update on public.lojas
  for each row execute function public.proteger_moderacao_loja();

-- Com 3 denúncias pendentes, a oferta fica bloqueada até a análise.
create or replace function public.ocultar_promocao_denunciada()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if (select count(*) from public.denuncias
       where promocao_id = new.promocao_id and status = 'pendente') >= 3 then
    update public.promocoes
       set bloqueada = true, bloqueio_motivo = 'Em análise por denúncias'
     where id::text = new.promocao_id and not bloqueada;
  end if;
  return new;
end $$;


-- 6. Fotos: o administrador pode apagar a foto de uma oferta removida ------

drop policy if exists "fotos_delete_proprio" on storage.objects;
create policy "fotos_delete_proprio" on storage.objects
  for delete to authenticated using (
    bucket_id = 'promocoes'
    and (
      (storage.foldername(name))[1] = ((select auth.uid()))::text
      or (select public.is_admin())
    )
  );


-- 7. Funções do painel -------------------------------------------------------

create or replace function public.admin_exigir()
returns void language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_admin() then
    raise exception 'Acesso restrito ao administrador.' using errcode = '42501';
  end if;
end $$;

create or replace function public.admin_registrar(
  p_acao text, p_tipo text, p_alvo text, p_nome text, p_detalhe text
) returns void language sql security definer set search_path = '' as $$
  insert into public.admin_log (admin_id, acao, alvo_tipo, alvo_id, alvo_nome, detalhe)
  values ((select auth.uid()), p_acao, p_tipo, p_alvo, p_nome, nullif(trim(p_detalhe), ''));
$$;

-- Números do painel inicial.
create or replace function public.admin_painel()
returns json language plpgsql stable security definer set search_path = '' as $$
declare r json;
begin
  perform public.admin_exigir();
  select json_build_object(
    'lojas',             (select count(*) from public.lojas),
    'lojas_suspensas',   (select count(*) from public.lojas where suspensa),
    'lojas_7d',          (select count(*) from public.lojas where created_at > now() - interval '7 days'),
    'clientes',          (select count(*) from public.clientes),
    'clientes_7d',       (select count(*) from public.clientes where created_at > now() - interval '7 days'),
    'ofertas',           (select count(*) from public.promocoes),
    'ofertas_no_ar',     (select count(*) from public.promocoes p
                            join public.lojas l on l.id = p.loja_id
                           where p.ativa and not p.bloqueada and not l.suspensa
                             and (p.validade is null or p.validade >= current_date)),
    'ofertas_pausadas',  (select count(*) from public.promocoes where not ativa),
    'ofertas_vencidas',  (select count(*) from public.promocoes where validade < current_date),
    'ofertas_bloqueadas',(select count(*) from public.promocoes where bloqueada),
    'ofertas_7d',        (select count(*) from public.promocoes where created_at > now() - interval '7 days'),
    'denuncias_pendentes',(select count(*) from public.denuncias where status = 'pendente'),
    'categorias',        (select coalesce(json_agg(c order by c.total desc), '[]'::json) from (
                            select coalesce(categoria, 'Outros') as categoria, count(*) as total
                              from public.promocoes group by 1) c)
  ) into r;
  return r;
end $$;

-- Lojas com dados de contato e contagem de ofertas.
create or replace function public.admin_lojas()
returns table (
  id uuid, nome_loja text, categoria_loja text, telefone text, cidade text, bairro text,
  endereco text, instagram text, email text, responsavel text, documento text,
  created_at timestamptz, ultimo_acesso timestamptz, suspensa boolean, suspensa_motivo text,
  ofertas bigint, ofertas_ativas bigint
) language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.admin_exigir();
  return query
    select l.id, l.nome_loja, l.categoria_loja, l.telefone, l.cidade, l.bairro,
           l.endereco, l.instagram, u.email::text, lp.responsavel, lp.documento,
           l.created_at, u.last_sign_in_at, l.suspensa, l.suspensa_motivo,
           (select count(*) from public.promocoes p where p.loja_id = l.id),
           (select count(*) from public.promocoes p where p.loja_id = l.id and p.ativa and not p.bloqueada)
      from public.lojas l
      left join auth.users u on u.id = l.id
      left join public.lojas_privado lp on lp.id = l.id
     order by l.created_at desc;
end $$;

-- Todas as ofertas, de todas as lojas.
create or replace function public.admin_promocoes()
returns table (
  id uuid, loja_id uuid, nome_loja text, titulo text, descricao text, preco numeric,
  preco_original numeric, imagem_url text, categoria text, validade date, ativa boolean,
  bloqueada boolean, bloqueio_motivo text, created_at timestamptz, denuncias_pendentes bigint
) language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.admin_exigir();
  return query
    select p.id, p.loja_id, l.nome_loja, p.titulo, p.descricao, p.preco, p.preco_original,
           p.imagem_url, p.categoria, p.validade, p.ativa, p.bloqueada, p.bloqueio_motivo,
           p.created_at,
           (select count(*) from public.denuncias d where d.promocao_id = p.id::text and d.status = 'pendente')
      from public.promocoes p
      left join public.lojas l on l.id = p.loja_id
     order by p.created_at desc;
end $$;

-- Denúncias com a oferta e a loja.
create or replace function public.admin_denuncias()
returns table (
  id uuid, promocao_id text, titulo text, imagem_url text, nome_loja text, loja_id uuid,
  motivo text, detalhe text, status text, created_at timestamptz, resolvida_em timestamptz,
  oferta_bloqueada boolean
) language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.admin_exigir();
  return query
    select d.id, d.promocao_id, p.titulo, p.imagem_url, l.nome_loja, coalesce(p.loja_id, d.loja_id),
           d.motivo, d.detalhe, d.status, d.created_at, d.resolvida_em, p.bloqueada
      from public.denuncias d
      left join public.promocoes p on p.id::text = d.promocao_id
      left join public.lojas l on l.id = coalesce(p.loja_id, d.loja_id)
     order by (d.status = 'pendente') desc, d.created_at desc;
end $$;

-- Registro das últimas ações.
create or replace function public.admin_registro(p_limite int default 100)
returns table (
  id bigint, created_at timestamptz, admin_email text, acao text, alvo_tipo text,
  alvo_nome text, detalhe text
) language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.admin_exigir();
  return query
    select g.id, g.created_at, u.email::text, g.acao, g.alvo_tipo, g.alvo_nome, g.detalhe
      from public.admin_log g
      left join auth.users u on u.id = g.admin_id
     order by g.created_at desc
     limit least(greatest(p_limite, 1), 500);
end $$;

-- Suspender ou reativar uma loja.
create or replace function public.admin_suspender_loja(p_loja uuid, p_suspender boolean, p_motivo text default null)
returns void language plpgsql security definer set search_path = '' as $$
declare v_nome text;
begin
  perform public.admin_exigir();
  if p_suspender and coalesce(trim(p_motivo), '') = '' then
    raise exception 'Informe o motivo da suspensão.';
  end if;
  update public.lojas
     set suspensa = p_suspender,
         suspensa_motivo = case when p_suspender then trim(p_motivo) end
   where id = p_loja
  returning nome_loja into v_nome;
  if not found then raise exception 'Loja não encontrada.'; end if;
  perform public.admin_registrar(case when p_suspender then 'Suspendeu loja' else 'Reativou loja' end,
                                 'loja', p_loja::text, v_nome, p_motivo);
end $$;

-- Bloquear ou liberar uma oferta.
create or replace function public.admin_bloquear_promocao(p_promocao uuid, p_bloquear boolean, p_motivo text default null)
returns void language plpgsql security definer set search_path = '' as $$
declare v_titulo text;
begin
  perform public.admin_exigir();
  if p_bloquear and coalesce(trim(p_motivo), '') = '' then
    raise exception 'Informe o motivo do bloqueio.';
  end if;
  update public.promocoes
     set bloqueada = p_bloquear,
         bloqueio_motivo = case when p_bloquear then trim(p_motivo) end
   where id = p_promocao
  returning titulo into v_titulo;
  if not found then raise exception 'Oferta não encontrada.'; end if;
  perform public.admin_registrar(case when p_bloquear then 'Bloqueou oferta' else 'Liberou oferta' end,
                                 'oferta', p_promocao::text, v_titulo, p_motivo);
end $$;

-- Excluir uma oferta. Devolve o endereço da foto para o painel apagá-la do Storage.
create or replace function public.admin_excluir_promocao(p_promocao uuid, p_motivo text default null)
returns text language plpgsql security definer set search_path = '' as $$
declare v_titulo text; v_imagem text;
begin
  perform public.admin_exigir();
  delete from public.promocoes where id = p_promocao returning titulo, imagem_url into v_titulo, v_imagem;
  if not found then raise exception 'Oferta não encontrada.'; end if;
  update public.denuncias set status = 'procedente', resolvida_em = now()
   where promocao_id = p_promocao::text and status = 'pendente';
  perform public.admin_registrar('Excluiu oferta', 'oferta', p_promocao::text, v_titulo, p_motivo);
  return v_imagem;
end $$;

-- Resolver as denúncias pendentes de uma oferta.
--   procedente: a oferta fica bloqueada;
--   descartada: a oferta é liberada e volta a aparecer (se o lojista não a pausou).
create or replace function public.admin_resolver_denuncias(p_promocao text, p_decisao text, p_motivo text default null)
returns void language plpgsql security definer set search_path = '' as $$
declare v_titulo text; v_qtd int;
begin
  perform public.admin_exigir();
  if p_decisao not in ('procedente', 'descartada') then
    raise exception 'Decisão inválida.';
  end if;
  update public.denuncias set status = p_decisao, resolvida_em = now()
   where promocao_id = p_promocao and status = 'pendente';
  get diagnostics v_qtd = row_count;
  if v_qtd = 0 then raise exception 'Não há denúncias pendentes para esta oferta.'; end if;
  update public.promocoes
     set bloqueada = (p_decisao = 'procedente'),
         bloqueio_motivo = case when p_decisao = 'procedente'
                                then coalesce(nullif(trim(p_motivo), ''), 'Denúncia procedente') end
   where id::text = p_promocao
  returning titulo into v_titulo;
  perform public.admin_registrar(
    case when p_decisao = 'procedente' then 'Aceitou denúncia' else 'Descartou denúncia' end,
    'oferta', p_promocao, coalesce(v_titulo, 'Oferta removida'),
    concat_ws(' — ', v_qtd || ' denúncia(s)', nullif(trim(p_motivo), '')));
end $$;


-- 8. Permissões das funções --------------------------------------------------

revoke all on function public.admin_exigir() from public, anon, authenticated;
revoke all on function public.admin_registrar(text, text, text, text, text) from public, anon, authenticated;
revoke all on function public.admin_painel() from public, anon;
revoke all on function public.admin_lojas() from public, anon;
revoke all on function public.admin_promocoes() from public, anon;
revoke all on function public.admin_denuncias() from public, anon;
revoke all on function public.admin_registro(int) from public, anon;
revoke all on function public.admin_suspender_loja(uuid, boolean, text) from public, anon;
revoke all on function public.admin_bloquear_promocao(uuid, boolean, text) from public, anon;
revoke all on function public.admin_excluir_promocao(uuid, text) from public, anon;
revoke all on function public.admin_resolver_denuncias(text, text, text) from public, anon;
revoke all on function public.ocultar_promocao_denunciada() from public, anon, authenticated;

grant execute on function public.admin_painel() to authenticated;
grant execute on function public.admin_lojas() to authenticated;
grant execute on function public.admin_promocoes() to authenticated;
grant execute on function public.admin_denuncias() to authenticated;
grant execute on function public.admin_registro(int) to authenticated;
grant execute on function public.admin_suspender_loja(uuid, boolean, text) to authenticated;
grant execute on function public.admin_bloquear_promocao(uuid, boolean, text) to authenticated;
grant execute on function public.admin_excluir_promocao(uuid, text) to authenticated;
grant execute on function public.admin_resolver_denuncias(text, text, text) to authenticated;
