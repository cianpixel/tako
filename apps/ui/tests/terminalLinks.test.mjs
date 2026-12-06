import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import ts from 'typescript';

const { outputText } = ts.transpileModule(
  readFileSync(new URL('../src/utils/terminalLinks.ts', import.meta.url), 'utf8'),
  {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
    },
  },
);
const { detectTerminalLinks, parseFileLocation, safeTerminalURL } = await import(
  `data:text/javascript;base64,${Buffer.from(outputText).toString('base64')}`
);

for (const [text, target, line, column] of [
  ['src/app.ts:12:4', 'src/app.ts', 12, 4],
  ['C:\\repo\\app.ts:12:4', 'C:\\repo\\app.ts', 12, 4],
  ['"C:\\My Project\\ảnh.png"', 'C:\\My Project\\ảnh.png'],
  ['[source](src/app.ts#L15C3)', 'src/app.ts', 15, 3],
  ['(https://example.com/a(b)).', 'https://example.com/a(b)'],
  ['www.example.com', 'https://www.example.com/'],
  ['file:///C:/My%20Project/test.ts:8', 'file:///C:/My%20Project/test.ts', 8],
  ['~/src/main.go:2', '~/src/main.go', 2],
  ['README.md', 'README.md'],
  ['src/', 'src/'],
  ['WWW.example.com', 'https://www.example.com/'],
  ['src/main.go(4,2)', 'src/main.go', 4, 2],
])
  test(`recognizes ${text}`, () => {
    const links = detectTerminalLinks(text);
    assert.equal(links.length, 1, JSON.stringify(links));
    assert.equal(links[0].target, target);
    assert.equal(links[0].line, line);
    assert.equal(links[0].column, column);
    assert.equal(text.slice(links[0].start, links[0].end), links[0].text);
  });

test('restricts external navigation to http(s) without credentials', () => {
  for (const value of [
    'javascript:alert(1)',
    'data:text/html,test',
    'file:///etc/passwd',
    'https://user:password@example.com',
  ])
    assert.equal(safeTerminalURL(value), null);
});
test('does not treat arbitrary prose or versions as clickable URLs', () => {
  assert.deepEqual(detectTerminalLinks('hello terminal 123 1.2.3'), []);
});
test('limits work on noisy terminal lines', () =>
  assert.equal(detectTerminalLinks('a.ts '.repeat(200)).length, 64));
test('keeps drive letters without a line number', () =>
  assert.deepEqual(parseFileLocation('C:\\repo\\main.ts'), {
    path: 'C:\\repo\\main.ts',
  }));
