declare module 'pdfkit/standard-fonts/*' {
  const font: {
    name: string
    bbox: number[]
    ascender: number
    descender: number
    xHeight: number
    capHeight: number
    glyphNames: string[]
    glyphWidths: number[]
    kernPairs: Array<number | number[]>
  }

  export default font
}
