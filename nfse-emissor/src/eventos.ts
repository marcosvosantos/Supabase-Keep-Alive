import { NS_NFSE } from './dps.js';
import { dataHoraBrasilia, el, tag, txt } from './xml.js';

export type MotivoCancelamento = '1' | '2' | '9'; // 1 Erro na emissão | 2 Serviço não prestado | 9 Outros

/** Pedido de Registro de Evento 101101 (Cancelamento de NFS-e), sem assinatura. */
export function montarPedidoCancelamento(p: {
  ambiente: '1' | '2';
  versao: string;
  verAplic: string;
  cnpjAutor: string;
  chave: string;
  motivo: MotivoCancelamento;
  justificativa: string;
  quando?: Date;
}): string {
  const just = txt(p.justificativa);
  if (just.length < 15) throw new Error('Justificativa do cancelamento deve ter ao menos 15 caracteres');
  const id = `PRE${p.chave}101101`;
  const inf = el(
    'infPedReg',
    [
      tag('tpAmb', p.ambiente),
      tag('verAplic', p.verAplic),
      tag('dhEvento', dataHoraBrasilia(p.quando ?? new Date())),
      tag('CNPJAutor', p.cnpjAutor),
      tag('chNFSe', p.chave),
      el('e101101', [tag('xDesc', 'Cancelamento de NFS-e'), tag('cMotivo', p.motivo), tag('xMotivo', just)]),
    ],
    { Id: id },
  );
  return `<pedRegEvento xmlns="${NS_NFSE}" versao="${p.versao}">${inf}</pedRegEvento>`;
}
