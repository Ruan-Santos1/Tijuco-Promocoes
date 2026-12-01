# Banco de dados

O Tijuco Promoções usa o Supabase (PostgreSQL). O site (`web/`) e o aplicativo (`mobile/`) usam o mesmo banco.

## Arquivos

| Arquivo | Para que serve |
|---|---|
| `schema.sql` | Cria o banco completo do zero em um projeto novo do Supabase. |
| `migrations/` | Scripts de atualização para um banco que já existe. Rode em ordem, uma vez cada. |

## Como rodar

No painel do Supabase: **SQL Editor > New query**, cole o conteúdo do arquivo e clique em **Run**.

## Situação das atualizações no banco de produção

Conferido em 01/12/2026: **todos os scripts estão aplicados.**

| Script | O que faz | Situação |
|---|---|---|
| `001_cadastro_lojista.sql` | Dados de cadastro do lojista e tabela `lojas_privado`. | Aplicado |
| `002_clientes_fotos_exclusao_conta.sql` | Tabela `clientes`, bucket de fotos e exclusão de conta. | Aplicado |
| `003_denuncias.sql` | Denúncias de ofertas. | Aplicado |
| `004_limpeza_politicas.sql` | Remove regras duplicadas e limita o bucket de fotos. | Aplicado |
| `005_admin.sql` | Painel do administrador: suspensão de lojas, bloqueio de ofertas, denúncias e registro de ações. | Aplicado |
| `006_metricas.sql` | Métricas das ofertas: visualizações, cliques no WhatsApp e compartilhamentos. | Aplicado |

Recomendação pendente do Supabase: ativar a proteção contra senhas vazadas em
**Authentication > Sign In / Up > Passwords** no painel (compara a senha com vazamentos conhecidos).

## Tabelas

| Tabela | Conteúdo | Quem lê |
|---|---|---|
| `lojas` | Dados públicos da loja: nome, WhatsApp, endereço, horário, Instagram. | Todos |
| `lojas_privado` | CPF/CNPJ e nome do responsável. | Só o próprio lojista |
| `clientes` | Nome do cliente e aceite da política. | Só o próprio cliente |
| `promocoes` | Ofertas publicadas pelas lojas. | Todos veem as ativas; o lojista vê todas as suas |
| `favoritos` | Ofertas salvas por cada usuário. | Só o próprio usuário |
| `denuncias` | Denúncias de ofertas (criada pelo `003`). | Quem denunciou e o administrador |
| `admins` | Contas com acesso ao painel do administrador. | Só a própria conta |
| `eventos_oferta` | Eventos anônimos das ofertas (visualização, WhatsApp, compartilhamento), usados nas métricas. | Só administradores (o lojista vê os totais pela função `minhas_metricas`) |
| `admin_log` | Registro de tudo o que os administradores fizeram. | Só administradores |

As fotos das ofertas ficam no bucket público `promocoes` do Supabase Storage, em uma pasta por lojista.

## Painel do administrador

O painel fica em **/admin.html** no site (https://tijuco-promocoes.netlify.app/admin.html). Ele mostra os números da plataforma, as denúncias, as lojas, todas as ofertas e o registro de ações.

- **Segurança:** toda leitura e ação do painel passa pelas funções `admin_*` do banco, que conferem se a conta está na tabela `admins` e gravam o registro em `admin_log`.
- **Suspender loja:** as ofertas da loja somem do site e do aplicativo e ela não publica novas (`lojas.suspensa`).
- **Bloquear oferta:** a oferta some para o público, e o lojista vê o motivo (`promocoes.bloqueada`).
- O lojista **não consegue** desfazer uma suspensão ou um bloqueio: gatilhos do banco impedem a alteração pelo site e pelo aplicativo.

Para dar acesso de administrador a outra conta, rode no SQL Editor:

```sql
insert into public.admins (user_id)
select id from auth.users where email = 'email-da-pessoa@exemplo.com';
```

## Moderação de denúncias

Com 3 denúncias pendentes, a oferta é bloqueada automaticamente até a análise. No painel, aba **Denúncias**:

- **Descartar e liberar:** arquiva as denúncias (`descartada`) e libera a oferta.
- **Aceitar e bloquear:** marca as denúncias como `procedente` e mantém a oferta bloqueada, com o motivo.
- **Excluir oferta:** apaga a oferta e a foto.
