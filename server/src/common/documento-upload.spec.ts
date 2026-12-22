import { BadRequestException } from '@nestjs/common';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import {
  confirmarImagemOuPdf,
  extensaoPeloConteudo,
  filtroImagemPdfOuGenerico,
} from './documento-upload';

describe('documento-upload', () => {
  let pasta: string;

  beforeEach(() => {
    pasta = mkdtempSync(join(tmpdir(), 'doc-upload-'));
  });

  afterEach(() => {
    rmSync(pasta, { recursive: true, force: true });
  });

  function arquivo(nome: string, conteudo: Buffer | string) {
    const caminho = join(pasta, nome);
    writeFileSync(caminho, conteudo);
    return caminho;
  }

  function filtrar(mimetype: string) {
    let resultado: { erro: Error | null; aceitar: boolean } | undefined;
    filtroImagemPdfOuGenerico(null, { mimetype }, (erro, aceitar) => {
      resultado = { erro, aceitar };
    });
    return resultado!;
  }

  describe('filtroImagemPdfOuGenerico', () => {
    it.each(['image/jpeg', 'image/heic', 'application/pdf', 'APPLICATION/PDF', 'application/octet-stream', ''])(
      'aceita %p',
      (tipo) => {
        expect(filtrar(tipo)).toEqual({ erro: null, aceitar: true });
      },
    );

    it.each(['text/html', 'application/zip', 'video/mp4'])('recusa %p', (tipo) => {
      const r = filtrar(tipo);
      expect(r.aceitar).toBe(false);
      expect(r.erro).toBeInstanceOf(BadRequestException);
    });
  });

  describe('extensaoPeloConteudo', () => {
    it('reconhece PDF, JPG, PNG, WEBP e HEIC', () => {
      expect(extensaoPeloConteudo(arquivo('a', '%PDF-1.7 resto'))).toBe('.pdf');
      expect(extensaoPeloConteudo(arquivo('b', Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0])))).toBe('.jpg');
      expect(extensaoPeloConteudo(arquivo('c', Buffer.from('\x89PNG\r\n\x1a\n', 'latin1')))).toBe('.png');
      expect(extensaoPeloConteudo(arquivo('d', 'RIFF\0\0\0\0WEBPVP8 '))).toBe('.webp');
      expect(extensaoPeloConteudo(arquivo('e', '\0\0\0\x18ftypheic\0\0'))).toBe('.heic');
    });

    it('devolve null para outro conteudo e para arquivo vazio', () => {
      expect(extensaoPeloConteudo(arquivo('f', '<html><script>'))).toBeNull();
      expect(extensaoPeloConteudo(arquivo('g', ''))).toBeNull();
    });
  });

  describe('confirmarImagemOuPdf', () => {
    it('nao mexe em arquivo que ja veio com tipo de imagem ou PDF', () => {
      const caminho = arquivo('1-2.jpg', 'qualquer coisa');
      expect(confirmarImagemOuPdf({ mimetype: 'image/jpeg', path: caminho, filename: '1-2.jpg' })).toBe('1-2.jpg');
      expect(existsSync(caminho)).toBe(true);
    });

    it('PDF generico sem extensao ganha .pdf', () => {
      const caminho = arquivo('1-2', '%PDF-1.4');
      const nome = confirmarImagemOuPdf({ mimetype: 'application/octet-stream', path: caminho, filename: '1-2' });
      expect(nome).toBe('1-2.pdf');
      expect(existsSync(join(pasta, '1-2.pdf'))).toBe(true);
      expect(existsSync(caminho)).toBe(false);
    });

    it('troca extensao enganosa pela do conteudo', () => {
      const caminho = arquivo('1-2.bin', '%PDF-1.4');
      expect(confirmarImagemOuPdf({ mimetype: '', path: caminho, filename: '1-2.bin' })).toBe('1-2.pdf');
    });

    it('mantem o nome quando a extensao ja bate', () => {
      const caminho = arquivo('1-2.PDF', '%PDF-1.4');
      expect(confirmarImagemOuPdf({ mimetype: 'application/octet-stream', path: caminho, filename: '1-2.PDF' })).toBe('1-2.PDF');
    });

    it('generico que nao e PDF nem imagem e apagado e recusado', () => {
      const caminho = arquivo('1-2.html', '<html><script>alert(1)</script>');
      expect(() =>
        confirmarImagemOuPdf({ mimetype: 'application/octet-stream', path: caminho, filename: '1-2.html' }),
      ).toThrow(BadRequestException);
      expect(existsSync(caminho)).toBe(false);
    });
  });
});
