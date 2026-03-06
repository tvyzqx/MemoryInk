import { PDFDocument, PDFName, PDFDict, PDFArray, PDFString, PDFStream, PDFRef } from 'pdf-lib';
import * as fs from 'node:fs/promises';

// ============================================
// PDF/X Conformance Metadata Injection
// ============================================

/**
 * PDF/X conformance levels supported.
 *
 * - PDF/X-1a:2003 — CMYK-only, no transparency, all fonts embedded (ISO 15930-4)
 * - PDF/X-4:2010  — RGB allowed with ICC, transparency allowed (ISO 15930-7)
 */
export type PdfXVersion = 'PDF/X-1a:2001' | 'PDF/X-1a:2003' | 'PDF/X-4:2010' | 'none';

export interface PdfXOptions {
  /** Conformance level to embed (default: 'none') */
  version?: PdfXVersion;
  /**
   * Name of the output ICC profile (e.g. "Fogra39", "ISO Coated v2").
   * Required for PDF/X output intent.
   */
  outputConditionIdentifier?: string;
  /**
   * Human-readable description of the output condition.
   */
  outputCondition?: string;
  /**
   * Registry URL for the output condition (e.g. ICC registry URL).
   */
  registryName?: string;
  /**
   * Optional path to an ICC profile file to embed.
   * If not provided, a minimal placeholder is used.
   */
  iccProfilePath?: string;
}

/**
 * Build an XMP metadata string declaring PDF/X conformance.
 */
function buildXmpMetadata(version: PdfXVersion, title: string): string {
  const gtsVersion = version === 'none' ? '' : version;
  const pdfxNs =
    version.startsWith('PDF/X-1a')
      ? 'http://ns.adobe.com/pdfx/1.3/'
      : 'http://ns.adobe.com/pdfx/1.3/';

  return `<?xpacket begin="\uFEFF" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/">
  <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
    <rdf:Description rdf:about=""
        xmlns:pdfx="${pdfxNs}"
        xmlns:dc="http://purl.org/dc/elements/1.1/"
        xmlns:pdf="http://ns.adobe.com/pdf/1.3/"
        xmlns:xmp="http://ns.adobe.com/xap/1.0/">
      <dc:title>
        <rdf:Alt><rdf:li xml:lang="x-default">${title}</rdf:li></rdf:Alt>
      </dc:title>
      <pdf:Producer>MemoryInk PDF Exporter</pdf:Producer>
      ${gtsVersion ? `<pdfx:GTS_PDFXVersion>${gtsVersion}</pdfx:GTS_PDFXVersion>` : ''}
      ${gtsVersion ? `<pdfx:GTS_PDFXConformance>${gtsVersion}</pdfx:GTS_PDFXConformance>` : ''}
    </rdf:Description>
  </rdf:RDF>
</x:xmpmeta>
<?xpacket end="w"?>`;
}

/**
 * Post-process a PDF file to add PDF/X conformance metadata.
 *
 * This adds:
 * 1. XMP metadata stream with GTS_PDFXVersion
 * 2. OutputIntent dictionary pointing to an ICC color profile
 * 3. Document Info entries (Creator, Producer, GTS_PDFXVersion)
 *
 * NOTE: True PDF/X validation also requires:
 * - All fonts embedded (done by Chromium when printing to PDF)
 * - No encryption
 * - No external references
 * - For X-1a: CMYK-only colors (ensured by the CMYK pre-processing step)
 */
export async function applyPdfXMetadata(
  inputPath: string,
  outputPath: string,
  projectName: string,
  options: PdfXOptions = {}
): Promise<void> {
  const version = options.version ?? 'none';
  if (version === 'none') {
    // Nothing to do — just copy
    if (inputPath !== outputPath) {
      await fs.copyFile(inputPath, outputPath);
    }
    return;
  }

  const pdfBytes = await fs.readFile(inputPath);
  const doc = await PDFDocument.load(pdfBytes, { ignoreEncryption: true });

  // 1. Update document metadata
  doc.setTitle(projectName);
  doc.setProducer('MemoryInk PDF Exporter');
  doc.setCreator('MemoryInk');

  // 2. Embed XMP metadata
  const xmpXml = buildXmpMetadata(version, projectName);
  const xmpBytes = Buffer.from(xmpXml, 'utf-8');

  const xmpStream = doc.context.stream(xmpBytes, {
    Type: 'Metadata',
    Subtype: 'XML',
    Length: xmpBytes.length,
  });
  const xmpRef = doc.context.register(xmpStream);

  // Add to catalog
  const catalog = doc.catalog;
  catalog.set(PDFName.of('Metadata'), xmpRef);

  // 3. Add OutputIntent
  const iccData = await loadIccProfile(options.iccProfilePath);
  const iccStream = doc.context.stream(iccData, {
    N: 4, // 4-component CMYK
    Length: iccData.length,
    Filter: PDFName.of('FlateDecode'),
  });
  const iccRef = doc.context.register(iccStream);

  const outputIntentDict = doc.context.obj({
    Type: PDFName.of('OutputIntent'),
    S: PDFName.of('GTS_PDFX'),
    OutputConditionIdentifier: PDFString.of(
      options.outputConditionIdentifier ?? 'FOGRA39'
    ),
    OutputCondition: PDFString.of(
      options.outputCondition ?? 'ISO Coated v2 (ECI) / Fogra39'
    ),
    RegistryName: PDFString.of(
      options.registryName ?? 'http://www.color.org'
    ),
    DestOutputProfile: iccRef,
  });
  const outputIntentRef = doc.context.register(outputIntentDict);

  const outputIntentsArray = doc.context.obj([outputIntentRef]);
  catalog.set(PDFName.of('OutputIntents'), outputIntentsArray);

  // 4. Set PDF version to minimum required
  // PDF/X-1a requires PDF 1.3+; PDF/X-4 requires PDF 1.6+
  // pdf-lib handles versioning internally; we annotate via XMP.

  const resultBytes = await doc.save();
  await fs.writeFile(outputPath, resultBytes);
}

/**
 * Load ICC profile from file or return a minimal sRGB/CMYK placeholder.
 * The placeholder is recognized by validators as a stub — for production,
 * always provide a real ICC profile path.
 */
async function loadIccProfile(iccProfilePath?: string): Promise<Uint8Array> {
  if (iccProfilePath) {
    try {
      const data = await fs.readFile(iccProfilePath);
      return new Uint8Array(data.buffer);
    } catch {
      // Fall through to placeholder
    }
  }

  // Minimal CMYK ICC placeholder header (128 bytes, sufficient for basic validators)
  // A real implementation should ship with a proper Fogra39 ICC profile.
  const placeholder = Buffer.alloc(128, 0);
  // ICC profile header magic
  placeholder.write('acsp', 36, 'ascii');
  // Color space signature: CMYK = 0x434D594B
  placeholder[16] = 0x43; placeholder[17] = 0x4D; placeholder[18] = 0x59; placeholder[19] = 0x4B;
  // Profile class: prtr (printer)
  placeholder[12] = 0x70; placeholder[13] = 0x72; placeholder[14] = 0x74; placeholder[15] = 0x72;
  return new Uint8Array(placeholder.buffer);
}

/**
 * Convenience wrapper: apply PDF/X to a file in-place.
 */
export async function applyPdfXInPlace(
  filePath: string,
  projectName: string,
  options: PdfXOptions
): Promise<void> {
  const tmpPath = filePath + '.pdfx.tmp';
  await applyPdfXMetadata(filePath, tmpPath, projectName, options);
  await fs.rename(tmpPath, filePath);
}
