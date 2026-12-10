import type { Content, TDocumentDefinitions } from 'pdfmake/interfaces'
import type { LawNode, ParsedLaw } from './lawParser'
import type { Paragraph as DocxParagraph } from 'docx'

export interface AbntExportOptions {
  fileName?: string
  documentTitle?: string
  longQuote?: string
  reference?: string
}

interface AbntQuote {
  text: string
  reference: string
}

interface PdfLineHeightCssStyle {
  lineHeightMode?: 'fontHeight' | 'css'
}

interface PdfMakeBrowser {
  addFontContainer(container: {
    standardFonts: unknown[]
    fonts: Record<
      string,
      {
        normal: string
        bold: string
        italics: string
        bolditalics: string
      }
    >
  }): void
  createPdf(definition: TDocumentDefinitions): {
    download(fileName?: string): Promise<void>
  }
}

const PDF_FONT = 'Times New Roman'
const DOCX_FONT = 'Times New Roman'
const DOCX_BODY_SIZE = 24
const DOCX_QUOTE_SIZE = 20
const DOCX_LINE_15 = 360
const DOCX_LINE_SINGLE = 240
const DOCX_FIRST_LINE_INDENT = 709
const DOCX_INCISO_INDENT = 709
const DOCX_ALINEA_INDENT = 1417
const DOCX_QUOTE_INDENT = 2268
const DOCX_A4_WIDTH = 11906
const DOCX_A4_HEIGHT = 16838
const DOCX_MARGIN_TOP = 1701
const DOCX_MARGIN_LEFT = 1701
const DOCX_MARGIN_BOTTOM = 1134
const DOCX_MARGIN_RIGHT = 1134
const PDF_MARGIN_TOP = 85.04
const PDF_MARGIN_LEFT = 85.04
const PDF_MARGIN_BOTTOM = 56.69
const PDF_MARGIN_RIGHT = 56.69
const PDF_QUOTE_INDENT = 113.4

const CF88_REFERENCE =
  'BRASIL. Constituição da República Federativa do Brasil de 1988. Brasília, DF: Presidência da República, 1988.'

function resolveTitle(parsed: ParsedLaw, options: AbntExportOptions): string {
  return options.documentTitle ?? parsed.title ?? 'Documento jurídico'
}

function slugify(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 70)
}

function resolveFileBase(parsed: ParsedLaw, options: AbntExportOptions): string {
  if (options.fileName) {
    return options.fileName.replace(/\.(docx|pdf)$/i, '')
  }

  return `${slugify(resolveTitle(parsed, options)) || 'documento-juridico'}-abnt`
}

function collectArticleNodes(nodes: LawNode[], output: LawNode[] = []): LawNode[] {
  for (const node of nodes) {
    if (node.kind === 'article') output.push(node)
    collectArticleNodes(node.children, output)
  }
  return output
}

function pickLongQuote(parsed: ParsedLaw): string {
  const articles = collectArticleNodes(parsed.root)
  let bestText = ''

  for (const article of articles) {
    if (
      article.text.length > bestText.length &&
      article.text.length >= 120 &&
      article.text.length <= 1200
    ) {
      bestText = article.text
    }
  }

  if (bestText) return bestText
  if (articles[0]?.text) return articles[0].text

  const preamble = parsed.preamble.join(' ')
  return preamble || 'Não há texto suficiente para compor a citação longa.'
}

function buildReference(parsed: ParsedLaw, options: AbntExportOptions): string {
  if (options.reference) return options.reference
  const title = resolveTitle(parsed, options)

  return /constitui[cç][aã]o/i.test(title)
    ? CF88_REFERENCE
    : `Fonte: ${title}.`
}

function buildQuote(parsed: ParsedLaw, options: AbntExportOptions): AbntQuote {
  return {
    text: options.longQuote ?? pickLongQuote(parsed),
    reference: buildReference(parsed, options),
  }
}

function triggerBrowserDownload(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = fileName
  anchor.rel = 'noopener'
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

function structureHeading(node: LawNode): string {
  return node.heading ? `${node.label} — ${node.heading}` : node.label
}

function buildDocxParagraphs(
  parsed: ParsedLaw,
  docx: typeof import('docx'),
  quote: AbntQuote,
  title: string,
): DocxParagraph[] {
  const { AlignmentType, LineRuleType, Paragraph, TextRun } = docx
  const paragraphs: DocxParagraph[] = []
  const bodySpacing = {
    line: DOCX_LINE_15,
    lineRule: LineRuleType.AUTO,
    before: 0,
    after: 0,
  }
  const quoteSpacing = {
    line: DOCX_LINE_SINGLE,
    lineRule: LineRuleType.AUTO,
    before: 0,
    after: 0,
  }

  paragraphs.push(
    new Paragraph({
      alignment: AlignmentType.CENTER,
      spacing: { ...bodySpacing, after: 240 },
      children: [new TextRun({ text: title, bold: true })],
    }),
  )

  function addHeading(node: LawNode): void {
    paragraphs.push(
      new Paragraph({
        alignment: AlignmentType.LEFT,
        spacing: { ...bodySpacing, before: 240, after: 120 },
        keepNext: true,
        children: [new TextRun({ text: structureHeading(node), bold: true })],
      }),
    )
  }

  function addArticle(node: LawNode): void {
    paragraphs.push(
      new Paragraph({
        alignment: AlignmentType.JUSTIFIED,
        spacing: { ...bodySpacing, before: 120 },
        indent: { firstLine: DOCX_FIRST_LINE_INDENT },
        children: [
          new TextRun({ text: `${node.label} `, bold: true }),
          ...(node.text ? [new TextRun({ text: node.text })] : []),
        ],
      }),
    )
  }

  function addParagraphNode(node: LawNode): void {
    const label =
      node.label === 'Parágrafo único' ? `${node.label}. ` : `${node.label} `

    paragraphs.push(
      new Paragraph({
        alignment: AlignmentType.JUSTIFIED,
        spacing: { ...bodySpacing, before: 120 },
        indent: { firstLine: DOCX_FIRST_LINE_INDENT },
        children: [
          new TextRun({ text: label, bold: true }),
          ...(node.text ? [new TextRun({ text: node.text })] : []),
        ],
      }),
    )
  }

  function addInciso(node: LawNode): void {
    paragraphs.push(
      new Paragraph({
        alignment: AlignmentType.JUSTIFIED,
        spacing: bodySpacing,
        indent: { left: DOCX_INCISO_INDENT },
        children: [
          new TextRun({ text: `${node.label} - ` }),
          ...(node.text ? [new TextRun({ text: node.text })] : []),
        ],
      }),
    )
  }

  function addAlinea(node: LawNode): void {
    paragraphs.push(
      new Paragraph({
        alignment: AlignmentType.JUSTIFIED,
        spacing: bodySpacing,
        indent: { left: DOCX_ALINEA_INDENT },
        children: [
          new TextRun({ text: `${node.label} ` }),
          ...(node.text ? [new TextRun({ text: node.text })] : []),
        ],
      }),
    )
  }

  function renderNode(node: LawNode): void {
    if (
      node.kind === 'title' ||
      node.kind === 'chapter' ||
      node.kind === 'section' ||
      node.kind === 'subsection'
    ) {
      addHeading(node)
      node.children.forEach(renderNode)
      return
    }

    if (node.kind === 'article') {
      addArticle(node)
      node.children.forEach(renderNode)
      return
    }

    if (node.kind === 'paragraph') {
      addParagraphNode(node)
      node.children.forEach(renderNode)
      return
    }

    if (node.kind === 'inciso') {
      addInciso(node)
      node.children.forEach(renderNode)
      return
    }

    if (node.kind === 'alinea') {
      addAlinea(node)
      node.children.forEach(renderNode)
    }
  }

  parsed.root.forEach(renderNode)

  paragraphs.push(
    new Paragraph({
      alignment: AlignmentType.LEFT,
      spacing: { ...bodySpacing, before: 360, after: 120 },
      keepNext: true,
      children: [
        new TextRun({
          text: 'Citação direta longa (ABNT NBR 10520)',
          bold: true,
        }),
      ],
    }),
    new Paragraph({
      alignment: AlignmentType.JUSTIFIED,
      spacing: quoteSpacing,
      indent: { left: DOCX_QUOTE_INDENT },
      children: [new TextRun({ text: quote.text, size: DOCX_QUOTE_SIZE })],
    }),
    new Paragraph({
      alignment: AlignmentType.LEFT,
      spacing: { ...bodySpacing, before: 240 },
      children: [new TextRun({ text: quote.reference })],
    }),
  )

  return paragraphs
}

function addPdfRun(
  content: Content[],
  node: LawNode,
  labelBold: boolean,
  margin: [number, number, number, number],
): void {
  const label =
    node.kind === 'inciso'
      ? `${node.label} -`
      : node.kind === 'paragraph' && node.label === 'Parágrafo único'
        ? `${node.label}.`
        : node.label
  const runs: Array<{ text: string; bold?: boolean }> = [
    { text: label, bold: labelBold },
  ]

  if (node.text) {
    runs.push({ text: ` ${node.text}` })
  }

  content.push({
    text: runs,
    alignment: 'justify',
    margin,
  })
}

function buildPdfDefinition(
  parsed: ParsedLaw,
  quote: AbntQuote,
  title: string,
): TDocumentDefinitions {
  const content: Content[] = [
    {
      text: title,
      alignment: 'center',
      bold: true,
      margin: [0, 0, 0, 18],
    },
  ]

  function renderNode(node: LawNode): void {
    if (
      node.kind === 'title' ||
      node.kind === 'chapter' ||
      node.kind === 'section' ||
      node.kind === 'subsection'
    ) {
      content.push({
        text: structureHeading(node),
        bold: true,
        alignment: 'left',
        margin: [0, 14, 0, 6],
      })
      node.children.forEach(renderNode)
      return
    }

    if (node.kind === 'article') {
      addPdfRun(content, node, true, [0, 6, 0, 0])
      node.children.forEach(renderNode)
      return
    }

    if (node.kind === 'paragraph') {
      addPdfRun(content, node, true, [0, 6, 0, 0])
      node.children.forEach(renderNode)
      return
    }

    if (node.kind === 'inciso') {
      addPdfRun(content, node, false, [35.4, 2, 0, 0])
      node.children.forEach(renderNode)
      return
    }

    if (node.kind === 'alinea') {
      addPdfRun(content, node, false, [70.9, 0, 0, 0])
      node.children.forEach(renderNode)
    }
  }

  parsed.root.forEach(renderNode)

  content.push(
    {
      text: 'Citação direta longa (ABNT NBR 10520)',
      bold: true,
      alignment: 'left',
      margin: [0, 20, 0, 8],
    },
    {
      text: quote.text,
      alignment: 'justify',
      fontSize: 10,
      lineHeight: 1.2,
      margin: [PDF_QUOTE_INDENT, 0, 0, 12],
    },
    {
      text: quote.reference,
      alignment: 'left',
      margin: [0, 0, 0, 0],
    },
  )

  const defaultStyle: NonNullable<TDocumentDefinitions['defaultStyle']> &
    PdfLineHeightCssStyle = {
    font: PDF_FONT,
    fontSize: 12,
    lineHeight: 1.5,
    lineHeightMode: 'css',
    alignment: 'justify',
    color: '#000000',
  }

  return {
    pageSize: 'A4',
    pageMargins: [
      PDF_MARGIN_LEFT,
      PDF_MARGIN_TOP,
      PDF_MARGIN_RIGHT,
      PDF_MARGIN_BOTTOM,
    ],
    defaultStyle,
    info: {
      title,
      author: 'LexFlow',
      subject: 'Documento de teste — regras básicas da ABNT',
      creator: 'LexFlow',
    },
    header: (currentPage) => ({
      text: currentPage.toString(),
      alignment: 'right',
      font: PDF_FONT,
      fontSize: 9,
      margin: [0, 30, PDF_MARGIN_RIGHT, 0],
    }),
    content,
  }
}

let pdfMakeLoader: Promise<PdfMakeBrowser> | null = null

async function loadPdfMake(): Promise<PdfMakeBrowser> {
  if (!pdfMakeLoader) {
    pdfMakeLoader = (async () => {
      const [module, regular, bold, italic, boldItalic] = await Promise.all([
        import('pdfmake/build/pdfmake.min.js'),
        import('pdfkit/standard-fonts/TimesRoman'),
        import('pdfkit/standard-fonts/TimesBold'),
        import('pdfkit/standard-fonts/TimesItalic'),
        import('pdfkit/standard-fonts/TimesBoldItalic'),
      ])

      const candidates = module as unknown as {
        default?: PdfMakeBrowser
      } & Partial<PdfMakeBrowser>
      const pdfMake = candidates.default ?? (candidates as PdfMakeBrowser)

      pdfMake.addFontContainer({
        standardFonts: [
          regular.default,
          bold.default,
          italic.default,
          boldItalic.default,
        ],
        fonts: {
          [PDF_FONT]: {
            normal: 'Times-Roman',
            bold: 'Times-Bold',
            italics: 'Times-Italic',
            bolditalics: 'Times-BoldItalic',
          },
        },
      })

      return pdfMake
    })()
  }

  return pdfMakeLoader
}

export async function downloadAbntDocx(
  parsed: ParsedLaw,
  options: AbntExportOptions = {},
): Promise<string> {
  const docx = await import('docx')
  const { AlignmentType, Document, Header, LineRuleType, PageNumber, Packer, Paragraph, TextRun } =
    docx
  const title = resolveTitle(parsed, options)
  const quote = buildQuote(parsed, options)
  const fileName = `${resolveFileBase(parsed, options)}.docx`

  const header = new Header({
    children: [
      new Paragraph({
        alignment: AlignmentType.RIGHT,
        children: [
          new TextRun({
            children: [PageNumber.CURRENT],
            font: DOCX_FONT,
            size: 20,
          }),
        ],
      }),
    ],
  })

  const docxDocument = new Document({
    creator: 'LexFlow',
    title,
    description: 'Documento de teste com regras básicas da ABNT',
    styles: {
      default: {
        document: {
          run: {
            font: DOCX_FONT,
            size: DOCX_BODY_SIZE,
            color: '000000',
          },
          paragraph: {
            spacing: {
              line: DOCX_LINE_15,
              lineRule: LineRuleType.AUTO,
            },
          },
        },
      },
    },
    sections: [
      {
        properties: {
          page: {
            size: {
              width: DOCX_A4_WIDTH,
              height: DOCX_A4_HEIGHT,
            },
            margin: {
              top: DOCX_MARGIN_TOP,
              right: DOCX_MARGIN_RIGHT,
              bottom: DOCX_MARGIN_BOTTOM,
              left: DOCX_MARGIN_LEFT,
              header: 851,
              footer: 851,
              gutter: 0,
            },
          },
        },
        headers: {
          default: header,
        },
        children: buildDocxParagraphs(parsed, docx, quote, title),
      },
    ],
  })

  const blob = await Packer.toBlob(docxDocument)
  triggerBrowserDownload(blob, fileName)
  return fileName
}

export async function downloadAbntPdf(
  parsed: ParsedLaw,
  options: AbntExportOptions = {},
): Promise<string> {
  const pdfMake = await loadPdfMake()
  const title = resolveTitle(parsed, options)
  const quote = buildQuote(parsed, options)
  const fileName = `${resolveFileBase(parsed, options)}.pdf`

  await pdfMake.createPdf(buildPdfDefinition(parsed, quote, title)).download(fileName)
  return fileName
}
