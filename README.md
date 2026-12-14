# MDX Editor Frontend

Общий компилятор MDX 3 и клиентский runtime редактора и сайтов.

## Серверная компиляция

```ts
import { compileMdx } from '@paulislava/mdx-editor-frontend/compiler';
import { createMdxElement } from '@paulislava/mdx-editor-frontend/runtime';

const compiledSource = await compileMdx(source, {
  knownComponents: new Set(Object.keys(components)),
  unknownComponents: 'error',
});
const element = await createMdxElement(compiledSource, { components, scope });
```

`unknownComponents` принимает `error`, `remove` или `ignore`. Значение
`knownComponents: null` отключает проверку реестра компонентов; синтаксис всё равно
проверяется. Поддерживаются GFM и завершающие аннотации заголовков `{#id}`.
Импорты и реэкспорты из CMS запрещены. Значения передаются через `scope` и
`components`; `React` доступен неявно и зарезервирован в `scope`.

Runtime возвращает React element без обязательного контейнера. `contentWrapper`
добавляет контейнер содержимого, затем `provider` добавляет внешний контейнер.
Оба принимают `{ component, props }`. Реестр `components.wrapper` сохраняет своё
штатное назначение. Сбор HTML и CSS, обработку ошибок и политику релиза выполняет
сервис.

## Гидрация

`useHydratedMdx(source, options)` принимает источник с `mdxVersion: 3`,
`compiledSource`, `renderedOutput` и необязательными `scope` и `styleTag`.
Типы доступны через `/types`. Источник может быть `null` или `undefined`; хук
нужно вызывать безусловно.

Первый рендер использует `renderedOutput`. `contentWrapper` повторно не
добавляется: он уже должен находиться в серверном HTML. Затем runtime создаёт
интерактивное содержимое. CSS сервис вставляет самостоятельно. Изменения
источника и размонтирование отменяют применение позднего результата.

## Остальные exports

- `/cache`: `hasLegacyMdx(value)` обнаруживает старые источники внутри данных кэша.
- `/comments`: `normalizeMdxComments` сохранён для опубликованных потребителей
  MDX 1, включая пустые поля. Новый путь MDX 3 его не использует.
- `/story`: `getTemplate` использует общий компилятор и предупреждает об
  отсутствующих компонентах.
- `/components` и CLI `serialize-mdx-components` формируют реестр компонентов.

Пакет использует ESM. В CommonJS на Node 18 загружайте exports через native
`await import(...)`.

## Совместимость типографики MDX 1

Для существующего CMS-контента передавайте `legacyTightJsxParagraphs: true`
в основном и резервном пути компиляции. Режим включает ограниченные профили
типографики; исходный CMS-текст и координаты ошибок сохраняются. При `false`
сохраняется нативное поведение MDX 3.

Текущая ревизия legacy-кэша — `7`. Сохранённые legacy-результаты предыдущих
ревизий нужно перекомпилировать; нативный кэш не требует legacy-метки.
