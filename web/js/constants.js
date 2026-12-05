export const SETTINGS_KEY = 'open_translator_settings_v2';

export const PRESETS = {
  dialogue: {
    label: '对话',
    font: '"Microsoft YaHei", "PingFang SC", "Noto Sans CJK SC", sans-serif',
    weight: '600',
    fill: '#111111',
    stroke: '#ffffff',
    strokeWidth: 3,
  },
  thought: {
    label: '独白',
    font: '"SimSun", "Songti SC", "Noto Serif CJK SC", serif',
    weight: '400',
    fill: '#222222',
    stroke: '#ffffff',
    strokeWidth: 2,
  },
  shout: {
    label: '爆发',
    font: '"Microsoft YaHei", "Heiti SC", "Noto Sans CJK SC", sans-serif',
    weight: '900',
    fill: '#000000',
    stroke: '#ffffff',
    strokeWidth: 5,
  },
  sfx: {
    label: '拟声',
    font: '"Microsoft YaHei", "Heiti SC", "Noto Sans CJK SC", sans-serif',
    weight: '900',
    fill: '#111111',
    stroke: '#ffffff',
    strokeWidth: 6,
  },
};

export const STATUS_META = {
  pending: { label: '待翻', color: 'var(--text-muted)' },
  draft: { label: '初翻', color: 'var(--accent)' },
  proofread: { label: '已校', color: 'var(--success)' },
  question: { label: '存疑', color: 'var(--warning)' },
};

export const TOOL_HINTS = {
  select: '点击选中气泡框，拖拽移动或拖动 8 个控点调整大小；按住 Space 平移画布',
  draw: '在画布上拖拽绘制新气泡框，松手后自动判断竖排 / 横排',
  brush: '在人工精修层涂抹覆盖文字；按 [ / ] 快速调节笔刷大小',
  clone: '按住 Alt+点击（或点上方「设定取样点」）吸取周边网点，再涂抹修补',
  eraser: '擦除「人工精修层」的笔刷 / 图章笔迹，不影响 AI 修补层',
  erase_auto: '局部擦除「AI 修补层 (LaMa)」的糊块或失误，露出原图网点',
};

export const MAX_UNDO_STEPS = 15;
