import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Transporter } from 'nodemailer';
import { assinarXml } from './assinatura.js';
import type { Certificado } from './certificado.js';
import type { Config } from './config.js';
import { gerarDanfse } from './danfse.js';
import type { Banco, Estabelecimento, Nota } from './db.js';
import { montarDps, type DadosDps, type IbsCbs, type Servico, type Tomador, type Tributacao } from './dps.js';
import { enviarNota } from './email.js';
import { montarPedidoCancelamento, type MotivoCancelamento } from './eventos.js';
import { lerNfse } from './nfse.js';
import { SefinIndisponivel, SefinRejeicao, type SefinClient } from './sefin.js';
import { validarXsd } from './xsd.js';

export const VER_APLIC = 'nfse-emissor-0.2.0';

export interface PedidoEmissao {
  clienteId?: number;
  tomador?: Tomador;
  servico: Servico;
  valorServico: number;
  descontoIncondicionado?: number;
  tributacao: Tributacao;
  ibsCbs?: IbsCbs;
  /** AAAA-MM-DD. Default: hoje. */
  competencia?: string;
  /** Default: true (envia ao e-mail do tomador). */
  enviarEmail?: boolean;
}

export interface Dependencias {
  config: Config;
  estab: Estabelecimento;
  cert: Certificado;
  banco: Banco;
  sefin: SefinClient;
  smtp: Transporter | null;
  log?: (msg: string) => void;
}

export class Emissor {
  private log: (m: string) => void;
  constructor(private d: Dependencias) {
    this.log = d.log ?? ((m) => console.log(`[${d.estab.cnpj}] ${m}`));
  }

  private get notas() { return this.d.banco.notas; }

  /** Emite uma NFS-e: monta, assina, valida no XSD, transmite, guarda e envia ao tomador. */
  async emitir(p: PedidoEmissao): Promise<Nota> {
    const e = this.d.estab;
    const agora = new Date();
    const numero = this.notas.proximoNumero(e.id, e.ambiente, e.serie);
    const dados: DadosDps = {
      ambiente: e.ambiente,
      versao: this.d.config.NFSE_VERSAO_LEIAUTE,
      verAplic: VER_APLIC,
      serie: e.serie,
      numero,
      emissao: agora,
      competencia: p.competencia ? new Date(`${p.competencia}T00:00:00-03:00`) : agora,
      codMunicipioEmissor: e.cod_municipio,
      prestador: {
        cnpj: e.cnpj,
        inscricaoMunicipal: e.im ?? undefined,
        fone: e.fone ?? undefined,
        email: e.email ?? undefined,
        opSimplesNacional: e.op_simples,
        regApTribSN: e.reg_ap_trib_sn ?? undefined,
        regEspTrib: e.reg_esp_trib,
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
    const errosXsd = await validarXsd(assinado, this.d.config.NFSE_VERSAO_LEIAUTE, 'DPS');
    if (errosXsd.length) throw new Error(`DPS inválida no XSD:\n${errosXsd.join('\n')}`);

    const notaId = this.notas.criar({
      estabelecimento_id: e.id,
      cliente_id: p.clienteId ?? null,
      id_dps: id,
      serie: e.serie,
      numero,
      ambiente: e.ambiente,
      status: 'assinada',
      valor: p.valorServico,
      dados_json: JSON.stringify({ ...p, enviarEmail: p.enviarEmail ?? true }),
      dps_xml: assinado,
      email_tomador: p.tomador?.email ?? null,
    });
    this.log(`DPS ${id} assinada (nota #${notaId}); transmitindo à Sefin...`);
    return this.transmitir(notaId);
  }

  /** Transmite (ou retransmite) uma DPS já assinada, tratando timeout sem duplicar nota. */
  async transmitir(notaId: number): Promise<Nota> {
    const nota = this.notas.obter(notaId)!;
    try {
      const r = await this.d.sefin.emitir(nota.dps_xml);
      if (r.alertas.length) this.log(`Alertas: ${r.alertas.map((a) => `${a.codigo} ${a.descricao}`).join('; ')}`);
      return this.finalizar(notaId, r.nfseXml);
    } catch (e) {
      if (e instanceof SefinIndisponivel) {
        this.notas.atualizarStatus(notaId, { status: 'pendente', erros: JSON.stringify([{ codigo: 'TIMEOUT', descricao: e.message }]) });
        this.log(`Sem resposta da Sefin (${e.message}). Nota #${notaId} ficou PENDENTE.`);
        return this.notas.obter(notaId)!;
      }
      if (e instanceof SefinRejeicao) {
        if (e.erros.some((x) => /já.*(existe|gerad|emitid)/i.test(x.descricao))) {
          const recuperada = await this.recuperarPorDps(notaId);
          if (recuperada) return recuperada;
        }
        this.notas.atualizarStatus(notaId, { status: 'rejeitada', erros: JSON.stringify(e.erros.length ? e.erros : [{ codigo: String(e.status), descricao: e.message }]) });
        this.log(e.message);
        return this.notas.obter(notaId)!;
      }
      throw e;
    }
  }

  private async recuperarPorDps(notaId: number): Promise<Nota | null> {
    const nota = this.notas.obter(notaId)!;
    const chave = await this.d.sefin.chavePorDps(nota.id_dps);
    if (!chave) return null;
    return this.finalizar(notaId, await this.d.sefin.consultarNfse(chave));
  }

  /** Resolve notas pendentes: se a Sefin já gerou, baixa; se não, retransmite a mesma DPS. */
  async reconciliar(): Promise<number> {
    let n = 0;
    for (const nota of this.notas.porStatus(this.d.estab.id, 'pendente', 'assinada')) {
      try {
        (await this.recuperarPorDps(nota.id)) ?? (await this.transmitir(nota.id));
        n++;
      } catch (e) {
        this.log(`Reconciliação #${nota.id} falhou: ${(e as Error).message}`);
      }
    }
    for (const nota of this.notas.porStatus(this.d.estab.id, 'autorizada').filter((x) => !x.email_enviado_em && x.email_tomador)) {
      if ((JSON.parse(nota.dados_json) as PedidoEmissao).enviarEmail === false) continue;
      await this.enviarEmail(nota.id).catch((e) => this.log(`E-mail #${nota.id}: ${(e as Error).message}`));
    }
    return n;
  }

  private async finalizar(notaId: number, nfseXml: string): Promise<Nota> {
    const r = lerNfse(nfseXml);
    this.notas.atualizarStatus(notaId, { status: 'autorizada', chave: r.chave, numero_nfse: r.numero, nfse_xml: nfseXml, erros: null });
    const pdf = await gerarDanfse(r, this.d.config.NFSE_URL_CONSULTA_PUBLICA);
    this.guardarArquivos(r.chave, r.dps.dCompet, nfseXml, pdf);
    this.log(`NFS-e nº ${r.numero} AUTORIZADA. Chave ${r.chave}`);

    const nota = this.notas.obter(notaId)!;
    const querEmail = (JSON.parse(nota.dados_json) as PedidoEmissao).enviarEmail !== false;
    if (querEmail && nota.email_tomador && this.d.smtp) {
      await this.enviarEmail(notaId, pdf).catch((e) => this.log(`Falha ao enviar e-mail (será retentado): ${(e as Error).message}`));
    }
    return this.notas.obter(notaId)!;
  }

  async enviarEmail(notaId: number, pdf?: Buffer, para?: string): Promise<void> {
    const nota = this.notas.obter(notaId);
    if (!nota?.nfse_xml) throw new Error('Nota não autorizada');
    const destino = para ?? nota.email_tomador;
    if (!destino) throw new Error('Tomador sem e-mail');
    if (!this.d.smtp || !this.d.estab.smtp_from) throw new Error('E-mail de envio (SMTP) não configurado para esta empresa');
    const r = lerNfse(nota.nfse_xml);
    const msgId = await enviarNota(this.d.smtp, this.d.estab.smtp_from, this.d.estab.email_bcc ?? undefined, {
      para: destino,
      nfse: r,
      xml: nota.nfse_xml,
      pdf: pdf ?? (await gerarDanfse(r, this.d.config.NFSE_URL_CONSULTA_PUBLICA)),
      nomeEmpresa: this.d.estab.razao_social,
    });
    this.notas.atualizarStatus(notaId, { email_enviado_em: new Date().toISOString() });
    this.log(`E-mail enviado para ${destino} (${msgId})`);
  }

  async cancelar(notaId: number, motivo: MotivoCancelamento, justificativa: string): Promise<Nota> {
    const nota = this.notas.obter(notaId);
    if (!nota?.chave) throw new Error('Nota não encontrada');
    if (nota.status !== 'autorizada') throw new Error(`Nota está ${nota.status}`);
    const pedido = montarPedidoCancelamento({
      ambiente: nota.ambiente as '1' | '2',
      versao: this.d.config.NFSE_VERSAO_LEIAUTE,
      verAplic: VER_APLIC,
      cnpjAutor: this.d.estab.cnpj,
      chave: nota.chave,
      motivo,
      justificativa,
    });
    const assinado = assinarXml(pedido, 'infPedReg', this.d.cert);
    const erros = await validarXsd(assinado, this.d.config.NFSE_VERSAO_LEIAUTE, 'pedRegEvento');
    if (erros.length) throw new Error(`Pedido de cancelamento inválido no XSD:\n${erros.join('\n')}`);
    const evento = await this.d.sefin.registrarEvento(nota.chave, assinado);
    this.notas.atualizarStatus(nota.id, { status: 'cancelada', evento_cancelamento_xml: evento });
    this.log(`NFS-e ${nota.chave} CANCELADA.`);
    return this.notas.obter(nota.id)!;
  }

  /** Guarda XML e PDF em pasta por CNPJ e competência (guarda legal de 5 anos). */
  private guardarArquivos(chave: string, competencia: string, xml: string, pdf: Buffer) {
    const dir = join(this.d.config.NFSE_DATA_DIR, 'notas', this.d.estab.cnpj, competencia.slice(0, 7));
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${chave}.xml`), xml, 'utf8');
    writeFileSync(join(dir, `${chave}.pdf`), pdf);
  }
}
