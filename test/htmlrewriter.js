/**
 * A tiny stand-in for Cloudflare's HTMLRewriter, for tests in Node. It supports
 * only `tag[attr]` selectors and the element handler's getAttribute(), which is
 * all Sentinel uses.
 */
export class FakeHTMLRewriter {
  constructor() {
    /** @type {{ tag: string, attr: string, handler: { element: (el: any) => void } }[]} */
    this.rules = [];
  }

  /**
   * @param {string} selector  e.g. "script[src]"
   * @param {{ element: (el: any) => void }} handler
   */
  on(selector, handler) {
    const m = selector.match(/^([a-z0-9]+)\[([a-z-]+)\]$/);
    if (!m) throw new Error(`unsupported selector ${selector}`);
    this.rules.push({ tag: m[1], attr: m[2], handler });
    return this;
  }

  /** @param {Response} response */
  transform(response) {
    const rules = this.rules;
    return {
      async arrayBuffer() {
        const html = await response.text();
        for (const match of html.matchAll(/<([a-z0-9]+)\b([^>]*)>/gi)) {
          const tag = match[1].toLowerCase();
          const attrs = {};
          for (const a of match[2].matchAll(/([a-z-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/gi)) {
            attrs[a[1].toLowerCase()] = a[2] ?? a[3] ?? a[4];
          }
          for (const rule of rules) {
            if (rule.tag === tag && rule.attr in attrs) rule.handler.element({ getAttribute: (n) => attrs[n.toLowerCase()] ?? null });
          }
        }
        return new ArrayBuffer(0);
      },
    };
  }
}
