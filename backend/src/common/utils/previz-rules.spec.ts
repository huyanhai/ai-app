import { previzReviewError, PrevizRuleNode } from './previz-rules';

const sequence = (reviewStatus = 'pending'): PrevizRuleNode => ({
  id: 'sequence', type: 'imageNode',
  data: { title: '全篇｜多格草稿', production: { kind: 'storyboardPreviz', previzScope: 'sequence', reviewStatus } },
});
const shot = (reviewStatus = 'pending'): PrevizRuleNode => ({
  id: 'shot-previz', type: 'imageNode', parentId: 'group',
  data: { title: '镜头01｜分镜草稿', production: { kind: 'storyboardPreviz', previzScope: 'shot', reviewStatus } },
});
const finalNode: PrevizRuleNode = {
  id: 'final', type: 'imageNode', parentId: 'group',
  data: { title: '镜头01｜分镜图', production: { kind: 'storyboard' } },
};

describe('previzReviewError', () => {
  it('keeps legacy nodes without previz unrestricted', () => {
    expect(previzReviewError([], finalNode)).toBeNull();
    expect(previzReviewError([sequence()], finalNode)).toBeNull();
  });

  it('requires sequence approval before creating shot drafts', () => {
    expect(previzReviewError([sequence()], shot())).toContain('确认全篇草稿');
    expect(previzReviewError([sequence('approved')], shot())).toBeNull();
  });

  it('requires shot approval before final storyboards and videos', () => {
    expect(previzReviewError([shot()], finalNode)).toContain('确认分镜草稿');
    expect(previzReviewError([shot('approved')], finalNode)).toBeNull();
    expect(previzReviewError([shot()], { ...finalNode, type: 'videoNode' })).toContain('确认分镜草稿');
  });

  it('does not allow the two-level workflow to skip a shot draft', () => {
    expect(previzReviewError([sequence('approved')], finalNode, true)).toContain('创建并确认');
  });
});
