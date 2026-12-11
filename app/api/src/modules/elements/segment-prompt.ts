export interface PromptSegmentElement {
  seq: number;
  segment_id?: string | null;
  segment_no?: number | null;
  segment_name?: string | null;
  segment_seq?: number | null;
  segment_kind?: string | null;
}

export interface PromptSegment<T extends PromptSegmentElement> {
  segment_no: number | null;
  segment_name: string | null;
  segment_kind: string | null;
  elements: T[];
}

export function promptSegmentKey(element: PromptSegmentElement): string {
  const segmentId = String(element.segment_id ?? '').trim();
  if (segmentId) return `id:${segmentId}`;

  const segmentNo = Number(element.segment_no);
  if (Number.isInteger(segmentNo) && segmentNo > 0) return `number:${segmentNo}`;

  const segmentName = String(element.segment_name ?? '').trim();
  return segmentName ? `name:${segmentName}` : 'unsegmented';
}

export function hasPromptSegmentMetadata(elements: PromptSegmentElement[]): boolean {
  return elements.some((element) => Boolean(
    String(element.segment_id ?? '').trim()
    || Number(element.segment_no) > 0
    || String(element.segment_name ?? '').trim(),
  ));
}

export function groupPromptElements<T extends PromptSegmentElement>(elements: T[]): PromptSegment<T>[] {
  const groups = new Map<string, PromptSegment<T>>();
  for (const element of elements) {
    const key = promptSegmentKey(element);
    let group = groups.get(key);
    if (!group) {
      const segmentNo = Number(element.segment_no);
      group = {
        segment_no: Number.isInteger(segmentNo) && segmentNo > 0 ? segmentNo : null,
        segment_name: String(element.segment_name ?? '').trim() || null,
        segment_kind: String(element.segment_kind ?? '').trim() || null,
        elements: [],
      };
      groups.set(key, group);
    }
    group.elements.push(element);
  }
  return [...groups.values()]
    .map((group) => ({
      ...group,
      elements: [...group.elements].sort((a, b) => Number(a.seq) - Number(b.seq)),
    }))
    .sort((a, b) => (a.segment_no ?? Number.MAX_SAFE_INTEGER) - (b.segment_no ?? Number.MAX_SAFE_INTEGER)
      || String(a.segment_name ?? '').localeCompare(String(b.segment_name ?? '')));
}

export function formatPromptSegmentLabel(
  segment: Pick<PromptSegmentElement, 'segment_no' | 'segment_name' | 'segment_kind'>,
): string {
  const number = Number(segment.segment_no);
  const numberLabel = Number.isInteger(number) && number > 0 ? `第 ${number} 段` : '未编号作业段';
  const name = String(segment.segment_name ?? '').trim();
  const kind = segment.segment_kind === 'per_piece'
    ? '单件'
    : segment.segment_kind === 'per_batch' ? '批次' : '';
  return `${numberLabel}${name ? ` · ${name}` : ''}${kind ? ` · ${kind}` : ''}`;
}
