import { describe, expect, it, beforeAll } from 'vitest';
import { lerPfx, verificarCertificado, type Certificado } from '../src/certificado.js';
import { idDps, montarDps, type DadosDps } from '../src/dps.js';
import { assinarXml, verificarAssinatura } from '../src/assinatura.js';
import { validarXsd } from '../src/xsd.js';
import { gzipB64, ungzipB64 } from '../src/compressao.js';
import { gerarPfxTeste } from './certTeste.js';

let cert: Certificado;
beforeAll(() => {
  cert = lerPfx(gerarPfxTeste(), 'teste');
});

export function dadosExemplo(over: Partial<DadosDps> = {}): DadosDps {
  return {
    ambiente: '2',
    versao: '1.02',
    verAplic: 'nfse-emissor-0.1.0',
    serie: '1',
    numero: 42,
    emissao: new Date('2026-12-18T15:00:00Z'),
    competencia: new Date('2026-12-18T15:00:00Z'),
    codMunicipioEmissor: '3550308',
    prestador: { cnpj: '12345678000195', inscricaoMunicipal: '1234567', opSimplesNacional: '3', regApTribSN: '1', regEspTrib: '0', email: 'fiscal@empresa.com.br' },
    tomador: {
      cnpj: '11222333000181',
      nome: 'Cliente Exemplo S.A.',
      email: 'financeiro@cliente.com.br',
      endereco: { codMunicipio: '3304557', cep: '20040-002', logradouro: 'Av. Rio Branco', numero: '1', bairro: 'Centro' },
    },
    servico: {
      codTributacaoNacional: '010101',
      descricao: 'Desenvolvimento de software sob encomenda - dezembro/2026',
      codMunicipioPrestacao: '3550308',
    },
    valorServico: 1500,
    tributacao: { tribIssqn: '1', tipoRetencaoIssqn: '1', percentualSimples: 6 },
    ...over,
  };
}

describe('certificado', () => {
  it('extrai CNPJ do otherName ICP-Brasil e valida a raiz', () => {
    expect(cert.cnpj).toBe('12345678000195');
    expect(verificarCertificado(cert, '12345678000276')).toEqual([]); // filial, mesma raiz
    expect(verificarCertificado(cert, '99999999000199')).toHaveLength(1);
  });
});

describe('DPS', () => {
  it('forma o Id com 45 posições', () => {
    const id = idDps('3550308', '12345678000195', '1', 42);
    expect(id).toBe('DPS355030821234567800019500001000000000000042');
    expect(id).toHaveLength(45);
  });

  it('gera XML compacto, sem prefixo e válido no XSD oficial após assinatura', async () => {
    const { xml } = montarDps(dadosExemplo());
    expect(xml).not.toMatch(/>\s+</);
    expect(xml).not.toContain('xNome>Empresa'); // prestador não leva nome quando tpEmit=1
    const assinado = assinarXml(xml, 'infDPS', cert);
    expect(await validarXsd(assinado, '1.02', 'DPS')).toEqual([]);
    expect(verificarAssinatura(assinado, cert.certificadoPem)).toBe(true);
    expect(assinado).toContain('rsa-sha1');
    expect(assinado).toContain('REC-xml-c14n-20010315');
  });

  it('aceita grupo IBS/CBS válido no XSD', async () => {
    const { xml } = montarDps(
      dadosExemplo({
        servico: { ...dadosExemplo().servico, codNbs: '115022000' },
        ibsCbs: { indFinal: '0', cIndOp: '030102', cst: '000', cClassTrib: '000001' },
      }),
    );
    expect(await validarXsd(assinarXml(xml, 'infDPS', cert), '1.02', 'DPS')).toEqual([]);
  });

  it('detecta adulteração após assinar', () => {
    const assinado = assinarXml(montarDps(dadosExemplo()).xml, 'infDPS', cert);
    expect(verificarAssinatura(assinado.replace('1500.00', '15.00'), cert.certificadoPem)).toBe(false);
  });

  it('bloqueia regras antes de enviar', () => {
    expect(() => montarDps(dadosExemplo({ tributacao: { tribIssqn: '1', tipoRetencaoIssqn: '1', aliquotaIss: 6 } }))).toThrow(/E0595/);
    expect(() => montarDps(dadosExemplo({ competencia: new Date('2027-01-01') }))).toThrow(/E0015/);
  });

  it('gzip+base64 ida e volta', () => {
    const { xml } = montarDps(dadosExemplo());
    expect(ungzipB64(gzipB64(xml))).toBe(xml);
  });
});

describe('XSD', () => {
  it('aponta o erro quando a DPS foge do leiaute', async () => {
    const { xml } = montarDps(dadosExemplo());
    const ruim = assinarXml(xml.replace('<tpEmit>1</tpEmit>', '<tpEmit>7</tpEmit>'), 'infDPS', cert);
    const erros = await validarXsd(ruim, '1.02', 'DPS');
    expect(erros.join(' ')).toMatch(/tpEmit/);
  });
});
