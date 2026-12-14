import { test } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { JSDOM } from 'jsdom';
import { createRoot } from 'react-dom/client';
import { getTemplate } from '../dist/Story.js';
test('preview uses shared GFM and compatibility while reporting missing-component warnings', async () => {
  const dom = new JSDOM('<div id="root"></div>', { url: 'https://example.test' });
  const previous = Object.getOwnPropertyDescriptors(globalThis);
  Object.defineProperties(globalThis, { window: { configurable: true, value: dom.window }, document: { configurable: true, value: dom.window.document }, navigator: { configurable: true, value: dom.window.navigator }, IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true } });
  const messages = []; window.parent.postMessage = (message) => messages.push(message);
  const root = createRoot(document.getElementById('root'));
  const View = getTemplate({}, ({ children }) => React.createElement('section', null, children));
  try {
    await React.act(async () => { root.render(React.createElement(View, { source: '| A |\n| - |\n| cell |\n\n<Unknown />' })); await new Promise((resolve) => setTimeout(resolve, 150)); });
    assert.equal(document.querySelectorAll('table').length, 2);
    assert.ok(messages.some((message) => message.mdxError?.includes('missing-component')));
    assert.equal(document.querySelectorAll('[title="Компонент не найден"]').length, 2);
    for (const source of ['<p>first<Unknown /></p>\r\n<p>last\n</p>', '{true && <Unknown />}']) {
      const previousMessages = messages.length;
      await React.act(async () => { root.render(React.createElement(View, { source })); await new Promise((resolve) => setTimeout(resolve, 150)); });
      assert.equal(document.querySelectorAll('[title="Компонент не найден"]').length, 2);
      const warning = messages.slice(previousMessages).map((message) => message.mdxError && JSON.parse(message.mdxError)).find((message) => message?.ruleId === 'missing-component');
      assert.ok(warning);
      if (source.startsWith('<p>')) { assert.equal(warning.line, 1); assert.equal(warning.column, 9); }
    }
    for (const source of ['{[() => <b>local</b>].map((Local, index) => <Local key={index} />)}', 'export const Local = () => <b>local</b>\n\n<Local />']) {
      const previousMessages = messages.length;
      await React.act(async () => { root.render(React.createElement(View, { source })); await new Promise((resolve) => setTimeout(resolve, 150)); });
      assert.equal(document.querySelectorAll('b').length, 2);
      assert.equal(messages.slice(previousMessages).filter((message) => message.mdxError?.includes('missing-component')).length, 0);
    }
    const MemberView = getTemplate({ Group: { Item: () => React.createElement('b', null, 'member') } }, ({ children }) => React.createElement('section', null, children));
    const previousMessages = messages.length;
    await React.act(async () => { root.render(React.createElement(MemberView, { source: '{true && <Group.Item />}' })); await new Promise((resolve) => setTimeout(resolve, 150)); });
    assert.deepEqual(Array.from(document.querySelectorAll('b'), (element) => element.textContent), ['member', 'member']);
    assert.equal(messages.slice(previousMessages).filter((message) => message.mdxError?.includes('missing-component')).length, 0);
  } finally {
    await React.act(async () => root.unmount()); dom.window.close();
    for (const name of ['window', 'document', 'navigator', 'IS_REACT_ACT_ENVIRONMENT']) { if (previous[name]) Object.defineProperty(globalThis, name, previous[name]); else delete globalThis[name]; }
  }
});

test('embedded preview reports only the current editor source and compiles duplicate requests once', async () => {
  const dom = new JSDOM('<div id="root"></div>', { url: 'https://example.test' });
  const globals = { window: dom.window, document: dom.window.document, navigator: dom.window.navigator, IS_REACT_ACT_ENVIRONMENT: true };
  const previous = Object.fromEntries(Object.keys(globals).map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
  const messages = [];
  const parent = { postMessage: (message) => messages.push(message) };
  Object.defineProperty(dom.window, 'parent', { value: parent });
  for (const [name, value] of Object.entries(globals)) Object.defineProperty(globalThis, name, { configurable: true, value });
  const root = createRoot(document.getElementById('root'));
  const View = getTemplate({}, ({ children }) => React.createElement('section', null, children));
  const flush = () => new Promise((resolve) => setTimeout(resolve, 120));
  const send = (mdx, mdxDiagnostics = true) => {
    const event = new window.MessageEvent('message', { data: { mdx, mdxDiagnostics } });
    Object.defineProperty(event, 'source', { value: parent });
    window.dispatchEvent(event);
  };
  try {
    await React.act(async () => root.render(React.createElement(View, { source: '<SampleH1 />' })));
    await React.act(flush);
    assert.deepEqual(messages, [{ mdxLoaded: true, mdxValidation: true }]);

    const source = 'Текст\n\n<Missing />';
    await React.act(async () => { send(source); send(source); await flush(); });
    const reports = messages.filter((message) => Array.isArray(message.mdxDiagnostics));
    assert.equal(reports.length, 1);
    assert.equal(reports[0].mdxSource, source);
    assert.deepEqual(reports[0].mdxDiagnostics.map(({ ruleId, line, column }) => [ruleId, line, column]), [
      ['missing-component', 3, 1],
    ]);

    await React.act(async () => { send('<Stale />'); send('Исправлено'); await flush(); });
    assert.deepEqual(messages.filter((message) => Array.isArray(message.mdxDiagnostics)).slice(1), [
      { mdxSource: 'Исправлено', mdxDiagnostics: [] },
    ]);
    assert.match(document.body.textContent, /Исправлено/);

    await React.act(async () => { send('<Legacy />', false); await flush(); });
    assert.match(messages.at(-1).mdxError, /Legacy/);
  } finally {
    await React.act(async () => root.unmount());
    dom.window.close();
    for (const [name, descriptor] of Object.entries(previous)) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete globalThis[name];
    }
  }
});

test('validation returns one final response per request after rendering, including React errors', async () => {
  const dom = new JSDOM('<div id="root"></div>', { url: 'https://example.test' });
  const globals = { window: dom.window, document: dom.window.document, navigator: dom.window.navigator, IS_REACT_ACT_ENVIRONMENT: true };
  const previous = Object.fromEntries(Object.keys(globals).map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
  const messages = [];
  const parent = { postMessage: (message, targetOrigin) => messages.push({ ...message, targetOrigin }) };
  Object.defineProperty(dom.window, 'parent', { value: parent });
  for (const [name, value] of Object.entries(globals)) Object.defineProperty(globalThis, name, { configurable: true, value });
  const root = createRoot(document.getElementById('root'));
  const Badge = ({ tone }) => {
    if (tone === 'invalid') throw new Error('Неизвестный тон Badge');
    return React.createElement('b', null, tone);
  };
  const View = getTemplate({ Badge }, ({ children }) => React.createElement('section', null, children));
  const origin = 'https://admin.test';
  const send = (source, id) => window.dispatchEvent(new window.MessageEvent('message', {
    data: { mdx: source, mdxValidationId: id },
    origin,
    source: parent,
  }));
  const validate = async (source, id) => {
    await React.act(async () => send(source, id));
    for (let i = 0; i < 50 && !messages.some((message) => message.mdxValidationId === id); i += 1) {
      await React.act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
    }
    const reports = messages.filter((message) => message.mdxValidationId === id);
    assert.equal(reports.length, 1);
    assert.equal(reports[0].mdxSource, source);
    assert.equal(reports[0].targetOrigin, origin);
    return reports[0].mdxDiagnostics;
  };
  const originalConsoleError = console.error;
  console.error = (...args) => {
    if (args.some((arg) => /Неизвестный тон Badge|<Badge> component/.test(String(arg)))) return;
    originalConsoleError(...args);
  };
  try {
    await React.act(async () => root.render(React.createElement(View, { source: 'Образец' })));
    assert.deepEqual(await validate('<Badge tone="green" />', 'before'), []);
    const failures = await validate('<Badge tone="invalid" />', 'after');
    assert.deepEqual(failures.map(({ message }) => message), ['Неизвестный тон Badge']);
    assert.deepEqual((await validate('<Badge tone="invalid" />', 'repeat')).map(({ message }) => message), ['Неизвестный тон Badge']);
    assert.deepEqual(await validate('<Badge tone="green" />', 'fixed'), []);
    assert.equal(document.querySelectorAll('b').length, 2);
    assert.ok((await validate('<Badge', 'syntax'))[0].message);
  } finally {
    console.error = originalConsoleError;
    await React.act(async () => root.unmount());
    dom.window.close();
    for (const [name, descriptor] of Object.entries(previous)) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete globalThis[name];
    }
  }
});
