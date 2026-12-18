import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Transporter } from 'nodemailer';
import { assinarXml } from './assinatura.js';
import type { Certificado } from './certificado.js';
import type { Config } from './config.js';
import { gerarDanfse } from './danfse.js';
import type { Banco, Nota } from './db.js';
import { montarDps, type DadosDps, type IbsCbs, type Servico, type Tomador, type Tributacao } from './dps.js';
import { enviarNota } from './email.js';
import { montarPedidoCancelamento, type MotivoCancelamento } from './eventos.js';
import { lerNfse } from './nfse.js';
import { SefinIndisponivel, SefinRejeicao, type SefinClient } from './sefin.js';
import { validarXsd } from './xsd.js';

export const VER_APLIC = 'nfse-emissor-0.1.0';

export interface PedidoEmissao {
  tomador?: Tomador;
  servico: Servico;
  valorServico: number;
  descontoIncondicionado?: number;
  tributacao: Tributacao;
  ibsCbs?: IbsCbs;
  /** Default: hoje. */
  competencia?: string;
  /** Default: true (envia ao e-mail do tomador). */
  enviarEmail?: boolean;
}

export interface Dependencias {
  config: Config;
  cert: Certificado;
  banco: Banco;
  sefin: SefinClient;
  smtp: Transporter | null;
  log?: (msg: string) => void;
}

export class Emissor {
  private log: (m: string) => void;
  constructor(private d: Dependencias) {
    this.log = d.log ?? ((m) => console.log(m));
  }

  /** Emite uma NFS-e: monta, assina, valida no XSD, transmite, guarda e envia ao tomador. */
  async emitir(p: PedidoEmissao): Promise<Nota> {
    const c = this.d.config;
    const agora = new Date();
    const numero = this.d.banco.proximoNumero(c.NFSE_AMBIENTE, c.PRESTADOR_SERIE_DPS);
    const dados: DadosDps = {
      ambiente: c.NFSE_AMBIENTE,
      versao: c.NFSE_VERSAO_LEIAUTE,
      verAplic: VER_APLIC,
      serie: c.PRESTADOR_SERIE_DPS,
      numero,
      emissao: agora,
      competencia: p.competencia ? new Date(`${p.competencia}T12:00:00-03:00`) : agora,
      codMunicipioEmissor: c.PRESTADOR_COD_MUNICIPIO_IBGE,
      prestador: {
        cnpj: c.PRESTADOR_CNPJ,
        inscricaoMunicipal: c.PRESTADOR_IM,
        fone: c.PRESTADOR_FONE,
        email: c.PRESTADOR_EMAIL,
        opSimplesNacional: c.PRESTADOR_OP_SIMPLES_NACIONAL,
        regApTribSN: c.PRESTADOR_REG_AP_TRIB_SN,
        regEspTrib: c.PRESTADOR_REG_ESP_TRIB,
      },
      tomador: p.tomador,
      servico: p.servico,
      valorServico: p.valorServico,
      descontoIncondicionado: p.descontoIncondicionado,
      tributacao: p.tributacao,
      ibsCbs: p.ibsCbs,
    };

    const { id, xml } = montarDps(dados);
    const assinado = assinarXml(xml, 'infDPS', this.d.cert);
    const errosXsd = validarXsd(assinado, c.NFSE_VERSAO_LEIAUTE, 'DPS');
    if (errosXsd.length) throw new Error(`DPS inválida no XSD:\n${errosXsd.join('\n')}`);

    const notaId = this.d.banco.inserir({
      id_dps: id,
      serie: c.PRESTADOR_SERIE_DPS,
      numero,
      ambiente: c.NFSE_AMBIENTE,
      dados_json: JSON.stringify({ ...p, enviarEmail: p.enviarEmail ?? true }),
      dps_xml: assinado,
      email_tomador: p.tomador?.email ?? null,
    });
    this.log(`DPS ${id} assinada (nota #${notaId}); transmitindo à Sefin...`);
    return this.transmitir(notaId);
  }

  /** Transmite (ou retransmite) uma DPS já assinada, tratando timeout sem duplicar nota. */
  async transmitir(notaId: number): Promise<Nota> {
    const nota = this.d.banco.porId(notaId)!;
    try {
      const r = await this.d.sefin.emitir(nota.dps_xml);
      if (r.alertas.length) this.log(`Alertas: ${r.alertas.map((a) => `${a.codigo} ${a.descricao}`).join('; ')}`);
      return this.finalizar(notaId, r.nfseXml);
    } catch (e) {
      if (e instanceof SefinIndisponivel) {
        this.d.banco.atualizar(notaId, { status: 'pendente', erros: e.message });
        this.log(`Sem resposta da Sefin (${e.message}). Nota #${notaId} ficou PENDENTE; rode "reconciliar".`);
        return this.d.banco.porId(notaId)!;
      }
      if (e instanceof SefinRejeicao) {
        // DPS já processada antes (ex.: resposta perdida): recupera em vez de rejeitar.
        if (e.erros.some((x) => /já.*(existe|gerad|emitid)/i.test(x.descricao))) {
          const recuperada = await this.recuperarPorDps(notaId);
          if (recuperada) return recuperada;
        }
        this.d.banco.atualizar(notaId, { status: 'rejeitada', erros: JSON.stringify(e.erros) });
        this.log(e.message);
        return this.d.banco.porId(notaId)!;
      }
      throw e;
    }
  }

  private async recuperarPorDps(notaId: number): Promise<Nota | null> {
    const nota = this.d.banco.porId(notaId)!;
    const chave = await this.d.sefin.chavePorDps(nota.id_dps);
    if (!chave) return null;
    const xml = await this.d.sefin.consultarNfse(chave);
    return this.finalizar(notaId, xml);
  }

  /** Resolve notas pendentes: se a Sefin já gerou, baixa; se não, retransmite a mesma DPS. */
  async reconciliar(): Promise<Nota[]> {
    const out: Nota[] = [];
    for (const n of this.d.banco.porStatus('pendente', 'assinada')) {
      this.log(`Reconciliando nota #${n.id} (${n.id_dps})...`);
      try {
        out.push((await this.recuperarPorDps(n.id)) ?? (await this.transmitir(n.id)));
      } catch (e) {
        this.log(`  falhou: ${(e as Error).message}`);
      }
    }
    // Notas autorizadas cujo e-mail falhou
    for (const n of this.d.banco.porStatus('autorizada').filter((x) => !x.email_enviado_em && x.email_tomador)) {
      await this.enviarEmail(n.id).catch((e) => this.log(`  e-mail #${n.id}: ${(e as Error).message}`));
    }
    return out;
  }

  private async finalizar(notaId: number, nfseXml: string): Promise<Nota> {
    const r = lerNfse(nfseXml);
    this.d.banco.atualizar(notaId, { status: 'autorizada', chave: r.chave, numero_nfse: r.numero, nfse_xml: nfseXml, erros: null });
    const pdf = await gerarDanfse(r, this.d.config.NFSE_URL_CONSULTA_PUBLICA);
    this.guardarArquivos(r.chave, r.dps.dCompet, nfseXml, pdf);
    this.log(`NFS-e nº ${r.numero} AUTORIZADA. Chave ${r.chave}`);

    const nota = this.d.banco.porId(notaId)!;
    const querEmail = (JSON.parse(nota.dados_json) as PedidoEmissao).enviarEmail !== false;
    if (querEmail && nota.email_tomador) {
      await this.enviarEmail(notaId, pdf).catch((e) => this.log(`Falha ao enviar e-mail (será retentado no reconciliar): ${(e as Error).message}`));
    }
    return this.d.banco.porId(notaId)!;
  }

  async enviarEmail(notaId: number, pdf?: Buffer, para?: string): Promise<void> {
    const nota = this.d.banco.porId(notaId);
    if (!nota?.nfse_xml) throw new Error('Nota não autorizada');
    const destino = para ?? nota.email_tomador;
    if (!destino) throw new Error('Tomador sem e-mail');
    if (!this.d.smtp) throw new Error('SMTP não configurado');
    const r = lerNfse(nota.nfse_xml);
    const msgId = await enviarNota(this.d.smtp, this.d.config, {
      para: destino,
      nfse: r,
      xml: nota.nfse_xml,
      pdf: pdf ?? (await gerarDanfse(r, this.d.config.NFSE_URL_CONSULTA_PUBLICA)),
      nomeEmpresa: this.d.config.PRESTADOR_RAZAO_SOCIAL,
    });
    this.d.banco.atualizar(notaId, { email_enviado_em: new Date().toISOString() });
    this.log(`E-mail enviado para ${destino} (${msgId})`);
  }

  async cancelar(chave: string, motivo: MotivoCancelamento, justificativa: string): Promise<Nota> {
    const nota = this.d.banco.porChave(chave);
    if (!nota) throw new Error('Chave não encontrada no banco local');
    if (nota.status !== 'autorizada') throw new Error(`Nota está ${nota.status}`);
    const c = this.d.config;
    const pedido = montarPedidoCancelamento({
      ambiente: nota.ambiente as '1' | '2',
      versao: c.NFSE_VERSAO_LEIAUTE,
      verAplic: VER_APLIC,
      cnpjAutor: c.PRESTADOR_CNPJ,
      chave,
      motivo,
      justificativa,
    });
    const assinado = assinarXml(pedido, 'infPedReg', this.d.cert);
    const erros = validarXsd(assinado, c.NFSE_VERSAO_LEIAUTE, 'pedRegEvento');
    if (erros.length) throw new Error(`Pedido de cancelamento inválido no XSD:\n${erros.join('\n')}`);
    const evento = await this.d.sefin.registrarEvento(chave, assinado);
    this.d.banco.atualizar(nota.id, { status: 'cancelada', evento_cancelamento_xml: evento });
    this.log(`NFS-e ${chave} CANCELADA.`);
    return this.d.banco.porId(nota.id)!;
  }

  /** Guarda XML e PDF em pasta por competência (guarda legal de 5 anos). */
  private guardarArquivos(chave: string, competencia: string, xml: string, pdf: Buffer) {
    const dir = join(this.d.config.NFSE_STORAGE_DIR, competencia.slice(0, 7));
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${chave}.xml`), xml, 'utf8');
    writeFileSync(join(dir, `${chave}.pdf`), pdf);
  }
}
