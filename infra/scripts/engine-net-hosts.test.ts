/// <reference lib="deno.ns" />
import { expect } from "@std/expect"
import { netHosts } from "./engine-net-hosts.ts"

const env = (vars: Record<string, string>) => ({ get: (name: string) => vars[name] })

Deno.test(`the ntfy and Woodpecker hosts are appended, each with its port`, () => {
  expect(netHosts(env({
    ENGINE_NTFY_URL: `https://ntfy.example.com`,
    ENGINE_WOODPECKER_URL: `https://ci.example.com:8443/`,
  }))).toBe(`,ntfy.example.com,ci.example.com:8443`)
})

Deno.test(`an unset or invalid address adds no host`, () => {
  expect(netHosts(env({}))).toBe(``)
  expect(netHosts(env({ ENGINE_WOODPECKER_URL: `https://ci.example.com` }))).toBe(`,ci.example.com`)
  expect(netHosts(env({
    ENGINE_NTFY_URL: `not a url`,
    ENGINE_WOODPECKER_URL: `http://ci.example.com`,
  }))).toBe(``)
  expect(netHosts(env({ ENGINE_WOODPECKER_URL: `https://ci.example.com,evil.example` }))).toBe(``)
})

Deno.test(`one host named by both addresses is appended once`, () => {
  expect(netHosts(env({
    ENGINE_NTFY_URL: `https://example.com/ntfy`,
    ENGINE_WOODPECKER_URL: `https://example.com`,
  }))).toBe(`,example.com`)
})
