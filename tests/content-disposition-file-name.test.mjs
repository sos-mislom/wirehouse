import test from 'node:test';
import assert from 'node:assert/strict';
import { contentDispositionFileName } from '../apps/web/src/platform/file-name.ts';

test('Document preview preserves RFC 5987 UTF-8 names emitted by signed document downloads', () => {
  const name = 'АКТ-2026-000001.html';
  assert.equal(contentDispositionFileName(`attachment; filename*=UTF-8''${encodeURIComponent(name)}`, 'Документ'), name);
  assert.equal(contentDispositionFileName(`attachment; filename="fallback.html"; filename*=UTF-8'ru'${encodeURIComponent(name)}`, 'Документ'), name);
  assert.equal(contentDispositionFileName(`inline; FILENAME*=utf-8''${encodeURIComponent('Фото результата.jpg')}`, 'Документ'), 'Фото результата.jpg');
});

test('Legacy names remain compatible and malformed extended values use the supplied fallback', () => {
  assert.equal(contentDispositionFileName('attachment; filename="report.pdf"', 'Документ'), 'report.pdf');
  assert.equal(contentDispositionFileName(`attachment; filename="${encodeURIComponent('Счёт.pdf')}"`, 'Документ'), 'Счёт.pdf');
  assert.equal(contentDispositionFileName('attachment; filename=report.xlsx', 'Документ'), 'report.xlsx');
  assert.equal(contentDispositionFileName("attachment; filename*=UTF-8''%broken; filename=report.pdf", 'Документ'), 'report.pdf');
  assert.equal(contentDispositionFileName("attachment; filename*=UTF-8''%broken", 'Документ'), 'Документ');
  assert.equal(contentDispositionFileName(null, 'Документ'), 'Документ');
  assert.equal(contentDispositionFileName('attachment; xfilename=wrong.pdf', 'Документ'), 'Документ');
});
