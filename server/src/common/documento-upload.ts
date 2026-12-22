import { BadRequestException } from '@nestjs/common';
import { closeSync, openSync, readSync, renameSync, rmSync } from 'fs';
import { dirname, extname, join } from 'path';

/**
 * Envio de documento (laudo PCD, RG do idoso, documento do titular).
 *
 * Celular costuma mandar o PDF como "arquivo generico"
 * (application/octet-stream), sobretudo quando ele vem do WhatsApp, do Drive
 * ou do app Arquivos. O filtro antigo so olhava o tipo declarado e recusava o
 * laudo (22/12/2026). Agora o tipo generico passa pelo filtro, e depois do
 * upload so fica se o CONTEUDO for mesmo PDF ou imagem.
 */

/** Tipos que o celular manda quando nao sabe dizer o que e o arquivo. */
export const TIPOS_GENERICOS = new Set([
  '',
  'application/octet-stream',
  'binary/octet-stream',
  'application/x-download',
  'application/download',
  'application/force-download',
]);

const MENSAGEM = 'Envie uma imagem ou um PDF.';

/** Descobre pelos primeiros bytes se o arquivo e PDF ou imagem; null se nao for. */
export function extensaoPeloConteudo(caminho: string): string | null {
  const cabecalho = Buffer.alloc(16);
  const fd = openSync(caminho, 'r');
  try {
    readSync(fd, cabecalho, 0, 16, 0);
  } finally {
    closeSync(fd);
  }
  const ascii = cabecalho.toString('latin1');
  if (ascii.startsWith('%PDF')) return '.pdf';
  if (cabecalho[0] === 0xff && cabecalho[1] === 0xd8 && cabecalho[2] === 0xff)
    return '.jpg';
  if (ascii.startsWith('\x89PNG')) return '.png';
  if (ascii.startsWith('RIFF') && ascii.slice(8, 12) === 'WEBP') return '.webp';
  if (
    ascii.slice(4, 8) === 'ftyp' &&
    /^(heic|heix|mif1|msf1|hevc)/.test(ascii.slice(8, 12))
  ) {
    return '.heic';
  }
  return null;
}

/** fileFilter do multer: imagem, PDF ou tipo generico (conferido depois). */
export function filtroImagemPdfOuGenerico(
  _req: unknown,
  file: { mimetype?: string },
  callback: (erro: Error | null, aceitar: boolean) => void,
) {
  const tipo = (file.mimetype || '').toLowerCase();
  if (
    tipo.startsWith('image/') ||
    tipo === 'application/pdf' ||
    TIPOS_GENERICOS.has(tipo)
  ) {
    callback(null, true);
    return;
  }
  callback(new BadRequestException(MENSAGEM), false);
}

/**
 * Depois do upload: arquivo de tipo generico so fica se o conteudo for PDF ou
 * imagem, e ganha a extensao certa. Devolve o nome final do arquivo.
 */
export function confirmarImagemOuPdf(file: {
  mimetype?: string;
  path: string;
  filename: string;
}): string {
  const tipo = (file.mimetype || '').toLowerCase();
  if (!TIPOS_GENERICOS.has(tipo)) return file.filename;

  const extensao = extensaoPeloConteudo(file.path);
  if (!extensao) {
    rmSync(file.path, { force: true });
    throw new BadRequestException(MENSAGEM);
  }
  const atual = extname(file.filename);
  if (atual.toLowerCase() === extensao) return file.filename;

  const nome = `${file.filename.slice(0, file.filename.length - atual.length)}${extensao}`;
  renameSync(file.path, join(dirname(file.path), nome));
  return nome;
}
