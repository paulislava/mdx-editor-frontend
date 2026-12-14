import { createProcessor } from '@mdx-js/mdx';

const markdown = createProcessor({ format: 'md' });

/** Keep standalone $$ blocks as the literal text rendered by the legacy compiler. */
export function remarkLegacyDisplayMath(this: any) {
  const data = this.data();
  (data.micromarkExtensions || (data.micromarkExtensions = [])).push({
    flow: { 36: { name: 'mdxLegacyDisplayMath', tokenize, concrete: true } },
  });
  (data.fromMarkdownExtensions || (data.fromMarkdownExtensions = [])).push({
    enter: {
      mdxLegacyDisplayMath(this: any, token: any) {
        this.enter({ type: 'mdxLegacyDisplayMath', value: '' }, token);
      },
    },
    exit: {
      mdxLegacyDisplayMath(this: any, token: any) {
        this.stack[this.stack.length - 1].value = this.sliceSerialize(token);
        this.exit(token);
      },
    },
  });
  return (tree: any) => {
    const walk = (node: any) => {
      if (!node.children) return;
      node.children = node.children.map((child: any) => {
        if (child.type === 'mdxLegacyDisplayMath') {
          // Decode Markdown entities, keeping every literal LaTeX backslash intact.
          const parsed = markdown.parse(child.value.split('\\').join('\\\\'));
          const paragraph = parsed.children[0];
          const value =
            parsed.children.length === 1 &&
            paragraph.type === 'paragraph' &&
            paragraph.children.every((part) => part.type === 'text')
              ? paragraph.children.map((part: any) => part.value).join('')
              : child.value;
          return {
            type: 'paragraph',
            position: child.position,
            children: [{ type: 'text', value, position: child.position }],
          };
        }
        walk(child);
        return child;
      });
    };
    walk(tree);
  };
}

function tokenize(effects: any, ok: any, nok: any) {
  let opening = 0;
  let lineStart = false;
  let closing = 0;
  let sameLine = false;
  return start;
  function start(code: number | null): any {
    effects.enter('mdxLegacyDisplayMath');
    effects.enter('mdxLegacyDisplayMathData');
    return open(code);
  }
  function open(code: number | null): any {
    if (opening < 2) {
      if (code !== 36) return nok(code);
      consume(code);
      opening += 1;
      return open;
    }
    if (code === 32 || code === -2 || code === -1) {
      consume(code);
      return open;
    }
    if (code === null) return nok(code);
    if (code >= 0) {
      sameLine = true;
      return content(code);
    }
    consume(code);
    lineStart = true;
    return content;
  }
  function content(code: number | null): any {
    if (code === null) return nok(code);
    if (sameLine && code < -2) return nok(code);
    if ((sameLine || lineStart) && code === 36) {
      closing = 1;
      consume(code);
      return close;
    }
    consume(code);
    lineStart = code < -2;
    return content;
  }
  function close(code: number | null): any {
    if (closing === 1 && code === 36) {
      closing = 2;
      consume(code);
      return close;
    }
    if (closing === 2) {
      if (code === 32 || code === -2 || code === -1) {
        consume(code);
        return close;
      }
      if (code === null || code < -2) {
        effects.exit('mdxLegacyDisplayMathData');
        effects.exit('mdxLegacyDisplayMath');
        return ok(code);
      }
    }
    lineStart = false;
    return content(code);
  }
  function consume(code: number) {
    if (code < -2) {
      effects.exit('mdxLegacyDisplayMathData');
      effects.enter('lineEnding');
      effects.consume(code);
      effects.exit('lineEnding');
      effects.enter('mdxLegacyDisplayMathData');
    } else effects.consume(code);
  }
}
