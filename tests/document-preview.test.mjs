import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { zipText } from '../apps/web/src/platform/document-preview.ts';

test('Office preview reads the shipped meter document locally without exposing a public URL', async () => {
  const bytes = await readFile(new URL('../apps/api/assets/document-templates/meter-readings.docx', import.meta.url));
  const xml = await zipText(new Blob([bytes]), 'word/document.xml');
  assert.match(xml, /<w:document/);
  assert.match(xml.toLowerCase(), /показан/);
  assert.equal(await zipText(new Blob([bytes]), 'xl/worksheets/sheet1.xml'), '');
});

test('Office preview rejects a malformed or oversized XML entry', async () => {
  await assert.rejects(zipText(new Blob(['not an Office file']), 'word/document.xml'));
  const bytes = Buffer.from(await readFile(new URL('../apps/api/assets/document-templates/meter-readings.docx', import.meta.url)));
  let offset = bytes.indexOf(Buffer.from([0x50,0x4b,0x01,0x02]));
  while (offset >= 0) {
    const length = bytes.readUInt16LE(offset + 28);
    if (bytes.subarray(offset + 46, offset + 46 + length).toString() === 'word/document.xml') {
      bytes.writeUInt32LE(21 * 1024 * 1024, offset + 24); break;
    }
    offset = bytes.indexOf(Buffer.from([0x50,0x4b,0x01,0x02]), offset + 4);
  }
  assert.ok(offset >= 0);
  await assert.rejects(zipText(new Blob([bytes]), 'word/document.xml'), /слишком большой/);
});
