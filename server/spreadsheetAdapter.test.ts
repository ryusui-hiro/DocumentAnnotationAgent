import assert from 'node:assert/strict';
import test from 'node:test';
import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import { SpreadsheetDocumentAdapter } from './spreadsheetAdapter';

async function createSourceWorkbook(withTitleRows = false) {
  const workbook = new ExcelJS.Workbook();
  const customers = workbook.addWorksheet('Customers');
  customers.addRows([
    ...(withTitleRows ? [['Customer churn review'], ['Internal use only']] : []),
    ['Name', 'Last login', 'Tickets'],
    ['Aki', '2026-09-01', 0],
    ['Mina', '2026-01-05', 8],
  ]);
  workbook.addWorksheet('Notes').getCell('A1').value = 'Keep this sheet';
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

test('opens workbook outline, inspects sheets, and reads bounded cell ranges', async () => {
  const source = await createSourceWorkbook();
  const adapter = await SpreadsheetDocumentAdapter.fromBuffer('customers.xlsx', source);

  assert.equal(adapter.open().fileName, 'customers.xlsx');
  assert.equal(adapter.getStructure().kind, 'spreadsheet');
  assert.equal(adapter.inspect({ kind: 'sheet', sheetName: 'Customers' }).kind, 'sheet');
  const sheets = adapter.listSheets();
  assert.equal(sheets.length, 2);
  assert.equal(sheets[0]?.name, 'Customers');
  assert.deepEqual(sheets[0]?.headers.slice(0, 3), ['Name', 'Last login', 'Tickets']);
  assert.deepEqual(sheets[0]?.sampleRows[1]?.values.slice(0, 3), ['Mina', '2026-01-05', 8]);
  assert.deepEqual(adapter.readRange('Customers', 'A1:B2').rows, [
    [{ address: 'A1', value: 'Name' }, { address: 'B1', value: 'Last login' }],
    [{ address: 'A2', value: 'Aki' }, { address: 'B2', value: '2026-09-01' }],
  ]);
  assert.throws(() => adapter.readRange('Customers', 'A1:Z30'), /at most 500 cells/);
  assert.throws(() => adapter.readRange('Unknown', 'A1'), /Worksheet not found/);
  assert.deepEqual(adapter.search('Mina')[0]?.location, { kind: 'sheet', sheetName: 'Customers', range: 'A3' });
});

test('preserves readable ISO dates for date-only cells while keeping formatted timestamps intact', async () => {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('Dates');
  sheet.addRow(['Last login', 'Updated at']);
  sheet.getCell('A2').value = new Date('2026-07-01T00:00:00.000Z');
  sheet.getCell('A2').numFmt = 'yyyy-mm-dd';
  sheet.getCell('B2').value = new Date('2026-07-01T12:34:56.000Z');
  sheet.getCell('B2').numFmt = 'yyyy-mm-dd hh:mm:ss';
  const adapter = await SpreadsheetDocumentAdapter.fromBuffer('dates.xlsx', Buffer.from(await workbook.xlsx.writeBuffer()));

  assert.deepEqual(adapter.listSheets()[0]?.sampleRows[0]?.values, ['2026-07-01', '2026-07-01T12:34:56.000Z']);
  assert.deepEqual(adapter.readRange('Dates', 'A2:B2').rows[0]?.map((cell) => cell.value), ['2026-07-01', '2026-07-01T12:34:56.000Z']);
  const dateMatch = adapter.search('2026-07-01')[0];
  assert.ok(dateMatch?.location.kind === 'sheet');
  assert.equal(dateMatch.location.range, 'A2');
});

test('change context is a bounded original-source window that remains available after review', async () => {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('Customers');
  sheet.addRow(['Name', 'Last login', 'Risk']);
  for (let row = 2; row <= 40; row += 1) sheet.addRow([`Customer ${row}`, `2026-09-${String((row % 28) + 1).padStart(2, '0')}`, `source-${row}`]);
  sheet.getCell('B25').value = 'source-neighborhood';
  const source = Buffer.from(await workbook.xlsx.writeBuffer());
  const baseline = await SpreadsheetDocumentAdapter.fromBuffer('customers.xlsx', source, 'document-1');
  const active = await SpreadsheetDocumentAdapter.fromBuffer('customers.xlsx', source, 'document-1');
  const pending = active.registerPendingChange({ id: 'pending-context', operation: 'write_cell', sheetName: 'Customers', range: 'C25', values: [['reviewed-25']], reason: 'Check the original row.', requiresReview: true });

  const context = active.readChangeContext(pending.id, baseline);
  assert.equal(context.range, 'A23:H27');
  assert.equal(context.targetRange, 'C25');
  assert.equal(context.viewMode, 'context');
  assert.equal(context.pageCount, 1);
  assert.equal(context.targetCellCount, 1);
  assert.equal(context.cellCount, 40);
  assert.equal(context.rows[2]?.find((cell) => cell.address === 'B25')?.value, 'source-neighborhood');
  assert.equal(context.rows[2]?.find((cell) => cell.address === 'C25')?.value, 'source-25');
  const otherSource = await SpreadsheetDocumentAdapter.fromBuffer('customers.xlsx', source, 'document-2');
  assert.throws(() => active.readChangeContext('pending-context', otherSource), /original workbook from this document session/);

  active.approveChange(pending.id);
  assert.equal(active.readRange('Customers', 'C25').rows[0]?.[0]?.value, 'reviewed-25');
  assert.equal(baseline.readRange('Customers', 'C25').rows[0]?.[0]?.value, 'source-25');
  const approvedContext = active.readChangeContext(pending.id, baseline);
  assert.equal(approvedContext.targetRange, 'C25');
  assert.equal(approvedContext.rows[2]?.find((cell) => cell.address === 'C25')?.value, 'source-25');
});

test('large pending spreadsheet ranges expose every original cell through bounded context pages', async () => {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('Range');
  sheet.addRow(Array.from({ length: 12 }, (_, index) => `Column ${index + 1}`));
  for (let row = 2; row <= 12; row += 1) sheet.addRow(Array.from({ length: 12 }, (_, column) => `original-${row}-${column + 1}`));
  const source = Buffer.from(await workbook.xlsx.writeBuffer());
  const baseline = await SpreadsheetDocumentAdapter.fromBuffer('range.xlsx', source, 'range-document');
  const active = await SpreadsheetDocumentAdapter.fromBuffer('range.xlsx', source, 'range-document');
  const values = Array.from({ length: 10 }, (_, row) => Array.from({ length: 10 }, (_, column) => `proposal-${row + 2}-${column + 2}`));
  const pending = active.registerPendingChange({ id: 'pending-range', operation: 'write_range', sheetName: 'Range', range: 'B2', values, reason: 'Review the complete selected matrix.', requiresReview: true });

  assert.equal(pending.range, 'B2:K11', 'a pending write-range start address is normalized to its full proposed range');
  const first = active.readChangeContext(pending.id, baseline, 0);
  const second = active.readChangeContext(pending.id, baseline, 1);
  const fourth = active.readChangeContext(pending.id, baseline, 3);
  assert.equal(first.viewMode, 'range');
  assert.equal(first.targetRange, 'B2:K11');
  assert.equal(first.targetCellCount, 100);
  assert.equal(first.pageCount, 4);
  assert.equal(first.range, 'B2:I6');
  assert.equal(second.range, 'J2:K6');
  assert.equal(fourth.range, 'J7:K11');
  assert.equal(fourth.rows[4]?.find((cell) => cell.address === 'K11')?.value, 'original-11-11');
  assert.throws(() => active.readChangeContext(pending.id, baseline, 4), /Change context page is out of range/);

  const raggedValues = [Array.from({ length: 50 }, (_, column) => `wide-${column + 1}`), ...Array.from({ length: 99 }, (_, row) => [`narrow-${row + 1}`])];
  const ragged = active.registerPendingChange({ id: 'pending-ragged-range', operation: 'write_range', sheetName: 'Range', range: 'B2', values: raggedValues, reason: 'Ragged but valid matrix.', requiresReview: true });
  const lastRaggedPage = active.readChangeContext(ragged.id, baseline, 139);
  assert.equal(ragged.range, 'B2:AY101');
  assert.equal(lastRaggedPage.pageCount, 140);
  assert.equal(lastRaggedPage.targetCellCount, 149);
  assert.equal(lastRaggedPage.range, 'AX97:AY101');
});

test('small context windows always include the complete proposal away from the workbook origin', async () => {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('Context');
  sheet.getCell('I14').value = 'far-edge';
  const source = Buffer.from(await workbook.xlsx.writeBuffer());
  const baseline = await SpreadsheetDocumentAdapter.fromBuffer('context.xlsx', source, 'context-document');
  const active = await SpreadsheetDocumentAdapter.fromBuffer('context.xlsx', source, 'context-document');
  const values = Array.from({ length: 5 }, (_, row) => Array.from({ length: 8 }, (_, column) => `proposal-${row}-${column}`));
  const change = active.registerPendingChange({ id: 'full-context', operation: 'write_range', sheetName: 'Context', range: 'B10', values, reason: 'Inspect every proposed cell.', requiresReview: true });
  const context = active.readChangeContext(change.id, baseline);
  assert.equal(context.viewMode, 'context');
  assert.equal(context.targetRange, 'B10:I14');
  assert.equal(context.range, 'B10:I14');
  assert.equal(context.rows[0]?.[0]?.address, 'B10');
  assert.equal(context.rows[4]?.[7]?.address, 'I14');
  assert.equal(context.rows[4]?.[7]?.value, 'far-edge');
});

test('separates automatic application from human review outcomes in canonical workbook records', async () => {
  const source = await createSourceWorkbook();
  const adapter = await SpreadsheetDocumentAdapter.fromBuffer('customers.xlsx', source);
  const automatic = adapter.writeCell('Customers', 'D2', 'LOW', 'Automatically applied low-risk value.', undefined, false, 'auto-cell');
  const pending = adapter.writeCell('Customers', 'D3', 'HIGH', 'Needs human confirmation.', undefined, true, 'pending-cell');
  const rejected = adapter.writeCell('Customers', 'D4', 'HIGH', 'Unsupported result.', undefined, true, 'rejected-cell');
  adapter.rejectChange(rejected.id);

  const automaticRecord = adapter.listAnnotations().find((annotation) => annotation.id === automatic.id);
  const pendingBefore = adapter.listAnnotations().find((annotation) => annotation.id === pending.id);
  const rejectedRecord = adapter.listAnnotations().find((annotation) => annotation.id === rejected.id);
  assert.equal(automaticRecord?.status, 'auto');
  assert.equal(automaticRecord?.approved, true, 'approved remains the operational flag that the cell value is applied');
  assert.equal(pendingBefore?.status, 'needs_review');
  assert.equal(rejectedRecord?.status, 'rejected');

  adapter.approveChange(pending.id);
  assert.equal(adapter.listAnnotations().find((annotation) => annotation.id === pending.id)?.status, 'approved');

  const corrected = adapter.annotate({
    id: 'corrected-cell', documentId: '', target: { kind: 'sheet', sheet: 'Customers', cellRange: 'D5' },
    label: 'Workbook cell update', evidence: '[["MEDIUM"]]', explanation: 'Human changed the proposed value.',
    reviewPriority: 'medium', status: 'corrected', operation: 'write_cell', values: [['MEDIUM']], reason: 'Human changed the proposed value.', requiresReview: false,
  });
  assert.equal(corrected.status, 'corrected');
});

test('canonical spreadsheet status overrides stale operational and review flags', async () => {
  const adapter = await SpreadsheetDocumentAdapter.fromBuffer('customers.xlsx', await createSourceWorkbook());
  const imported = adapter.annotate({
    id: 'canonical-auto', documentId: '', target: { kind: 'sheet', sheet: 'Customers', cellRange: 'D6' },
    label: 'Workbook cell update', evidence: '["AUTO"]', explanation: 'Automatically applied.',
    reviewPriority: 'high', status: 'auto', note: 'Automatically applied.', reason: 'Automatically applied.',
    operation: 'write_cell', values: [['AUTO']], requiresReview: true, approved: false, rejected: true,
  });
  assert.equal(imported.status, 'auto');
  assert.equal(imported.requiresReview, false);
  assert.equal(imported.approved, true, 'the automatic cell write stays operationally applied');
  assert.equal(imported.rejected, false);
  assert.deepEqual(adapter.readRange('Customers', 'D6').rows[0]?.[0], { address: 'D6', value: 'AUTO' });
});

test('restored write-range annotations must declare their complete bounded target', async () => {
  const adapter = await SpreadsheetDocumentAdapter.fromBuffer('customers.xlsx', await createSourceWorkbook());
  const baseRecord = {
    documentId: '', label: 'Workbook cell update', evidence: '[]', explanation: 'Imported review proposal.',
    reviewPriority: 'high' as const, status: 'needs_review' as const, operation: 'write_range' as const,
    reason: 'Review the whole proposed matrix.', requiresReview: true,
  };
  assert.throws(() => adapter.annotate({
    ...baseRecord, id: 'understated-range', target: { kind: 'sheet', sheet: 'Customers', cellRange: 'D6:D7' },
    values: [['one', 'two'], ['three']],
  }), /declared cell range must match/);
  assert.deepEqual(adapter.getChanges(), [], 'an invalid saved range must not register or apply a partial proposal');

  const accepted = adapter.annotate({
    ...baseRecord, id: 'complete-ragged-range', target: { kind: 'sheet', sheet: 'Customers', cellRange: 'D6:E7' },
    values: [['one', 'two'], ['three']],
  });
  assert.equal(accepted.status, 'needs_review', 'bounded ragged matrices remain supported when the target encloses their complete extent');
  assert.equal(adapter.getChanges()[0]?.range, 'D6:E7');
});

test('supports a table header row beyond the initial preview sample', async () => {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('Details');
  sheet.getCell('A21').value = 'Name';
  sheet.getCell('A22').value = 'Mina';
  const adapter = await SpreadsheetDocumentAdapter.fromBuffer('details.xlsx', Buffer.from(await workbook.xlsx.writeBuffer()));
  const change = adapter.createColumn('Details', 'Review', 21, 'Add a result beside the table header.', { requiresReview: false });
  assert.equal(change.range, 'B21');
  assert.equal(adapter.readRange('Details', 'B21').rows[0]?.[0]?.value, 'Review');
});

test('reserves pending columns and sizes Japanese headers by their rendered width', async () => {
  const workbook = new ExcelJS.Workbook();
  workbook.addWorksheet('Review').addRow(['ID', 'Value']);
  const adapter = await SpreadsheetDocumentAdapter.fromBuffer('review.xlsx', Buffer.from(await workbook.xlsx.writeBuffer()));
  const first = adapter.createColumn('Review', 'Risk', 1, 'First review column.', { requiresReview: true, id: 'risk-column' });
  const japanese = adapter.createColumn('Review', '日本語レビュー', 1, 'Japanese review column.', { requiresReview: true, id: 'japanese-column' });
  const longHeader = adapter.createColumn('Review', '日本語'.repeat(25), 1, 'Long Japanese header.', { requiresReview: true, id: 'long-japanese-column' });

  assert.equal(first.range, 'C1');
  assert.equal(japanese.range, 'D1');
  assert.equal(longHeader.range, 'E1');
  assert.equal(adapter.readRange('Review', 'C1:E1').rows[0]?.map((cell) => cell.value).join(','), ',,');

  adapter.approveChange(first.id);
  adapter.approveChange(japanese.id);
  adapter.approveChange(longHeader.id);
  const sheet = adapter.workbook.getWorksheet('Review');
  assert.equal(adapter.readRange('Review', 'C1:E1').rows[0]?.map((cell) => cell.value).join(','), `Risk,${'日本語レビュー'},${'日本語'.repeat(25)}`);
  assert.ok((sheet?.getColumn(4).width ?? 0) >= 16, 'full-width Japanese characters need about two Excel width units each');
  assert.equal(sheet?.getColumn(5).width, 40);
  assert.equal(sheet?.getCell('E1').alignment?.wrapText, true);
  assert.ok((sheet?.getRow(1).height ?? 0) >= 60, 'row height should account for wrapped full-width text');
});

test('stages cell and column edits at the selected table header row, applies only approved changes, and exports a separate workbook', async () => {
  const source = await createSourceWorkbook(true);
  const untouchedSource = Buffer.from(source);
  const adapter = await SpreadsheetDocumentAdapter.fromBuffer('customers.xlsx', source);

  const riskColumn = adapter.createColumn('Customers', 'Churn Risk', 3, 'Classify each customer.', { requiresReview: true, id: 'proposal-column' });
  assert.equal(riskColumn.range, 'D3');
  assert.equal(adapter.readRange('Customers', 'D3').rows[0]?.[0]?.value, null);
  adapter.approveChange(riskColumn.id);
  assert.equal(adapter.readRange('Customers', 'A1').rows[0]?.[0]?.value, 'Customer churn review');
  assert.equal(adapter.readRange('Customers', 'B2').rows[0]?.[0]?.value, null);
  assert.equal(adapter.readRange('Customers', 'D3').rows[0]?.[0]?.value, 'Churn Risk');
  assert.ok((adapter.workbook.getWorksheet('Customers')?.getColumn(4).width ?? 0) >= 'Churn Risk'.length + 2);

  const rejected = adapter.writeCell('Customers', 'D4', 'LOW', 'Aki has no support tickets.', 0.96, true, 'rejected-cell');
  adapter.rejectChange(rejected.id);
  assert.equal(adapter.readRange('Customers', 'D4').rows[0]?.[0]?.value, null);

  const accepted = adapter.writeRange('Customers', 'D4', [['LOW'], ['HIGH']], 'Risk classification based on activity.', 0.91, true, 'approved-range');
  adapter.approveChange(accepted.id);
  assert.deepEqual(adapter.readRange('Customers', 'D4:D5').rows.map((row) => row[0]?.value), ['LOW', 'HIGH']);
  assert.equal(adapter.getChanges().find((change) => change.id === 'approved-range')?.approved, true);
  assert.equal(adapter.getChanges().find((change) => change.id === 'rejected-cell')?.rejected, true);

  const exportResult = await adapter.export({ format: 'native-annotated' });
  const exported = exportResult.buffer;
  assert.equal(exportResult.fileName, 'customers-annotated.xlsx');
  assert.equal(exportResult.annotationsExported, 2);
  const reopened = await SpreadsheetDocumentAdapter.fromBuffer('customers.annotated.xlsx', exported);
  assert.equal(reopened.readRange('Customers', 'A1').rows[0]?.[0]?.value, 'Customer churn review');
  assert.equal(reopened.readRange('Customers', 'D3').rows[0]?.[0]?.value, 'Churn Risk');
  assert.deepEqual(reopened.readRange('Customers', 'D4:D5').rows.map((row) => row[0]?.value), ['LOW', 'HIGH']);
  assert.equal(reopened.readRange('Notes', 'A1').rows[0]?.[0]?.value, 'Keep this sheet');
  assert.deepEqual(source, untouchedSource, 'the uploaded source bytes stay unchanged');

  const restored = await SpreadsheetDocumentAdapter.fromSavedState('customers.xlsx', exported, adapter.getChanges());
  assert.deepEqual(restored.getChanges(), adapter.getChanges(), 'review and approval records are restored with the working workbook');
  assert.equal(restored.readRange('Customers', 'A1').rows[0]?.[0]?.value, 'Customer churn review');
  assert.equal(restored.readRange('Customers', 'D3').rows[0]?.[0]?.value, 'Churn Risk');
  assert.deepEqual(restored.readRange('Customers', 'D4:D5').rows.map((row) => row[0]?.value), ['LOW', 'HIGH']);
});

test('opens default-namespace drawing XML and preserves embedded images when exporting edits', async () => {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('Report');
  sheet.addRows([['Metric', 'Value'], ['Revenue', 1200]]);
  const imageId = workbook.addImage({
    buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+cZl8AAAAASUVORK5CYII=', 'base64') as never,
    extension: 'png',
  });
  sheet.addImage(imageId, 'D2:E5');
  const generated = Buffer.from(await workbook.xlsx.writeBuffer());
  const zip = await JSZip.loadAsync(generated);
  const drawingParts = Object.keys(zip.files).filter((name) => name.startsWith('xl/drawings/') && name.endsWith('.xml') && !name.includes('/_rels/'));
  assert.equal(drawingParts.length, 1);
  for (const name of drawingParts) {
    const xml = await zip.file(name)!.async('string');
    zip.file(name, xml.replaceAll('<xdr:', '<').replaceAll('</xdr:', '</').replaceAll('xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing"', 'xmlns="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing"'));
  }
  const source = Buffer.from(await zip.generateAsync({ type: 'nodebuffer' }));
  const originalSource = Buffer.from(source);
  const adapter = await SpreadsheetDocumentAdapter.fromBuffer('image-report.xlsx', source);
  assert.equal(adapter.workbook.worksheets[0]?.getImages().length, 1);

  adapter.writeCell('Report', 'C2', 'Checked', 'Human-reviewed result.', undefined, false, 'image-sheet-cell');
  const exported = await adapter.export({ format: 'native-annotated' });
  const reopened = await SpreadsheetDocumentAdapter.fromBuffer('image-report-annotated.xlsx', exported.buffer);
  assert.deepEqual(reopened.readRange('Report', 'C2').rows[0]?.[0]?.value, 'Checked');
  assert.equal(reopened.workbook.worksheets[0]?.getImages().length, 1);
  assert.deepEqual(source, originalSource, 'normalization and editing leave uploaded source bytes unchanged');
});

test('keeps merged edits on the selected sheet and refuses redirects before writing or recording a range', async () => {
  const book = new ExcelJS.Workbook();
  const image = book.addImage({
    buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+cZl8AAAAASUVORK5CYII=', 'base64') as never,
    extension: 'png',
  });
  for (const name of ['東', '西']) {
    const sheet = book.addWorksheet(name);
    sheet.mergeCells('B3:C4');
    sheet.getCell('B3').value = name;
    sheet.addImage(image, 'E2:F3');
    sheet.addImage(image, 'G4:H5');
  }
  const source = Buffer.from(await book.xlsx.writeBuffer());
  const open = () => SpreadsheetDocumentAdapter.fromBuffer('summary.xlsx', source, 'review');
  const adapter = await open();
  for (const pending of [false, true]) {
    assert.throws(() => adapter.writeCell('東', 'C4', null, 'clear', undefined, pending), /東!C4.*B3/);
    assert.throws(() => adapter.writeRange('西', 'A3', [['new', 'first', 'last']], 'range', 1, pending), /西!C3.*B3/);
  }
  assert.deepEqual(adapter.readRange('西', 'A3:B3').rows[0]?.map(c => c.value), [null, '西']);
  assert.equal(adapter.getChanges().length, 0);
  assert.equal(adapter.listAnnotations().length, 0);
  const change = adapter.writeCell('東', 'B3', 'east', 'edit anchor', 1, true);
  adapter.approveChange(change.id);
  // The second row does not write B4 even though it is in the bounding rectangle.
  adapter.writeRange('西', 'A3', [['left', 'west'], ['below']], 'ragged', 1, false);
  const records = JSON.parse((await adapter.export({ format: 'annotations-json' })).buffer.toString()).documentAnnotations;
  assert.deepEqual(records.map((record: {target: unknown}) => record.target), [
    { kind: 'sheet', sheet: '東', cellRange: 'B3' }, { kind: 'sheet', sheet: '西', cellRange: 'A3:B4' },
  ]);
  const restored = await open();
  restored.replaceAnnotations(records);
  for (const version of [adapter, restored]) {
    const output = await version.export({ format: 'native-annotated' });
    const reopened = await SpreadsheetDocumentAdapter.fromBuffer('out.xlsx', output.buffer);
    for (const [sheet, value] of [['東', 'east'], ['西', 'west']] as const) {
      const ws = reopened.workbook.getWorksheet(sheet)!;
      assert.equal(ws.getCell('B3').value, value);
      assert.equal(ws.getCell('C4').master.address, 'B3');
      assert.equal(ws.getImages().length, 2);
    }
  }
});

test('guards merged members during replay, staging, column selection and legacy approval', async () => {
  const book = new ExcelJS.Workbook();
  book.addWorksheet('Plan').mergeCells('A1:B1');
  const source = Buffer.from(await book.xlsx.writeBuffer());
  const adapter = await SpreadsheetDocumentAdapter.fromBuffer('test.xlsx', source);
  const pending = { id: 'old', operation: 'write_cell' as const, sheetName: 'Plan', range: 'B1', values: [['x']], requiresReview: true, reason: 'proposal' };
  assert.throws(() => adapter.registerPendingChange(pending), /Plan!B1.*A1/);
  const old = await SpreadsheetDocumentAdapter.fromSavedState('test.xlsx', source, [pending]);
  assert.throws(() => old.approveChange('old'), /Plan!B1.*A1/);
  assert.equal(old.getChanges()[0]?.requiresReview, true);
  assert.equal(old.readRange('Plan', 'A1').rows[0]?.[0]?.value, null);
  const record = old.listAnnotations()[0]!;
  for (const operation of ['write_cell', 'create_column', 'write_range'] as const) {
    assert.throws(() => adapter.annotate({ ...record, operation, status: 'approved' }), /Plan!B1.*A1/);
  }
  assert.equal(adapter.getChanges().length, 0);
  adapter.annotate({ ...record, status: 'rejected' });
  assert.equal(adapter.getChanges()[0]?.rejected, true);
  assert.equal(adapter.createColumn('Plan', 'A', 1, 'first', { requiresReview: true }).range, 'A1');
  assert.equal(adapter.createColumn('Plan', 'C', 1, 'next', { requiresReview: true }).range, 'C1');
});
