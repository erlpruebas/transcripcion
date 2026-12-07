export type Inline = { text: string; bold?: boolean; italic?: boolean };
export type Block =
  | { kind: 'heading'; level: 1 | 2 | 3; runs: Inline[] }
  | { kind: 'paragraph'; runs: Inline[] }
  | { kind: 'list'; items: Inline[][] };
export type ExportFormat = 'docx' | 'md' | 'txt';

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
  const first = blocks[0];
  const hasSameTitle = first?.kind === 'heading' && first.level === 1 && plainRuns(first.runs) === title;

  if (title) children.push(new Paragraph({ text: title, heading: HeadingLevel.TITLE }));
  children.push(new Paragraph({
    children: [new TextRun({ text: new Intl.DateTimeFormat('es', { dateStyle: 'long' }).format(), color: '555555' })],
    spacing: { after: 300 },
  }));

  for (const block of hasSameTitle ? blocks.slice(1) : blocks) {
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

export async function downloadFormats(formats: ExportFormat[], markdown: string, blocks: Block[], title: string, sourceName: string) {
  const filename = (title || sourceName.replace(/\.[^.]+$/, '')).replace(/[<>:"/\\|?*\p{Cc}]/gu, '-').replace(/[. ]+$/, '').slice(0, 100) || 'transcripcion';
  const word = formats.includes('docx') ? await wordDocument(blocks, title) : null;

  for (const format of formats) {
    const blob = format === 'docx' && word ? word : new Blob(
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
