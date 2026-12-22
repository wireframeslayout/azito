import JSZip from 'jszip';

/** Asks the application that opens the saved file to calculate every formula again. */
export async function requestRecalculation(data: ArrayBuffer): Promise<Uint8Array> {
  const zip = await JSZip.loadAsync(data);
  const workbook = zip.file('xl/workbook.xml');
  if (!workbook) throw new Error('Invalid workbook');
  const xml = await workbook.async('string');
  const next = /<calcPr\b/.test(xml)
    ? xml.replace(/<calcPr\b(?![^>]*\bfullCalcOnLoad=)/, '<calcPr fullCalcOnLoad="1"')
    : xml.replace('</workbook>', '<calcPr fullCalcOnLoad="1"/></workbook>');
  zip.file('xl/workbook.xml', next);
  return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
}
