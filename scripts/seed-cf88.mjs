#!/usr/bin/env node
/**
 * Baixa o texto compilado da CF/88 no Planalto, limpa redações revogadas,
 * aplica as regras de hierarquia da LC 95/1998 e grava no Supabase.
 *
 * Uso:
 *   node --env-file=.env.local scripts/seed-cf88.mjs
 *   node scripts/seed-cf88.mjs --dry-run
 */

import { createClient } from '@supabase/supabase-js'

const PLANALTO_URL =
  'https://www.planalto.gov.br/ccivil_03/constituicao/constituicaocompilado.htm'
const BROWSER_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36'
const LAW_ID = 'cf88'
const LAW_TITLE = 'Constituição da República Federativa do Brasil de 1988'
const BATCH_SIZE = 50
const LAST_PERMANENT_ARTICLE = 250
const DRY_RUN = process.argv.includes('--dry-run')

const STRUCTURE_PATTERN =
  /^(T[ÍI]TULO|CAP[ÍI]TULO|SE[CÇ][ÃA]O|SUBSE[CÇ][ÃA]O)\s+([IVXLCDM]+|\d+)\s*(?:[-–—:]\s*)?(.*)$/i
const ARTICLE_PATTERN =
  /^art(?:igo)?\.?\s*(\d+)\s*\.?\s*(?:[º°o])?\s*(?:-\s*([a-z]+))?\s*\.?\s*[-–—]?\s*(.*)$/i
const PARAGRAPH_PATTERN =
  /^(?:§\s*(\d+)\s*\.?\s*(?:[º°o])?\s*(?:-\s*([a-z]+))?|par[áa]grafo\s+[úu]nico)\s*[-–—.:]?\s*(.*)$/i
const INCISO_PATTERN = /^([IVXLCDM]{1,9})\s*[-–—.)]\s*(.*)$/
const ALINEA_PATTERN = /^([a-z])\s*[.)\-–—]\s*(.*)$/
const HEADING_MAX_LENGTH = 160
const INVISIBLE_PATTERN =
  /[\u00ad\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u206f\ufeff]/g
const ROMAN_VALUES = {
  I: 1,
  V: 5,
  X: 10,
  L: 50,
  C: 100,
  D: 500,
  M: 1000,
}

const HTML_ENTITIES = {
  nbsp: ' ',
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  sect: '§',
  ordm: 'º',
  ordf: 'ª',
  deg: '°',
  ndash: '–',
  mdash: '—',
  hellip: '…',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
  bull: '•',
  copy: '©',
  reg: '®',
  trade: '™',
  aacute: 'á',
  agrave: 'à',
  acirc: 'â',
  atilde: 'ã',
  auml: 'ä',
  eacute: 'é',
  egrave: 'è',
  ecirc: 'ê',
  iacute: 'í',
  iuml: 'ï',
  oacute: 'ó',
  ocirc: 'ô',
  otilde: 'õ',
  uacute: 'ú',
  uuml: 'ü',
  ccedil: 'ç',
  ntilde: 'ñ',
  Aacute: 'Á',
  Agrave: 'À',
  Acirc: 'Â',
  Atilde: 'Ã',
  Auml: 'Ä',
  Eacute: 'É',
  Egrave: 'È',
  Ecirc: 'Ê',
  Iacute: 'Í',
  Oacute: 'Ó',
  Ocirc: 'Ô',
  Otilde: 'Õ',
  Uacute: 'Ú',
  Ccedil: 'Ç',
}

function sanitizeLawText(raw) {
  return raw
    .replace(/\r\n?/g, '\n')
    .replace(INVISIBLE_PATTERN, '')
    .replace(/(\p{L})-\n[ \t]*(?=\p{L})/gu, '$1-')
}

function normalizeLine(value) {
  return value
    .replace(/\u00a0/g, ' ')
    .replace(/[\u200b-\u200d\ufeff]/g, '')
    .replace(/\*\*/g, '')
    .replace(/^_+|_+$/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

function decodeEntities(value) {
  return value
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) =>
      String.fromCodePoint(Number.parseInt(hex, 16)),
    )
    .replace(/&#(\d+);/g, (_, decimal) =>
      String.fromCodePoint(Number.parseInt(decimal, 10)),
    )
    .replace(/&([a-z][a-z0-9]+);/gi, (entity, name) => {
      const decoded = HTML_ENTITIES[name] ?? HTML_ENTITIES[name.toLowerCase()]
      return decoded ?? entity
    })
}

function structureKind(word) {
  const normalized = word
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()

  switch (normalized) {
    case 'TITULO':
      return 'title'
    case 'CAPITULO':
      return 'chapter'
    case 'SECAO':
      return 'section'
    case 'SUBSECAO':
      return 'subsection'
    default:
      return null
  }
}

function numberToRoman(value) {
  const table = [
    [1000, 'M'],
    [900, 'CM'],
    [500, 'D'],
    [400, 'CD'],
    [100, 'C'],
    [90, 'XC'],
    [50, 'L'],
    [40, 'XL'],
    [10, 'X'],
    [9, 'IX'],
    [5, 'V'],
    [4, 'IV'],
    [1, 'I'],
  ]

  let remaining = value
  let output = ''

  for (const [amount, symbol] of table) {
    while (remaining >= amount) {
      output += symbol
      remaining -= amount
    }
  }

  return output
}

function romanToNumber(value) {
  let total = 0
  let previous = 0

  for (let index = value.length - 1; index >= 0; index -= 1) {
    const current = ROMAN_VALUES[value[index]]
    if (current === undefined) return null
    if (current < previous) {
      total -= current
    } else {
      total += current
      previous = current
    }
  }

  if (total <= 0 || numberToRoman(total) !== value) return null
  return total
}

function matchInciso(line) {
  const match = INCISO_PATTERN.exec(line)
  if (!match || romanToNumber(match[1]) === null) return null
  return match
}

function looksLikeHeading(line) {
  if (line.length > HEADING_MAX_LENGTH) return false
  const letters = line
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Za-z]/g, '')

  return letters.length > 0 && letters === letters.toUpperCase()
}

function formatOrdinalIndicator(number) {
  return /^[1-9]$/.test(number) ? `${number}º` : number
}

function formatArticleLabel(number) {
  return `Art. ${formatOrdinalIndicator(number)}`
}

function formatParagraphLabel(number, suffix) {
  const base = `§ ${formatOrdinalIndicator(number)}`
  return suffix ? `${base}-${suffix.toUpperCase()}` : base
}

function appendText(node, value) {
  if (!value) return
  node.text = node.text ? `${node.text} ${value}` : value
}

function describeStructure(node) {
  return node.heading ? `${node.label} — ${node.heading}` : node.label
}

function buildPath(state) {
  return [state.title, state.chapter, state.section, state.subsection]
    .filter((node) => node !== null)
    .map(describeStructure)
}

function countDescendantKind(node, kind) {
  let total = 0

  for (const child of node.children) {
    if (child.kind === kind) total += 1
    total += countDescendantKind(child, kind)
  }

  return total
}

function parseLaw(raw) {
  const lines = sanitizeLawText(raw).split('\n')
  const root = []
  const preamble = []
  const articleRecords = []
  const warningSet = new Set()
  const usedIds = new Set()

  const state = {
    title: null,
    chapter: null,
    section: null,
    subsection: null,
  }

  let currentArticle = null
  let currentParagraph = null
  let currentInciso = null
  let currentAlinea = null
  let pendingHeading = null

  function uniqueId(base) {
    let candidate = base
    let suffix = 2

    while (usedIds.has(candidate)) {
      candidate = `${base}-${suffix}`
      suffix += 1
    }

    usedIds.add(candidate)
    return candidate
  }

  function addWarning(message) {
    warningSet.add(message)
  }

  function deepestStructure() {
    return state.subsection ?? state.section ?? state.chapter ?? state.title ?? null
  }

  function resetArticleScope() {
    currentArticle = null
    currentParagraph = null
    currentInciso = null
    currentAlinea = null
  }

  function resetBelowArticle() {
    currentParagraph = null
    currentInciso = null
    currentAlinea = null
  }

  function resetBelowParagraph() {
    currentInciso = null
    currentAlinea = null
  }

  for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
    const line = normalizeLine(lines[lineIndex])
    if (!line) continue

    const lineNumber = lineIndex + 1
    const structureMatch = STRUCTURE_PATTERN.exec(line)
    const articleMatch = structureMatch ? null : ARTICLE_PATTERN.exec(line)
    const paragraphMatch =
      structureMatch || articleMatch ? null : PARAGRAPH_PATTERN.exec(line)
    const incisoMatch =
      structureMatch || articleMatch || paragraphMatch
        ? null
        : matchInciso(line)
    const alineaMatch =
      structureMatch || articleMatch || paragraphMatch || incisoMatch
        ? null
        : ALINEA_PATTERN.exec(line)

    const isMarker = Boolean(
      structureMatch || articleMatch || paragraphMatch || incisoMatch || alineaMatch,
    )

    if (!isMarker && pendingHeading) {
      if (looksLikeHeading(line)) {
        pendingHeading.heading = line
        pendingHeading = null
        continue
      }
      pendingHeading = null
    }

    if (structureMatch) {
      const kind = structureKind(structureMatch[1])
      if (!kind) continue

      const number = structureMatch[2].toUpperCase()
      const inlineHeading = structureMatch[3].trim()
      const parentId = deepestStructure()?.id ?? 'root'
      let id
      let parent

      if (kind === 'title') {
        id = uniqueId(`titulo-${number.toLowerCase()}`)
        parent = null
        state.title = null
        state.chapter = null
        state.section = null
        state.subsection = null
      } else if (kind === 'chapter') {
        id = uniqueId(`${parentId}-capitulo-${number.toLowerCase()}`)
        parent = state.title
        state.chapter = null
        state.section = null
        state.subsection = null
      } else if (kind === 'section') {
        id = uniqueId(`${parentId}-secao-${number.toLowerCase()}`)
        parent = state.chapter ?? state.title
        state.section = null
        state.subsection = null
      } else {
        id = uniqueId(`${parentId}-subsecao-${number.toLowerCase()}`)
        parent = state.section ?? state.chapter ?? state.title
        state.subsection = null
      }

      const node = {
        id,
        kind,
        label: `${structureMatch[1].toUpperCase()} ${number}`,
        number,
        heading: inlineHeading || null,
        text: '',
        line: lineNumber,
        children: [],
      }

      if (parent) parent.children.push(node)
      else root.push(node)

      if (kind === 'title') state.title = node
      else if (kind === 'chapter') state.chapter = node
      else if (kind === 'section') state.section = node
      else state.subsection = node

      resetArticleScope()
      pendingHeading = inlineHeading ? null : node
      continue
    }

    if (articleMatch) {
      const digits = articleMatch[1]
      const suffix = articleMatch[2]
      const articleNumber = suffix
        ? `${digits}-${suffix.toUpperCase()}`
        : digits
      const parent = deepestStructure()
      const id = uniqueId(
        `${parent?.id ?? 'root'}-art-${articleNumber.toLowerCase()}`,
      )
      const node = {
        id,
        kind: 'article',
        label: formatArticleLabel(articleNumber),
        number: articleNumber,
        heading: null,
        text: articleMatch[3].trim(),
        line: lineNumber,
        children: [],
      }

      if (parent) parent.children.push(node)
      else root.push(node)

      currentArticle = node
      resetBelowArticle()
      pendingHeading = null
      articleRecords.push({
        entry: {
          id,
          label: node.label,
          number: articleNumber,
          line: lineNumber,
          path: buildPath(state),
          paragraphCount: 0,
          incisoCount: 0,
          alineaCount: 0,
        },
        node,
      })
      continue
    }

    if (paragraphMatch) {
      const parent = currentArticle ?? deepestStructure()
      const paragraphNumber = paragraphMatch[1]
      const paragraphSuffix = paragraphMatch[2]
      const isUnico = paragraphNumber === undefined
      const paragraphKey =
        isUnico || !paragraphSuffix
          ? paragraphNumber
          : `${paragraphNumber}-${paragraphSuffix.toUpperCase()}`
      const label = isUnico
        ? 'Parágrafo único'
        : formatParagraphLabel(paragraphNumber, paragraphSuffix)
      const id = uniqueId(
        `${parent?.id ?? 'root'}-${
          isUnico ? 'par-unico' : `par-${paragraphKey?.toLowerCase()}`
        }`,
      )
      const node = {
        id,
        kind: 'paragraph',
        label,
        number: isUnico ? 'unico' : (paragraphKey ?? paragraphNumber),
        heading: null,
        text: paragraphMatch[3].trim(),
        line: lineNumber,
        children: [],
      }

      if (!currentArticle) {
        addWarning(
          `Parágrafo encontrado sem artigo delimitado na linha ${lineNumber}.`,
        )
      }

      if (parent) parent.children.push(node)
      else root.push(node)

      currentParagraph = node
      resetBelowParagraph()
      pendingHeading = null
      continue
    }

    if (incisoMatch) {
      const parent = currentParagraph ?? currentArticle ?? deepestStructure()
      const roman = incisoMatch[1]
      const id = uniqueId(`${parent?.id ?? 'root'}-inc-${roman.toLowerCase()}`)
      const node = {
        id,
        kind: 'inciso',
        label: roman,
        number: roman,
        heading: null,
        text: incisoMatch[2].trim(),
        line: lineNumber,
        children: [],
      }

      if (!currentArticle && !currentParagraph) {
        addWarning(`Inciso encontrado sem artigo delimitado na linha ${lineNumber}.`)
      }

      if (parent) parent.children.push(node)
      else root.push(node)

      currentInciso = node
      currentAlinea = null
      pendingHeading = null
      continue
    }

    if (alineaMatch) {
      const parent = currentInciso ?? currentParagraph ?? currentArticle
      const letter = alineaMatch[1]
      const id = uniqueId(`${parent?.id ?? 'root'}-ali-${letter}`)
      const node = {
        id,
        kind: 'alinea',
        label: `${letter})`,
        number: letter,
        heading: null,
        text: alineaMatch[2].trim(),
        line: lineNumber,
        children: [],
      }

      if (!parent) {
        addWarning(`Alínea encontrada sem inciso delimitado na linha ${lineNumber}.`)
      }

      if (parent) parent.children.push(node)
      else root.push(node)

      currentAlinea = node
      pendingHeading = null
      continue
    }

    const target =
      currentAlinea ?? currentInciso ?? currentParagraph ?? currentArticle
    if (target) {
      appendText(target, line)
    } else if (pendingHeading) {
      pendingHeading.heading = line
      pendingHeading = null
    } else {
      preamble.push(line)
    }
  }

  const articles = articleRecords.map(({ entry, node }) => ({
    ...entry,
    paragraphCount: countDescendantKind(node, 'paragraph'),
    incisoCount: countDescendantKind(node, 'inciso'),
    alineaCount: countDescendantKind(node, 'alinea'),
  }))

  const stats = {
    titles: 0,
    chapters: 0,
    sections: 0,
    subsections: 0,
    articles: articles.length,
    paragraphs: 0,
    incisos: 0,
    alineas: 0,
    totalNodes: 0,
  }

  function countNodes(nodes) {
    for (const node of nodes) {
      stats.totalNodes += 1
      if (node.kind === 'title') stats.titles += 1
      else if (node.kind === 'chapter') stats.chapters += 1
      else if (node.kind === 'section') stats.sections += 1
      else if (node.kind === 'subsection') stats.subsections += 1
      else if (node.kind === 'paragraph') stats.paragraphs += 1
      else if (node.kind === 'inciso') stats.incisos += 1
      else if (node.kind === 'alinea') stats.alineas += 1
      countNodes(node.children)
    }
  }

  countNodes(root)

  return {
    root,
    preamble,
    articles,
    stats,
    warnings: [...warningSet],
  }
}

function removeRevokedMarkup(html) {
  return html
    .replace(/<head\b[^>]*>[\s\S]*?<\/head\s*>/gi, '')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, '')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style\s*>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(strike|s|del)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '')
}

function stripEditorialNotes(line) {
  return line
    .replace(/\(\s*Vigência[^)]*\)?/gi, '')
    .replace(
      /\((?:Incluído|Incluída|Incluídos|Incluídas|Redação dada|Vide|Revogado|Revogada|Vetado|Vetada|Alterado|Alterada|Acrescido|Acrescida|Renumerado|Renumerada|Suprimido|Suprimida|Produção de efeitos)[^)]*\)/gi,
      '',
    )
    .replace(/\s+/g, ' ')
    .trim()
}

function htmlToLines(html) {
  const withoutRevoked = removeRevokedMarkup(html).replace(/[\r\n\t]+/g, ' ')
  const withBreaks = withoutRevoked
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(
      /<\/?(?:p|div|tr|li|h[1-6]|table|tbody|thead|tfoot|section|article|header|footer)\b[^>]*>/gi,
      '\n',
    )
    .replace(/<[^>]+>/g, ' ')

  return decodeEntities(withBreaks)
    .replace(/\u00a0/g, ' ')
    .split('\n')
    .map(normalizeLine)
    .filter(Boolean)
}

function cleanDeviceLines(lines) {
  const cleaned = []
  const warnings = []
  let skippedRevoked = 0

  for (const line of lines) {
    if (/\((?:Revogado|Revogada|Vetado|Vetada)\b/i.test(line)) {
      skippedRevoked += 1
      continue
    }

    const withoutNotes = stripEditorialNotes(line)
    if (!withoutNotes) continue
    cleaned.push(withoutNotes)
  }

  if (skippedRevoked > 0) {
    warnings.push(
      `${skippedRevoked} dispositivo(s) marcado(s) como (Revogado)/(Vetado) foram ignorados.`,
    )
  }

  return { lines: cleaned, warnings }
}

function extractPermanentPart(lines, warnings) {
  const start = lines.findIndex((line) => /^T[ÍI]TULO\s+I(?:\s|$)/i.test(line))

  if (start < 0) {
    warnings.push(
      'Não foi localizado o início "TÍTULO I"; a extração usará o texto integral.',
    )
    return lines
  }

  const adctIndex = lines.findIndex(
    (line, index) =>
      index > start &&
      /^ATO\s+DAS\s+DISPOSI[CÇ][ÕO]ES\s+CONSTITUCIONAIS\s+TRANSIT[ÓO]RIAS/i.test(
        line,
      ),
  )

  if (adctIndex < 0) {
    warnings.push(
      'Não foi localizado o início do ADCT; a extração seguirá até o fim do documento.',
    )
    return lines.slice(start)
  }

  warnings.push(
    'ADCT identificado e excluído: a carga cobre somente a parte permanente (Art. 1º a Art. 250).',
  )
  return lines.slice(start, adctIndex)
}

function collectArticles(nodes, output = []) {
  for (const node of nodes) {
    if (node.kind === 'article') output.push(node)
    collectArticles(node.children, output)
  }
  return output
}

function articleId(number) {
  return `${LAW_ID}-art-${number.trim().toLowerCase()}`
}

function formatNodeLine(node) {
  if (node.kind === 'article') {
    const separator = /^[1-9]$/.test(node.number) ? ' ' : '. '
    return `${node.label}${node.text ? `${separator}${node.text}` : ''}`
  }

  if (node.kind === 'paragraph') {
    const needsPeriod =
      node.label === 'Parágrafo único' ||
      node.label.includes('-') ||
      !/^§ [1-9]º$/.test(node.label)
    return `${node.label}${needsPeriod ? '.' : ''}${
      node.text ? ` ${node.text}` : ''
    }`
  }

  if (node.kind === 'inciso') {
    return `${node.label}${node.text ? ` - ${node.text}` : ''}`
  }

  if (node.kind === 'alinea') {
    return `${node.label}${node.text ? ` ${node.text}` : ''}`
  }

  return describeStructure(node)
}

function buildFullText(article) {
  const lines = []

  function walk(node) {
    if (node.kind !== 'article') lines.push(formatNodeLine(node))
    node.children.forEach(walk)
  }

  lines.push(formatNodeLine(article))
  article.children.forEach(walk)
  return lines.join('\n')
}

function serializeNode(node) {
  return {
    id: node.id,
    kind: node.kind,
    label: node.label,
    number: node.number,
    heading: node.heading,
    text: node.text,
    children: node.children.map(serializeNode),
  }
}

function buildStructuredJson(article, path) {
  const id = articleId(article.number)
  return {
    id,
    kind: 'article',
    label: article.label,
    number: article.number,
    hierarchy_path: path,
    caput: article.text,
    children: article.children.map(serializeNode),
  }
}

async function fetchOfficialText() {
  const response = await fetch(PLANALTO_URL, {
    headers: {
      'User-Agent': BROWSER_USER_AGENT,
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Language': 'pt-BR,pt;q=0.9,en;q=0.8',
      Referer: 'https://www.planalto.gov.br/',
    },
    redirect: 'follow',
  })

  if (!response.ok) {
    throw new Error(
      `Falha ao baixar o Planalto: HTTP ${response.status} ${response.statusText}`,
    )
  }

  const buffer = await response.arrayBuffer()
  const contentType = response.headers.get('content-type') ?? ''
  const declaredCharset = /charset=([^;]+)/i.exec(contentType)?.[1]
    ?.trim()
    .toLowerCase()
  const decoder = new TextDecoder(
    declaredCharset === 'utf-8' ? 'utf-8' : 'windows-1252',
  )

  return decoder.decode(buffer)
}

async function fetchTableColumns(url, serviceRoleKey, table) {
  const baseUrl = url.replace(/\/+$/, '')

  try {
    const response = await fetch(`${baseUrl}/rest/v1/`, {
      headers: {
        apikey: serviceRoleKey,
        Authorization: `Bearer ${serviceRoleKey}`,
      },
    })

    if (!response.ok) return null

    const spec = await response.json()
    const properties = spec?.definitions?.[table]?.properties
    return properties ? new Set(Object.keys(properties)) : null
  } catch {
    return null
  }
}

function filterPayload(payload, allowedColumns) {
  if (!allowedColumns) return payload

  return Object.fromEntries(
    Object.entries(payload).filter(([key]) => allowedColumns.has(key)),
  )
}

async function upsertLaw(supabase, allowedColumns) {
  const payload = filterPayload(
    {
      id: LAW_ID,
      title: LAW_TITLE,
      name: LAW_TITLE,
      short_name: 'CF/88',
      abbreviation: 'CF/88',
      description:
        'Constituição da República Federativa do Brasil de 1988 — texto compilado do Planalto.',
      source_url: PLANALTO_URL,
      jurisdiction: 'federal',
      updated_at: new Date().toISOString(),
    },
    allowedColumns,
  )

  const { error } = await supabase
    .from('laws')
    .upsert(payload, { onConflict: 'id' })

  if (!error) return

  // Alguns esquemas mínimos têm apenas id/título; tenta o payload reduzido.
  if (allowedColumns === null) {
    const fallback = { id: LAW_ID, title: LAW_TITLE }
    const retry = await supabase
      .from('laws')
      .upsert(fallback, { onConflict: 'id' })

    if (!retry.error) return
    throw new Error(
      `Falha ao gravar em public.laws: ${retry.error.message || retry.error}`,
    )
  }

  throw new Error(`Falha ao gravar em public.laws: ${error.message || error}`)
}

async function upsertArticles(supabase, rows) {
  for (let offset = 0; offset < rows.length; offset += BATCH_SIZE) {
    const batch = rows.slice(offset, offset + BATCH_SIZE)
    const { error } = await supabase
      .from('law_articles')
      .upsert(batch, { onConflict: 'id' })

    if (error) {
      const first = offset + 1
      const last = offset + batch.length
      throw new Error(
        `Falha ao gravar o lote ${first}-${last} em public.law_articles: ${
          error.message || error
        }`,
      )
    }

    console.log(
      `  Lote ${offset / BATCH_SIZE + 1}: ${batch.length} artigo(s) gravado(s).`,
    )
  }
}

function printWarnings(warnings) {
  if (warnings.length === 0) {
    console.log('Avisos: nenhum.')
    return
  }

  console.log(`Avisos (${warnings.length}):`)
  const visible = warnings.slice(0, 30)
  for (const warning of visible) console.log(`  - ${warning}`)
  if (warnings.length > visible.length) {
    console.log(`  ... e mais ${warnings.length - visible.length} aviso(s).`)
  }
}

async function main() {
  console.log('LexFlow — seed da Constituição Federal de 1988')
  console.log(`Fonte: ${PLANALTO_URL}`)
  console.log(`Modo: ${DRY_RUN ? 'dry-run (sem gravação)' : 'gravação no Supabase'}`)

  const html = await fetchOfficialText()
  console.log(`HTML recebido: ${html.length.toLocaleString('pt-BR')} caracteres.`)

  const rawLines = htmlToLines(html)
  const cleaned = cleanDeviceLines(rawLines)
  const warnings = [...cleaned.warnings]
  const deviceLines = extractPermanentPart(cleaned.lines, warnings)
  const raw = deviceLines.join('\n')
  const parsed = parseLaw(raw)

  warnings.push(...parsed.warnings)

  const articles = collectArticles(parsed.root)
  const legacy = parsed.articles

  if (articles.length !== legacy.length) {
    warnings.push(
      `Divergência entre artigos na árvore (${articles.length}) e no índice (${legacy.length}).`,
    )
  }

  const missingNumbers = []
  const presentBases = new Set(
    articles.map((article) => Number.parseInt(article.number, 10)),
  )
  for (let number = 1; number <= LAST_PERMANENT_ARTICLE; number += 1) {
    if (!presentBases.has(number)) missingNumbers.push(number)
  }

  if (missingNumbers.length > 0) {
    warnings.push(
      `Numeração ausente entre 1 e ${LAST_PERMANENT_ARTICLE}: ${missingNumbers.join(', ')}.`,
    )
  }

  const suffixArticles = articles.filter((article) => article.number.includes('-'))
  const pathByNumber = new Map(
    legacy.map((entry) => [entry.number, entry.path]),
  )
  const records = new Map()

  for (const article of articles) {
    const id = articleId(article.number)
    if (records.has(id)) {
      throw new Error(
        `Artigo duplicado no texto oficial: ${article.label} (${article.number}).`,
      )
    }

    const path = pathByNumber.get(article.number) ?? []
    records.set(id, {
      id,
      law_id: LAW_ID,
      article_number: article.number,
      label: article.label,
      hierarchy_path: path,
      full_text: buildFullText(article),
      structured_json: buildStructuredJson(article, path),
    })
  }

  const rows = [...records.values()]

  console.log('')
  console.log('Resumo da extração')
  console.log(`  Artigos extraídos: ${rows.length}`)
  console.log(
    `  Com sufixo alfanumérico: ${suffixArticles.length}` +
      (suffixArticles.length
        ? ` (${suffixArticles.map((article) => article.number).join(', ')})`
        : ''),
  )
  console.log(
    `  Estruturas: ${parsed.stats.titles} título(s), ${parsed.stats.chapters} capítulo(s), ` +
      `${parsed.stats.sections} seção(ões), ${parsed.stats.subsections} subseção(ões).`,
  )
  console.log(
    `  Dispositivos: ${parsed.stats.paragraphs} parágrafo(s), ` +
      `${parsed.stats.incisos} inciso(s), ${parsed.stats.alineas} alínea(s).`,
  )
  console.log(
    `  Faixa: ${articles[0]?.label ?? '—'} até ${articles.at(-1)?.label ?? '—'}.`,
  )
  printWarnings(warnings)

  if (DRY_RUN) {
    console.log('')
    console.log('Dry-run concluído. Nada foi gravado no Supabase.')
    return
  }

  const supabaseUrl = process.env.VITE_SUPABASE_URL
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY

  if (!supabaseUrl || !serviceRoleKey) {
    throw new Error(
      'Variáveis ausentes. Defina VITE_SUPABASE_URL e SUPABASE_SERVICE_ROLE_KEY ' +
        '(por exemplo, em .env.local) antes de executar o seed.',
    )
  }

  const supabase = createClient(supabaseUrl, serviceRoleKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
  })

  const allowedColumns = await fetchTableColumns(
    supabaseUrl,
    serviceRoleKey,
    'laws',
  )

  console.log('')
  console.log('Gravando no Supabase...')
  await upsertLaw(supabase, allowedColumns)
  console.log(`  Lei '${LAW_ID}' gravada em public.laws.`)

  await upsertArticles(supabase, rows)

  console.log('')
  console.log(
    `Concluído: lei '${LAW_ID}' e ${rows.length} artigo(s) gravados em public.law_articles.`,
  )
}

main().catch((error) => {
  console.error('')
  console.error('ERRO:', error instanceof Error ? error.message : error)
  process.exitCode = 1
})
