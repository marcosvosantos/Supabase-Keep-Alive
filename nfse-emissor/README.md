# nfse-emissor

Emissor próprio de NFS-e no **Padrão Nacional** (Sefin Nacional / ADN), para uso interno de uma única empresa.
Fala direto com a API do governo, sem intermediários pagos.

## O que faz

| Etapa | Como |
|---|---|
| Monta a DPS | `src/dps.ts`, na ordem exata do XSD 1.02, compacta, sem prefixo de namespace |
| Assina | XMLDSig enveloped, C14N 1.0, RSA-SHA1/SHA-1, só o certificado do titular (Manual Integrado 6.1.4) |
| Valida | Contra o XSD oficial (`schemas/1.02`) antes de transmitir |
| Transmite | `POST /nfse` com mTLS (certificado A1), XML em GZip+Base64 dentro do JSON |
| Idempotência | Timeout vira `pendente`; `reconciliar` consulta `GET /dps/{id}` antes de reenviar, o que evita nota duplicada |
| Guarda | SQLite + XML/PDF em `data/notas/AAAA-MM/` (guarda legal de 5 anos) |
| DANFSe | PDF gerado localmente conforme NT 008 (a API pública de DANFSe foi suspensa em 03/08/2026) |
| Envia ao cliente | E-mail com XML + PDF ao tomador via SMTP, com cópia oculta opcional (ex.: contador) |
| Cancela | Evento 101101 assinado, validado no XSD, `POST /nfse/{chave}/eventos` |

## Pré-requisitos

- Node 20+
- `xmllint` (`apt install libxml2-utils` / `brew install libxml2`)
- **Certificado e-CNPJ A1** (.pfx) ICP-Brasil da empresa
- Empresa com **cadastro no Sistema Nacional NFS-e** e município conveniado
- Conta SMTP para envio (Google Workspace, Microsoft 365, SES, etc.)

## Configuração

```bash
npm install
cp .env.example .env     # preencher dados do prestador, SMTP e caminho do .pfx
mkdir -p certs && cp /caminho/empresa.pfx certs/   # certs/ está no .gitignore
npm run nfse -- certificado      # confere titular, CNPJ e validade
npm run nfse -- municipio 010101 # confere convênio e alíquota do serviço no município
```

## Uso

```bash
npm run nfse -- emitir exemplos/nota.json          # emite e envia por e-mail ao tomador
npm run nfse -- emitir nota.json --sem-email
npm run nfse -- listar
npm run nfse -- reconciliar                         # resolve pendentes e e-mails que falharam
npm run nfse -- reenviar <chave> --para outro@cliente.com
npm run nfse -- cancelar <chave> -m 1 -j "Erro no valor do serviço informado"
```

## Homologação antes de produção

1. `NFSE_AMBIENTE=2` (produção restrita, sem validade jurídica; o DANFSe sai com a tarja vermelha).
2. Emitir casos reais do seu dia a dia: tomador PJ, tomador PF, com e sem retenção, cancelamento.
3. Conferir as notas no portal nacional (Emissor Público Nacional, ambiente de produção restrita).
4. Só depois trocar para `NFSE_AMBIENTE=1`.

## Pontos a confirmar na homologação

- **Nomes dos campos JSON** (`dpsXmlGZipB64`, `nfseXmlGZipB64`, `chaveAcesso`, `erros`, `pedidoRegistroEventoXmlGZipB64`, `eventoXmlGZipB64`):
  o Swagger oficial só abre com mTLS. O cliente já tolera variação de caixa, mas confira no primeiro envio.
- **Versão do leiaute em produção**: o pacote em `schemas/1.02` é o de produção restrita (08/12/2026).
  Se a produção ainda estiver na 1.01, baixe o XSD de produção e ajuste `NFSE_VERSAO_LEIAUTE`.
- **IBS/CBS**: grupo opcional implementado (`ibsCbs`). Se a calculadora indicar tributação, o grupo e o `cNBS` passam a ser obrigatórios.

## Documentação oficial

Em `docs/oficial/`: Manual Integrado SN NFS-e, manuais das APIs Sefin/ADN para contribuintes,
Anexo I (leiaute e regras da DPS/NFS-e 1.02) e Anexo II (eventos). Fonte: gov.br/nfse.

## Testes

```bash
npm test
```

Inclui um servidor HTTPS falso que exige certificado de cliente e cobre emissão, rejeição,
timeout com reconciliação sem duplicidade, cancelamento, DANFSe e envio de e-mail.
