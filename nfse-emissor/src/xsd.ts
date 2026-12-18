import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

/**
 * Valida o XML contra o XSD oficial usando xmllint (libxml2-utils).
 * Retorna a lista de erros (vazia = válido).
 */
export function validarXsd(xml: string, versao: string, raiz: 'DPS' | 'pedRegEvento'): string[] {
  const arquivoXsd = raiz === 'DPS' ? `DPS_v${versao}.xsd` : `pedRegEvento_v${versao}.xsd`;
  const xsd = resolve('schemas', versao, arquivoXsd);
  if (!existsSync(xsd)) throw new Error(`Schema não encontrado: ${xsd}`);
  const dir = mkdtempSync(join(tmpdir(), 'nfse-xsd-'));
  const arq = join(dir, 'doc.xml');
  try {
    writeFileSync(arq, xml, 'utf8');
    execFileSync('xmllint', ['--noout', '--schema', xsd, arq], { stdio: 'pipe' });
    return [];
  } catch (e: unknown) {
    const err = e as { stderr?: Buffer; code?: string };
    if (err.code === 'ENOENT') throw new Error('xmllint não instalado (apt install libxml2-utils)');
    return (err.stderr?.toString() ?? String(e))
      .split('\n')
      .filter((l) => l && !l.endsWith('fails to validate'))
      .map((l) => l.replace(arq + ':', 'linha '));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
