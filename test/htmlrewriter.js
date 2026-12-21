/**
 * A tiny stand-in for Cloudflare's HTMLRewriter, for tests in Node. It supports
 * only `tag` and `tag[attr]` selectors, the element handler's getAttribute() and
 * the text of <script>, which is all Sentinel uses.
 */
export class FakeHTMLRewriter {
  constructor() {
    /** @type {{ tag: string, attr: string, handler: { element?: (el: any) => void, text?: (chunk: { text: string }) => void } }[]} */
    this.rules = [];
  }

  /**
   * @param {string} selector  e.g. "script[src]"
   * @param {{ element?: (el: any) => void, text?: (chunk: { text: string }) => void }} handler
   */
  on(selector, handler) {
    const m = selector.match(/^([a-z0-9]+)(?:\[([a-z-]+)\])?$/);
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
        // A script's content is text: tags inside it are not elements.
        for (const match of html.matchAll(/<([a-z0-9]+)\b([^>]*)>(?:(?<=<script\b[^>]*>)([^]*?)<\/script)?/gi)) {
          const tag = match[1].toLowerCase();
          const attrs = {};
          for (const a of match[2].matchAll(/([a-z-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/gi)) {
            attrs[a[1].toLowerCase()] = a[2] ?? a[3] ?? a[4];
          }
          for (const rule of rules) {
            if (rule.tag !== tag || (rule.attr && !(rule.attr in attrs))) continue;
            rule.handler.element?.({ getAttribute: (n) => attrs[n.toLowerCase()] ?? null });
            const text = match[3] ?? '';
            // In two chunks, as the real one may do.
            if (text) for (const part of [text.slice(0, 5), text.slice(5)]) rule.handler.text?.({ text: part });
          }
        }
        return new ArrayBuffer(0);
      },
    };
  }
}
