/** Let native Markdown handle the two legacy lowercase forms instead of treating them as JSX. */
export function remarkLegacyMalformedText(this: any) {
  // MDX 3.1.1 installs its JSX constructs before user remark plugins run. Wrap only those
  // two entry points: a successful lookahead declines JSX without consuming any input.
  // Native Markdown then retains entities, escapes, formatting and paragraph boundaries.
  for (const extension of this.data().micromarkExtensions || []) {
    for (const context of ['flow', 'text']) {
      const constructs = extension[context]?.[60];
      if (!constructs) continue;
      const wrap = (construct: any) => {
        if (!['mdxJsxFlowTag', 'mdxJsxTextTag'].includes(construct.name)) return construct;
        return {
          ...construct,
          tokenize(this: any, effects: any, ok: any, nok: any) {
            const self = this;
            return effects.check(
              { partial: true, tokenize: tokenizeLegacyLiteral },
              nok,
              (code: number | null) => construct.tokenize.call(self, effects, ok, nok)(code)
            );
          },
        };
      };
      extension[context][60] = Array.isArray(constructs) ? constructs.map(wrap) : wrap(constructs);
    }
  }
}

function tokenizeLegacyLiteral(effects: any, ok: any, nok: any) {
  let name = '';
  return start;
  function start(code: number | null): any {
    effects.enter('mdxLegacyLiteralCheck');
    effects.consume(code);
    return tagName;
  }
  function tagName(code: number | null): any {
    if (
      code !== null &&
      ((code >= 97 && code <= 122) || (name && ((code >= 48 && code <= 57) || code === 45)))
    ) {
      name += String.fromCodePoint(code);
      effects.consume(code);
      return tagName;
    }
    if (name && code === 61) {
      effects.consume(code);
      return literal;
    }
    if (name === 'br' && code === 47) {
      effects.consume(code);
      return incompleteBreak;
    }
    return nok(code);
  }
  function literal(code: number | null): any {
    // Do not hide expressions, nested JSX or a continuation onto another line.
    if (code === null || code < -2 || code === 60 || code === 123 || code === 125) return nok(code);
    effects.consume(code);
    if (code === 62) {
      effects.exit('mdxLegacyLiteralCheck');
      return ok;
    }
    return literal;
  }
  function incompleteBreak(code: number | null): any {
    if (code !== null && code >= -2) return nok(code);
    effects.exit('mdxLegacyLiteralCheck');
    return ok(code);
  }
}
