import { visualReferenceMessages, visualReferenceNodes } from './visual-references';

it('sends named subject and image references once in their input order', () => {
  const nodes = [
    { id: 'penguin', type: 'subjectNode', data: { name: '小企鹅', url: '/penguin.png' } },
    { id: 'bear', type: 'subjectNode', data: { title: '北极熊', url: '/bear.png' } },
    { id: 'scene', type: 'imageNode', data: { title: '场景参考图', url: '/scene.png' } },
    { id: 'gull', type: 'imageNode', data: { title: '道具图｜海鸥', url: '/gull.png' } },
    { id: 'duplicate', type: 'imageNode', data: { title: '企鹅副本', url: '/penguin.png' } },
    { id: 'empty', type: 'subjectNode', data: { name: '未生成角色' } },
    { id: 'video', type: 'videoNode', data: { url: '/video.mp4' } },
  ];
  expect(visualReferenceNodes(nodes).map((node) => node.id)).toEqual(['penguin', 'bear', 'scene', 'gull']);
  const messages = visualReferenceMessages(nodes, new Set(['/gull.png']));
  expect(messages.filter((message) => message.type === 'image_url')).toEqual([
    { type: 'image_url', image_url: '/penguin.png' },
    { type: 'image_url', image_url: '/bear.png' },
    { type: 'image_url', image_url: '/scene.png' },
  ]);
  const labels = messages.filter((message) => message.type === 'text').map((message) => message.text);
  expect(labels[0]).toContain('小企鹅');
  expect(labels[1]).toContain('北极熊');
  expect(labels[2]).toContain('场景空间布局');
});
