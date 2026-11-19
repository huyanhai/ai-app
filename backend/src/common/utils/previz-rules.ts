export type PrevizRuleNode = {
  id: string;
  type?: string;
  parentId?: string;
  data?: {
    title?: string;
    production?: {
      kind?: string;
      previzScope?: string;
      reviewStatus?: string;
      previzRequired?: boolean;
    };
  };
};

const scope = (node?: PrevizRuleNode) => node?.data?.production?.previzScope;
const approved = (node?: PrevizRuleNode) => node?.data?.production?.reviewStatus === 'approved';
const finalStoryboard = (node: PrevizRuleNode) =>
  node.type === 'imageNode' &&
  !scope(node) &&
  (node.data?.production?.kind === 'storyboard' || String(node.data?.title || '').includes('分镜图'));

export const previzReviewError = (
  nodes: PrevizRuleNode[],
  target?: PrevizRuleNode,
  creating = false,
): string | null => {
  if (!target || scope(target) === 'sequence') return null;
  const sequence = nodes.find((node) => scope(node) === 'sequence');
  if (scope(target) === 'shot') {
    return sequence && !approved(sequence)
      ? '请先确认全篇草稿，再制作分镜草稿'
      : null;
  }
  if (target.type !== 'videoNode' && !finalStoryboard(target)) return null;
  const shotPreviz = nodes.find((node) =>
    scope(node) === 'shot' && node.parentId && node.parentId === target.parentId,
  );
  const required = Boolean(shotPreviz || target.data?.production?.previzRequired || (creating && sequence));
  if (!required) return null;
  if (sequence && !approved(sequence)) return '请先确认全篇草稿，再继续后续制作';
  if (shotPreviz && !approved(shotPreviz)) {
    return `请先确认分镜草稿「${shotPreviz.data?.title || '未命名'}」，再继续后续制作`;
  }
  if (!shotPreviz) return '请先创建并确认本镜头的分镜草稿';
  return null;
};
