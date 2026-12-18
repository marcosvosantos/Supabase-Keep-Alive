import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateXML, type XMLFileInfo } from 'xmllint-wasm';

/** Pasta schemas/ na raiz do projeto (funciona tanto em src/ via tsx quanto em dist/). */
const RAIZ_SCHEMAS = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'schemas');
const cache = new Map<string, XMLFileInfo[]>();

function arquivosSchema(versao: string): XMLFileInfo[] {
  let fs = cache.get(versao);
  if (!fs) {
    const dir = join(RAIZ_SCHEMAS, versao);
    if (!existsSync(dir)) throw new Error(`Schemas da versão ${versao} não encontrados em ${dir}`);
    fs = readdirSync(dir).filter((f) => f.endsWith('.xsd')).map((f) => ({ fileName: f, contents: readFileSync(join(dir, f), 'utf8') }));
    cache.set(versao, fs);
  }
  return fs;
}

/**
 * Valida o XML contra o XSD oficial com libxml2 compilado em WebAssembly (sem dependência do sistema).
 * Retorna a lista de erros (vazia = válido).
 */
export async function validarXsd(xml: string, versao: string, raiz: 'DPS' | 'pedRegEvento'): Promise<string[]> {
  const todos = arquivosSchema(versao);
  const principal = raiz === 'DPS' ? `DPS_v${versao}.xsd` : `pedRegEvento_v${versao}.xsd`;
  const schema = todos.find((f) => f.fileName === principal);
  if (!schema) throw new Error(`Schema ${principal} não encontrado`);
  const r = await validateXML({
    xml: [{ fileName: 'documento.xml', contents: xml }],
    schema: [schema],
    preload: todos.filter((f) => f !== schema),
  });
  return r.valid ? [] : r.errors.map((e) => e.message);
}
