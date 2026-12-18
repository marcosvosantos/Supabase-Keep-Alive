import { DOMParser } from '@xmldom/xmldom';
import { SignedXml } from 'xml-crypto';
import type { Certificado } from './certificado.js';

/**
 * Assinatura conforme Manual Integrado SN NFS-e, item 6.1.4:
 * XMLDSig enveloped, C14N 1.0 (inclusive), RSA-SHA1, digest SHA-1, apenas o certificado do titular.
 * A Signature é inserida como último filho do elemento raiz (DPS ou pedRegEvento).
 */
export function assinarXml(xml: string, elementoAssinado: 'infDPS' | 'infPedReg', cert: Certificado): string {
  const C14N = 'http://www.w3.org/TR/2001/REC-xml-c14n-20010315';
  const sig = new SignedXml({
    privateKey: cert.chavePrivadaPem,
    publicCert: cert.certificadoPem,
    signatureAlgorithm: 'http://www.w3.org/2000/09/xmldsig#rsa-sha1',
    canonicalizationAlgorithm: C14N,
    getKeyInfoContent: () => `<X509Data><X509Certificate>${cert.certificadoB64}</X509Certificate></X509Data>`,
  });
  sig.addReference({
    xpath: `//*[local-name(.)='${elementoAssinado}']`,
    transforms: ['http://www.w3.org/2000/09/xmldsig#enveloped-signature', C14N],
    digestAlgorithm: 'http://www.w3.org/2000/09/xmldsig#sha1',
  });
  sig.computeSignature(xml, {
    location: { reference: `/*`, action: 'append' },
  });
  return sig.getSignedXml();
}

/** Verifica a assinatura (uso em testes e na conferência do XML devolvido). */
export function verificarAssinatura(xmlAssinado: string, certPem: string): boolean {
  const doc = new DOMParser().parseFromString(xmlAssinado, 'text/xml');
  const nodes = doc.getElementsByTagNameNS('http://www.w3.org/2000/09/xmldsig#', 'Signature');
  if (!nodes.length) return false;
  const sig = new SignedXml({ publicCert: certPem });
  sig.loadSignature(nodes[nodes.length - 1] as unknown as Node);
  return sig.checkSignature(xmlAssinado);
}
