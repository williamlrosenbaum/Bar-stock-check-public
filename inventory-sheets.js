/* Printable .xlsx inventory sheets and confirmed import for this browser-only app. */
(() => {
  const tools = window.BarStockInventorySheetTools;
  const JSZip = window.JSZip;
  const $ = id => document.getElementById(id);
  const exportButton = $('export-inventory-sheets');
  const chooseButton = $('choose-inventory-workbook');
  const fileInput = $('inventory-workbook-file');
  const reviewDialog = $('inventory-import-review');
  if (!tools || !JSZip || !exportButton || !chooseButton || !fileInput || !reviewDialog) return;

  const columns = ['Product', 'Category', 'Unit', 'Current quantity', 'Physical count', 'Notes', 'Product ID'];
  const escXml = value => String(value ?? '').replace(/[<>&"']/g, char => ({'<':'&lt;','>':'&gt;','&':'&amp;','"':'&quot;',"'":'&apos;'}[char]));
  const columnName = index => { let result = ''; for (index++; index; index = Math.floor((index - 1) / 26)) result = String.fromCharCode(65 + ((index - 1) % 26)) + result; return result; };
  const cellText = (ref, value, style = 0) => `<c r="${ref}" t="inlineStr"${style ? ` s="${style}"` : ''}><is><t xml:space="preserve">${escXml(value)}</t></is></c>`;
  const cellNumber = (ref, value, style = 0) => `<c r="${ref}"${style ? ` s="${style}"` : ''}><v>${Number(value)}</v></c>`;
  const status = message => { $('inventory-sheets-status').textContent = message; };
  let pendingEntries = null;

  function worksheetXml(location, products, createdAt) {
    const lastRow = 6 + products.length;
    const title = cellText('A1', `${location.name} — Physical Inventory`, 2);
    const asOf = cellText('A2', `Saved quantities as of ${new Date(createdAt).toLocaleString()}`);
    const instruction = cellText('A4', 'Write the physical quantity in the blank Physical count column. Leave a cell blank to skip that product. Keep this page with its location.');
    const header = columns.map((label, index) => cellText(`${columnName(index)}6`, label, 1)).join('');
    const rows = products.map((product, index) => {
      const row = index + 7;
      return `<row r="${row}">${cellText(`A${row}`, product.name)}${cellText(`B${row}`, product.type)}${cellText(`C${row}`, product.unit)}${cellNumber(`D${row}`, product.counts[location.id])}<c r="E${row}"/><c r="F${row}"/>${cellText(`G${row}`, product.id)}</row>`;
    }).join('');
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheetPr><pageSetUpPr fitToPage="1" autoPageBreaks="0"/></sheetPr><dimension ref="A1:G${lastRow}"/><sheetViews><sheetView showGridLines="0" workbookViewId="0"><pane ySplit="6" topLeftCell="A7" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><sheetFormatPr defaultRowHeight="19"/><cols><col min="1" max="1" width="28" customWidth="1"/><col min="2" max="2" width="17" customWidth="1"/><col min="3" max="3" width="13" customWidth="1"/><col min="4" max="5" width="17" customWidth="1"/><col min="6" max="6" width="25" customWidth="1"/><col min="7" max="7" width="2" hidden="1" customWidth="1"/></cols><sheetData><row r="1" ht="30" customHeight="1">${title}</row><row r="2">${asOf}</row><row r="4" ht="32" customHeight="1">${instruction}</row><row r="6" ht="26" customHeight="1">${header}</row>${rows}</sheetData><autoFilter ref="A6:F${lastRow}"/><dataValidations count="1"><dataValidation type="decimal" operator="greaterThanOrEqual" allowBlank="1" showErrorMessage="1" errorTitle="Invalid quantity" error="Enter a quantity greater than or equal to zero." sqref="E7:E${lastRow}"><formula1>0</formula1></dataValidation></dataValidations><pageMargins left="0.25" right="0.25" top="0.5" bottom="0.5" header="0.2" footer="0.2"/><pageSetup orientation="portrait" paperSize="1" fitToWidth="1" fitToHeight="1"/></worksheet>`;
  }

  function workbookXml(locations, productCount) {
    const sheets = locations.map((location, index) => `<sheet name="${escXml(location.name)}" sheetId="${index + 1}" r:id="rId${index + 1}"/>`).join('');
    const printAreas = locations.map((location, index) => `<definedName name="_xlnm.Print_Area" localSheetId="${index}">'${escXml(location.name)}'!$A$1:$F$${6 + productCount}</definedName>`).join('');
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><bookViews><workbookView/></bookViews><sheets>${sheets}</sheets><definedNames>${printAreas}</definedNames><calcPr calcId="191029"/></workbook>`;
  }

  function makeStyles() {
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="16"/><color rgb="FF123B3A"/><name val="Calibri"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFE6F2EF"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border><border><left style="thin"><color rgb="FFCBD8D6"/></left><right style="thin"><color rgb="FFCBD8D6"/></right><top style="thin"><color rgb="FFCBD8D6"/></top><bottom style="thin"><color rgb="FFCBD8D6"/></bottom><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="3"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="0" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;
  }

  async function exportWorkbook() {
    const result = tools.getInventory();
    if (!result.ok) throw new Error(result.code === 'storage_unavailable' ? 'Saved inventory cannot be read, so a workbook was not created.' : 'Inventory is unavailable.');
    if (!result.products.length) throw new Error('There are no saved products to export. Add or load inventory first.');
    if (result.products.some(product => result.locations.some(location => !Number.isFinite(Number(product.counts[location.id])) || Number(product.counts[location.id]) < 0))) throw new Error('At least one saved location count is unavailable. Correct the inventory before exporting.');
    const zip = new JSZip();
    const createdAt = new Date().toISOString();
    const types = result.locations.map((_, index) => `<Override PartName="/xl/worksheets/sheet${index + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('');
    zip.file('[Content_Types].xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${types}</Types>`);
    zip.file('_rels/.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`);
    zip.file('xl/workbook.xml', workbookXml(result.locations, result.products.length));
    zip.file('xl/_rels/workbook.xml.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${result.locations.map((_, index) => `<Relationship Id="rId${index + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${index + 1}.xml"/>`).join('')}<Relationship Id="rId${result.locations.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`);
    zip.file('xl/styles.xml', makeStyles());
    result.locations.forEach((location, index) => zip.file(`xl/worksheets/sheet${index + 1}.xml`, worksheetXml(location, result.products, createdAt)));
    const blob = await zip.generateAsync({ type: 'blob', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', compression: 'DEFLATE', compressionOptions: { level: 6 } });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `bar-inventory-${new Date().toISOString().slice(0, 10)}.xlsx`;
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
    status(`Downloaded a workbook with ${result.products.length} products on ${result.locations.length} location sheets. Print the sheets for the physical count.`);
  }

  function parseXml(text, label) {
    const doc = new DOMParser().parseFromString(text, 'application/xml');
    if (doc.querySelector('parsererror')) throw new Error(`The workbook ${label} could not be read.`);
    return doc;
  }
  function descendants(element, tag) { return Array.from(element.getElementsByTagName('*')).filter(child => child.localName === tag); }
  function cellValue(cell, sharedStrings) {
    if (!cell) return '';
    const formula = descendants(cell, 'f')[0];
    if (formula) return { formula: true };
    const type = cell.getAttribute('t');
    if (type === 'inlineStr') return descendants(cell, 't').map(node => node.textContent || '').join('');
    const valueNode = descendants(cell, 'v')[0];
    if (!valueNode) return '';
    const value = valueNode.textContent || '';
    if (type === 's') return sharedStrings[Number(value)] ?? '';
    if (type === 'b') return value === '1';
    return value;
  }
  function cellMap(row, sharedStrings) {
    const map = new Map();
    for (const cell of descendants(row, 'c')) {
      const ref = cell.getAttribute('r') || '';
      const column = ref.match(/^[A-Z]+/)?.[0];
      if (column) map.set(column, cellValue(cell, sharedStrings));
    }
    return map;
  }
  async function readWorkbook(file) {
    if (!file || file.size > 10 * 1024 * 1024) throw new Error('Choose an Excel .xlsx workbook smaller than 10 MB.');
    const zip = await JSZip.loadAsync(file);
    const workbookFile = zip.file('xl/workbook.xml');
    const relsFile = zip.file('xl/_rels/workbook.xml.rels');
    if (!workbookFile || !relsFile) throw new Error('This file is not a supported .xlsx inventory workbook. Download a fresh inventory workbook from this page.');
    const workbookDoc = parseXml(await workbookFile.async('text'), 'sheet list');
    const relsDoc = parseXml(await relsFile.async('text'), 'sheet references');
    const relMap = new Map(descendants(relsDoc, 'Relationship').map(item => [item.getAttribute('Id'), item.getAttribute('Target')]));
    const sharedFile = zip.file('xl/sharedStrings.xml');
    const sharedStrings = sharedFile ? descendants(parseXml(await sharedFile.async('text'), 'product labels'), 'si').map(item => descendants(item, 't').map(node => node.textContent || '').join('')) : [];
    const sheets = descendants(workbookDoc, 'sheet');
    const inventory = tools.getInventory();
    if (!inventory.ok) throw new Error('Saved inventory cannot be read. The workbook was not applied.');
    const expectedLocations = inventory.locations;
    const byName = new Map(expectedLocations.map(location => [location.name, location]));
    if (sheets.length !== expectedLocations.length || new Set(sheets.map(sheet => sheet.getAttribute('name'))).size !== sheets.length || sheets.some(sheet => !byName.has(sheet.getAttribute('name')))) throw new Error('The workbook must contain exactly one sheet for each current location. Download a fresh inventory workbook if the location sheets were renamed, removed, or added.');
    const productsById = new Map(inventory.products.map(product => [product.id, product]));
    const entries = [];
    let blankCount = 0;
    for (const sheet of sheets) {
      const location = byName.get(sheet.getAttribute('name'));
      const target = relMap.get(sheet.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'id'));
      if (!target) throw new Error(`The ${location.name} sheet is missing from the workbook.`);
      const path = target.startsWith('/') ? target.slice(1) : `xl/${target.replace(/^\.\//, '')}`;
      const sheetFile = zip.file(path);
      if (!sheetFile) throw new Error(`The ${location.name} sheet could not be opened.`);
      const sheetDoc = parseXml(await sheetFile.async('text'), `${location.name} sheet`);
      const rows = descendants(sheetDoc, 'row');
      const rowByNumber = new Map(rows.map(row => [Number(row.getAttribute('r')), cellMap(row, sharedStrings)]));
      const header = rowByNumber.get(6);
      if (!header || columns.some((label, index) => String(header.get(columnName(index)) ?? '') !== label)) throw new Error(`The ${location.name} sheet does not match the inventory workbook layout. Download a fresh workbook.`);
      const seen = new Set();
      for (const [rowNumber, cells] of rowByNumber) {
        if (rowNumber < 7) continue;
        const id = cells.get('G');
        const typedValue = cells.get('E');
        const hasRowData = ['A', 'B', 'C', 'D', 'E', 'F', 'G'].some(column => String(cells.get(column) ?? '').trim() !== '');
        if (!hasRowData) continue;
        if (typeof id !== 'string' || !id || !productsById.has(id)) throw new Error(`The ${location.name} sheet has a missing or unknown product ID on row ${rowNumber}. Start again with a fresh workbook.`);
        if (seen.has(id)) throw new Error(`The ${location.name} sheet lists the same product more than once.`);
        seen.add(id);
        const product = productsById.get(id);
        if (String(cells.get('A') ?? '') !== product.name) throw new Error(`The product name for one row on ${location.name} was changed. Download a fresh workbook so the count can be matched safely.`);
        if (typedValue && typeof typedValue === 'object' && typedValue.formula) throw new Error(`The physical count for ${product.name} at ${location.name} contains a formula. Enter a number instead.`);
        const text = String(typedValue ?? '').trim();
        if (!text) { blankCount++; continue; }
        const numericCell = descendants(sheetDoc, 'c').find(cell => cell.getAttribute('r') === `E${rowNumber}`);
        const cellType = numericCell?.getAttribute('t');
        if ((cellType && cellType !== 'n') || !Number.isFinite(Number(text)) || Number(text) < 0) throw new Error(`Enter a valid nonnegative number for ${product.name} at ${location.name}. Invalid counts were not imported.`);
        entries.push({ locationId: location.id, productId: id, name: product.name, unit: product.unit, location: location.name, previous: Number(product.counts[location.id]), count: Number(text) });
      }
      if (seen.size !== productsById.size || [...productsById.keys()].some(id => !seen.has(id))) throw new Error(`The ${location.name} sheet does not contain the complete current product list. Download a fresh workbook before importing.`);
    }
    if (!entries.length) throw new Error('No physical counts were entered. Inventory was not changed.');
    return { entries, blankCount };
  }

  function renderReview(parsed) {
    pendingEntries = parsed.entries;
    const groups = new Map();
    for (const entry of parsed.entries) {
      const group = groups.get(entry.locationId) || { name: entry.location, rows: [] };
      group.rows.push(entry);
      groups.set(entry.locationId, group);
    }
    const changed = parsed.entries.filter(entry => entry.previous !== entry.count).length;
    $('inventory-import-summary').textContent = `${parsed.entries.length} physical count${parsed.entries.length === 1 ? '' : 's'} found across ${groups.size} location${groups.size === 1 ? '' : 's'}; ${changed} will change the saved quantity. ${parsed.blankCount} blank count cell${parsed.blankCount === 1 ? '' : 's'} will be left unchanged.`;
    $('inventory-import-rows').replaceChildren();
    for (const group of groups.values()) {
      const section = document.createElement('section');
      section.className = 'inventory-import-group';
      const heading = document.createElement('h3');
      heading.textContent = group.name;
      const table = document.createElement('table');
      table.innerHTML = '<thead><tr><th>Product</th><th>Saved quantity</th><th>Physical count</th><th>Change</th></tr></thead><tbody></tbody>';
      const body = table.querySelector('tbody');
      for (const entry of group.rows) {
        const tr = document.createElement('tr');
        const difference = entry.count - entry.previous;
        const values = [entry.name, `${entry.previous} ${entry.unit}`, `${entry.count} ${entry.unit}`, difference === 0 ? 'No change' : `${difference > 0 ? '+' : ''}${difference} ${entry.unit}`];
        values.forEach((value, index) => { const td = document.createElement('td'); td.textContent = value; if (index === 3 && difference === 0) td.className = 'inventory-import-same'; tr.append(td); });
        body.append(tr);
      }
      section.append(heading, table);
      $('inventory-import-rows').append(section);
    }
    $('inventory-import-error').classList.remove('show');
    $('confirm-inventory-import').disabled = false;
    reviewDialog.showModal();
  }

  exportButton.addEventListener('click', async () => {
    exportButton.disabled = true;
    try { await exportWorkbook(); }
    catch (error) { status(error?.message || 'The workbook could not be created.'); }
    finally { exportButton.disabled = false; }
  });
  chooseButton.addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', async () => {
    const file = fileInput.files?.[0];
    fileInput.value = '';
    if (!file) return;
    chooseButton.disabled = true;
    status(`Reading ${file.name}…`);
    try {
      const parsed = await readWorkbook(file);
      status('Workbook read. Review its physical counts before saving.');
      renderReview(parsed);
    } catch (error) {
      status(error?.message || 'The workbook could not be read. Inventory was not changed.');
    } finally { chooseButton.disabled = false; }
  });
  $('cancel-inventory-import').addEventListener('click', () => { pendingEntries = null; reviewDialog.close(); status('Import cancelled. Inventory was not changed.'); });
  $('confirm-inventory-import').addEventListener('click', () => {
    if (!pendingEntries) return;
    const button = $('confirm-inventory-import');
    button.disabled = true;
    const result = tools.applyImportedCounts(pendingEntries.map(({ locationId, productId, count }) => ({ locationId, productId, count })));
    if (!result.ok) {
      $('inventory-import-error').textContent = result.code === 'storage_write_failed' ? 'The browser could not save the inventory. No successful update was confirmed; check the storage warning before trying again.' : 'The inventory could not be updated because the current data changed or is unavailable. Close this review and import the workbook again.';
      $('inventory-import-error').classList.add('show');
      button.disabled = false;
      return;
    }
    const summary = `${result.changedCount} saved ${result.changedCount === 1 ? 'quantity' : 'quantities'} updated across ${result.locations.length} location${result.locations.length === 1 ? '' : 's'}.`;
    pendingEntries = null;
    reviewDialog.close();
    status(`${summary} Blank count cells were left unchanged.`);
  });
})();
