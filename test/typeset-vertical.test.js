import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  tokenizeVertical, normalizeVerticalPunct, layoutVerticalColumns, VERTICAL_FILL,
} from '../web/js/typeset.js';

test('半角标点在 CJK 语境转全角，数字内不动', () => {
  assert.equal(normalizeVerticalPunct('真的?'), '真的？');
  assert.equal(normalizeVerticalPunct('好!'), '好！');
  assert.equal(normalizeVerticalPunct('等等...'), '等等……');
  assert.equal(normalizeVerticalPunct('1,000 米'), '1,000 米');
  assert.equal(normalizeVerticalPunct('3.5 倍'), '3.5 倍');
  assert.equal(normalizeVerticalPunct('12:30'), '12:30');
  assert.equal(normalizeVerticalPunct('这样?'), '这样？');
});

test('竖排省略号整段合并成一条点串（…… = 6 点 2 格）', () => {
  const toks = tokenizeVertical('等等……');
  assert.equal(toks.length, 3);
  assert.deepEqual(toks[2].kind, 'ellipsis');
  assert.equal(toks[2].dots, 6);
  assert.equal(toks[2].advance, 2);
  // 单点省略号 3 点 1 格；半角三点也归到 3 点
  assert.equal(tokenizeVertical('…')[0].dots, 3);
  assert.equal(tokenizeVertical('...')[0].dots, 6); // 半角三点先归一成中文六点省略号
  assert.equal(tokenizeVertical('......')[0].dots, 6);
  assert.equal(tokenizeVertical('..')[0].advance, 2);
});

test('破折号合并成竖线（—— 占 2 格）', () => {
  const toks = tokenizeVertical('走——');
  assert.equal(toks[1].kind, 'dash');
  assert.equal(toks[1].advance, 2);
  assert.equal(tokenizeVertical('—')[0].advance, 1);
});

test('句读走右上位移，引号括号走旋转，成对问叹走纵中横', () => {
  assert.equal(tokenizeVertical('。')[0].kind, 'fill');
  assert.equal(tokenizeVertical('，')[0].kind, 'fill');
  assert.equal(tokenizeVertical('？')[0].kind, 'fill');
  assert.equal(tokenizeVertical('！')[0].kind, 'fill');
  assert.deepEqual(VERTICAL_FILL['。'], [0.5, -0.5]);
  assert.equal(tokenizeVertical('「')[0].kind, 'rotate');
  assert.equal(tokenizeVertical('（')[0].kind, 'rotate');
  assert.equal(tokenizeVertical('ー')[0].kind, 'rotate');
  const tcy = tokenizeVertical('！？');
  assert.equal(tcy.length, 1);
  assert.equal(tcy[0].kind, 'tcy');
  assert.equal(tokenizeVertical('12')[0].kind, 'tcy');
});

test('分列：按字格高度换列，省略号按 2 格占位', () => {
  const cs = 10;
  const cols = layoutVerticalColumns(tokenizeVertical('一二三四五'), cs, 30);
  assert.equal(cols.length, 2);
  assert.equal(cols[0].items.length, 3);
  assert.equal(cols[0].height, 30);
  assert.equal(cols[1].height, 20);

  const ell = layoutVerticalColumns(tokenizeVertical('……'), cs, 30);
  assert.equal(ell.length, 1);
  assert.equal(ell[0].height, 20); // 2 格
  assert.equal(ell[0].items[0].height, 20);

  // 单字放不进一列时也不丢字，仍单独成列并标出高度
  const tight = layoutVerticalColumns(tokenizeVertical('……'), cs, 15);
  assert.equal(tight.length, 1);
  assert.equal(tight[0].items.length, 1);
});

test('换行分列，空段不吞字', () => {
  const cols = layoutVerticalColumns(tokenizeVertical('一二\n三四'), 10, 100);
  assert.equal(cols.length, 2);
  assert.equal(cols[0].items.length, 2);
  assert.equal(cols[1].items.length, 2);
});
