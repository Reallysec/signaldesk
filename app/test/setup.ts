// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import "@testing-library/jest-dom/vitest"
import { afterEach } from "vitest"
import { cleanup } from "@testing-library/react"

// Every stub below is load-bearing. jsdom provides none of them, and the
// components that need them mostly fail loudly, except where noted.

// Web Storage.
//
// jsdom implements localStorage, but on Node 24 and newer the runtime exposes
// its own experimental `globalThis.localStorage`, and because vitest's jsdom
// environment shares one global object that definition wins. Node's version is
// inert without `--localstorage-file`, so it is an object with no getItem, no
// setItem and no clear, and anything that touches storage dies with
// "localStorage.getItem is not a function" rather than with a missing-API
// error you could recognise.
//
// Replacing it outright is simpler than detecting which implementation is in
// play, and an in-memory Map is what a test wants anyway: no file on disk, no
// state carried between runs.
class MemoryStorage implements Storage {
  #map = new Map<string, string>()

  get length() {
    return this.#map.size
  }
  key(index: number) {
    return Array.from(this.#map.keys())[index] ?? null
  }
  getItem(key: string) {
    return this.#map.get(String(key)) ?? null
  }
  setItem(key: string, value: string) {
    this.#map.set(String(key), String(value))
  }
  removeItem(key: string) {
    this.#map.delete(String(key))
  }
  clear() {
    this.#map.clear()
  }
}

function installStorage(name: "localStorage" | "sessionStorage") {
  const existing = (globalThis as Record<string, unknown>)[name]
  const usable =
    typeof (existing as Storage | undefined)?.getItem === "function" &&
    typeof (existing as Storage | undefined)?.clear === "function"
  if (usable) return

  Object.defineProperty(globalThis, name, {
    value: new MemoryStorage(),
    writable: true,
    configurable: true,
  })
}

installStorage("localStorage")
installStorage("sessionStorage")

// Data-grid column sizing, and any Base UI component that measures itself.
class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}
globalThis.ResizeObserver ??=
  ResizeObserverStub as unknown as typeof ResizeObserver

// Responsive and reduced-motion branches, and next-themes' system detection.
if (!window.matchMedia) {
  window.matchMedia = (query: string) =>
    ({
      matches: false,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }) as MediaQueryList
}

// Base UI popup positioning.
if (!Element.prototype.scrollIntoView) {
  Element.prototype.scrollIntoView = () => {}
}

// Scroll area. Its absence surfaces as unhandled errors printed alongside
// PASSING tests, not as a failure, which is the worst kind of missing stub.
if (!Element.prototype.getAnimations) {
  Element.prototype.getAnimations = () => []
}

afterEach(() => {
  cleanup()
  // next-themes writes the `theme` key, so one theme test would otherwise leak
  // its choice into the next.
  window.localStorage.clear()
  document.documentElement.className = ""
})
