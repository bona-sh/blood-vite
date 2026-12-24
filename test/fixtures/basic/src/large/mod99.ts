import { calc98 } from "./mod98"
export interface Node99 {
  id: number
  tag: string
  score: number
}

export type Formatter99 = (v: number) => string

export function calc99(x: number): number {
  const base: number = calc98(x) + 99
  return base
}

export function buildNode99(seed: number): Node99 {
  return { id: 99, tag: "large-99", score: calc99(seed) }
}
