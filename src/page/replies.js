// Lets a site script read the JSON its page loads, without changing anything
// for the page: same promises, same objects, same errors, and nothing is read
// unless `wants(url)` says so.

/**
 * @param {(url: string) => boolean} wants
 * @param {(text: string, url: string) => void} got
 */
export function watchReplies(wants, got) {
  const absolute = (url) => {
    try {
      return new URL(url, location.href).href;
    } catch {
      return "";
    }
  };
  const wanted = (url) => {
    try {
      return !!url && wants(url);
    } catch {
      return false;
    }
  };
  const deliver = (text, url) => {
    if (typeof text !== "string" || !text) return;
    try {
      got(text, url);
    } catch (e) {
      console.debug(`[video button] ${e}`);
    }
  };

  window.fetch = new Proxy(window.fetch, {
    apply(target, self, args) {
      const reply = Reflect.apply(target, self, args);
      const url = absolute(args[0] instanceof Request ? args[0].url : String(args[0]));
      if (wanted(url)) {
        reply.then(
          (res) => res.ok && res.clone().text().then((text) => deliver(text, url), () => {}),
          () => {}
        );
      }
      return reply;
    },
  });

  const urls = new WeakMap();
  const proto = XMLHttpRequest.prototype;
  proto.open = new Proxy(proto.open, {
    apply(target, self, args) {
      const url = absolute(String(args[1]));
      if (wanted(url)) urls.set(self, url);
      else urls.delete(self);
      return Reflect.apply(target, self, args);
    },
  });
  proto.send = new Proxy(proto.send, {
    apply(target, self, args) {
      if (urls.has(self)) {
        self.addEventListener(
          "load",
          () => {
            if (self.status < 200 || self.status >= 300) return;
            const url = urls.get(self);
            if (self.responseType === "" || self.responseType === "text") deliver(self.responseText, url);
            else if (self.responseType === "json" && self.response) deliver(JSON.stringify(self.response), url);
          },
          { once: true }
        );
      }
      return Reflect.apply(target, self, args);
    },
  });
}

/** Every object inside `json` for which `test` is true, however deep. */
export function findAll(json, test, limit = 2000) {
  const found = [];
  const stack = [json];
  while (stack.length && found.length < limit) {
    const value = stack.pop();
    if (!value || typeof value !== "object") continue;
    if (!Array.isArray(value) && test(value)) found.push(value);
    for (const child of Object.values(value)) if (child && typeof child === "object") stack.push(child);
  }
  return found;
}
