# Urna Eletrônica Estudantil

Sistema educacional de votação escolar, com interface inspirada na experiência de uma urna eletrônica, área administrativa protegida e apuração restrita ao gestor.

> Este projeto é uma ferramenta educacional. Não é um sistema oficial da Justiça Eleitoral e não deve ser utilizado em eleições oficiais ou para decisões que exijam certificação eleitoral.

## Funcionalidades

- Painel do gestor autenticado pelo Supabase Auth.
- Cadastro, edição e remoção lógica de candidatos, com nome, número, identificação de chapa e foto.
- Abertura e encerramento da votação.
- Votação por teclado numérico, confirmação, correção, voto em branco e voto nulo.
- Tela FIM e sinal sonoro após o registro.
- Senha do gestor exigida para liberar cada novo eleitor.
- Apuração visível somente para contas administrativas autorizadas.
- Registro sem nome, matrícula ou identificação pessoal do aluno.

## Arquitetura e segurança

O frontend é estático e pode ser hospedado no GitHub Pages. O Supabase fornece autenticação, banco de dados, armazenamento de fotos e Edge Functions.

A senha de liberação fica no segredo de servidor `POLL_RELEASE_PIN`; ela não deve ser colocada no código do navegador. Use uma senha forte com pelo menos 8 caracteres (preferencialmente uma combinação não óbvia de letras e números). A função aplica limitação de tentativas por IP com armazenamento somente de hash, quando o endereço está disponível no proxy de borda.

Cada liberação gera um token aleatório de uso único, com validade de 15 minutos. O banco armazena somente o hash do token. A função `cast_vote_secure` registra o voto e consome a sessão na mesma transação.

As tabelas de votos e sessões não permitem acesso público. A conta de gestor precisa estar explicitamente cadastrada em `public.admin_users`. Não existe tela de cadastro público.

## Configuração inicial do Supabase

1. Crie um projeto Supabase.
2. Em **Authentication > Users**, crie o usuário do gestor. Não habilite cadastro público de usuários.
3. Abra **SQL Editor** e execute todo o arquivo `supabase/schema.sql`.
4. Copie o UUID do usuário criado em Authentication > Users. No final do SQL, descomente e execute o `insert into public.admin_users`, substituindo o UUID.
5. Em **Project Settings > API**, copie a Project URL e a chave publicável (anon/public) para `src/config.js`.
6. Em **Edge Functions > Secrets**, configure:
   - `POLL_RELEASE_PIN`: senha forte que o gestor digitará para liberar cada aluno (mínimo de 8 caracteres).
   - `SUPABASE_URL` e `SUPABASE_SECRET_KEYS`: o Supabase fornece essas variáveis no ambiente das Edge Functions. O código lê a chave nomeada `default` e mantém compatibilidade com `SUPABASE_SERVICE_ROLE_KEY` em projetos legados. Nunca publique uma Secret Key.
7. Publique as funções `release-voter` e `cast-vote` que estão em `supabase/functions/`.
8. Publique o repositório no GitHub Pages.

### Segredos das Edge Functions

Com o Supabase CLI, a partir da pasta do projeto:

```bash
supabase login
supabase link --project-ref SEU_PROJECT_REF
supabase secrets set POLL_RELEASE_PIN="SUA_SENHA_FORTE"
supabase functions deploy release-voter
supabase functions deploy cast-vote
```

O Supabase disponibiliza `SUPABASE_URL` e `SUPABASE_SECRET_KEYS` no ambiente das Edge Functions. A função lê automaticamente a Secret Key nomeada `default`; em projetos antigos, também aceita `SUPABASE_SERVICE_ROLE_KEY`. Nunca coloque uma Secret Key no frontend nem no GitHub.

## Publicação no GitHub Pages

Em **Settings > Pages**, selecione **Deploy from a branch**, escolha a branch de produção e a pasta `/ (root)`. O arquivo de entrada é `index.html`.

Antes de divulgar a URL, configure o Supabase, cadastre o gestor, configure a senha de liberação e faça testes completos com uma eleição de demonstração.

## Observações operacionais

- O gestor deve guardar a senha de liberação e digitá-la entre cada eleitor.
- Se uma sessão for abandonada, uma nova liberação pelo gestor invalida a sessão anterior.
- Cada token de votação só pode registrar um voto.
- A remoção de candidato é lógica: ele deixa de aparecer na urna, mas votos já registrados continuam associados ao candidato.
- Os resultados são parciais enquanto a eleição estiver aberta e finais após o encerramento.
