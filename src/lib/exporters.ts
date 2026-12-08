export type Inline = { text: string; bold?: boolean; italic?: boolean };
export type Block =
  | { kind: 'heading'; level: 1 | 2 | 3; runs: Inline[] }
  | { kind: 'paragraph'; runs: Inline[] }
  | { kind: 'list'; items: Inline[][] };
export type ExportFormat = 'docx' | 'pdf' | 'md' | 'txt';

function parseInline(text: string): Inline[] {
  const emphasis = /\*\*\*([^*\n]+)\*\*\*|\*\*(.+?)\*\*|\*([^*\n]+)\*/g;
  const runs: Inline[] = [];
  let end = 0;

  for (const match of text.matchAll(emphasis)) {
    if (match.index > end) runs.push({ text: text.slice(end, match.index) });
    const [, both, bold, italic] = match;
    if (bold) {
      runs.push(...parseInline(bold).map((run) => ({ ...run, bold: true })));
    } else {
      runs.push({ text: both ?? italic, bold: both ? true : undefined, italic: true });
    }
    end = match.index + match[0].length;
  }
  if (end < text.length) runs.push({ text: text.slice(end) });
  return runs;
}

export function parseMarkdown(markdown: string): Block[] {
  const blocks: Block[] = [];
  let paragraph: string[] = [];
  let items: Inline[][] = [];

  const flushParagraph = () => {
    if (paragraph.length) blocks.push({ kind: 'paragraph', runs: parseInline(paragraph.join(' ')) });
    paragraph = [];
  };
  const flushList = () => {
    if (items.length) blocks.push({ kind: 'list', items });
    items = [];
  };

  for (const line of markdown.split(/\r?\n/)) {
    const heading = /^(#{1,3})\s+(.+)$/.exec(line.trim());
    const listItem = /^[-*]\s+(.+)$/.exec(line.trim());
    if (heading) {
      flushParagraph();
      flushList();
      blocks.push({ kind: 'heading', level: heading[1].length as 1 | 2 | 3, runs: parseInline(heading[2]) });
    } else if (listItem) {
      flushParagraph();
      items.push(parseInline(listItem[1]));
    } else {
      flushList();
      if (line.trim()) paragraph.push(line.trim());
      else flushParagraph();
    }
  }
  flushParagraph();
  flushList();
  return blocks;
}

const plainRuns = (runs: Inline[]) => runs.map((run) => run.text).join('');
const documentDate = () => new Intl.DateTimeFormat('es', { dateStyle: 'long' }).format();

function blocksAfterTitle(blocks: Block[], title: string): Block[] {
  const first = blocks[0];
  return first?.kind === 'heading' && first.level === 1 && plainRuns(first.runs) === title
    ? blocks.slice(1)
    : blocks;
}

export function toPlainText(blocks: Block[]): string {
  return blocks.map((block) => block.kind === 'list'
    ? block.items.map(plainRuns).join('\n')
    : plainRuns(block.runs)).join('\n\n');
}

async function wordDocument(blocks: Block[], title: string): Promise<Blob> {
  const { Document, HeadingLevel, Packer, Paragraph, TextRun } = await import('docx');
  const levels = { 1: HeadingLevel.HEADING_1, 2: HeadingLevel.HEADING_2, 3: HeadingLevel.HEADING_3 };
  const textRuns = (runs: Inline[]) => runs.map(({ text, bold, italic }) => new TextRun({ text, bold, italics: italic }));
  const children: InstanceType<typeof Paragraph>[] = [];
  if (title) children.push(new Paragraph({ text: title, heading: HeadingLevel.TITLE }));
  children.push(new Paragraph({
    children: [new TextRun({ text: documentDate(), color: '555555' })],
    spacing: { after: 300 },
  }));

  for (const block of blocksAfterTitle(blocks, title)) {
    if (block.kind === 'list') {
      children.push(...block.items.map((runs) => new Paragraph({ children: textRuns(runs), bullet: { level: 0 } })));
    } else {
      children.push(new Paragraph({
        children: textRuns(block.runs),
        heading: block.kind === 'heading' ? levels[block.level] : undefined,
      }));
    }
  }

  return Packer.toBlob(new Document({
    title: title || 'Transcripción',
    styles: { default: { document: {
      run: { font: 'Calibri', size: 23 },
      paragraph: { spacing: { line: 276, after: 160 } },
    } } },
    sections: [{ properties: { page: { margin: { top: 1440, right: 1440, bottom: 1440, left: 1440 } } }, children }],
  }));
}

function pdfText(text: string): string {
  // Helvetica uses WinAnsi. Keep Spanish letters and punctuation such as «», ¡ and ¿.
  return text.normalize('NFC')
    .replace(/[–—−]/gu, '-')
    .replace(/…/gu, '...')
    .replace(/[‘’]/gu, "'")
    .replace(/[“”]/gu, '"')
    .replace(/\s/gu, ' ')
    .replace(/[^ -~\u00A1-\u00FF€ŒœŠšŸŽž]/gu, '?');
}

async function pdfDocument(blocks: Block[], title: string): Promise<Blob> {
  const { jsPDF } = await import('jspdf');
  const pdf = new jsPDF({ format: 'a4', unit: 'mm', compress: true });
  pdf.setProperties({ title: pdfText(title || 'Transcripción') });
  const margin = 20;
  const pageWidth = pdf.internal.pageSize.getWidth();
  const pageHeight = pdf.internal.pageSize.getHeight();
  const bottom = pageHeight - margin;
  const headingSizes = { 1: 18, 2: 15, 3: 12.5 };
  let y = margin;

  function writeText(text: string, {
    size = 11, bold = false, color = 30, gap = 3, bullet = false,
  } = {}) {
    pdf.setFont('helvetica', bold ? 'bold' : 'normal');
    pdf.setFontSize(size);
    pdf.setTextColor(color);
    const lineHeight = pdf.getLineHeight() / pdf.internal.scaleFactor;
    const x = margin + (bullet ? 5 : 0);
    const lines: string[] = pdf.splitTextToSize(pdfText(text), pageWidth - margin - x);

    for (const [index, line] of lines.entries()) {
      if (y + lineHeight > bottom) {
        pdf.addPage();
        y = margin;
      }
      if (bullet && index === 0) pdf.text('•', margin, y, { baseline: 'top' });
      pdf.text(line, x, y, { baseline: 'top' });
      y += lineHeight;
    }
    y += gap;
  }

  if (title) writeText(title, { size: 23, bold: true, gap: 2 });
  writeText(documentDate(), { size: 10, color: 95, gap: 7 });

  for (const block of blocksAfterTitle(blocks, title)) {
    if (block.kind === 'list') {
      for (const item of block.items) writeText(plainRuns(item), { bullet: true, gap: 1 });
      y += 2;
    } else if (block.kind === 'heading') {
      writeText(plainRuns(block.runs), { size: headingSizes[block.level], bold: true, gap: 2 });
    } else {
      writeText(plainRuns(block.runs));
    }
  }

  pdf.setFont('helvetica', 'normal');
  pdf.setFontSize(9);
  pdf.setTextColor(105);
  for (let page = 1; page <= pdf.getNumberOfPages(); page++) {
    pdf.setPage(page);
    pdf.text(String(page), pageWidth / 2, pageHeight - margin / 2, { align: 'center' });
  }
  return pdf.output('blob');
}

export async function downloadFormats(formats: ExportFormat[], markdown: string, blocks: Block[], title: string, sourceName: string) {
  const filename = (title || sourceName.replace(/\.[^.]+$/, '')).replace(/[<>:"/\\|?*\p{Cc}]/gu, '-').replace(/[. ]+$/, '').slice(0, 100) || 'transcripcion';
  const [docx, pdf] = await Promise.all([
    formats.includes('docx') ? wordDocument(blocks, title) : null,
    formats.includes('pdf') ? pdfDocument(blocks, title) : null,
  ]);
  const documents = { docx, pdf };

  for (const format of formats) {
    const generated = format === 'docx' || format === 'pdf' ? documents[format] : null;
    const blob = generated ?? new Blob(
      [format === 'md' ? markdown : toPlainText(blocks)],
      { type: format === 'md' ? 'text/markdown;charset=utf-8' : 'text/plain;charset=utf-8' },
    );
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${filename}.${format}`;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  }
}
