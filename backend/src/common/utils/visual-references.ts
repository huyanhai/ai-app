export type VisualReferenceNode = {
  id: string;
  type?: string;
  data?: {
    url?: string;
    title?: string;
    name?: string;
    description?: string;
    production?: { kind?: string };
  };
};

export function visualReferenceNodes<T extends VisualReferenceNode>(nodes: readonly T[]): T[] {
  const seen = new Set<string>();
  return nodes.filter((node) => {
    const url = node?.data?.url;
    if (!['imageNode', 'subjectNode'].includes(node?.type ?? '') || typeof url !== 'string' || !url.trim() || seen.has(url)) return false;
    seen.add(url);
    return true;
  });
}

export function visualReferenceLabel(node: VisualReferenceNode): string {
  return node.data?.name?.trim() || node.data?.title?.trim() || node.id;
}

export function visualReferencePurpose(node: VisualReferenceNode): string {
  const kind = node.data?.production?.kind;
  if (node.type === 'subjectNode' || kind === 'characterReference') return '主体身份参考，保持物种、体型、五官和服装，禁止与其他角色混合';
  if (kind === 'sceneReference' || /场景/.test(visualReferenceLabel(node))) return '场景空间布局参考';
  if (kind === 'propReference' || /道具/.test(visualReferenceLabel(node))) return '道具外观参考，禁止替换主角身份';
  return '按当前提示词指定用途使用，禁止与其他参考的身份混合';
}

export function visualReferenceMessages(
  nodes: readonly VisualReferenceNode[],
  excludeUrls: ReadonlySet<string> = new Set(),
): Array<{ type: 'text'; text: string } | { type: 'image_url'; image_url: string }> {
  return visualReferenceNodes(nodes).flatMap((node) => {
    const url = node.data?.url;
    if (!url || excludeUrls.has(url)) return [];
    return [
      { type: 'text' as const, text: `参考图「${visualReferenceLabel(node)}」（${visualReferencePurpose(node)}）：` },
      { type: 'image_url' as const, image_url: url },
    ];
  });
}
