import { readFileSync } from 'node:fs';
import forge from 'node-forge';

/** OIDs ICP-Brasil (otherName no SubjectAltName). */
const OID_CNPJ = '2.16.76.1.3.3';
const OID_CPF = '2.16.76.1.3.1';

export interface Certificado {
  pfx: Buffer;
  senha: string;
  chavePrivadaPem: string;
  certificadoPem: string;
  /** Certificado em DER base64, sem cabeçalhos (vai no X509Certificate da assinatura). */
  certificadoB64: string;
  titular: string;
  cnpj?: string;
  cpf?: string;
  validoDe: Date;
  validoAte: Date;
}

export function carregarCertificado(caminho: string, senha: string): Certificado {
  return lerPfx(readFileSync(caminho), senha);
}

export function lerPfx(pfx: Buffer, senha: string): Certificado {
  const asn1 = forge.asn1.fromDer(forge.util.createBuffer(pfx.toString('binary')));
  const p12 = forge.pkcs12.pkcs12FromAsn1(asn1, false, senha);

  const keyBags = [
    ...(p12.getBags({ bagType: forge.pki.oids.pkcs8ShroudedKeyBag })[forge.pki.oids.pkcs8ShroudedKeyBag] ?? []),
    ...(p12.getBags({ bagType: forge.pki.oids.keyBag })[forge.pki.oids.keyBag] ?? []),
  ];
  const key = keyBags.find((b) => b.key)?.key as forge.pki.rsa.PrivateKey | undefined;
  if (!key) throw new Error('Chave privada não encontrada no PFX');

  // Escolhe o certificado de usuário final cuja chave pública casa com a chave privada.
  const certBags = p12.getBags({ bagType: forge.pki.oids.certBag })[forge.pki.oids.certBag] ?? [];
  const cert = certBags
    .map((b) => b.cert)
    .find((c): c is forge.pki.Certificate => !!c && (c.publicKey as forge.pki.rsa.PublicKey).n.equals(key.n));
  if (!cert) throw new Error('Certificado do titular não encontrado no PFX');

  const der = forge.asn1.toDer(forge.pki.certificateToAsn1(cert)).getBytes();
  const { cnpj, cpf } = extrairDocumentoIcp(cert);

  return {
    pfx,
    senha,
    chavePrivadaPem: forge.pki.privateKeyToPem(key),
    certificadoPem: forge.pki.certificateToPem(cert),
    certificadoB64: forge.util.encode64(der),
    titular: (cert.subject.getField('CN')?.value as string) ?? '',
    cnpj,
    cpf,
    validoDe: cert.validity.notBefore,
    validoAte: cert.validity.notAfter,
  };
}

/** Lê CNPJ/CPF do otherName ICP-Brasil. Para pessoa jurídica o valor é o próprio CNPJ (14 dígitos). */
function extrairDocumentoIcp(cert: forge.pki.Certificate): { cnpj?: string; cpf?: string } {
  const ext = cert.getExtension('subjectAltName') as { value?: string } | undefined;
  if (!ext?.value) return {};
  const out: { cnpj?: string; cpf?: string } = {};
  try {
    const san = forge.asn1.fromDer(ext.value);
    for (const gn of san.value as forge.asn1.Asn1[]) {
      // otherName = [0] { type-id OID, [0] EXPLICIT value }
      if (gn.tagClass !== forge.asn1.Class.CONTEXT_SPECIFIC || gn.type !== 0) continue;
      const [oidNode, valNode] = gn.value as forge.asn1.Asn1[];
      const oid = forge.asn1.derToOid(oidNode.value as string);
      const inner = (valNode.value as forge.asn1.Asn1[])[0];
      const texto = typeof inner.value === 'string' ? inner.value : '';
      if (oid === OID_CNPJ) out.cnpj = texto.replace(/\D/g, '').slice(0, 14);
      if (oid === OID_CPF) out.cpf = texto.slice(8, 19); // dt nasc (8) + CPF (11) + ...
    }
  } catch {
    /* SAN fora do padrão: segue sem documento */
  }
  return out;
}

/** Verificações que a Sefin fará (E0714..E0717) e que dá para antecipar localmente. */
export function verificarCertificado(c: Certificado, cnpjEsperado: string, agora = new Date()): string[] {
  const problemas: string[] = [];
  if (agora < c.validoDe) problemas.push(`Certificado ainda não é válido (início ${c.validoDe.toISOString()})`);
  if (agora > c.validoAte) problemas.push(`Certificado vencido em ${c.validoAte.toISOString()}`);
  if (!c.cnpj) problemas.push('Certificado sem OID de CNPJ (2.16.76.1.3.3): não é e-CNPJ ICP-Brasil');
  else if (c.cnpj.slice(0, 8) !== cnpjEsperado.slice(0, 8))
    problemas.push(`CNPJ do certificado (${c.cnpj}) não pertence à raiz do prestador (${cnpjEsperado})`);
  return problemas;
}

export function diasParaVencer(c: Certificado, agora = new Date()): number {
  return Math.floor((c.validoAte.getTime() - agora.getTime()) / 86_400_000);
}
