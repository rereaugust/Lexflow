export type LawNodeKind =
  | 'title'
  | 'chapter'
  | 'section'
  | 'subsection'
  | 'article'
  | 'paragraph'
  | 'inciso'
  | 'alinea'
  | 'text'

export interface LawNode {
  id: string
  kind: LawNodeKind
  label: string
  number: string | null
  heading: string | null
  text: string
  line: number
  children: LawNode[]
}

export interface ArticleIndexEntry {
  id: string
  label: string
  number: string
  line: number
  path: string[]
  paragraphCount: number
  incisoCount: number
  alineaCount: number
}

export interface LawStats {
  titles: number
  chapters: number
  sections: number
  subsections: number
  articles: number
  paragraphs: number
  incisos: number
  alineas: number
  totalNodes: number
}

export interface ParsedLaw {
  title: string | null
  preamble: string[]
  lineCount: number
  root: LawNode[]
  articles: ArticleIndexEntry[]
  stats: LawStats
  warnings: string[]
}

export interface ParseLawOptions {
  title?: string | null
}

interface StructureState {
  title: LawNode | null
  chapter: LawNode | null
  section: LawNode | null
  subsection: LawNode | null
}

interface ArticleRecord {
  entry: ArticleIndexEntry
  node: LawNode
}

const ROMAN_VALUES: Record<string, number> = {
  I: 1,
  V: 5,
  X: 10,
  L: 50,
  C: 100,
  D: 500,
  M: 1000,
}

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

export function sanitizeLawText(raw: string): string {
  return raw
    .replace(/\r\n?/g, '\n')
    .replace(INVISIBLE_PATTERN, '')
    .replace(/(\p{L})-\n[ \t]*(?=\p{L})/gu, '$1-')
}

function formatOrdinalIndicator(number: string): string {
  return /^[1-9]$/.test(number) ? `${number}º` : number
}

function formatArticleLabel(number: string): string {
  return `Art. ${formatOrdinalIndicator(number)}`
}

function formatParagraphLabel(number: string, suffix?: string): string {
  const base = `§ ${formatOrdinalIndicator(number)}`
  return suffix ? `${base}-${suffix.toUpperCase()}` : base
}

function normalizeLine(value: string): string {
  return value
    .replace(/\u00a0/g, ' ')
    .replace(/[\u200b-\u200d\ufeff]/g, '')
    .replace(/\*\*/g, '')
    .replace(/^_+|_+$/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

function numberToRoman(value: number): string {
  const table: Array<[number, string]> = [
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

function romanToNumber(value: string): number | null {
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

function matchInciso(line: string): RegExpExecArray | null {
  const match = INCISO_PATTERN.exec(line)
  if (!match || romanToNumber(match[1]) === null) return null
  return match
}

function structureKind(word: string): LawNodeKind | null {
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

function looksLikeHeading(line: string): boolean {
  if (line.length > HEADING_MAX_LENGTH) return false
  const letters = line
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Za-z]/g, '')

  return letters.length > 0 && letters === letters.toUpperCase()
}

function appendText(node: LawNode, value: string): void {
  if (!value) return
  node.text = node.text ? `${node.text} ${value}` : value
}

function countDescendantKind(node: LawNode, kind: LawNodeKind): number {
  let total = 0

  for (const child of node.children) {
    if (child.kind === kind) total += 1
    total += countDescendantKind(child, kind)
  }

  return total
}

function describeStructure(node: LawNode): string {
  return node.heading ? `${node.label} — ${node.heading}` : node.label
}

function buildPath(state: StructureState): string[] {
  return [state.title, state.chapter, state.section, state.subsection]
    .filter((node): node is LawNode => node !== null)
    .map(describeStructure)
}

export function parseLaw(
  raw: string,
  options: ParseLawOptions = {},
): ParsedLaw {
  const lines = sanitizeLawText(raw).split('\n')
  const root: LawNode[] = []
  const preamble: string[] = []
  const articleRecords: ArticleRecord[] = []
  const warningSet = new Set<string>()
  const usedIds = new Set<string>()

  const state: StructureState = {
    title: null,
    chapter: null,
    section: null,
    subsection: null,
  }

  let currentArticle: LawNode | null = null
  let currentParagraph: LawNode | null = null
  let currentInciso: LawNode | null = null
  let currentAlinea: LawNode | null = null
  let pendingHeading: LawNode | null = null

  function uniqueId(base: string): string {
    let candidate = base
    let suffix = 2

    while (usedIds.has(candidate)) {
      candidate = `${base}-${suffix}`
      suffix += 1
    }

    usedIds.add(candidate)
    return candidate
  }

  function addWarning(message: string): void {
    warningSet.add(message)
  }

  function deepestStructure(): LawNode | null {
    return (
      state.subsection ?? state.section ?? state.chapter ?? state.title ?? null
    )
  }

  function resetArticleScope(): void {
    currentArticle = null
    currentParagraph = null
    currentInciso = null
    currentAlinea = null
  }

  function resetBelowArticle(): void {
    currentParagraph = null
    currentInciso = null
    currentAlinea = null
  }

  function resetBelowParagraph(): void {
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
      let id: string
      let parent: LawNode | null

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

      const node: LawNode = {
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
      const node: LawNode = {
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
      const node: LawNode = {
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
      const node: LawNode = {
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
      const node: LawNode = {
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

  const articles: ArticleIndexEntry[] = articleRecords.map(({ entry, node }) => ({
    ...entry,
    paragraphCount: countDescendantKind(node, 'paragraph'),
    incisoCount: countDescendantKind(node, 'inciso'),
    alineaCount: countDescendantKind(node, 'alinea'),
  }))

  const stats: LawStats = {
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

  function collectStats(nodes: LawNode[]): void {
    for (const node of nodes) {
      stats.totalNodes += 1
      if (node.kind === 'title') stats.titles += 1
      else if (node.kind === 'chapter') stats.chapters += 1
      else if (node.kind === 'section') stats.sections += 1
      else if (node.kind === 'subsection') stats.subsections += 1
      else if (node.kind === 'paragraph') stats.paragraphs += 1
      else if (node.kind === 'inciso') stats.incisos += 1
      else if (node.kind === 'alinea') stats.alineas += 1
      collectStats(node.children)
    }
  }

  collectStats(root)

  if (articles.length === 0) {
    addWarning('Nenhum artigo foi identificado no texto informado.')
  } else if (stats.titles + stats.chapters + stats.sections === 0) {
    addWarning('Nenhum título, capítulo ou seção foi identificado.')
  }

  return {
    title: options.title ?? preamble[0] ?? null,
    preamble,
    lineCount: lines.length,
    root,
    articles,
    stats,
    warnings: [...warningSet],
  }
}

export function findNodeById(parsed: ParsedLaw, id: string): LawNode | null {
  function search(nodes: LawNode[]): LawNode | null {
    for (const node of nodes) {
      if (node.id === id) return node
      const found = search(node.children)
      if (found) return found
    }
    return null
  }

  return search(parsed.root)
}

export function findArticleByNumber(
  parsed: ParsedLaw,
  number: string,
): ArticleIndexEntry | null {
  return parsed.articles.find((article) => article.number === number) ?? null
}

export const CF88_SAMPLE = `Constituição da República Federativa do Brasil

TÍTULO I
DOS PRINCÍPIOS FUNDAMENTAIS

Art. 1º A República Federativa do Brasil, formada pela união indissolúvel dos Estados e Municípios e do Distrito Federal, constitui-se em Estado democrático de direito e tem como fundamentos:
I - a soberania;
II - a cidadania;
III - a dignidade da pessoa humana;
IV - os valores sociais do trabalho e da livre iniciativa;
V - o pluralismo político.

Parágrafo único. Todo o poder emana do povo, que o exerce por meio de representantes eleitos ou diretamente, nos termos desta Constituição.

Art. 2º São Poderes da União, independentes e harmônicos entre si, o Legislativo, o Executivo e o Judiciário.

Art. 3º Constituem objetivos fundamentais da República Federativa do Brasil:
I - construir uma sociedade livre, justa e solidária;
II - garantir o desenvolvimento nacional;
III - erradicar a pobreza e a marginalização e reduzir as desigualdades sociais e regionais;
IV - promover o bem de todos, sem preconceitos de origem, raça, sexo, cor, idade e quaisquer outras formas de discriminação.

Art. 4º A República Federativa do Brasil rege-se nas suas relações internacionais pelos seguintes princípios:
I - independência nacional;
II - prevalência dos direitos humanos;
III - autodeterminação dos povos;
IV - não-intervenção;
V - igualdade entre os Estados;
VI - defesa da paz;
VII - solução pacífica dos conflitos;
VIII - repúdio ao terrorismo e ao racismo;
IX - cooperação entre os povos para o progresso da humanidade;
X - concessão de asilo político.

Parágrafo único. A República Federativa do Brasil buscará a integração econômica, política, social e cultural dos povos da América Latina, visando à formação de uma comunidade latino-americana de nações.

TÍTULO II
DOS DIREITOS E GARANTIAS FUNDAMENTAIS

CAPÍTULO I
DOS DIREITOS E DEVERES INDIVIDUAIS E COLETIVOS

Art. 5º Todos são iguais perante a lei, sem distinção de qualquer natureza, garantindo-se aos brasileiros e aos estrangeiros residentes no País a inviolabilidade do direito à vida, à liberdade, à igualdade, à segurança e à propriedade, nos termos seguintes:
I - homens e mulheres são iguais em direitos e obrigações, nos termos desta Constituição;
II - ninguém será obrigado a fazer ou deixar de fazer alguma coisa senão em virtude de lei;
III - ninguém será submetido a tortura nem a tratamento desumano ou degradante;
IV - é livre a manifestação do pensamento, sendo vedado o anonimato;
V - é assegurado o direito de resposta, proporcional ao agravo, além da indenização por dano material, moral ou à imagem;
VI - é inviolável a liberdade de consciência e de crença, sendo assegurado o livre exercício dos cultos religiosos e garantida, na forma da lei, a proteção aos locais de culto e a suas liturgias;
VII - é assegurada, nos termos da lei, a prestação de assistência religiosa nas entidades civis e militares de internação coletiva;
VIII - ninguém será privado de direitos por motivo de crença religiosa ou de convicção filosófica ou política, salvo se as invocar para eximir-se de obrigação legal a todos imposta e recusar-se a cumprir prestação alternativa, fixada em lei;
IX - é livre a expressão da atividade intelectual, artística, científica e de comunicação, independentemente de censura ou licença;
X - são invioláveis a intimidade, a vida privada, a honra e a imagem das pessoas, assegurado o direito a indenização pelo dano material ou moral decorrente de sua violação;
XI - a casa é asilo inviolável do indivíduo, ninguém nela podendo penetrar sem consentimento do morador, salvo em caso de flagrante delito ou desastre, ou para prestar socorro, ou, durante o dia, por determinação judicial;
XII - é inviolável o sigilo da correspondência e das comunicações telegráficas, de dados e das comunicações telefônicas, salvo, no último caso, por ordem judicial, nas hipóteses e na forma que a lei estabelecer para fins de investigação criminal ou instrução processual penal;
XIII - é livre o exercício de qualquer trabalho, ofício ou profissão, atendidas as qualificações profissionais que a lei estabelecer;
XIV - é assegurado a todos o acesso à informação e resguardado o sigilo da fonte, quando necessário ao exercício profissional;
XV - é livre a locomoção no território nacional em tempo de paz, podendo qualquer pessoa, nos termos da lei, nele entrar, permanecer ou dele sair com seus bens;
XVI - todos podem reunir-se pacificamente, sem armas, em locais abertos ao público, independentemente de autorização, desde que não frustrem outra reunião anteriormente convocada para o mesmo local, sendo apenas exigido prévio aviso à autoridade competente;
XVII - é plena a liberdade de associação para fins lícitos, vedada a de caráter paramilitar;
XVIII - a criação de associações e, na forma da lei, a de cooperativas independem de autorização, sendo vedada a interferência estatal em seu funcionamento;
XIX - as associações só poderão ser compulsoriamente dissolvidas ou ter suas atividades suspensas por decisão judicial, exigindo-se, no primeiro caso, o trânsito em julgado;
XX - ninguém poderá ser compelido a associar-se ou a permanecer associado;
XXI - as entidades associativas, quando expressamente autorizadas, têm legitimidade para representar seus filiados judicial ou extrajudicialmente;
XXII - é garantido o direito de propriedade;
XXIII - a propriedade atenderá a sua função social;
XXIV - a lei estabelecerá o procedimento para desapropriação por necessidade ou utilidade pública, ou por interesse social, mediante justa e prévia indenização em dinheiro, ressalvados os casos previstos nesta Constituição;
XXV - no caso de iminente perigo público, a autoridade competente poderá usar de propriedade particular, assegurada ao proprietário indenização ulterior, se houver dano;
XXVI - a pequena propriedade rural, assim definida em lei, desde que trabalhada pela família, não será objeto de penhora para pagamento de débitos decorrentes de sua atividade produtiva, dispondo a lei sobre os meios de financiar o seu desenvolvimento;
XXVII - aos autores pertence o direito exclusivo de utilização, publicação ou reprodução de suas obras, transmissível aos herdeiros pelo tempo que a lei fixar;
XXVIII - são assegurados, nos termos da lei:
a) a proteção às participações individuais em obras coletivas e à reprodução da imagem e voz humanas, inclusive nas atividades desportivas;
b) o direito de fiscalização do aproveitamento econômico das obras que criarem ou de que participarem aos criadores, aos intérpretes e às respectivas representações sindicais e associativas;
XXIX - a lei assegurará aos autores de inventos industriais privilégio temporário para sua utilização, bem como proteção às criações industriais, à propriedade das marcas, aos nomes de empresas e a outros signos distintivos, tendo em vista o interesse social e o desenvolvimento tecnológico e econômico do País;
XXX - é garantido o direito de herança;
XXXI - a sucessão de bens de estrangeiros situados no País será regulada pela lei brasileira em benefício do cônjuge ou dos filhos brasileiros, sempre que não lhes seja mais favorável a lei pessoal do de cujus;
XXXII - o Estado promoverá, na forma da lei, a defesa do consumidor;
XXXIII - todos têm direito a receber dos órgãos públicos informações de seu interesse particular, ou de interesse coletivo ou geral, que serão prestadas no prazo da lei, sob pena de responsabilidade, ressalvadas aquelas cujo sigilo seja imprescindível à segurança da sociedade e do Estado;
XXXIV - são a todos assegurados, independentemente do pagamento de taxas:
a) o direito de petição aos poderes públicos em defesa de direitos ou contra ilegalidade ou abuso de poder;
b) a obtenção de certidões em repartições públicas, para defesa de direitos e esclarecimento de situações de interesse pessoal;
XXXV - a lei não excluirá da apreciação do Poder Judiciário lesão ou ameaça a direito;
XXXVI - a lei não prejudicará o direito adquirido, o ato jurídico perfeito e a coisa julgada;
XXXVII - não haverá juízo ou tribunal de exceção;
XXXVIII - é reconhecida a instituição do júri, com a organização que lhe der a lei, assegurados:
a) a plenitude de defesa;
b) o sigilo das votações;
c) a soberania dos veredictos;
d) a competência para o julgamento dos crimes dolosos contra a vida;
XXXIX - não há crime sem lei anterior que o defina, nem pena sem prévia cominação legal;
XL - a lei penal não retroagirá, salvo para beneficiar o réu;
XLI - a lei punirá qualquer discriminação atentatória dos direitos e liberdades fundamentais;
XLII - a prática do racismo constitui crime inafiançável e imprescritível, sujeito à pena de reclusão, nos termos da lei;
XLIII - a lei considerará crimes inafiançáveis e insuscetíveis de graça ou anistia a prática da tortura, o tráfico ilícito de entorpecentes e drogas afins, o terrorismo e os definidos como crimes hediondos, por eles respondendo os mandantes, os executores e os que, podendo evitá-los, se omitirem;
XLIV - constitui crime inafiançável e imprescritível a ação de grupos armados, civis ou militares, contra a ordem constitucional e o Estado democrático;
XLV - nenhuma pena passará da pessoa do condenado, podendo a obrigação de reparar o dano e a decretação do perdimento de bens ser, nos termos da lei, estendidas aos sucessores e contra eles executadas, até o limite do valor do patrimônio transferido;
XLVI - a lei regulará a individualização da pena e adotará, entre outras, as seguintes:
a) privação ou restrição da liberdade;
b) perda de bens;
c) multa;
d) prestação social alternativa;
e) suspensão ou interdição de direitos;
XLVII - não haverá penas:
a) de morte, salvo em caso de guerra declarada, nos termos do art. 84, XIX;
b) de caráter perpétuo;
c) de trabalhos forçados;
d) de banimento;
e) cruéis;
XLVIII - a pena será cumprida em estabelecimentos distintos, de acordo com a natureza do delito, a idade e o sexo do apenado;
XLIX - é assegurado aos presos o respeito à integridade física e moral;
L - às presidiárias serão asseguradas condições para que possam permanecer com seus filhos durante o período de amamentação;
LI - nenhum brasileiro será extraditado, salvo o naturalizado, em caso de crime comum, praticado antes da naturalização, ou de comprovado envolvimento em tráfico ilícito de entorpecentes e drogas afins, na forma da lei;
LII - não será concedida extradição de estrangeiro por crime político ou de opinião;
LIII - ninguém será processado nem sentenciado senão pela autoridade competente;
LIV - ninguém será privado da liberdade ou de seus bens sem o devido processo legal;
LV - aos litigantes, em processo judicial ou administrativo, e aos acusados em geral são assegurados o contraditório e a ampla defesa, com os meios e recursos a ela inerentes;
LVI - são inadmissíveis, no processo, as provas obtidas por meios ilícitos;
LVII - ninguém será considerado culpado até o trânsito em julgado de sentença penal condenatória;
LVIII - o civilmente identificado não será submetido a identificação criminal, salvo nas hipóteses previstas em lei;
LIX - será admitida ação privada nos crimes de ação pública, se esta não for intentada no prazo legal;
LX - a lei só poderá restringir a publicidade dos atos processuais quando a defesa da intimidade ou o interesse social o exigirem;
LXI - ninguém será preso senão em flagrante delito ou por ordem escrita e fundamentada de autoridade judiciária competente, salvo nos casos de transgressão militar ou crime propriamente militar, definidos em lei;
LXII - a prisão de qualquer pessoa e o local onde se encontre serão comunicados imediatamente ao juiz competente e à família do preso ou à pessoa por ele indicada;
LXIII - o preso será informado de seus direitos, entre os quais o de permanecer calado, sendo-lhe assegurada a assistência da família e de advogado;
LXIV - o preso tem direito à identificação dos responsáveis por sua prisão ou por seu interrogatório policial;
LXV - a prisão ilegal será imediatamente relaxada pela autoridade judiciária;
LXVI - ninguém será levado à prisão ou nela mantido quando a lei admitir a liberdade provisória, com ou sem fiança;
LXVII - não haverá prisão civil por dívida, salvo a do responsável pelo inadimplemento voluntário e inescusável de obrigação alimentícia e a do depositário infiel;
LXVIII - conceder-se-á habeas corpus sempre que alguém sofrer ou se achar ameaçado de sofrer violência ou coação em sua liberdade de locomoção, por ilegalidade ou abuso de poder;
LXIX - conceder-se-á mandado de segurança para proteger direito líquido e certo, não amparado por habeas corpus ou habeas data, quando o responsável pela ilegalidade ou abuso de poder for autoridade pública ou agente de pessoa jurídica no exercício de atribuições do poder público;
LXX - o mandado de segurança coletivo pode ser impetrado por:
a) partido político com representação no Congresso Nacional;
b) organização sindical, entidade de classe ou associação legalmente constituída e em funcionamento há pelo menos um ano, em defesa dos interesses de seus membros ou associados;
LXXI - conceder-se-á mandado de injunção sempre que a falta de norma regulamentadora torne inviável o exercício dos direitos e liberdades constitucionais e das prerrogativas inerentes à nacionalidade, à soberania e à cidadania;
LXXII - conceder-se-á habeas data:
a) para assegurar o conhecimento de informações relativas à pessoa do impetrante, constantes de registros ou bancos de dados de entidades governamentais ou de caráter público;
b) para a retificação de dados, quando não se prefira fazê-lo por processo sigiloso, judicial ou administrativo;
LXXIII - qualquer cidadão é parte legítima para propor ação popular que vise a anular ato lesivo ao patrimônio público ou de entidade de que o Estado participe, à moralidade administrativa, ao meio ambiente e ao patrimônio histórico e cultural, ficando o autor, salvo comprovada má-fé, isento de custas judiciais e do ônus da sucumbência;
LXXIV - o Estado prestará assistência jurídica integral e gratuita aos que comprovarem insuficiência de recursos;
LXXV - o Estado indenizará o condenado por erro judiciário, assim como o que ficar preso além do tempo fixado na sentença;
LXXVI - são gratuitos para os reconhecidamente pobres, na forma da lei:
a) o registro civil de nascimento;
b) a certidão de óbito;
LXXVII - são gratuitas as ações de habeas corpus e habeas data, e, na forma da lei, os atos necessários ao exercício da cidadania.

§ 1º As normas definidoras dos direitos e garantias fundamentais têm aplicação imediata.
§ 2º Os direitos e garantias expressos nesta Constituição não excluem outros decorrentes do regime e dos princípios por ela adotados, ou dos tratados internacionais em que a República Federativa do Brasil seja parte.

TÍTULO VI
DA TRIBUTAÇÃO E DO ORÇAMENTO

CAPÍTULO I
DO SISTEMA TRIBUTÁRIO NACIONAL

SEÇÃO I
DOS PRINCÍPIOS GERAIS

Art. 145. A União, os Estados, o Distrito Federal e os Municípios poderão instituir os seguintes tributos:
I - impostos;
II - taxas, em razão do exercício do poder de polícia ou pela utilização, efetiva ou potencial, de serviços públicos específicos e divisíveis, prestados ao contribuinte ou postos a sua disposição;
III - contribuição de melhoria, decorrente de obras públicas.

§ 1º Sempre que possível, os impostos terão caráter pessoal e serão graduados segundo a capacidade econômica do contribuinte, facultado à administração tributária, especialmente para conferir efetividade a esses objetivos, identificar, respeitados os direitos individuais e nos termos da lei, o patrimônio, os rendimentos e as atividades econômicas do contribuinte.
§ 2º As taxas não poderão ter base de cálculo própria de impostos.
§ 3º O Sistema Tributário Nacional deve observar os princípios da simplicidade, da transparência, da justiça tributária, da cooperação e da defesa do meio ambiente.
§ 4º As alterações na legislação tributária buscarão atenuar efeitos regressivos.

Art. 149. Compete exclusivamente à União instituir contribuições sociais, de intervenção no domínio econômico e de interesse das categorias profissionais ou econômicas, como instrumento de sua atuação nas respectivas áreas, observado o disposto nos arts. 146, III, e 150, I e III, e sem prejuízo do previsto no art. 195, § 6º, relativamente às contribuições a que alude o dispositivo.
§ 1º A União, os Estados, o Distrito Federal e os Municípios instituirão, por meio de lei, contribuições para custeio de regime próprio de previdência social, cobradas dos servidores ativos, dos aposentados e dos pensionistas, que poderão ter alíquotas progressivas de acordo com o valor da base de contribuição ou dos proventos de aposentadoria e de pensões.
§ 1º-A. Quando houver deficit atuarial, a contribuição ordinária dos aposentados e pensionistas poderá incidir sobre o valor dos proventos de aposentadoria e de pensões que supere o salário-mínimo.
§ 1º-B. Demonstrada a insuficiência da medida prevista no § 1º-A para equacionar o deficit atuarial, é facultada a instituição de contribuição extraordinária, no âmbito da União, dos servidores públicos ativos, dos aposentados e dos pensionistas.
§ 1º-C. A contribuição extraordinária de que trata o § 1º-B deverá ser instituída simultaneamente com outras medidas para equacionamento do deficit e vigorará por período determinado, contado da data de sua instituição.
§ 2º As contribuições sociais e de intervenção no domínio econômico de que trata o caput deste artigo:
I - não incidirão sobre as receitas decorrentes de exportação;
II - incidirão também sobre a importação de produtos estrangeiros ou serviços;
III - poderão ter alíquotas:
a) ad valorem, tendo por base o faturamento, a receita bruta ou o valor da operação e, no caso de importação, o valor aduaneiro;
b) específica, tendo por base a unidade de medida adotada.
§ 3º A pessoa natural destinatária das operações de importação poderá ser equiparada a pessoa jurídica, na forma da lei.
§ 4º A lei definirá as hipóteses em que as contribuições incidirão uma única vez.

Art. 149-A. Os Municípios e o Distrito Federal poderão instituir contribuição, na forma das respectivas leis, para o custeio, a expansão e a melhoria do serviço de iluminação pública e de sistemas de monitoramento para segurança e preservação de logradouros públicos, observado o disposto no art. 150, I e III.
Parágrafo único. É facultada a cobrança da contribuição a que se refere o caput, na fatura de consumo de energia elétrica.

Art. 149-B. Os tributos previstos nos arts. 156-A e 195, V, observarão as mesmas regras em relação a:
I - fatos geradores, bases de cálculo, hipóteses de não incidência e sujeitos passivos;
II - imunidades;
III - regimes específicos, diferenciados ou favorecidos de tributação;
IV - regras de não cumulatividade e de creditamento.
Parágrafo único. Os tributos de que trata o caput observarão as imunidades previstas no art. 150, VI, não se aplicando a ambos os tributos o disposto no art. 195, § 7º.

Art. 149-C. O produto da arrecadação do imposto previsto no art. 156-A e da contribuição prevista no art. 195, V, incidentes sobre operações contratadas pela administração pública direta, por autarquias e por fundações públicas, inclusive suas importações, será integralmente destinado ao ente federativo contratante, mediante redução a zero das alíquotas do imposto e da contribuição devidos aos demais entes e equivalente elevação da alíquota do tributo devido ao ente contratante.
§ 1º As operações de que trata o caput poderão ter alíquotas reduzidas de modo uniforme, nos termos de lei complementar.
§ 2º Lei complementar poderá prever hipóteses em que não se aplicará o disposto no caput e no § 1º.
§ 3º Nas importações efetuadas pela administração pública direta, por autarquias e por fundações públicas, o disposto no art. 150, VI, "a", será implementado na forma do disposto no caput e no § 1º, assegurada a igualdade de tratamento em relação às aquisições internas.

SEÇÃO II
DAS LIMITAÇÕES DO PODER DE TRIBUTAR

Art. 150. Sem prejuízo de outras garantias asseguradas ao contribuinte, é vedado à União, aos Estados, ao Distrito Federal e aos Municípios:
I - exigir ou aumentar tributo sem lei que o estabeleça;
II - instituir tratamento desigual entre contribuintes que se encontrem em situação equivalente, proibida qualquer distinção em razão de ocupação profissional ou função por eles exercida, independentemente da denominação jurídica dos rendimentos, títulos ou direitos;
III - cobrar tributos:
a) em relação a fatos geradores ocorridos antes do início da vigência da lei que os houver instituído ou aumentado;
b) no mesmo exercício financeiro em que haja sido publicada a lei que os instituiu ou aumentou;
c) antes de decorridos noventa dias da data em que haja sido publicada a lei que os instituiu ou aumentou, observado o disposto na alínea b;
IV - utilizar tributo com efeito de confisco;
V - estabelecer limitações ao tráfego de pessoas ou bens, por meio de tributos interestaduais ou intermunicipais, ressalvada a cobrança de pedágio pela utilização de vias conservadas pelo Poder Público;
VI - instituir impostos sobre:
a) patrimônio, renda ou serviços, uns dos outros;
b) entidades religiosas e templos de qualquer culto, inclusive suas organizações assistenciais e beneficentes;
c) patrimônio, renda ou serviços dos partidos políticos, inclusive suas fundações, das entidades sindicais dos trabalhadores, das instituições de educação e de assistência social, sem fins lucrativos, atendidos os requisitos da lei;
d) livros, jornais, periódicos e o papel destinado a sua impressão.
e) fonogramas e videofonogramas musicais produzidos no Brasil contendo obras musicais ou literomusicais de autores brasileiros e/ou obras em geral interpretadas por artistas brasileiros bem como os suportes materiais ou arquivos digitais que os contenham, salvo na etapa de replicação industrial de mídias ópticas de leitura a laser.

§ 1º A vedação do inciso III, b, não se aplica aos tributos previstos nos arts. 148, I, 153, I, II, IV e V; e 154, II; e a vedação do inciso III, c, não se aplica aos tributos previstos nos arts. 148, I, 153, I, II, III e V; e 154, II, nem à fixação da base de cálculo dos impostos previstos nos arts. 155, III, e 156, I.
§ 2º A vedação do inciso VI, "a", é extensiva às autarquias e às fundações instituídas e mantidas pelo poder público e à empresa pública prestadora de serviço postal, no que se refere ao patrimônio, à renda e aos serviços vinculados a suas finalidades essenciais ou às delas decorrentes.
§ 3º As vedações do inciso VI, "a", e do parágrafo anterior não se aplicam ao patrimônio, à renda e aos serviços, relacionados com exploração de atividades econômicas regidas pelas normas aplicáveis a empreendimentos privados, ou em que haja contraprestação ou pagamento de preços ou tarifas pelo usuário, nem exonera o promitente comprador da obrigação de pagar imposto relativamente ao bem imóvel.
§ 4º As vedações expressas no inciso VI, alíneas "b" e "c", compreendem somente o patrimônio, a renda e os serviços, relacionados com as finalidades essenciais das entidades nelas mencionadas.
§ 5º A lei determinará medidas para que os consumidores sejam esclarecidos acerca dos impostos que incidam sobre mercadorias e serviços.
§ 6º Qualquer subsídio ou isenção, redução de base de cálculo, concessão de crédito presumido, anistia ou remissão, relativos a impostos, taxas ou contribuições, só poderá ser concedido mediante lei específica, federal, estadual ou municipal, que regule exclusivamente as matérias acima enumeradas ou o correspondente tributo ou contribuição, sem prejuízo do disposto no art. 155, § 2.º, XII, g.
§ 7º A lei poderá atribuir a sujeito passivo de obrigação tributária a condição de responsável pelo pagamento de imposto ou contribuição, cujo fato gerador deva ocorrer posteriormente, assegurada a imediata e preferencial restituição da quantia paga, caso não se realize o fato gerador presumido.`
