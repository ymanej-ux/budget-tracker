/* A small pretend browser for tests, so nothing has to be installed.
   It reads index.html, runs app.js against it, lets a test "tap" and "type",
   and writes down what is on the screen and what was saved.
   It only has what these apps use. It is NOT a real browser. */
import fs from "node:fs";
import assert from "node:assert/strict";

process.env.TZ = "Asia/Manila";

const VOID = new Set(["meta", "link", "input", "br", "img", "hr"]);

class Text {
  constructor(data) {
    this.data = data;
    this.nodeType = 3;
    this.parentNode = null;
  }
  get textContent() {
    return this.data;
  }
}

class Element {
  constructor(tag, doc) {
    this.tag = tag.toLowerCase();
    this.doc = doc;
    this.nodeType = 1;
    this.parentNode = null;
    this.childNodes = [];
    this.attrs = new Map();
    this.listeners = {};
    this.style = {};
    this.files = null;
  }

  /* attributes */
  setAttribute(name, value) {
    this.attrs.set(name, String(value));
  }
  getAttribute(name) {
    return this.attrs.has(name) ? this.attrs.get(name) : null;
  }
  hasAttribute(name) {
    return this.attrs.has(name);
  }
  removeAttribute(name) {
    this.attrs.delete(name);
  }
  get dataset() {
    return new Proxy(this, {
      get: (el, key) => el.getAttribute("data-" + key) ?? undefined,
      set: (el, key, value) => (el.setAttribute("data-" + key, value), true),
    });
  }
  get classList() {
    const read = () => this.className.split(/\s+/).filter(Boolean);
    const write = (list) => (this.className = list.join(" "));
    return {
      contains: (c) => read().includes(c),
      add: (c) => read().includes(c) || write([...read(), c]),
      remove: (c) => write(read().filter((x) => x !== c)),
      toggle: (c, on = !read().includes(c)) => write(on ? [...new Set([...read(), c])] : read().filter((x) => x !== c)),
    };
  }

  /* form values */
  get value() {
    if (this.tag === "select") {
      const options = this.querySelectorAll("option");
      const chosen =
        options.find((o) => o.value === this._value) || options.find((o) => o.hasAttribute("selected")) || options[0];
      return chosen ? chosen.value : "";
    }
    return this._value ?? this.getAttribute("value") ?? "";
  }
  set value(v) {
    this._value = String(v);
  }
  get checked() {
    return this._checked ?? this.hasAttribute("checked");
  }
  set checked(v) {
    this._checked = !!v;
  }
  get elements() {
    return new Proxy(this, {
      get: (form, name) => {
        const named = form.querySelectorAll("[name]").filter((e) => e.getAttribute("name") === name);
        return { value: (named.find((e) => e.checked) || named[0])?.value };
      },
    });
  }

  /* tree */
  get children() {
    return this.childNodes.filter((n) => n.nodeType === 1);
  }
  get firstChild() {
    return this.childNodes[0] || null;
  }
  get lastChild() {
    return this.childNodes[this.childNodes.length - 1] || null;
  }
  appendChild(node) {
    if (node.parentNode) node.parentNode.removeChild(node);
    node.parentNode = this;
    this.childNodes.push(node);
    return node;
  }
  append(...nodes) {
    for (const n of nodes) this.appendChild(typeof n === "string" ? new Text(n) : n);
  }
  removeChild(node) {
    this.childNodes.splice(this.childNodes.indexOf(node), 1);
    node.parentNode = null;
    return node;
  }
  replaceChildren(...nodes) {
    while (this.childNodes.length) this.removeChild(this.childNodes[0]);
    if (this.tag === "select") this._value = undefined;
    this.append(...nodes);
  }
  remove() {
    if (this.parentNode) this.parentNode.removeChild(this);
  }
  contains(node) {
    for (let n = node; n; n = n.parentNode) if (n === this) return true;
    return false;
  }
  get textContent() {
    return this.childNodes.map((n) => n.textContent).join("");
  }
  set textContent(text) {
    this.replaceChildren();
    if (String(text) !== "") this.append(new Text(String(text)));
  }

  /* finding */
  matches(selector) {
    return selector.split(",").some((part) => {
      let rest = part.trim();
      const not = rest.match(/:not\(([^)]+)\)/);
      if (not) {
        if (this.matches(not[1])) return false;
        rest = rest.replace(not[0], "");
      }
      const pieces = rest.match(/\[[^\]]+\]|[.#]?[\w-]+/g) || [];
      return pieces.every((p) => {
        if (p[0] === ".") return this.classList.contains(p.slice(1));
        if (p[0] === "#") return this.id === p.slice(1);
        if (p[0] === "[") {
          const [name, value] = p.slice(1, -1).split("=");
          return value === undefined ? this.hasAttribute(name) : this.getAttribute(name) === value.replace(/"/g, "");
        }
        return this.tag === p;
      });
    });
  }
  querySelectorAll(selector) {
    const found = [];
    const walk = (el) => {
      for (const child of el.children) {
        if (child.matches(selector)) found.push(child);
        walk(child);
      }
    };
    walk(this);
    return found;
  }
  querySelector(selector) {
    return this.querySelectorAll(selector)[0] || null;
  }
  closest(selector) {
    for (let el = this; el && el.nodeType === 1; el = el.parentNode) if (el.matches(selector)) return el;
    return null;
  }

  /* events */
  addEventListener(type, fn) {
    (this.listeners[type] ||= []).push(fn);
  }
  dispatch(type, extra = {}) {
    const event = {
      type,
      target: this,
      defaultPrevented: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
      ...extra,
    };
    for (let node = this; node; node = node.parentNode || (node === this.doc.documentElement ? this.doc : null)) {
      for (const fn of node.listeners[type] || []) fn.call(node, event);
    }
    return event;
  }
  click() {
    if (this.disabled) return;
    if (this.tag === "a" && this.download) this.doc.log("download " + this.download);
    if (this.tag === "input" && this.type === "file") this.doc.log("file picker opened");
    const event = this.dispatch("click");
    const submits = this.tag === "button" && (this.getAttribute("type") || "submit") === "submit";
    if (!event.defaultPrevented && submits) this.closest("form")?.dispatch("submit");
  }
  focus() {
    this.doc.activeElement = this;
  }
  blur() {
    if (this.doc.activeElement === this) this.doc.activeElement = this.doc.body;
  }
}

/* properties that are the same thing as an attribute */
for (const [prop, attr] of [["id", "id"], ["className", "class"], ["type", "type"], ["href", "href"], ["download", "download"], ["autocomplete", "autocomplete"], ["name", "name"]]) {
  Object.defineProperty(Element.prototype, prop, {
    get() {
      return this.getAttribute(attr) ?? "";
    },
    set(v) {
      this.setAttribute(attr, v);
    },
  });
}
for (const flag of ["hidden", "disabled"]) {
  Object.defineProperty(Element.prototype, flag, {
    get() {
      return this.hasAttribute(flag);
    },
    set(v) {
      if (v) this.setAttribute(flag, "");
      else this.removeAttribute(flag);
    },
  });
}

function parseHtml(html, doc) {
  const root = new Element("html", doc);
  let current = root;
  const tokens = html.replace(/<!--[\s\S]*?-->/g, "").replace(/<!DOCTYPE[^>]*>/i, "").match(/<[^>]*?(?:"[^"]*"[^>]*?)*>|[^<]+/g);
  for (const token of tokens) {
    if (token.startsWith("</")) {
      const tag = token.slice(2, -1).trim();
      if (tag === current.tag && current !== root) current = current.parentNode;
    } else if (token.startsWith("<")) {
      const [, tag, rest] = token.match(/^<([\w-]+)([\s\S]*?)\/?>$/);
      if (tag === "html") {
        for (const [, k, v] of rest.matchAll(/([\w-]+)(?:="([^"]*)")?/g)) root.setAttribute(k, v ?? "");
        continue;
      }
      const el = new Element(tag, doc);
      for (const [, k, v] of rest.matchAll(/([\w:-]+)(?:="([^"]*)")?/g)) el.setAttribute(k, v ?? "");
      current.appendChild(el);
      if (!VOID.has(el.tag)) current = el;
    } else if (token.trim()) {
      current.appendChild(new Text(token.replace(/\s+/g, " ")));
    }
  }
  return root;
}

/* one line per element that a person could see; hidden parts are only named */
function draw(el, depth, out, doc) {
  const pad = " ".repeat(depth);
  if (el.nodeType === 3) {
    if (el.data.trim()) out.push(pad + JSON.stringify(el.data));
    return;
  }
  if (el.tag === "script" || el.tag === "noscript") return;
  const attrs = [...el.attrs]
    .filter(([k]) => k !== "src")
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => (v === "" ? k : k + "=" + JSON.stringify(v)));
  if (["input", "select", "textarea"].includes(el.tag)) attrs.push("->" + JSON.stringify(el.value));
  if (el.tag === "input" && ["radio", "checkbox"].includes(el.type)) attrs.push("checked=" + el.checked);
  if (Object.keys(el.style).length) attrs.push("style=" + JSON.stringify(el.style));
  if (doc.activeElement === el) attrs.push("(FOCUS)");
  out.push(pad + [el.tag, ...attrs].join(" "));
  if (!el.hidden) for (const child of el.childNodes) draw(child, depth + 1, out, doc);
}

export function makeBrowser({ html, now, storage = {}, fetch, historyStart = null }) {
  const events = [];
  const doc = {
    listeners: {},
    log: (line) => events.push(line),
    visibilityState: "visible",
    hidden: false,
    addEventListener(type, fn) {
      (this.listeners[type] ||= []).push(fn);
    },
    createElement: (tag) => new Element(tag, doc),
  };
  doc.documentElement = parseHtml(html, doc);
  doc.body = doc.documentElement.children.find((e) => e.tag === "body");
  doc.activeElement = doc.body;
  doc.getElementById = (id) => doc.documentElement.querySelectorAll("#" + id)[0] || null;
  doc.querySelectorAll = (s) => doc.documentElement.querySelectorAll(s);
  doc.querySelector = (s) => doc.documentElement.querySelector(s);

  /* the clock and "random" numbers are fixed, so every run is the same */
  const clock = { now };
  const RealDate = globalThis.RealDate || Date;
  globalThis.RealDate = RealDate;
  globalThis.Date = class extends RealDate {
    constructor(...args) {
      if (args.length === 0) super(clock.now);
      else super(...args);
    }
    static now() {
      return clock.now;
    }
  };
  let seed = 12345;
  Math.random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;

  const saved = new Map(Object.entries(storage));
  const localStorage = {
    failing: false,
    getItem: (k) => (saved.has(k) ? saved.get(k) : null),
    setItem(k, v) {
      if (this.failing) throw new Error("full");
      saved.set(k, String(v));
    },
    removeItem: (k) => saved.delete(k),
  };

  const timers = new Map();
  let timerId = 0;
  const addTimer = (fn, ms, repeat) => (timers.set(++timerId, { fn, ms, repeat, at: clock.now + ms }), timerId);
  const advance = (ms) => {
    const end = clock.now + ms;
    for (;;) {
      const next = [...timers].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!next) break;
      const [id, t] = next;
      clock.now = t.at;
      if (t.repeat) t.at += t.ms;
      else timers.delete(id);
      t.fn();
    }
    clock.now = end;
  };

  const answers = []; // what the person will answer to the next confirm() boxes
  const confirm = (question) => {
    const answer = answers.length ? answers.shift() : true;
    events.push("confirm " + JSON.stringify(question) + " -> " + answer);
    return answer;
  };
  const windowListeners = {};
  const window = {
    confirm,
    scrollTo: () => events.push("scroll to top"),
    setInterval: (fn, ms) => addTimer(fn, ms, true),
    clearInterval: (id) => timers.delete(id),
    addEventListener: (type, fn) => (windowListeners[type] ||= []).push(fn),
    emit: (type, event = {}) => (windowListeners[type] || []).forEach((fn) => fn(event)),
  };

  const stack = [historyStart];
  const history = {
    get state() {
      return stack[stack.length - 1];
    },
    pushState(state) {
      stack.push(state);
      events.push("history push " + JSON.stringify(state));
    },
    replaceState(state) {
      stack[stack.length - 1] = state;
    },
    back() {
      stack.pop();
      events.push("history back");
      window.emit("popstate", { state: history.state });
    },
  };

  class FileReader {
    readAsText(file) {
      if (file.broken) return this.onerror();
      this.result = file.text;
      this.onload();
    }
  }
  class Blob {
    constructor(parts, options) {
      this.text = parts.join("");
      this.type = options.type;
    }
  }
  const URL = {
    createObjectURL: (blob) => (events.push("file " + blob.type + " " + JSON.stringify(blob.text)), "blob:1"),
    revokeObjectURL: () => events.push("file link released"),
  };

  const globals = {
    document: doc,
    window,
    localStorage,
    history,
    confirm,
    FileReader,
    Blob,
    URL,
    fetch,
    navigator: { onLine: true },
    location: { protocol: "http:", hostname: "example.test" },
    setTimeout: (fn, ms) => addTimer(fn, ms, false),
  };

  const record = [];
  const settle = async () => {
    for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
  };
  const $ = (id) => doc.getElementById(id);

  return {
    $,
    doc,
    window,
    history,
    localStorage,
    globals,
    answers,
    events,
    advance,
    settle,
    run(source, extra = {}) {
      const all = { ...globals, ...extra };
      new Function(...Object.keys(all), source)(...Object.values(all));
    },
    tap(target) {
      const el = typeof target === "string" ? $(target) : target;
      assert.ok(el, "nothing to tap: " + target);
      el.click();
    },
    type(id, text) {
      $(id).value = text;
      $(id).dispatch("input");
    },
    /* write down everything a person could notice right now */
    async snap(label) {
      await settle();
      const out = ["", "######## " + label];
      draw(doc.documentElement, 0, out, doc);
      out.push("-- saved: " + JSON.stringify([...saved].sort()));
      out.push("-- happened: " + JSON.stringify(events.splice(0)));
      record.push(out.join("\n"));
    },
    text: () => record.join("\n") + "\n",
  };
}

/* The first run with UPDATE_SNAPSHOT=1 writes the file. Every later run must match it. */
export function matchSnapshot(file, actual) {
  if (process.env.UPDATE_SNAPSHOT) return fs.writeFileSync(file, actual);
  const expected = fs.readFileSync(file, "utf8").replace(/\r\n/g, "\n").split("\n");
  const got = actual.split("\n");
  for (let i = 0; i < Math.max(expected.length, got.length); i++) {
    if (expected[i] !== got[i]) {
      const step = got.slice(0, i + 1).reverse().find((l) => l.startsWith("########"));
      assert.fail(`behaviour changed at ${step}, line ${i + 1}\n  before: ${expected[i]}\n  now:    ${got[i]}`);
    }
  }
}
