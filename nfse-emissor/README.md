# nfse-emissor

Emissor próprio de NFS-e no **Padrão Nacional** (Sefin Nacional), para uso interno.
Fala direto com a API do governo, sem intermediários pagos. Interface web local, com login.

## Instalação (Windows, Mac ou Linux)

1. Instale o **Node.js 20 ou superior** (https://nodejs.org, versão LTS).
2. Baixe este repositório e, na pasta dele, rode:
   ```bash
   npm install
   npm run build
   npm start
   ```
3. Abra **http://localhost:3333** no navegador.
4. No primeiro acesso, defina a senha do sistema.

Para deixar sempre ligado num servidor, use `pm2 start dist/cli.js --name nfse` ou um serviço do Windows/systemd.
Para acessar de outros computadores da rede, use `HOST=0.0.0.0` no `.env` (veja `.env.example`), de preferência atrás de HTTPS.

## Primeiros passos na interface

1. **Empresa**: CNPJ, razão social, município da sede (busca por nome), regime tributário, série e ambiente.
   Comece em **Homologação**. O sistema só deixa mudar para Produção depois de ao menos uma nota de teste autorizada.
2. **Certificado digital**: envie o arquivo `.pfx` do e-CNPJ A1 e a senha. O sistema confere o CNPJ e a validade e avisa 30 dias antes de vencer.
3. **E-mail (SMTP)**: servidor, usuário, senha e remetente. Use "Enviar e-mail de teste".
4. **Serviços**: busque na Lista Nacional por palavra ("software", "consultoria"). O código de tributação e o NBS são preenchidos. O botão "Consultar alíquota no município" consulta a Sefin.
5. **Clientes**: CPF/CNPJ, e-mail para receber a nota e endereço (o CEP preenche o município).
6. **Emitir nota**: escolha cliente e serviço, valor e local da prestação, confira a prévia e emita.
   A nota autorizada vai automaticamente por e-mail ao cliente, com XML e PDF.

## O que acontece por trás

| Etapa | Como |
|---|---|
| Monta a DPS | Na ordem exata do XSD 1.02, compacta, sem prefixo de namespace |
| Assina | XMLDSig enveloped, C14N 1.0, RSA-SHA1/SHA-1 (Manual Integrado 6.1.4) |
| Valida | Contra o XSD oficial (`schemas/1.02`) antes de transmitir, com libxml2 embutido |
| Transmite | `POST /nfse` com mTLS (certificado A1), XML em GZip+Base64 dentro do JSON |
| Idempotência | Timeout vira `pendente`; a cada 10 min (ou no botão "Atualizar pendentes") o sistema consulta a DPS na Sefin antes de reenviar, sem duplicar nota |
| Guarda | SQLite + XML/PDF em `data/notas/<CNPJ>/<AAAA-MM>/` (guarda legal de 5 anos) |
| DANFSe | PDF gerado localmente conforme NT 008 (a API pública de DANFSe foi suspensa em 03/08/2026) |
| Envia | E-mail ao tomador com XML + PDF; cópia oculta opcional; falhas são retentadas |
| Cancela | Evento 101101 assinado e validado no XSD |
| Segredos | Certificado, senha do certificado e senha SMTP cifrados (AES-256-GCM) com chave em `data/.chave-mestra` |

## Backup

Faça backup da pasta `data/` inteira, incluindo `data/.chave-mestra`. Sem a chave, o certificado guardado não pode ser recuperado (basta reenviar o .pfx).
Esqueceu a senha de acesso? `node dist/cli.js redefinir-senha`.

## Catálogos embutidos

- `src/dados/municipios.json`: 5.570 municípios (IBGE).
- `src/dados/servicos-nacionais.json`: itens da LC 116 com NBS, indicador de operação e cClassTrib, gerado do **Anexo VIII oficial** do SN NFS-e.
  O desdobro nacional padrão é `01`; se o seu serviço tiver outro desdobro, ajuste o código de 6 dígitos no cadastro.

## Pontos a confirmar na homologação

- **Nomes dos campos JSON da API** (`dpsXmlGZipB64`, `nfseXmlGZipB64`, `chaveAcesso`, `erros`, `pedidoRegistroEventoXmlGZipB64`, `eventoXmlGZipB64`):
  o Swagger oficial só abre com certificado. O cliente tolera variação de caixa; confira no primeiro envio.
- **Versão do leiaute em produção**: `schemas/1.02` é o pacote de produção restrita de 08/12/2026.
  Se a produção ainda estiver na 1.01, baixe o XSD de produção e ajuste `NFSE_VERSAO_LEIAUTE`.

## Documentação oficial

Em `docs/oficial/`: Manual Integrado SN NFS-e, manuais das APIs Sefin/ADN para contribuintes,
Anexo I (leiaute e regras da DPS/NFS-e 1.02) e Anexo II (eventos). Fonte: gov.br/nfse.

## Testes

```bash
npm test
```

Cobrem a API web completa (login, cadastros, upload do certificado, prévia, emissão, rejeição,
timeout com reconciliação sem duplicidade, cancelamento, PDF e e-mail) contra um servidor HTTPS
que simula a Sefin exigindo certificado de cliente.
