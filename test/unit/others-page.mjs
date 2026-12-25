// Just enough of a page to ask a site script about a <video> without a browser:
// elements with attributes, children and shadow roots, and the two events of
// src/shared/channel.js. What a real browser does with the same scripts is
// checked by test/e2e/others.mjs.

import { ANSWER, ASK } from "../../src/shared/channel.js";

// tag, #id, .class, [name], [name="value"], [name*="value"] in any mix; commas between.
function matches(element, selector) {
  return selector.split(",").some((one) => {
    if (one.trim() === "*") return true;
    const parts = one.trim().match(/^[\w-]+|#[\w-]+|\.[\w-]+|\[[^\]]+\]/g);
    if (parts?.join("") !== one.trim()) throw new Error(`selector not known here: ${one}`);
    return parts.every((part) => {
      if (part[0] === "#") return element.getAttribute("id") === part.slice(1);
      if (part[0] === ".") return (element.getAttribute("class") ?? "").split(/\s+/).includes(part.slice(1));
      if (part[0] !== "[") return element.localName === part;
      const [, name, operator, value] = part.match(/^\[([\w-]+)(?:(\*?)="([^"]*)")?\]$/);
      const has = element.getAttribute(name);
      return has !== null && (value === undefined || (operator ? has.includes(value) : has === value));
    });
  });
}

class Node {
  parentNode = null;
  children = [];
  append(...nodes) {
    for (const node of nodes) {
      this.children.push(node);
      if (node instanceof Node) node.parentNode = this;
    }
    return this;
  }
  *all() {
    for (const child of this.children) if (child instanceof Node) yield* [child, ...child.all()];
  }
  querySelectorAll = (selector) => [...this.all()].filter((e) => matches(e, selector));
  querySelector = (selector) => this.querySelectorAll(selector)[0] ?? null;
  getRootNode = () => (this.parentNode ? this.parentNode.getRootNode() : this);
  get textContent() {
    return this.children.map((child) => (child instanceof Node ? child.textContent : child)).join("");
  }
}

class Element extends Node {
  constructor(tag, attributes, children) {
    super();
    this.localName = tag;
    this.attributes = attributes;
    this.append(...children);
  }
  getAttribute = (name) => (name in this.attributes ? String(this.attributes[name]) : null);
  hasAttribute = (name) => name in this.attributes;
  closest(selector) {
    for (let e = this; e instanceof Element; e = e.parentNode) if (matches(e, selector)) return e;
    return null;
  }
  get parentElement() {
    return this.parentNode instanceof Element ? this.parentNode : null;
  }
  get dataset() {
    return Object.fromEntries(Object.entries(this.attributes).flatMap(([k, v]) => (k.startsWith("data-") ? [[k.slice(5).replace(/-(\w)/g, (_, c) => c.toUpperCase()), String(v)]] : [])));
  }
  get pathname() {
    return new URL(this.attributes.href, location.href).pathname;
  }
  get src() {
    return this.attributes.src ?? "";
  }
  get poster() {
    return this.attributes.poster ?? "";
  }
  duration = NaN;
}
globalThis.HTMLVideoElement = class extends Element {};

/** h("div", { class: "a" }, "text", h("video")) */
export const h = (tag, attributes = {}, ...children) => new (tag === "video" ? HTMLVideoElement : Element)(tag, attributes, children);

/** Puts `nodes` in an open shadow root of `host`; returns `host`. */
export function shadow(host, ...nodes) {
  const root = new Node().append(...nodes);
  root.host = host;
  host.shadowRoot = root;
  return host;
}

/** The elements in `text`, where every one that is opened is closed again. */
export function html(text) {
  const plain = (s) => s.replaceAll("&quot;", '"').replaceAll("&amp;", "&");
  const open = [new Node()];
  for (const [, closing, tag, attributes, words] of text.matchAll(/<(\/?)([\w-]+)((?:\s+[\w-]+(?:="[^"]*")?)*)\s*>|([^<]+)/g)) {
    if (words) open[0].append(plain(words));
    else if (closing) open.shift();
    else {
      const element = h(tag, Object.fromEntries([...attributes.matchAll(/([\w-]+)(?:="([^"]*)")?/g)].map(([, name, value]) => [name, plain(value ?? "")])));
      open[0].append(element);
      if (!/^(source|img|br)$/.test(tag)) open.unshift(element);
    }
  }
  return open[0].children;
}

/** Shows `nodes` at `address`. */
export function page(address, ...nodes) {
  globalThis.location = new URL(address);
  globalThis.document = new Node().append(...nodes);
  document.getElementById = (id) => document.querySelectorAll(`[id="${id}"]`)[0] ?? null;
}

/** Loads src/page/sites/<name>.js the way the page at `address` would. */
export async function load(name, address) {
  page(address);
  globalThis.window = new EventTarget();
  window.fetch = async (url) => new Response(window.replies?.[url] ?? null, { status: window.replies?.[url] ? 200 : 404 });
  window.own = { fetch: window.fetch }; // as it was before the script
  globalThis.XMLHttpRequest ??= class {
    open() {}
    send() {}
  };
  return import(`../../src/page/sites/${name}.js?${encodeURIComponent(address)}`);
}

/** What the site script answers about `video`. */
export function ask(video) {
  return new Promise((resolve, reject) => {
    window.addEventListener(ANSWER, ({ detail }) => resolve(JSON.parse(detail)), { once: true });
    const event = new CustomEvent(ASK, { detail: '{"n":1}', cancelable: true });
    event.composedPath = () => [video];
    Object.defineProperty(event, "target", { value: video }); // The window itself is only asked whether there is a script.
    window.dispatchEvent(event);
    if (!event.defaultPrevented) reject(new Error("nobody answers"));
  });
}
