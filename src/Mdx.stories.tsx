import React from 'react';
import type { Meta } from '@storybook/react';

import { getTemplate } from './Story';

const components = {
  Test: ({ text }: { text: string }) => <div>Test Component with text: {text}</div>,
};

const Container = (props: any) => <div {...props} />;

const Template = getTemplate(components as any, Container);

export const Default = Template.bind({});
Default.args = {
  source: `
# Заголовок 1
## Заголовок 2
### Заголовок 3
#### Заголовок 4
##### Заголовок 5
###### Заголовок 6

<Test text='test string' />
  `,
};

export const WithCompileError = Template.bind({});
WithCompileError.args = {
  source: `
    <div>
  `,
};

export const WithRenderError = Template.bind({});
WithRenderError.args = {
  source: `
    <UnexpectedComponent />
  `,
};

export const WithUnknownScope = Template.bind({});
WithUnknownScope.args = {
  source: `
    <Test text={testText} />
  `,
};

export default {
  title: 'Example/Mdx',
  component: Template,
} as Meta;
