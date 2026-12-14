/** Parse heading IDs before MDX treats their braces as JavaScript expressions. */
export function remarkHeadingAnnotations(this: any) {
  const data = this.data();
  const syntax = { text: { 123: { name: 'mdxHeadingAnnotation', tokenize } } };
  (data.micromarkExtensions || (data.micromarkExtensions = [])).push(syntax);
  (data.fromMarkdownExtensions || (data.fromMarkdownExtensions = [])).push({
    enter: {
      mdxHeadingAnnotation(this: any, token: any) {
        this.enter({ type: 'mdxHeadingAnnotation', value: '' }, token);
      },
    },
    exit: {
      mdxHeadingAnnotation(this: any, token: any) {
        const node = this.stack[this.stack.length - 1];
        node.value = this.sliceSerialize(token).slice(2, -1);
        this.exit(token);
      },
    },
  });
  return (tree: any, file: any) => {
    const walk = (node: any, parent?: any) => {
      if (node.type === 'mdxHeadingAnnotation') {
        const children = parent?.children || [];
        const index = children.indexOf(node);
        const following = children.slice(index + 1);
        if (
          parent?.type !== 'heading' ||
          following.some((child: any) => child.type !== 'text' || child.value.trim())
        ) {
          file.fail(
            'Аннотация {#id} разрешена только в конце заголовка',
            node.position,
            'mdx:heading-id'
          );
        }
        if (children.filter((child: any) => child.type === 'mdxHeadingAnnotation').length !== 1) {
          file.fail(
            'У заголовка может быть только одна аннотация {#id}',
            node.position,
            'mdx:heading-id'
          );
        }
        parent.data = parent.data || {};
        parent.data.hProperties = { ...parent.data.hProperties, id: node.value };
        parent.children = children.slice(0, index);
        const last = parent.children[parent.children.length - 1];
        if (last?.type === 'text') last.value = last.value.trimEnd();
      } else {
        for (const child of [...(node.children || [])]) walk(child, node);
      }
    };
    walk(tree);
  };
}

function tokenize(effects: any, ok: any, nok: any) {
  let length = 0;
  return start;
  function start(code: number | null): any {
    effects.enter('mdxHeadingAnnotation');
    effects.consume(code);
    return hash;
  }
  function hash(code: number | null): any {
    if (code !== 35) return nok(code);
    effects.consume(code);
    return value;
  }
  function value(code: number | null): any {
    if (code === 125 && length) {
      effects.consume(code);
      effects.exit('mdxHeadingAnnotation');
      return ok;
    }
    if (
      code === null ||
      code === 123 ||
      code === 125 ||
      code < 0 ||
      /\s/.test(String.fromCodePoint(code))
    )
      return nok(code);
    length += 1;
    effects.consume(code);
    return value;
  }
}
